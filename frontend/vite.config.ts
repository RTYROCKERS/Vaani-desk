import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import fs from "node:fs";
import path from "node:path";

const ROUTE_HTML_FILES = [
  "index.html",
  "kiosk.html",
  "call.html",
  "web.html",
  "counter.html",
  "doctor.html",
  "display.html",
  "admin.html",
  "track.html",
];

const SPA_ROUTE_RE = /^\/($|(kiosk|call|web|counter|doctor|display|admin|track)(\/|$|\?)|[a-z]+\.html(\?|$))/;

/**
 * Keeps Vite's source template at src/entry.html while syncing production builds
 * to the exact static layout FastAPI (backend/app/main.py + pages.py), nginx,
 * and GitHub Pages expect — with zero backend changes.
 */
function vaaniStaticCompatPlugin(): Plugin {
  const rootDir = __dirname;
  const distDir = path.resolve(rootDir, "dist");
  const entryHtmlPath = path.resolve(rootDir, "src/entry.html");

  return {
    name: "vaani-static-compat",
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

      // 1. Write root HTML files for every FastAPI / nginx / GitHub Pages route
      for (const filename of ROUTE_HTML_FILES) {
        fs.writeFileSync(path.join(rootDir, filename), html, "utf-8");
      }

      // 2. Sync built js/ and css/ directories cleanly to frontend/js and frontend/css
      for (const dirName of ["js", "css", "icons"]) {
        const srcSub = path.join(distDir, dirName);
        const destSub = path.join(rootDir, dirName);
        if (!fs.existsSync(srcSub)) continue;
        fs.rmSync(destSub, { recursive: true, force: true });
        fs.cpSync(srcSub, destSub, { recursive: true });
      }

      // 3. Ensure /css/app.css always exists (required by backend/tests/test_api.py)
      const cssDir = path.join(rootDir, "css");
      if (fs.existsSync(cssDir) && !fs.existsSync(path.join(cssDir, "app.css"))) {
        const firstCss = fs.readdirSync(cssDir).find((f) => f.endsWith(".css"));
        if (firstCss) {
          fs.copyFileSync(path.join(cssDir, firstCss), path.join(cssDir, "app.css"));
        }
      }

      // 4. Sync root public metadata files
      for (const meta of ["manifest.json", "sw.js", "404.html"]) {
        const srcFile = path.join(distDir, meta);
        if (fs.existsSync(srcFile)) {
          fs.copyFileSync(srcFile, path.join(rootDir, meta));
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), vaaniStaticCompatPlugin()],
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
