// Production server: serves the built app (dist/) and the same API the dev
// server mounts. Used by `just frontend-prod` and by the hosted demo.
//   npm run build && npm run start   (PORT defaults to 8787)

import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { laVueltaApi } from "./api";


// Works both under Vite (CommonJS-style config bundle) and plain ESM (tsx).
const HERE = typeof __dirname !== "undefined" ? __dirname : dirname(fileURLToPath(import.meta.url));
const DIST = resolve(HERE, "..", "dist");
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
};

const api = laVueltaApi();

createServer((req, res) => {
  void api(req, res, () => {
    const url = new URL(req.url ?? "/", "http://localhost");
    let path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
    if (path.endsWith("/")) path += "index.html";
    let file = join(DIST, path);
    if (!file.startsWith(DIST)) {
      res.statusCode = 403;
      return res.end();
    }
    if (!existsSync(file) && existsSync(file + ".html")) file += ".html";
    if (!existsSync(file) || !statSync(file).isFile()) file = join(DIST, "index.html");
    res.setHeader("content-type", TYPES[extname(file)] ?? "application/octet-stream");
    if (file.includes("/assets/")) res.setHeader("cache-control", "public, max-age=31536000, immutable");
    createReadStream(file).pipe(res);
  });
}).listen(Number(process.env.PORT ?? 8787), () => {
  console.log(`La Vuelta on http://localhost:${process.env.PORT ?? 8787}`);
});
