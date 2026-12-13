import {
  applyParamsToScript,
  BuiltTx,
  certificate,
  Data,
  deserializeDatum,
  guard,
  IFetcher,
  metadata,
  ISubmitter,
  mConStr0,
  mConStr1,
  mConStr2,
  mConStr3,
  NativeScript,
  serializeNativeScript,
  mint,
  NetworkInput,
  output,
  PartEntry,
  PlutusScript,
  pubKeyAddress,
  serializeAddressObj,
  referenceInput,
  resolveScriptHash,
  serializePlutusScript,
  spend,
  stringToHex,
  toMeshUtxo,
  TxBuilder,
  TxWallet,
  UTxO,
  validity,
  withdrawal,
} from "@meshsdk/core";
import { scriptHashToRewardAddress } from "@meshsdk/core-cst";
import {
  authorizationParts,
  claimParts,
  type Credential,
  credentialToData,
  lockParts,
  nftNameFromRef,
  SETTINGS_TOKEN_NAME,
  settingsDatumToData,
  settingsTypedScript,
  launchParts,
  slotStart,
  vestingDatumToData,
  vestingScript,
  type ScriptAuthorizer,
  type VestingDatum,
} from "@contracts-library/meshjs";
import { blake2b } from "@noble/hashes/blake2b";

import { bundledBlueprint } from "./blueprint.generated.js";

// Off-chain bindings for La Vuelta (see spec/la-vuelta.md). Framework-agnostic:
// no Node-only imports, so a browser frontend can use it too. Settings and the
// prize lock reuse ContractsLibrary (@contracts-library/meshjs) unchanged; the
// tickets policy and the raffle validator are ours.

export const LANGUAGE_VERSION = "V3" as const;

export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

export { bundledBlueprint };

export function findValidator(blueprint: Blueprint, suffix: string): string {
  const validator = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(`Validator "${suffix}" not found in blueprint. Available: ${known}`);
  }
  return validator.compiledCode;
}

export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

function bundled(): Blueprint {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Run the on-chain `just build` " +
        "(it writes ../blueprint/plutus.json), then the off-chain `just build`.",
    );
  }
  return bundledBlueprint;
}

// ----------------------------------------------------------------- types

/**
 * Protocol configuration held in the settings UTxO (spec §3.1). The ticket
 * issuer and the operator are ContractsLibrary authorization credentials: a
 * key signs, a script (multisig, DAO) runs as a withdraw-0.
 */
export type Config = {
  ticketIssuer: Credential;
  operator: Credential;
  maxTicketsPerPlayer: number;
};

/** A role given as a bare key hash (a key credential) or as a credential. */
export type Authority = string | Credential;

/** `Config` as `deploy` takes it: bare key hashes mean key credentials. */
export type ConfigInput = {
  ticketIssuer: Authority;
  operator: Authority;
  maxTicketsPerPlayer: number;
};

/** A bare key hash is a key credential. */
export function asCredential(authority: Authority): Credential {
  return typeof authority === "string" ? { kind: "key", hash: authority } : authority;
}

/** Is `credential` the key credential of `keyHash`? */
export function credentialIs(credential: Credential, keyHash: string): boolean {
  return credential.kind === "key" && credential.hash === keyHash;
}

/**
 * What identifies one La Vuelta deployment: the seed UTxO the settings launch
 * spends (it makes the settings NFT unique) and the settings admin key, which
 * is both the proposer and the applier. Everything else is derived from it.
 */
export type Deployment = {
  settingsSeed: { txHash: string; outputIndex: number };
  admin: string;
  /** Minimum delay (ms) between a settings proposal and its apply. */
  applyDelay: number;
  /**
   * Where the scripts are published as reference scripts
   * (`deployReferenceScripts`). Builders use them when present, so
   * transactions don't carry the scripts inline; otherwise they attach them.
   */
  refScripts?: Partial<Record<RefScriptName, { txHash: string; outputIndex: number }>>;
};

export type RefScriptName = "raffle" | "tickets" | "entryBox";

/** An entry box (spec §4.2b): a player's tickets waiting to be swept in. */
export type EntryBoxUtxo = { player: string; raffleId: string; tickets: number; utxo: UTxO };

/**
 * A native script that can never be satisfied (valid only before slot 0), so
 * reference scripts parked at its address can never be spent or removed.
 */
export const UNSPENDABLE: NativeScript = { type: "before", slot: "0" };

export type Scripts = {
  settings: PlutusScript;
  settingsPolicy: string;
  settingsAddress: string;
  tickets: PlutusScript;
  ticketPolicy: string;
  raffle: PlutusScript;
  raffleHash: string;
  raffleAddress: string;
  raffleRewardAddress: string;
  vestingHash: string;
  /** Entry boxes (spec §4.2), parameterised by the raffle hash. */
  entryBox: PlutusScript;
  entryBoxHash: string;
  entryBoxAddress: string;
};

export type Entry = { player: string; tickets: number };

export type RaffleState = {
  raffleId: string;
  label: string;
  /** Week label as text, e.g. "2026-W50". */
  week: string;
  closeTime: number;
  revealDeadline: number;
  commitment: string;
  /** The sponsor's own commitment; the sponsor signs the opening. */
  sponsorCommitment: string;
  prize: VestingDatum;
  entries: Entry[];
  total: number;
  /** The sponsor's secret once revealed on-chain after close (spec §4.3), else null. */
  sponsorReveal: string | null;
};

export type Raffle = RaffleState & { utxo: UTxO };

export type LaVueltaProvider = IFetcher & ISubmitter;

/**
 * Transaction metadata label for ticket issuance. Each issue transaction
 * records which shop gave which tickets and why, so shop stats can be read
 * back from the chain (and checked by anyone).
 */
export const ISSUE_METADATA_LABEL = 1967;

