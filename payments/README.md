# Mokosh Threads watch checkout

Implementation is **not connected to Stripe or deployed to Railway yet**. The website's public `watches/payments-config.js` is disabled. No live purchase button appears until that configuration and the backend are enabled.

## Behaviour

- One watch per order and one available piece per individual watch. Sold catalogue records and the rotating dial-collection card are excluded.
- Customer selects SGD or MYR before Stripe-hosted Checkout. SGD offers cards and PayNow; MYR offers cards. Enable PayNow in the Singapore Stripe account first.
- Prices are server-controlled, integer minor units. MYR uses the existing site's fixed selling rate SGD × 3.10, not a live exchange-rate estimate. Customers are actually charged in their selected currency. The processor can apply settlement/conversion fees.
- Delivery is free to SG/MY only, matching the existing policy. Checkout requires a shipping name/address and collects email and phone. International customers continue to enquire.
- A database transaction reserves the watch before creating the Stripe session. The session expires after 31 minutes. Stock stays held while Stripe says a payment is pending. It is released only after Stripe confirms expiration or asynchronous failure.
- Payment is verified from Stripe's API after a signed webhook. Browser redirects never confirm payment. Duplicate events are idempotent. Paid stock remains sold through restarts, catalogue imports, repeated events and refunds. Never reset the database to restock a watch.
- API errors with an uncertain outcome retain the reservation. Reconciliation runs every minute, recovers the original session using the same idempotency key and checks missed webhook outcomes. Creating orders older than 20 hours require operator review; the service never guesses that they are unpaid or creates a replacement session after the idempotency retention window.
- Only stock and non-personal payment status are public. Addresses/email/phone remain in PostgreSQL. App logs omit those details and Stripe request contents.
- Confirmed orders create durable `order_outbox` entries for a future Telegram/email worker. There is no Telegram sender or custom email sender yet. Stripe email receipts are configured in Stripe, separately from custom order/shipping emails.

## Touch ’n Go

Touch ’n Go is **not enabled or represented as available**. There is no verified account-specific confirmation of Stripe support in this environment. Do not substitute GrabPay, FPX or another wallet and call it Touch ’n Go. If Stripe explicitly supports it for this Singapore account and the required presentment currency, extend the tested method configuration. Otherwise a separate provider with its own verified webhook and shared reservation workflow is needed. Cards and PayNow can launch independently, as authorised by the owner.

## Separate Railway project

Use the full GitHub repository as the build context, not `payments/` as the root (the image also needs `watches/watches.json`).

1. Create a **new project named Mokosh Threads** in Railway, independent of the other project. Add PostgreSQL and an application service from `Mokoshthreads/mokoshthreads`, branch `main`.
2. For the app, set Railway's config-file path to `/payments/railway.json` and leave the root directory `/`. It uses `payments/Dockerfile`, Node 24 and `/health/ready` for readiness. There is no need to deploy the whole website on Railway.
3. Generate an HTTPS service domain, or configure a checkout subdomain later. Set the variables below privately in Railway. Connect `DATABASE_URL` using Railway's PostgreSQL reference/private connection. Enable backups and restrict project/database access to the people handling orders.
4. Start with Stripe **test mode** and `CHECKOUT_ENABLED=false`. For the initial disabled deployment, `STRIPE_WEBHOOK_SECRET=whsec_configuration_pending` can be used until the endpoint exists. Replace it with the real signing secret after configuring the webhook, then enable backend test checkout. The public website configuration remains disabled while testing.
5. In Stripe's test environment create a webhook endpoint at `https://YOUR-SERVICE/stripe/webhook`, with these events:
   - `checkout.session.completed`
   - `checkout.session.async_payment_succeeded`
   - `checkout.session.async_payment_failed`
   - `checkout.session.expired`
6. Paste its signing secret into Railway and redeploy. Complete the acceptance checks below directly at `/checkout?watch=WATCH_ID` on the test service. The summary page labels test checkout clearly.
7. For launch, configure a **live** webhook at the same service endpoint and use its live signing secret, a live Stripe key and `PAYMENTS_MODE=live`. Set `CHECKOUT_ENABLED=true` after live configuration is checked. Use separate test/live databases or separate Railway environments; never carry test sales into live stock.
8. Set `watches/payments-config.js` to `enabled: true`, `apiBaseUrl: "https://YOUR-SERVICE"`, `mode: "live"` and push after confirming the live service. This file contains public settings only. The service permits the storefront's configured origin for its stock API. Redirect `www` to the canonical site if applicable.
9. Enable Stripe's successful-payment receipt emails and complete its public business/support information for Mokosh Threads. The account is shared with another project: scope receipt settings/webhook destinations carefully and verify the displayed merchant identity. This app ignores sessions without its project metadata and does not access the other project's orders.

