import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHmac } from "node:crypto";

import { deserializeAddress, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";

import { commitmentOf, Deployment, deriveScripts, hasBundledBlueprint, LaVuelta, weekLabel } from "./contract.js";
import { createLaVueltaFromEnv, loadEnv, LaVueltaEnv, walletFromMnemonic } from "./node.js";

// Operator command line for La Vuelta. The backend wallet (MNEMONIC) is the
// settings admin, the ticket issuer, the raffle operator and, for the demo,
// the sponsor. Deployment identifiers are public and saved under
// deployments/<network>.json; raffle secrets stay local under .secrets/.
//
//   npm start                                   # status
//   npx tsx src/cli.ts deploy [cap]             # launch settings, register the raffle
//   npx tsx src/cli.ts issue <address> <n>      # issue n tickets for this week
//   npx tsx src/cli.ts open "<label>" <closeInMinutes> <prizeAda> [week, e.g. 2026-W51]
//   npx tsx src/cli.ts list                     # raffles and entries
//   npx tsx src/cli.ts draw <raffleId>          # reveal and pay the winner

const deploymentPath = (network: string) => `deployments/${network}.json`;

/** Per-raffle draw secret derived from a master secret in the environment. */
function derive(name: "RAFFLE_SECRET" | "SPONSOR_SECRET", closeTime: number, label: string): string {
  const master = (process.env[name] ?? "").trim();
  if (master.length < 32) throw new Error(`${name} must be set in .env.local (at least 32 characters)`);
  return createHmac("sha256", master).update(`${closeTime}|${label}`).digest("hex");
}

function readDeployment(network: string): Deployment | null {
  const path = deploymentPath(network);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf-8")) as Deployment) : null;
}

function requireEnv(): LaVueltaEnv {
  if (!hasBundledBlueprint()) throw new Error("No blueprint bundled. Run: just -f ../on-chain/Justfile build");
  const env = loadEnv();
  if (!env.ok) throw new Error(`Missing configuration: ${env.missing.join(", ")}. See .env.example.`);
  return env.env;
}

async function client(env: LaVueltaEnv): Promise<LaVuelta> {
  const deployment = readDeployment(env.network);
  if (!deployment) throw new Error(`No deployment for ${env.network} yet. Run: npx tsx src/cli.ts deploy`);
  return (await createLaVueltaFromEnv({ env, deployment })).laVuelta;
}

async function send(label: string, built: { sign(): Promise<unknown>; submit(): Promise<unknown>; txHash: string }) {
  await built.sign();
  await built.submit();
  console.log(`${label}: ${built.txHash}`);
}

async function status(): Promise<void> {
  const env = loadEnv();
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled. Build the on-chain component first.");
    return;
  }
  if (!env.ok) {
    console.log("To submit transactions, set (see .env.example):");
    for (const key of env.missing) console.log(`  - ${key}`);
    return;
  }
  const deployment = readDeployment(env.env.network);
  if (!deployment) {
    console.log(`Environment ready for ${env.env.network}. No deployment yet: run \`deploy\`.`);
    return;
  }
  const s = deriveScripts(deployment, env.env.networkId);
  console.log(`La Vuelta on ${env.env.network}`);
  console.log(`  settings policy  ${s.settingsPolicy}`);
  console.log(`  settings address ${s.settingsAddress}`);
  console.log(`  ticket policy    ${s.ticketPolicy}`);
  console.log(`  raffle hash      ${s.raffleHash}`);
  console.log(`  raffle address   ${s.raffleAddress}`);
  console.log(`  vesting hash     ${s.vestingHash} (ContractsLibrary)`);
}

async function deploy(cap: string): Promise<void> {
  const env = requireEnv();
  if (readDeployment(env.network)) throw new Error(`Already deployed on ${env.network}: ${deploymentPath(env.network)}`);
  // Use the backend wallet's first UTxO as the settings seed.
  const probe = await createLaVueltaFromEnv({
    env,
    deployment: { settingsSeed: { txHash: "00".repeat(32), outputIndex: 0 }, admin: "00".repeat(28), applyDelay: 0 },
  });
  const address = await probe.wallet.getChangeAddress();
  const admin = deserializeAddress(address).pubKeyHash;
  const [seed] = await probe.provider.fetchAddressUTxOs(address);
  if (!seed) throw new Error(`Fund the backend wallet first: ${address}`);
  const deployment: Deployment = {
    settingsSeed: { txHash: seed.input.txHash, outputIndex: seed.input.outputIndex },
    admin,
    applyDelay: 60 * 60 * 1000,
  };
  const { laVuelta } = await createLaVueltaFromEnv({ env, deployment });
  const built = await laVuelta.deploy({ ticketIssuer: admin, operator: admin, maxTicketsPerPlayer: Number(cap) });
  await send("deploy", built);
  mkdirSync("deployments", { recursive: true });
  writeFileSync(deploymentPath(env.network), JSON.stringify(deployment, null, 2) + "\n");
  console.log(`Saved ${deploymentPath(env.network)}`);
}

