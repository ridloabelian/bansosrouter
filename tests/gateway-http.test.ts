import { describe, expect, it } from 'vitest';
import worker from '../src/index';
import { FREE_TIER_CATALOG } from '../src/lib/catalogs';
import { encryptCredentials } from '../src/lib/crypto';
import { createMockExecutionContext, createTestEnv, makeTestConnection } from './helpers/mocks';

describe('BansosRouter HTTP Worker Integration Tests', () => {
  it('GET /api/health reports zeroCostLock=true and dynamic catalog length', async () => {
    const { env } = createTestEnv();
    const ctx = createMockExecutionContext();
    const res = await worker.fetch(new Request('https://bansos.test/api/health'), env, ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      name: string;
      zeroCostLock: boolean;
      features: { freeProvidersCatalog: number };
    };
    expect(body.name).toBe('BansosRouter');
    expect(body.zeroCostLock).toBe(true);
    expect(body.features.freeProvidersCatalog).toBe(FREE_TIER_CATALOG.length);
  });

  it('blocks paid providers (403) and non-:free OpenRouter models (400) on POST /api/admin/connections', async () => {
    const { env } = createTestEnv();
    const ctx = createMockExecutionContext();

    const paidRes = await worker.fetch(
      new Request('https://bansos.test/api/admin/connections', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-admin-token': env.ADMIN_PASSWORD,
        },
        body: JSON.stringify({
          name: 'Paid OpenAI Attempt',
          provider: 'openai',
          apiKey: 'sk-proj-fake',
        }),
      }),
      env,
      ctx
    );
    expect(paidRes.status).toBe(403);
    const paidBody = (await paidRes.json()) as { code: string; freeAlternatives: string[] };
    expect(paidBody.code).toBe('BANSOS_ZERO_COST_LOCK');
    expect(paidBody.freeAlternatives.length).toBeGreaterThan(0);

    const openrouterPaidModelRes = await worker.fetch(
      new Request('https://bansos.test/api/admin/connections', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-admin-token': env.ADMIN_PASSWORD,
        },
        body: JSON.stringify({
          name: 'OpenRouter Non-Free Attempt',
          provider: 'openrouter',
          apiKey: 'sk-or-v1-test',
          supportedModels: ['openai/gpt-4o'],
        }),
      }),
      env,
      ctx
    );
    expect(openrouterPaidModelRes.status).toBe(400);
    const orBody = (await openrouterPaidModelRes.json()) as { code: string };
    expect(orBody.code).toBe('OPENROUTER_FREE_SUFFIX_REQUIRED');
  });

  it('routes /v1/chat/completions with $0 API key budgets, honors x-bansosrouter-strategy, and emits Rp 0 headers', async () => {
    const { env, db } = createTestEnv();
    const ctx = createMockExecutionContext();

    // 1. Create a free Groq demo connection via Admin API
    const connRes = await worker.fetch(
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
    expect(connRes.status).toBe(200);
    const connJson = (await connRes.json()) as { id: string; sdkPersonaSlot: number };
    expect(connJson.sdkPersonaSlot).toBe(0);

    // 2. Create a client API key with dailyBudgetUsd=0 & monthlyBudgetUsd=0 ($0 Free-Tier Lock)
    const keyRes = await worker.fetch(
      new Request('https://bansos.test/api/admin/api-keys', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-admin-token': env.ADMIN_PASSWORD,
        },
        body: JSON.stringify({
          name: 'CI Free Client Key',
          dailyBudgetUsd: 0,
          monthlyBudgetUsd: 0,
        }),
      }),
      env,
      ctx
    );
    expect(keyRes.status).toBe(200);
    const keyJson = (await keyRes.json()) as { rawKey: string };
    expect(keyJson.rawKey.startsWith('bansos_live_')).toBe(true);

    // 3. Call /v1/chat/completions with client key & x-bansosrouter-strategy header
    const chatRes = await worker.fetch(
      new Request('https://bansos.test/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${keyJson.rawKey}`,
          'x-bansosrouter-strategy': 'latency-optimal',
          'x-bansosrouter-compression': 'lite',
        },
        body: JSON.stringify({
          model: 'bansos/auto',
          messages: [{ role: 'user', content: 'Halo BansosRouter test!' }],
        }),
      }),
      env,
      ctx
    );
    expect(chatRes.status).toBe(200);
    expect(chatRes.headers.get('X-BansosRouter-Cost-IDR')).toBe('Rp 0');
    expect(chatRes.headers.get('X-BansosRouter-Cost-USD')).toBe('0.000000');
    expect(chatRes.headers.get('X-BansosRouter-Strategy')).toBe('latency-optimal');
    expect(chatRes.headers.get('X-BansosRouter-Provider')).toBe('groq');
    expect(chatRes.headers.get('X-BansosRouter-Account-Persona')).toContain('Slot #0:');
    expect(chatRes.headers.get('X-BansosRouter-Latency-Ms')).toBeTruthy();

    await ctx.flush();
    expect(db.usageLogs.length).toBe(1);
    expect(db.usageLogs[0].costUsd).toBe(0);

    // 4. Test connection health probe endpoint without leaking secrets
    const testRes = await worker.fetch(
      new Request(`https://bansos.test/api/admin/connections/${connJson.id}/test`, {
        method: 'POST',
        headers: { 'x-admin-token': env.ADMIN_PASSWORD },
      }),
      env,
      ctx
    );
    expect(testRes.status).toBe(200);
    const testJson = (await testRes.json()) as { ok: boolean; mode: string; message: string };
    expect(testJson.ok).toBe(true);
    expect(testJson.mode).toBe('demo');
    expect(JSON.stringify(testJson)).not.toContain('bansos-demo-free-key');
  });

  it('rejects non-:free OpenRouter models at gateway runtime', async () => {
    const { env, db } = createTestEnv();
    const ctx = createMockExecutionContext();
    const encrypted = await encryptCredentials(
      { apiKey: 'bansos-demo-free-key' },
      env.ENCRYPTION_SECRET
    );
    db.connections.push(
      makeTestConnection({
        id: 'conn_or_guard',
        provider: 'openrouter',
        encryptedCredentials: encrypted,
        supportedModelsJson: JSON.stringify(['deepseek/deepseek-r1:free']),
      })
    );

    const res = await worker.fetch(
      new Request('https://bansos.test/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${env.ADMIN_PASSWORD}`,
        },
        body: JSON.stringify({
          model: 'openrouter/openai/gpt-4o',
          messages: [{ role: 'user', content: 'Attempt paid model' }],
        }),
      }),
      env,
      ctx
    );
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: { message: string } };
    expect(body.error.message).toContain(':free');
  });

  it('supports /api/admin/translator/inspect and /api/admin/settings persistence', async () => {
    const { env } = createTestEnv();
    const ctx = createMockExecutionContext();

    const trRes = await worker.fetch(
      new Request('https://bansos.test/api/admin/translator/inspect', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-admin-token': env.ADMIN_PASSWORD,
        },
        body: JSON.stringify({
          inboundProtocol: 'anthropic-messages',
          upstreamProtocol: 'gemini',
          model: 'gemini-2.5-flash',
          payload: {
            model: 'claude-sonnet-4-6',
            max_tokens: 512,
            system: 'Respond briefly.',
            messages: [{ role: 'user', content: 'Test translate' }],
          },
        }),
      }),
      env,
      ctx
    );
    expect(trRes.status).toBe(200);
    const trJson = (await trRes.json()) as {
      ok: boolean;
      canonical: { inboundProtocol: string };
      upstreamPayload: { systemInstruction?: { parts?: Array<{ text: string }> } };
    };
    expect(trJson.ok).toBe(true);
    expect(trJson.canonical.inboundProtocol).toBe('anthropic-messages');
    expect(trJson.upstreamPayload.systemInstruction?.parts?.[0]?.text).toBe('Respond briefly.');

    const patchSettingsRes = await worker.fetch(
      new Request('https://bansos.test/api/admin/settings', {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          'x-admin-token': env.ADMIN_PASSWORD,
        },
        body: JSON.stringify({
          default_routing_strategy: 'reset-aware',
          default_compression_profile: 'aggressive',
          auto_sanitize_output: true,
        }),
      }),
      env,
      ctx
    );
    expect(patchSettingsRes.status).toBe(200);

    const getSettingsRes = await worker.fetch(
      new Request('https://bansos.test/api/admin/settings', {
        headers: { 'x-admin-token': env.ADMIN_PASSWORD },
      }),
      env,
      ctx
    );
    expect(getSettingsRes.status).toBe(200);
    const settingsJson = (await getSettingsRes.json()) as {
      ok: boolean;
      settings: Record<string, unknown>;
    };
    expect(settingsJson.settings.default_routing_strategy).toBe('reset-aware');
    expect(settingsJson.settings.default_compression_profile).toBe('aggressive');
    expect(settingsJson.settings.zero_cost_lock).toBe(true);
  });
});
