import type {
  D1Database,
  D1ExecResult,
  D1Meta,
  D1PreparedStatement,
  D1Result,
  FlareRouteEnv,
  KVListResult,
  KVNamespace,
  KVPutOptions,
  WorkerExecutionContext,
} from '../../src/types/env';
import type {
  ApiKeyRow,
  ComboRow,
  DomainBudgetRow,
  ModelAliasRow,
  ProviderConnectionRow,
  SettingRow,
  UsageLogRow,
  WebhookRow,
} from '../../src/db/schema';

interface StoredKvEntry {
  value: string;
  expiresAt: number | null;
  metadata?: Record<string, unknown> | null;
}

export class MockKVNamespace implements KVNamespace {
  private readonly store = new Map<string, StoredKvEntry>();

  get(key: string, options?: { type?: 'text'; cacheTtl?: number }): Promise<string | null>;
  get<ExpectedValue = unknown>(key: string, type: 'json'): Promise<ExpectedValue | null>;
  get(key: string, type: 'arrayBuffer'): Promise<ArrayBuffer | null>;
  async get(
    key: string,
    typeOrOpts?: 'json' | 'arrayBuffer' | { type?: 'text'; cacheTtl?: number }
  ): Promise<unknown> {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== null && Date.now() >= entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    if (typeOrOpts === 'json') {
      return JSON.parse(entry.value) as unknown;
    }
    if (typeOrOpts === 'arrayBuffer') {
      return new TextEncoder().encode(entry.value).buffer;
    }
    return entry.value;
  }

  async put(
    key: string,
    value: string | ArrayBuffer | ArrayBufferView | ReadableStream,
    options?: KVPutOptions
  ): Promise<void> {
    let serialized: string;
    if (typeof value === 'string') {
      serialized = value;
    } else if (value instanceof ArrayBuffer) {
      serialized = new TextDecoder().decode(value);
    } else if (ArrayBuffer.isView(value)) {
      serialized = new TextDecoder().decode(value);
    } else {
      serialized = '';
    }

    const expiresAt =
      typeof options?.expiration === 'number'
        ? options.expiration * 1000
        : typeof options?.expirationTtl === 'number'
          ? Date.now() + options.expirationTtl * 1000
          : null;

    this.store.set(key, {
      value: serialized,
      expiresAt,
      metadata: options?.metadata ?? null,
    });
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }

  async list<Metadata = unknown>(options?: {
    prefix?: string;
    limit?: number;
    cursor?: string;
  }): Promise<KVListResult<Metadata>> {
    const now = Date.now();
    const prefix = options?.prefix ?? '';
    const limit = options?.limit ?? 1000;
    const keys: Array<{ name: string; expiration?: number; metadata?: Metadata }> = [];

    for (const [k, entry] of this.store.entries()) {
      if (entry.expiresAt !== null && now >= entry.expiresAt) {
        this.store.delete(k);
        continue;
      }
      if (prefix && !k.startsWith(prefix)) continue;
      keys.push({
        name: k,
        expiration: entry.expiresAt !== null ? Math.floor(entry.expiresAt / 1000) : undefined,
        metadata: entry.metadata as Metadata | undefined,
      });
      if (keys.length >= limit) break;
    }

    return {
      keys,
      list_complete: true,
    };
  }
}

function makeMeta(changes = 0): D1Meta {
  return {
    duration: 1,
    last_row_id: 1,
    changed_db: changes > 0,
    changes,
  };
}

class MockD1PreparedStatement implements D1PreparedStatement {
  private bindings: unknown[] = [];

  constructor(
    private readonly db: MockD1Database,
    private readonly query: string
  ) {}

  bind(...values: unknown[]): D1PreparedStatement {
    this.bindings = values;
    return this;
  }

  async first<T = unknown>(colName?: string): Promise<T | null> {
    const rows = this.db.executeSelect(this.query, this.bindings);
    if (rows.length === 0) return null;
    const row = rows[0];
    if (colName) {
      return (row[colName] ?? null) as T | null;
    }
    return row as T;
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const changes = this.db.executeWrite(this.query, this.bindings);
    return {
      results: [],
      success: true,
      meta: makeMeta(changes),
    };
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const rows = this.db.executeSelect(this.query, this.bindings);
    return {
      results: rows as T[],
      success: true,
      meta: makeMeta(0),
    };
  }

