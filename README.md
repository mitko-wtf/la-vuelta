# La Vuelta

**A neighbourhood passport game for Buenos Aires shops, with sponsor-funded raffles on Cardano: anyone can check the draw maths and the payout.**

Built for the Cardano DevX Hackathon 2026. La Vuelta is the kickoff's suggested "On-chain loyalty points" dApp, aimed at the weakest Cardano DeFi category in AlphaGrowth's audit, "Incentives & points" (28.8 / 100) ([kickoff](https://alwaystrue.io/hackathon/kickoff)).

## Pitch materials

- **Pitch deck (PDF):** [la-vuelta-pitch.pdf](la-vuelta-pitch.pdf)
- **Video: interview with our first customer** (La Caña Vermutería, Villa del Parque; Spanish with subtitles, 67 seconds): [interview-with-our-first-customer.mp4](interview-with-our-first-customer.mp4)
- **Watch online, no download needed:** [Google Drive folder](https://drive.google.com/drive/folders/1OXK9nzeA1pF8S-frzAjUGF2K5I6_INBd) with the deck as Google Slides, the PDF and the video.

## Try it live (preprod)

- **Player app:** [app.lavuelta.xyz](https://app.lavuelta.xyz) (Spanish, phone-sized; works on desktop too). No download, no wallet, no sign-up: a wallet is created in your browser.
- **Scan a shop without being in Buenos Aires:** each link below is the QR code printed on that shop's window sticker. Open one or more; each gives one free ticket per shop per day, and visiting several shops counts towards the route bonus.
  - [La Caña Vermutería](https://app.lavuelta.xyz/?local=la-cana&t=YLPNKZ3VMI) · [Raro café](https://app.lavuelta.xyz/?local=raro-cafe&t=RT3GPFQ6NL) · [Verdulería Don Tito](https://app.lavuelta.xyz/?local=don-tito&t=JRSGEJHBVL) · [Heladería del Parque](https://app.lavuelta.xyz/?local=heladeria-del-parque&t=ADGZ22GB4H) · [Panadería La Espiga](https://app.lavuelta.xyz/?local=panaderia-la-espiga&t=JGKAIM75YL)
- **Enter a raffle:** in the app, pick a raffle and put tickets in (they reach the raffle in the next sweep, about a minute). Open now: "Picada y vermut para 4" and "Desayuno para 2", drawn Thursday 17 December at 21:00 Buenos Aires time (they take tickets issued from Monday 14 December, UTC).
- **Merchant dashboard (demo data):** [app.lavuelta.xyz/comercio?demo=1](https://app.lavuelta.xyz/comercio?demo=1)
- **Check a real draw:** [verify page for the raffle v4 draw](https://app.lavuelta.xyz/verificar.html?tx=293ce75dc1f6e09e5f6f967a09c2643a266de3bc1a79a65c6dc5674ed51fc7d9) recomputes the winner in your browser from on-chain data.
- **Website:** [lavuelta.xyz](https://lavuelta.xyz) (ES/EN).

The hosted server runs on a free plan, so the first load after a quiet spell can take up to a minute.

## Team

- Mitko ([@mitko-wtf](https://github.com/mitko-wtf))
- Camila

## Overview

People in Buenos Aires move around their barrio in groups: the café in the morning, the verdulería, the heladería, a vermutería at night. Local loyalty apps reward going back to one shop. La Vuelta rewards going around.

- **Players** scan a QR code at participating shops to earn raffle tickets: one free ticket per shop per day (no purchase required), plus bonus tickets when the cashier confirms a purchase. Completing a route of shops earns extra tickets.
- **Sponsors** (brands, and shops donating their own products) each run a raffle and lock the prize on-chain up front.
- **Players choose** which raffles to enter, with live odds. Entries are capped at 50 tickets per person per raffle and are locked once entered.
- **Every Thursday at 21:00 (Buenos Aires)** the raffles are drawn with a commit-reveal scheme. The contract checks the reveal, recomputes the winner and pays them directly. What this does and doesn't guarantee is in the trust model below.
- **Shops** can notify the players who follow them (for example, a happy hour) through a wallet pass on the player's phone.

### Why Cardano

1. **Anyone can check the draw maths and the payout.** Ticket lists, odds and the winning calculation are public, and the contract only pays the computed winner.
2. **Prizes are locked before the draw,** so winners always get paid.
3. **Tickets belong to players,** not to a company database.
4. Incentives and points is Cardano DeFi's weakest category in AlphaGrowth's audit (28.8 / 100), and on-chain loyalty points is one of the kickoff's suggested dApps. La Vuelta is built from ContractsLibrary components for exactly that gap.

### Business model

Sponsors pay to run raffles and appear on routes. Shops join free, and may later pay for featured placement. Details are in the pitch.

## Trust model

What the chain enforces, so anyone can check it:
- **The winner calculation.** The draw recomputes the winner on-chain from both committed secrets and the frozen entry list; the verify page (`/verificar.html`) redoes the same maths in the browser from public chain data.
- **The 50-ticket cap** per player per raffle, and that entries are locked once in.
- **The prize** is locked when the raffle opens, and a draw can only pay it to the computed winner (or it returns to the sponsor after the recovery time).
- **The entries:** who entered and with how many tickets is public in the raffle's datum.

What you have to trust (details in [SECURITY.md](SECURITY.md)):
- **Ticket supply.** The ticket issuer (our server) decides who gets tickets. The anti-cheat rules (one free scan per shop per day with the sticker's token, purchase codes from the cashier, daily caps) run off-chain.
- **The demo server holds both draw secrets.** The commit-reveal is two-party only when a real sponsor commits and reveals with its own secret and wallet. In this demo the same server holds the operator's and the demo sponsor's secrets.
- **Operator void.** The operator reveals last, so it could see the result and refuse to draw, then void after the deadline. The prize then goes back to the sponsor, so the operator gains nothing, but players lose that week's entries. A production version needs an operator bond or a rule that anyone can draw after the deadline.

## Which ContractsLibrary parts we use, and why

- **`settings_typed`** holds the protocol config: the ticket issuer, the raffle operator and the 50-ticket cap. Our validators read it as a reference input, and the admin can change it after a delay instead of redeploying.
- **Linear vesting** locks each raffle's prize when the raffle opens. The draw unlocks it for the winner only, and the sponsor can take it back after the recovery time if nobody draws.
- **`authorization` and `withdraw_zero`** helpers: the raffle checks the sponsor (the prize's locker, a key or a script) with the library's authorization check, and registers its withdraw-0 script with the library's `accept_registration`.
- **`@contracts-library/meshjs`** builds the settings launch and the prize lock off-chain.

**Evaluated, not used: Event-triggered assets (CIP-113).** The kickoff suggests it for loyalty points, so we read the spec and the code. In ContractsLibrary it is a tokenized ADA bond: each certificate needs ADA principal in a vault, lives at the shared CIP-113 script address, and every move runs extra scripts plus a registry lookup, so it needs a CIP-113-aware wallet. Its tokens can't expire, and the certificate can only be burned at maturity. Its "coupons" are bond interest payments redeemed at the vault for ada, not shop vouchers. Our tickets live one week and are burned or locked into a raffle when entered, so plain native tokens from a trusted issuer, checked by our own policy, fit better and cost less per move.

## Status

Work in progress during the hackathon (10 to 13 December 2026).

| Item | Status |
|---|---|
| cardano-init scaffold | Done (first commit) |
| Target network | Cardano preprod (deployed) |
| Validators (tickets, raffle; settings and vesting from ContractsLibrary) | Done, deployed |
| Tests for our validators | Done (161 Aiken tests incl. attack cases + devnet end-to-end week); see SECURITY.md |
| Frontend (`just frontend`) | Done: player app, merchant dashboard, landing ES/EN |
| Pitch (PDF) | [`pitch/la-vuelta-pitch.pdf`](pitch/la-vuelta-pitch.pdf) (may be updated with pilot results by 15 Dec, as the rules allow) |

## Run it

### Prerequisites

- [just](https://just.systems) (`brew install just`, or see its docs)
- Aiken v1.1.24 (the version pinned in `on-chain/aiken.toml`): `curl -sSfL https://install.aiken-lang.org | bash && aikup install v1.1.24`
- Node.js 22 or newer (with npm)
- Yaci DevKit, for the devnet end-to-end test: `npm i -g @bloxbean/yaci-devkit` (Linux x64 or macOS arm64)

### Commands

```bash
just build            # contracts + off-chain library
just test             # contract tests, off-chain tests, devnet end-to-end week
just frontend         # player app, merchant dashboard and landing, against preprod
just frontend 5180    # the same on another port
```

`just test` requires the Yaci devnet: without `yaci-devkit` installed it fails instead of skipping. Run `CARDANO_INIT_REQUIRE_DEVNET= just test` to allow the skip. The Aiken attack tests print `validator crashed` traces on purpose: each is an expected failure that proves an attack is rejected (they are marked `fail` and count as passes).

`just frontend` serves (on port 5173 unless you pass another):
- `http://localhost:5173/` player app
- `http://localhost:5173/comercio.html?local=la-cana` merchant dashboard
- `http://localhost:5173/landing.html` and `http://localhost:5173/landing-en.html` landing pages (ES/EN)
- `http://localhost:5173/verificar.html?tx=2f68447662bf63bd45cdc65dfcb62f273155970a02eeff112acaa07ec9bf5802` verify a draw from public chain data

### Configuration

Copy `frontend/.env.example` to `off-chain/.env.local` (gitignored) and fill it in:
- `DEMETER_API_KEY`: a preprod key from [demeter.run](https://demeter.run) (free tier).
- `MNEMONIC` and `SPONSOR_MNEMONIC`: any two 24-word test wallets (for example made in Eternl set to preprod), funded from the [preprod faucet](https://docs.cardano.org/cardano-testnets/tools/faucet).
- `RAFFLE_SECRET` and `SPONSOR_SECRET`: `openssl rand -hex 32` each.

The committed deployment (`off-chain/deployments/preprod.json`) names our backend wallet as admin, ticket issuer and operator. With your own wallet you can either:
- **use it read-only:** the verify page and the raffles list work, but issuing tickets and opening raffles need our key; or
- **deploy your own:** move the committed file aside (`mv off-chain/deployments/preprod.json off-chain/deployments/preprod.ours.json`), then `just -f off-chain/Justfile deploy` launches settings and registers the raffle with your `MNEMONIC` wallet as admin, issuer and operator. `just -f off-chain/Justfile dev` prints the new hashes and addresses, and `just frontend` then runs against your deployment.

The operator CLI (`just -f off-chain/Justfile --list`) also issues tickets, opens raffles, lists them and draws.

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

Deployed 13 December 2026 (raffle v4: sweep refunds, operator and issuer as ContractsLibrary credentials). Deployment identifiers are in [`off-chain/deployments/preprod.json`](off-chain/deployments/preprod.json); everything below is derived from them (`just -f off-chain/Justfile dev` prints it). The previous deployment is kept in `off-chain/deployments/preprod.v3.json`.

| Contract | Source | Policy ID / script hash | Address |
|---|---|---|---|
| Settings (`settings_typed`) | ContractsLibrary, used as is | `e1ba902dfcedfa10b32c3354c2972be6c79dbd967d9321f2f4c45d3f` | `addr_test1wrsm4ypdlnkl5y9n9se4fs5h90nv08daje7exg0j7nz960cs6sa09` |
| Prize lock (linear vesting) | ContractsLibrary, used as is | `22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1` | `addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq` |
| Tickets (minting policy) | ours | `131efa67e6b275a59badb06171a53801683326d60f1cb7516a604523` | n/a |
| Raffle (mint, spend, withdraw-0, publish) | ours | `2e2362f61dbcacaed1a30be22ada31b996c9a374ec716d5259784d28` | `addr_test1wqhzxchkrk72etk35v97y2k6xxuedjdrwnk8zm2jt9uy62qgp0pl7` |
| Entry box (batched entries) | ours | `a280eeb78ec648bef7cf18328015a9bf41c719999656c5402b4e7551` | `addr_test1wz3gpm4h3mry30hheuvr9qq44xl5r3cenxt9d32q9d8825gqgm48q` |

Raffle, tickets and entry box are also published as reference scripts at an unspendable address (tx [`e6841012…97cc`](https://preprod.cexplorer.io/tx/e6841012ad7d54823be43531f4a000fabfb87697402ad953572f5b33d45c97cc)), so transactions don't carry them inline.

On-chain activity so far:
- **Raffle v4 deploy (13 Dec):** settings launch and raffle registration [`d754cfbe…7d62dd`](https://preprod.cexplorer.io/tx/d754cfbe412aa4603d947242b81a6bbcede740f2603b4358e0b9e44dae7d62dd). Two players' entry boxes ([`13f2f3c0…`](https://preprod.cexplorer.io/tx/13f2f3c0849c1c78d70bbfa8d6030c24937519aa2df52b93887c180317f54a87), [`ff6c6426…`](https://preprod.cexplorer.io/tx/ff6c6426c74c6c1e8f2bbaa0fa685ec14ebde5ab5ea71ad6d8ba2838d493c663)) were swept into a raffle with each player's box ada refunded to them; after close the sponsor revealed and the draw paid the winner: [`293ce75d…1fc7d9`](https://preprod.cexplorer.io/tx/293ce75dc1f6e09e5f6f967a09c2643a266de3bc1a79a65c6dc5674ed51fc7d9) (check it on the verify page: `/verificar.html?tx=293ce75dc1f6e09e5f6f967a09c2643a266de3bc1a79a65c6dc5674ed51fc7d9`).
- Earlier weeks below ran on raffle v3 (`preprod.v3.json`).
- **First full week on preprod (11 Dec):** two players scanned shops, got tickets, dropped them in entry boxes ([`1c57a131…`](https://preprod.cexplorer.io/tx/1c57a131a613dc5111ff540381276e0a15dd95acd8ffbe862d89ca850529ca4b), [`7d97d384…`](https://preprod.cexplorer.io/tx/7d97d384e9feaae1d0f88551677f577461e5f17d361966d96cd4c669ed2071c5)); the server swept both into the raffle in one transaction; after close the sponsor revealed on-chain and the draw paid the winner: [`2f684476…f5802`](https://preprod.cexplorer.io/tx/2f68447662bf63bd45cdc65dfcb62f273155970a02eeff112acaa07ec9bf5802). Reproduce with `node off-chain/scripts/preprod-week.mjs` while `just frontend` runs.
- Raffle v3 registration (sponsor reveal, entry boxes, security fixes): [`f3012418…2c48a4`](https://preprod.cexplorer.io/tx/f3012418547d7995d5e6c9bd5f973320ce749785b21905496aa141d3072c48a4)
- Deploy (settings launch + first raffle version registration): [`8d97ec59…a96e50`](https://preprod.cexplorer.io/tx/8d97ec593d4e9bda6f0b2f1bed0db6afbafd4c203c09de693803144595a96e50)
- First raffle (superseded raffle version; its prize returns to the sponsor after recovery): "Picada y vermut para 4": [`bfeaf2e0…68b12d`](https://preprod.cexplorer.io/tx/bfeaf2e08b4276968847e7f77fe0e6fd9a83311e48204427a75db0ab8268b12d)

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
├── frontend/                   # Vite app + Node API server (player, merchant, landing, verify)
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

`build`, `test`, and `clean` run from the top level. Some components also expose a long-running `dev`: a watch mode, a local devnet, or a REPL. Not every component has one (it's optional), so check with `just -f <dir>/Justfile --list` and run it directly, e.g. `just -f <dir>/Justfile dev`.

When a component provisions a local devnet, its `dev` writes the connection details into `.env` and the off-chain component connects to it automatically; with no local devnet it falls back to Demeter's Blockfrost-compatible API (needs `DEMETER_API_KEY`). You never wire this by hand: it follows the presence of `INDEXER_URL` in `.env`.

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

The active network is controlled by a single variable, `CARDANO_NETWORK` in [`.env`](.env), which every component reads at runtime. This project targets **preprod**:

```bash
CARDANO_NETWORK=preprod
```
To target a different network, edit that one line to `preview`, `preprod`, or `mainnet` and re-run your component's `just` task. Public networks also require a [Demeter](https://demeter.run) API key for that network (`DEMETER_API_KEY`); set it alongside `CARDANO_NETWORK` in `.env`.
