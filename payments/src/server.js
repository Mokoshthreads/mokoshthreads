import pg from "pg";
import Stripe from "stripe";
import { catalogue } from "./catalogue.js";
import { Store } from "./store.js";
import { Checkout } from "./checkout.js";
import { app } from "./app.js";
const env = process.env;
for (const key of [
  "DATABASE_URL",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "PUBLIC_ORIGIN",
  "PAYMENTS_MODE",
])
  if (!env[key]) throw Error("Missing setting: " + key);
const live = env.PAYMENTS_MODE === "live";
if (!["test", "live"].includes(env.PAYMENTS_MODE))
  throw Error("Invalid payment mode");
if (!env.STRIPE_SECRET_KEY.startsWith(live ? "sk_live_" : "sk_test_"))
  throw Error("Stripe key does not match payment mode");
const origin = new URL(env.PUBLIC_ORIGIN).origin;
if (origin !== env.PUBLIC_ORIGIN || new URL(origin).protocol !== "https:")
  throw Error("PUBLIC_ORIGIN must be an HTTPS origin without a trailing slash");
const siteOrigin = new URL(env.SITE_ORIGIN || "https://mokoshthreads.com")
  .origin;
const enabled = env.CHECKOUT_ENABLED === "true";
if (
  enabled &&
  /placeholder|replace|pending/i.test(
    env.STRIPE_SECRET_KEY + " " + env.STRIPE_WEBHOOK_SECRET,
  )
)
  throw Error(
    "Replace placeholder Stripe credentials before enabling checkout",
  );
const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 8 });
const store = new Store(pool);
await store.init(
  await catalogue(new URL("../../watches/watches.json", import.meta.url)),
);
const stripe = new Stripe(env.STRIPE_SECRET_KEY, {
  maxNetworkRetries: 2,
  timeout: 15000,
});
const checkout = new Checkout(store, stripe, origin, live);
const server = app({
  store,
  checkout,
  stripe,
  webhookSecret: env.STRIPE_WEBHOOK_SECRET,
  origin,
  siteOrigin,
  enabled,
  live,
}).listen(Number(env.PORT || 3000), "0.0.0.0", () =>
  console.log(
    "Mokosh checkout listening; mode:",
    env.PAYMENTS_MODE,
    "enabled:",
    enabled,
  ),
);
let running = false;
async function reconcile() {
  if (running) return;
  running = true;
  try {
    await checkout.reconcile();
  } catch {
    console.error("Reconciliation unavailable");
  } finally {
    running = false;
  }
}
const timer = setInterval(reconcile, 60000);
reconcile();
for (const signal of ["SIGTERM", "SIGINT"])
  process.on(signal, () => {
    clearInterval(timer);
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
  });
