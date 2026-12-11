// The player app's door to the backend. It loads the real client
// (src/lib/client.ts, which pulls in the Cardano libraries) lazily, so the
// first screen paints before the heavy code arrives.
//
// `?demo=1` swaps in a fake, in-memory backend (demo.ts) for showing the
// flows when preprod has no open raffles. Demo data never mixes with real
// data: it lives in its own module and its own sessionStorage key.

import type * as Client from "../lib/client";

export type { Config, DrawView, RaffleView, Shop } from "../lib/client";

export type PlayerApi = Pick<
  typeof Client,
  | "player"
  | "setName"
  | "config"
  | "tickets"
  | "me"
  | "scanShop"
  | "redeemPurchase"
  | "checkin"
  | "question"
  | "answer"
  | "acceptInvite"
  | "inviteLink"
  | "raffles"
  | "enterRaffle"
  | "explorerTx"
>;

/** /api/me also returns questionAnsweredToday (the typed client predates it). */
export type MeInfo = Awaited<ReturnType<PlayerApi["me"]>> & { questionAnsweredToday?: boolean };
export type Question = Awaited<ReturnType<PlayerApi["question"]>>;

const DEMO_KEY = "lv.demo";

function demoFlag(): boolean {
  const q = new URLSearchParams(location.search).get("demo");
  try {
    if (q === "1") sessionStorage.setItem(DEMO_KEY, "1");
    if (q === "0") sessionStorage.removeItem(DEMO_KEY);
    return sessionStorage.getItem(DEMO_KEY) === "1";
  } catch {
    return q === "1";
  }
}

export const isDemo = demoFlag();

let loading: Promise<PlayerApi> | null = null;

export function api(): Promise<PlayerApi> {
  loading ??= isDemo ? import("./demo").then((m) => m.demoApi) : import("../lib/client");
  return loading;
}

/** Error text from the server (already in Spanish) or a friendly fallback. */
export function errText(e: unknown): string {
  const status = (e as { status?: number })?.status;
  const msg = e instanceof Error ? e.message : "";
  if (status && status >= 400 && status < 500 && msg) return msg;
  return "Algo no anduvo. Probá de nuevo en un momento.";
}

export const errStatus = (e: unknown) => (e as { status?: number })?.status ?? 0;
