// One view model for the whole panel, built either from the real API
// (merchantStats + raffles) or from the mockup's sample data (?demo=1).

import type { merchantStats, Shop } from "../lib/client";
import * as S from "./sample";
import { cardCode, DAYS_LONG, startOfDay, when } from "./util";

export type Stats = Awaited<ReturnType<typeof merchantStats>>;
export type Level = "Vecino" | "Habitué" | "Leyenda del barrio";

export type Customer = {
  name: string;
  code: string;
  address?: string;
  visits: number;
  visits30: number;
  tickets30: number;
  ticketsWeek: number;
  lastAt: number;
  lastLabel: string;
  how: string;
  level: Level;
  away: boolean;
  isNew: boolean;
};

export type Activity = { at: number; label: string; who: string; code: string; address?: string; amount: number; reason: string; txHash?: string; queued?: boolean; sample?: boolean };
export type PushRow = { label: string; message: string; audience: string; reached: number | null; came: number | null };
export type RaffleCard = { title: string; by: string; mine: boolean; tickets: number; people: number; third: [string, string]; icon: string; txHash?: string; closes: string };
export type Winner = { label: string; prize: string; winner: string; chances: string; collected?: boolean; txHash?: string };

export type Model = {
  demo: boolean;
  shop: Shop;
  greet: string;
  greetSub: string;
  kpi: {
    scans: [number, number];
    /** Only QR scans this week, and purchases with a cashier code (from byReason). */
    split?: { scans: number; purchases: number; manual: number };
    tickets: [number, number];
    pushes: [number, number];
    players: number;
    returning: number;
    returningPrev?: number;
    pushFoot?: string;
  };
  daily: { values: number[]; dates: Date[]; prev?: number[]; closedDow?: number; days: number };
  byDay: number[];
  byDayScope: string;
  people: number;
  segs: { label: string; n: number; icon: string; tile: string; color: string }[];
  customers: Customer[];
  followers: number;
  activity: Activity[];
  pushes: PushRow[];
  today: { scans: number; buys: number; tickets: number };
  raffles: RaffleCard[];
  winners: Winner[];
  explorer: string;
};

export const levelOf = (visits: number): Level => (visits >= 25 ? "Leyenda del barrio" : visits >= 10 ? "Habitué" : "Vecino");

export const REASON: Record<string, string> = {
  scan: "Escaneó el QR",
  purchase: "Compra en caja",
  manual: "Tickets a mano",
  invite: "Invitó a un vecino",
  checkin: "Pasó a saludar",
};
const HOW: Record<string, string> = { scan: "Vidriera", purchase: "Compra en caja", manual: "A mano en caja" };

const DAY = 86400000;

// ------------------------------------------------------------------ real

export type RaffleApi = {
  raffles: { raffleId: string; label: string; closeTime: number; total: number; entrants: number; txHash: string }[];
  draws: { raffleId: string; label: string; winner: string; txHash: string; at: number; total: number }[];
};

