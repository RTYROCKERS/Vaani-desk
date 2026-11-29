import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import fs from "node:fs";
import path from "node:path";

const ROUTES = ["kiosk", "call", "web", "counter", "doctor", "pharmacy", "emergency", "emergency-board", "display", "admin", "track"];

const SPA_ROUTE_RE = /^\/($|(kiosk|call|web|counter|doctor|pharmacy|emergency|emergency-board|display|admin|track)(\/|$|\?)|[a-z]+\.html(\?|$))/;

/**
 * The app is one SPA (src/entry.html). For static hosts (GitHub Pages, nginx) every route also gets a real
 * HTML file so deep links and refreshes work without a server: dist/<route>.html, dist/<route>/index.html,
 * dist/index.html and dist/404.html (404 also covers /track/<slug>). Build output stays in dist/ (gitignored).
 */
function vaaniStaticRoutesPlugin(): Plugin {
  const rootDir = __dirname;
  const distDir = path.resolve(rootDir, "dist");
  const entryHtmlPath = path.resolve(rootDir, "src/entry.html");

  return {
    name: "vaani-static-routes",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url || "/";
        if (
          url.startsWith("/api/") ||
          url.startsWith("/ws/") ||
          url.startsWith("/src/") ||
          url.startsWith("/@") ||
          url.startsWith("/node_modules/") ||
          url.startsWith("/js/") ||
          url.startsWith("/css/") ||
          url.startsWith("/icons/") ||
          url === "/manifest.json" ||
          url === "/sw.js" ||
          url === "/favicon.ico"
        ) {
          return next();
        }
        if (SPA_ROUTE_RE.test(url)) {
          try {
            const rawHtml = fs.readFileSync(entryHtmlPath, "utf-8");
            const transformed = await server.transformIndexHtml(url, rawHtml);
            res.statusCode = 200;
            res.setHeader("Content-Type", "text/html; charset=utf-8");
            res.end(transformed);
            return;
          } catch (err) {
            return next(err as Error);
          }
        }
        next();
      });
    },
    closeBundle() {
      const builtEntry = path.join(distDir, "src", "entry.html");
      if (!fs.existsSync(builtEntry)) return;
      const html = fs.readFileSync(builtEntry, "utf-8");
      fs.writeFileSync(path.join(distDir, "index.html"), html, "utf-8");
      fs.writeFileSync(path.join(distDir, "404.html"), html, "utf-8");
      for (const route of ROUTES) {
        fs.writeFileSync(path.join(distDir, `${route}.html`), html, "utf-8");
        fs.mkdirSync(path.join(distDir, route), { recursive: true });
        fs.writeFileSync(path.join(distDir, route, "index.html"), html, "utf-8");
      }
      fs.rmSync(path.join(distDir, "src"), { recursive: true, force: true });
    },
  };
}

export default defineConfig({
  // VITE_BASE=/Vaani-desk/ for GitHub Pages project sites; "/" for nginx / FastAPI / dev.
  base: process.env.VITE_BASE || "/",
  plugins: [react(), tailwindcss(), vaaniStaticRoutesPlugin()],
  publicDir: "public",
  server: {
    host: "0.0.0.0",
    port: 8080,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://localhost:8000",
        changeOrigin: true,
      },
      "/ws": {
        target: "ws://localhost:8000",
        ws: true,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      input: {
        index: path.resolve(__dirname, "src/entry.html"),
      },
      output: {
        entryFileNames: "js/[name]-[hash].js",
        chunkFileNames: "js/[name]-[hash].js",
        assetFileNames: (assetInfo) => {
          const name = assetInfo.names?.[0] || assetInfo.name || "";
          if (name.endsWith(".css")) {
            return "css/app.css";
          }
          return "icons/[name]-[hash][extname]";
        },
      },
    },
  },
});