/** Why tickets were given. */
export type IssueReason = "scan" | "purchase" | "checkin" | "question" | "invite" | "route" | "manual";

/** One line of a ticket batch. */
export type Issue = {
  playerAddress: string;
  amount: number;
  /** Shop slug, e.g. "la-cana" (empty for non-shop rewards like check-ins). */
  shop: string;
  reason: IssueReason;
  /** Extra lovelace sent alongside (e.g. to cover a new player's first fees). */
  fundLovelace?: bigint;
};

// ------------------------------------------------------------- encoding

// Plain hex helpers (no Node Buffer, so this module also runs in a browser).
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (h: string) =>
  Uint8Array.from(h.match(/../g) ?? [], (b) => parseInt(b, 16));

/** blake2b-256 of raw bytes, as hex. */
export function blake2b256(bytesHex: string): string {
  return hex(blake2b(fromHex(bytesHex), { dkLen: 32 }));
}

/** The commitment the operator publishes for a secret (spec §3.3). */
export function commitmentOf(secretHex: string): string {
  return blake2b256(secretHex);
}

export function configToData(c: ConfigInput): Data {
  // SettingsValue { config: Config }, a single-field constructor (the shape
  // ContractsLibrary `settings_typed` admits). The roles are Credentials.
  return mConStr0([
    mConStr0([
      credentialToData(asCredential(c.ticketIssuer)),
      credentialToData(asCredential(c.operator)),
      c.maxTicketsPerPlayer,
    ]),
  ]);
}

function entriesToData(entries: Entry[]): Data {
  // Aiken `Pairs<K, V>` is a Plutus map, in order.
  return new Map<Data, Data>(entries.map((e) => [e.player, e.tickets]));
}

export function raffleDatumToData(r: RaffleState): Data {
  return mConStr0([
    r.raffleId,
    stringToHex(r.label),
    stringToHex(r.week),
    r.closeTime,
    r.revealDeadline,
    r.commitment,
    r.sponsorCommitment,
    vestingDatumToData(r.prize),
    entriesToData(r.entries),
    r.total,
    // Option<ByteArray>: Some = constructor 0, None = constructor 1.
    r.sponsorReveal === null ? mConStr1([]) : mConStr0([r.sponsorReveal]),
  ]);
}

const issueRedeemer = () => mConStr0([]);
const burnRedeemer = () => mConStr1([]);
const enterRedeemer = (player: string, amount: number) => mConStr0([player, amount]);
const settleRedeemer = () => mConStr1([]);
const openRedeemer = (seed: { txHash: string; outputIndex: number }) =>
  mConStr0([mConStr0([seed.txHash, seed.outputIndex])]);
const closeThreadRedeemer = () => mConStr1([]);
const revealRedeemer = (sponsorSecretHex: string) => mConStr2([sponsorSecretHex]);
const drawRedeemer = (secretHex: string) => mConStr0([secretHex]);
const voidRedeemer = () => mConStr1([]);
const enterBatchRedeemer = () => mConStr3([]);
const reclaimRedeemer = () => mConStr0([]);
const sweepRedeemer = () => mConStr1([]);

export function entryBoxDatumToData(player: string, raffleId: string): Data {
  return mConStr0([player, raffleId]);
}

// Decoding the JSON form Mesh's deserializeDatum returns.
type J = any;
const int = (j: J) => Number(BigInt(j.int));
const bytes = (j: J) => j.bytes as string;
const textOf = (h: string) => new TextDecoder().decode(fromHex(h));

function credentialFrom(j: J): Credential {
  return Number(j.constructor) === 0
    ? { kind: "key", hash: bytes(j.fields[0]) }
    : { kind: "script", hash: bytes(j.fields[0]) };
}

function vestingFrom(j: J): VestingDatum {
  const [beneficiary, locker, vesting, start, end, recovery] = j.fields;
  return {
    beneficiary: credentialFrom(beneficiary),
    locker: credentialFrom(locker),
    vesting: vesting.list.map((a: J) => ({
      policyId: bytes(a.fields[0]),
      assetName: bytes(a.fields[1]),
      total: BigInt(a.fields[2].int),
    })),
    startTime: int(start),
    endTime: int(end),
    recoveryTime: int(recovery),
  };
}

export function raffleStateFromCbor(datumCbor: string): RaffleState {
  const j = deserializeDatum<J>(datumCbor);
  const f = j.fields;
  return {
    raffleId: bytes(f[0]),
    label: textOf(bytes(f[1])),
    week: textOf(bytes(f[2])),
    closeTime: int(f[3]),
    revealDeadline: int(f[4]),
    commitment: bytes(f[5]),
    sponsorCommitment: bytes(f[6]),
    prize: vestingFrom(f[7]),
    entries: (f[8].map as J[]).map((kv) => ({ player: bytes(kv.k), tickets: int(kv.v) })),
    total: int(f[9]),
    sponsorReveal: Number(f[10].constructor) === 0 ? bytes(f[10].fields[0]) : null,
  };
}

// ---------------------------------------------------------- the draw

// Minimal CBOR, matching Plutus `serialiseData` for the entry map: a
// definite-length map of 28-byte keys to non-negative integers.
function cborHead(major: number, n: number): string {
  const m = major << 5;
  if (n < 24) return (m | n).toString(16).padStart(2, "0");
  if (n < 0x100) return (m | 24).toString(16) + n.toString(16).padStart(2, "0");
  if (n < 0x10000) return (m | 25).toString(16) + n.toString(16).padStart(4, "0");
  if (n < 0x100000000) return (m | 26).toString(16) + n.toString(16).padStart(8, "0");
  throw new Error("integer too large for this encoder");
}

export function serialiseEntries(entries: Entry[]): string {
  let out = cborHead(5, entries.length);
  for (const e of entries) {
    out += cborHead(2, e.player.length / 2) + e.player;
    out += cborHead(0, e.tickets);
  }
  return out;
}

