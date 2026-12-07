# PayTail (`paytail-solana-checkout`)

**Live App:** https://paytail-solana-checkout.pinnaclefi-app.workers.dev

> **Pay any Solana Pay invoice or X Blink in local currency using whatever long-tail Solana token you already hold — with automatic spoof-token shielding and atomic Jupiter settlement.**

Built for **Track 3 (Consumer Apps)** of the Long Tail Solana × CoinGecko API Hackathon with a light-first editorial fintech checkout UX (Stripe / Wise / Cash App aesthetic) and **zero npm package dependencies** (runs natively on **Node v24+** and **Cloudflare Workers** via `wrangler`).

## Highlights

- **2-Click Everyday Consumer Flow (`1. Invoice` → `2. Pick Any Token` → `3. 1-Tap Pay & Receipt`)**: Zero trading charts or crypto jargon; balances and invoice totals appear in 12 local currencies (`USD`, `EUR`, `GBP`, `MYR`, `NGN`, `PHP`, `AED`, `QAR`, `JPY`, `CAD`, `AUD`, `SGD`).
- **Automatic Spoof-Token Shield (`value_usd === null` quarantine)**: Hides look-alike airdrop scam tokens inside a collapsed safety tray so newcomers never click malicious assets.
- **Plain-English Safety & Liquidity Gates**: Uses CoinGecko on-chain token info (`freeze_authority`, `is_honeypot`) and DEX top-pool depth (`reserve_in_usd`) to block frozen or illiquid tokens, warn on thin pools (`>1%` estimated price impact), and spotlight `"Best to Spend"`.
- **Full Solana Pay QR + Dialect / X Blinks v2.2**: Pure zero-dependency ISO 18004 SVG QR generator, `/actions.json`, `GET`/`POST`/`OPTIONS` Action endpoints with `X-Action-Version: 2.2` and `X-Blockchain-Ids: solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`.
- **Judge Devnet Test Mode + Mainnet Jupiter v6**: Generates valid Solana `VersionedTransaction` (v0) wire payloads with Devnet RPC simulation and a printable/downloadable Fiat + Onchain Receipt.
- **Tier-Aware CoinGecko Integration**: Supports both `https://pro-api.coingecko.com/api/v3` (`x-cg-pro-api-key`) and `https://api.coingecko.com/api/v3` (`x-cg-demo-api-key`) with per-endpoint hybrid fallback (`hybrid-live-coingecko`) and zero-key offline snapshot fallback (`sample-snapshot`).

## Quick Start (< 1s Boot, Zero `npm install` Needed)

```bash
# 1. Start local Node 24 server on http://127.0.0.1:4102
npm start

# 2. Optional: configure CoinGecko API key & tier (without modifying tracked files)
cp .env.example .env
# Edit .env and set COINGECKO_API_KEY and COINGECKO_BASE_URL

# 3. Run unit & API integration tests
npm test

# 4. Run Cloudflare Workers dry-run bundle verification
npm run cf:dry-run
```

## Architecture & Domain Endpoints

Core logic under `src/core/` is shared identically by `src/worker.ts` (Cloudflare Worker) and `src/dev-server.ts` (Node 24 `node:http` server).

- `GET /api/health` — Runtime mode, CoinGecko tier configuration, cache stats (`< 24h` TTL cap)
- `GET /api/fx-rates` — Live/snapshot rates across 12 fiat currencies, wallet presets, attribution
- `GET /api/invoices`, `POST /api/invoices`, `GET /api/invoices/:id` — Create/fetch local-fiat invoices with inline SVG Solana Pay QR
- `POST /api/wallet-spendable` — Wallet scanner + spoof quarantine + freeze/liquidity gates
- `POST /api/checkout/build-tx` — Builds wire-valid Solana `VersionedTransaction` (v0) + printable receipt
- `GET /actions.json`, `GET|POST|OPTIONS /api/actions/pay/:id`, `GET /api/actions/icon/:id.svg` — Dialect / Solana Actions v2.2 Blinks
- `GET /api/legal` — Terms, Privacy, Risk Disclosure & Attribution bundle

