import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { Store } from "../src/store.js";
import { Checkout } from "../src/checkout.js";
import { catalogue } from "../src/catalogue.js";
import { app } from "../src/app.js";
let db, store, checkout, stripe, server, url;
const sessions = new Map();
let lostResponse = false;
const realStripe = new Stripe("sk_test_placeholder");
before(async () => {
  if (process.env.TEST_DATABASE_URL) {
    if (!new URL(process.env.TEST_DATABASE_URL).pathname.endsWith("_test"))
      throw Error("Use a disposable database whose name ends in _test");
    const pool = new pg.Pool({
      connectionString: process.env.TEST_DATABASE_URL,
      max: 8,
    });
    db = {
      exec: (sql) => pool.query(sql),
      query: (sql, args) => pool.query(sql, args),
      close: () => pool.end(),
    };
    store = new Store(pool);
  } else {
    db = new PGlite();
    let tail = Promise.resolve();
    const query = async (sql, args) => {
      let r;
      if (sql.includes("CREATE TABLE")) r = (await db.exec(sql)).at(-1);
      else r = await db.query(sql, args);
      return { ...r, rowCount: r.affectedRows ?? r.rows.length };
    };
    const pool = {
      query,
      async connect() {
        let release;
        const next = new Promise((r) => {
          release = r;
        });
        const prior = tail;
        tail = next;
        await prior;
        return { query, release };
      },
    };
    store = new Store(pool);
  }
  await store.init([
    {
      id: "test-watch",
      name: "Test <Watch>",
      image: "https://mokoshthreads.com/watch.jpg",
      sgd: 9000,
      myr: 27900,
    },
  ]);
  stripe = {
    webhooks: realStripe.webhooks,
    paymentIntents: {
      retrieve: async () => ({ status: "requires_payment_method" }),
    },
    checkout: {
      sessions: {
        async create(payload, { idempotencyKey }) {
          let s = sessions.get(idempotencyKey);
          if (!s) {
            s = {
              id: "cs_test_" + idempotencyKey.replaceAll("-", ""),
              url: "https://checkout.stripe.com/c/pay/test",
              metadata: payload.metadata,
              amount_total: payload.line_items[0].price_data.unit_amount,
              currency: payload.line_items[0].price_data.currency,
              livemode: false,
              payment_status: "unpaid",
              status: "open",
            };
            sessions.set(idempotencyKey, s);
          }
          if (lostResponse) {
            lostResponse = false;
            throw Error("Response lost after Stripe created session");
          }
          return s;
        },
        async retrieve(id) {
          const s = [...sessions.values()].find((s) => s.id === id);
          if (!s) throw Error("No session");
          return s;
        },
      },
    },
  };
  checkout = new Checkout(store, stripe, "https://payments.example", false);
  server = app({
    store,
    checkout,
    stripe,
    webhookSecret: "whsec_test",
    origin: "https://payments.example",
    siteOrigin: "https://mokoshthreads.com",
    enabled: true,
    live: false,
  }).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  url = "http://127.0.0.1:" + server.address().port;
});
after(async () => {
  await new Promise((r) => server.close(r));
  await db.close();
});
async function reset() {
  await db.exec(
    "DELETE FROM payment_events; DELETE FROM order_outbox; DELETE FROM watch_orders; UPDATE watch_stock SET state='available',reserved_by=NULL,enabled=true,sgd=9000,myr=27900;",
  );
  sessions.clear();
}
function session() {
  return [...sessions.values()][0];
}
function paid(s) {
  Object.assign(s, {
    status: "complete",
    payment_status: "paid",
    customer_details: { email: "buyer@example.com", phone: "+6512345678" },
    collected_information: {
      shipping_details: {
        name: "Buyer",
        address: {
          country: "SG",
          line1: "1 Test Street",
          postal_code: "123456",
        },
      },
    },
  });
}