  async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[] | [string[], ...T[]]> {
    const rows = this.db.executeSelect(this.query, this.bindings);
    const cols = rows.length > 0 ? Object.keys(rows[0]) : [];
    const tuples = rows.map((r) => cols.map((c) => r[c])) as T[];
    if (options?.columnNames) {
      return [cols, ...tuples] as [string[], ...T[]];
    }
    return tuples;
  }
}

export class MockD1Database implements D1Database {
  public connections: ProviderConnectionRow[] = [];
  public combos: ComboRow[] = [];
  public aliases: ModelAliasRow[] = [];
  public apiKeys: ApiKeyRow[] = [];
  public usageLogs: UsageLogRow[] = [];
  public domainBudgets: DomainBudgetRow[] = [];
  public webhooks: WebhookRow[] = [];
  public settings: SettingRow[] = [];

  constructor(withGlobalBudget = true) {
    if (withGlobalBudget) {
      this.domainBudgets.push({
        id: 'budget-global',
        domain: 'global',
        dailyLimitUsd: 50,
        monthlyLimitUsd: 500,
        spentTodayUsd: 0,
        spentMonthUsd: 0,
        alertThresholdPercent: 80,
        hardCapEnabled: true,
        updatedAt: Date.now(),
      });
    }
  }

  prepare(query: string): D1PreparedStatement {
    return new MockD1PreparedStatement(this, query);
  }

  async dump(): Promise<ArrayBuffer> {
    return new ArrayBuffer(0);
  }