export function fromStats(st: Stats, raffles: RaffleApi | null, explorer: string, now = Date.now()): Model {
  // The server can list a batch both as in-flight (queued) and as issued while
  // it waits for confirmation: keep the issued copy, which has the tx hash.
  const issuedKeys = new Map<string, number>();
  for (const r of st.recent) if (!r.queued) { const k = `${r.playerAddress}|${r.amount}|${r.reason}`; issuedKeys.set(k, (issuedKeys.get(k) ?? 0) + 1); }
  const deduped = st.recent.filter((r) => {
    if (!r.queued) return true;
    const k = `${r.playerAddress}|${r.amount}|${r.reason}`, n = issuedKeys.get(k) ?? 0;
    if (n > 0 && st.recent.some((x) => !x.queued && x.playerAddress === r.playerAddress && x.amount === r.amount && x.reason === r.reason && r.at - x.at < 120000)) { issuedKeys.set(k, n - 1); return false; }
    return true;
  });
  const recent = deduped.sort((a, b) => b.at - a.at);
  const weekAgo = now - 7 * DAY;
  const today0 = startOfDay(new Date(now)).getTime();

  // Customers, from the recent activity the API returns.
  const by = new Map<string, typeof recent>();
  for (const r of recent) by.set(r.playerAddress, [...(by.get(r.playerAddress) ?? []), r]);
  const customers: Customer[] = [...by.entries()].map(([address, list]) => {
    const visits = list.length;
    const last = Math.max(...list.map((i) => i.at));
    const first = list.reduce((a, b) => (a.at < b.at ? a : b));
    const code = cardCode(address);
    return {
      name: `Tarjeta ${code}`,
      code,
      address,
      visits,
      visits30: list.filter((i) => i.at >= now - 30 * DAY).length,
      tickets30: list.filter((i) => i.at >= now - 30 * DAY).reduce((n, i) => n + i.amount, 0),
      ticketsWeek: list.filter((i) => i.at >= weekAgo).reduce((n, i) => n + i.amount, 0),
      lastAt: last,
      lastLabel: when(last, now),
      how: HOW[first.reason] ?? "Vidriera",
      level: levelOf(visits),
      away: last < now - 30 * DAY,
      isNew: first.at >= today0,
    };
  });
  customers.sort((a, b) => b.lastAt - a.lastAt);

  // Visits per day: the API's last 60 days (oldest first) give this month and
  // the one before. Older servers without `daily` fall back to `recent`.
  const full = st.recent.length >= 30;
  const oldest = recent.length ? recent[recent.length - 1]!.at : now;
  let days = 30;
  let dates: Date[], values: number[], prev: number[] | undefined;
  if (st.daily?.length) {
    const toDate = (k: string) => { const [y, m, d] = k.split("-").map(Number); return new Date(y!, m! - 1, d!); };
    const last = st.daily.slice(-30), before = st.daily.slice(-60, -30);
    days = last.length;
    dates = last.map((d) => toDate(d.day));
    values = last.map((d) => d.visits);
    prev = before.length === last.length ? before.map((d) => d.visits) : undefined;
  } else {
    if (full) days = Math.max(2, Math.min(30, Math.floor((today0 - startOfDay(new Date(oldest)).getTime()) / DAY) + 1));
    const start = today0 - (days - 1) * DAY;
    dates = Array.from({ length: days }, (_, i) => new Date(start + i * DAY));
    values = dates.map((d) => { const a = d.getTime(); return recent.filter((r) => !r.queued && r.at >= a && r.at < a + DAY).length; });
  }

  const todays = recent.filter((r) => r.at >= today0);
  const people = st.players.thisWeek;
  const returning = st.players.returning;

  const pushes7 = st.pushes.filter((p) => p.at >= weekAgo).length;
  const pushesPrev = st.pushes.filter((p) => p.at >= now - 14 * DAY && p.at < weekAgo).length;
  const pushRows: PushRow[] = st.pushes.map((p) => {
    const came = new Set(recent.filter((r) => r.at > p.at && r.at <= p.at + DAY).map((r) => r.playerAddress)).size;
    return { label: when(p.at, now), message: p.message, audience: p.audience, reached: p.delivered ?? null, came: p.at > oldest || !full ? came : null };
  });
  const cameAfter = pushRows.reduce((n, p) => n + (p.came ?? 0), 0);

  const weekScans = st.scans.thisWeek;
  const todayScans = todays.length;
  let greetSub: string;
  if (!weekScans && !recent.length) greetSub = "Todavía no hay visitas. Pegá tu QR en la vidriera y los vecinos empiezan a sumar tickets.";
  else if (!weekScans) greetSub = "Esta semana todavía no pasó nadie. Un aviso a tus clientes puede ayudar.";
  else {
    greetSub = todayScans ? `Hoy ya te visitaron <b>${todayScans} ${todayScans === 1 ? "vecino" : "vecinos"}</b>.` : "Hoy todavía no pasó nadie.";
    greetSub += ` En la semana van <b>${weekScans}</b> ${weekScans === 1 ? "visita" : "visitas"}.`;
  }

  const raffleCards: RaffleCard[] = (raffles?.raffles ?? []).map((r) => {
    const c = new Date(r.closeTime);
    return {
      title: r.label || "Sorteo de la semana",
      by: "Sorteo de La Vuelta",
      mine: false,
      tickets: r.total,
      people: r.entrants,
      third: ["Cierra", `${DAYS_LONG[c.getDay()]!.slice(0, 3)} ${c.getHours()} h`],
      icon: "gift",
      txHash: r.txHash,
      closes: c.toLocaleString("es-AR", { weekday: "long", hour: "2-digit", minute: "2-digit" }),
    };
  });
  const winners: Winner[] = (raffles?.draws ?? []).map((d) => ({
    label: when(d.at, now),
    prize: d.label,
    winner: `Tarjeta ${d.winner.slice(-4).toUpperCase()}`,
    chances: d.total ? `entre ${d.total.toLocaleString("es-AR")} tickets` : "",
    txHash: d.txHash,
  }));

  return {
    demo: false,
    shop: st.shop,
    greet: "¡Hola!",
    greetSub,
    kpi: {
      scans: [weekScans, st.scans.lastWeek],
      split: st.byReason ? { scans: st.byReason.scan ?? 0, purchases: st.byReason.purchase ?? 0, manual: st.byReason.manual ?? 0 } : undefined,
      tickets: [st.tickets.thisWeek, st.tickets.lastWeek],
      pushes: [pushes7, pushesPrev],
      players: people,
      returning,
      pushFoot: st.pushes.length ? (cameAfter ? `${cameAfter} vinieron después de un aviso` : "Todavía nadie vino después de un aviso") : "Todavía no mandaste avisos",
    },
    daily: { values, dates, prev, days },
    byDay: st.byDay,
    byDayScope: "Visitas por día de la semana, desde que arrancaste",
    people,
    segs: [
      { label: "Nuevos", n: Math.max(0, people - returning), icon: "sparkles", tile: "t-sol", color: "var(--lv-sol-deep)" },
      { label: "Volvieron", n: returning, icon: "repeat-2", tile: "t-ok", color: "var(--lv-albahaca)" },
      { label: "Te siguen", n: st.followers, icon: "users", tile: "t-cel", color: "var(--lv-azul)" },
    ],
    customers,
    followers: st.followers,
    activity: recent.map((r) => ({ at: r.at, label: when(r.at, now), who: `Tarjeta ${cardCode(r.playerAddress)}`, code: cardCode(r.playerAddress), address: r.playerAddress, amount: r.amount, reason: r.reason, txHash: r.txHash, queued: r.queued })),
    pushes: pushRows,
    today: {
      scans: todays.filter((r) => r.reason === "scan").length,
      buys: todays.filter((r) => r.reason === "purchase").length,
      tickets: todays.reduce((n, r) => n + r.amount, 0),
    },
    raffles: raffleCards,
    winners,
    explorer,
  };
}

