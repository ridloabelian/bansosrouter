import { describe, expect, it } from 'vitest';
import {
  checkCandidateResilience,
  computeExponentialBackoffWithJitter,
  getProviderCircuitState,
  listActiveResilienceStates,
  parseRetryAfterMs,
  recordCandidateFailure,
  recordCandidateSuccess,
} from '../src/lib/resilience';
import { createTestEnv, makeTestConnection } from './helpers/mocks';

describe('3-Layer Resilience Engine (Circuit Breaker, Cooldown+Jitter, Per-Model Lockout)', () => {
  it('parses Retry-After delta seconds and HTTP dates accurately', () => {
    expect(parseRetryAfterMs('30')).toBe(30_000);
    expect(parseRetryAfterMs('99999')).toBe(3_600_000);
    expect(parseRetryAfterMs('invalid')).toBeNull();
    expect(parseRetryAfterMs(null)).toBeNull();

    const futureDate = new Date(Date.now() + 25_000).toUTCString();
    const parsedFuture = parseRetryAfterMs(futureDate);
    expect(parsedFuture).not.toBeNull();
    expect(parsedFuture ?? 0).toBeGreaterThan(15_000);
  });

  it('computes bounded exponential backoff with jitter', () => {
    const attempt1 = computeExponentialBackoffWithJitter(1);
    const attempt3 = computeExponentialBackoffWithJitter(3);
    expect(attempt1).toBeGreaterThanOrEqual(2_000);
    expect(attempt1).toBeLessThanOrEqual(3_500);
    expect(attempt3).toBeGreaterThanOrEqual(8_000);
    expect(attempt3).toBeLessThanOrEqual(9_500);
  });

  it('isolates Layer 3 Per-Model Lockout without disabling sibling models on the same connection', async () => {
    const { db, kv } = createTestEnv();
    db.connections.push(makeTestConnection({ id: 'conn_multi', provider: 'groq' }));

    const outcome = await recordCandidateFailure(kv, db, {
      provider: 'groq',
      connectionId: 'conn_multi',
      model: 'deepseek-r1-distill-llama-70b',
      statusCode: 429,
      errorMessage: 'Rate limit exceeded for model deepseek-r1-distill-llama-70b',
      isModelSpecificError: true,
    });

    expect(outcome.modelLocked).toBe(true);
    expect(outcome.circuitOpened).toBe(false);
    expect(outcome.cooldownAppliedMs).toBe(0);

    const lockedCheck = await checkCandidateResilience(
      kv,
      'groq',
      'conn_multi',
      'deepseek-r1-distill-llama-70b'
    );
    expect(lockedCheck.healthy).toBe(false);
    expect(lockedCheck.modelLocked).toBe(true);

    const siblingCheck = await checkCandidateResilience(
      kv,
      'groq',
      'conn_multi',
      'llama-3.3-70b-versatile'
    );
    expect(siblingCheck.healthy).toBe(true);
    expect(siblingCheck.modelLocked).toBe(false);
  });

  it('applies Layer 2 Connection Cooldown on account-wide 429 and resets on success', async () => {
    const { db, kv } = createTestEnv();
    db.connections.push(makeTestConnection({ id: 'conn_cd', provider: 'cerebras' }));

    const outcome = await recordCandidateFailure(kv, db, {
      provider: 'cerebras',
      connectionId: 'conn_cd',
      model: 'qwen-2.5-coder-32b',
      statusCode: 429,
      errorMessage: 'Too many requests across account',
      retryAfterHeader: '10',
    });

    expect(outcome.cooldownAppliedMs).toBeGreaterThanOrEqual(10_000);
    const blocked = await checkCandidateResilience(kv, 'cerebras', 'conn_cd', 'llama-3.3-70b');
    expect(blocked.healthy).toBe(false);
    expect(blocked.inCooldown).toBe(true);

    await recordCandidateSuccess(kv, db, {
      provider: 'cerebras',
      connectionId: 'conn_cd',
      model: 'llama-3.3-70b',
      latencyMs: 45,
      tokensUsed: 120,
      costUsd: 0,
    });

    const recovered = await checkCandidateResilience(kv, 'cerebras', 'conn_cd', 'llama-3.3-70b');
    expect(recovered.healthy).toBe(true);
    expect(db.connections[0].totalCostUsd).toBe(0);
  });

  it('opens Layer 1 Provider Circuit Breaker after 4 consecutive 5xx failures and lists states', async () => {
    const { db, kv } = createTestEnv();
    db.connections.push(makeTestConnection({ id: 'conn_5xx', provider: 'nvidia' }));

    for (let i = 0; i < 3; i++) {
      const res = await recordCandidateFailure(kv, db, {
        provider: 'nvidia',
        connectionId: 'conn_5xx',
        model: 'deepseek-ai/deepseek-v4-pro',
        statusCode: 503,
        errorMessage: 'Service temporarily unavailable',
      });
      expect(res.circuitOpened).toBe(false);
    }

    const fourth = await recordCandidateFailure(kv, db, {
      provider: 'nvidia',
      connectionId: 'conn_5xx',
      model: 'deepseek-ai/deepseek-v4-pro',
      statusCode: 503,
      errorMessage: 'Service temporarily unavailable',
    });
    expect(fourth.circuitOpened).toBe(true);

    const circuit = await getProviderCircuitState(kv, 'nvidia');
    expect(circuit.state).toBe('OPEN');

    const statusCheck = await checkCandidateResilience(
      kv,
      'nvidia',
      'conn_5xx',
      'deepseek-ai/deepseek-v4-pro'
    );
    expect(statusCheck.healthy).toBe(false);
    expect(statusCheck.circuitState).toBe('OPEN');

    const active = await listActiveResilienceStates(kv);
    expect(active.circuits.some((c) => c.provider === 'nvidia' && c.state === 'OPEN')).toBe(true);
    expect(active.cooldowns.length).toBeGreaterThan(0);
  });
});
