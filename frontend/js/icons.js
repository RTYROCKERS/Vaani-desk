// Lightweight zero-dependency inline SVG icons + Kiosk medical pictograms (~3 KB).
const NS = "http://www.w3.org/2000/svg";

const PATHS = {
  home: "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
  mic: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zm-6 9a6 6 0 0 0 12 0M12 18v3m-3 0h6",
  phone: "M22 16.9v3a2 2 0 0 1-2.2 2A19.8 19.8 0 0 1 3.1 5.2 2 2 0 0 1 5.1 3h3a2 2 0 0 1 2 1.7c.1 1 .4 2 .7 2.8a2 2 0 0 1-.5 2.1L9 10.9a16 16 0 0 0 4.1 4.1l1.3-1.3a2 2 0 0 1 2.1-.5c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z",
  "phone-off": "M3 14.5c2.6-2.3 5.7-3.5 9-3.5s6.4 1.2 9 3.5l-2 2.5a1 1 0 0 1-1.3.1l-2.3-1.8a1 1 0 0 1-.4-.8v-1.2a12 12 0 0 0-6 0v1.2a1 1 0 0 1-.4.8l-2.3 1.8a1 1 0 0 1-1.3-.1z",
  check: "M5 12.5 9.5 17 19 7.5",
  x: "M6 6l12 12M18 6 6 18",
  alert: "M10.3 3.9 1.8 18.5A2 2 0 0 0 3.5 21.5h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4.5m0 3.5h.01",
  bell: "M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0",
  printer: "M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v7H6z",
  qr: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM6 6h1v1H6zM17 6h1v1h-1zM6 17h1v1H6zM14 14h3v3h-3zM18 18h3v3h-3zM18 14h3v2h-3zM14 19h2v2h-2z",
  refresh: "M21 12a9 9 0 1 1-2.6-6.4L21 8m0-5v5h-5",
  "arrow-right": "M5 12h14m-6-6 6 6-6 6",
  "arrow-left": "M19 12H5m6-6-6 6 6 6",
  split: "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zm9-2v18",
  volume: "M11 5 6 9H2v6h4l5 4zM15.5 8.5a5 5 0 0 1 0 7M18.8 5.2a9.5 9.5 0 0 1 0 13.6",
  lock: "M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4",
  logout: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
  clipboard: "M9 3h6v4H9zM7 5H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zm10 2-4.3-4.3",
  users: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 7a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm13 14v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75",
  shield: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10zm-3-10 2 2 4-4",
  sun: "M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zm0-5v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4m11.4-11.4 1.4-1.4",
  calendar: "M4 5h16v16H4zM16 3v4M8 3v4M4 10h16",
  "calendar-plus": "M4 5h16v16H4zM16 3v4M8 3v4M4 10h16M12 13v5M9.5 15.5h5",
  /* Kiosk medical & body-part pictograms */
  stomach: "M9 4v3a3 3 0 0 1-3 3c-1.5 0-2.5 1.3-2.5 3.2C3.5 17 6.5 20 11 20c4.5 0 8.5-3.2 8.5-8.2 0-3.2-2-5.3-4.5-5.3-1.8 0-3 1-3.5 2.3M10 14.5h4",
  chest: "M12 20.5s-7.5-4.8-7.5-10.3A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 7.5 3.2c0 5.5-7.5 10.3-7.5 10.3z",
  bone: "M7.5 4.5a2.5 2.5 0 1 0-3 3 2.5 2.5 0 1 0 3 3l6 6a2.5 2.5 0 1 0 3 3 2.5 2.5 0 1 0-3-3l-6-6a2.5 2.5 0 0 0 0-6z",
  ear: "M6 8.5a6.5 6.5 0 1 1 13 0c0 4-3 5-3 7.5a3 3 0 0 1-6 0M10 9a2.5 2.5 0 0 1 5 0c0 1.8-1.5 2.3-1.5 4",
  female: "M12 14a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11zm0 0v7m-3-3h6",
  child: "M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM6 21v-2a6 6 0 0 1 12 0v2",
  fever: "M14 14.8V5a2 2 0 0 0-4 0v9.8a4 4 0 1 0 4 0zM12 17a1 1 0 1 0 0-2 1 1 0 0 0 0 2z",
  other: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zm-2.5-11a2.5 2.5 0 1 1 4.2 1.8c-.9.7-1.7 1.2-1.7 2.2m0 3h.01",
  cross: "M9 3h6v6h6v6h-6v6H9v-6H3V9h6z",
};

/** Create a crisp, accessible inline SVG icon element. */
export function svgIcon(name, { size = 18, cls = "", stroke = 2 } = {}) {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", name === "cross" ? "currentColor" : "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", String(stroke));
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", cls ? `svg-ic ${cls}` : "svg-ic");
  const p = document.createElementNS(NS, "path");
  p.setAttribute("d", PATHS[name] || PATHS.other);
  svg.append(p);
  return svg;
}
