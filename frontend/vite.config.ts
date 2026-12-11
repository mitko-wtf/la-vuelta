import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

import { laVueltaApi } from "./server/api";

// One command (`just frontend`) serves the player app, the merchant screens
// and the backend API together. The API middleware keeps the provider key and
// the backend wallet on the server side.
export default defineConfig({
  plugins: [
    nodePolyfills({ include: ["buffer", "process", "util", "stream", "events", "crypto"], globals: { Buffer: true, process: true } }),
    {
      name: "la-vuelta-api",
      configureServer(server) {
        server.middlewares.use(laVueltaApi());
      },
      configurePreviewServer(server) {
        server.middlewares.use(laVueltaApi());
      },
    },
  ],
  // The off-chain library is linked from ../off-chain; resolve its Cardano
  // dependencies from this package so the bundle carries one copy of each.
  resolve: { dedupe: ["@meshsdk/core", "@meshsdk/core-cst", "@contracts-library/meshjs", "@noble/hashes"] },
  build: {
    target: "esnext",
    // Every page that exists is built: player app, merchant dashboard,
    // landing page and the public draw verification page.
    rollupOptions: {
      input: Object.fromEntries(
        ["index", "comercio", "landing", "landing-en", "verificar"]
          .filter((name) => existsSync(resolve(__dirname, `${name}.html`)))
          .map((name) => [name, resolve(__dirname, `${name}.html`)]),
      ),
    },
  },
  optimizeDeps: { esbuildOptions: { target: "esnext" } },
  server: { host: true, port: 5173 },
});