  async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    const results: D1Result<T>[] = [];
    for (const stmt of statements) {
      results.push(await stmt.run<T>());
    }
    return results;
  }

  async exec(_query: string): Promise<D1ExecResult> {
    return { count: 0, duration: 1 };
  }

  executeSelect(query: string, params: unknown[]): Array<Record<string, unknown>> {
    const sql = query.replace(/\s+/g, ' ').trim();

    if (sql.includes('FROM domain_budgets')) {
      if (sql.includes("WHERE domain = 'global'")) {
        const found = this.domainBudgets.find((b) => b.domain === 'global');
        return found ? [{ ...found }] : [];
      }
      return this.domainBudgets.map((b) => ({ ...b }));
    }

    if (sql.includes('FROM model_aliases')) {
      if (sql.includes('WHERE source_model = ? AND is_active = 1')) {
        const src = String(params[0] ?? '');
        const found = this.aliases.find((a) => a.sourceModel === src && Boolean(a.isActive));
        return found ? [{ ...found }] : [];
      }
      if (sql.includes('WHERE is_active = 1')) {
        return this.aliases.filter((a) => Boolean(a.isActive)).map((a) => ({ ...a }));
      }
      return this.aliases.map((a) => ({ ...a }));
    }

    if (sql.includes('FROM combos')) {
      if (sql.includes('WHERE slug = ? AND is_active = 1')) {
        const slug = String(params[0] ?? '');
        const found = this.combos.find((c) => c.slug === slug && Boolean(c.isActive));
        return found ? [{ ...found }] : [];
      }
      if (sql.includes('WHERE is_active = 1')) {
        return this.combos.filter((c) => Boolean(c.isActive)).map((c) => ({ ...c }));
      }
      return this.combos.map((c) => ({ ...c }));
    }

    if (sql.includes('FROM provider_connections')) {
      if (sql.includes("WHERE status NOT IN ('disabled', 'paused')")) {
        return this.connections
          .filter((c) => c.status !== 'disabled' && c.status !== 'paused')
          .sort((a, b) => a.priority - b.priority || a.avgLatencyMs - b.avgLatencyMs)
          .map((c) => ({ ...c }));
      }
      if (sql.includes("WHERE provider = 'mistral' AND status = 'active'")) {
        const found = this.connections.find(
          (c) => c.provider === 'mistral' && c.status === 'active'
        );
        return found ? [{ ...found }] : [];
      }
      if (sql.includes('WHERE provider = ?')) {
        const provider = String(params[0] ?? '');
        return this.connections.filter((c) => c.provider === provider).map((c) => ({ ...c }));
      }
      if (sql.includes('WHERE id = ?')) {
        const id = String(params[0] ?? '');
        const found = this.connections.find((c) => c.id === id);
        return found ? [{ ...found }] : [];
      }
      return this.connections
        .slice()
        .sort((a, b) => a.priority - b.priority || b.createdAt - a.createdAt)
        .map((c) => ({ ...c }));
    }

    if (sql.includes('FROM api_keys')) {
      if (sql.includes('WHERE key_hash = ? AND is_active = 1')) {
        const keyHash = String(params[0] ?? '');
        const found = this.apiKeys.find((k) => k.keyHash === keyHash && Boolean(k.isActive));
        return found ? [{ ...found }] : [];
      }
      return this.apiKeys.map((k) => ({ ...k }));
    }

    if (sql.includes('FROM settings')) {
      if (sql.includes('WHERE key IN')) {
        const allowed = new Set([
          'default_routing_strategy',
          'default_compression_profile',
          'auto_sanitize_output',
          'inbound_dlp_mode',
        ]);
        return this.settings.filter((s) => allowed.has(s.key)).map((s) => ({ ...s }));
      }
      return this.settings.map((s) => ({ ...s }));
    }

    if (sql.includes('FROM webhooks')) {
      if (sql.includes('WHERE is_active = 1')) {
        return this.webhooks.filter((w) => Boolean(w.isActive)).map((w) => ({ ...w }));
      }
      return this.webhooks.map((w) => ({ ...w }));
    }

    if (sql.includes('FROM usage_logs')) {
      if (sql.includes('COUNT(*) AS totalRequests')) {
        const totalRequests = this.usageLogs.length;
        const totalTokens = this.usageLogs.reduce(
          (acc, l) => acc + l.promptTokens + l.completionTokens,
          0
        );
        const totalTokensSaved = this.usageLogs.reduce((acc, l) => acc + l.tokensSaved, 0);
        const totalCachedTokens = this.usageLogs.reduce((acc, l) => acc + l.cachedTokens, 0);
        const avgLatencyMs =
          totalRequests > 0
            ? this.usageLogs.reduce((acc, l) => acc + l.latencyMs, 0) / totalRequests
            : 0;
        return [
          {
            totalRequests,
            totalTokens,
            totalTokensSaved,
            totalCachedTokens,
            totalCostUsd: 0,
            avgLatencyMs,
          },
        ];
      }
      return this.usageLogs.slice(0, 40).map((l) => ({ ...l }));
    }

    return [];
  }

  executeWrite(query: string, params: unknown[]): number {
    const sql = query.replace(/\s+/g, ' ').trim();

    if (sql.startsWith('CREATE TABLE IF NOT EXISTS')) {
      return 0;
    }

    if (sql.startsWith('INSERT OR IGNORE INTO combos')) {
      const [id, slug, name, description, strategy, createdAt, updatedAt] = params as [
        string,
        string,
        string,
        string,
        string,
        number,
        number,
      ];
      if (!this.combos.some((c) => c.slug === slug)) {
        this.combos.push({
          id,
          slug,
          name,
          description,
          strategy,
          candidatesJson: '[]',
          judgeModel: null,
          judgeConnectionId: null,
          maxContextThreshold: 128000,
          relayTargetModel: null,
          compressionProfile: 'balanced',
          customCompressionLayersJson: '[]',
          sanitizeOutput: true,
          cacheTtlSeconds: 0,
          isSystem: true,
          isActive: true,
          createdAt,
          updatedAt,
        });
        return 1;
      }
      return 0;
    }

    if (sql.startsWith('INSERT OR IGNORE INTO domain_budgets')) {
      const [updatedAt] = params as [number];
      if (!this.domainBudgets.some((b) => b.domain === 'global')) {
        this.domainBudgets.push({
          id: 'budget-global',
          domain: 'global',
          dailyLimitUsd: 50,
          monthlyLimitUsd: 500,
          spentTodayUsd: 0,
          spentMonthUsd: 0,
          alertThresholdPercent: 80,
          hardCapEnabled: true,
          updatedAt,
        });
        return 1;
      }
      return 0;
    }

    if (sql.startsWith('INSERT INTO provider_connections')) {
      const [
        id,
        name,
        provider,
        authType,
        encryptedCredentials,
        accountLabel,
        baseUrl,
        priority,
        weight,
        tosRisk,
        dailyTokenLimit,
        windowTokenLimit,
        windowResetAt,
        supportedModelsJson,
        metadataJson,
        createdAt,
        updatedAt,
      ] = params as [
        string,
        string,
        string,
        string,
        string,
        string,
        string | null,
        number,
        number,
        string,
        number,
        number,
        number,
        string,
        string,
        number,
        number,
      ];
      this.connections.push({
        id,
        name,
        provider,
        authType,
        encryptedCredentials,
        accountLabel,
        baseUrl,
        priority,
        weight,
        tier: 'free',
        tosRisk,
        dailyTokenLimit,
        tokensUsedToday: 0,
        windowTokenLimit,
        tokensUsedWindow: 0,
        windowResetAt,
        tokenExpiresAt: null,
        status: 'active',
        consecutiveFailures: 0,
        avgLatencyMs: 350,
        totalRequests: 0,
        totalTokens: 0,
        totalCostUsd: 0,
        supportedModelsJson,
        metadataJson,
        lastUsedAt: null,
        lastError: null,
        createdAt,
        updatedAt,
      });
      return 1;
    }

    if (sql.startsWith('INSERT OR REPLACE INTO provider_connections')) {
      const [
        id,
        name,
        provider,
        authType,
        encryptedCredentials,
        accountLabel,
        priority,
        tier,
        tosRisk,
        dailyTokenLimit,
        windowTokenLimit,
        windowResetAt,
        tokenExpiresAt,
        supportedModelsJson,
        metadataJson,
        createdAt,
        updatedAt,
      ] = params as [
        string,
        string,
        string,
        string,
        string,
        string,
        number,
        string,
        string,
        number,
        number,
        number,
        number,
        string,
        string,
        number,
        number,
      ];
      this.connections = this.connections.filter((c) => c.id !== id);
      this.connections.push({
        id,
        name,
        provider,
        authType,
        encryptedCredentials,
        accountLabel,
        baseUrl: null,
        priority,
        weight: 100,
        tier,
        tosRisk,
        dailyTokenLimit,
        tokensUsedToday: 8400,
        windowTokenLimit,
        tokensUsedWindow: 2400,
        windowResetAt,
        tokenExpiresAt,
        status: 'active',
        consecutiveFailures: 0,
        avgLatencyMs: 185,
        totalRequests: 0,
        totalTokens: 0,
        totalCostUsd: 0,
        supportedModelsJson,
        metadataJson,
        lastUsedAt: null,
        lastError: null,
        createdAt,
        updatedAt,
      });
      return 1;
    }

    if (sql.startsWith('UPDATE provider_connections SET status = COALESCE')) {
      const [
        status,
        name,
        priority,
        weight,
        dailyTokenLimit,
        windowTokenLimit,
        supportedModelsJson,
        metadataJson,
        baseUrl,
        updatedAt,
        id,
      ] = params as [
        string | null,
        string | null,
        number | null,
        number | null,
        number | null,
        number | null,
        string | null,
        string,
        string | null,
        number,
        string,
      ];
      const conn = this.connections.find((c) => c.id === id);
      if (!conn) return 0;
      if (status !== null) conn.status = status;
      if (name !== null) conn.name = name;
      if (priority !== null) conn.priority = priority;
      if (weight !== null) conn.weight = weight;
      if (dailyTokenLimit !== null) conn.dailyTokenLimit = dailyTokenLimit;
      if (windowTokenLimit !== null) conn.windowTokenLimit = windowTokenLimit;
      if (supportedModelsJson !== null) conn.supportedModelsJson = supportedModelsJson;
      conn.metadataJson = metadataJson;
      if (baseUrl !== null) conn.baseUrl = baseUrl;
      conn.updatedAt = updatedAt;
      return 1;
    }

    if (sql.includes("UPDATE provider_connections SET status = 'active', consecutive_failures = 0, avg_latency_ms =")) {
      const [latencyMs, t1, t2, t3, costUsd, lastUsedAt, updatedAt, id] = params as [
        number,
        number,
        number,
        number,
        number,
        number,
        number,
        string,
      ];
      const conn = this.connections.find((c) => c.id === id);
      if (!conn) return 0;
      conn.status = 'active';
      conn.consecutiveFailures = 0;
      conn.avgLatencyMs = Number((conn.avgLatencyMs * 0.7 + latencyMs * 0.3).toFixed(1));
      conn.totalRequests += 1;
      conn.totalTokens += t1;
      conn.tokensUsedToday += t2;
      conn.tokensUsedWindow += t3;
      conn.totalCostUsd = Number((conn.totalCostUsd + costUsd).toFixed(6));
      conn.lastUsedAt = lastUsedAt;
      conn.updatedAt = updatedAt;
      return 1;
    }

    if (sql.includes('UPDATE provider_connections SET consecutive_failures = consecutive_failures + 1')) {
      const [circuitOpened, cooldownAppliedMs, lastError, updatedAt, id] = params as [
        number,
        number,
        string,
        number,
        string,
      ];
      const conn = this.connections.find((c) => c.id === id);
      if (!conn) return 0;
      conn.consecutiveFailures += 1;
      if (circuitOpened === 1) conn.status = 'circuit_open';
      else if (cooldownAppliedMs > 0) conn.status = 'cooldown';
      conn.lastError = lastError;
      conn.updatedAt = updatedAt;
      return 1;
    }

    if (sql.includes('UPDATE provider_connections SET avg_latency_ms = ?, last_error = NULL')) {
      const [latencyMs, updatedAt, id] = params as [number, number, string];
      const conn = this.connections.find((c) => c.id === id);
      if (!conn) return 0;
      conn.avgLatencyMs = latencyMs;
      conn.lastError = null;
      conn.consecutiveFailures = 0;
      conn.updatedAt = updatedAt;
      return 1;
    }

    if (sql.includes('UPDATE provider_connections SET last_error = ?')) {
      const [lastError, updatedAt, id] = params as [string, number, string];
      const conn = this.connections.find((c) => c.id === id);
      if (!conn) return 0;
      conn.lastError = lastError;
      conn.updatedAt = updatedAt;
      return 1;
    }

    if (sql.includes("UPDATE provider_connections SET status = 'active', consecutive_failures = 0")) {
      for (const conn of this.connections) {
        conn.status = 'active';
        conn.consecutiveFailures = 0;
      }
      return this.connections.length;
    }

    if (sql.startsWith('DELETE FROM provider_connections WHERE id = ?')) {
      const id = String(params[0] ?? '');
      const before = this.connections.length;
      this.connections = this.connections.filter((c) => c.id !== id);
      return before - this.connections.length;
    }

    if (sql.startsWith('INSERT INTO api_keys')) {
      const [
        id,
        name,
        keyPrefix,
        keyHash,
        dailyBudgetUsd,
        monthlyBudgetUsd,
        quotaSharePercent,
        rateLimitRpm,
        allowedModelsJson,
        defaultStrategy,
        compressionProfile,
        piiGuardEnabled,
        createdAt,
      ] = params as [
        string,
        string,
        string,
        string,
        number,
        number,
        number,
        number,
        string,
        string,
        string,
        number,
        number,
      ];
      this.apiKeys.push({
        id,
        name,
        keyPrefix,
        keyHash,
        dailyBudgetUsd,
        monthlyBudgetUsd,
        spentTodayUsd: 0,
        spentMonthUsd: 0,
        quotaSharePercent,
        rateLimitRpm,
        allowedModelsJson,
        defaultStrategy,
        compressionProfile,
        compressionLayersJson: '["session-dedup","ccr","lite","rtk","responses-tool","headroom"]',
        piiGuardEnabled: Boolean(piiGuardEnabled),
        totalRequests: 0,
        totalTokensSaved: 0,
        isActive: true,
        expiresAt: null,
        lastUsedAt: null,
        createdAt,
      });
      return 1;
    }

    if (sql.startsWith('DELETE FROM api_keys WHERE id = ?')) {
      const id = String(params[0] ?? '');
      const before = this.apiKeys.length;
      this.apiKeys = this.apiKeys.filter((k) => k.id !== id);
      return before - this.apiKeys.length;
    }

    if (sql.startsWith('UPDATE api_keys SET spent_today_usd =')) {
      const [c1, c2, tokensSaved, lastUsedAt, id] = params as [
        number,
        number,
        number,
        number,
        string,
      ];
      const key = this.apiKeys.find((k) => k.id === id);
      if (!key) return 0;
      key.spentTodayUsd = Number((key.spentTodayUsd + c1).toFixed(6));
      key.spentMonthUsd = Number((key.spentMonthUsd + c2).toFixed(6));
      key.totalRequests += 1;
      key.totalTokensSaved += tokensSaved;
      key.lastUsedAt = lastUsedAt;
      return 1;
    }

    if (sql.startsWith('INSERT INTO usage_logs')) {
      const [
        id,
        requestId,
        apiKeyId,
        connectionId,
        provider,
        modelRequested,
        modelUsed,
        strategyUsed,
        inboundProtocol,
        upstreamProtocol,
        promptTokens,
        completionTokens,
        cachedTokens,
        tokensSaved,
        compressionLayersJson,
        costUsd,
        latencyMs,
        statusCode,
        isStream,
        createdAt,
      ] = params as [
        string,
        string,
        string | null,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        number,
        number,
        number,
        number,
        string,
        number,
        number,
        number,
        number,
        number,
      ];
      this.usageLogs.unshift({
        id,
        requestId,
        apiKeyId,
        connectionId,
        provider,
        modelRequested,
        modelUsed,
        strategyUsed,
        inboundProtocol,
        upstreamProtocol,
        promptTokens,
        completionTokens,
        cachedTokens,
        tokensSaved,
        compressionLayersJson,
        costUsd,
        latencyMs,
        statusCode,
        isStream: Boolean(isStream),
        cacheHit: false,
        redactedCount: 0,
        errorMessage: null,
        createdAt,
      });
      return 1;
    }

    if (sql.startsWith('UPDATE domain_budgets')) {
      const [c1, c2, updatedAt] = params as [number, number, number];
      const b = this.domainBudgets.find((d) => d.domain === 'global');
      if (!b) return 0;
      b.spentTodayUsd = Number((b.spentTodayUsd + c1).toFixed(6));
      b.spentMonthUsd = Number((b.spentMonthUsd + c2).toFixed(6));
      b.updatedAt = updatedAt;
      return 1;
    }

    if (sql.startsWith('INSERT OR REPLACE INTO model_aliases')) {
      const [id, sourceModel, targetModel, targetProvider, description, createdAt] = params as [
        string,
        string,
        string,
        string | null,
        string,
        number,
      ];
      this.aliases = this.aliases.filter((a) => a.sourceModel !== sourceModel);
      this.aliases.push({
        id,
        sourceModel,
        targetModel,
        targetProvider,
        description,
        isActive: true,
        createdAt,
      });
      return 1;
    }

    if (sql.startsWith('DELETE FROM model_aliases WHERE id = ?')) {
      const id = String(params[0] ?? '');
      const before = this.aliases.length;
      this.aliases = this.aliases.filter((a) => a.id !== id);
      return before - this.aliases.length;
    }

    if (sql.startsWith('INSERT INTO webhooks')) {
      const [id, name, type, targetUrl, secretHeader, eventsJson, createdAt] = params as [
        string,
        string,
        string,
        string,
        string | null,
        string,
        number,
      ];
      this.webhooks.push({
        id,
        name,
        type,
        targetUrl,
        secretHeader,
        eventsJson,
        isActive: true,
        lastTriggeredAt: null,
        lastStatus: null,
        createdAt,
      });
      return 1;
    }

    if (sql.startsWith('DELETE FROM webhooks WHERE id = ?')) {
      const id = String(params[0] ?? '');
      const before = this.webhooks.length;
      this.webhooks = this.webhooks.filter((w) => w.id !== id);
      return before - this.webhooks.length;
    }

    if (sql.startsWith('INSERT OR REPLACE INTO settings')) {
      const [key, valueJson, description, updatedAt] = params as [
        string,
        string,
        string,
        number,
      ];
      this.settings = this.settings.filter((s) => s.key !== key);
      this.settings.push({ key, valueJson, description, updatedAt });
      return 1;
    }

    if (sql.startsWith('INSERT OR REPLACE INTO combos')) {
      const [
        id,
        slug,
        name,
        description,
        strategy,
        candidatesJson,
        judgeModel,
        maxContextThreshold,
        relayTargetModel,
        compressionProfile,
        sanitizeOutput,
        cacheTtlSeconds,
        createdAt,
        updatedAt,
      ] = params as [
        string,
        string,
        string,
        string,
        string,
        string,
        string | null,
        number,
        string | null,
        string,
        number,
        number,
        number,
        number,
      ];
      this.combos = this.combos.filter((c) => c.slug !== slug);
      this.combos.push({
        id,
        slug,
        name,
        description,
        strategy,
        candidatesJson,
        judgeModel,
        judgeConnectionId: null,
        maxContextThreshold,
        relayTargetModel,
        compressionProfile,
        customCompressionLayersJson: '[]',
        sanitizeOutput: Boolean(sanitizeOutput),
        cacheTtlSeconds,
        isSystem: false,
        isActive: true,
        createdAt,
        updatedAt,
      });
      return 1;
    }

    return 0;
  }
}

