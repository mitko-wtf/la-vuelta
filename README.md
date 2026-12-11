# La Vuelta

**A neighbourhood passport game for Buenos Aires shops, with sponsor-funded raffles that anyone can verify on Cardano.**

Built for the Cardano DevX Hackathon 2026.

## Team

- Mitko ([@mitko-wtf](https://github.com/mitko-wtf))

## Overview

People in Buenos Aires move around their barrio in groups: the café in the morning, the verdulería, the heladería, a vermutería at night. Local loyalty apps reward going back to one shop. La Vuelta rewards going around.

- **Players** scan a QR code at participating shops to earn raffle tickets: one free ticket per shop per day (no purchase required), plus bonus tickets when the cashier confirms a purchase. Completing a route of shops earns extra tickets.
- **Sponsors** (brands, and shops donating their own products) each run a raffle and lock the prize on-chain up front.
- **Players choose** which raffles to enter, with live odds. Entries are capped at 50 tickets per person per raffle and are locked once entered.
- **Every Thursday at 21:00 (Buenos Aires)** the raffles are drawn with a commit-reveal scheme. The contract checks the reveal and pays the winner directly, so nobody can choose the result.
- **Shops** can notify the players who follow them (for example, a happy hour) through a wallet pass on the player's phone.

### Why Cardano

1. **Draws anyone can verify.** Ticket lists, odds and the winning calculation are public.
2. **Prizes are locked before the draw,** so winners always get paid.
3. **Tickets belong to players,** not to a company database.
4. Incentives and points is Cardano DeFi's weakest category in AlphaGrowth's audit (28.8 / 100). La Vuelta is built from ContractsLibrary components for exactly that gap.

### Business model

Sponsors pay to run raffles and appear on routes. Shops join free, and may later pay for featured placement. Details are in the pitch.

## Status

Work in progress during the hackathon (10 to 13 December 2026).

| Item | Status |
|---|---|
| cardano-init scaffold | Done (first commit) |
| Target network | Cardano preprod (deployed) |
| Validators (tickets, raffle; settings and vesting from ContractsLibrary) | Done, deployed |
| Tests for our validators | Done (62 Aiken tests + devnet end-to-end week) |
| Frontend (`just frontend`) | To do |
| Pitch (PDF) | To do |

## Run it

```bash
just build            # contracts + off-chain library
just test             # contract tests, off-chain tests, devnet end-to-end week
just frontend         # player app, merchant dashboard and landing, against preprod
```

`just frontend` serves:
- `http://localhost:5173/` player app (open it on a phone on the same network, or use the hosted link)
- `http://localhost:5173/comercio.html?local=la-cana` merchant dashboard
- `http://localhost:5173/landing.html` landing page

Configuration: copy `frontend/.env.example` values into `off-chain/.env.local` (gitignored): a preprod provider key (Demeter / Blockfrost-compatible), a throwaway backend wallet funded from the preprod faucet, a demo sponsor wallet and two master secrets. The operator CLI (`just -f off-chain/Justfile --list`) deploys, issues tickets, opens and draws raffles.

## Open source we build on

New code for the hackathon is ours. We build on, and credit:
- [cardano-init](https://github.com/input-output-hk/cardano-init) (project scaffold, first commit)
- [ContractsLibrary](https://github.com/input-output-hk/contracts-library) and [contracts-library-aiken](https://github.com/input-output-hk/contracts-library-aiken): `settings_typed` and linear vesting validators used unchanged, `@contracts-library/meshjs` transaction builders, pluggable authorization and withdraw-0 helpers (Apache-2.0)
- [Aiken](https://aiken-lang.org) and its stdlib, [aiken-lang/fuzz](https://github.com/aiken-lang/fuzz)
- [MeshJS](https://meshjs.dev) (`@meshsdk/core` 2.0)
- [Yaci DevKit](https://devkit.yaci.xyz) (local devnet)
- [Demeter](https://demeter.run) (hosted Blockfrost-compatible API)
- [@noble/hashes](https://github.com/paulmillr/noble-hashes), [Vite](https://vitejs.dev), [Geist](https://vercel.com/font) font

## Deployed on preprod

Deployed 11 December 2026. Deployment identifiers are in [`off-chain/deployments/preprod.json`](off-chain/deployments/preprod.json); everything below is derived from them (`just -f off-chain/Justfile dev` prints it).

| Contract | Source | Policy ID / script hash | Address |
|---|---|---|---|
| Settings (`settings_typed`) | ContractsLibrary, used as is | `f94a8a2502454e3e7d242a85aa0c8fbc8cb684ee5ef73a87ed041ee3` | `addr_test1wru54z39qfz5u0nays4gt2sv377ged5yae00ww58a5zpacc9lz8rt` |
| Prize lock (linear vesting) | ContractsLibrary, used as is | `22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1` | vesting script address |
| Tickets (minting policy) | ours | `a411ed44339795b0cb684816d45300d97594f677375d25c132c1e54b` | n/a |
| Raffle (mint, spend, withdraw-0, publish) | ours | `2915400a4e937782a9ba28199d40aa63baf06348fdd0d4ae2b50a286` | `addr_test1wq532sq2f6fh0q4fhg5pn82q4f3m4urrfr7ap49w9dg29psrfy5nv` |

On-chain activity so far:
- Deploy (settings launch + raffle withdraw-0 registration): [`8d97ec59…a96e50`](https://preprod.cexplorer.io/tx/8d97ec593d4e9bda6f0b2f1bed0db6afbafd4c203c09de693803144595a96e50)
- First raffle "Picada y vermut para 4", 100 tADA prize, closes Thursday 17 December 21:00 (Buenos Aires): [`bfeaf2e0…68b12d`](https://preprod.cexplorer.io/tx/bfeaf2e08b4276968847e7f77fe0e6fd9a83311e48204427a75db0ab8268b12d)

---

*Below: the developer guide generated by cardano-init.*

## Developer guide

A Cardano protocol project generated by [cardano-init](https://github.com/input-output-hk/cardano-init).

## Architecture

```
la-vuelta/
├── Justfile                    # Task orchestration
├── AGENTS.md                   # Guidance for AI coding agents (CLAUDE.md imports it)
├── on-chain/                   # Aiken
├── off-chain/                  # MeshJS (TypeScript)
├── devnet/                     # Yaci DevKit (TypeScript)
├── blueprint/                  # CIP-57 Plutus blueprint (drop or build plutus.json here)
├── spec/                       # Protocol specification (plain Markdown)
└── README.md
```

## Quick Start

```bash
just build    # Build all components (on-chain first, so the blueprint exists)
just test     # Build the blueprint, then run every component's tests in order
just clean    # Remove build artifacts
```

## Development

`build`, `test`, and `clean` run from the top level. Some components also expose a long-running `dev` — a watch mode, a local devnet, or a REPL. Not every component has one (it's optional), so check with `just -f <dir>/Justfile --list` and run it directly, e.g. `just -f <dir>/Justfile dev`.

When a component provisions a local devnet, its `dev` writes the connection details into `.env` and the off-chain component connects to it automatically; with no local devnet it falls back to Demeter's Blockfrost-compatible API (needs `DEMETER_API_KEY`). You never wire this by hand — it follows the presence of `INDEXER_URL` in `.env`.

## On-chain: Aiken

The `on-chain/` directory contains the smart contract logic written in Aiken.

```bash
just build-on-chain
just test-on-chain
```

## Off-chain: MeshJS

The `off-chain/` directory contains the transaction building and submission logic written in TypeScript.

```bash
just build-off-chain
just test-off-chain
```

## Devnet: Yaci DevKit

The `devnet/` directory runs a local throwaway chain via Yaci DevKit. `just test-integration` spins it up, runs an integration smoke test, and tears it down; `just -f devnet/Justfile dev` starts a persistent devnet that off-chain components connect to automatically (via `.env`).

```bash
just test-integration
```

## Network

The active network is controlled by a single variable — `CARDANO_NETWORK` in [`.env`](.env) — which every component reads at runtime. This project is generated for **preview**:

```bash
CARDANO_NETWORK=preview
```
To target a different network, edit that one line to `preview`, `preprod`, or `mainnet` and re-run your component's `just` task. Public networks also require a [Demeter](https://demeter.run) API key for that network (`DEMETER_API_KEY`) — set it alongside `CARDANO_NETWORK` in `.env`.
