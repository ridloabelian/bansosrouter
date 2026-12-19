import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import worker from '../src/index';
import { runDoctor, runLogin, runSetup } from '../packages/cli/src/commands';
import { resolveHarnessTargetPath } from '../packages/cli/src/adapters';
import { createMockExecutionContext, createTestEnv } from './helpers/mocks';

function makeTempDirs(): { homeDir: string; configDir: string; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bansosrouter-cli-test-'));
  const homeDir = path.join(root, 'home');
  const configDir = path.join(root, 'config');
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  return {
    homeDir,
    configDir,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

describe('BansosRouter CLI Setup Adapters (claude-code, opencode, codex, cline)', () => {
  it('wires claude-code preserving existing settings, supports --dry-run and --undo', () => {
    const { homeDir, configDir, cleanup } = makeTempDirs();
    try {
      const target = resolveHarnessTargetPath('claude-code', homeDir);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const original = JSON.stringify({ theme: 'dark', env: { CUSTOM_FLAG: '1' } }, null, 2);
      fs.writeFileSync(target, original, 'utf8');

      // Dry-run must not modify existing file
      const dry = runSetup({
        harness: 'claude-code',
        workerUrl: 'https://bansos.example.workers.dev/v1/',
        apiKey: 'bansos_live_testkey123456',
        dryRun: true,
        homeDir,
        configDir,
      });
      expect(dry.mode).toBe('dry-run');
      expect(fs.readFileSync(target, 'utf8')).toBe(original);

      // Apply
      const applied = runSetup({
        harness: 'claude-code',
        workerUrl: 'https://bansos.example.workers.dev/v1/',
        apiKey: 'bansos_live_testkey123456',
        combo: 'bansos/coding',
        homeDir,
        configDir,
      });
      expect(applied.mode).toBe('applied');
      const written = JSON.parse(fs.readFileSync(target, 'utf8')) as {
        theme: string;
        env: Record<string, string>;
      };
      expect(written.theme).toBe('dark');
      expect(written.env.CUSTOM_FLAG).toBe('1');
      expect(written.env.ANTHROPIC_BASE_URL).toBe('https://bansos.example.workers.dev');
      expect(written.env.ANTHROPIC_AUTH_TOKEN).toBe('bansos_live_testkey123456');
      expect(written.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('bansos/fast');
      expect(written.env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe('bansos/coding');
      expect(written.env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('bansos/reasoning');

      // Undo restores exact original content
      const undone = runSetup({ harness: 'claude-code', undo: true, homeDir, configDir });
      expect(undone.mode).toBe('undone');
      expect(undone.undoAction).toBe('restored');
      expect(fs.readFileSync(target, 'utf8')).toBe(original);
    } finally {
      cleanup();
    }
  });

  it('registers all 7 bansos/* combos in opencode and removes newly created file on --undo', () => {
    const { homeDir, configDir, cleanup } = makeTempDirs();
    try {
      const res = runSetup({
        harness: 'opencode',
        workerUrl: 'https://bansos.example.workers.dev',
        apiKey: 'bansos_live_opencode123',
        homeDir,
        configDir,
      });
      expect(res.mode).toBe('applied');
      const parsed = JSON.parse(fs.readFileSync(res.targetPath, 'utf8')) as {
        model: string;
        provider: { bansosrouter: { options: { baseURL: string }; models: Record<string, unknown> } };
      };
      expect(parsed.model).toBe('bansosrouter/bansos/coding');
      expect(parsed.provider.bansosrouter.options.baseURL).toBe(
        'https://bansos.example.workers.dev/v1'
      );
      expect(Object.keys(parsed.provider.bansosrouter.models).length).toBe(7);

      const undone = runSetup({ harness: 'opencode', undo: true, homeDir, configDir });
      expect(undone.undoAction).toBe('removed');
      expect(fs.existsSync(res.targetPath)).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('upserts codex managed TOML block idempotently and writes cline profile', () => {
    const { homeDir, configDir, cleanup } = makeTempDirs();
    try {
      const codexPath = resolveHarnessTargetPath('codex', homeDir);
      fs.mkdirSync(path.dirname(codexPath), { recursive: true });
      fs.writeFileSync(codexPath, 'approval_policy = "on-request"\n', 'utf8');

      runSetup({
        harness: 'codex',
        workerUrl: 'https://first.workers.dev',
        apiKey: 'bansos_live_codex1',
        combo: 'bansos/coding',
        homeDir,
        configDir,
      });
      // Re-run with updated URL must replace block instead of duplicating
      runSetup({
        harness: 'codex',
        workerUrl: 'https://second.workers.dev',
        apiKey: 'bansos_live_codex2',
        combo: 'bansos/reasoning',
        homeDir,
        configDir,
      });

      const toml = fs.readFileSync(codexPath, 'utf8');
      expect(toml).toContain('approval_policy = "on-request"');
      expect(toml).toContain('base_url = "https://second.workers.dev/v1"');
      expect(toml).toContain('wire_api = "responses"');
      expect(toml).not.toContain('https://first.workers.dev');

      const clineRes = runSetup({
        harness: 'cline',
        workerUrl: 'https://second.workers.dev',
        apiKey: 'bansos_live_cline1',
        homeDir,
        configDir,
      });
      const clineJson = JSON.parse(fs.readFileSync(clineRes.targetPath, 'utf8')) as {
        openAiBaseUrl: string;
        customHeaders: Record<string, string>;
      };
      expect(clineJson.openAiBaseUrl).toBe('https://second.workers.dev/v1');
      expect(clineJson.customHeaders['x-bansosrouter-dlp']).toBe('redact');
    } finally {
      cleanup();
    }
  });
});

describe('BansosRouter CLI login & doctor against Worker', () => {
  it('verifies login, saves config, and runs doctor checks cleanly', async () => {
    const { env } = createTestEnv();
    const ctx = createMockExecutionContext();
    const { homeDir, configDir, cleanup } = makeTempDirs();

    const mockFetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
      return worker.fetch(new Request(String(input), init), env, ctx);
    };

    try {
      // Seed demo Groq connection so bansos/fast ping succeeds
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

      const loginRes = await runLogin({
        workerUrl: 'https://bansos.test',
        apiKey: env.ADMIN_PASSWORD,
        configDir,
        fetchImpl: mockFetch,
      });
      expect(loginRes.config.workerUrl).toBe('https://bansos.test');
      expect(loginRes.modelCount).toBeGreaterThan(0);

      // Setup claude-code using saved login config (no --url/--key needed)
      runSetup({ harness: 'claude-code', homeDir, configDir });

      const report = await runDoctor({ homeDir, configDir, fetchImpl: mockFetch });
      expect(report.ok).toBe(true);
      expect(report.checks.find((c) => c.name === 'health')?.status).toBe('pass');
      expect(report.checks.find((c) => c.name === 'auth_models')?.status).toBe('pass');
      expect(report.checks.find((c) => c.name === 'fast_ping')?.status).toBe('pass');
      expect(report.checks.find((c) => c.name === 'harness:claude-code')?.status).toBe('pass');
    } finally {
      cleanup();
    }
  });
});
