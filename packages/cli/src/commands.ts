import fs from 'node:fs';
import os from 'node:os';
import {
  SUPPORTED_HARNESSES,
  type CliConfig,
  type DoctorCheck,
  type DoctorReport,
  type HarnessId,
  type HarnessPlan,
} from './types';
import {
  loadCliConfig,
  normalizeWorkerUrl,
  saveCliConfig,
} from './config';
import {
  applyHarnessPlan,
  buildHarnessPlan,
  resolveHarnessTargetPath,
  undoHarnessSetup,
} from './adapters';

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface LoginParams {
  workerUrl: string;
  apiKey: string;
  combo?: string;
  configDir?: string;
  fetchImpl?: FetchLike;
}

export interface LoginResult {
  configPath: string;
  config: CliConfig;
  healthVersion: string;
  modelCount: number;
}

export async function runLogin(params: LoginParams): Promise<LoginResult> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const workerUrl = normalizeWorkerUrl(params.workerUrl);
  const apiKey = params.apiKey.trim();
  if (!apiKey) {
    throw new Error('API key is required (--key bansos_live_...)');
  }

  const healthRes = await fetchImpl(`${workerUrl}/api/health`);
  if (!healthRes.ok) {
    throw new Error(`Health check failed (${healthRes.status}) at ${workerUrl}/api/health`);
  }
  const health = (await healthRes.json()) as {
    name?: string;
    zeroCostLock?: boolean;
    version?: string;
  };
  if (health.name !== 'BansosRouter') {
    throw new Error(`Endpoint ${workerUrl} is not a BansosRouter gateway (got name=${health.name ?? 'unknown'})`);
  }

  const modelsRes = await fetchImpl(`${workerUrl}/v1/models`, {
    headers: { authorization: `Bearer ${apiKey}` },
  });
  if (!modelsRes.ok) {
    throw new Error(`API key verification failed (${modelsRes.status}) at ${workerUrl}/v1/models`);
  }
  const modelsJson = (await modelsRes.json()) as { data?: unknown[] };
  const modelCount = Array.isArray(modelsJson.data) ? modelsJson.data.length : 0;

  const config: CliConfig = {
    workerUrl,
    apiKey,
    defaultCombo: params.combo?.trim() || 'bansos/coding',
    updatedAt: new Date().toISOString(),
  };
  const configPath = saveCliConfig(config, params.configDir);

  return {
    configPath,
    config,
    healthVersion: health.version ?? 'unknown',
    modelCount,
  };
}

export interface SetupParams {
  harness: HarnessId;
  workerUrl?: string;
  apiKey?: string;
  combo?: string;
  dryRun?: boolean;
  undo?: boolean;
  homeDir?: string;
  configDir?: string;
}

export interface SetupResult {
  mode: 'applied' | 'dry-run' | 'undone';
  harness: HarnessId;
  targetPath: string;
  backupPath?: string | null;
  plan?: HarnessPlan;
  undoAction?: 'restored' | 'removed';
}

export function runSetup(params: SetupParams): SetupResult {
  if (params.undo) {
    const undone = undoHarnessSetup(params.harness, { configDir: params.configDir });
    return {
      mode: 'undone',
      harness: params.harness,
      targetPath: undone.targetPath,
      undoAction: undone.action,
    };
  }

  const saved = loadCliConfig(params.configDir);
  const workerUrl = params.workerUrl ?? saved?.workerUrl;
  const apiKey = params.apiKey ?? saved?.apiKey;
  const combo = params.combo ?? saved?.defaultCombo ?? 'bansos/coding';

  if (!workerUrl || !apiKey) {
    throw new Error(
      'Missing worker URL or API key. Run `bansosrouter login --url <url> --key <key>` first, or pass --url and --key directly.'
    );
  }

  const plan = buildHarnessPlan({
    harness: params.harness,
    workerUrl,
    apiKey,
    combo,
    homeDir: params.homeDir,
  });

  const applied = applyHarnessPlan(plan, {
    dryRun: params.dryRun,
    configDir: params.configDir,
  });

  return {
    mode: params.dryRun ? 'dry-run' : 'applied',
    harness: params.harness,
    targetPath: plan.targetPath,
    backupPath: applied.backupPath,
    plan,
  };
}

export interface DoctorParams {
  workerUrl?: string;
  apiKey?: string;
  homeDir?: string;
  configDir?: string;
  fetchImpl?: FetchLike;
}

