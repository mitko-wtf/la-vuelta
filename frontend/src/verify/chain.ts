// Draw verification, run entirely in the browser from public chain data.
//
// The app's server is only used to (a) know which raffle script to look at
// (/api/config) and (b) list recent draws (/api/raffles). Every value that is
// checked comes from the chain, read through /api/chain (a plain pass-through
// to a Blockfrost-compatible provider), and every computation (hashes, the
// winner) happens here, with the same code the raffle validator mirrors
// (la-vuelta-off-chain: winnerOf, serialiseEntries, blake2b256).
//
// The heavy Cardano libraries are imported dynamically, so the page paints
// before they load.

export type Amount = { unit: string; quantity: string };
type BfInput = {
  address: string;
  amount: Amount[];
  tx_hash: string;
  output_index: number;
  data_hash: string | null;
  inline_datum: string | null;
  collateral: boolean;
  reference?: boolean;
};
type BfOutput = {
  address: string;
  amount: Amount[];
  output_index: number;
  data_hash: string | null;
  inline_datum: string | null;
  collateral: boolean;
};
type BfUtxos = { hash: string; inputs: BfInput[]; outputs: BfOutput[] };
type BfRedeemer = { tx_index: number; purpose: string; script_hash: string; redeemer_data_hash: string };
type BfTx = { hash: string; block_time: number; block_height: number; valid_contract?: boolean };

export type AppConfig = {
  network: string;
  networkId: number;
  explorer: string;
  raffleAddress: string;
  raffleHash: string;
};

export type DrawSummary = { raffleId: string; label: string; winner: string; txHash: string; at: number; total: number };

export type Entry = { player: string; tickets: number };

/** A failed check, as a code the UI turns into plain words. */
export type Problem =
  | "sum-mismatch"
  | "not-sorted"
  | "drawn-before-close"
  | "opening-missing"
  | "opening-commitment-changed"
  | "opening-after-close"
  | "opening-not-empty"
  | "sponsor-not-revealed"
  | "sponsor-mismatch"
  | "operator-mismatch"
  | "redeemer-missing"
  | "winner-not-paid"
  | "winner-underpaid";

export type Check = { ok: boolean; problems: Problem[] };

export type Verification = {
  txHash: string;
  drawTime: number;
  label: string;
  week: string;
  raffleId: string;
  closeTime: number;
  entries: Entry[];
  total: number;
  /** The raffle state the draw spent (tx and index), i.e. where the sponsor revealed. */
  stateTx: { hash: string; index: number; time: number | null };
  opening: { hash: string; time: number; commitment: string; sponsorCommitment: string } | null;
  commitment: string;
  sponsorCommitment: string;
  sponsorSecret: string | null;
  sponsorSecretHash: string | null;
  secret: string | null;
  secretHash: string | null;
  serialisedEntries: string;
  mixHash: string | null;
  mixNumber: string | null;
  /** 0-based remainder; the winning ticket is r + 1. */
  r: number | null;
  winner: string | null;
  payout: {
    outputs: { address: string; index: number; amount: Amount[] }[];
    received: Amount[];
    prizeInput: Amount[] | null;
    prizePromised: { unit: string; quantity: bigint }[];
  };
  announcedWinnerKey: string | null;
  checks: { entries: Check; sponsor: Check; operator: Check; winner: Check; payout: Check };
};

export class VerifyError extends Error {
  constructor(public code: "bad-hash" | "not-found" | "not-a-draw" | "voided" | "network", detail?: string) {
    super(detail ?? code);
  }
}

// ------------------------------------------------------------------ fetch

async function get<T>(path: string): Promise<T | null> {
  let r: Response;
  try {
    r = await fetch(path, { headers: { accept: "application/json" } });
  } catch (e) {
    throw new VerifyError("network", String(e));
  }
  if (r.status === 404) return null;
  if (!r.ok) throw new VerifyError("network", `${path}: HTTP ${r.status}`);
  return (await r.json()) as T;
}
const chain = <T>(path: string) => get<T>(`/api/chain${path}`);

let configPromise: Promise<AppConfig> | null = null;
export function appConfig(): Promise<AppConfig> {
  configPromise ??= get<AppConfig>("/api/config").then((c) => {
    if (!c) throw new VerifyError("network", "/api/config");
    return c;
  });
  return configPromise;
}

export async function recentDraws(): Promise<{ draws: DrawSummary[]; nextClose: { label: string; closeTime: number } | null }> {
  const j = await get<{ draws: DrawSummary[]; raffles: { label: string; closeTime: number }[] }>("/api/raffles");
  const upcoming = (j?.raffles ?? []).filter((r) => r.closeTime > Date.now()).sort((a, b) => a.closeTime - b.closeTime);
  return {
    draws: (j?.draws ?? []).map(({ raffleId, label, winner, txHash, at, total }) => ({ raffleId, label, winner, txHash, at, total })),
    nextClose: upcoming[0] ? { label: upcoming[0].label, closeTime: upcoming[0].closeTime } : null,
  };
}