test("imports 50 individual watches and excludes sold items and the dial collection", async () => {
  const rows = await catalogue(
    new URL("../../watches/watches.json", import.meta.url),
  );
  assert.equal(rows.length, 50);
  assert(!rows.some((w) => w.id === "collectible-dials"));
  assert(rows.every((w) => w.myr === Math.round(w.sgd * 3.1)));
});
test("two buyers cannot reserve the same single-piece watch", async () => {
  await reset();
  const results = await Promise.allSettled([
    checkout.start("test-watch", "sgd"),
    checkout.start("test-watch", "myr"),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.find((r) => r.status === "rejected").reason.status, 409);
});
test("prices, quantity, SGD PayNow and shipping countries come from server configuration", async () => {
  await reset();
  await checkout.start("test-watch", "sgd");
  const o = (await store.pending())[0];
  const p = o.checkout_payload;
  assert.deepEqual(p.payment_method_types, ["card", "paynow"]);
  assert.equal(p.line_items[0].quantity, 1);
  assert.equal(p.line_items[0].price_data.unit_amount, 9000);
  assert.deepEqual(p.shipping_address_collection.allowed_countries, [
    "SG",
    "MY",
  ]);
  assert(p.phone_number_collection.enabled);
  assert.equal(p.shipping_options[0].shipping_rate_data.fixed_amount.amount, 0);
});
test("MYR is an actual MYR charge and PayNow is not offered for that currency", async () => {
  await reset();
  await checkout.start("test-watch", "myr");
  assert.equal(session().currency, "myr");
  assert.equal(session().amount_total, 27900);
  assert.deepEqual(
    (await store.pending())[0].checkout_payload.payment_method_types,
    ["card"],
  );
});
test("unsupported currencies and nonexistent products cannot create sessions", async () => {
  await reset();
  await assert.rejects(checkout.start("test-watch", "usd"), { status: 400 });
  await assert.rejects(checkout.start("missing", "sgd"), { status: 409 });
  assert.equal(sessions.size, 0);
});
test("ambiguous Stripe response keeps stock held; reconciliation recovers same session", async () => {
  await reset();
  lostResponse = true;
  await assert.rejects(checkout.start("test-watch", "sgd"));
  assert.equal((await store.item("test-watch")).state, "reserved");
  assert.equal(sessions.size, 1);
  await checkout.reconcile();
  assert.equal(sessions.size, 1);
  assert.equal((await store.pending())[0].state, "open");
});
test("signed payment confirmation records the address and emits one future-notification event", async () => {
  await reset();
  await checkout.start("test-watch", "sgd");
  paid(session());
  const body = JSON.stringify({
    id: "evt_paid",
    type: "checkout.session.completed",
    livemode: false,
    data: { object: session() },
  });
  const signature = realStripe.webhooks.generateTestHeaderString({
    payload: body,
    secret: "whsec_test",
  });
  for (let i = 0; i < 2; i++) {
    const r = await fetch(url + "/stripe/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "stripe-signature": signature,
      },
      body,
    });
    assert.equal(r.status, 200);
  }
  const o = await store.order(session().metadata.order_id);
  assert.equal(o.state, "paid");
  assert.equal(o.customer.shipping.address.country, "SG");
  assert.equal((await store.item("test-watch")).state, "sold");
  assert.equal((await db.query("SELECT * FROM order_outbox")).rows.length, 1);
  await assert.rejects(checkout.start("test-watch", "sgd"), { status: 409 });
});
test("a paid order without a deliverable address is held for review and never resold", async () => {
  await reset();
  await checkout.start("test-watch", "sgd");
  paid(session());
  session().collected_information = null;
  await checkout.inspect(
    session().id,
    "evt_no_address",
    "checkout.session.completed",
  );
  assert.equal(
    (await store.order(session().metadata.order_id)).state,
    "paid_needs_address",
  );
  assert.equal((await store.item("test-watch")).state, "sold");
  assert.equal(
    (await db.query("SELECT kind FROM order_outbox")).rows[0].kind,
    "order.needs_review",
  );
});
test("invalid webhook signatures do not change inventory", async () => {
  await reset();
  await checkout.start("test-watch", "sgd");
  const r = await fetch(url + "/stripe/webhook", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "stripe-signature": "invalid",
    },
    body: "{}",
  });
  assert.equal(r.status, 400);
  assert.equal((await store.item("test-watch")).state, "reserved");
});
test("a forged success URL cannot mark an unpaid order paid", async () => {
  await reset();
  await checkout.start("test-watch", "sgd");
  const r = await fetch(url + "/complete?session_id=" + session().id);
  assert.match(await r.text(), /checking your payment/);
  assert.equal((await store.item("test-watch")).state, "reserved");
});
test("pending asynchronous payments retain inventory; failed payments release it", async () => {
  await reset();
  await checkout.start("test-watch", "sgd");
  Object.assign(session(), { status: "complete", payment_intent: "pi_test" });
  await checkout.inspect(
    session().id,
    "evt_pending",
    "checkout.session.completed",
  );
  assert.equal(
    (await store.order(session().metadata.order_id)).state,
    "pending",
  );
  assert.equal((await store.item("test-watch")).state, "reserved");
  await checkout.inspect(
    session().id,
    "evt_failed",
    "checkout.session.async_payment_failed",
  );
  assert.equal((await store.item("test-watch")).state, "available");
});
test("expiration releases only its own reservation and stale expiry cannot reopen a paid watch", async () => {
  await reset();
  await checkout.start("test-watch", "sgd");
  session().status = "expired";
  await checkout.inspect(
    session().id,
    "evt_expired",
    "checkout.session.expired",
  );
  assert.equal((await store.item("test-watch")).state, "available");
  await checkout.start("test-watch", "myr");
  const latest = [...sessions.values()].at(-1);
  paid(latest);
  await checkout.inspect(latest.id, "evt_paid_2", "checkout.session.completed");
  await checkout.inspect(session().id, "evt_stale", "checkout.session.expired");
  assert.equal((await store.item("test-watch")).state, "sold");
});
test("mismatched amount, currency, mode or session identity cannot fulfil an order", async () => {
  await reset();
  await checkout.start("test-watch", "sgd");
  const s = session();
  paid(s);
  for (const patch of [
    { amount_total: 1 },
    { currency: "myr" },
    { livemode: true },
    { id: "cs_other" },
  ])
    await assert.rejects(store.apply({ ...s, ...patch }, randomUUID(), false));
  assert.equal((await store.item("test-watch")).state, "reserved");
});
test("catalogue imports do not reset paid stock or silently reopen removed products", async () => {
  await reset();
  await checkout.start("test-watch", "sgd");
  paid(session());
  await checkout.inspect(
    session().id,
    "evt_paid_3",
    "checkout.session.completed",
  );
  await store.init([
    {
      id: "test-watch",
      name: "Updated",
      image: "https://mokoshthreads.com/watch.jpg",
      sgd: 8000,
      myr: 24800,
    },
  ]);
  assert.equal((await store.item("test-watch")).state, "sold");
  await store.init([]);
  assert.equal(await store.item("test-watch"), undefined);
});
test("API CORS is limited to the storefront and exposes no customer records", async () => {
  const r = await fetch(url + "/api/catalogue", {
    headers: { Origin: "https://mokoshthreads.com" },
  });
  assert.equal(
    r.headers.get("access-control-allow-origin"),
    "https://mokoshthreads.com",
  );
  assert.equal((await r.json()).mode, "test");
  const other = await fetch(url + "/api/catalogue", {
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(other.headers.get("access-control-allow-origin"), null);
});
test("foreign origin cannot reserve a watch; client-supplied prices are ignored", async () => {
  await reset();
  let r = await fetch(url + "/api/checkout", {
    method: "POST",
    headers: {
      Origin: "https://evil.example",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ watchId: "test-watch", currency: "sgd", amount: 1 }),
    redirect: "manual",
  });
  assert.equal(r.status, 403);
  r = await fetch(url + "/api/checkout", {
    method: "POST",
    headers: {
      Origin: "https://payments.example",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ watchId: "test-watch", currency: "sgd", amount: 1 }),
    redirect: "manual",
  });
  assert.equal(r.status, 303);
  assert.equal(session().amount_total, 9000);
});

