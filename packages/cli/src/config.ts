import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CliConfig, HarnessBackup, HarnessId } from './types';

export function resolveConfigDir(overrideDir?: string): string {
  if (overrideDir) return overrideDir;
  if (process.env.BANSOSROUTER_HOME) return process.env.BANSOSROUTER_HOME;
  return path.join(os.homedir(), '.bansosrouter');
}

export function normalizeWorkerUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  const withoutV1 = trimmed.replace(/\/v1$/i, '');
  const parsed = new URL(withoutV1);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
  }
  return withoutV1;
}

export function getConfigPath(configDir?: string): string {
  return path.join(resolveConfigDir(configDir), 'config.json');
}

export function loadCliConfig(configDir?: string): CliConfig | null {
  const filePath = getConfigPath(configDir);
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<CliConfig>;
    if (typeof parsed.workerUrl === 'string' && typeof parsed.apiKey === 'string') {
      return {
        workerUrl: normalizeWorkerUrl(parsed.workerUrl),
        apiKey: parsed.apiKey,
        defaultCombo: parsed.defaultCombo || 'bansos/coding',
        updatedAt: parsed.updatedAt || new Date().toISOString(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveCliConfig(config: CliConfig, configDir?: string): string {
  const dir = resolveConfigDir(configDir);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, 'config.json');
  fs.writeFileSync(filePath, `${JSON.stringify(config, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  return filePath;
}

export function getLatestBackupPath(harness: HarnessId, configDir?: string): string {
  return path.join(resolveConfigDir(configDir), 'backups', `${harness}.latest.json`);
}

export function createHarnessBackup(
  harness: HarnessId,
  targetPath: string,
  configDir?: string
): string {
  const backupsDir = path.join(resolveConfigDir(configDir), 'backups');
  fs.mkdirSync(backupsDir, { recursive: true });

  const existed = fs.existsSync(targetPath);
  const content = existed ? fs.readFileSync(targetPath, 'utf8') : null;
  const backup: HarnessBackup = {
    harness,
    targetPath,
    existed,
    content,
    backedUpAt: new Date().toISOString(),
  };

  const payload = `${JSON.stringify(backup, null, 2)}\n`;
  const latestPath = path.join(backupsDir, `${harness}.latest.json`);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const stampedPath = path.join(backupsDir, `${harness}.${stamp}.json`);

  fs.writeFileSync(latestPath, payload, { encoding: 'utf8', mode: 0o600 });
  fs.writeFileSync(stampedPath, payload, { encoding: 'utf8', mode: 0o600 });
  return latestPath;
}

export function loadLatestHarnessBackup(
  harness: HarnessId,
  configDir?: string
): HarnessBackup | null {
  const latestPath = getLatestBackupPath(harness, configDir);
  if (!fs.existsSync(latestPath)) return null;
  const raw = fs.readFileSync(latestPath, 'utf8');
  return JSON.parse(raw) as HarnessBackup;
}
