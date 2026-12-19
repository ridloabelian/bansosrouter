import type { CanonicalRequest } from '../sse/translators/types';
import type { DlpMode } from '../types/env';

interface SecretPattern {
  name: string;
  regex: RegExp;
  replacement: string;
}

const SECRET_PATTERNS: SecretPattern[] = [
  {
    name: 'Anthropic API Key',
    regex: /\bsk-ant-(?:api03-|oat01-)?[A-Za-z0-9_-]{20,}\b/g,
    replacement: '[REDACTED:ANTHROPIC_KEY]',
  },
  {
    name: 'OpenRouter API Key',
    regex: /\bsk-or-v1-[a-f0-9]{48,}\b/gi,
    replacement: '[REDACTED:OPENROUTER_KEY]',
  },
  {
    name: 'OpenAI API Key',
    regex: /\bsk-(?:proj-|svcacct-|None-)?[A-Za-z0-9_-]{20,}\b/g,
    replacement: '[REDACTED:OPENAI_KEY]',
  },
  {
    name: 'GitHub Token',
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{30,}\b/g,
    replacement: '[REDACTED:GITHUB_TOKEN]',
  },
  {
    name: 'AWS Access Key',
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    replacement: '[REDACTED:AWS_KEY]',
  },
  {
    name: 'Google AI / Cloud Key',
    regex: /\bAIzaSy[A-Za-z0-9_-]{33}\b/g,
    replacement: '[REDACTED:GOOGLE_API_KEY]',
  },
  {
    name: 'Stripe Secret Key',
    regex: /\bsk_(?:live|test)_[A-Za-z0-9]{20,}\b/g,
    replacement: '[REDACTED:STRIPE_KEY]',
  },
  {
    name: 'Hugging Face Token',
    regex: /\bhf_[A-Za-z0-9]{24,}\b/g,
    replacement: '[REDACTED:HF_TOKEN]',
  },
  {
    name: 'Groq API Key',
    regex: /\bgsk_[A-Za-z0-9]{30,}\b/g,
    replacement: '[REDACTED:GROQ_KEY]',
  },
  {
    name: 'BansosRouter Client Key',
    regex: /\bbansos_live_[A-Za-z0-9_-]{16,}\b/g,
    replacement: '[REDACTED:BANSOSROUTER_KEY]',
  },
  {
    name: 'Legacy Client Key',
    regex: /\bfr_live_[A-Za-z0-9_-]{16,}\b/g,
    replacement: '[REDACTED:FLAREROUTE_KEY]',
  },
  {
    name: 'Slack Bot/User Token',
    regex: /\bxox[baprs]-[0-9A-Za-z-]{20,}\b/g,
    replacement: '[REDACTED:SLACK_TOKEN]',
  },
  {
    name: 'Private Key Block',
    regex:
      /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
    replacement: '[REDACTED:PRIVATE_KEY_PEM]',
  },
  {
    name: 'Database Connection URI',
    regex:
      /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?):\/\/[^:\s'"`]+:[^@\s'"`]+@[^\s'"`]+/gi,
    replacement: '[REDACTED:DATABASE_URI]',
  },
  {
    name: 'JWT Token',
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replacement: '[REDACTED:JWT_TOKEN]',
  },
  {
    name: 'Sensitive Env Assignment',
    regex:
      /\b([A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|API_KEY|AUTH_TOKEN|PRIVATE_KEY|ACCESS_TOKEN)[A-Z0-9_]*)\s*=\s*(['"]?)([^\s'"`]{12,})\2/g,
    replacement: '$1=[REDACTED:ENV_SECRET]',
  },
  {
    name: 'SSN Pattern',
    regex: /\b(?!000|666|9\d{2})\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g,
    replacement: '[REDACTED:PII_SSN]',
  },
];

export interface DlpHit {
  pattern: string;
  count: number;
}

export interface SanitizeResult {
  text: string;
  redactedCount: number;
}

export interface DetailedSanitizeResult extends SanitizeResult {
  hits: DlpHit[];
}

export interface InboundDlpResult {
  request: CanonicalRequest;
  mode: DlpMode;
  action: 'none' | 'redacted' | 'blocked';
  hits: DlpHit[];
  totalHits: number;
  blocked: boolean;
}

const DLP_STRICTNESS: Record<DlpMode, number> = {
  off: 0,
  redact: 1,
  block: 2,
};

export function normalizeDlpMode(value?: string | null, fallback: DlpMode = 'redact'): DlpMode {
  if (!value) return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'off' || normalized === 'redact' || normalized === 'block') {
    return normalized;
  }
  return fallback;
}

/**
 * Resolve effective inbound DLP mode.
 * A per-request header override can only tighten protection, never downgrade a stricter server policy.
 */
export function resolveEffectiveDlpMode(
  serverMode: DlpMode,
  headerOverride?: string | null
): DlpMode {
  if (!headerOverride) return serverMode;
  const requested = headerOverride.trim().toLowerCase();
  if (requested !== 'off' && requested !== 'redact' && requested !== 'block') {
    return serverMode;
  }
  return DLP_STRICTNESS[requested] >= DLP_STRICTNESS[serverMode] ? requested : serverMode;
}

/**
 * Redact API keys, OAuth tokens, PEM private keys, database URIs, and sensitive PII from text,
 * returning per-pattern match counts without exposing secret values.
 */
