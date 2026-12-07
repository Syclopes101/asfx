# App-readiness foundation

This release prepares the existing website for installable/offline-shell use and keeps the UI/API boundary straightforward for a later mobile-app project. **It is not a native iOS or Android app.**

## Included now

- A web app manifest, square 192/512 icons, and a maskable icon.
- Service-worker registration on secure origins and standalone display metadata.
- A conservative offline shell for the two public screens and static assets. API requests, account data, billing data, and mutations are deliberately network-only and never cached.
- A shared `api-client.js` helper. Pages use same-origin `/api/...` by default; a future native shell can set `<meta name="asfx-api-base" content="https://your-api.example">` before the page scripts load.
- Responsive layouts already target small screens. `docs/app-readiness.md` records the remaining mobile-wrapper work.

The first visit needs network access to install the shell. Offline, the UI can open from cache, but live prices, login, journal, alerts, and billing actions require the server. Static cache versions must be bumped when the shell changes.

## Before a native app project

1. Choose a target (usually Capacitor to reuse this web UI, or a separate native client) and build/sign it in a dedicated project.
2. Move account/session storage from `localStorage` to the platform's secure storage; do not embed server secrets in the app bundle.
3. Configure the production API origin, HTTPS, explicit CORS allowlists for the app's origins, deep links, and payment callback handling. Do not enable wildcard CORS for authenticated endpoints.
4. Replace the single-process JSON store with a durable database and production authentication before accepting real user journals or accounts. The Supabase SQL file is a reference, not a working adapter.
5. Keep billing demo-only until merchant onboarding, security review, policy approvals, and a separately approved live-payment implementation are complete.
6. Test screen readers, touch targets, safe areas, offline startup, cache upgrades, token expiry, deep links, and store review requirements on physical iOS and Android devices.

For this project, `npm test` is the quality gate and `npm start` runs the local Node server. No native toolchain or mobile binaries are included yet.
