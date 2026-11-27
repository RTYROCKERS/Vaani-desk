/* Runtime config. Defaults: backend on the same host as this page, port 8000 — so `docker compose up`
   works with no configuration. The GitHub Pages workflow overwrites this file at deploy time from the
   Actions variable API_PUBLIC_URL (never committed). */
window.OPD_CONFIG = window.OPD_CONFIG || {};
(function (c) {
  var host = location.hostname || "localhost";
  var http = location.protocol === "https:" ? "https:" : "http:";
  if (!c.API_BASE) c.API_BASE = http + "//" + host + ":8000";
  c.API_BASE = String(c.API_BASE).replace(/\/+$/, "");
  if (!c.WS_BASE) c.WS_BASE = c.API_BASE.replace(/^http/, "ws");
  c.WS_BASE = String(c.WS_BASE).replace(/\/+$/, "");
})(window.OPD_CONFIG);
