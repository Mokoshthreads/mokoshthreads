import { randomUUID } from "node:crypto";
export class Checkout {
  constructor(store, stripe, origin, live) {
    Object.assign(this, { store, stripe, origin, live });
  }
  async sessionFor(order) {
    // Retrying with the identical payload/key recovers a response lost during a restart.
    // Never create a second session after Stripe's idempotency retention window.
    if (Date.now() - new Date(order.created_at).getTime() > 20 * 60 * 60 * 1000)
      throw Error("Checkout needs operator reconciliation");
    const session = await this.stripe.checkout.sessions.create(
      order.checkout_payload,
      { idempotencyKey: order.id },
    );
    await this.store.attach(order.id, session.id);
    return session;
  }
  async start(watchId, currency) {
    if (!["sgd", "myr"].includes(currency))
      throw Object.assign(Error("Choose SGD or MYR."), { status: 400 });
    const id = randomUUID();
    const order = await this.store.reserve(
      watchId,
      currency,
      id,
      (watch, amount) => ({
        mode: "payment",
        client_reference_id: id,
        customer_creation: "always",
        metadata: {
          order_id: id,
          watch_id: watchId,
          project: "mokosh-watches",
        },
        payment_method_types:
          currency === "sgd" ? ["card", "paynow"] : ["card"],
        line_items: [
          {
            price_data: {
              currency,
              unit_amount: amount,
              product_data: { name: watch.name, images: [watch.image] },
            },
            quantity: 1,
          },
        ],
        shipping_address_collection: { allowed_countries: ["SG", "MY"] },
        phone_number_collection: { enabled: true },
        shipping_options: [
          {
            shipping_rate_data: {
              type: "fixed_amount",
              fixed_amount: { amount: 0, currency },
              display_name: "Free delivery — Singapore & Malaysia",
            },
          },
        ],
        expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
        success_url: this.origin + "/complete?session_id={CHECKOUT_SESSION_ID}",
        cancel_url: this.origin + "/cancel",
      }),
    );
    // Ambiguous API failures retain the reservation until reconciliation. They must not release inventory.
    const session = await this.sessionFor(order);
    const target = new URL(session.url);
    if (
      target.protocol !== "https:" ||
      target.hostname !== "checkout.stripe.com"
    )
      throw Error("Invalid checkout destination");
    return session.url;
  }
  async inspect(id, eventId, eventType) {
    const session = await this.stripe.checkout.sessions.retrieve(id);
    if (session.metadata?.project !== "mokosh-watches") return;
    let failed = false;
    if (
      eventType === "checkout.session.async_payment_failed" &&
      session.payment_intent &&
      session.payment_status !== "paid"
    ) {
      const intent = await this.stripe.paymentIntents.retrieve(
        typeof session.payment_intent === "string"
          ? session.payment_intent
          : session.payment_intent.id,
      );
      failed = ["canceled", "requires_payment_method"].includes(intent.status);
    }
    await this.store.apply(session, eventId, this.live, failed);
  }
  async reconcile() {
    for (const order of await this.store.pending()) {
      try {
        const id = order.session_id || (await this.sessionFor(order)).id;
        await this.inspect(id, null, null);
      } catch {
        console.error("Order reconciliation pending:", order.id);
      }
    }
  }
}