// ---------------------------------------------------------------- sample

export function sampleModel(shop: Shop, explorer: string): Model {
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  const now = S.SAMPLE_TODAY.getTime();
  const dates = S.VISITS.map((_, i) => new Date(S.VISITS_START.getFullYear(), S.VISITS_START.getMonth(), S.VISITS_START.getDate() + i));
  const week = S.VISITS.slice(-7), prevWeek = S.VISITS.slice(-14, -7);
  const customers: Customer[] = S.CUSTOMERS.map((c) => ({
    name: c.n, code: c.code, visits: c.v, visits30: c.v30, tickets30: c.t30, ticketsWeek: c.tw,
    lastAt: now - c.daysAgo * DAY, lastLabel: c.last, how: c.how, level: c.lvl, away: !!c.away, isNew: !!c.isNew,
  }));
  const reasons = ["purchase", "scan", "purchase", "scan", "manual", "purchase", "scan", "scan"];
  const activity: Activity[] = customers.slice(0, 8).map((c, i) => {
    const at = now - (i * 23 + 4) * 60000;
    const reason = reasons[i]!;
    return { at, label: when(at, now), who: c.name, code: c.code, amount: reason === "scan" ? 1 : [3, 2, 5, 3][i % 4]!, reason, sample: true };
  });
  return {
    demo: true,
    shop,
    greet: "¡Hola, Martín!",
    greetSub: "Hoy ya te escanearon <b>17 vecinos</b>. Ayer fue tu mejor jueves desde que arrancaste.",
    kpi: { scans: [sum(week), sum(prevWeek)], split: { scans: 151, purchases: 63, manual: 0 }, tickets: [538, 431], pushes: [3, 1], players: 154, returning: 63, returningPrev: 66, pushFoot: "42 vinieron después de un aviso" },
    daily: { values: S.VISITS, prev: S.PREV_VISITS, dates, closedDow: 1, days: 30 },
    byDay: [30, 0, 18, 24, 41, 52, 49],
    byDayScope: "Visitas por día, esta semana",
    people: 154,
    segs: [
      { label: "Nuevos", n: 58, icon: "sparkles", tile: "t-sol", color: "var(--lv-sol-deep)" },
      { label: "Volvieron", n: 63, icon: "repeat-2", tile: "t-ok", color: "var(--lv-albahaca)" },
      { label: "De otros comercios de la ruta", n: 33, icon: "route", tile: "t-cel", color: "var(--lv-azul)" },
    ],
    customers,
    followers: 412,
    activity,
    pushes: S.PUSHES.map((p) => ({ label: p.d, message: p.m, audience: p.a, reached: p.r, came: p.v })),
    today: { scans: 17, buys: 9, tickets: 44 },
    raffles: S.RAFFLES.map((r) => ({
      title: r.prize, by: r.by, mine: r.mine, tickets: r.tickets, people: r.people, third: ["De tus clientes", r.yours], icon: r.ico, closes: "jueves 20:00",
    })),
    winners: S.WINNERS.map((w) => ({ label: w.d, prize: w.p, winner: w.w, chances: `tenía ${w.had}: 1 en ${Math.round(w.of / w.had)}`, collected: w.got })),
    explorer,
  };
}
