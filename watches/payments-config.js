// Public configuration only. Never put Stripe secret keys here.
// Enable after the separate Railway service and its live webhook pass acceptance checks.
window.MOKOSH_PAYMENTS = Object.freeze({
  enabled: true,
  apiBaseUrl: "https://mokosh-live-live.up.railway.app",
  mode: "live"
});
