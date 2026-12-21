import express from "express";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { page, summary, esc, money } from "./pages.js";
export function app({
  store,
  checkout,
  stripe,
  webhookSecret,
  origin,
  siteOrigin,
  enabled,
  live,
}) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(
    helmet({
      referrerPolicy: { policy: "same-origin" },
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", "https://mokoshthreads.com"],
          formAction: ["'self'", "https://checkout.stripe.com"],
          connectSrc: ["'self'"],
          frameAncestors: ["'none'"],
        },
      },
    }),
  );
  app.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  const events = new Set([
    "checkout.session.completed",
    "checkout.session.async_payment_succeeded",
    "checkout.session.async_payment_failed",
    "checkout.session.expired",
  ]);
  app.post(
    "/stripe/webhook",
    express.raw({ type: "application/json", limit: "128kb" }),
    async (req, res) => {
      let event;
      try {
        event = stripe.webhooks.constructEvent(
          req.body,
          req.headers["stripe-signature"],
          webhookSecret,
        );
      } catch {
        return res.status(400).send("Invalid webhook signature");
      }
      if (event.livemode !== live)
        return res.status(400).send("Wrong payment mode");
      try {
        if (events.has(event.type))
          await checkout.inspect(event.data.object.id, event.id, event.type);
        res.sendStatus(200);
      } catch {
        console.error("Webhook processing failed:", event.id);
        res.sendStatus(500);
      }
    },
  );
  app.use(express.json({ limit: "4kb" }));
  app.use(express.urlencoded({ extended: false, limit: "4kb" }));
  app.use(
    express.static(new URL("../public/", import.meta.url).pathname, {
      index: false,
    }),
  );
  app.get("/health/ready", async (req, res) => {
    try {
      await store.pool.query("SELECT 1");
      res.json({
        ready: true,
        checkoutEnabled: enabled,
        mode: live ? "live" : "test",
      });
    } catch {
      res.sendStatus(503);
    }
  });
  app.get("/api/catalogue", async (req, res, next) => {
    if (req.headers.origin === siteOrigin) {
      res.set("Access-Control-Allow-Origin", siteOrigin);
      res.vary("Origin");
    }
    try {
      res.json({
        checkoutEnabled: enabled,
        mode: live ? "live" : "test",
        items: await store.list(),
      });
    } catch (e) {
      next(e);
    }
  });
  app.get("/checkout", async (req, res, next) => {
    try {
      const w = await store.item(String(req.query.watch || ""));
      if (!w)
        return res
          .status(404)
          .send(
            page("Watch unavailable", "<h1>This watch is unavailable.</h1>"),
          );
      res.send(summary(w, enabled, live));
    } catch (e) {
      next(e);
    }
  });
  app.post(
    "/api/checkout",
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 10,
      standardHeaders: "draft-8",
      legacyHeaders: false,
    }),
    async (req, res, next) => {
      if (req.headers.origin !== origin)
        return res.status(403).send("Checkout must start on this website.");
      if (!enabled)
        return res
          .status(503)
          .send(
            page(
              "Checkout unavailable",
              "<h1>Checkout is not enabled yet.</h1>",
            ),
          );
      if (
        typeof req.body.watchId !== "string" ||
        typeof req.body.currency !== "string"
      )
        return res.sendStatus(400);
      try {
        res.redirect(
          303,
          await checkout.start(req.body.watchId, req.body.currency),
        );
      } catch (e) {
        next(e);
      }
    },
  );
  app.get("/complete", async (req, res, next) => {
    try {
      const id = String(req.query.session_id || "");
      const o = /^cs_[A-Za-z0-9_]+$/.test(id)
        ? await store.bySession(id)
        : null;
      if (!o)
        return res
          .status(404)
          .send(
            page(
              "Order not found",
              "<h1>We could not find this checkout.</h1><p>Please contact Mokosh Threads if a payment was taken.</p>",
            ),
          );
      const paid = o.state === "paid";
      const pending = ["creating", "open", "pending"].includes(o.state);
      res.send(
        page(
          paid ? "Payment confirmed" : "Payment status",
          `<h1>${paid ? "Thank you — payment confirmed" : pending ? "We’re checking your payment" : "Please contact Mokosh Threads"}</h1><h2>${esc(o.name)}</h2><p>${money(o.amount, o.currency)}</p><p>${paid ? "Your order has been recorded for delivery." : pending ? "Payment confirmation can take a little time. This page will check again automatically. Please do not pay again." : "Quote your Stripe receipt or checkout reference when contacting us."}</p>${pending ? '<p id="payment-pending" role="status">Awaiting payment confirmation…</p>' : ""}<a href="https://mokoshthreads.com/watches/">Return to watches</a>`,
        ),
      );
    } catch (e) {
      next(e);
    }
  });
  app.get("/cancel", (req, res) =>
    res.send(
      page(
        "Checkout cancelled",
        '<h1>Checkout cancelled</h1><p>If you have not paid, the watch becomes available when the checkout expires. If you completed a payment, wait for its confirmation before trying again.</p><a href="https://mokoshthreads.com/watches/">Return to watches</a>',
      ),
    ),
  );
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status =
      error.status === 409 ? 409 : error.status === 400 ? 400 : 503;
    if (status === 503)
      console.error("Payment request could not be confirmed.");
    res
      .status(status)
      .send(
        page(
          "Checkout unavailable",
          `<h1>${status === 409 ? "This watch is unavailable" : status === 400 ? "Check your selection" : "Checkout could not be confirmed"}</h1><p>${status === 503 ? "Please wait before trying again. Contact Mokosh Threads if you made a payment." : esc(error.message)}</p><a href="https://mokoshthreads.com/watches/">Return to watches</a>`,
        ),
      );
  });
  return app;
}
