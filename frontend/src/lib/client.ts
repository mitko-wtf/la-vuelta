// La Vuelta browser client: the one module the player app and the merchant
// screens talk to. It hides the chain completely: a player gets a wallet
// created in the browser (kept in localStorage, no download, no sign-in), and
// every chain read goes through the app's own server (/api/chain), which holds
// the provider key.
//
// Player API (all async):
//   player()                     -> { address, key, name }    creates the wallet on first use
//   setName(name)
//   config()                     -> shops, week, explorer, network
//   tickets()                    -> tickets of this week held right now (+ pending from server)
//   me()                         -> check-in streak, scans today, history, invites
//   scanShop(shop)               -> free daily ticket at a shop        (server checks once a day)
//   redeemPurchase(code)         -> bonus tickets from a cashier code  (one-time, 60 s)
//   checkin()                    -> daily check-in ticket and streak
//   question() / answer(i)       -> barrio question of the day
//   acceptInvite(inviterAddress) -> both get 2 tickets on first shop visit
//   inviteLink()                 -> link to share
//   raffles()                    -> open raffles (with my tickets and odds) and past draws
//   enterRaffle(raffleId, n)     -> puts n tickets into a raffle (signed in the browser)
//
// Merchant API:
//   setShopPin(shop, pin) / shopPin(shop) / forgetShopPin(shop)   staff PIN login
//   merchantStats(shop), cashierCode(shop, tickets), sendPush(shop, message, audience),
//   awardTickets(shop, address, n)          (all need the PIN; 401 if missing/wrong)

import { BlockfrostProvider, deserializeAddress, MeshWallet } from "@meshsdk/core";
import { LaVuelta, type Deployment } from "la-vuelta-off-chain";

export type Shop = { slug: string; name: string; kind: string; address: string; shopOfTheDay?: boolean };
export type Config = {
  network: "preprod" | "preview" | "mainnet";
  networkId: 0 | 1;
  deployment: Deployment;
  ticketPolicy: string;
  raffleAddress: string;
  week: string;
  explorer: string;
  shops: Shop[];
  routeSize?: number;
  routeBonus?: number;
  /** Shop slug -> sticker token; only sent to a dev server's own machine. */
  stickerTokens?: Record<string, string>;
};
export type RaffleView = {
  raffleId: string;
  label: string;
  week: string;
  closeTime: number;
  revealDeadline: number;
  total: number;
  entrants: number;
  entries: { player: string; tickets: number }[];
  prizeLovelace: string;
  mine: number;
  /** My tickets waiting in entry boxes for the next sweep. */
  minePending?: number;
  sponsorRevealed?: boolean;
  odds: number;
  txHash: string;
};
export type DrawView = { raffleId: string; label: string; winner: string; txHash: string; at: number; total: number };

const MNEMONIC_KEY = "lv.mnemonic";
const NAME_KEY = "lv.name";

async function api<T>(path: string, init?: { method?: string; body?: unknown; pin?: string }): Promise<T> {
  const headers: Record<string, string> = {};
  if (init?.body) headers["content-type"] = "application/json";
  if (init?.pin) headers["x-shop-pin"] = init.pin;
  const r = await fetch(path, {
    method: init?.method ?? (init?.body ? "POST" : "GET"),
    headers,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error ?? `Error ${r.status}`), { status: r.status, data });
  return data as T;
}

// ------------------------------------------------------------------ setup

let configPromise: Promise<Config> | null = null;
export const config = () => (configPromise ??= api<Config>("/api/config"));

const provider = new BlockfrostProvider(`${location.origin}/api/chain`);

let walletPromise: Promise<{ wallet: MeshWallet; address: string; key: string }> | null = null;

function storedWords(): string[] {
  let words: string[] | null = null;
  try {
    const saved = localStorage.getItem(MNEMONIC_KEY);
    if (saved) words = saved.split(" ");
  } catch {
    /* storage blocked: the wallet lives for this visit only */
  }
  if (!words) {
    const brewed = MeshWallet.brew();
    words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    try {
      localStorage.setItem(MNEMONIC_KEY, words.join(" "));
    } catch {
      /* ignore */
    }
  }
  return words;
}

