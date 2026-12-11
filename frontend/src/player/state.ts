// App state and data loading. Every number on screen comes from here, and
// everything here comes from the API (or the demo backend with ?demo=1).
//
// Tickets are issued on-chain in batches, so they show up in two steps:
// first "llegando" (pending on the server, or sent and not yet in a block),
// then "held" once the block lands, 20 to 60 seconds later. The server's
// `pending` only covers tickets still waiting in its queue, so the app also
// remembers what it was promised and counts it as arriving until the
// on-chain balance catches up.

import { api, type Config, type DrawView, type MeInfo, type Question, type RaffleView } from "./api";
import { baToday } from "./ui";

export type Tab = "inicio" | "sorteos" | "escanear" | "mapa" | "yo";

type Arriving = { base: number; n: number; at: number };
type Entering = { n: number; mineBefore: number; txHash: string; at: number };
type Answered = { day: string; right: boolean | null; correct: string };

export const S = {
  cfg: null as Config | null,
  address: "",
  key: "",
  name: "",
  held: 0,
  pending: 0,
  ticketsLoaded: false,
  info: null as MeInfo | null,
  raffles: [] as RaffleView[],
  draws: [] as DrawView[],
  rafflesLoaded: false,
  rafflesError: false,
  question: null as Question | null,
  /** Result of today's answer in this visit (whether it was answered comes from /api/me). */
  answered: null as Answered | null,
  /** Tickets earned from a cashier or sticker link before onboarding, shown on Inicio. */
  welcome: readSession<{ n: number; shop: string } | null>("lv.welcome", null),
  /** Last tickets earned in this visit, for the "Sumaste" share card. */
  lastEarn: null as { n: number; shop: string } | null,
  /** True while a first visit is still in onboarding. */
  preOnb: false,
  arriving: read<Arriving | null>("lv.arriving", null),
  entering: read<Record<string, Entering>>("lv.entering", {}),
  /** raffleId -> tickets I had in it, so a past draw knows if I played. */
  played: read<Record<string, number>>("lv.played", {}),
  seenDraws: read<string[]>("lv.seenDraws", []),
  tab: "inicio" as Tab,
  page: null as string | null,
  entry: {} as Record<string, number>,
  histTab: "sumados" as "sumados" | "sorteos",
  busy: new Set<string>(),
  offline: false,
};

function readSession<T>(key: string, fallback: T): T {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
export function saveWelcome() {
  try {
    if (S.welcome) sessionStorage.setItem("lv.welcome", JSON.stringify(S.welcome));
    else sessionStorage.removeItem("lv.welcome");
  } catch {
    /* ignore */
  }
}

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
export function persist(key: "arriving" | "entering" | "played" | "seenDraws") {
  try {
    localStorage.setItem("lv." + key, JSON.stringify(S[key]));
  } catch {
    /* storage blocked: state lives for this visit */
  }
}

// ----------------------------------------------------------- derived

/** Tickets promised but not yet in the player's balance. */
export function arriving(): number {
  const a = S.arriving;
  const local = a ? Math.max(0, a.base + a.n - S.held) : 0;
  return Math.max(S.pending, local);
}
export const inRaffles = () => S.raffles.reduce((n, r) => n + r.mine, 0);
export const checkedInToday = () => S.info?.checkin?.day === baToday();
export const streak = () => {
  const c = S.info?.checkin;
  if (!c) return 0;
  const y = new Date(Date.now() - 86400e3).toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
  return c.day === baToday() || c.day === y ? c.streak : 0;
};
/** Shops with double tickets today (can be several; set by the server). */
export const shopsOfTheDay = () => S.cfg?.shops.filter((s) => s.shopOfTheDay) ?? [];
/** This week's route: how many different shops complete it, and the prize. */
export const routeSize = () => S.info?.route?.size ?? S.cfg?.routeSize ?? S.cfg?.shops.length ?? 5;
export const routeBonus = () => S.info?.route?.bonus ?? S.cfg?.routeBonus ?? 10;
export const routeDone = () => S.info?.route?.completed === true;
export const shopBySlug = (slug: string) => S.cfg?.shops.find((s) => s.slug === slug) ?? null;

/** Shops where the player earned tickets (scan or purchase): the route stamps. */
export function visited(): Set<string> {
  if (S.info?.route) return new Set(S.info.route.visited);
  const v = new Set<string>();
  for (const h of S.info?.history ?? []) if (h.shop && (h.reason === "scan" || h.reason === "purchase")) v.add(h.shop);
  for (const s of S.info?.scannedToday ?? []) v.add(s);
  return v;
}

export const CAP = 50;
export const isOpen = (r: RaffleView) => Date.now() < r.closeTime;
export const maxFor = (r: RaffleView) => Math.max(0, Math.min(S.held, CAP - r.mine));

// ------------------------------------------------------------- loading

export async function loadBasics() {
  const a = await api();
  const [cfg, p] = await Promise.all([a.config(), a.player()]);
  S.cfg = cfg;
  S.address = p.address;
  S.key = p.key;
  S.name = p.name;
}

export async function loadTickets(): Promise<{ landed: number }> {
  const a = await api();
  const prevHeld = S.ticketsLoaded ? S.held : null;
  const t = await a.tickets();
  S.held = t.held;
  S.pending = t.pending;
  S.ticketsLoaded = true;
  S.offline = false;
  const landed = prevHeld === null ? 0 : Math.max(0, t.held - prevHeld);
  const ar = S.arriving;
  if (ar) {
    if (arriving() === 0) S.arriving = null;
    else if (Date.now() - ar.at > 5 * 60e3 && S.pending === 0) S.arriving = null; // the balance is the truth
    persist("arriving");
  }
  return { landed };
}

export async function loadMe() {
  S.info = (await (await api()).me()) as MeInfo;
}

export async function loadRaffles(): Promise<{ entered: string[] }> {
  const a = await api();
  const entered: string[] = [];
  try {
    const r = await a.raffles();
    S.raffles = r.raffles;
    S.draws = r.draws;
    S.rafflesError = false;
  } catch {
    S.rafflesError = true;
  }
  S.rafflesLoaded = true;
  for (const r of S.raffles) {
    if (r.mine > 0) S.played[r.raffleId] = r.mine;
    const e = S.entering[r.raffleId];
    if (e && r.mine >= e.mineBefore + e.n) {
      entered.push(r.raffleId);
      delete S.entering[r.raffleId];
      // The tickets left the balance; keep the "arriving" count honest.
      if (S.arriving) S.arriving.base -= e.n;
    }
  }
  for (const [id, e] of Object.entries(S.entering)) if (Date.now() - e.at > 6 * 60e3) delete S.entering[id];
  persist("played");
  persist("entering");
  persist("arriving");
  return { entered };
}

export async function loadQuestion() {
  try {
    S.question = await (await api()).question();
  } catch {
    S.question = null;
  }
  if (S.answered && S.answered.day !== baToday()) S.answered = null;
}

/** Remember tickets that are on their way. */
export function expect(n: number) {
  if (n <= 0) return;
  if (S.arriving) S.arriving.n += n;
  else S.arriving = { base: S.held, n, at: Date.now() };
  S.arriving.at = Date.now();
  persist("arriving");
}