/** The winner, exactly as the raffle validator computes it (spec §4.3). */
export function winnerOf(secretHex: string, sponsorSecretHex: string, entries: Entry[], total: number): string {
  if (total <= 0) throw new Error("No entries");
  const seed = BigInt("0x" + blake2b256(secretHex + sponsorSecretHex + serialiseEntries(entries)));
  let r = Number(seed % BigInt(total));
  for (const e of entries) {
    if (r < e.tickets) return e.player;
    r -= e.tickets;
  }
  throw new Error("Entries do not add up to the total");
}

/**
 * Add tickets to entries the way the raffle validator does: entries stay
 * sorted by player key (ascending bytes, which for same-length lowercase hex
 * is plain string order), one per player.
 */
export function addEntries(entries: Entry[], credits: Entry[]): Entry[] {
  const byPlayer = new Map(entries.map((e) => [e.player, e.tickets]));
  for (const c of credits) byPlayer.set(c.player, (byPlayer.get(c.player) ?? 0) + c.tickets);
  return [...byPlayer.entries()]
    .map(([player, tickets]) => ({ player, tickets }))
    .sort((a, b) => (a.player < b.player ? -1 : a.player > b.player ? 1 : 0));
}

/**
 * The refunds a sweep owes (spec §4.2b): each player's boxes' lovelace,
 * added up, one per player, in ascending player key order (the order the
 * raffle validator expects the refund outputs in).
 */
