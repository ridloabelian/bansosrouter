import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BANSOS_VIRTUAL_COMBOS,
  type HarnessId,
  type HarnessPlan,
} from './types';
import {
  createHarnessBackup,
  loadLatestHarnessBackup,
  normalizeWorkerUrl,
} from './config';

const CODEX_MARKER_START = '# >>> bansosrouter >>>';
const CODEX_MARKER_END = '# <<< bansosrouter <<<';

export function resolveHarnessTargetPath(harness: HarnessId, homeDir = os.homedir()): string {
  switch (harness) {
    case 'claude-code':
      return path.join(homeDir, '.claude', 'settings.json');
    case 'opencode':
      return path.join(homeDir, '.config', 'opencode', 'opencode.json');
    case 'codex':
      return path.join(homeDir, '.codex', 'config.toml');
    case 'cline':
      return path.join(homeDir, '.cline', 'bansosrouter.json');
  }
}

function readJsonObject(filePath: string): { raw: string | null; data: Record<string, unknown> } {
  if (!fs.existsSync(filePath)) {
    return { raw: null, data: {} };
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  if (!raw.trim()) {
    return { raw, data: {} };
  }
  const parsed = JSON.parse(raw) as unknown;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Expected JSON object in ${filePath}`);
  }
  return { raw, data: parsed as Record<string, unknown> };
}

function escapeTomlString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function upsertManagedTomlBlock(existing: string, block: string): string {
  const startIdx = existing.indexOf(CODEX_MARKER_START);
  const endIdx = existing.indexOf(CODEX_MARKER_END);

  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = existing.slice(0, startIdx).trimEnd();
    const after = existing.slice(endIdx + CODEX_MARKER_END.length).trimStart();
    const parts = [before, block, after].filter((part) => part.length > 0);
    return `${parts.join('\n\n')}\n`;
  }

  const trimmed = existing.trimEnd();
  return trimmed.length > 0 ? `${trimmed}\n\n${block}\n` : `${block}\n`;
}

export function buildHarnessPlan(params: {
  harness: HarnessId;
  workerUrl: string;
  apiKey: string;
  combo?: string;
  homeDir?: string;
}): HarnessPlan {
  const homeDir = params.homeDir ?? os.homedir();
  const workerUrl = normalizeWorkerUrl(params.workerUrl);
  const combo = params.combo?.trim() || 'bansos/coding';
  const targetPath = resolveHarnessTargetPath(params.harness, homeDir);

  if (params.harness === 'claude-code') {
    const { raw, data } = readJsonObject(targetPath);
    const existingEnv =
      typeof data.env === 'object' && data.env !== null && !Array.isArray(data.env)
        ? (data.env as Record<string, unknown>)
        : {};

    const next = {
      ...data,
      env: {
        ...existingEnv,
        ANTHROPIC_BASE_URL: workerUrl,
        ANTHROPIC_AUTH_TOKEN: params.apiKey,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: 'bansos/fast',
        ANTHROPIC_DEFAULT_SONNET_MODEL: combo,
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'bansos/reasoning',
      },
    };

    return {
      harness: 'claude-code',
      targetPath,
      format: 'json',
      beforeContent: raw,
      afterContent: `${JSON.stringify(next, null, 2)}\n`,
      summary: `Wired Claude Code tiered models (Haiku->bansos/fast, Sonnet->${combo}, Opus->bansos/reasoning) to ${workerUrl}`,
      notes: ['Restart any running `claude` session to load the updated environment.'],
    };
  }

  if (params.harness === 'opencode') {
    const { raw, data } = readJsonObject(targetPath);
    const existingProviders =
      typeof data.provider === 'object' && data.provider !== null && !Array.isArray(data.provider)
        ? (data.provider as Record<string, unknown>)
        : {};

    const modelsMap: Record<string, { name: string }> = {};
    for (const item of BANSOS_VIRTUAL_COMBOS) {
      modelsMap[item.id] = { name: item.name };
    }

    const next = {
      $schema: (typeof data.$schema === 'string' && data.$schema) || 'https://opencode.ai/config.json',
      ...data,
      model: (typeof data.model === 'string' && data.model) || `bansosrouter/${combo}`,
      provider: {
        ...existingProviders,
        bansosrouter: {
          npm: '@ai-sdk/openai-compatible',
          name: 'BansosRouter (Rp 0 Free-Tier Edge)',
          options: {
            baseURL: `${workerUrl}/v1`,
            apiKey: params.apiKey,
          },
          models: modelsMap,
        },
      },
    };

    return {
      harness: 'opencode',
      targetPath,
      format: 'json',
      beforeContent: raw,
      afterContent: `${JSON.stringify(next, null, 2)}\n`,
      summary: `Registered BansosRouter provider with ${BANSOS_VIRTUAL_COMBOS.length} virtual combos in OpenCode`,
      notes: [`Run \`opencode\` and select \`bansosrouter/${combo}\` (or any bansos/* combo).`],
    };
  }

  if (params.harness === 'codex') {
    const beforeContent = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf8') : null;
    const managedBlock = [
      CODEX_MARKER_START,
      'model_provider = "bansosrouter"',
      `model = "${escapeTomlString(combo)}"`,
      '',
      '[model_providers.bansosrouter]',
      'name = "BansosRouter (Rp 0 Free-Tier Edge)"',
      `base_url = "${escapeTomlString(`${workerUrl}/v1`)}"`,
      'wire_api = "responses"',
      'env_key = "BANSOSROUTER_API_KEY"',
      CODEX_MARKER_END,
    ].join('\n');

    const afterContent = upsertManagedTomlBlock(beforeContent ?? '', managedBlock);

    return {
      harness: 'codex',
      targetPath,
      format: 'toml',
      beforeContent,
      afterContent,
      summary: `Configured Codex CLI provider 'bansosrouter' (wire_api=responses, model=${combo})`,
      notes: [
        `Export your client key before running codex: export BANSOSROUTER_API_KEY="${params.apiKey}"`,
      ],
    };
  }

  // cline
  const { raw, data } = readJsonObject(targetPath);
  const next = {
    ...data,
    profileName: 'BansosRouter (Rp 0 Free-Tier Edge)',
    apiProvider: 'openai',
    openAiBaseUrl: `${workerUrl}/v1`,
    openAiApiKey: params.apiKey,
    openAiModelId: combo,
    customHeaders: {
      'x-bansosrouter-dlp': 'redact',
    },
    availableCombos: BANSOS_VIRTUAL_COMBOS.map((c) => c.id),
  };

  return {
    harness: 'cline',
    targetPath,
    format: 'json',
    beforeContent: raw,
    afterContent: `${JSON.stringify(next, null, 2)}\n`,
    summary: `Generated Cline / Roo Code OpenAI-compatible profile (${combo} -> ${workerUrl}/v1)`,
    notes: [
      `Import or copy settings from ${targetPath} into Cline (API Provider: OpenAI Compatible).`,
    ],
  };
}

