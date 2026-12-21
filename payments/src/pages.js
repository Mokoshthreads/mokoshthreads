export const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export const money = (amount, currency) =>
  (currency === "sgd" ? "S$" : "RM") +
  new Intl.NumberFormat("en-SG", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount / 100);
export function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(title)} | Mokosh Threads</title><link rel="stylesheet" href="/checkout.css"></head><body><header><a href="https://mokoshthreads.com/">✣ Mokosh Threads</a></header><main><p class="eyebrow">Watch checkout</p>${body}</main><footer><a href="https://mokoshthreads.com/delivery/">Delivery</a> · <a href="https://mokoshthreads.com/returns/">Returns & exchanges</a> · <a href="https://mokoshthreads.com/contact/">Contact</a></footer><script src="/checkout.js" defer></script></body></html>`;
}
export function summary(w, enabled, live) {
  return page(
    w.name,
    `${!live ? '<p class="test-notice">TEST CHECKOUT — no real payment or delivery.</p>' : ""}<div class="product"><img src="${esc(w.image)}" alt="${esc(w.name)}"><div><h1>${esc(w.name)}</h1><p>One available piece. Free delivery to Singapore and Malaysia.</p><form action="/api/checkout" method="post"><input type="hidden" name="watchId" value="${esc(w.id)}"><fieldset><legend>Choose your payment currency</legend><label><input type="radio" name="currency" value="sgd" checked> SGD — ${money(w.sgd, "sgd")} <small>Cards or PayNow</small></label><label><input type="radio" name="currency" value="myr"> MYR — ${money(w.myr, "myr")} <small>Cards</small></label></fieldset><p>Your name, email, phone number and delivery address are collected securely at Stripe Checkout.</p><button type="submit" ${!enabled || w.state !== "available" ? "disabled" : ""}>${!enabled ? "Checkout not enabled" : w.state === "available" ? "Continue to secure checkout" : "Temporarily unavailable"}</button><p class="message" role="status"></p></form><p><a href="https://mokoshthreads.com/watches/">Return to the watch collection</a></p></div></div>`,
  );
}