function wallet() {
  walletPromise ??= (async () => {
    const { networkId } = await config();
    const w = new MeshWallet({ networkId, fetcher: provider, submitter: provider, key: { type: "mnemonic", words: storedWords() } });
    await w.init();
    const address = await w.getChangeAddress();
    return { wallet: w, address, key: deserializeAddress(address).pubKeyHash };
  })();
  return walletPromise;
}

export async function player() {
  const { address, key } = await wallet();
  let name = "";
  try {
    name = localStorage.getItem(NAME_KEY) ?? "";
  } catch {
    /* ignore */
  }
  return { address, key, name };
}

export function setName(name: string) {
  try {
    localStorage.setItem(NAME_KEY, name.trim().slice(0, 30));
  } catch {
    /* ignore */
  }
}

async function client(): Promise<LaVuelta> {
  const [{ wallet: w }, c] = await Promise.all([wallet(), config()]);
  return new LaVuelta({ provider, network: c.network, networkId: c.networkId, wallet: w, deployment: c.deployment });
}

// ---------------------------------------------------------------- player

/** Tickets of this week the player holds on-chain, plus tickets on their way. */
export async function tickets(): Promise<{ held: number; pending: number }> {
  const [{ address }, c] = await Promise.all([player(), config()]);
  const unit = c.ticketPolicy + Array.from(new TextEncoder().encode(c.week), (b) => b.toString(16).padStart(2, "0")).join("");
  let held = 0;
  try {
    const utxos = await provider.fetchAddressUTxOs(address);
    for (const u of utxos) for (const a of u.output.amount) if (a.unit === unit) held += Number(a.quantity);
  } catch {
    /* new address with no UTxOs yet */
  }
  const { pending } = await api<{ pending: number }>(`/api/me?address=${encodeURIComponent(address)}`);
  return { held, pending };
}

export async function me() {
  const { address } = await player();
  return api<{
    pending: number;
    checkin: { day: string; streak: number } | null;
    scannedToday: string[];
    history: { amount: number; shop: string; reason: string; at: number; txHash?: string }[];
    invitedBy: string | null;
    invited: number;
    questionAnsweredToday?: boolean;
    /** This week's route: shops visited, size, bonus, and whether it's done. */
    route?: { visited: string[]; size: number; bonus: number; completed: boolean };
  }>(`/api/me?address=${encodeURIComponent(address)}`);
}

/** Extra tickets that came with a visit: friends together (+1) or the completed route (+10). */
export type VisitBonus = { together: number; route: number };

/**
 * Free daily ticket for a shop's sticker. `token` is the t= value from the
 * sticker QR; without it, a dev server on localhost hands out the tokens in
 * /api/config so the "pick the shop" buttons work while testing.
 */
export async function scanShop(shop: string, token?: string) {
  const [{ address }, c] = await Promise.all([player(), config()]);
  const t = token ?? c.stickerTokens?.[shop];
  return api<{ tickets: number; bonus?: VisitBonus }>("/api/scan", { body: { address, shop, token: t } });
}

export async function redeemPurchase(code: string) {
  const { address } = await player();
  return api<{ tickets: number; shop: string; bonus?: VisitBonus }>("/api/purchase", { body: { address, code } });
}

export async function checkin() {
  const { address } = await player();
  return api<{ tickets: number; streak: number }>("/api/checkin", { body: { address } });
}

export const question = () => api<{ id: string; question: string; options: string[] }>("/api/question");

export async function answer(option: number) {
  const { address } = await player();
  return api<{ right: boolean; correct: string; tickets: number }>("/api/question", { body: { address, answer: option } });
}

export async function acceptInvite(inviter: string) {
  const { address } = await player();
  return api<{ ok: true }>("/api/invite", { body: { address, inviter } });
}

export async function inviteLink() {
  const { address } = await player();
  return `${location.origin}${location.pathname}?invita=${address}`;
}

export async function raffles(): Promise<{ raffles: RaffleView[]; draws: DrawView[] }> {
  const { key } = await player();
  return api(`/api/raffles?player=${key}`);
}

