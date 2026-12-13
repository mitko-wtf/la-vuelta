// La Vuelta backend, mounted into the Vite dev server (see vite.config.ts), so
// `just frontend` runs app and API with one command.
//
// It does three things:
//  1. Proxies chain reads and submits to the provider (Demeter on preprod, or a
//     local Yaci devnet), so the provider key never reaches the browser.
//  2. Holds the backend wallet (MNEMONIC in off-chain/.env.local), which is the
//     ticket issuer and raffle operator. It enforces the anti-cheat rules
//     before signing: one free scan per shop per player per day, only with
//     the shop's sticker token and under a per-shop daily cap, purchase
//     bonuses only with a cashier's one-time code (wrong guesses capped per
//     IP), one check-in a day.
//  3. Keeps small off-chain state (followers, pushes, cashier codes, invites)
//     in a JSON file under .data/ (gitignored).
//
// Tickets are issued in batches every few seconds, one transaction per batch,
// with the shop and reason recorded in metadata label 1967 (see
// off-chain/src/contract.ts), so shop stats can be read back from the chain.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { deserializeAddress, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import {
  commitmentOf,
  deriveScripts,
  Deployment,
  Issue,
  LaVuelta,
  oddsOf,
  weekLabel,
  winnerOf,
} from "la-vuelta-off-chain";
import { createLaVueltaFromEnv, loadEnv, LaVueltaEnv, walletFromMnemonic } from "la-vuelta-off-chain/node";

import { SHOPS, QUESTIONS, shopBySlug } from "./shops.js";


// Works both under Vite (CommonJS-style config bundle) and plain ESM (tsx).
const HERE = typeof __dirname !== "undefined" ? __dirname : dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const OFF_CHAIN = resolve(ROOT, "off-chain");
const DATA = process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : resolve(HERE, "..", ".data");
const STORE = resolve(DATA, "store.json");

// ------------------------------------------------------------------ state

type Store = {
  /** player address -> shop slug -> ISO day of last free scan */
  freeScans: Record<string, Record<string, string>>;
  /** player address -> ISO day of last check-in, and streak */
  checkins: Record<string, { day: string; streak: number }>;
  /** player address -> ISO day of last answered question */
  questions: Record<string, string>;
  /** cashier one-time codes */
  codes: Record<string, { shop: string; tickets: number; expires: number; used?: string }>;
  /** players who already got their first-fees top-up */
  funded: string[];
  /** invitee address -> inviter address (pending until first shop scan) */
  invites: Record<string, { inviter: string; paid: boolean }>;
  /** shop slug -> follower addresses */
  followers: Record<string, string[]>;
  /** shop pushes */
  pushes: { shop: string; message: string; audience: string; at: number; delivered?: number }[];
  /** recent issues with tx hashes, for the activity feed and stats */
  issued: (Issue & { week: string; at: number; txHash?: string })[];
  /** results of past draws */
  draws: { raffleId: string; label: string; winner: string; txHash: string; at: number; total: number; secretHex?: string; sponsorSecretHex?: string }[];
  /** player -> week of the route bonus already paid */
  routes: Record<string, string>;
  /** "vinimos juntos" pairs already rewarded: "addrA|addrB|day" */
  together: string[];
  /** shop-to-shop invites */
  shopInvites: { code: string; from: string; name: string; contact: string; at: number; joinedAt?: number }[];
  /** shop slug -> featured ("comercio del día") until this timestamp */
  featured: Record<string, number>;
  /** landing page sign-ups */
  leads: { type: string; name: string; contact: string; contactType: string; barrio: string; rubro: string; source: string; lang: string; consent: boolean; at: number }[];
};

function emptyStore(): Store {
  return { freeScans: {}, checkins: {}, questions: {}, codes: {}, funded: [], invites: {}, followers: {}, pushes: [], issued: [], draws: [], leads: [], routes: {}, together: [], shopInvites: [], featured: {} };
}

function loadStore(): Store {
  if (!existsSync(STORE)) return emptyStore();
  return { ...emptyStore(), ...JSON.parse(readFileSync(STORE, "utf-8")) };
}

let store = loadStore();
function save() {
  mkdirSync(DATA, { recursive: true });
  writeFileSync(STORE, JSON.stringify(store, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
}

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });

// ---------------------------------------------------------------- backend

type Backend = { env: LaVueltaEnv; deployment: Deployment; laVuelta: LaVuelta; key: string };
let backendPromise: Promise<Backend> | null = null;

function backend(): Promise<Backend> {
  backendPromise ??= (async () => {
    const cwd = process.cwd();
    process.chdir(OFF_CHAIN); // loadEnv reads ../.env and .env.local relative to off-chain/
    try {
      const loaded = loadEnv();
      if (!loaded.ok) throw new Error(`Missing configuration: ${loaded.missing.join(", ")}`);
      const env = loaded.env;
      const path = resolve(OFF_CHAIN, "deployments", `${env.network}.json`);
      if (!existsSync(path)) throw new Error(`No deployment for ${env.network}. Run: just -f off-chain/Justfile deploy`);
      const deployment = JSON.parse(readFileSync(path, "utf-8")) as Deployment;
      const { laVuelta, wallet } = await createLaVueltaFromEnv({ env, deployment });
      const key = deserializeAddress(await wallet.getChangeAddress()).pubKeyHash;
      return { env, deployment, laVuelta, key };
    } finally {
      process.chdir(cwd);
    }
  })();
  return backendPromise;
}

/** Where chain requests are proxied to. */
function upstream(env: LaVueltaEnv): { base: string; headers: Record<string, string> } {
  if (env.provider.kind === "yaci") return { base: env.provider.url.replace(/\/$/, ""), headers: {} };
  return { base: env.provider.url.replace(/\/$/, ""), headers: {} };
}