export function sweepRefunds(boxes: EntryBoxUtxo[]): { player: string; lovelace: bigint }[] {
  const owed = new Map<string, bigint>();
  for (const b of boxes) {
    const lovelace = BigInt(b.utxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
    owed.set(b.player, (owed.get(b.player) ?? 0n) + lovelace);
  }
  return [...owed.entries()]
    .map(([player, lovelace]) => ({ player, lovelace }))
    .sort((a, b) => (a.player < b.player ? -1 : a.player > b.player ? 1 : 0));
}

/** Odds of `player` winning, as a fraction of all tickets entered. */
export function oddsOf(raffle: RaffleState, player: string): number {
  const mine = raffle.entries.find((e) => e.player === player)?.tickets ?? 0;
  return raffle.total === 0 ? 0 : mine / raffle.total;
}

/** ISO week label, e.g. "2026-W50", used as the ticket asset name. */
export function weekLabel(date = new Date()): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

// ------------------------------------------------------------ scripts

/**
 * Some indexers (seen with Yaci DevKit) report a `dataHash` for an inline
 * datum that is not the hash of the datum bytes they return, and the Mesh
 * builder then refuses the UTxO. For an inline datum the ledger never uses
 * that hash, so we drop it when it doesn't match.
 */
export function withConsistentDatum(utxo: UTxO): UTxO {
  const { plutusData, dataHash } = utxo.output;
  if (plutusData === undefined || dataHash === undefined) return utxo;
  if (dataHash.toLowerCase() === blake2b256(plutusData)) return utxo;
  const output = { ...utxo.output };
  delete output.dataHash;
  return { ...utxo, output };
}

export function deriveScripts(
  deployment: Deployment,
  networkId: 0 | 1 = 0,
  blueprint: Blueprint = bundled(),
): Scripts {
  const admin: Credential = { kind: "key", hash: deployment.admin };
  const settings = settingsTypedScript({
    seedUtxo: deployment.settingsSeed,
    proposeAuth: admin,
    applyAuth: admin,
    applyDelay: deployment.applyDelay,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  });
  const settingsPolicy = resolveScriptHash(settings.code, LANGUAGE_VERSION);

  const tickets: PlutusScript = {
    code: applyParamsToScript(
      findValidator(blueprint, "tickets.mint"),
      [settingsPolicy, SETTINGS_TOKEN_NAME],
      "Mesh",
    ),
    version: LANGUAGE_VERSION,
  };
  const ticketPolicy = resolveScriptHash(tickets.code, LANGUAGE_VERSION);

  const vestingHash = resolveScriptHash(vestingScript().code, LANGUAGE_VERSION);
  const raffle: PlutusScript = {
    code: applyParamsToScript(
      findValidator(blueprint, "raffle.spend"),
      [settingsPolicy, SETTINGS_TOKEN_NAME, ticketPolicy, vestingHash],
      "Mesh",
    ),
    version: LANGUAGE_VERSION,
  };
  const raffleHash = resolveScriptHash(raffle.code, LANGUAGE_VERSION);

  const entryBox: PlutusScript = {
    code: applyParamsToScript(findValidator(blueprint, "entry_box.spend"), [raffleHash], "Mesh"),
    version: LANGUAGE_VERSION,
  };
  const entryBoxHash = resolveScriptHash(entryBox.code, LANGUAGE_VERSION);

  return {
    settings,
    settingsPolicy,
    settingsAddress: serializePlutusScript(settings, undefined, networkId).address,
    tickets,
    ticketPolicy,
    raffle,
    raffleHash,
    raffleAddress: serializePlutusScript(raffle, undefined, networkId).address,
    raffleRewardAddress: scriptHashToRewardAddress(raffleHash, networkId),
    vestingHash,
    entryBox,
    entryBoxHash,
    entryBoxAddress: serializePlutusScript(entryBox, undefined, networkId).address,
  };
}

/**
 * Lower bound for transactions that must be entirely after close (reveal,
 * draw, void). Block producers check the bound against the chain tip, which
 * runs a few blocks behind wall-clock time, so a bound at "now" is often
 * refused as not valid yet. Start 90 s in the past, but never at or before
 * close (the validators require the whole range after `close_time`).
 */
export function afterClose(now: number, closeTime: number): number {
  return Math.max(closeTime + 1000, now - 90_000);
}

// ------------------------------------------------------------ contract

export type LaVueltaInput = {
  provider: LaVueltaProvider;
  network: NetworkInput;
  networkId?: 0 | 1;
  /** Pays fees, receives change and signs. */
  wallet: TxWallet;
  deployment: Deployment;
};

export class LaVuelta {
  readonly provider: LaVueltaProvider;
  readonly wallet: TxWallet;
  readonly builder: TxBuilder;
  readonly deployment: Deployment;
  readonly scripts: Scripts;
  readonly networkId: 0 | 1;

  constructor(input: LaVueltaInput) {
    this.provider = input.provider;
    this.wallet = input.wallet;
    this.deployment = input.deployment;
    this.networkId = input.networkId ?? 0;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    this.scripts = deriveScripts(input.deployment, this.networkId);
  }

  private build(parts: PartEntry[]): Promise<BuiltTx> {
    return this.builder.build(parts, { payer: this.wallet });
  }

  private refUtxos = new Map<RefScriptName, UTxO>();

  /** The reference-script UTxO for `name`, if the deployment has one. */
  private async refUtxo(name: RefScriptName): Promise<UTxO | undefined> {
    const at = this.deployment.refScripts?.[name];
    if (!at) return undefined;
    const cached = this.refUtxos.get(name);
    if (cached) return cached;
    const found = (await this.provider.fetchUTxOs(at.txHash)).find((u) => u.input.outputIndex === at.outputIndex);
    if (!found) throw new Error(`Reference script for ${name} not found at ${at.txHash}#${at.outputIndex}`);
    this.refUtxos.set(name, found);
    return found;
  }

  /** The script to witness with: the reference script if published, else inline. */
  private async scriptFor(name: RefScriptName) {
    const inline = name === "raffle" ? this.scripts.raffle : name === "tickets" ? this.scripts.tickets : this.scripts.entryBox;
    const ref = await this.refUtxo(name);
    return ref ? { reference: ref, version: LANGUAGE_VERSION } : inline;
  }

  /**
   * Publish the raffle, tickets and entry_box scripts as reference scripts at
   * an address nobody can spend from (`UNSPENDABLE`). Put the returned
   * `refScripts` into the `Deployment` so builders stop attaching them.
   */
  async deployReferenceScripts(): Promise<{ built: BuiltTx; refScripts: NonNullable<Deployment["refScripts"]> }> {
    const address = serializeNativeScript(UNSPENDABLE, undefined, this.networkId).address;
    const names: RefScriptName[] = ["raffle", "tickets", "entryBox"];
    const built = await this.build(
      names.map((name) => {
        const script = name === "raffle" ? this.scripts.raffle : name === "tickets" ? this.scripts.tickets : this.scripts.entryBox;
        // Min ada for an output carrying the script (coins per UTxO byte 4310).
        const lovelace = 4310n * BigInt(300 + script.code.length / 2);
        return output({ address, value: { lovelace }, scriptRef: script });
      }),
    );
    const refScripts: NonNullable<Deployment["refScripts"]> = {};
    names.forEach((name, outputIndex) => (refScripts[name] = { txHash: built.txHash, outputIndex }));
    return { built, refScripts };
  }

  /** The ticket asset unit for a week. */
  ticketUnit(week: string): string {
    return this.scripts.ticketPolicy + stringToHex(week);
  }

  // ---------------------------------------------------------- queries

  async settingsUtxo(): Promise<UTxO> {
    const unit = this.scripts.settingsPolicy + SETTINGS_TOKEN_NAME;
    const utxos = await this.provider.fetchAddressUTxOs(this.scripts.settingsAddress);
    const found = utxos.find((u) => u.output.amount.some((a) => a.unit === unit));
    if (!found) throw new Error("Settings UTxO not found: has this deployment been launched?");
    return found;
  }

  /** The current protocol config, read from the settings UTxO. */
  async config(): Promise<Config> {
    const settings = await this.settingsUtxo();
    const j = deserializeDatum<J>(settings.output.plutusData!);
    const c = j.fields[0].fields[0].fields;
    return { ticketIssuer: credentialFrom(c[0]), operator: credentialFrom(c[1]), maxTicketsPerPlayer: int(c[2]) };
  }

  /** Entry boxes waiting for a raffle (well-formed ones only). */
  async entryBoxes(raffleId: string): Promise<EntryBoxUtxo[]> {
    const utxos = await this.provider.fetchAddressUTxOs(this.scripts.entryBoxAddress);
    const boxes: EntryBoxUtxo[] = [];
    for (const utxo of utxos) {
      if (!utxo.output.plutusData) continue;
      try {
        const j = deserializeDatum<J>(utxo.output.plutusData);
        if (Number(j.constructor) !== 0 || j.fields.length !== 2) continue;
        const player = bytes(j.fields[0]);
        const id = bytes(j.fields[1]);
        if (id !== raffleId) continue;
        const tokens = utxo.output.amount.filter((a) => a.unit !== "lovelace");
        if (tokens.length !== 1 || !tokens[0]!.unit.startsWith(this.scripts.ticketPolicy)) continue;
        boxes.push({ player, raffleId: id, tickets: Number(tokens[0]!.quantity), utxo: withConsistentDatum(utxo) });
      } catch {
        // not an entry box datum
      }
    }
    return boxes;
  }

  async raffles(): Promise<Raffle[]> {
    const utxos = await this.provider.fetchAddressUTxOs(this.scripts.raffleAddress);
    return utxos
      .filter((u) => u.output.plutusData && u.output.amount.some((a) => a.unit.startsWith(this.scripts.raffleHash)))
      .map((utxo) => ({ ...raffleStateFromCbor(utxo.output.plutusData!), utxo: withConsistentDatum(utxo) }));
  }

  async raffle(raffleId: string): Promise<Raffle> {
    const found = (await this.raffles()).find((r) => r.raffleId === raffleId);
    if (!found) throw new Error(`Raffle ${raffleId} not found`);
    return found;
  }

  /** The prize UTxO locked for a raffle (the vesting UTxO with the same datum). */
  async prizeUtxo(raffle: RaffleState): Promise<UTxO> {
    const address = serializePlutusScript(vestingScript(), undefined, this.networkId).address;
    const utxos = await this.provider.fetchAddressUTxOs(address);
    const want = JSON.stringify(vestingDatumToData(raffle.prize), (_, v) =>
      typeof v === "bigint" ? v.toString() : v,
    );
    // Anyone can pay to the vesting address with a copy of this datum, so
    // only a UTxO holding at least the promised assets is the prize (the
    // validator checks the winner gets that much; see SECURITY.md F1).
    const holdsPromised = (u: UTxO) =>
      raffle.prize.vesting.every((a) => {
        const unit = a.policyId === "" ? "lovelace" : a.policyId + a.assetName;
        const have = BigInt(u.output.amount.find((x) => x.unit === unit)?.quantity ?? "0");
        return have >= a.total;
      });
    const found = utxos.find((u) => {
      if (!u.output.plutusData || !holdsPromised(u)) return false;
      try {
        const got = JSON.stringify(vestingDatumToData(vestingFromCbor(u.output.plutusData)), (_, v) =>
          typeof v === "bigint" ? v.toString() : v,
        );
        return got === want;
      } catch {
        return false;
      }
    });
    if (!found) throw new Error("Prize UTxO not found for this raffle");
    return withConsistentDatum(found);
  }

  // ------------------------------------------------------------ setup

  /**
   * Launch the settings UTxO (ContractsLibrary `launchParts`) and register the
   * raffle's withdraw-0 credential, in one transaction. The wallet must hold
   * the deployment's settings seed UTxO and sign as the admin.
   */
  async deploy(config: ConfigInput): Promise<BuiltTx> {
    if (config.maxTicketsPerPlayer <= 0) throw new Error("maxTicketsPerPlayer must be positive");
    const { utxos } = await this.builder.readPayer(this.wallet);
    const found = utxos.find(
      (u) =>
        u.txHash === this.deployment.settingsSeed.txHash &&
        u.outputIndex === this.deployment.settingsSeed.outputIndex,
    );
    if (!found) throw new Error("The settings seed UTxO is not in this wallet");
    const seed = toMeshUtxo(found);
    return this.build([
      ...launchParts({
        script: this.scripts.settings,
        seedUtxo: seed,
        datum: { current: configToData(config), next: null, nextApply: null },
        applyAuth: { kind: "key", hash: this.deployment.admin },
        networkId: this.networkId,
      }),
      certificate.stakeRegistration({
        stake: this.scripts.raffleRewardAddress,
        witness: { plutus: this.scripts.raffle, redeemer: { data: mConStr0([]) } },
      }),
    ]);
  }

  /**
   * Register the raffle's withdraw-0 credential on its own: for a new raffle
   * version on an existing deployment (settings stay, the raffle hash changes).
   */
  async registerRaffle(): Promise<BuiltTx> {
    return this.build([
      certificate.stakeRegistration({
        stake: this.scripts.raffleRewardAddress,
        witness: { plutus: this.scripts.raffle, redeemer: { data: mConStr0([]) } },
      }),
    ]);
  }

  // ---------------------------------------------------------- tickets

  /**
   * Issue `amount` tickets of `week` to `playerAddress`, authorised by the
   * ticket issuer (a key hash signs; a script credential needs
   * `issuerAuthorizer`, see ContractsLibrary `authorizationParts`).
   */
  async issueTickets(params: {
    issuer: Authority;
    issuerAuthorizer?: ScriptAuthorizer;
    playerAddress: string;
    week: string;
    amount: number;
  }): Promise<BuiltTx> {
    const settings = await this.settingsUtxo();
    const weekHex = stringToHex(params.week);
    return this.build([
      referenceInput({ utxo: settings }),
      mint.plutus({
        script: await this.scriptFor("tickets"),
        redeemer: { data: issueRedeemer() },
        assets: { [weekHex]: BigInt(params.amount) },
      }),
      output({
        address: params.playerAddress,
        value: { lovelace: 1_500_000n, [this.ticketUnit(params.week)]: BigInt(params.amount) },
      }),
      ...authorizationParts(asCredential(params.issuer), params.issuerAuthorizer),
    ]);
  }

  /**
   * Issue tickets of `week` to many players in one transaction (one output
   * per line), recording shop and reason in metadata label 1967. Signed by
   * the issuer.
   */
  async issueBatch(params: {
    issuer: Authority;
    issuerAuthorizer?: ScriptAuthorizer;
    week: string;
    issues: Issue[];
  }): Promise<BuiltTx> {
    if (params.issues.length === 0) throw new Error("Nothing to issue");
    const settings = await this.settingsUtxo();
    const weekHex = stringToHex(params.week);
    const total = params.issues.reduce((n, i) => n + i.amount, 0);
    return this.build([
      referenceInput({ utxo: settings }),
      mint.plutus({
        script: await this.scriptFor("tickets"),
        redeemer: { data: issueRedeemer() },
        assets: { [weekHex]: BigInt(total) },
      }),
      ...params.issues.map((i) =>
        output({
          address: i.playerAddress,
          value: {
            lovelace: 1_300_000n + (i.fundLovelace ?? 0n),
            [this.ticketUnit(params.week)]: BigInt(i.amount),
          },
        }),
      ),
      metadata({
        metadataLabel: ISSUE_METADATA_LABEL,
        value: {
          app: "la-vuelta",
          week: params.week,
          // Short keys keep the metadata small; addresses are in the outputs.
          i: params.issues.map((i, n) => ({ o: n, s: i.shop, r: i.reason, t: i.amount })),
        },
      }),
      ...authorizationParts(asCredential(params.issuer), params.issuerAuthorizer),
    ]);
  }

  // ---------------------------------------------------------- raffles

  /**
   * Open a raffle and lock its prize in one transaction. The wallet pays
   * (ContractsLibrary vesting `lockParts`, locker = the sponsor key) and signs
   * as the operator; the **sponsor must co-sign** (it brings its own
   * commitment): `built.sign({ signers: [operatorWallet, sponsorWallet] })`.
   */
  async openRaffle(params: {
    /** The operator: a key hash, or a credential (script needs `operatorAuthorizer`). */
    operator: Authority;
    operatorAuthorizer?: ScriptAuthorizer;
    sponsor: string;
    label: string;
    week: string;
    closeTime: number;
    revealDeadline: number;
    secretHex: string;
    /** blake2b-256 of the sponsor's secret, from the sponsor. */
    sponsorCommitment: string;
    prizeLovelace: bigint;
    now?: number;
  }): Promise<{ built: BuiltTx; raffleId: string; prize: VestingDatum }> {
    const now = params.now ?? Date.now();
    const settings = await this.settingsUtxo();
    const { utxos } = await this.builder.readPayer(this.wallet);
    if (!utxos[0]) throw new Error("No UTxOs in the operator wallet");
    // The largest UTxO, so it can also cover the prize and fees.
    const seed = toMeshUtxo(
      [...utxos].sort((a, b) => Number((b.value.lovelace ?? 0n) - (a.value.lovelace ?? 0n)))[0]!,
    );
    const raffleId = nftNameFromRef(seed.input);
    const prize: VestingDatum = {
      beneficiary: { kind: "script", hash: this.scripts.raffleHash },
      locker: { kind: "key", hash: params.sponsor },
      vesting: [{ policyId: "", assetName: "", total: params.prizeLovelace }],
      startTime: now,
      endTime: Math.min(now + 1000, params.closeTime),
      // A day after the reveal deadline, so a late draw doesn't race the
      // sponsor's Cancel.
      recoveryTime: params.revealDeadline + 24 * 3600_000,
    };
    const state: RaffleState = {
      raffleId,
      label: params.label,
      week: params.week,
      closeTime: params.closeTime,
      revealDeadline: params.revealDeadline,
      commitment: commitmentOf(params.secretHex),
      sponsorCommitment: params.sponsorCommitment,
      prize,
      entries: [],
      total: 0,
      sponsorReveal: null,
    };
    const built = await this.build([
      ...lockParts({ datum: prize, networkId: this.networkId }),
      referenceInput({ utxo: settings }),
      spend.pubKey({ utxo: seed }),
      mint.plutus({
        script: await this.scriptFor("raffle"),
        redeemer: { data: openRedeemer(seed.input) },
        assets: { [raffleId]: 1n },
      }),
      output({
        address: this.scripts.raffleAddress,
        value: { lovelace: 3_000_000n, [this.scripts.raffleHash + raffleId]: 1n },
        datum: { type: "inline", data: raffleDatumToData(state) },
      }),
      ...authorizationParts(asCredential(params.operator), params.operatorAuthorizer),
      guard.pubKey({ keyHash: params.sponsor }),
    ]);
    return { built, raffleId, prize };
  }

  /**
   * Put `amount` tickets of the raffle's week in an entry box for `player`
   * (spec §4.2b). A plain payment from the wallet: no script runs, so it is
   * cheap and never contends for the raffle state. The box's min ada goes to
   * whoever sweeps it.
   */
  async createEntryBox(params: { raffle: RaffleState; player: string; amount: number }): Promise<BuiltTx> {
    return this.createEntryBoxes({ raffle: params.raffle, boxes: [{ player: params.player, amount: params.amount }] });
  }

  /**
   * Several entry boxes in one payment, e.g. the backend boxing tickets for
   * many players at once. Each box names its player; no signature of the
   * player is needed, since a box only gives tickets to the named player.
   */
  async createEntryBoxes(params: { raffle: RaffleState; boxes: { player: string; amount: number }[] }): Promise<BuiltTx> {
    const { raffle } = params;
    if (params.boxes.length === 0 || params.boxes.some((b) => b.amount <= 0)) throw new Error("Put at least one ticket in each box");
    return this.build(
      params.boxes.map((b) =>
        output({
          address: this.scripts.entryBoxAddress,
          value: { lovelace: 1_500_000n, [this.ticketUnit(raffle.week)]: BigInt(b.amount) },
          datum: { type: "inline", data: entryBoxDatumToData(b.player, raffle.raffleId) },
        }),
      ),
    );
  }

  /** Take an entry box back. Signed by its player (the wallet). */
  async reclaimEntryBox(box: EntryBoxUtxo): Promise<BuiltTx> {
    return this.build([
      spend.plutus({
        utxo: box.utxo,
        script: await this.scriptFor("entryBox"),
        redeemer: { data: reclaimRedeemer() },
      }),
      guard.pubKey({ keyHash: box.player }),
    ]);
  }

  /**
   * Sweep entry boxes into a raffle in one transaction (`EnterBatch`).
   * Boxes that would break a rule (wrong week, the operator's, over the cap)
   * are left out. Anyone can build this; normally the operator does. Each
   * player gets their boxes' ada back in one refund output (the validator
   * requires it, in ascending player order); the wallet pays the fee.
   * `refundAddress` picks the address for a player's key (default: the
   * key's enterprise address; pass the player's own wallet address when
   * known, so their wallet shows the refund). If the transaction does not
   * fit (size or execution budget), it retries with the first half of the
   * boxes, down to one (unless `retry: false`). Returns the boxes it swept.
   */
  async sweep(params: {
    raffle: Raffle;
    boxes: EntryBoxUtxo[];
    now?: number;
    refundAddress?: (keyHash: string) => string | undefined;
    retry?: boolean;
  }): Promise<{ built: BuiltTx; swept: EntryBoxUtxo[] }> {
    const { raffle } = params;
    const now = params.now ?? Date.now();
    const config = await this.config();
    const unit = this.ticketUnit(raffle.week);
    const eligible: EntryBoxUtxo[] = [];
    let entries = raffle.entries;
    for (const box of params.boxes) {
      if (box.raffleId !== raffle.raffleId || credentialIs(config.operator, box.player)) continue;
      const units = box.utxo.output.amount.filter((a) => a.unit !== "lovelace");
      if (units.length !== 1 || units[0]!.unit !== unit || box.tickets <= 0) continue;
      const next = addEntries(entries, [{ player: box.player, tickets: box.tickets }]);
      if ((next.find((e) => e.player === box.player)?.tickets ?? 0) > config.maxTicketsPerPlayer) continue;
      entries = next;
      eligible.push(box);
    }
    if (eligible.length === 0) throw new Error("No entry boxes to sweep");
    const until = Math.min(now + 10 * 60 * 1000, raffle.closeTime - 60 * 1000);
    if (until <= now) throw new Error("This raffle is closed for entries");
    let boxes = eligible;
    for (;;) {
      try {
        return { swept: boxes, built: await this.buildSweep(raffle, boxes, until, params.refundAddress) };
      } catch (e) {
        if (boxes.length <= 1 || params.retry === false) throw e;
        boxes = boxes.slice(0, Math.ceil(boxes.length / 2));
      }
    }
  }

  private async buildSweep(
    raffle: Raffle,
    swept: EntryBoxUtxo[],
    until: number,
    refundAddress?: (keyHash: string) => string | undefined,
  ): Promise<BuiltTx> {
    const entries = addEntries(
      raffle.entries,
      swept.map((b) => ({ player: b.player, tickets: b.tickets })),
    );
    const added = swept.reduce((n, b) => n + b.tickets, 0);
    const state: RaffleState = { ...raffle, entries, total: raffle.total + added };
    const settings = await this.settingsUtxo();
    const raffleScript = await this.scriptFor("raffle");
    const boxScript = await this.scriptFor("entryBox");
    return this.build([
      // The state output first: entry boxes look for it in the outputs.
      output({
        address: this.scripts.raffleAddress,
        value: this.stateValue(raffle, state.entries.length),
        datum: { type: "inline", data: raffleDatumToData(state) },
      }),
      // Then one refund per player, in ascending key order, as the raffle
      // validator walks them.
      ...sweepRefunds(swept).map((r) =>
        output({
          address: refundAddress?.(r.player) ?? serializeAddressObj(pubKeyAddress(r.player), this.networkId),
          value: { lovelace: r.lovelace },
        }),
      ),
      referenceInput({ utxo: settings }),
      spend.plutus({ utxo: raffle.utxo, script: raffleScript, redeemer: { data: enterBatchRedeemer() } }),
      ...swept.map((box) => spend.plutus({ utxo: box.utxo, script: boxScript, redeemer: { data: sweepRedeemer() } })),
      mint.plutus({
        script: await this.scriptFor("tickets"),
        redeemer: { data: burnRedeemer() },
        assets: { [stringToHex(raffle.week)]: -BigInt(added) },
      }),
      validity({ until: slotStart(this.builder, until) }),
    ]);
  }

  /** The state's value after an entry: same tokens, ada topped up for the bigger datum. */
  private stateValue(raffle: Raffle, players: number): Record<string, bigint> {
    const current = raffle.utxo.output.amount;
    const lovelaceNow = BigInt(current.find((a) => a.unit === "lovelace")?.quantity ?? "0");
    const lovelaceMin = 4310n * BigInt(700 + 60 * players);
    return {
      ...Object.fromEntries(current.filter((a) => a.unit !== "lovelace").map((a) => [a.unit, BigInt(a.quantity)])),
      lovelace: lovelaceNow > lovelaceMin ? lovelaceNow : lovelaceMin,
    };
  }

  /** Enter `amount` tickets into a raffle. Signed by the player (the wallet). */
  async enter(params: { raffle: Raffle; player: string; amount: number; now?: number }): Promise<BuiltTx> {
    const { raffle, player, amount } = params;
    const now = params.now ?? Date.now();
    const settings = await this.settingsUtxo();
    const entries = addEntries(raffle.entries, [{ player, tickets: amount }]);
    const next: RaffleState = { ...raffle, entries, total: raffle.total + amount };
    // The datum grows with each new player, so the state may need more ada to
    // stay above the minimum UTxO value. The validator allows adding ada.
    const current = raffle.utxo.output.amount;
    const lovelaceNow = BigInt(current.find((a) => a.unit === "lovelace")?.quantity ?? "0");
    const lovelaceMin = 4310n * BigInt(700 + 60 * entries.length);
    const value = [
      { unit: "lovelace", quantity: (lovelaceNow > lovelaceMin ? lovelaceNow : lovelaceMin).toString() },
      ...current.filter((a) => a.unit !== "lovelace"),
    ];
    // Valid until well before close: the validator needs the whole range
    // before `close_time`.
    const until = Math.min(now + 10 * 60 * 1000, raffle.closeTime - 60 * 1000);
    if (until <= now) throw new Error("This raffle is closed for entries");
    return this.build([
      referenceInput({ utxo: settings }),
      spend.plutus({
        utxo: raffle.utxo,
        script: await this.scriptFor("raffle"),
        redeemer: { data: enterRedeemer(player, amount) },
      }),
      mint.plutus({
        script: await this.scriptFor("tickets"),
        redeemer: { data: burnRedeemer() },
        assets: { [stringToHex(raffle.week)]: -BigInt(amount) },
      }),
      output({
        address: this.scripts.raffleAddress,
        value,
        datum: { type: "inline", data: raffleDatumToData(next) },
      }),
      guard.pubKey({ keyHash: player }),
      validity({ until: slotStart(this.builder, until) }),
    ]);
  }

  /**
   * The sponsor reveals its secret on-chain (spec §4.3), after close and
   * before the reveal deadline. The wallet must be the sponsor (the prize's
   * `locker` key). The sponsor goes first, before the operator's secret is
   * known, so it can't withhold depending on who wins.
   */
  async revealSponsor(params: { raffle: Raffle; sponsorSecretHex: string; now?: number }): Promise<BuiltTx> {
    const { raffle, sponsorSecretHex } = params;
    const now = params.now ?? Date.now();
    if (raffle.prize.locker.kind !== "key") throw new Error("Script sponsors must add their own authorisation");
    if (commitmentOf(sponsorSecretHex) !== raffle.sponsorCommitment) throw new Error("That is not the committed sponsor secret");
    if (raffle.sponsorReveal !== null) throw new Error("The sponsor has already revealed");
    if (now <= raffle.closeTime + 2000) throw new Error("The raffle has not closed yet");
    const until = Math.min(now + 10 * 60 * 1000, raffle.revealDeadline - 60 * 1000);
    if (until <= now) throw new Error("The reveal deadline has passed");
    const next: RaffleState = { ...raffle, sponsorReveal: sponsorSecretHex };
    return this.build([
      spend.plutus({
        utxo: raffle.utxo,
        script: await this.scriptFor("raffle"),
        redeemer: { data: revealRedeemer(sponsorSecretHex) },
      }),
      output({
        address: raffle.utxo.output.address,
        value: Object.fromEntries(raffle.utxo.output.amount.map((a) => [a.unit, BigInt(a.quantity)])),
        datum: { type: "inline", data: raffleDatumToData(next) },
      }),
      guard.pubKey({ keyHash: raffle.prize.locker.hash }),
      validity({ from: slotStart(this.builder, afterClose(now, raffle.closeTime)), until: slotStart(this.builder, until) }),
    ]);
  }

  /**
   * Draw a raffle: reveal the operator's secret, burn the thread NFT, and
   * claim the prize from ContractsLibrary vesting (`claimParts`) with the
   * raffle's withdraw-0 as the authorizer, paying the winner. The sponsor's
   * secret is read from the datum, so the sponsor must have revealed first
   * (`revealSponsor`). Returns the winner's key hash.
   */
  async draw(params: {
    raffle: Raffle;
    secretHex: string;
    /**
     * Optional and only checked: the sponsor's secret now comes from the
     * datum (`sponsorReveal`). If given, it must match.
     */
    sponsorSecretHex?: string;
    winnerAddress: (keyHash: string) => string;
    now?: number;
  }): Promise<{ built: BuiltTx; winner: string }> {
    const { raffle, secretHex } = params;
    const now = params.now ?? Date.now();
    if (now <= raffle.closeTime + 2000) throw new Error("The raffle has not closed yet");
    const sponsorSecretHex = raffle.sponsorReveal;
    if (sponsorSecretHex === null) throw new Error("The sponsor has not revealed its secret yet (revealSponsor)");
    if (params.sponsorSecretHex !== undefined && params.sponsorSecretHex !== sponsorSecretHex) {
      throw new Error("The sponsor secret given does not match the one revealed on-chain");
    }
    const winner = winnerOf(secretHex, sponsorSecretHex, raffle.entries, raffle.total);
    const prizeUtxo = await this.prizeUtxo(raffle);
    const built = await this.build([
      spend.plutus({
        utxo: raffle.utxo,
        script: await this.scriptFor("raffle"),
        redeemer: { data: settleRedeemer() },
      }),
      ...claimParts({
        vestingUtxo: prizeUtxo,
        datum: raffle.prize,
        validFrom: slotStart(this.builder, afterClose(now, raffle.closeTime)),
        authorizer: await (async () => {
          const ref = await this.refUtxo("raffle");
          return ref
            ? { reference: ref, redeemer: drawRedeemer(secretHex) }
            : { scriptCbor: this.scripts.raffle.code, redeemer: drawRedeemer(secretHex) };
        })(),
      }),
      mint.plutus({
        script: await this.scriptFor("raffle"),
        redeemer: { data: closeThreadRedeemer() },
        assets: { [raffle.raffleId]: -1n },
      }),
      output({
        address: params.winnerAddress(winner),
        value: prizeUtxo.output.amount,
      }),
    ]);
    return { built, winner };
  }

  /** Void a raffle that can't be drawn (spec §4.4), authorised by the operator. */
  async voidRaffle(params: {
    raffle: Raffle;
    operator: Authority;
    operatorAuthorizer?: ScriptAuthorizer;
    now?: number;
  }): Promise<BuiltTx> {
    const now = params.now ?? Date.now();
    const settings = await this.settingsUtxo();
    return this.build([
      referenceInput({ utxo: settings }),
      spend.plutus({
        utxo: params.raffle.utxo,
        script: await this.scriptFor("raffle"),
        redeemer: { data: settleRedeemer() },
      }),
      withdrawal.plutus({
        script: await this.scriptFor("raffle"),
        redeemer: { data: voidRedeemer() },
        amount: 0n,
      }),
      mint.plutus({
        script: await this.scriptFor("raffle"),
        redeemer: { data: closeThreadRedeemer() },
        assets: { [params.raffle.raffleId]: -1n },
      }),
      ...authorizationParts(asCredential(params.operator), params.operatorAuthorizer),
      // Void needs the range after close (no entries) or after the reveal
      // deadline (entries but no draw).
      validity({
        from: slotStart(
          this.builder,
          afterClose(now, params.raffle.total === 0 ? params.raffle.closeTime : params.raffle.revealDeadline),
        ),
      }),
    ]);
  }
}

function vestingFromCbor(datumCbor: string): VestingDatum {
  return vestingFrom(deserializeDatum<J>(datumCbor));
}

export { settingsDatumToData };
