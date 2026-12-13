import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { inspect } from "node:util";

import { config as loadDotenv } from "dotenv";
import { deserializeAddress, MeshWallet, pubKeyAddress, serializeAddressObj, stringToHex, YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { commitmentOf, Deployment, hasBundledBlueprint, LaVuelta, weekLabel } from "./contract.js";
import { resolveNetwork } from "./node.js";

// Measures how many entry boxes one sweep can take, with the scripts attached
// inline and with reference scripts, on a local Yaci devnet. Slow and only
// informative, so it runs only with LA_VUELTA_MEASURE=1 (and a devnet up).
// Results feed the "Measured limits" section of SECURITY.md.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const enabled = (process.env.LA_VUELTA_MEASURE ?? "").trim() === "1";
const canRun = enabled && indexerUrl !== "" && hasBundledBlueprint();

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function confirmed(provider: YaciProvider, txHash: string): Promise<void> {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await provider.fetchUTxOs(txHash)).length > 0) return;
    } catch {
      // not indexed yet
    }
    await wait(1000);
  }
  throw new Error(`tx ${txHash} not confirmed`);
}

async function freshWallet(provider: YaciProvider, ada: string) {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  await provider.addressTopup(address, "10");
  await provider.addressTopup(address, ada);
  for (let i = 0; i < 60 && (await provider.fetchAddressUTxOs(address)).length < 2; i++) await wait(1000);
  return { wallet, address, key: deserializeAddress(address).pubKeyHash, words };
}