const lib = () => import("la-vuelta-off-chain");
const mesh = () => import("@meshsdk/core");

/** Payment key hash of an address, or "" for a script address / anything unreadable. */
export async function keyHashOf(address: string): Promise<string> {
  const { deserializeAddress } = await mesh();
  try {
    return deserializeAddress(address).pubKeyHash ?? "";
  } catch {
    return "";
  }
}

async function datumCbor(x: { inline_datum: string | null; data_hash: string | null }): Promise<string | null> {
  if (x.inline_datum) return x.inline_datum;
  if (x.data_hash) return (await chain<{ cbor: string }>(`/scripts/datum/${x.data_hash}/cbor`))?.cbor ?? null;
  return null;
}

function addAmounts(list: Amount[][]): Amount[] {
  const m = new Map<string, bigint>();
  for (const a of list.flat()) m.set(a.unit, (m.get(a.unit) ?? 0n) + BigInt(a.quantity));
  return [...m].map(([unit, q]) => ({ unit, quantity: q.toString() }));
}
const qty = (amount: Amount[], unit: string) => BigInt(amount.find((a) => a.unit === unit)?.quantity ?? "0");

// --------------------------------------------------------------- verify

export async function verifyDraw(txHash: string, announced?: DrawSummary): Promise<Verification> {
  if (!/^[0-9a-f]{64}$/i.test(txHash)) throw new VerifyError("bad-hash");
  txHash = txHash.toLowerCase();
  const [cfg, tx, utxos, redeemers, L, M] = await Promise.all([
    appConfig(),
    chain<BfTx>(`/txs/${txHash}`),
    chain<BfUtxos>(`/txs/${txHash}/utxos`),
    chain<BfRedeemer[]>(`/txs/${txHash}/redeemers`),
    lib(),
    mesh(),
  ]);
  if (!tx || !utxos) throw new VerifyError("not-found");

  // 1. The raffle state this transaction spent: an input at the raffle
  //    address holding a token of the raffle policy (its thread NFT).
  const stateIn = utxos.inputs.find(
    (i) => !i.reference && !i.collateral && i.address === cfg.raffleAddress && i.amount.some((a) => a.unit.startsWith(cfg.raffleHash) && a.unit.length > 56),
  );
  if (!stateIn) throw new VerifyError("not-a-draw");
  const stateCbor = await datumCbor(stateIn);
  if (!stateCbor) throw new VerifyError("not-a-draw");
  const raffle = L.raffleStateFromCbor(stateCbor);

  // The raffle's withdraw-0 redeemer carries Draw { secret } (constructor 0)
  // or Void (constructor 1).
  const reward = (redeemers ?? []).find((r) => (r.purpose === "reward" || r.purpose === "withdrawal") && r.script_hash === cfg.raffleHash);
  if (!reward) throw new VerifyError("not-a-draw");
  let secret: string | null = null;
  {
    const cbor = (await chain<{ cbor: string }>(`/scripts/datum/${reward.redeemer_data_hash}/cbor`))?.cbor;
    if (cbor) {
      const j = M.deserializeDatum<any>(cbor);
      if (Number(j.constructor) === 1) throw new VerifyError("voided");
      if (Number(j.constructor) === 0 && typeof j.fields?.[0]?.bytes === "string") secret = j.fields[0].bytes;
    }
  }

  // ---- Step 1: entries fixed at close.
  const entryProblems: Problem[] = [];
  const sum = raffle.entries.reduce((n, e) => n + e.tickets, 0);
  if (sum !== raffle.total || raffle.total <= 0) entryProblems.push("sum-mismatch");
  for (let i = 1; i < raffle.entries.length; i++) {
    if (!(raffle.entries[i - 1]!.player < raffle.entries[i]!.player)) {
      entryProblems.push("not-sorted");
      break;
    }
  }
  const drawTime = tx.block_time * 1000;
  if (!(drawTime > raffle.closeTime)) entryProblems.push("drawn-before-close");

  // The opening transaction: where the thread NFT was minted, with the two
  // commitments, before any entry.
  const threadUnit = cfg.raffleHash + raffle.raffleId;
  let opening: Verification["opening"] = null;
  const commitProblems: Problem[] = [];
  const history = await chain<{ tx_hash: string; action: string }[]>(`/assets/${threadUnit}/history`);
  const minted = history?.find((h) => h.action === "minted");
  if (minted) {
    const [openUtxos, openTx] = await Promise.all([chain<BfUtxos>(`/txs/${minted.tx_hash}/utxos`), chain<BfTx>(`/txs/${minted.tx_hash}`)]);
    const out = openUtxos?.outputs.find((o) => o.amount.some((a) => a.unit === threadUnit));
    const cbor = out ? await datumCbor(out) : null;
    if (cbor && openTx) {
      const o = L.raffleStateFromCbor(cbor);
      opening = { hash: minted.tx_hash, time: openTx.block_time * 1000, commitment: o.commitment, sponsorCommitment: o.sponsorCommitment };
      if (!(opening.time < raffle.closeTime)) commitProblems.push("opening-after-close");
      if (o.entries.length !== 0 || o.total !== 0) commitProblems.push("opening-not-empty");
    }
  }
  if (!opening) commitProblems.push("opening-missing");
  const stateTx = await chain<BfTx>(`/txs/${stateIn.tx_hash}`);

  // ---- Step 2: the sponsor's number.
  const sponsorProblems: Problem[] = [...commitProblems];
  if (opening && opening.sponsorCommitment !== raffle.sponsorCommitment) sponsorProblems.push("opening-commitment-changed");
  const sponsorSecretHash = raffle.sponsorReveal !== null ? L.blake2b256(raffle.sponsorReveal) : null;
  if (raffle.sponsorReveal === null) sponsorProblems.push("sponsor-not-revealed");
  else if (sponsorSecretHash !== raffle.sponsorCommitment) sponsorProblems.push("sponsor-mismatch");

  // ---- Step 3: La Vuelta's number.
  const operatorProblems: Problem[] = [...commitProblems];
  if (opening && opening.commitment !== raffle.commitment) operatorProblems.push("opening-commitment-changed");
  const secretHash = secret !== null ? L.blake2b256(secret) : null;
  if (secret === null) operatorProblems.push("redeemer-missing");
  else if (secretHash !== raffle.commitment) operatorProblems.push("operator-mismatch");

  // ---- Step 4: the winner, recomputed here.
  const serialisedEntries = L.serialiseEntries(raffle.entries);
  let mixHash: string | null = null;
  let mixNumber: string | null = null;
  let r: number | null = null;
  let winner: string | null = null;
  const winnerProblems: Problem[] = [];
  if (secret !== null && raffle.sponsorReveal !== null && raffle.total > 0) {
    mixHash = L.blake2b256(secret + raffle.sponsorReveal + serialisedEntries);
    const n = BigInt("0x" + mixHash);
    mixNumber = n.toString();
    r = Number(n % BigInt(raffle.total));
    try {
      winner = L.winnerOf(secret, raffle.sponsorReveal, raffle.entries, raffle.total);
    } catch {
      winnerProblems.push("sum-mismatch");
    }
  } else {
    winnerProblems.push(secret === null ? "redeemer-missing" : "sponsor-not-revealed");
  }

  // ---- Step 5: the prize went to that key.
  const payoutProblems: Problem[] = [];
  const keyed = await Promise.all(
    utxos.outputs.filter((o) => !o.collateral).map(async (o) => ({ o, key: await keyHashOf(o.address) })),
  );
  const toWinner = winner ? keyed.filter((k) => k.key === winner).map((k) => k.o) : [];
  const received = addAmounts(toWinner.map((o) => o.amount));
  // The prize input: the other script input (the vesting lock), not the raffle state.
  let prizeInput: Amount[] | null = null;
  for (const i of utxos.inputs) {
    if (i.reference || i.collateral || i === stateIn || !i.inline_datum) continue;
    if ((await keyHashOf(i.address)) === "") prizeInput = i.amount;
  }
  const prizePromised = raffle.prize.vesting.map((v) => ({ unit: v.policyId === "" ? "lovelace" : v.policyId + v.assetName, quantity: v.total }));
  if (!winner) payoutProblems.push("winner-not-paid");
  else if (toWinner.length === 0) payoutProblems.push("winner-not-paid");
  else {
    const short =
      prizePromised.some((p) => qty(received, p.unit) < p.quantity) ||
      (prizeInput ?? []).some((a) => qty(received, a.unit) < BigInt(a.quantity));
    if (short) payoutProblems.push("winner-underpaid");
  }

  const announcedWinnerKey = announced ? await keyHashOf(announced.winner) : null;
  const check = (problems: Problem[]): Check => ({ ok: problems.length === 0, problems: [...new Set(problems)] });

  return {
    txHash,
    drawTime,
    label: raffle.label,
    week: raffle.week,
    raffleId: raffle.raffleId,
    closeTime: raffle.closeTime,
    entries: raffle.entries,
    total: raffle.total,
    stateTx: { hash: stateIn.tx_hash, index: stateIn.output_index, time: stateTx ? stateTx.block_time * 1000 : null },
    opening,
    commitment: raffle.commitment,
    sponsorCommitment: raffle.sponsorCommitment,
    sponsorSecret: raffle.sponsorReveal,
    sponsorSecretHash,
    secret,
    secretHash,
    serialisedEntries,
    mixHash,
    mixNumber,
    r,
    winner,
    payout: {
      outputs: toWinner.map((o) => ({ address: o.address, index: o.output_index, amount: o.amount })),
      received,
      prizeInput,
      prizePromised,
    },
    announcedWinnerKey,
    checks: {
      entries: check(entryProblems),
      sponsor: check(sponsorProblems),
      operator: check(operatorProblems),
      winner: check(winnerProblems),
      payout: check(payoutProblems),
    },
  };
}
