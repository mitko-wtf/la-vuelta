// Library entry point. Re-exports the framework-agnostic core so the package
// can be imported from a backend or a frontend:
//
//   import { LaVuelta, deriveScripts, winnerOf } from "la-vuelta-off-chain";
//
// Node-only helpers (environment, wallets from a mnemonic) live behind the
// "la-vuelta-off-chain/node" subpath so they never reach a browser bundle.
export * from "./contract.js";
