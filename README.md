[English](./README.md) | [Bahasa Indonesia](./README.id.md)

# BansosRouter: 100% Free-Tier & Rp 0 ($0 Lock) Edge AI LLM Gateway

**BansosRouter** is a specialized Cloudflare Workers edition of `flareroute` built strictly for **Free-Tier LLM quotas, developer free credits ($10 to $100), OAuth CLI free quotas, and Zero-Key community endpoints**.

All pure pay-as-you-go (PAYG) providers are removed from the catalog and usage cost is permanently locked at **$0.00 / Rp 0 (`$0 Lock`)**, letting indie developers, students, and researchers pool **24+ free LLM sources (~8.9B+ free tokens/month)** behind one resilient OpenAI / Anthropic / Gemini / Responses endpoint.

## Key Features

- **Immutable $0 / Rp 0 Cost Lock**: Every catalog entry enforces `inputCostPer1M: 0` and `outputCostPer1M: 0`. Gateway responses include `X-BansosRouter-Cost-USD: 0.000000` and `X-BansosRouter-Cost-IDR: Rp 0`.
- **Inbound Request DLP Guard (`off` / `redact` / `block`)**: Scans `systemPrompt`, `messages`, `thinking`, and `toolCalls[].argumentsJson` for API keys, OAuth tokens, PEM private keys, database connection URIs, JWTs, and sensitive `.env` assignments before routing, caching, or forwarding to external free-tier upstreams.
  - Default mode is `redact` (masks secrets inline). Set `inbound_dlp_mode: "block"` via `/api/admin/settings` or pass `x-bansosrouter-dlp: block` to reject leaky payloads with **HTTP 422 (`DLP_SECRET_DETECTED`)** without echoing raw secret values.
  - Header overrides are strictly monotonic: clients can tighten protection (for example, `redact` to `block`), never downgrade a stricter server policy.
  - Emits transparency headers: `X-BansosRouter-DLP-Mode`, `X-BansosRouter-DLP-Action`, and `X-BansosRouter-DLP-Hits`.
- **Zero-Dependency CLI Configurator (`packages/cli`)**: Auto-wire local coding harnesses to your Cloudflare Worker endpoint with automatic backups, `--dry-run`, `--undo`, and `doctor` diagnostics:
  - `claude-code` (Tiered mapping: Haiku -> `bansos/fast`, Sonnet -> `bansos/coding`, Opus -> `bansos/reasoning`)
  - `opencode` (Registers all 7 `bansos/*` virtual combos)
  - `codex` (Managed TOML block using `wire_api = "responses"`)
  - `cline` (Ready-to-import OpenAI-compatible profile with DLP header)
- **7 Smart `bansos/*` Virtual Combos**: `bansos/auto` (reset-aware), `bansos/no-cc`, `bansos/coding`, `bansos/reasoning`, `bansos/fast` (<80ms via Groq/Cerebras/SambaNova), `bansos/million-context`, and `bansos/indo` (Sahabat-AI / SEA-LION v3 / Gemini / Qwen3).
- **3-Layer Anti-Limit Resilience (Cloudflare KV)**: Layer 3 per-model lockout isolates HTTP 429 limits to `(connection_id, model)` pairs without disabling other healthy free models on the same account.
- **10-Layer Pure-TypeScript Token Compressor**: Cuts prompt token consumption by 45%+ to stretch daily free RPD/TPM quotas.

## Quick Start (Cloudflare Workers Free Tier)

1. Install dependencies:
   ```bash
   npm install
   ```
2. Initialize local D1 database and run development server:
   ```bash
   npm run db:migrate:local
   npm run dev
   ```
3. Verify TypeScript, CLI bundle, and test suite:
   ```bash
   npm run typecheck
   npm run cli:typecheck
   npm run cli:build
   npm test
   ```
4. Deploy to Cloudflare Workers Free Tier:
   ```bash
   npx wrangler d1 create bansosrouter-db
   npx wrangler kv namespace create FLAREROUTE_KV
   npm run deploy
   ```

## Quick Connect Coding Harnesses (CLI)

```bash
# 1. Verify your Worker URL & save your client key locally (~/.bansosrouter/config.json)
npx bansosrouter-cli login --url https://bansosrouter.your-subdomain.workers.dev --key bansos_live_YOUR_KEY

# 2. Preview or apply config for your coding agent
npx bansosrouter-cli setup claude-code --dry-run
npx bansosrouter-cli setup claude-code --combo bansos/coding

# 3. Verify health, auth, fast ping, and local harness sync
npx bansosrouter-cli doctor

# 4. Revert any harness config from automatic backup
npx bansosrouter-cli setup claude-code --undo
```

## License

MIT License. See [LICENSE](./LICENSE).
