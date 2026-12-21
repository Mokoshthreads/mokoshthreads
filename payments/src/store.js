import { readFile } from "node:fs/promises";
export class Store {
  constructor(pool) {
    this.pool = pool;
  }
  async transaction(fn) {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      const result = await fn(c);
      await c.query("COMMIT");
      return result;
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }
  async init(items) {
    await this.transaction(async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(914312)");
      await c.query(
        await readFile(new URL("./schema.sql", import.meta.url), "utf8"),
      );
      await c.query("UPDATE watch_stock SET enabled=false");
      for (const w of items)
        await c.query(
          `INSERT INTO watch_stock(id,name,image,sgd,myr) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(id) DO UPDATE SET name=$2,image=$3,sgd=$4,myr=$5,enabled=true`,
          [w.id, w.name, w.image, w.sgd, w.myr],
        );
    });
  }
  async list() {
    return (
      await this.pool.query(
        "SELECT id,name,image,sgd,myr,state FROM watch_stock WHERE enabled=true",
      )
    ).rows;
  }
  async item(id) {
    return (
      await this.pool.query(
        "SELECT * FROM watch_stock WHERE id=$1 AND enabled=true",
        [id],
      )
    ).rows[0];
  }
  async reserve(id, currency, orderId, makePayload) {
    return this.transaction(async (c) => {
      const w = (
        await c.query("SELECT * FROM watch_stock WHERE id=$1 FOR UPDATE", [id])
      ).rows[0];
      if (!w?.enabled || w.state !== "available")
        throw Object.assign(
          Error("This watch is unavailable or temporarily reserved."),
          { status: 409 },
        );
      const amount = w[currency];
      const payload = makePayload(w, amount);
      const o = (
        await c.query(
          `INSERT INTO watch_orders(id,watch_id,name,currency,amount,checkout_payload)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
          [orderId, id, w.name, currency, amount, JSON.stringify(payload)],
        )
      ).rows[0];
      await c.query(
        "UPDATE watch_stock SET state='reserved',reserved_by=$2 WHERE id=$1",
        [id, orderId],
      );
      return o;
    });
  }
  async attach(orderId, sessionId) {
    await this.pool.query(
      `UPDATE watch_orders SET session_id=$2,state=CASE WHEN state='creating' THEN 'open' ELSE state END,
      updated_at=now() WHERE id=$1 AND (session_id IS NULL OR session_id=$2)`,
      [orderId, sessionId],
    );
  }
  async order(id) {
    return (
      await this.pool.query("SELECT * FROM watch_orders WHERE id=$1", [id])
    ).rows[0];
  }
  async bySession(id) {
    return (
      await this.pool.query(
        "SELECT name,currency,amount,state FROM watch_orders WHERE session_id=$1",
        [id],
      )
    ).rows[0];
  }
  async pending() {
    return (
      await this.pool.query(
        "SELECT * FROM watch_orders WHERE state IN ('creating','open','pending') ORDER BY created_at LIMIT 100",
      )
    ).rows;
  }
  async apply(session, eventId, live, failureConfirmed = false) {
    return this.transaction(async (c) => {
      if (
        eventId &&
        (await c.query("SELECT id FROM payment_events WHERE id=$1", [eventId]))
          .rowCount
      )
        return;
      const id = session.metadata?.order_id;
      if (
        !id ||
        !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(id)
      )
        return;
      // Lock inventory first everywhere, including checkout, to avoid lock-order deadlocks.
      const base = (
        await c.query("SELECT watch_id FROM watch_orders WHERE id=$1", [id])
      ).rows[0];
      if (!base) return; // Ignore events belonging to the other Stripe project.
      const stock = (
        await c.query("SELECT * FROM watch_stock WHERE id=$1 FOR UPDATE", [
          base.watch_id,
        ])
      ).rows[0];
      const o = (
        await c.query("SELECT * FROM watch_orders WHERE id=$1 FOR UPDATE", [id])
      ).rows[0];
      if (
        session.livemode !== live ||
        session.metadata.watch_id !== o.watch_id ||
        session.currency !== o.currency ||
        session.amount_total !== o.amount ||
        (o.session_id && session.id !== o.session_id)
      )
        throw Error("Checkout validation failed");
      const shipping =
        session.collected_information?.shipping_details ||
        session.shipping_details;
      const customer = { details: session.customer_details, shipping };
      let state = o.state;
      if (session.payment_status === "paid") {
        const address = shipping?.address;
        const deliverable = Boolean(
          shipping?.name &&
          address?.line1 &&
          address?.postal_code &&
          ["SG", "MY"].includes(address.country),
        );
        state =
          stock.reserved_by === id ||
          o.state === "paid" ||
          o.state === "paid_needs_address"
            ? deliverable
              ? "paid"
              : "paid_needs_address"
            : "paid_conflict";
        await c.query("UPDATE watch_stock SET state='sold' WHERE id=$1", [
          o.watch_id,
        ]);
        await c.query(
          "INSERT INTO order_outbox(order_id,kind) VALUES($1,$2) ON CONFLICT DO NOTHING",
          [id, state === "paid" ? "order.paid" : "order.needs_review"],
        );
      } else if (!o.state.startsWith("paid")) {
        if (session.status === "expired" || failureConfirmed) {
          state = session.status === "expired" ? "expired" : "failed";
          await c.query(
            "UPDATE watch_stock SET state='available',reserved_by=NULL WHERE id=$1 AND reserved_by=$2 AND state='reserved'",
            [o.watch_id, id],
          );
        } else if (
          session.status === "complete" &&
          !["expired", "failed"].includes(o.state)
        )
          state = "pending";
      }
      await c.query(
        "UPDATE watch_orders SET session_id=$2,state=$3,customer=$4,updated_at=now() WHERE id=$1",
        [id, session.id, state, JSON.stringify(customer)],
      );
      if (eventId)
        await c.query(
          "INSERT INTO payment_events(id) VALUES($1) ON CONFLICT DO NOTHING",
          [eventId],
        );
    });
  }
}
