import { describe, expect, it } from 'vitest';
import worker from '../src/index';
import {
  resolveEffectiveDlpMode,
  sanitizeCanonicalRequest,
  sanitizeStringDetailed,
} from '../src/lib/sanitizer';
import type { CanonicalRequest } from '../src/sse/translators/types';
import { createMockExecutionContext, createTestEnv } from './helpers/mocks';

function makeSampleRequest(overrides: Partial<CanonicalRequest> = {}): CanonicalRequest {
  return {
    model: 'bansos/coding',
    stream: false,
    inboundProtocol: 'openai-chat',
    systemPrompt: 'You are a helpful coding assistant.',
    messages: [{ role: 'user', content: 'Hello world' }],
    ...overrides,
  };
}

describe('Inbound Request DLP (sanitizer.ts)', () => {
  it('enforces monotonic strictness when resolving header overrides', () => {
    expect(resolveEffectiveDlpMode('off', 'redact')).toBe('redact');
    expect(resolveEffectiveDlpMode('off', 'block')).toBe('block');
    expect(resolveEffectiveDlpMode('redact', 'block')).toBe('block');
    // Cannot downgrade server policy
    expect(resolveEffectiveDlpMode('redact', 'off')).toBe('redact');
    expect(resolveEffectiveDlpMode('block', 'redact')).toBe('block');
    expect(resolveEffectiveDlpMode('block', 'off')).toBe('block');
    // Ignores unknown header values
    expect(resolveEffectiveDlpMode('redact', 'invalid')).toBe('redact');
  });

  it('detects extended secret patterns without exposing raw values', () => {
    const sample = [
      `stripe=${["sk", "live", "51N9xAbCdEfGhIjKlMnOpQrStUvWxYz"].join("_")}`,
      `hf=${["hf", "AbCdEfGhIjKlMnOpQrStUvWxYz1234"].join("_")}`,
      `groq=${["gsk", "1234567890abcdefghijklmnopqrstuvwxyzABCD"].join("_")}`,
      'db=postgres://admin:SuperSecretPass123@db.internal:5432/prod',
      'MY_API_KEY=supersecretvalue123456',
    ].join('\n');

    const res = sanitizeStringDetailed(sample, true);
    expect(res.redactedCount).toBe(5);
    expect(res.text).toContain('[REDACTED:STRIPE_KEY]');
    expect(res.text).toContain('[REDACTED:HF_TOKEN]');
    expect(res.text).toContain('[REDACTED:GROQ_KEY]');
    expect(res.text).toContain('[REDACTED:DATABASE_URI]');
    expect(res.text).toContain('MY_API_KEY=[REDACTED:ENV_SECRET]');
    expect(res.text).not.toContain('SuperSecretPass123');
    expect(res.text).not.toContain('supersecretvalue123456');
  });

  it('redacts secrets across systemPrompt, messages, thinking, and toolCalls in redact mode', () => {
    const secretGh = ["ghp", "1234567890abcdefghijklmnopqrstuvwxyzABCD"].join("_");
    const secretAws = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
    const req = makeSampleRequest({
      systemPrompt: `Token: ${secretGh}`,
      messages: [
        {
          role: 'assistant',
          content: 'Running tool',
          thinking: `Checking key ${secretAws}`,
          toolCalls: [
            {
              id: 'call_1',
              name: 'run_sql',
              argumentsJson: JSON.stringify({
                dsn: 'postgresql://root:VerySecretDb99@10.0.0.5:5432/app',
              }),
            },
          ],
        },
      ],
    });

    const out = sanitizeCanonicalRequest(req, 'redact');
    expect(out.action).toBe('redacted');
    expect(out.blocked).toBe(false);
    expect(out.totalHits).toBe(3);
    expect(out.request.systemPrompt).toBe('Token: [REDACTED:GITHUB_TOKEN]');
    expect(out.request.messages[0].thinking).toBe('Checking key [REDACTED:AWS_KEY]');
    expect(out.request.messages[0].toolCalls?.[0].argumentsJson).toContain(
      '[REDACTED:DATABASE_URI]'
    );
    expect(JSON.stringify(out.request)).not.toContain(secretGh);
    expect(JSON.stringify(out.request)).not.toContain('VerySecretDb99');
  });

  it('blocks requests with secrets in block mode and bypasses in off mode', () => {
    const req = makeSampleRequest({
      messages: [{ role: 'user', content: `Use key ${["sk", "ant", "api03", "abcdefghijklmnopqrstuvwxyz123456"].join("-")}` }],
    });

    const blocked = sanitizeCanonicalRequest(req, 'block');
    expect(blocked.blocked).toBe(true);
    expect(blocked.action).toBe('blocked');
    expect(blocked.hits.map((h) => h.pattern)).toContain('Anthropic API Key');

    const off = sanitizeCanonicalRequest(req, 'off');
    expect(off.blocked).toBe(false);
    expect(off.action).toBe('none');
    expect(off.request).toBe(req);
  });
});

