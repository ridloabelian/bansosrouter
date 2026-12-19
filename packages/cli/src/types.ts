export const SUPPORTED_HARNESSES = [
  'claude-code',
  'opencode',
  'codex',
  'cline',
] as const;

export type HarnessId = (typeof SUPPORTED_HARNESSES)[number];

export const BANSOS_VIRTUAL_COMBOS = [
  { id: 'bansos/auto', name: 'Bansos Auto (Reset-Aware Free Pool)' },
  { id: 'bansos/no-cc', name: 'Bansos No-CC (100% No Credit Card)' },
  { id: 'bansos/coding', name: 'Bansos Coding (Qwen3-Coder / Codestral / DeepSeek)' },
  { id: 'bansos/reasoning', name: 'Bansos Reasoning (DeepSeek-R1 / QwQ / Gemini 2.5 Pro)' },
  { id: 'bansos/fast', name: 'Bansos Fast (<80ms Groq / Cerebras / SambaNova)' },
  { id: 'bansos/million-context', name: 'Bansos 1M Context (Gemini 2.5 Pro / Flash)' },
  { id: 'bansos/indo', name: 'Bansos Indonesia (Sahabat-AI / SEA-LION v3)' },
] as const;

export interface CliConfig {
  workerUrl: string;
  apiKey: string;
  defaultCombo: string;
  updatedAt: string;
}

export interface HarnessBackup {
  harness: HarnessId;
  targetPath: string;
  existed: boolean;
  content: string | null;
  backedUpAt: string;
}

export interface HarnessPlan {
  harness: HarnessId;
  targetPath: string;
  format: 'json' | 'toml';
  beforeContent: string | null;
  afterContent: string;
  summary: string;
  notes: string[];
}

export interface DoctorCheck {
  name: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export interface DoctorReport {
  ok: boolean;
  workerUrl: string;
  checks: DoctorCheck[];
}

export function isSupportedHarness(value: string): value is HarnessId {
  return (SUPPORTED_HARNESSES as readonly string[]).includes(value);
}