/** Register a new raffle version on the existing deployment (settings unchanged). */
async function register(): Promise<void> {
  const env = requireEnv();
  await send("register", await (await client(env)).registerRaffle());
}

/** Publish the scripts as reference scripts and save them into the deployment. */
async function refscripts(): Promise<void> {
  const env = requireEnv();
  const laVuelta = await client(env);
  const { built, refScripts } = await laVuelta.deployReferenceScripts();
  await send("reference scripts", built);
  const deployment = { ...readDeployment(env.network)!, refScripts };
  writeFileSync(deploymentPath(env.network), JSON.stringify(deployment, null, 2) + "\n");
  console.log(`Saved refScripts to ${deploymentPath(env.network)}`);
}

async function issue(address: string, amount: string): Promise<void> {
  const env = requireEnv();
  const laVuelta = await client(env);
  const issuer = deserializeAddress(await (laVuelta.wallet as any).getChangeAddress()).pubKeyHash;
  await send("issue", await laVuelta.issueTickets({ issuer, playerAddress: address, week: weekLabel(), amount: Number(amount) }));
}

async function open(label: string, closeInMinutes: string, prizeAda: string, week?: string): Promise<void> {
  const env = requireEnv();
  const laVuelta = await client(env);
  const key = deserializeAddress(await (laVuelta.wallet as any).getChangeAddress()).pubKeyHash;
  if (!env.sponsorMnemonic) throw new Error("Set SPONSOR_MNEMONIC in .env.local (the demo sponsor wallet)");
  const sponsorWallet = await walletFromMnemonic(env, laVuelta.provider as any, env.sponsorMnemonic);
  const sponsorKey = deserializeAddress(await sponsorWallet.getChangeAddress()).pubKeyHash;
  const closeTime = Date.now() + Number(closeInMinutes) * 60_000;
  // Same derivation as the app server (frontend/server/api.ts), so either can draw.
  const secretHex = derive("RAFFLE_SECRET", closeTime, label);
  // In production the sponsor generates and keeps this; here the demo sponsor does.
  const sponsorSecretHex = derive("SPONSOR_SECRET", closeTime, label);
  const { built, raffleId } = await laVuelta.openRaffle({
    operator: key,
    sponsor: sponsorKey,
    sponsorCommitment: commitmentOf(sponsorSecretHex),
    label,
    // A raffle for next week can be opened ahead of time; it takes that week's tickets.
    week: week ?? weekLabel(),
    closeTime,
    revealDeadline: closeTime + 24 * 60 * 60 * 1000,
    secretHex,
    prizeLovelace: BigInt(Math.round(Number(prizeAda) * 1_000_000)),
  });
  await built.sign({ signers: [laVuelta.wallet as any, sponsorWallet] });
  await built.submit();
  console.log(`open: ${built.txHash}`);
  console.log(`raffle ${raffleId} closes ${new Date(closeTime).toISOString()}`);
}

async function list(): Promise<void> {
  const env = requireEnv();
  const laVuelta = await client(env);
  for (const r of await laVuelta.raffles()) {
    console.log(`${r.raffleId}  "${r.label}"  week ${r.week}  closes ${new Date(r.closeTime).toISOString()}  ${r.total} tickets`);
    for (const e of r.entries) console.log(`    ${e.player}  ${e.tickets}`);
  }
}

async function draw(raffleId: string): Promise<void> {
  const env = requireEnv();
  const laVuelta = await client(env);
  const raffle = await laVuelta.raffle(raffleId);
  const secretHex = derive("RAFFLE_SECRET", raffle.closeTime, raffle.label);
  const sponsorSecretHex = derive("SPONSOR_SECRET", raffle.closeTime, raffle.label);
  const { built, winner } = await laVuelta.draw({
    raffle,
    secretHex,
    sponsorSecretHex,
    // Pay the winner's key at an enterprise address (the validator checks the
    // payment key only).
    winnerAddress: (keyHash) => serializeAddressObj(pubKeyAddress(keyHash), env.networkId),
  });
  await send("draw", built);
  console.log(`winner ${winner}`);
}

async function main(): Promise<void> {
  const [cmd, ...args] = process.argv.slice(2);
  switch (cmd) {
    case undefined:
      return status();
    case "deploy":
      return deploy(args[0] ?? "50");
    case "register":
      return register();
    case "refscripts":
      return refscripts();
    case "issue":
      return issue(args[0]!, args[1]!);
    case "open":
      return open(args[0]!, args[1]!, args[2]!, args[3]);
    case "list":
      return list();
    case "draw":
      return draw(args[0]!);
    default:
      throw new Error(`Unknown command ${cmd}`);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