export function sanitizeStringDetailed(input: string, enabled = true): DetailedSanitizeResult {
  if (!enabled || !input) {
    return { text: input, redactedCount: 0, hits: [] };
  }

  let output = input;
  let redactedCount = 0;
  const hits: DlpHit[] = [];

  for (const pattern of SECRET_PATTERNS) {
    let patternCount = 0;
    const regex = new RegExp(pattern.regex.source, pattern.regex.flags);
    output = output.replace(regex, (...args) => {
      patternCount += 1;
      redactedCount += 1;
      if (pattern.replacement.includes('$1') && typeof args[1] === 'string') {
        return pattern.replacement.replace('$1', args[1]);
      }
      return pattern.replacement;
    });
    if (patternCount > 0) {
      hits.push({ pattern: pattern.name, count: patternCount });
    }
  }

  return { text: output, redactedCount, hits };
}

/**
 * Redact API keys, OAuth tokens, PEM private keys, and sensitive PII from text chunks.
 */
export function sanitizeString(input: string, enabled = true): SanitizeResult {
  const { text, redactedCount } = sanitizeStringDetailed(input, enabled);
  return { text, redactedCount };
}

function mergeHits(target: Map<string, number>, hits: DlpHit[]): void {
  for (const hit of hits) {
    target.set(hit.pattern, (target.get(hit.pattern) ?? 0) + hit.count);
  }
}

/**
 * Scan and optionally redact or block secrets across an inbound CanonicalRequest
 * before routing, compression, caching, or forwarding to external free-tier upstreams.
 */
export function sanitizeCanonicalRequest(
  req: CanonicalRequest,
  mode: DlpMode
): InboundDlpResult {
  if (mode === 'off') {
    return {
      request: req,
      mode,
      action: 'none',
      hits: [],
      totalHits: 0,
      blocked: false,
    };
  }

  const hitMap = new Map<string, number>();
  let totalHits = 0;

  let nextSystemPrompt = req.systemPrompt;
  if (req.systemPrompt) {
    const res = sanitizeStringDetailed(req.systemPrompt, true);
    if (res.redactedCount > 0) {
      nextSystemPrompt = res.text;
      totalHits += res.redactedCount;
      mergeHits(hitMap, res.hits);
    }
  }

  const nextMessages = req.messages.map((msg) => {
    let changed = false;
    let nextContent = msg.content;
    let nextThinking = msg.thinking;
    let nextToolCalls = msg.toolCalls;

    if (msg.content) {
      const res = sanitizeStringDetailed(msg.content, true);
      if (res.redactedCount > 0) {
        nextContent = res.text;
        totalHits += res.redactedCount;
        mergeHits(hitMap, res.hits);
        changed = true;
      }
    }

    if (msg.thinking) {
      const res = sanitizeStringDetailed(msg.thinking, true);
      if (res.redactedCount > 0) {
        nextThinking = res.text;
        totalHits += res.redactedCount;
        mergeHits(hitMap, res.hits);
        changed = true;
      }
    }

    if (msg.toolCalls && msg.toolCalls.length > 0) {
      let tcChanged = false;
      const sanitizedToolCalls = msg.toolCalls.map((tc) => {
        if (!tc.argumentsJson) return tc;
        const res = sanitizeStringDetailed(tc.argumentsJson, true);
        if (res.redactedCount > 0) {
          totalHits += res.redactedCount;
          mergeHits(hitMap, res.hits);
          tcChanged = true;
          return { ...tc, argumentsJson: res.text };
        }
        return tc;
      });
      if (tcChanged) {
        nextToolCalls = sanitizedToolCalls;
        changed = true;
      }
    }

    if (!changed) return msg;
    return {
      ...msg,
      content: nextContent,
      ...(nextThinking !== undefined ? { thinking: nextThinking } : {}),
      ...(nextToolCalls !== undefined ? { toolCalls: nextToolCalls } : {}),
    };
  });

  const hits: DlpHit[] = Array.from(hitMap.entries()).map(([pattern, count]) => ({
    pattern,
    count,
  }));

  if (totalHits === 0) {
    return {
      request: req,
      mode,
      action: 'none',
      hits: [],
      totalHits: 0,
      blocked: false,
    };
  }

  if (mode === 'block') {
    return {
      request: req,
      mode,
      action: 'blocked',
      hits,
      totalHits,
      blocked: true,
    };
  }

  return {
    request: {
      ...req,
      ...(nextSystemPrompt !== undefined ? { systemPrompt: nextSystemPrompt } : {}),
      messages: nextMessages,
    },
    mode,
    action: 'redacted',
    hits,
    totalHits,
    blocked: false,
  };
}

/**
 * Web `TransformStream` for real-time credential & PII redaction on raw byte streams.
 */
export function createStreamingCredentialGuard(
  enabled = true,
  onRedaction?: (count: number) => void
): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();

  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (!enabled) {
        controller.enqueue(chunk);
        return;
      }
      const text = decoder.decode(chunk, { stream: true });
      const { text: clean, redactedCount } = sanitizeString(text, true);
      if (redactedCount > 0 && onRedaction) {
        onRedaction(redactedCount);
      }
      controller.enqueue(encoder.encode(clean));
    },
  });
}
