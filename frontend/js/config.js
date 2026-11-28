/* Runtime config. Defaults to same-origin when served directly by FastAPI (single-server route mode).
   If accessed from the static / Vite dev port :8080, falls back to :8000 on the same host. */
window.OPD_CONFIG = window.OPD_CONFIG || {};
(function (c) {
  var host = location.hostname || "localhost";
  var http = location.protocol === "https:" ? "https:" : "http:";
  if (!c.API_BASE) {
    c.API_BASE = location.port === "8080"
      ? (http + "//" + host + ":8000")
      : location.origin;
  }
  c.API_BASE = String(c.API_BASE).replace(/\/+$/, "");
  if (!c.WS_BASE) c.WS_BASE = c.API_BASE.replace(/^http/, "ws");
  c.WS_BASE = String(c.WS_BASE).replace(/\/+$/, "");
})(window.OPD_CONFIG);