// ---------------------------------------------------------- raffle secrets

// Draw secrets are derived, not stored, so a restart (or a free host with no
// disk) never loses them: HMAC(master, close time + label). RAFFLE_SECRET is
// the operator's master secret; SPONSOR_SECRET stands in for the demo
// sponsor's own secret (a real sponsor keeps theirs and reveals it at draw
// time). Both live only in server-side env (off-chain/.env.local or the host).
function masterSecret(name: "RAFFLE_SECRET" | "SPONSOR_SECRET"): string {
  const v = (process.env[name] ?? "").trim();
  if (v.length < 32) throw new Error(`${name} must be set (at least 32 characters)`);
  return v;
}
function deriveSecret(name: "RAFFLE_SECRET" | "SPONSOR_SECRET", closeTime: number, label: string): string {
  return createHmac("sha256", masterSecret(name)).update(`${closeTime}|${label}`).digest("hex");
}

// ---------------------------------------------------------- sticker tokens

// Each shop's window sticker QR carries t=<token>, a short HMAC of the shop
// slug, so /api/scan only accepts scans from someone who saw the sticker (or
// its photo). SHOP_TOKEN_SECRET sets the key; without it the key is derived
// from RAFFLE_SECRET, so nothing extra needs to be stored. Changing the key
// invalidates every printed sticker.
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function stickerKey(): string {
  const own = (process.env.SHOP_TOKEN_SECRET ?? "").trim();
  if (own) return own;
  return createHmac("sha256", masterSecret("RAFFLE_SECRET")).update("sticker-tokens").digest("hex");
}
function stickerToken(slug: string): string {
  const mac = createHmac("sha256", stickerKey()).update(`sticker|${slug}`).digest();
  let out = "";
  // 10 base32 characters = 50 bits.
  for (let i = 0; i < 10; i++) {
    const bit = i * 5;
    const byte = bit >> 3;
    const word = (mac[byte]! << 8) | mac[byte + 1]!;
    out += BASE32[(word >> (11 - (bit & 7))) & 31];
  }
  return out;
}
function stickerTokenValid(slug: string, token: unknown): boolean {
  if (typeof token !== "string") return false;
  const given = Buffer.from(token.trim().toUpperCase());
  const expected = Buffer.from(stickerToken(slug));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// ------------------------------------------------------------ issue queue

const queue: Issue[] = [];
/** Issues submitted in a batch that isn't confirmed yet (still "on their way"). */
let inFlight: Issue[] = [];
let flushing = false;

async function waitForTx(laVuelta: LaVuelta, txHash: string, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      if ((await laVuelta.provider.fetchUTxOs(txHash)).length > 0) return;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(`tx ${txHash} not confirmed in time`);
}

async function flush() {
  if (flushing || queue.length === 0) return;
  flushing = true;
  const batch = queue.splice(0, 25);
  // Visible as "on its way" from the moment it leaves the queue.
  inFlight = batch;
  let submitted: string | null = null;
  try {
    const { laVuelta, key } = await backend();
    const week = weekLabel();
    const built = await laVuelta.issueBatch({ issuer: key, week, issues: batch });
    await built.sign();
    await built.submit();
    submitted = built.txHash;
    const at = Date.now();
    for (const i of batch) store.issued.push({ ...i, week, at, txHash: built.txHash });
    store.issued = store.issued.slice(-2000);
    save();
    await waitForTx(laVuelta, built.txHash);
    inFlight = [];
  } catch (e) {
    if (submitted) {
      // Submitted but not seen yet: never re-issue (that could mint twice).
      // The batch is recorded; it will show up once the chain catches up.
      console.error(`[la-vuelta] batch ${submitted} submitted but not confirmed yet`, e);
    } else {
      console.error("[la-vuelta] issue batch failed before submit, requeueing", e);
      inFlight = [];
      queue.unshift(...batch);
    }
    await new Promise((r) => setTimeout(r, 5000));
  } finally {
    flushing = false;
  }
}
let ticking = false;
function startTicking() {
  // Started on the first API request, so a production build (which loads
  // this file through the Vite config) can still exit.
  if (ticking) return;
  ticking = true;
  setInterval(() => void flush(), 4000).unref?.();
  setInterval(() => void autoSettle(), 60_000).unref?.();
  setInterval(() => void autoSweep(), 60_000).unref?.();
}

const FUND_DAILY_CAP = Number(process.env.FUND_DAILY_CAP ?? 50);
let fundedToday = { day: "", count: 0 };

function enqueue(issue: Issue) {
  // New players get a little ada for fees only on their first real shop visit
  // (scan or purchase), at most FUND_DAILY_CAP new players a day, so a script
  // can't drain the backend wallet by inventing addresses.
  if (fundedToday.day !== today()) fundedToday = { day: today(), count: 0 };
  const shopVisit = issue.reason === "scan" || issue.reason === "purchase";
  if (shopVisit && !store.funded.includes(issue.playerAddress) && fundedToday.count < FUND_DAILY_CAP) {
    fundedToday.count += 1;
    // A new player's first tickets come with a little ada for fees, so they
    // can enter raffles without buying anything.
    issue.fundLovelace = 3_000_000n;
    store.funded.push(issue.playerAddress);
    save();
  }
  queue.push(issue);
  void flush();
}

// ---------------------------------------------------------------- flywheel

const ROUTE_BONUS = 10;
const TOGETHER_WINDOW_MS = 10 * 60 * 1000;
const FEATURE_DAYS = 7;

/** Shops with double tickets today: invited-shop rewards first, else the default. */
function shopsOfTheDay(): string[] {
  const now = Date.now();
  const featured = Object.entries(store.featured).filter(([, until]) => until > now).map(([slug]) => slug);
  return featured.length > 0 ? featured : SHOPS.filter((s) => s.shopOfTheDay).map((s) => s.slug);
}

/** Shop visits (scans and purchases) of a player this week, issued or queued. */
function visitsThisWeek(address: string) {
  const week = weekLabel();
  return [
    ...store.issued.filter((i) => i.week === week),
    ...queue,
    ...inFlight,
  ].filter((i) => i.playerAddress === address && (i.reason === "scan" || i.reason === "purchase"));
}

/** After a shop visit: pay the route bonus once a week when every route shop is visited. */
function maybeRouteBonus(address: string): number {
  const week = weekLabel();
  if (store.routes[address] === week) return 0;
  const visited = new Set(visitsThisWeek(address).map((i) => i.shop));
  const routeSize = Math.min(5, SHOPS.length);
  if (visited.size < routeSize) return 0;
  store.routes[address] = week;
  save();
  enqueue({ playerAddress: address, amount: ROUTE_BONUS, shop: "", reason: "route" });
  return ROUTE_BONUS;
}

/** "Vinimos juntos": a friend (invite link, either way) visited the same shop in the last 10 minutes. */
function maybeTogether(address: string, shop: string): number {
  const friends = new Set<string>();
  const mine = store.invites[address];
  if (mine) friends.add(mine.inviter);
  for (const [invitee, inv] of Object.entries(store.invites)) if (inv.inviter === address) friends.add(invitee);
  if (friends.size === 0) return 0;
  const since = Date.now() - TOGETHER_WINDOW_MS;
  const recent = [...store.issued, ...queue, ...inFlight].filter(
    (i) => i.shop === shop && friends.has(i.playerAddress) && (i.reason === "scan" || i.reason === "purchase") && ((i as { at?: number }).at ?? Date.now()) >= since,
  );
  for (const r of recent) {
    const key = [address, r.playerAddress].sort().join("|") + "|" + today();
    if (store.together.includes(key)) continue;
    store.together.push(key);
    save();
    enqueue({ playerAddress: address, amount: 1, shop, reason: "together" as Issue["reason"] });
    enqueue({ playerAddress: r.playerAddress, amount: 1, shop, reason: "together" as Issue["reason"] });
    return 1;
  }
  return 0;
}

/** Bonuses that follow a shop visit, for the app to celebrate. */
function afterVisit(address: string, shop: string) {
  payInviteBonus(address);
  const together = maybeTogether(address, shop);
  const route = maybeRouteBonus(address);
  return { together, route };
}

// ------------------------------------------------------- draws (automatic)

/** The demo sponsor's wallet (a real sponsor signs from its own). */
async function sponsorWallet() {
  const { env, laVuelta } = await backend();
  if (!env.sponsorMnemonic) throw new Error("Set SPONSOR_MNEMONIC (demo sponsor wallet)");
  return walletFromMnemonic(env, laVuelta.provider as any, env.sponsorMnemonic);
}

/**
 * Settle a closed raffle in the protocol's order: the sponsor reveals its
 * secret on-chain first, then the operator draws (or voids when nobody
 * entered or the reveal deadline has passed). Returns what happened.
 */
async function settle(raffleId: string) {
  const { laVuelta, key } = await backend();
  let raffle = await laVuelta.raffle(raffleId);
  if (raffle.total === 0 || Date.now() > raffle.revealDeadline) {
    const built = await laVuelta.voidRaffle({ raffle, operator: key });
    await built.sign();
    await built.submit();
    return { voided: true, txHash: built.txHash };
  }
  if (raffle.sponsorReveal === null) {
    const sponsorSecretHex = deriveSecret("SPONSOR_SECRET", raffle.closeTime, raffle.label);
    const built = await laVuelta.revealSponsor({ raffle, sponsorSecretHex });
    await built.sign({ signers: [laVuelta.wallet as any, await sponsorWallet()] });
    await built.submit();
    await waitForTx(laVuelta, built.txHash);
    raffle = await laVuelta.raffle(raffleId);
  }
  const secretHex = deriveSecret("RAFFLE_SECRET", raffle.closeTime, raffle.label);
  const sponsorSecretHex = raffle.sponsorReveal!;
  // Pay the winner at the address they played from (known from issuance);
  // otherwise at the enterprise address of their key.
  const addressOf = new Map(store.issued.map((i) => [deserializeAddress(i.playerAddress).pubKeyHash, i.playerAddress]));
  const { built, winner } = await laVuelta.draw({
    raffle,
    secretHex,
    winnerAddress: (k) => addressOf.get(k) ?? serializeAddressObj(pubKeyAddress(k), laVuelta.networkId),
  });
  await built.sign();
  await built.submit();
  const winnerAddress = addressOf.get(winner) ?? serializeAddressObj(pubKeyAddress(winner), laVuelta.networkId);
  store.draws.push({ raffleId: raffle.raffleId, label: raffle.label, winner: winnerAddress, txHash: built.txHash, at: Date.now(), total: raffle.total, secretHex, sponsorSecretHex });
  save();
  return { winner: winnerAddress, txHash: built.txHash, secretHex, sponsorSecretHex, check: winnerOf(secretHex, sponsorSecretHex, raffle.entries, raffle.total) === winner };
}

let sweeping = false;
/** A player's own wallet address from their key, so sweep refunds land in their wallet. */
function playerAddressOf(keyHash: string): string | undefined {
  for (const address of [...store.funded, ...store.issued.map((i) => i.playerAddress)]) {
    try {
      if (deserializeAddress(address).pubKeyHash === keyHash) return address;
    } catch {
      /* not a key address */
    }
  }
  return undefined;
}
/**
 * Every minute while raffles are open: sweep players' entry boxes into their
 * raffle in one transaction (spec: EnterBatch), up to 50 boxes at a time.
 */
async function autoSweep() {
  if (sweeping) return;
  sweeping = true;
  try {
    const { laVuelta } = await backend();
    for (const r of await laVuelta.raffles()) {
      if (Date.now() > r.closeTime - 3 * 60_000) continue;
      const boxes = (await laVuelta.entryBoxes(r.raffleId)).slice(0, 50);
      if (boxes.length === 0) continue;
      const { built, swept } = await laVuelta.sweep({ raffle: r, boxes, refundAddress: playerAddressOf });
      await built.sign();
      await built.submit();
      console.log(`[la-vuelta] swept ${swept.length} entries into "${r.label}": ${built.txHash}`);
      await waitForTx(laVuelta, built.txHash);
    }
  } catch (e) {
    console.error("[la-vuelta] sweep failed", e);
  } finally {
    sweeping = false;
  }
}

let settling = false;
/** Every minute: settle raffles that closed more than a minute ago. */
async function autoSettle() {
  if (settling || process.env.AUTO_DRAW === "off") return;
  settling = true;
  try {
    const { laVuelta } = await backend();
    for (const r of await laVuelta.raffles()) {
      if (Date.now() > r.closeTime + 60_000) {
        console.log(`[la-vuelta] settling raffle ${r.raffleId} "${r.label}"`);
        console.log("[la-vuelta]", await settle(r.raffleId));
        await waitForTx(laVuelta, store.draws.at(-1)?.txHash ?? "").catch(() => undefined);
      }
    }
  } catch (e) {
    console.error("[la-vuelta] auto settle failed", e);
  } finally {
    settling = false;
  }
}

// ---------------------------------------------------------------- helpers

async function body(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString("utf-8");
  return raw ? JSON.parse(raw) : {};
}

function json(res: ServerResponse, status: number, data: unknown) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(data, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
}

function validAddress(address: unknown): address is string {
  if (typeof address !== "string" || !address.startsWith("addr")) return false;
  try {
    return Boolean(deserializeAddress(address).pubKeyHash);
  } catch {
    return false;
  }
}

function payInviteBonus(address: string) {
  const inv = store.invites[address];
  if (!inv || inv.paid) return;
  inv.paid = true;
  save();
  enqueue({ playerAddress: address, amount: 2, shop: "", reason: "invite" });
  enqueue({ playerAddress: inv.inviter, amount: 2, shop: "", reason: "invite" });
}

// The caller's IP. X-Forwarded-For is client-controlled, so it is read only
// behind a proxy we trust (TRUST_PROXY=1, set on the host), and then only its
// last hop: the address the proxy itself saw, which a client can't forge.
function clientIp(req: IncomingMessage): string {
  const forwarded = req.headers["x-forwarded-for"];
  if (process.env.TRUST_PROXY === "1" && forwarded) {
    const hops = String(forwarded).split(",").map((h) => h.trim()).filter(Boolean);
    if (hops.length) return hops[hops.length - 1]!;
  }
  return String(req.socket.remoteAddress ?? "");
}

/** A request straight from this machine (dev server), not through a proxy. */
function fromLocalhost(req: IncomingMessage): boolean {
  const ip = String(req.socket.remoteAddress ?? "");
  return !req.headers["x-forwarded-for"] && (ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1");
}

// Simple per-IP rate limit for player actions (in memory).
const hits = new Map<string, number[]>();
function rateLimited(req: IncomingMessage, limit = 30, windowMs = 60 * 60 * 1000): boolean {
  const ip = clientIp(req);
  const now = Date.now();
  const list = (hits.get(ip) ?? []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(ip, list);
  return list.length > limit;
}

// Wrong cashier codes per IP. Codes are 6 digits and live ~3 minutes, so a
// small allowance stops anyone from guessing their way to purchase tickets.
const CODE_FAILS_PER_HOUR = Number(process.env.CODE_FAILS_PER_HOUR ?? 10);
const codeFails = new Map<string, number[]>();
function codeAttemptsBlocked(req: IncomingMessage): boolean {
  const now = Date.now();
  const list = (codeFails.get(clientIp(req)) ?? []).filter((t) => now - t < 60 * 60 * 1000);
  return list.length >= CODE_FAILS_PER_HOUR;
}
function recordCodeFail(req: IncomingMessage) {
  const ip = clientIp(req);
  codeFails.set(ip, [...(codeFails.get(ip) ?? []), Date.now()]);
}

// Free scan tickets per shop per day, so even a leaked sticker token can't
// mint tickets without limit.
const SHOP_DAILY_SCAN_CAP = Number(process.env.SHOP_DAILY_SCAN_CAP ?? 300);
function scansToday(shop: string): number {
  const day = today();
  let n = 0;
  for (const byShop of Object.values(store.freeScans)) if (byShop[shop] === day) n += 1;
  return n;
}

// Shop staff authenticate with a PIN per shop: SHOP_PINS="la-cana:1234,raro-cafe:5678".
function shopPins(): Map<string, string> {
  return new Map(
    String(process.env.SHOP_PINS ?? "")
      .split(",")
      .map((p) => p.trim().split(":") as [string, string])
      .filter(([slug, pin]) => slug && pin),
  );
}
function shopAuthorized(req: IncomingMessage, shop: string): boolean {
  const pin = shopPins().get(shop);
  return Boolean(pin) && req.headers["x-shop-pin"] === pin;
}

/** Operator endpoints need ADMIN_TOKEN; without one set, only localhost may call them. */
function adminAuthorized(req: IncomingMessage, token: unknown): boolean {
  const expected = (process.env.ADMIN_TOKEN ?? "").trim();
  if (expected) return token === expected;
  return fromLocalhost(req);
}

function localStickerTokens(): Record<string, string> | undefined {
  try {
    return Object.fromEntries(SHOPS.map((s) => [s.slug, stickerToken(s.slug)]));
  } catch {
    return undefined; // no RAFFLE_SECRET / SHOP_TOKEN_SECRET configured yet
  }
}

// ----------------------------------------------------------------- routes

type Handler = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void>;

const routes: Record<string, Handler> = {
  // Health check and wake-up: a scheduled ping (GitHub Actions) keeps a free
  // host awake and runs the background jobs right away.
  "GET /api/tick": async (_req, res) => {
    void flush();
    void autoSweep();
    void autoSettle();
    json(res, 200, { ok: true, queue: queue.length, at: Date.now() });
  },

  "GET /api/config": async (req, res) => {
    const { env, deployment } = await backend();
    const s = deriveScripts(deployment, env.networkId);
    json(res, 200, {
      network: env.network,
      networkId: env.networkId,
      deployment,
      ticketPolicy: s.ticketPolicy,
      raffleAddress: s.raffleAddress,
      raffleHash: s.raffleHash,
      week: weekLabel(),
      explorer: env.network === "mainnet" ? "https://cexplorer.io" : `https://${env.network}.cexplorer.io`,
      shops: SHOPS.map((shop) => ({ ...shop, shopOfTheDay: shopsOfTheDay().includes(shop.slug) })),
      routeSize: Math.min(5, SHOPS.length),
      routeBonus: ROUTE_BONUS,
      // Dev convenience: the app running on this machine gets the sticker
      // tokens, so the "pick the shop" buttons work without printed stickers.
      // Remote players never see them; they must scan the real sticker.
      ...(fromLocalhost(req) ? { stickerTokens: localStickerTokens() } : {}),
    });
  },

  // Free daily ticket for scanning a shop's window sticker.
  "POST /api/scan": async (req, res) => {
    if (rateLimited(req)) return json(res, 429, { error: "Demasiados intentos. Probá en un rato." });
    const { address, shop, token } = await body(req);
    if (!validAddress(address) || !shopBySlug(shop)) return json(res, 400, { error: "Datos inválidos" });
    if (!stickerTokenValid(shop, token)) {
      return json(res, 403, { error: "Escaneá el QR de la vidriera del comercio para sumar tu ticket gratis." });
    }
    const day = today();
    store.freeScans[address] ??= {};
    if (store.freeScans[address]![shop] === day) {
      return json(res, 409, { error: "Ya sumaste tu ticket gratis acá hoy. Volvé mañana o comprá algo para sumar más." });
    }
    if (scansToday(shop) >= SHOP_DAILY_SCAN_CAP) {
      return json(res, 429, { error: "Este comercio ya repartió todos los tickets gratis de hoy. Comprando, sumás igual." });
    }
    store.freeScans[address]![shop] = day;
    store.followers[shop] = [...new Set([...(store.followers[shop] ?? []), address])];
    save();
    const amount = shopsOfTheDay().includes(shop) ? 2 : 1;
    enqueue({ playerAddress: address, amount, shop, reason: "scan" });
    json(res, 200, { tickets: amount, bonus: afterVisit(address, shop) });
  },

  // Cashier creates a one-time purchase code, valid 60 seconds.
  "POST /api/cashier/code": async (req, res) => {
    const { shop, tickets } = await body(req);
    if (!shopBySlug(shop)) return json(res, 400, { error: "Comercio desconocido" });
    if (!shopAuthorized(req, shop)) return json(res, 401, { error: "Ingresá el PIN del comercio" });
    const n = Math.max(1, Math.min(10, Number(tickets) || 3));
    const code = String(randomInt(100000, 999999));
    store.codes[code] = { shop, tickets: n, expires: Date.now() + 60_000 };
    save();
    json(res, 200, { code, tickets: n, expires: store.codes[code]!.expires });
  },

  // The cashier's screen polls its own code to show "¡Listo!" when used.
  "GET /api/cashier/code": async (req, res, url) => {
    const code = url.searchParams.get("code") ?? "";
    const c = store.codes[code];
    if (!c) return json(res, 404, { error: "Código desconocido" });
    if (!shopAuthorized(req, c.shop)) return json(res, 401, { error: "Ingresá el PIN del comercio" });
    json(res, 200, { used: Boolean(c.used), by: c.used ? `Tarjeta ${c.used.slice(-4).toUpperCase()}` : null, tickets: c.tickets, expired: Date.now() > c.expires });
  },

  // Player redeems the cashier's code (scanned QR or typed).
  "POST /api/purchase": async (req, res) => {
    if (rateLimited(req)) return json(res, 429, { error: "Demasiados intentos. Probá en un rato." });
    if (codeAttemptsBlocked(req)) return json(res, 429, { error: "Demasiados códigos equivocados. Probá en un rato." });
    const { address, code } = await body(req);
    const c = store.codes[String(code)];
    if (!validAddress(address)) return json(res, 400, { error: "Datos inválidos" });
    if (!c) {
      recordCodeFail(req);
      return json(res, 400, { error: "Código inválido" });
    }
    if (c.used) return json(res, 409, { error: "Ese código ya se usó" });
    // The cashier sees 60 seconds; we accept 2 more minutes so a first-time
    // customer who is still on the welcome screens doesn't lose it.
    if (Date.now() > c.expires + 120_000) return json(res, 410, { error: "El código venció. Pedile uno nuevo al cajero." });
    c.used = address;
    store.followers[c.shop] = [...new Set([...(store.followers[c.shop] ?? []), address])];
    save();
    enqueue({ playerAddress: address, amount: c.tickets, shop: c.shop, reason: "purchase" });
    json(res, 200, { tickets: c.tickets, shop: c.shop, bonus: afterVisit(address, c.shop) });
  },

  // Daily check-in streak: one ticket a day, +3 on day 7.
  "POST /api/checkin": async (req, res) => {
    if (rateLimited(req)) return json(res, 429, { error: "Demasiados intentos. Probá en un rato." });
    const { address } = await body(req);
    if (!validAddress(address)) return json(res, 400, { error: "Datos inválidos" });
    const day = today();
    const prev = store.checkins[address];
    if (prev?.day === day) return json(res, 409, { error: "Ya sumaste tu ticket de hoy", streak: prev.streak });
    const yesterday = new Date(Date.now() - 86400000).toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
    const streak = prev?.day === yesterday ? prev.streak + 1 : 1;
    store.checkins[address] = { day, streak };
    save();
    const tickets = streak % 7 === 0 ? 4 : 1;
    enqueue({ playerAddress: address, amount: tickets, shop: "", reason: "checkin" });
    json(res, 200, { tickets, streak });
  },

  "GET /api/question": async (_req, res) => {
    const q = QUESTIONS[new Date().getDate() % QUESTIONS.length]!;
    json(res, 200, { id: q.id, question: q.question, options: q.options });
  },

  "POST /api/question": async (req, res) => {
    if (rateLimited(req)) return json(res, 429, { error: "Demasiados intentos. Probá en un rato." });
    const { address, answer } = await body(req);
    if (!validAddress(address)) return json(res, 400, { error: "Datos inválidos" });
    const q = QUESTIONS[new Date().getDate() % QUESTIONS.length]!;
    if (store.questions[address] === today()) return json(res, 409, { error: "Ya respondiste la pregunta de hoy" });
    store.questions[address] = today();
    save();
    const right = Number(answer) === q.answer;
    if (right) enqueue({ playerAddress: address, amount: 1, shop: "", reason: "question" });
    json(res, 200, { right, correct: q.options[q.answer], tickets: right ? 1 : 0 });
  },

  // Invite: the invitee registers who invited them; both get 2 tickets on the
  // invitee's first shop scan or purchase.
  "POST /api/invite": async (req, res) => {
    if (rateLimited(req)) return json(res, 429, { error: "Demasiados intentos. Probá en un rato." });
    const { address, inviter } = await body(req);
    if (!validAddress(address) || !validAddress(inviter) || address === inviter) return json(res, 400, { error: "Invitación inválida" });
    if (store.invites[address]) return json(res, 409, { error: "Ya tenías una invitación" });
    store.invites[address] = { inviter, paid: false };
    save();
    json(res, 200, { ok: true });
  },

  // Player's own activity (from our records; balances come from the chain).
  "GET /api/me": async (_req, res, url) => {
    const address = url.searchParams.get("address") ?? "";
    if (!validAddress(address)) return json(res, 400, { error: "Datos inválidos" });
    const pending = [...queue, ...inFlight].filter((i) => i.playerAddress === address).reduce((n, i) => n + i.amount, 0);
    json(res, 200, {
      pending,
      checkin: store.checkins[address] ?? null,
      scannedToday: Object.entries(store.freeScans[address] ?? {}).filter(([, d]) => d === today()).map(([s]) => s),
      history: store.issued.filter((i) => i.playerAddress === address).slice(-50).reverse(),
      questionAnsweredToday: store.questions[address] === today(),
      route: {
        visited: [...new Set(visitsThisWeek(address).map((i) => i.shop))],
        size: Math.min(5, SHOPS.length),
        bonus: ROUTE_BONUS,
        completed: store.routes[address] === weekLabel(),
      },
      invitedBy: store.invites[address]?.inviter ?? null,
      invited: Object.entries(store.invites).filter(([, v]) => v.inviter === address).length,
    });
  },

  "GET /api/raffles": async (_req, res, url) => {
    const { laVuelta } = await backend();
    const player = url.searchParams.get("player") ?? "";
    const open = await laVuelta.raffles();
    const pendingOf = new Map<string, number>();
    if (player) {
      for (const r of open) {
        const boxes = await laVuelta.entryBoxes(r.raffleId).catch(() => []);
        pendingOf.set(r.raffleId, boxes.filter((b) => b.player === player).reduce((n, b) => n + b.tickets, 0));
      }
    }
    const raffles = open.map((r) => ({
      raffleId: r.raffleId,
      label: r.label,
      week: r.week,
      closeTime: r.closeTime,
      revealDeadline: r.revealDeadline,
      total: r.total,
      entrants: r.entries.length,
      entries: r.entries,
      prizeLovelace: r.prize.vesting.find((v) => v.policyId === "")?.total ?? 0n,
      sponsor: r.prize.locker,
      mine: player ? r.entries.find((e) => e.player === player)?.tickets ?? 0 : 0,
      /** My tickets in entry boxes, waiting for the next sweep (about a minute). */
      minePending: pendingOf.get(r.raffleId) ?? 0,
      sponsorRevealed: r.sponsorReveal !== null,
      odds: player ? oddsOf(r, player) : 0,
      txHash: r.utxo.input.txHash,
    }));
    // Secrets stay out of this list (they're public on-chain after a draw, and
    // the verify page reads them from the chain, not from us).
    const draws = store.draws.slice(-20).reverse().map(({ secretHex: _s, sponsorSecretHex: _p, ...d }) => d);
    json(res, 200, { raffles, draws });
  },

  // Merchant ----------------------------------------------------------------

  "GET /api/merchant/stats": async (_req, res, url) => {
    const shop = url.searchParams.get("shop") ?? "";
    if (!shopBySlug(shop)) return json(res, 400, { error: "Comercio desconocido" });
    if (!shopAuthorized(_req, shop)) return json(res, 401, { error: "Ingresá el PIN del comercio" });
    const mine = store.issued.filter((i) => i.shop === shop);
    const week = Date.now() - 7 * 86400000;
    const lastWeek = Date.now() - 14 * 86400000;
    const thisWeek = mine.filter((i) => i.at >= week);
    const prevWeek = mine.filter((i) => i.at >= lastWeek && i.at < week);
    const players = (list: typeof mine) => new Set(list.map((i) => i.playerAddress));
    const returning = [...players(thisWeek)].filter((p) => players(mine.filter((i) => i.at < week)).has(p));
    const byDay = [0, 0, 0, 0, 0, 0, 0];
    for (const i of mine) byDay[new Date(i.at).getDay()]! += 1;
    // Visits per day for the last 60 days (oldest first), Buenos Aires days.
    const dayKey = (t: number) => new Date(t).toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
    const daily: { day: string; visits: number; tickets: number }[] = [];
    for (let d = 59; d >= 0; d--) daily.push({ day: dayKey(Date.now() - d * 86400000), visits: 0, tickets: 0 });
    const index = new Map(daily.map((d, n) => [d.day, n]));
    for (const i of mine) {
      const n = index.get(dayKey(i.at));
      if (n !== undefined) {
        daily[n]!.visits += 1;
        daily[n]!.tickets += i.amount;
      }
    }
    const byReason: Record<string, number> = {};
    for (const i of thisWeek) byReason[i.reason] = (byReason[i.reason] ?? 0) + 1;
    const queued = queue.filter((i) => i.shop === shop).map((i) => ({ ...i, at: Date.now(), queued: true }));
    json(res, 200, {
      shop: shopBySlug(shop),
      scans: { thisWeek: thisWeek.length, lastWeek: prevWeek.length },
      tickets: { thisWeek: thisWeek.reduce((n, i) => n + i.amount, 0), lastWeek: prevWeek.reduce((n, i) => n + i.amount, 0) },
      players: { thisWeek: players(thisWeek).size, returning: returning.length },
      followers: (store.followers[shop] ?? []).length,
      byDay,
      daily,
      byReason,
      pushes: store.pushes.filter((p) => p.shop === shop).slice(-20).reverse(),
      recent: [...queued, ...mine.slice(-30).reverse()],
    });
  },

  "POST /api/merchant/push": async (req, res) => {
    const { shop, message, audience } = await body(req);
    if (shopBySlug(shop) && !shopAuthorized(req, shop)) return json(res, 401, { error: "Ingresá el PIN del comercio" });
    if (!shopBySlug(shop) || typeof message !== "string" || message.length === 0 || message.length > 140) {
      return json(res, 400, { error: "El aviso tiene que tener entre 1 y 140 caracteres" });
    }
    const p = { shop, message, audience: String(audience ?? "todos"), at: Date.now(), delivered: (store.followers[shop] ?? []).length };
    store.pushes.push(p);
    save();
    // Wallet-card delivery goes through the PushPass API when it is configured
    // (PUSHPASS_API_KEY); otherwise the push is recorded and shown in-app.
    json(res, 200, { ok: true, delivered: (store.followers[shop] ?? []).length, push: p });
  },

  "POST /api/merchant/award": async (req, res) => {
    const { shop, address, tickets } = await body(req);
    if (!shopBySlug(shop) || !validAddress(address)) return json(res, 400, { error: "Datos inválidos" });
    if (!shopAuthorized(req, shop)) return json(res, 401, { error: "Ingresá el PIN del comercio" });
    const n = Math.max(1, Math.min(10, Number(tickets) || 1));
    enqueue({ playerAddress: address, amount: n, shop, reason: "manual" });
    json(res, 200, { ok: true, tickets: n });
  },

  // A shop invites another shop to the route. When it signs up through the
  // link, the inviting shop is "comercio del día" (double tickets) for 7 days.
  "POST /api/merchant/invite-shop": async (req, res) => {
    const { shop, name, contact } = await body(req);
    if (!shopBySlug(shop)) return json(res, 400, { error: "Comercio desconocido" });
    if (!shopAuthorized(req, shop)) return json(res, 401, { error: "Ingresá el PIN del comercio" });
    const code = randomBytes(4).toString("hex");
    store.shopInvites.push({ code, from: shop, name: String(name ?? "").slice(0, 80), contact: String(contact ?? "").slice(0, 120), at: Date.now() });
    save();
    json(res, 200, { code, link: `/landing.html?comercio=${code}#comercios` });
  },

  "GET /api/merchant/invites": async (req, res, url) => {
    const shop = url.searchParams.get("shop") ?? "";
    if (!shopBySlug(shop)) return json(res, 400, { error: "Comercio desconocido" });
    if (!shopAuthorized(req, shop)) return json(res, 401, { error: "Ingresá el PIN del comercio" });
    json(res, 200, {
      invites: store.shopInvites.filter((i) => i.from === shop).map(({ code, name, at, joinedAt }) => ({ code, name, at, joinedAt: joinedAt ?? null })),
      featuredUntil: store.featured[shop] ?? null,
    });
  },

  // Operator -----------------------------------------------------------------

  "POST /api/admin/open": async (req, res) => {
    const { label, minutes, ada, token } = await body(req);
    if (!adminAuthorized(req, token)) return json(res, 401, { error: "No autorizado" });
    const { laVuelta, key, env } = await backend();
    if (!env.sponsorMnemonic) throw new Error("Set SPONSOR_MNEMONIC (demo sponsor wallet)");
    const sponsorWallet = await walletFromMnemonic(env, laVuelta.provider as any, env.sponsorMnemonic);
    const sponsorKey = deserializeAddress(await sponsorWallet.getChangeAddress()).pubKeyHash;
    const closeTime = Date.now() + Number(minutes) * 60_000;
    const raffleLabel = String(label).slice(0, 60);
    const secretHex = deriveSecret("RAFFLE_SECRET", closeTime, raffleLabel);
    const sponsorSecretHex = deriveSecret("SPONSOR_SECRET", closeTime, raffleLabel);
    const { built, raffleId } = await laVuelta.openRaffle({
      operator: key,
      sponsor: sponsorKey,
      sponsorCommitment: commitmentOf(sponsorSecretHex),
      label: raffleLabel,
      week: weekLabel(),
      closeTime,
      revealDeadline: closeTime + 24 * 3600_000,
      secretHex,
      prizeLovelace: BigInt(Math.round(Number(ada) * 1_000_000)),
    });
    await built.sign({ signers: [laVuelta.wallet as any, sponsorWallet] });
    await built.submit();
    json(res, 200, { raffleId, txHash: built.txHash, closeTime });
  },

  // Every shop's sticker QR link with its token, to (re)print the stickers.
  // GET /api/admin/sticker-links?base=https://your.host  (header x-admin-token
  // or ?token= when ADMIN_TOKEN is set; localhost only otherwise).
  "GET /api/admin/sticker-links": async (req, res, url) => {
    const token = req.headers["x-admin-token"] ?? url.searchParams.get("token") ?? undefined;
    if (!adminAuthorized(req, token)) return json(res, 401, { error: "No autorizado" });
    const host = req.headers["x-forwarded-host"] ?? req.headers.host ?? "localhost:5173";
    const proto = process.env.TRUST_PROXY === "1" && req.headers["x-forwarded-proto"] ? String(req.headers["x-forwarded-proto"]).split(",")[0]!.trim() : fromLocalhost(req) ? "http" : "https";
    const base = String(url.searchParams.get("base") || `${proto}://${host}`).replace(/\/+$/, "");
    const links = SHOPS.map((s) => {
      const t = stickerToken(s.slug);
      return { slug: s.slug, name: s.name, token: t, url: `${base}/?local=${encodeURIComponent(s.slug)}&t=${t}` };
    });
    // Paste `tokens` into design/print/stickers.html (?tokens=...) to print.
    json(res, 200, { base, links, tokens: links.map((l) => `${l.slug}:${l.token}`).join(",") });
  },

  "POST /api/admin/draw": async (req, res) => {
    const { raffleId, token } = await body(req);
    if (!adminAuthorized(req, token)) return json(res, 401, { error: "No autorizado" });
    json(res, 200, await settle(String(raffleId)));
  },

  // Landing page sign-ups (vecinos and comercios).
  "POST /api/lead": async (req, res) => {
    if (rateLimited(req)) return json(res, 429, { error: "Demasiados intentos. Probá en un rato." });
    const b = await body(req);
    if (b.website) return json(res, 200, { ok: true }); // honeypot
    const type = b.type === "comercio" ? "comercio" : "vecino";
    const clean = (v: unknown) => String(v ?? "").trim().slice(0, 120);
    const lead = {
      type,
      name: clean(b.name ?? b.business ?? b.nombre),
      contact: clean(b.contact ?? b.contacto ?? b.whatsapp ?? b.email),
      contactType: clean(b.contactType),
      barrio: clean(b.barrio),
      rubro: clean(b.category ?? b.rubro),
      source: clean(b.source),
      lang: b.lang === "en" ? "en" : "es",
      consent: Boolean(b.consent),
      at: Date.now(),
    };
    if (!lead.contact || !lead.consent) return json(res, 400, { error: "Dejanos un contacto y aceptá que te escribamos" });
    store.leads.push(lead);
    const ref = String(b.ref ?? b.comercio ?? "");
    const invite = type === "comercio" && ref ? store.shopInvites.find((i) => i.code === ref && !i.joinedAt) : undefined;
    if (invite) {
      invite.joinedAt = Date.now();
      store.featured[invite.from] = Math.max(store.featured[invite.from] ?? 0, Date.now()) + FEATURE_DAYS * 86400000;
    }
    save();
    json(res, 200, { ok: true });
  },
};

// ------------------------------------------------------------- middleware

export function laVueltaApi() {
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!url.pathname.startsWith("/api/")) return next();
    startTicking();
    try {
      // Chain proxy: /api/chain/<blockfrost path>
      if (url.pathname.startsWith("/api/chain/")) {
        const { env } = await backend();
        const { base, headers } = upstream(env);
        const target = base + url.pathname.slice("/api/chain".length) + url.search;
        const init: RequestInit = { method: req.method, headers: { ...headers } };
        if (req.method !== "GET" && req.method !== "HEAD") {
          const chunks: Buffer[] = [];
          for await (const c of req) chunks.push(c as Buffer);
          init.body = Buffer.concat(chunks);
          (init.headers as Record<string, string>)["content-type"] = req.headers["content-type"] ?? "application/cbor";
        }
        const r = await fetch(target, init);
        res.statusCode = r.status;
        res.setHeader("content-type", r.headers.get("content-type") ?? "application/json");
        res.end(Buffer.from(await r.arrayBuffer()));
        return;
      }
      const handler = routes[`${req.method} ${url.pathname}`];
      if (!handler) return json(res, 404, { error: "No existe" });
      await handler(req, res, url);
    } catch (e) {
      console.error("[la-vuelta]", e);
      json(res, 500, { error: e instanceof Error ? e.message : String(e) });
    }
  };
}
