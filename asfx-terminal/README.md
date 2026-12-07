# ASFX Terminal

![ASFX logo](public/logo-header.png)

A market research desk with a ten-instrument watchlist, candlestick charts, a paper signal ticket, a signal log, a private trade journal, price alerts and a simple risk calculator. Browse without an account. Register locally to publish a paper signal or save journal entries and alerts. This is not a broker and does not place orders.

## Run the build

Extract the project ZIP, then from a terminal:

```sh
cd asfx-terminal
node server.js
```

Open **http://localhost:3000**. Requires Node.js 18 or newer. No npm install, API key, external fonts or frontend build step. **Internet access from the server** is required for market data. If a provider is delayed or unreachable, the desk shows the feed status instead of inventing prices.

**Tests:** `npm test`. The billing tests use an isolated temporary ledger and offline gateway fixtures. The grading suite covers strict vs touch fills, SL/TP ordering assumptions, spread, slippage, fees, expiry, risk multiples, aggregation and gap detection. Passing simulation tests is not evidence of predictive accuracy.

## Billing workspace • version 1.1

Open **`/billing`** (or **Credits & billing** in the header). The default is a **local simulator**. Create an ASFX test account; select a pack → create test order → simulate success. Open Order history for a downloadable test receipt. Unlock the journal CSV pass for 5 credits to test a redemption. No deposits, withdrawals or live charges. Catalogue amounts are examples.

- **Owner guide:** [`public/ASFX-Manual-Setup.pdf`](public/ASFX-Manual-Setup.pdf) — local steps, which accounts to open, staging settings and the live-launch gates.
- **Developer handoff:** [`docs/billing.md`](docs/billing.md). Optional Paystack hosted checkout is **test-key-only**. No credentials are bundled. Live billing is intentionally unsupported.
- **Storage:** a separate `DB_PATH + '.billing.json'` ledger. Demo and provider-test wallets are isolated. Use one Node process per pair of files. Neither file belongs in source control.
- **Expansion spaces:** recurring memberships, email receipts and refunds/disputes are explicitly reserved, not operational.

## Using the desk

- **Watchlist:** select a symbol and timeframe. Hover a bar for its UTC timestamp and OHLC. Expand **Feed details** for the source instruments, quote ages and possible gaps. Weekends and session breaks count as missing intervals in the simple gap detector.
- **Signal ticket:** verify the direction and edit the example levels. Publishing saves a timestamp and a quote snapshot. Signals are public within the instance; they are not sent to a broker.
- **Desk activity:** switch between Signals, Trade journal and Price alerts. Journal entries and alerts are per account. Alerts are polled on the server every five seconds and are displayed in the app, not sent by email or push. A transient crossing between polls can be missed.
- **Risk calculator:** uses account × risk percentage ÷ stop distance, assuming a $1 change in P&L per unit for each point. This is not a broker-specific lot calculator.

## Brand assets

| File | Use |
|---|---|
| `public/logo.png` | Original selected ASFX artwork on dark navy (1408 × 768) |
| `public/logo-header.png` | Horizontal header lockup, cropped from the same artwork |
| `public/favicon.png` | Square emblem, used for browser tabs and the touch icon |

## Data and grading

| Market | Chart / quote | Limitation |
|---|---|---|
| BTCUSD, ETHUSD | Binance BTC/USDT or ETH/USDT; Yahoo USD price for comparison when available | Different instruments and observation times. Binance book ticker time is the observation time when an exchange timestamp is absent. |
| XAUUSD, XAGUSD, USOIL | Yahoo GC=F, SI=F, CL=F | Futures proxies rather than executable broker spot/CFD prices. |
| NAS100, US30 | Yahoo NQ=F and ^DJI | Futures and cash index proxies, respectively. |
| EURUSD, GBPUSD, USDJPY | Yahoo FX | Single price, no bid/ask, may be delayed. |

The displayed primary price is the Binance bid where available, otherwise the Yahoo quote. With two prices, the percent difference is the high–low difference divided by their median; a difference over 0.5% is flagged. Day high/low and the reference close come from Yahoo when available. A single source cannot be independently cross-checked.