No raw `/api/cg/*` proxy is exposed (explicitly returns `404`), and `/api/*` enforces per-IP rate limiting (`60 req/min`).

## Attribution & Disclaimers

- [Powered by Coingecko API](https://www.coingecko.com/en/api)
- [On-chain data provided by GeckoTerminal](https://www.geckoterminal.com)
- *Spendability & safety badges are computed by PayTail — not CoinGecko fields. Not financial advice.*

---

## How Coingecko API is used

PayTail uses CoinGecko API data behind server-side domain endpoints (`< 24h` TTL cache per CoinGecko API TOS §6; `30s` for FX/balances and `300s` for token security & pools):

- **`GET /simple/price`**: Converts merchant invoice amounts live across 12 local currencies (`USD`, `EUR`, `GBP`, `MYR`, `NGN`, `PHP`, `AED`, `QAR`, `JPY`, `CAD`, `AUD`, `SGD`) into exact `USDC` and `SOL` settlement targets.
- **`GET /onchain/wallets/{address}/balances?networks=solana`**: Loads a payer's Solana holdings in a single call, normalizing native SOL (`11111111111111111111111111111111`) and automatically quarantining unvalued look-alike/spoof tokens (`value_usd === null`) in PayTail's Spoof Shield tray.
- **`GET /onchain/simple/networks/solana/token_price/{addresses}` & `/onchain/networks/solana/tokens/multi/{addresses}`**: Enriches live token prices and token logos in hybrid/Demo tier mode.
- **`GET /onchain/networks/solana/tokens/{address}/info`**: Checks `freeze_authority`, `mint_authority`, `gt_score`, and honeypot flags before allowing a consumer to spend a token.
- **`GET /onchain/networks/solana/tokens/{address}?include=top_pools`**: Compares invoice USD value against real Solana DEX `reserve_in_usd` depth so illiquid tokens cannot trigger surprise slippage.

## How Solana is used

- **Solana Pay URI & Pure-TS ISO 18004 SVG QR Generator (`src/core/qr.ts`, `src/core/solana.ts`):** Encodes standard `solana:<recipient>?amount=...&spl-token=...&reference=...&label=...` payment URIs for instant mobile wallet scanning.
- **Dialect / Solana Actions & Blinks v2.2 (`GET /actions.json`, `GET|POST|OPTIONS /api/actions/pay/:id`):** Implements full `X-Action-Version: 2.2` and `X-Blockchain-Ids` headers so any PayTail invoice unfurls as an interactive Blink with 1-click token payment buttons.
- **Atomic `VersionedTransaction` (v0) Settlement + Judge Devnet Sandbox:** Assembles live Mainnet Jupiter v6 swap-to-USDC transactions when executing live, alongside a 1-click **Judge Devnet Demo Mode** that builds a wire-valid v0 Solana transaction (`SystemProgram` + `SPL Memo` invoice receipt) and runs `simulateTransaction` against Solana Devnet RPC + `window.solana` (Phantom / Solflare) signing.

---

## Screenshots

### Multi-Fiat Solana Pay Invoice & Dialect Blink
![PayTail — 12-Currency Solana Pay QR & Solana Actions v2.2 Blink Generator](docs/screenshots/01-local-fiat-invoice-blink.svg)

### Any-Token Picker & Automatic Spoof-Token Shield
![PayTail — Spendable Long-Tail Token Picker with value_usd===null Spoof Quarantine](docs/screenshots/02-spoof-shield-token-picker.svg)

### 1-Tap Atomic Settlement & Printable Local-Fiat Receipt
![PayTail — Judge Devnet Sandbox & Timestamped Fiat + Onchain Receipt](docs/screenshots/03-settlement-fiat-receipt.svg)
