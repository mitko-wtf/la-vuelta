import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { deserializeAddress, MeshWallet, stringToHex, YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { commitmentOf, Deployment, hasBundledBlueprint, LaVuelta, weekLabel } from "./contract.js";
import { resolveNetwork } from "./node.js";

// End-to-end test of a whole La Vuelta week on a local Yaci devnet:
// deploy settings, issue tickets to two players, open a raffle with a locked
// prize, let both players enter (and check the cap stops a third entry),
// sweep entry boxes (and check each player got their box's ada back), then
// draw after close and check the winner was paid. Runs only when a devnet is
// up (INDEXER_URL) and the blueprint is bundled; otherwise it skips.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("La Vuelta on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error("Devnet is live but no bundled blueprint — build the on-chain component first.");
    });
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, tries = 60, ms = 1000): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(ms);
  }
  throw new Error("timed out waiting for the devnet to reach the expected state");
}

async function confirmed(provider: YaciProvider, txHash: string, tries = 60, ms = 1000): Promise<void> {
  for (let i = 0; i < tries; i++) {
    try {
      if ((await provider.fetchUTxOs(txHash)).length > 0) return;
    } catch {
      // not indexed yet
    }
    await wait(ms);
  }
  throw new Error(`tx ${txHash} was not confirmed on the devnet in time`);
}

async function freshWallet(provider: YaciProvider, ada: string) {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  await provider.addressTopup(address, "10"); // collateral
  await provider.addressTopup(address, ada);
  await poll(() => provider.fetchAddressUTxOs(address), (u) => u.length >= 2);
  return { wallet, address, key: deserializeAddress(address).pubKeyHash, words };
}

