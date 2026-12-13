import { describe, expect, it } from "vitest";

import { serializeData } from "@meshsdk/core";

import {
  addEntries,
  asCredential,
  commitmentOf,
  configToData,
  credentialIs,
  deriveScripts,
  hasBundledBlueprint,
  oddsOf,
  serialiseEntries,
  sweepRefunds,
  weekLabel,
  winnerOf,
} from "./contract.js";

const alice = "a11ce0000000000000000000000000000000000000000000000000e4";
const bob = "b0b000000000000000000000000000000000000000000000000000e5";

describe("draw helpers", () => {
  it("keeps entries sorted by player key, one per player, like the validator", () => {
    const op = "0b0000000000000000000000000000000000000000000000000000e1";
    expect(
      addEntries(
        [{ player: bob, tickets: 5 }],
        [
          { player: alice, tickets: 10 },
          { player: bob, tickets: 2 },
          { player: op, tickets: 1 },
          { player: alice, tickets: 3 },
        ],
      ),
    ).toEqual([
      { player: op, tickets: 1 },
      { player: alice, tickets: 13 },
      { player: bob, tickets: 7 },
    ]);
  });

  it("serialises entries exactly as Plutus serialiseData does", () => {
    // The same bytes are asserted on-chain in on-chain/lib/la_vuelta/draw.ak
    // (`entries_serialise_like_off_chain`), so the off-chain winner matches.
    expect(
      serialiseEntries([
        { player: alice, tickets: 30 },
        { player: bob, tickets: 20 },
      ]),
    ).toBe("a2581c" + alice + "181e581c" + bob + "14");
  });

  it("always picks an entrant, with odds proportional to tickets", () => {
    const entries = [
      { player: alice, tickets: 30 },
      { player: bob, tickets: 10 },
    ];
    let aliceWins = 0;
    for (let i = 0; i < 2000; i++) {
      const w = winnerOf(i.toString(16).padStart(8, "0"), "aa", entries, 40);
      expect([alice, bob]).toContain(w);
      if (w === alice) aliceWins++;
    }
    // 75% expected; allow generous slack for a hash-based sample.
    expect(aliceWins / 2000).toBeGreaterThan(0.7);
    expect(aliceWins / 2000).toBeLessThan(0.8);
  });

  it("commits with blake2b-256", () => {
    expect(commitmentOf("")).toHaveLength(64);
  });

  it("reports odds", () => {
    const raffle = {
      entries: [
        { player: alice, tickets: 30 },
        { player: bob, tickets: 20 },
      ],
      total: 50,
    } as any;
    expect(oddsOf(raffle, alice)).toBeCloseTo(0.6);
    expect(oddsOf(raffle, "00")).toBe(0);
  });

  it("labels ISO weeks", () => {
    expect(weekLabel(new Date("2026-12-10T12:00:00Z"))).toBe("2026-W50");
    expect(weekLabel(new Date("2027-01-01T12:00:00Z"))).toBe("2026-W53");
  });
});

describe("sweep refunds", () => {
  const box = (player: string, lovelace: number) =>
    ({ player, raffleId: "f1", tickets: 1, utxo: { output: { amount: [{ unit: "lovelace", quantity: String(lovelace) }] } } }) as any;

  it("owes each player their boxes' ada, one refund per player, in key order", () => {
    expect(sweepRefunds([box(bob, 1_500_000), box(alice, 1_500_000), box(bob, 2_000_000)])).toEqual([
      { player: alice, lovelace: 1_500_000n },
      { player: bob, lovelace: 3_500_000n },
    ]);
  });
});

describe("config datum", () => {
  const op = "0b0000000000000000000000000000000000000000000000000000e1";

  it("encodes the roles as ContractsLibrary credentials (key = Constr 0, script = Constr 1)", () => {
    // Constr 0 [Constr 0 [Constr 0 [issuer], Constr 1 [operator], 50]]
    expect(
      serializeData(configToData({ ticketIssuer: alice, operator: { kind: "script", hash: op }, maxTicketsPerPlayer: 50 })),
    ).toBe("d8799fd8799fd8799f581c" + alice + "ffd87a9f581c" + op + "ff1832ffff");
  });

  it("treats a bare key hash as a key credential", () => {
    expect(asCredential(alice)).toEqual({ kind: "key", hash: alice });
    expect(credentialIs({ kind: "key", hash: alice }, alice)).toBe(true);
    expect(credentialIs({ kind: "script", hash: alice }, alice)).toBe(false);
  });
});

describe.skipIf(!hasBundledBlueprint())("scripts", () => {
  it("derives test-network addresses for a deployment", () => {
    const scripts = deriveScripts({
      settingsSeed: { txHash: "11".repeat(32), outputIndex: 0 },
      admin: alice,
      applyDelay: 60_000,
    });
    expect(scripts.raffleAddress).toMatch(/^addr_test1/);
    expect(scripts.settingsAddress).toMatch(/^addr_test1/);
    expect(scripts.raffleRewardAddress).toMatch(/^stake_test1/);
    // The prize lock is ContractsLibrary's linear vesting, unchanged.
    expect(scripts.vestingHash).toBe("22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1");
  });
});
