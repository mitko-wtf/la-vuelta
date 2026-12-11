// Demo backend for `?demo=1` only. Same shape as the real client, fake data,
// nothing leaves the browser. Tickets "arrive" after a few seconds so the
// pending to held flow can be shown without waiting for the network.

import type { Config, DrawView, PlayerApi, RaffleView } from "./api";

const KEY = "lv.demo.state";
const ADDRESS = "addr_test1demo0vecino0villa0del0parque000000000000000000000000004f2a";
const PKH = "de000000000000000000000000000000000000000000000000000000";

type State = {
  name: string;
  held: number;
  arrivals: { n: number; at: number; shop: string; reason: string }[];
  history: { amount: number; shop: string; reason: string; at: number; txHash?: string }[];
  scans: Record<string, string>;
  checkin: { day: string; streak: number } | null;
  answered: string | null;
  entries: Record<string, number>;
  invited: number;
  routeDone?: boolean;
};

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });

function load(): State {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as State;
  } catch {
    /* ignore */
  }
  const y = new Date(Date.now() - 86400000).toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
  return {
    name: "",
    held: 6,
    arrivals: [],
    history: [
      { amount: 3, shop: "heladeria-del-parque", reason: "purchase", at: Date.now() - 26 * 3600e3, txHash: "demo" },
      { amount: 1, shop: "heladeria-del-parque", reason: "scan", at: Date.now() - 26 * 3600e3, txHash: "demo" },
      { amount: 1, shop: "raro-cafe", reason: "scan", at: Date.now() - 50 * 3600e3, txHash: "demo" },
      { amount: 1, shop: "", reason: "checkin", at: Date.now() - 24 * 3600e3, txHash: "demo" },
    ],
    scans: {},
    checkin: { day: y, streak: 3 },
    answered: null,
    entries: { r1: 3 },
    invited: 1,
  };
}

let S = load();
const save = () => {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(S));
  } catch {
    /* ignore */
  }
};

function settle() {
  const now = Date.now();
  const due = S.arrivals.filter((a) => now - a.at > 9000);
  if (!due.length) return;
  S.arrivals = S.arrivals.filter((a) => now - a.at <= 9000);
  for (const a of due) {
    S.held += a.n;
    S.history.push({ amount: a.n, shop: a.shop, reason: a.reason, at: a.at, txHash: "demo" });
  }
  save();
}

function earn(n: number, shop: string, reason: string) {
  S.arrivals.push({ n, at: Date.now(), shop, reason });
  save();
}

const fail = (status: number, error: string) => Object.assign(new Error(error), { status });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SHOPS: Config["shops"] = [
  { slug: "la-cana", name: "La Caña Vermutería", kind: "Vermutería", address: "Villa del Parque", shopOfTheDay: true },
  { slug: "raro-cafe", name: "Raro café", kind: "Café cultural", address: "Llavallol 2448" },
  { slug: "don-tito", name: "Verdulería Don Tito", kind: "Verdulería", address: "Villa del Parque" },
  { slug: "heladeria-del-parque", name: "Heladería del Parque", kind: "Heladería", address: "Villa del Parque" },
  { slug: "panaderia-la-espiga", name: "Panadería La Espiga", kind: "Panadería", address: "Villa del Parque" },
];

function nextThursday(hour: number) {
  const now = Date.now();
  const ba = new Date(now - 3 * 3600e3);
  const add = (4 - ba.getUTCDay() + 7) % 7;
  let t = Date.UTC(ba.getUTCFullYear(), ba.getUTCMonth(), ba.getUTCDate() + add, hour, 0, 0) + 3 * 3600e3;
  if (t <= now) t += 7 * 86400e3;
  return t;
}

const BASE = [
  { raffleId: "r1", label: "Picada y vermut para 4", total: 126 },
  { raffleId: "r2", label: "Un libro y un café por semana, todo enero", total: 58 },
  { raffleId: "r3", label: "Un kilo de helado por semana, todo un mes", total: 310 },
];