(canRun ? describe : describe.skip)("La Vuelta on a Yaci devnet", () => {
  it("runs a full week: deploy, tickets, raffle, entries, draw", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const backend = await freshWallet(provider, "10000");
    const alice = await freshWallet(provider, "100");
    const bob = await freshWallet(provider, "100");
    // A separate sponsor, who co-signs the raffle opening with its own
    // commitment and reveals its secret only after close.
    const sponsor = await freshWallet(provider, "10");

    const network = await resolveNetwork(
      {
        network: "preprod",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: backend.words,
      },
      provider,
    );

    const [seed] = await provider.fetchAddressUTxOs(backend.address);
    const deployment: Deployment = {
      settingsSeed: { txHash: seed!.input.txHash, outputIndex: seed!.input.outputIndex },
      admin: backend.key,
      applyDelay: 60_000,
    };
    // Fees and sizes of each kind of transaction, printed at the end.
    const measured: Record<string, string> = {};
    const measure = (name: string, built: { fee: unknown; tx: unknown; exUnits?: unknown }) => {
      measured[name] = `fee ${Number(built.fee) / 1e6} ada, ${String(built.tx).length / 2} bytes, ex ${JSON.stringify(built.exUnits, (_, v) => (typeof v === "bigint" ? Number(v) : v))}`;
    };
    const as = (wallet: MeshWallet) => new LaVuelta({ provider, network, wallet, deployment });
    const operator = as(backend.wallet);

    // Deploy: launch settings (ContractsLibrary) and register the raffle's
    // withdraw-0 credential.
    const deploy = await operator.deploy({
      ticketIssuer: backend.key,
      operator: backend.key,
      maxTicketsPerPlayer: 50,
    });
    await deploy.sign();
    await deploy.submit();
    await confirmed(provider, deploy.txHash);

    // Publish the raffle, tickets and entry_box scripts as reference scripts,
    // so later transactions don't carry them.
    const refs = await operator.deployReferenceScripts();
    await refs.built.sign();
    await refs.built.submit();
    await confirmed(provider, refs.built.txHash);
    deployment.refScripts = refs.refScripts;

    // Tickets for this week.
    const week = weekLabel();
    for (const [player, amount] of [
      [alice, 60],
      [bob, 30],
    ] as const) {
      const issue = await operator.issueTickets({
        issuer: backend.key,
        playerAddress: player.address,
        week,
        amount,
      });
      await issue.sign();
      await issue.submit();
      await confirmed(provider, issue.txHash);
    }

    // Open a raffle with a 50 ada prize, closing in about a minute.
    const secretHex = stringToHex("integration secret " + Date.now());
    const sponsorSecretHex = stringToHex("sponsor secret " + Date.now());
    const closeTime = Date.now() + 75_000;
    const opened = await operator.openRaffle({
      operator: backend.key,
      sponsor: sponsor.key,
      sponsorCommitment: commitmentOf(sponsorSecretHex),
      label: "Noche de vermut para 6",
      week,
      closeTime,
      revealDeadline: closeTime + 120_000,
      secretHex,
      prizeLovelace: 50_000_000n,
    });
    await opened.built.sign({ signers: [backend.wallet, sponsor.wallet] });
    await opened.built.submit();
    await confirmed(provider, opened.built.txHash);

    // Alice enters 20 directly (single Enter).
    {
      const raffle = await operator.raffle(opened.raffleId);
      const enter = await as(alice.wallet).enter({ raffle, player: alice.key, amount: 20 });
      measure("enter (single)", enter);
      await enter.sign();
      await enter.submit();
      await confirmed(provider, enter.txHash);
    }

    // Entry boxes: Alice puts 10 in a box, Bob 20 in one box and 5 in another.
    let raffle = await operator.raffle(opened.raffleId);
    const boxTxs: string[] = [];
    for (const [player, amount] of [
      [alice, 10],
      [bob, 20],
      [bob, 5],
    ] as const) {
      const box = await as(player.wallet).createEntryBox({ raffle, player: player.key, amount });
      measure("create entry box", box);
      await box.sign();
      await box.submit();
      await confirmed(provider, box.txHash);
      boxTxs.push(box.txHash);
    }

    // Bob takes his 5-ticket box back.
    let boxes = await poll(() => operator.entryBoxes(opened.raffleId), (b) => b.length === 3);
    const bobsSmallBox = boxes.find((b) => b.player === bob.key && b.tickets === 5)!;
    const reclaim = await as(bob.wallet).reclaimEntryBox(bobsSmallBox);
    measure("reclaim entry box", reclaim);
    await reclaim.sign();
    await reclaim.submit();
    await confirmed(provider, reclaim.txHash);

    // The operator sweeps the two remaining boxes in one transaction, and
    // pays each player their box's ada back (the validator requires it).
    boxes = await poll(() => operator.entryBoxes(opened.raffleId), (b) => b.length === 2);
    raffle = await operator.raffle(opened.raffleId);
    const playerAddress: Record<string, string> = { [alice.key]: alice.address, [bob.key]: bob.address };
    const boxAda = (key: string) =>
      boxes
        .filter((b) => b.player === key)
        .reduce((n, b) => n + BigInt(b.utxo.output.amount.find((a) => a.unit === "lovelace")!.quantity), 0n);
    const swept = await operator.sweep({ raffle, boxes, refundAddress: (key) => playerAddress[key] });
    measure(`sweep (${swept.swept.length} boxes)`, swept.built);
    expect(swept.swept).toHaveLength(2);
    await swept.built.sign();
    await swept.built.submit();
    await confirmed(provider, swept.built.txHash);
    const sweepOutputs = await provider.fetchUTxOs(swept.built.txHash);
    for (const player of [alice, bob]) {
      const refunded = sweepOutputs
        .filter((u) => u.output.address === player.address)
        .reduce((n, u) => n + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"), 0n);
      expect(refunded).toBe(boxAda(player.key));
    }

    raffle = await poll(() => operator.raffle(opened.raffleId), (r) => r.total === 50);
    // Entries are kept sorted by player key, one per player.
    expect(raffle.entries).toEqual(
      [
        { player: alice.key, tickets: 30 },
        { player: bob.key, tickets: 20 },
      ].sort((a, b) => (a.player < b.player ? -1 : 1)),
    );
    expect(await operator.entryBoxes(opened.raffleId)).toHaveLength(0);

    // The cap holds on-chain: Alice has 30 in, another 25 would make 55 > 50.
    await expect(
      as(alice.wallet).enter({ raffle, player: alice.key, amount: 25 }),
    ).rejects.toThrow();

    // After close the sponsor reveals its secret on-chain, first.
    await poll(async () => Date.now(), (t) => t > closeTime + 5_000, 120, 1000);
    raffle = await operator.raffle(opened.raffleId);
    const reveal = await as(sponsor.wallet).revealSponsor({ raffle, sponsorSecretHex });
    measure("sponsor reveal", reveal);
    await reveal.sign();
    await reveal.submit();
    await confirmed(provider, reveal.txHash);
    raffle = await poll(
      () => operator.raffle(opened.raffleId),
      (r) => r.sponsorReveal !== null,
    );
    expect(raffle.sponsorReveal).toBe(sponsorSecretHex);

    // Then the operator draws.
    const addressOf: Record<string, string> = { [alice.key]: alice.address, [bob.key]: bob.address };
    const drawn = await operator.draw({
      raffle,
      secretHex,
      winnerAddress: (key) => addressOf[key]!,
    });
    measure("draw", drawn.built);
    await drawn.built.sign();
    await drawn.built.submit();
    await confirmed(provider, drawn.built.txHash);

    expect([alice.key, bob.key]).toContain(drawn.winner);
    const paid = (await provider.fetchUTxOs(drawn.built.txHash)).filter(
      (u) => u.output.address === addressOf[drawn.winner],
    );
    const lovelace = paid.reduce(
      (sum, u) => sum + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"),
      0n,
    );
    expect(lovelace).toBeGreaterThanOrEqual(50_000_000n);
    // The raffle is settled: its state UTxO is gone.
    expect((await operator.raffles()).find((r) => r.raffleId === opened.raffleId)).toBeUndefined();
    measure("open (with prize lock)", opened.built);
    console.log("[la-vuelta] measured on the devnet (reference scripts):\n" + Object.entries(measured).map(([k, v]) => `  ${k}: ${v}`).join("\n"));
  }, 600_000);
});