`lib/grading.js` is a **simulator**. Entry requires an observed trade-through by default for limits. Binance aggregated trades preserve sequence, not queue position or actual fills. The public trade lookup is capped and incomplete history is labelled. When only candles are available, the grader reports alternate SL/target priorities and can flag conflicting outcomes; these are modelled scenarios, not guaranteed bounds for every possible path. It uses the published spread snapshot if known, otherwise zero with an unknown-spread flag. TP1 is a checkpoint that moves the stop to breakeven, not a partial realized profit. The R calculation uses the planned entry-to-stop distance as one unit of risk. Re-grading uses the upstream history currently available; this is not an immutable execution ledger.

The local JSON store hash-links the core signal terms and price/spread snapshot. Verification detects inconsistent hashes but is **not** an externally anchored audit: someone with file access can rebuild the entire chain. No independent win rate is claimed.

## Source map

```
server.js                HTTP API, static assets, alert checker
public/index.html        Responsive desk, account form and activity panels
public/style.css         Navy / teal ASFX theme
public/app.js            Canvas chart, polling, accessible tabs, forms
lib/sources.js           Market feeds, timestamps and quote comparison
lib/grading.js           Tick/candle simulation and OHLC utilities
lib/store.js             scrypt login, sessions, JSON persistence, signal chain
test/grading.test.js     Offline regression tests
db/schema.sql            Optional database design for a Supabase/Postgres port
```

**Configuration:** set shell environment variables before running. `PORT` defaults to `3000`; `DB_PATH` defaults to `data/db.json` beside the source. Grading defaults: `FILL_MODEL=through` (`touch` is also supported), `SLIPPAGE_TICKS=1`, `FEE_R=0.02`. `BINANCE_BASE` defaults to `https://data-api.binance.vision`. Runtime account data is not included in the ZIP. The server creates the data directory automatically.

## API

| Method and route | Function |
|---|---|
| `GET /api/health`, `/api/symbols` | Source probes and instrument/timeframe catalogue |
| `GET /api/market/prices?symbol=XAUUSD&tf=15m` | OHLCV history, source, gaps and last bar time |
| `GET /api/market/quote?symbol=BTCUSD` | Quote, optional bid/ask, per-source provenance and difference |
| `GET /api/market/ticks?symbol=BTCUSD&from=…&to=…` | Aggregated trades for an epoch-second interval (crypto only) |
| `POST /api/auth/register`, `/api/auth/login`, `/api/auth/logout`; `GET /api/auth/me` | Local email/password and bearer sessions |
| `GET /api/signals`, `POST /api/signals` | Read the signal log with computed grades; publish (auth required) |
| `GET /api/signals/verify` | Check hash-chain consistency |
| `GET/POST /api/journal/trades`, `GET /api/journal/stats` | Private journal and computed stats (auth required) |
| `GET/POST /api/alerts`, `DELETE /api/alerts/:id` | Private price alerts (auth required) |

**Before public production use:** replace the single-process JSON store and local bearer sessions with a production database/auth service; add rate limits, backups, append-only market history, provider licensing checks and the executable feed for the broker you intend to model. The optional SQL file is a reference schema, not a deployed service or a drop-in adapter. AI signals, broker linking, community and real-money payments are not implemented.

## Hosted demo preview

The Vercel adapter in `api/[...path].js` exposes the existing API, while the `public/` directory supplies the static UI. Set the Vercel project root to `asfx-terminal`, run `npm test` as the build command, and set `BILLING_MODE=demo` plus `DB_PATH=/tmp/asfx-demo/db.json` for preview deployments. Vercel's `/tmp` storage is temporary and instance-local; accounts, journals and demo credits can reset or differ between instances. The preview is for demonstration only—do not enter real passwords or private trading records. It is not a production deployment.

## Mobile/app readiness

The responsive site now has installable PWA metadata, a static-only offline shell, and a configurable API origin. See [`docs/app-readiness.md`](docs/app-readiness.md) for the native-app roadmap and production prerequisites. No native app, signing setup, or production persistence is included in this release.
