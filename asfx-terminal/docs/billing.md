# Billing handoff • ASFX Terminal 1.1

**Scope:** test sales of non-transferable research credits. No investment, trading balance, broker deposit, sweepstake, cash conversion, subscription or payout. Example ZAR amounts are defined in `lib/billing-gateway.js` in integer cents, never taken from the browser. Only the test customer email, amount, currency, generated transaction reference, card channel and callback go to the hosted checkout integration; ASFX does not collect payment credentials.

## Modes

| `BILLING_MODE` | How it behaves |
|---|---|
| `demo` (default) | Local account and local ledger only. Choose success, decline or cancellation. Never calls a payment API. |
| `paystack-test` | Fixed Paystack API and hosted checkout origin. Requires `PAYSTACK_TEST_SECRET_KEY=sk_test_…` and an HTTPS **origin** in `PUBLIC_BASE_URL`. Optional `PAYSTACK_TEST_WEBHOOK_SECRET=whsec_…` (recommended when available for test events). Invalid configuration disables checkout; no fallback to a fake success. |
| `disabled` | Catalogue visible. No checkout, spending or webhook processing. |
| Anything else (including `live`) | Disabled. Adding a live key does **not** enable real billing. |

See `.env.example`. Set secrets in the host's environment; the app does not auto-load `.env`. For a current Node LTS that supports `--env-file`, use `node --env-file=.env server.js` locally. Do not commit that file. When testing in a browser, open the host's HTTPS URL directly if the embedded preview restricts storage, new tabs or downloads.

## Routes and implementation

`/billing` serves a dedicated mobile/desktop workspace. It shares login with the market desk; an authenticated order is visible only to its owner in the same billing mode. Responses are non-cacheable. API prefix: `/api/billing`.

| Method / path | Purpose |
|---|---|
| `GET /catalog` | Public pack sizes, example pricing, mode, pass cost and availability; no credentials. |
| `GET /wallet` | Authenticated balance, export entitlement, latest 30 orders and 20 ledger entries. |
| `POST /orders` | `{sku,clientKey}` only. Per-user, per-mode request key makes retries idempotent; a new deliberate checkout must use a new key. Stores a snapshot of the server-side terms. |
| `POST /orders/:ref/simulate` | **Demo only**, owner only. `{outcome:'paid'|'declined'|'cancelled'}`. No simulated settlement route in provider mode. |
| `POST /orders/:ref/verify` | **Paystack-test only**, owner only. Reconciles pending orders against the provider API, never trusts the browser return. |
| `POST /webhooks/paystack` | Paystack-test only. Authenticates the raw body then re-verifies `charge.success` against the provider API. Unrelated events are acknowledged but do not issue credits. |
| `GET /orders/:ref/receipt` | Owner-only plain-text receipt for a completed test order; not an invoice. |
| `POST /journal-pass` | Deduct 5 credits once and unlock journal CSV for the current wallet. Repeated requests do not re-charge. |
| `GET /journal.csv` | Authenticated, entitlement-checked CSV of that user's journal, with safe CSV quoting. |

### Hosted test flow

1. Configure an isolated public HTTPS staging instance with a durable volume. Set `DB_PATH=/var/data/db.json` on a disk mounted at `/var/data`. The adjacent test ledger is `/var/data/db.json.billing.json`. Use one Node instance, not a static host or ephemeral functions.
2. Test-mode dashboard webhook URL: `https://YOUR-HOST/api/billing/webhooks/paystack`; test callback: `https://YOUR-HOST/billing`. Set `PUBLIC_BASE_URL=https://YOUR-HOST` (no path). Enable the test card channel/ZAR for a suitable SA test merchant. Dashboard eligibility and permissions must be confirmed by the owner.
3. With a test signing secret set, only the timestamped `Paystack-Signature` (`t=…,v1=whk_…:…`) is accepted, HMAC SHA-512 over `t + '.' + raw body`, ±300 seconds. If there is **no** test signing secret, the adapter accepts only the legacy `x-paystack-signature` HMAC of the raw bytes with the test API secret. Use the dashboard scheme for your integration; keep the server clock correct. Rotate secrets and test again.
4. `initialize` issues a unique reference + redirect. Users enter only official test details on the provider page. Callback requests do **not** prove payment. The server checks verified `data.status`, `domain==='test'`, amount, currency, reference, transaction ID and customer email against the stored terms. Callback + webhook can race; settlement and ledger credit commit together once. A partial/unavailable initialization stays pending, with an order reference for support. There is no silent simulator fallback or automatic refund.
5. Only `paid` orders receive a receipt. Keep the provider dashboard reference to investigate ambiguous attempts. Reversals, disputes, accounting and reconciliation of changes to settled payments are **not automated**. A paid test record is not evidence of money settled to a bank account.

### Files / extension points

- `lib/billing-gateway.js`: products, gates, hosted initialize/verify, webhook authenticity.
- `lib/billing-ledger.js`: isolated mode-specific balances, immutable amount/credit snapshots, one entry per fulfillment, one unlock per account/mode, receipt text and CSV. Synchronous copy/write/rename works for a single process, not a distributed database. Uses an email digest to compare verified customer identities; still treat the store as private.
- `lib/billing-http.js`: owner-scoped API, validation, callback and webhook reconciliation. No browser-controlled prices, redirect URLs or success flags for the provider adapter.
- `public/billing.*`: shop, pending-order review, test receipt and CSV downloads, extension cards. `docs/manual-setup.html` is the editable print source for the included owner PDF.
- `test/billing.test.js`: fixture-based HTTP, ledger and signature tests. No external provider needed.

| Reserved space | What must be added before enabling it |
|---|---|
| Memberships | Approved products/cadence, consent, renewal/cancel UI, provider plan events + entitlement expiry. |
| Email receipts | Verified sending domain/mail service; durable outbox keyed to one settled order, retries and suppression. No mail is sent today. |
| Refunds/disputes | Dashboard/admin workflow, verified reversal events, compensating ledger entries, reconciliation and access adjustments. No refund CTA today. |

### Real-money release is a separate project

Obtain written merchant acceptance for the *actual* ASFX signals/research/credit product and check South African licensing, privacy, data redistribution and tax requirements with appropriate advisers. Publish support, terms, pricing and refund policy. Migrate to durable transactional storage with unique `(mode,provider_tx_id)`, `(user,mode,client_key)` and `(order,entry_type)` constraints, row locks/transactions, monitoring and verified backups. Add production auth/session expiry, email verification/recovery, access controls, rate limiting, reconciliation and refund/dispute handling. Separate real and test merchants, orders, entitlements and wallets; do not migrate any demo credit into a cash environment. Only then design a reviewed live adapter and obtain explicit operator approval. This build has no live switch.

Official references: [Paystack supported currencies](https://paystack.com/docs/api/#supported-currency), [redirect checkout](https://paystack.com/docs/payments/accept-payments/#redirect), [verification](https://paystack.com/docs/payments/verify-payments/), [signed webhooks](https://paystack.com/docs/payments/webhooks/), [test payments](https://paystack.com/docs/payments/test-payments/), [acceptable use](https://paystack.com/terms#acceptable-use-policy), [Render persistent disks](https://render.com/docs/disks).
