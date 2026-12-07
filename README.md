# ASFX Terminal

The runnable ASFX Terminal 1.1.0 handoff is in [`asfx-terminal/`](asfx-terminal/README.md).

## Run locally

Requires Node.js 18 or newer. No install or API keys are needed for the default demo.

```sh
cd asfx-terminal
npm test
npm start
```

Open `http://localhost:3000/` for the market desk or `http://localhost:3000/billing` for the billing workspace. In remote environments, use the public preview URL instead of `localhost`.

## Billing mode

Billing remains in **demo mode** by default (`BILLING_MODE=demo`); it uses a local simulator and does not call a payment API. This release has no live-billing mode. See [`asfx-terminal/docs/billing.md`](asfx-terminal/docs/billing.md) before changing payment configuration.

Vercel preview deployments use temporary serverless storage and are for demonstration only. Do not enter real passwords or private trading records; see the [deployment notes](asfx-terminal/README.md#hosted-demo-preview).

The website now includes installable PWA foundations for a future mobile-app project. See [`asfx-terminal/docs/app-readiness.md`](asfx-terminal/docs/app-readiness.md) for scope and the remaining native-app work.