test("disabled checkout never reserves stock", async () => {
  await reset();
  const disabled = app({
    store,
    checkout,
    stripe,
    webhookSecret: "whsec_test",
    origin: "https://payments.example",
    siteOrigin: "https://mokoshthreads.com",
    enabled: false,
    live: false,
  }).listen(0, "127.0.0.1");
  await new Promise((r) => disabled.once("listening", r));
  try {
    const r = await fetch(
      "http://127.0.0.1:" + disabled.address().port + "/api/checkout",
      {
        method: "POST",
        headers: {
          Origin: "https://payments.example",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ watchId: "test-watch", currency: "sgd" }),
      },
    );
    assert.equal(r.status, 503);
    assert.equal((await store.item("test-watch")).state, "available");
  } finally {
    await new Promise((r) => disabled.close(r));
  }
});
test("test/live webhook mismatch cannot confirm payment", async () => {
  await reset();
  await checkout.start("test-watch", "sgd");
  paid(session());
  const body = JSON.stringify({
    id: "evt_wrong_mode",
    type: "checkout.session.completed",
    livemode: true,
    data: { object: session() },
  });
  const signature = realStripe.webhooks.generateTestHeaderString({
    payload: body,
    secret: "whsec_test",
  });
  const r = await fetch(url + "/stripe/webhook", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "stripe-signature": signature,
    },
    body,
  });
  assert.equal(r.status, 400);
  assert.equal((await store.item("test-watch")).state, "reserved");
});

test("checkout preserves the form origin and allows the Stripe redirect", async () => {
  await reset();
  const response = await fetch(url + "/checkout?watch=test-watch");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("referrer-policy"), "same-origin");
  assert.ok(
    response.headers.get("content-security-policy").split(";")
      .includes("form-action 'self' https://checkout.stripe.com"),
  );
});