export async function runDoctor(params: DoctorParams = {}): Promise<DoctorReport> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const homeDir = params.homeDir ?? os.homedir();
  const saved = loadCliConfig(params.configDir);
  const rawUrl = params.workerUrl ?? saved?.workerUrl;
  const apiKey = params.apiKey ?? saved?.apiKey;
  const checks: DoctorCheck[] = [];

  if (!rawUrl) {
    checks.push({
      name: 'config',
      status: 'fail',
      detail: 'No Worker URL configured. Run `bansosrouter login --url <url> --key <key>`.',
    });
    return { ok: false, workerUrl: '', checks };
  }

  const workerUrl = normalizeWorkerUrl(rawUrl);
  checks.push({
    name: 'config',
    status: apiKey ? 'pass' : 'warn',
    detail: apiKey ? `Target ${workerUrl} with API key configured` : `Target ${workerUrl} (no API key)`,
  });

  // 1. /api/health
  try {
    const res = await fetchImpl(`${workerUrl}/api/health`);
    if (!res.ok) {
      checks.push({ name: 'health', status: 'fail', detail: `HTTP ${res.status} from /api/health` });
    } else {
      const json = (await res.json()) as {
        name?: string;
        zeroCostLock?: boolean;
        version?: string;
        features?: { inboundDlp?: boolean; freeProvidersCatalog?: number };
      };
      const dlpNote = json.features?.inboundDlp ? 'inbound DLP active' : 'inbound DLP unknown';
      checks.push({
        name: 'health',
        status: json.name === 'BansosRouter' ? 'pass' : 'warn',
        detail: `${json.name ?? 'Unknown'} v${json.version ?? '?'} ($0 lock=${String(json.zeroCostLock)}, ${dlpNote})`,
      });
    }
  } catch (err) {
    checks.push({
      name: 'health',
      status: 'fail',
      detail: err instanceof Error ? err.message : 'Network error reaching /api/health',
    });
  }

  // 2. /v1/models
  if (apiKey) {
    try {
      const res = await fetchImpl(`${workerUrl}/v1/models`, {
        headers: { authorization: `Bearer ${apiKey}` },
      });
      if (!res.ok) {
        checks.push({ name: 'auth_models', status: 'fail', detail: `HTTP ${res.status} from /v1/models` });
      } else {
        const json = (await res.json()) as { data?: unknown[] };
        checks.push({
          name: 'auth_models',
          status: 'pass',
          detail: `Authenticated cleanly (${Array.isArray(json.data) ? json.data.length : 0} models/combos available)`,
        });
      }
    } catch (err) {
      checks.push({
        name: 'auth_models',
        status: 'fail',
        detail: err instanceof Error ? err.message : 'Network error reaching /v1/models',
      });
    }

    // 3. Ping bansos/fast
    try {
      const start = Date.now();
      const res = await fetchImpl(`${workerUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: 'bansos/fast',
          max_tokens: 16,
          messages: [{ role: 'user', content: 'ping' }],
        }),
      });
      const elapsed = Date.now() - start;
      if (!res.ok) {
        checks.push({
          name: 'fast_ping',
          status: 'fail',
          detail: `HTTP ${res.status} on bansos/fast ping (${elapsed}ms)`,
        });
      } else {
        const provider = res.headers.get('X-BansosRouter-Provider') ?? 'unknown';
        const dlpMode = res.headers.get('X-BansosRouter-DLP-Mode') ?? 'n/a';
        checks.push({
          name: 'fast_ping',
          status: 'pass',
          detail: `200 OK via ${provider} in ${elapsed}ms (DLP=${dlpMode})`,
        });
      }
    } catch (err) {
      checks.push({
        name: 'fast_ping',
        status: 'fail',
        detail: err instanceof Error ? err.message : 'Network error during bansos/fast ping',
      });
    }
  }

  // 4. Local harness config sync check
  for (const harness of SUPPORTED_HARNESSES) {
    const targetPath = resolveHarnessTargetPath(harness, homeDir);
    if (!fs.existsSync(targetPath)) {
      checks.push({
        name: `harness:${harness}`,
        status: 'warn',
        detail: `Not configured (${targetPath})`,
      });
      continue;
    }
    const content = fs.readFileSync(targetPath, 'utf8');
    const synced = content.includes(workerUrl);
    checks.push({
      name: `harness:${harness}`,
      status: synced ? 'pass' : 'warn',
      detail: synced ? `Synced to ${workerUrl}` : `Exists but points elsewhere (${targetPath})`,
    });
  }

  const ok = !checks.some((c) => c.status === 'fail');
  return { ok, workerUrl, checks };
}
