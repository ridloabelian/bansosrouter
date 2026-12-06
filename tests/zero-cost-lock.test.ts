import { describe, expect, it } from 'vitest';
import {
  BLOCKED_PAID_PROVIDER_IDS,
  FREE_TIER_CATALOG,
  MODEL_CATALOG,
  PROVIDER_REGISTRY,
  getTotalMonthlyBansosTokens,
  isPaidProviderBlocked,
} from '../src/lib/catalogs';
import {
  decryptCredentials,
  encryptCredentials,
  generateClientApiKey,
  sha256Hex,
} from '../src/lib/crypto';
import { sanitizeString } from '../src/lib/sanitizer';

describe('BansosRouter $0 / Rp 0 Lock & Security Invariants', () => {
  it('locks every model in MODEL_CATALOG to strict $0.00 input & output cost', () => {
    expect(MODEL_CATALOG.length).toBeGreaterThan(20);
    for (const model of MODEL_CATALOG) {
      expect(model.inputCostPer1M).toBe(0);
      expect(model.outputCostPer1M).toBe(0);
    }
  });

  it('excludes all pure paid providers from PROVIDER_REGISTRY and blocks them via isPaidProviderBlocked', () => {
    for (const item of PROVIDER_REGISTRY) {
      expect(item.tier).not.toBe('paid');
    }

    for (const paidId of ['openai', 'anthropic', 'xai', 'deepseek', 'bedrock', 'vertex', 'azure-openai']) {
      expect(BLOCKED_PAID_PROVIDER_IDS.has(paidId)).toBe(true);
      expect(isPaidProviderBlocked(paidId)).toBe(true);
      expect(PROVIDER_REGISTRY.some((p) => p.id === paidId)).toBe(false);
    }

    for (const freeId of ['gemini', 'groq', 'cerebras', 'openrouter', 'workers-ai', 'pollinations-free']) {
      expect(isPaidProviderBlocked(freeId)).toBe(false);
    }
  });

  it('enforces :free suffix on all OpenRouter models in catalogs and registry', () => {
    const openrouterCatalogModels = MODEL_CATALOG.filter((m) => m.provider === 'openrouter');
    expect(openrouterCatalogModels.length).toBeGreaterThan(0);
    for (const m of openrouterCatalogModels) {
      expect(m.id.endsWith(':free')).toBe(true);
    }

    const openrouterReg = PROVIDER_REGISTRY.find((p) => p.id === 'openrouter');
    expect(openrouterReg).toBeDefined();
    for (const modelId of openrouterReg?.defaultModels ?? []) {
      expect(modelId.endsWith(':free')).toBe(true);
    }

    const openrouterFreeSpec = FREE_TIER_CATALOG.find((f) => f.provider === 'openrouter');
    expect(openrouterFreeSpec).toBeDefined();
    for (const modelId of openrouterFreeSpec?.featuredModels ?? []) {
      expect(modelId.endsWith(':free')).toBe(true);
    }
  });

  it('exposes 24+ verified free-tier providers totaling > 8 billion monthly free tokens', () => {
    expect(FREE_TIER_CATALOG.length).toBeGreaterThanOrEqual(24);
    expect(getTotalMonthlyBansosTokens()).toBeGreaterThan(8_000_000_000);
  });

  it('generates client API keys with bansos_live_ prefix and consistent SHA-256 hash', async () => {
    const { rawKey, keyPrefix, keyHash } = await generateClientApiKey();
    expect(rawKey.startsWith('bansos_live_')).toBe(true);
    expect(keyPrefix.startsWith('bansos_live_')).toBe(true);
    expect(keyPrefix.endsWith('...')).toBe(true);
    expect(await sha256Hex(rawKey)).toBe(keyHash);
  });

  it('redacts bansos_live_, fr_live_, OpenAI, Anthropic, Google, GitHub, and AWS secrets', () => {
    const raw = [
      'key1=bansos_live_AbCdEfGh1234567890',
      'key2=fr_live_ZyXwVuTs1234567890',
      'openai=sk-proj-abcdefghijklmnopqrstuvwxyz1234',
      'anthropic=sk-ant-api03-abcdefghijklmnopqrstuvwxyz1234',
      'google=AIzaSyDummyKeyValue12345678901234567890',
      'gh=ghp_1234567890abcdefghijklmnopqrstuvwxyz',
      'aws=AKIAIOSFODNN7EXAMPLE',
    ].join(' ');

    const { text, redactedCount } = sanitizeString(raw, true);
    expect(redactedCount).toBe(7);
    expect(text).toContain('[REDACTED:BANSOSROUTER_KEY]');
    expect(text).toContain('[REDACTED:FLAREROUTE_KEY]');
    expect(text).toContain('[REDACTED:OPENAI_KEY]');
    expect(text).toContain('[REDACTED:ANTHROPIC_KEY]');
    expect(text).toContain('[REDACTED:GOOGLE_API_KEY]');
    expect(text).toContain('[REDACTED:GITHUB_TOKEN]');
    expect(text).toContain('[REDACTED:AWS_KEY]');
    expect(text).not.toContain('bansos_live_AbCdEfGh1234567890');
  });

  it('round-trips credentials with WebCrypto AES-256-GCM encryption', async () => {
    const secret = 'test-master-secret-key-32-chars!!';
    const encrypted = await encryptCredentials(
      {
        apiKey: 'gsk_test_free_key_123',
        refreshToken: 'rt_secret_xyz',
      },
      secret
    );
    expect(encrypted.startsWith('v1:')).toBe(true);

    const decrypted = await decryptCredentials(encrypted, secret);
    expect(decrypted.apiKey).toBe('gsk_test_free_key_123');
    expect(decrypted.refreshToken).toBe('rt_secret_xyz');

    await expect(decryptCredentials(encrypted, 'wrong-secret')).rejects.toThrow();
  });
});