export const demoApi: PlayerApi = {
  async player() {
    return { address: ADDRESS, key: PKH, name: S.name };
  },
  setName(name: string) {
    S.name = name.trim().slice(0, 30);
    save();
  },
  async config() {
    return {
      network: "preprod",
      networkId: 0,
      deployment: {} as Config["deployment"],
      ticketPolicy: "",
      raffleAddress: "",
      week: "demo",
      explorer: "#",
      shops: SHOPS,
    } as Config;
  },
  async tickets() {
    settle();
    return { held: S.held, pending: S.arrivals.reduce((n, a) => n + a.n, 0) };
  },
  async me() {
    settle();
    return {
      pending: S.arrivals.reduce((n, a) => n + a.n, 0),
      checkin: S.checkin,
      scannedToday: Object.entries(S.scans).filter(([, d]) => d === today()).map(([s]) => s),
      history: [...S.history].reverse(),
      invitedBy: null,
      invited: S.invited,
      questionAnsweredToday: S.answered === today(),
      route: {
        visited: [...new Set([...S.history, ...S.arrivals].filter((h) => h.reason === "scan" || h.reason === "purchase").map((h) => h.shop))],
        size: 5,
        bonus: 10,
        completed: !!S.routeDone,
      },
    };
  },
  async scanShop(shop: string) {
    await wait(500);
    if (S.scans[shop] === today()) throw fail(409, "Ya sumaste tu ticket gratis acá hoy. Volvé mañana o comprá algo para sumar más.");
    S.scans[shop] = today();
    const n = SHOPS.find((s) => s.slug === shop)?.shopOfTheDay ? 2 : 1;
    earn(n, shop, "scan");
    // Demo: Raro café shows "vinieron juntos"; the 5th different shop completes the route.
    const together = shop === "raro-cafe" ? 1 : 0;
    if (together) earn(1, shop, "together");
    const seen = new Set([...S.history, ...S.arrivals].filter((h) => h.reason === "scan" || h.reason === "purchase").map((h) => h.shop));
    const route = seen.size >= 5 && !S.routeDone ? 10 : 0;
    if (route) {
      S.routeDone = true;
      earn(10, "", "route");
    }
    return { tickets: n, bonus: { together, route } };
  },
  async redeemPurchase(code: string) {
    await wait(500);
    if (!/^\d{6}$/.test(code)) throw fail(400, "Código inválido");
    earn(3, "raro-cafe", "purchase");
    return { tickets: 3, shop: "raro-cafe" };
  },
  async checkin() {
    await wait(400);
    const prev = S.checkin;
    if (prev?.day === today()) throw fail(409, "Ya sumaste tu ticket de hoy");
    const streak = (prev?.streak ?? 0) + 1;
    S.checkin = { day: today(), streak };
    const n = streak % 7 === 0 ? 4 : 1;
    earn(n, "", "checkin");
    return { tickets: n, streak };
  },
  async question() {
    return { id: "q1", question: "¿Qué día es el sorteo semanal de La Vuelta?", options: ["Lunes", "Jueves", "Domingo"] };
  },
  async answer(i: number) {
    await wait(400);
    if (S.answered === today()) throw fail(409, "Ya respondiste la pregunta de hoy");
    S.answered = today();
    const right = i === 1;
    if (right) earn(1, "", "question");
    save();
    return { right, correct: "Jueves", tickets: right ? 1 : 0 };
  },
  async acceptInvite() {
    return { ok: true as const };
  },
  async inviteLink() {
    return `${location.origin}${location.pathname}?invita=${ADDRESS}`;
  },
  async raffles() {
    settle();
    const closeTime = nextThursday(20);
    const raffles: RaffleView[] = BASE.map((b) => {
      const mine = S.entries[b.raffleId] ?? 0;
      const total = b.total + (S.entries[b.raffleId] ?? 0) - (b.raffleId === "r1" ? 3 : 0);
      return {
        ...b,
        total,
        week: "demo",
        closeTime,
        revealDeadline: closeTime + 86400e3,
        entrants: Math.round(total / 4),
        entries: [],
        prizeLovelace: "0",
        mine,
        odds: total ? mine / total : 0,
        txHash: "demo",
      };
    });
    const draws: DrawView[] = [
      { raffleId: "p1", label: "Docena de medialunas", winner: ADDRESS, txHash: "demo", at: Date.now() - 8 * 86400e3, total: 212 },
      { raffleId: "p2", label: "Picada para 2", winner: "addr_test1otro", txHash: "demo", at: Date.now() - 8 * 86400e3, total: 164 },
    ];
    return { raffles, draws };
  },
  async enterRaffle(raffleId: string, n: number) {
    await wait(1200);
    if (n > S.held) throw fail(400, "No te alcanzan los tickets");
    S.held -= n;
    S.entries[raffleId] = (S.entries[raffleId] ?? 0) + n;
    save();
    return "demo";
  },
  async explorerTx() {
    return "#";
  },
};