export function applyHarnessPlan(
  plan: HarnessPlan,
  options: { dryRun?: boolean; configDir?: string } = {}
): { written: boolean; backupPath: string | null } {
  if (options.dryRun) {
    return { written: false, backupPath: null };
  }

  const backupPath = createHarnessBackup(plan.harness, plan.targetPath, options.configDir);
  fs.mkdirSync(path.dirname(plan.targetPath), { recursive: true });
  fs.writeFileSync(plan.targetPath, plan.afterContent, { encoding: 'utf8', mode: 0o600 });
  return { written: true, backupPath };
}

export function undoHarnessSetup(
  harness: HarnessId,
  options: { configDir?: string } = {}
): { restored: boolean; targetPath: string; action: 'restored' | 'removed' } {
  const backup = loadLatestHarnessBackup(harness, options.configDir);
  if (!backup) {
    throw new Error(`No backup found for harness '${harness}'. Nothing to undo.`);
  }

  if (backup.existed && backup.content !== null) {
    fs.mkdirSync(path.dirname(backup.targetPath), { recursive: true });
    fs.writeFileSync(backup.targetPath, backup.content, 'utf8');
    return { restored: true, targetPath: backup.targetPath, action: 'restored' };
  }

  if (fs.existsSync(backup.targetPath)) {
    fs.unlinkSync(backup.targetPath);
  }
  return { restored: true, targetPath: backup.targetPath, action: 'removed' };
}