/**
 * Put `amount` tickets into a raffle. The player's wallet drops them into an
 * entry box (a cheap payment, signed in the browser); the server sweeps boxes
 * into the raffle about once a minute, many players in one transaction. Until
 * then they show as `minePending` in `raffles()`. Returns the transaction id.
 */
export async function enterRaffle(raffleId: string, amount: number): Promise<string> {
  const [lv, { key }] = await Promise.all([client(), player()]);
  const raffle = await lv.raffle(raffleId);
  const built = await lv.createEntryBox({ raffle, player: key, amount });
  await built.sign();
  await built.submit();
  return built.txHash;
}

/** Link to see a transaction on a public explorer ("verificalo vos"). */
export async function explorerTx(txHash: string) {
  return `${(await config()).explorer}/tx/${txHash}`;
}

// -------------------------------------------------------------- merchant
// Merchant calls need the shop's staff PIN (server env SHOP_PINS). It is kept
// in this browser after the first login; a wrong PIN throws with status 401.

const pinKey = (shop: string) => `lv.pin.${shop}`;
export function setShopPin(shop: string, pin: string) {
  try {
    localStorage.setItem(pinKey(shop), pin.trim());
  } catch {
    sessionPins.set(shop, pin.trim());
  }
}
const sessionPins = new Map<string, string>();
export function shopPin(shop: string): string {
  try {
    return localStorage.getItem(pinKey(shop)) ?? sessionPins.get(shop) ?? "";
  } catch {
    return sessionPins.get(shop) ?? "";
  }
}
export function forgetShopPin(shop: string) {
  try {
    localStorage.removeItem(pinKey(shop));
  } catch {
    /* ignore */
  }
  sessionPins.delete(shop);
}

export const merchantStats = (shop: string) =>
  api<{
    shop: Shop;
    scans: { thisWeek: number; lastWeek: number };
    tickets: { thisWeek: number; lastWeek: number };
    players: { thisWeek: number; returning: number };
    followers: number;
    byDay: number[];
    /** Last 60 days, oldest first. */
    daily?: { day: string; visits: number; tickets: number }[];
    /** This week's issues by reason: scan, purchase, manual, ... */
    byReason?: Record<string, number>;
    pushes: { message: string; audience: string; at: number; delivered?: number }[];
    recent: { playerAddress: string; amount: number; reason: string; at: number; txHash?: string; queued?: boolean }[];
  }>(`/api/merchant/stats?shop=${encodeURIComponent(shop)}`, { pin: shopPin(shop) });

export const cashierCode = (shop: string, tickets: number) =>
  api<{ code: string; tickets: number; expires: number }>("/api/cashier/code", { body: { shop, tickets }, pin: shopPin(shop) });

/** Whether a cashier code was used yet (for the "¡Listo!" screen). */
export const cashierCodeStatus = (shop: string, code: string) =>
  api<{ used: boolean; by: string | null; tickets: number; expired: boolean }>(`/api/cashier/code?code=${encodeURIComponent(code)}`, { pin: shopPin(shop) });

/** Invite another shop to the route; returns a link to send them (relative to the site). */
export const inviteShop = (shop: string, name: string, contact: string) =>
  api<{ code: string; link: string }>("/api/merchant/invite-shop", { body: { shop, name, contact }, pin: shopPin(shop) });

export const shopInvites = (shop: string) =>
  api<{ invites: { code: string; name: string; at: number; joinedAt: number | null }[]; featuredUntil: number | null }>(
    `/api/merchant/invites?shop=${encodeURIComponent(shop)}`,
    { pin: shopPin(shop) },
  );

export const sendPush = (shop: string, message: string, audience: string) =>
  api<{ ok: true; delivered: number }>("/api/merchant/push", { body: { shop, message, audience }, pin: shopPin(shop) });

export const awardTickets = (shop: string, address: string, tickets: number) =>
  api<{ ok: true; tickets: number }>("/api/merchant/award", { body: { shop, address, tickets }, pin: shopPin(shop) });