Required private Railway variables (examples, never commit actual values):

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | Railway PostgreSQL connection reference |
| `STRIPE_SECRET_KEY` | `sk_test_…`, later `sk_live_…` |
| `STRIPE_WEBHOOK_SECRET` | Matching endpoint's `whsec_…` |
| `PAYMENTS_MODE` | `test` or `live`, matching the key |
| `PUBLIC_ORIGIN` | HTTPS app origin, no trailing slash/path |
| `SITE_ORIGIN` | `https://mokoshthreads.com` |
| `CHECKOUT_ENABLED` | `false` until that environment is checked, then `true` |

`PORT` is supplied by Railway. Do not put keys in chat, GitHub Pages, `payments-config.js`, screenshots or repository files. The included `.env.example` is documentation; local startup expects variables supplied by the shell/tooling.

## Acceptance before launch

Automated tests run with an embedded PostgreSQL engine (PGlite), and CI also runs them against PostgreSQL 16 with concurrent connections; both use a mocked Stripe API; they do **not** prove account eligibility or perform payments. Railway PostgreSQL, real Stripe Checkout/webhooks and delivery collection must also be checked in Stripe test mode:

- SGD card success/failure/3-D Secure and PayNow's test flow, plus MYR card checkout with the displayed MYR amount.
- Both SG and MY delivery addresses, phone/email capture, free shipping, an unavailable international destination and configured Stripe email receipts.
- Two browsers buying one watch: only one can reserve/pay. Complete and abandon checkout; verify expiry and asynchronous failure recovery, and a webhook retry.
- Close the success page: the webhook still marks the order paid. Open a success URL without paying: it must remain unconfirmed.
- Restart/redeploy: paid stock remains sold. Catalogue edits must not overwrite sold/reserved status. Verify the storefront sees sold stock through `/api/catalogue`.
- Confirm the gateway's live currency/payment-method eligibility and business information before opening sales. Touch ’n Go stays absent until separately confirmed.

## Operations

Source names/prices/images are imported from the repository at deployment. Railway watches `payments/**` and `watches/watches.json`; changes must deploy to both GitHub Pages and the payment service. Stock state stays in PostgreSQL. The Buy Now action is hidden if the service's price snapshot disagrees with the page catalogue, or if the service is unavailable/disabled/in the wrong mode.

For a sale arranged through Telegram, WhatsApp or another channel, check the same inventory first. Do not accept a separate sale while an online checkout or payment is pending. Existing Stripe sessions must be expired/settled and their payment status verified before marking an item sold elsewhere; editing the public JSON alone cannot cancel a Stripe checkout.

Use the Railway database's restricted console to review `watch_orders` (including delivery details) and `order_outbox`. No public administration endpoint exists. `paid_needs_address` or `paid_conflict` requires personal follow-up before delivery. Never release an uncertain reservation without checking its Stripe session/payment state. Creating orders that cannot be reconciled automatically are logged by order ID and remain held for manual investigation. Stripe refunds do not automatically restock one-off items.

For custom receipts/Telegram later, consume the outbox after payment confirmation, enforce per-channel idempotency, store credentials privately, and mark delivery only after the notification succeeds. Do not put full addresses in public GitHub issues or Telegram messages by default.

## Local checks

From the repository root:

```sh
npm ci --prefix payments
npm test --prefix payments
```

The tests cover currency/price tampering, atomic reservations, duplicate and invalid-signature webhooks, response-loss recovery, asynchronous failures, expiry, address capture, success-page forgery, durable sold stock and origin restrictions. No live API keys are required.

To test row-lock concurrency locally, set `TEST_DATABASE_URL` to a **disposable** PostgreSQL database with a name ending in `_test` and run the same test command. These tests clear the payment tables; never point them at a live order database. CI provisions its own disposable PostgreSQL 16 service.