(canRun ? describe : describe.skip)("entry box sweep limits on a Yaci devnet", () => {
  it("finds the largest sweep, inline and with reference scripts", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const backend = await freshWallet(provider, "20000");
    const sponsor = await freshWallet(provider, "10");
    const player = await freshWallet(provider, "50");
    const network = await resolveNetwork(
      { network: "preprod", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: backend.words },
      provider,
    );
    const [seed] = await provider.fetchAddressUTxOs(backend.address);
    const deployment: Deployment = {
      settingsSeed: { txHash: seed!.input.txHash, outputIndex: seed!.input.outputIndex },
      admin: backend.key,
      applyDelay: 60_000,
    };
    const op = new LaVuelta({ provider, network, wallet: backend.wallet, deployment });
    const send = async (built: { sign: (o?: any) => Promise<unknown>; submit: () => Promise<unknown>; txHash: string }, signers?: any[]) => {
      await built.sign(signers ? { signers } : undefined);
      await built.submit();
      await confirmed(provider, built.txHash);
    };

    await send(await op.deploy({ ticketIssuer: backend.key, operator: backend.key, maxTicketsPerPlayer: 50 }));
    const week = weekLabel();
    await send(await op.issueTickets({ issuer: backend.key, playerAddress: backend.address, week, amount: 9000 }));
    await send(await op.issueTickets({ issuer: backend.key, playerAddress: player.address, week, amount: 10 }));
    const secretHex = stringToHex("measure " + Date.now());
    const sponsorSecretHex = stringToHex("sponsor " + Date.now());
    const opened = await op.openRaffle({
      operator: backend.key,
      sponsor: sponsor.key,
      sponsorCommitment: commitmentOf(sponsorSecretHex),
      label: "measure",
      week,
      // Close soon: the builders' validity range ends a minute before close,
      // and the devnet's time horizon is short (a later bound is refused as
      // PastHorizon).
      closeTime: Date.now() + 230_000,
      revealDeadline: Date.now() + 600_000,
      secretHex,
      prizeLovelace: 10_000_000n,
    });
    await send(opened.built, [backend.wallet, sponsor.wallet]);

    // 560 boxes for distinct made-up players, 10 tickets each.
    let raffle = await op.raffle(opened.raffleId);
    for (let batch = 0; batch < 8; batch++) {
      const boxes = Array.from({ length: 70 }, () => ({ player: randomBytes(28).toString("hex"), amount: 10 }));
      await send(await op.createEntryBoxes({ raffle, boxes }));
    }
    let boxes = await op.entryBoxes(opened.raffleId);
    expect(boxes.length).toBe(560);

    const limit = 16384;
    const results: string[] = [];
    const probe = async (label: string, sizes: number[]) => {
      let best = 0;
      for (const b of sizes) {
        try {
          const { built } = await op.sweep({ raffle, boxes: boxes.slice(0, b), retry: false });
          const bytes = String(built.tx).length / 2;
          const ex = built.exUnits as any;
          results.push(`${label}, ${raffle.entries.length} players already in, ${b} boxes: ${bytes} bytes, mem ${Number(ex.mem)}, steps ${Number(ex.steps)}, fee ${Number(built.fee) / 1e6} ada`);
          if (bytes > limit) break;
          best = b;
        } catch (e) {
          results.push(`${label}, ${raffle.entries.length} players already in, ${b} boxes: fails (${String((e as Error).message).slice(0, 160)})`);
          break;
        }
      }
      return best;
    };

    const sizes = [10, 20, 40, 60, 65, 70, 75, 80];
    await probe("inline scripts", sizes);
    const refs = await op.deployReferenceScripts();
    await send(refs.built);
    deployment.refScripts = refs.refScripts;
    const best = await probe("reference scripts", sizes);

    console.log("[la-vuelta] sweep limits so far:\n" + results.map((r) => "  " + r).join("\n"));

    // Sweep for real (the largest batch the ledger takes), then probe again
    // with those players in.
    let real = best;
    for (; real > 0; real -= 5) {
      try {
        const swept = await op.sweep({ raffle, boxes: boxes.slice(0, real), retry: false });
        await send(swept.built);
        results.push(`reference scripts: the ledger accepted a real sweep of ${real} boxes`);
        break;
      } catch (e) {
        const err = e as any;
        const why = inspect(err, { depth: 6 }).replace(/\s+/g, " ");
        const at = why.lastIndexOf("cause");
        results.push(`reference scripts: the ledger refused a real sweep of ${real} boxes (${why.slice(at, at + 1500)})`);
        if (real < best) break;
      }
    }
    const best2 = real;
    for (let i = 0; i < 30; i++) {
      raffle = await op.raffle(opened.raffleId);
      if (raffle.entries.length === best2) break;
      await wait(1000);
    }
    boxes = await op.entryBoxes(opened.raffleId);
    await probe("reference scripts", [5, 40, 60, 70]);

    // Fill the raffle with sweeps of 60 until one fails, to find the most
    // players a raffle can hold, then measure a single Enter and the Draw.
    const refresh = async (players: number) => {
      for (let i = 0; i < 30; i++) {
        raffle = await op.raffle(opened.raffleId);
        if (raffle.entries.length >= players) return;
        await wait(1000);
      }
    };
    for (;;) {
      boxes = await op.entryBoxes(opened.raffleId);
      if (boxes.length === 0) break;
      const before = raffle.entries.length;
      try {
        const swept = await op.sweep({ raffle, boxes: boxes.slice(0, 60), retry: false });
        const bytes = String(swept.built.tx).length / 2;
        const ex = swept.built.exUnits as any;
        await send(swept.built);
        results.push(`fill: swept ${swept.swept.length} boxes onto ${before} players: ${bytes} bytes, mem ${Number(ex.mem)}`);
        await refresh(before + swept.swept.length);
      } catch (e) {
        results.push(`fill: a sweep of 60 onto ${before} players fails (${String((e as Error).message).slice(0, 160)})`);
        // Try smaller batches until nothing fits.
        let n = 30;
        for (; n >= 1; n = Math.floor(n / 2)) {
          try {
            const swept = await op.sweep({ raffle, boxes: boxes.slice(0, n), retry: false });
            const bytes = String(swept.built.tx).length / 2;
            await send(swept.built);
            results.push(`fill: swept ${n} boxes onto ${before} players: ${bytes} bytes`);
            await refresh(before + n);
            break;
          } catch (e2) {
            results.push(`fill: a sweep of ${n} onto ${before} players fails (${String((e2 as Error).message).slice(0, 120)})`);
          }
        }
        if (n < 1) break;
      }
    }
    results.push(`fill: the raffle holds ${raffle.entries.length} players`);
    try {
      const enter = await new LaVuelta({ provider, network, wallet: player.wallet, deployment }).enter({ raffle, player: player.key, amount: 10 });
      results.push(`single Enter onto ${raffle.entries.length} players: ${String(enter.tx).length / 2} bytes, mem ${Number((enter.exUnits as any).mem)}`);
    } catch (e) {
      results.push(`single Enter onto ${raffle.entries.length} players fails (${String((e as Error).message).slice(0, 160)})`);
    }

    // Close, reveal, draw.
    while (Date.now() < raffle.closeTime + 5_000) await wait(2000);
    raffle = await op.raffle(opened.raffleId);
    const reveal = await new LaVuelta({ provider, network, wallet: sponsor.wallet, deployment }).revealSponsor({ raffle, sponsorSecretHex });
    results.push(`reveal with ${raffle.entries.length} players: ${String(reveal.tx).length / 2} bytes, mem ${Number((reveal.exUnits as any).mem)}, fee ${Number(reveal.fee) / 1e6} ada`);
    await send(reveal, [sponsor.wallet]);
    for (let i = 0; i < 30 && raffle.sponsorReveal === null; i++) {
      await wait(1000);
      raffle = await op.raffle(opened.raffleId);
    }
    const drawn = await op.draw({ raffle, secretHex, winnerAddress: (k) => serializeAddressObj(pubKeyAddress(k), 0) });
    results.push(`draw with ${raffle.entries.length} players: ${String(drawn.built.tx).length / 2} bytes, mem ${Number((drawn.built.exUnits as any).mem)}, steps ${Number((drawn.built.exUnits as any).steps)}, fee ${Number(drawn.built.fee) / 1e6} ada`);
    await send(drawn.built);
    results.push("draw accepted by the ledger");

    console.log("[la-vuelta] sweep limits:\n" + results.map((r) => "  " + r).join("\n"));
  }, 900_000);
});
