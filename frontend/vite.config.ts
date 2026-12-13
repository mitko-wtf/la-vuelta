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
    // landing page, the public draw verification page and the site pages
    // (blog, guide, features, pricing, team; Spanish at the root, English
    // under en/). Pages are flat files, so prod.ts serves "/x" as "x.html".
    rollupOptions: {
      input: Object.fromEntries(
        [
          "index", "comercio", "landing", "landing-en", "verificar",
          "funciones", "para-quien", "precios", "guia-comercios", "equipo", "blog",
          "blog-volver-entre-semana", "blog-tarjeta-de-puntos-o-ruta-de-barrio",
          "blog-sorteo-sin-obligacion-de-compra", "blog-comercios-del-barrio-juntos",
          "en/features", "en/who-its-for", "en/pricing", "en/shop-guide", "en/team", "en/blog",
          "en/blog-bring-regulars-back-midweek", "en/blog-loyalty-card-vs-barrio-route",
          "en/blog-promo-raffle-no-purchase-necessary", "en/blog-small-shops-team-up",
        ]
          .filter((name) => existsSync(resolve(__dirname, `${name}.html`)))
          .map((name) => [name, resolve(__dirname, `${name}.html`)]),
      ),
    },
  },
  optimizeDeps: { esbuildOptions: { target: "esnext" } },
  server: { host: true, port: 5173 },
});