describe('Inbound Request DLP HTTP Integration', () => {
  async function setupDemoGateway() {
    const { env, db } = createTestEnv();
    const ctx = createMockExecutionContext();

    await worker.fetch(
      new Request('https://bansos.test/api/admin/connections', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-admin-token': env.ADMIN_PASSWORD,
        },
        body: JSON.stringify({
          name: 'Groq Free Demo',
          provider: 'groq',
          apiKey: 'bansos-demo-free-key',
          supportedModels: ['llama-3.3-70b-versatile'],
        }),
      }),
      env,
      ctx
    );

    return { env, db, ctx };
  }

  it('redacts secrets by default and emits DLP transparency headers on /v1/chat/completions', async () => {
    const { env, ctx } = await setupDemoGateway();
    const res = await worker.fetch(
      new Request('https://bansos.test/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${env.ADMIN_PASSWORD}`,
        },
        body: JSON.stringify({
          model: 'bansos/auto',
          messages: [
            {
              role: 'user',
              content: `Debug my key ${["sk", "proj", "abcdefghijklmnopqrstuvwxyz123456"].join("-")} please`,
            },
          ],
        }),
      }),
      env,
      ctx
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('X-BansosRouter-DLP-Mode')).toBe('redact');
    expect(res.headers.get('X-BansosRouter-DLP-Action')).toBe('redacted');
    expect(res.headers.get('X-BansosRouter-DLP-Hits')).toBe('1');
  });

  it('returns HTTP 422 without leaking raw secrets when x-bansosrouter-dlp: block is set', async () => {
    const { env, ctx } = await setupDemoGateway();
    const rawSecret = ["ghp", "9876543210zyxwvutsrqponmlkjihgfedcba12"].join("_");
    const res = await worker.fetch(
      new Request('https://bansos.test/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${env.ADMIN_PASSWORD}`,
          'x-bansosrouter-dlp': 'block',
        },
        body: JSON.stringify({
          model: 'bansos/auto',
          messages: [{ role: 'user', content: `Push with token ${rawSecret}` }],
        }),
      }),
      env,
      ctx
    );

    expect(res.status).toBe(422);
    expect(res.headers.get('X-BansosRouter-DLP-Action')).toBe('blocked');
    expect(res.headers.get('X-BansosRouter-DLP-Hits')).toBe('1');
    const bodyText = await res.text();
    expect(bodyText).not.toContain(rawSecret);
    const body = JSON.parse(bodyText) as { error: { code: string; patterns: string[] } };
    expect(body.error.code).toBe('DLP_SECRET_DETECTED');
    expect(body.error.patterns).toContain('GitHub Token');
  });

  it('persists inbound_dlp_mode via PATCH /api/admin/settings and rejects invalid modes', async () => {
    const { env, ctx } = await setupDemoGateway();

    const invalidRes = await worker.fetch(
      new Request('https://bansos.test/api/admin/settings', {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          'x-admin-token': env.ADMIN_PASSWORD,
        },
        body: JSON.stringify({ inbound_dlp_mode: 'allow_all' }),
      }),
      env,
      ctx
    );
    expect(invalidRes.status).toBe(400);

    const validRes = await worker.fetch(
      new Request('https://bansos.test/api/admin/settings', {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          'x-admin-token': env.ADMIN_PASSWORD,
        },
        body: JSON.stringify({ inbound_dlp_mode: 'block' }),
      }),
      env,
      ctx
    );
    expect(validRes.status).toBe(200);

    // Server policy is now 'block'; client attempting to downgrade via 'off' must still be blocked
    const blockedRes = await worker.fetch(
      new Request('https://bansos.test/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': env.ADMIN_PASSWORD,
          'x-bansosrouter-dlp': 'off',
        },
        body: JSON.stringify({
          model: 'bansos/coding',
          max_tokens: 128,
          messages: [
            {
              role: 'user',
              content: 'Connect to postgres://user:TopSecretPass99@host:5432/mydb',
            },
          ],
        }),
      }),
      env,
      ctx
    );
    expect(blockedRes.status).toBe(422);
    expect(blockedRes.headers.get('X-BansosRouter-DLP-Mode')).toBe('block');
    expect(blockedRes.headers.get('X-BansosRouter-DLP-Action')).toBe('blocked');
  });
});
