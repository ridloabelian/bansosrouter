[English](./README.md) | [Bahasa Indonesia](./README.id.md)

# BansosRouter: Router AI Bantuan Sosial 100% Gratis (`Rp 0 / $0 Lock`)

**BansosRouter** adalah varian khusus `flareroute` di Cloudflare Workers yang dibangun **100% khusus untuk menampung LLM Free-Tier, Kredit Bansos ($10 sampai $100), OAuth CLI Gratis, dan Zero-Key Community Endpoints**.

Seluruh provider berbayar murni (PAYG) dihapus dari katalog dan biaya pemakaian dikunci permanen di **`Rp 0 ($0.00 Lock)`**, sehingga developer, mahasiswa, dan peneliti bisa menggabungkan **24+ sumber LLM gratis (~8,9+ miliar token gratis/bulan)** ke dalam satu endpoint OpenAI / Anthropic / Gemini / Responses yang tahan banting.

## Fitur Utama

- **100% Zero-Cost (`$0 / Rp 0 Lock`)**: Seluruh model di katalog terkunci di biaya `0` dengan header transparansi `X-BansosRouter-Cost-IDR: Rp 0` dan `X-BansosRouter-Cost-USD: 0.000000`.
- **Inbound Request DLP Guard (`off` / `redact` / `block`)**: Memindai `systemPrompt`, `messages`, `thinking`, dan `toolCalls[].argumentsJson` dari kebocoran API key, OAuth token, private key PEM, URI database, JWT, dan variabel `.env` sensitif sebelum routing, caching, atau dikirim ke upstream gratis eksternal.
  - Mode default adalah `redact` (menyamarkan secret otomatis). Ubah ke `block` lewat Dashboard Settings (`PATCH /api/admin/settings`) atau kirim header `x-bansosrouter-dlp: block` untuk menolak payload bocor dengan **HTTP 422 (`DLP_SECRET_DETECTED`)** tanpa mencetak nilai secret aslinya.
  - Override header bersifat monotonik: klien hanya bisa memperketat proteksi (misalnya `redact` ke `block`), tidak bisa menurunkan policy server yang lebih ketat.
  - Mengirimkan header transparansi `X-BansosRouter-DLP-Mode`, `X-BansosRouter-DLP-Action`, dan `X-BansosRouter-DLP-Hits`.
- **CLI Configurator Zero-Dependency (`packages/cli`)**: Hubungkan coding agent lokal ke endpoint Worker kamu dalam satu perintah, lengkap dengan backup otomatis, `--dry-run`, `--undo`, dan diagnostik `doctor`:
  - `claude-code` (Pemetaan tiered: Haiku -> `bansos/fast`, Sonnet -> `bansos/coding`, Opus -> `bansos/reasoning`)
  - `opencode` (Mendaftarkan 7 virtual combo `bansos/*`)
  - `codex` (Managed TOML block dengan `wire_api = "responses"`)
  - `cline` (Profil OpenAI-compatible siap impor dengan header DLP)
- **7 Virtual Combo `bansos/*` Pintar**: `bansos/auto` (reset-aware), `bansos/no-cc`, `bansos/coding`, `bansos/reasoning`, `bansos/fast` (<80ms via Groq/Cerebras/SambaNova), `bansos/million-context`, dan `bansos/indo` (Sahabat-AI / SEA-LION v3 / Gemini / Qwen3).
- **3-Layer Anti-Limit & Self-Healing (Cloudflare KV)**: Lockout per `(connection_id, model)` mengisolasi limit HTTP 429 tanpa mematikan model gratis lain di akun yang sama.
- **10-Layer Penghemat Kuota Token**: Menghemat 45%+ pemakaian token harian agar kuota RPD/TPM gratis lebih awet.

## Cara Menjalankan & Deploy (Cloudflare Workers Free Tier)

1. Install dependensi:
   ```bash
   npm install
   ```
2. Inisialisasi database lokal D1 dan jalankan server pengembangan:
   ```bash
   npm run db:migrate:local
   npm run dev
   ```
3. Cek TypeScript, build CLI, dan jalankan pengujian:
   ```bash
   npm run typecheck
   npm run cli:typecheck
   npm run cli:build
   npm test
   ```
4. Deploy ke Cloudflare Workers Free Tier:
   ```bash
   npx wrangler d1 create bansosrouter-db
   npx wrangler kv namespace create FLAREROUTE_KV
   npm run deploy
   ```

## Quick Connect Coding Harness (CLI)

```bash
# 1. Verifikasi Worker URL & simpan API key klien secara lokal (~/.bansosrouter/config.json)
npx bansosrouter-cli login --url https://bansosrouter.subdomain-kamu.workers.dev --key bansos_live_KEY_KAMU

# 2. Pratinjau atau terapkan konfigurasi coding agent
npx bansosrouter-cli setup claude-code --dry-run
npx bansosrouter-cli setup claude-code --combo bansos/coding

# 3. Cek kesehatan Worker, validitas key, ping bansos/fast, dan sinkronisasi harness lokal
npx bansosrouter-cli doctor

# 4. Kembalikan config harness ke kondisi semula dari backup otomatis
npx bansosrouter-cli setup claude-code --undo
```

## Lisensi

Lisensi MIT. Lihat [LICENSE](./LICENSE).
