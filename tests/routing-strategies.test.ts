import { describe, expect, it } from 'vitest';
import { ROUTING_STRATEGIES } from '../src/types/env';
import { resolveRoute } from '../src/lib/router';
import { resolveAccountSdkPersona, SDK_FINGERPRINT_POOL } from '../src/sse/executor';
import { createTestEnv, makeTestConnection } from './helpers/mocks';

describe('19 Routing Strategies, Virtual Combos, Aliases & 16-Slot SDK Persona Isolation', () => {
  it('resolves every one of the 19 ROUTING_STRATEGIES without errors', async () => {
    expect(ROUTING_STRATEGIES).toHaveLength(19);
    const { db, kv } = createTestEnv();

    db.connections.push(
      makeTestConnection({
        id: 'conn_groq_1',
        name: 'Groq Primary',
        provider: 'groq',
        priority: 10,
        weight: 80,
        avgLatencyMs: 60,
        dailyTokenLimit: 2_000_000,
        tokensUsedToday: 100_000,
        windowTokenLimit: 500_000,
        tokensUsedWindow: 400_000,
        windowResetAt: Date.now() + 1_800_000,
        supportedModelsJson: JSON.stringify(['llama-3.3-70b-versatile']),
      }),
      makeTestConnection({
        id: 'conn_gemini_1',
        name: 'Gemini Backup',
        provider: 'gemini',
        priority: 30,
        weight: 120,
        avgLatencyMs: 180,
        dailyTokenLimit: 5_000_000,
        tokensUsedToday: 50_000,
        windowTokenLimit: 1_000_000,
        tokensUsedWindow: 10_000,
        windowResetAt: Date.now() + 14_400_000,
        supportedModelsJson: JSON.stringify(['gemini-2.5-flash', 'gemini-2.5-pro']),
      })
    );

    for (const strategy of ROUTING_STRATEGIES) {
      const res = await resolveRoute(db, kv, {
        requestedModel: 'bansos/auto',
        estimatedPromptTokens: 1500,
        prefixHashInput: 'system-prompt-cache-key',
        preferredStrategy: strategy,
        explicitStrategyOverride: strategy,
      });
      expect(res.strategyUsed).toBe(strategy);
      expect(res.primary.connection.id).toBeTruthy();
      expect(res.isFusion).toBe(strategy === 'fusion');
      expect(res.isPipeline).toBe(strategy === 'pipeline');
    }
  });

  it('strictly filters out phone_only / free_credits providers on bansos/no-cc', async () => {
    const { db, kv } = createTestEnv();
    db.connections.push(
      makeTestConnection({
        id: 'conn_nvidia_phone',
        provider: 'nvidia',
        priority: 1,
        supportedModelsJson: JSON.stringify(['nvidia/nemotron-3-ultra-550b-a55b']),
      }),
      makeTestConnection({
        id: 'conn_artbloom_credits',
        provider: 'artbloom',
        priority: 2,
        supportedModelsJson: JSON.stringify(['claude-sonnet-4-6']),
      }),
      makeTestConnection({
        id: 'conn_groq_nocc',
        provider: 'groq',
        priority: 50,
        supportedModelsJson: JSON.stringify(['llama-3.3-70b-versatile']),
      })
    );

    const route = await resolveRoute(db, kv, {
      requestedModel: 'bansos/no-cc',
      estimatedPromptTokens: 200,
      prefixHashInput: 'hello',
    });

    expect(route.primary.provider).toBe('groq');
    expect(route.fallbacks.every((f) => f.provider === 'groq')).toBe(true);
  });

  it('excludes disabled and paused connections from routing candidates', async () => {
    const { db, kv } = createTestEnv();
    db.connections.push(
      makeTestConnection({
        id: 'conn_disabled',
        provider: 'groq',
        status: 'disabled',
        priority: 1,
      }),
      makeTestConnection({
        id: 'conn_paused',
        provider: 'cerebras',
        status: 'paused',
        priority: 2,
      }),
      makeTestConnection({
        id: 'conn_active',
        provider: 'gemini',
        status: 'active',
        priority: 90,
      })
    );

    const route = await resolveRoute(db, kv, {
      requestedModel: 'bansos/auto',
      estimatedPromptTokens: 500,
      prefixHashInput: 'test',
    });

    expect(route.primary.connection.id).toBe('conn_active');
    expect(route.fallbacks).toHaveLength(0);
  });

  it('resolves model_aliases and context-relay for >100k prompts', async () => {
    const { db, kv } = createTestEnv();
    db.aliases.push({
      id: 'alias_1',
      sourceModel: 'gpt-4o',
      targetModel: 'bansos/million-context',
      targetProvider: null,
      description: 'Remap to 1M free pool',
      isActive: true,
      createdAt: Date.now(),
    });
    db.connections.push(
      makeTestConnection({
        id: 'conn_groq',
        provider: 'groq',
        priority: 1,
        supportedModelsJson: JSON.stringify(['llama-3.3-70b-versatile']),
      }),
      makeTestConnection({
        id: 'conn_gemini_1m',
        provider: 'gemini',
        priority: 20,
        supportedModelsJson: JSON.stringify(['gemini-2.5-pro']),
      })
    );

    const route = await resolveRoute(db, kv, {
      requestedModel: 'gpt-4o',
      estimatedPromptTokens: 250_000,
      prefixHashInput: 'huge context',
    });

    expect(route.strategyUsed).toBe('context-relay');
    expect(route.primary.provider).toBe('gemini');
  });

  it('isolates multi-account connections across 16 deterministic SDK Fingerprint Personas', () => {
    expect(SDK_FINGERPRINT_POOL).toHaveLength(16);

    const slot0 = resolveAccountSdkPersona('conn_a', 'bigmodel', JSON.stringify({ personaSlot: 0 }));
    const slot2 = resolveAccountSdkPersona('conn_b', 'bigmodel', JSON.stringify({ personaSlot: 2 }));
    const slotWrap = resolveAccountSdkPersona('conn_c', 'bigmodel', JSON.stringify({ personaSlot: 18 }));

    expect(slot0.slot).toBe(0);
    expect(slot2.slot).toBe(2);
    expect(slotWrap.slot).toBe(2);
    expect(slot0.userAgent).not.toBe(slot2.userAgent);

    // Deterministic fallback when metadata_json is empty
    const det1 = resolveAccountSdkPersona('conn_deterministic_1', 'groq', '{}');
    const det2 = resolveAccountSdkPersona('conn_deterministic_1', 'groq', '{}');
    expect(det1.slot).toBe(det2.slot);
    expect(det1.userAgent).toBe(det2.userAgent);
  });
});