export interface MockExecutionContext extends WorkerExecutionContext {
  waitUntilPromises: Promise<unknown>[];
  flush(): Promise<void>;
}

export function createMockExecutionContext(): MockExecutionContext {
  const waitUntilPromises: Promise<unknown>[] = [];
  return {
    waitUntilPromises,
    waitUntil(promise: Promise<unknown>): void {
      waitUntilPromises.push(promise);
    },
    passThroughOnException(): void {},
    props: {},
    async flush(): Promise<void> {
      await Promise.allSettled(waitUntilPromises);
    },
  };
}

export function createTestEnv(overrides?: Partial<FlareRouteEnv>): {
  env: FlareRouteEnv;
  db: MockD1Database;
  kv: MockKVNamespace;
} {
  const db = new MockD1Database(true);
  const kv = new MockKVNamespace();
  const env: FlareRouteEnv = {
    DB: db,
    FLAREROUTE_KV: kv,
    ENCRYPTION_SECRET: 'test-bansosrouter-aes-256-secret-32bytes!',
    ADMIN_PASSWORD: 'test-admin-password-2026',
    FLAREROUTE_VERSION: '1.0.0-bansos-test',
    DEFAULT_ROUTING_STRATEGY: 'thrifty',
    DEFAULT_COMPRESSION_PROFILE: 'balanced',
    ...overrides,
  };
  return { env, db, kv };
}

export function makeTestConnection(
  overrides: Partial<ProviderConnectionRow> & Pick<ProviderConnectionRow, 'id' | 'provider'>
): ProviderConnectionRow {
  const now = Date.now();
  return {
    name: `${overrides.provider} Test Account`,
    authType: 'api_key',
    encryptedCredentials: JSON.stringify({ apiKey: 'bansos-demo-free-key' }),
    accountLabel: 'test@bansos.dev',
    baseUrl: null,
    priority: 50,
    weight: 100,
    tier: 'free',
    tosRisk: 'safe',
    dailyTokenLimit: 1_000_000,
    tokensUsedToday: 0,
    windowTokenLimit: 250_000,
    tokensUsedWindow: 0,
    windowResetAt: now + 3_600_000,
    tokenExpiresAt: null,
    status: 'active',
    consecutiveFailures: 0,
    avgLatencyMs: 120,
    totalRequests: 0,
    totalTokens: 0,
    totalCostUsd: 0,
    supportedModelsJson: '[]',
    metadataJson: '{}',
    lastUsedAt: null,
    lastError: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}
