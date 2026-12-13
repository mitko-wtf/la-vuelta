# La Vuelta protocol specification

> Status: draft for the Cardano DevX Hackathon 2026. This document defines what the contracts do. The on-chain code (`on-chain/`) and transaction builders (`off-chain/`) are correct insofar as they match it.

## 1. Summary

La Vuelta is a neighbourhood passport game. Players earn **tickets** at participating shops. **Sponsors** lock prizes on-chain. Each **raffle** collects tickets from players until it closes, then a **commit-reveal draw** picks a winner, and the contract pays the prize straight to that winner.

Two contracts of our own, plus two from ContractsLibrary used unchanged:

| Component | Source | Role |
|---|---|---|
| `settings` | ContractsLibrary `settings_typed` (used as is) | One shared configuration UTxO: ticket issuer credential, operator credential, ticket cap per player per raffle. |
| `vesting` | ContractsLibrary linear vesting (used as is) | Holds each sponsor's prize. The beneficiary is the raffle script, and the sponsor can recover the prize if the raffle is never drawn. |
| `tickets` | ours | Minting policy for tickets. Only the issuer can create them, and anyone can burn their own. |
| `raffle` | ours | One state UTxO per raffle: entries, close time, commitment. Validates entering, drawing and voiding, and authorises the prize claim. |
| `entry_box` | ours | Holds one player's tickets for one raffle until they are swept into it in a batch, or reclaimed. Parameterised by the raffle hash. |

## 2. Roles

- **Player.** Holds tickets in their own wallet and enters them into raffles. Identified by a verification key hash.
- **Ticket issuer.** Mints tickets after a shop confirms a scan or a purchase. Today the La Vuelta backend key. Anti-cheat rules (location, cashier confirmation, one free ticket per shop per day) are enforced off-chain before the issuer signs.
- **Operator.** Opens raffles, publishes the commitment, reveals the secret at draw time and voids raffles that can't be drawn. Today the same backend key.

The ticket issuer, the operator and the sponsor are ContractsLibrary pluggable-authorization **credentials**, checked with `authorization.is_authorized`: a `VerificationKey` credential is satisfied by a signature, a `Script` credential by running that script as a withdraw-0 in the same transaction. So any of them can be a multisig or a DAO without changing our validators; for the issuer and the operator it is a settings update. A script authorizer must itself check what it approves: one withdraw-0 satisfies every check for that credential in the transaction (see the library's caution).
- **Sponsor.** Locks a prize in a vesting UTxO whose beneficiary is the raffle script, and can recover it after `recovery_time` if no draw happened.
- **Applier / proposer.** The settings roles from ContractsLibrary. Configuration changes go through the settings propose and delayed-apply flow.

## 3. State

### 3.1 Settings value

The settings UTxO's `current` field holds:

```
SettingsValue { config: Config }
Config {
  ticket_issuer: Credential,     // VerificationKey(hash) or Script(hash)
  operator: Credential,
  max_tickets_per_player: Int,   // per raffle, 50 at launch
}
```

The settings UTxO is a ContractsLibrary `settings_typed` instance (NFT name `settings`). `SettingsValue` is a single-field constructor, which is exactly the shape `settings_typed` admits. Our validators read it as a reference input through the library's `get_settings_datum`, with the settings policy passed as a validator parameter. A positive cap is checked off-chain before launch.

### 3.2 Tickets

Native assets under the `tickets` policy. The asset name is the **week label** (for example `2026-W50`). A raffle only accepts tickets of its own week, so unused tickets stop being useful when the week ends.

### 3.3 Raffle state UTxO

Lives at the raffle script address and holds exactly one **raffle thread NFT** under the raffle policy. Its inline datum:

| Field | Meaning |
|---|---|
| `raffle_id` | Asset name of the thread NFT. Unique per raffle (derived from a spent seed input). |
| `label` | Short human label shown in apps, e.g. "Noche de vermut para 6". Not used in validation. |
| `week` | Ticket asset name this raffle accepts. |
| `close_time` | POSIX ms. Entries must be fully before it, draws fully after it. |
| `reveal_deadline` | POSIX ms, after `close_time`. If no draw by then, the operator may void. |
| `commitment` | Operator's `blake2b_256(secret)`, published before any entry. |
| `sponsor_commitment` | Sponsor's `blake2b_256(sponsor_secret)`. The sponsor signs the opening, so the operator can't pick it. |
| `prize` | The exact `VestingDatum` of the prize UTxO this raffle pays out. |
| `entries` | List of `(player, tickets)`, one pair per player, sorted by player key (ascending bytes). Sorting lets a batch be merged in one pass. |
| `total` | Sum of all tickets entered. |
| `sponsor_reveal` | `None` until the sponsor publishes its secret after close (§4.3), then `Some(sponsor_secret)`. |

## 4. Transactions

### 4.1 Open a raffle

Mints one thread NFT, creates the raffle state UTxO and locks the sponsor's prize, all in one transaction.

Requires:
- the operator (from settings) authorises the transaction (`is_authorized`);
- exactly one token minted under the raffle policy, named `blake2b_256(serialise(seed))`, where `seed` is the output reference named in the `Open { seed }` redeemer and must be spent by the transaction;
- one output at the raffle address holding that NFT, with `entries = []`, `total = 0`, `sponsor_reveal = None`, a 32-byte `commitment`, a 32-byte `sponsor_commitment` different from it, and `close_time < reveal_deadline`;
- the sponsor (the prize's `locker` credential) authorises the transaction, and is not the operator's credential;
- the state output holds only ada and the thread NFT, and has no reference script;
- the `prize` is payable by this raffle: `beneficiary = Script(raffle)`, `start_time < end_time`, `end_time <= close_time` (fully vested by the draw), `recovery_time > reveal_deadline` (the sponsor can't take it back while a draw is still allowed), and a well-formed `vesting` bundle (ascending, no asset twice, no negative total; otherwise vesting refuses `Claim` but still allows `Cancel`);
- an output at the vesting script with an inline datum equal to `prize` and at least the assets the datum promises (the prize is really locked when players start entering).

### 4.2 Enter

A player burns `n > 0` tickets of the raffle's week and adds them to their entry.

Requires:
- exactly one raffle input in the transaction, holding its thread NFT, and no other script input (so the ticket burn can't be counted by a second validator that reads the same burn, such as another raffle deployment sharing the ticket policy);
- validity range entirely before `close_time`;
- the player signs, and the player's key credential is not the operator's credential;
- the transaction burns exactly `n` tickets of `week` and no other ticket names, and mints nothing under the raffle policy;
- the player's new count `old + n <= max_tickets_per_player`;
- one continuation at the same address with the same non-ada value and at least the same ada, no reference script, and a datum equal to the old one except `entries` (player's count updated, or inserted in key order) and `total + n`.

### 4.2b Entry boxes and batched entry

Entering one by one makes every player contend for the same state UTxO and rewrites the whole datum each time. Entry boxes let many players enter in one transaction.

**Create a box.** A plain payment, no script runs: the player sends their tickets of the raffle's week, plus min ada, to the `entry_box` address with an inline datum `EntryBox { player, raffle_id }`. Anyone can create a box naming anyone; it only gives tickets away.

**Reclaim.** `entry_box` spend with `Reclaim`: the datum's `player` signs. Any time.

**Sweep.** `entry_box` spend with `Sweep`: the box's raffle continues in this transaction (an output at the raffle script holds the thread NFT `(raffle, raffle_id)`) and nothing is minted or burned under the raffle policy. That combination is only possible with the raffle's `EnterBatch` (see SECURITY.md for the argument), which does the accounting and the refunds.

**EnterBatch** (raffle spend). Requires:
- exactly one raffle input, holding its thread NFT;
- validity range entirely before `close_time`;
- every other script-locked input is an entry box for this raffle: inline `EntryBox` datum with this `raffle_id`, a value of only ada and `n > 0` tickets of `week`, and a `player` whose key credential is not the operator's; otherwise the transaction fails. Key-locked inputs are ignored;
- at least one ticket is credited;
- **each player gets their boxes' ada back**: the lovelace of all of a player's boxes in the transaction is added up, and an output whose payment credential is that player's key (any stake part) holds at least that much. One refund output per player, and the refund outputs appear in ascending player key order (other outputs may sit between them), so the validator checks them in one pass over the outputs and no output counts for two players;
- each box's tickets are added to its player's entry (several boxes of one player add up), and every touched player stays within `max_tickets_per_player`;
- the transaction burns exactly the credited total of `week` tickets, no other ticket names, and mints nothing under the raffle policy;
- the continuation as in Enter, with `entries` merged and `total` increased by the credited total.

Anyone can build a sweep and no player signs it, so the refunds are what stop a sweeper from collecting the boxes' ada (about 1.5 ada per box). The sweeper pays the fee from its own inputs; sweeping earns it nothing, and the backend sweeps as a service. The off-chain builder (`sweep`) puts the raffle state output first and then the refunds, sorted by player key, to the address `refundAddress` gives for each key (the player's wallet address when the caller knows it, otherwise the key's enterprise address). If a sweep does not fit the transaction limits it retries with the first half of the boxes.

The raffle does not need to know the `entry_box` hash: a "box" at some other script is spent under that script's rules, and its tickets count only if the same number is burned in this transaction.

### 4.3 Sponsor reveal, then draw

**Reveal.** After close, the sponsor publishes its secret into the raffle datum by spending the state with `Reveal { sponsor_secret }`. Requires:
- validity range entirely after `close_time` and entirely before `reveal_deadline`;
- the sponsor (the prize's `locker`) authorises the transaction;
- `sponsor_reveal == None` and `blake2b_256(sponsor_secret) == sponsor_commitment`;
- the raffle state is the only script input, the state holds its thread NFT, and nothing is minted or burned;
- one continuation as in Enter, with the datum unchanged except `sponsor_reveal = Some(sponsor_secret)`.

The sponsor reveals before the operator, so when it decides whether to reveal it can't know the winner. Only the operator, who reveals second, can know the result before deciding, and an operator that then refuses only causes a void that returns the prize to the sponsor.

**Draw.** Spends the raffle state and the prize. The raffle spend delegates to the raffle's **withdraw-0** handler (ContractsLibrary pluggable authorisation), which is also what satisfies the vesting `beneficiary = Script(raffle)` check.

The withdraw handler with `Draw { secret }` requires:
- exactly one raffle input, with its thread NFT;
- validity range entirely after `close_time`;
- `sponsor_reveal == Some(sponsor_secret)` (the sponsor has revealed), `blake2b_256(secret) == commitment`, `blake2b_256(sponsor_secret) == sponsor_commitment` and `total > 0`;
- the thread NFT is burned;
- exactly one input at the vesting address, whose datum equals the raffle's `prize`, and no script inputs other than the raffle state and that prize;
- the winner's key (any stake part) receives at least that prize input's full value, and at least the assets the prize datum promises (the `vesting` totals). The second check matters because anyone can pay to the vesting address with a copy of the datum and a few ada.

**Winner selection.** `r = int(blake2b_256(secret ++ sponsor_secret ++ serialise(entries))) mod total`. Walk the entries in order, accumulating counts; the winner is the first player whose running total exceeds `r`. Every ticket has the same chance.

### 4.4 Void

For a raffle that can't be drawn. The withdraw handler with `Void` requires:
- exactly one raffle input, with its thread NFT;
- the operator (from settings) authorises the transaction (`is_authorized`);
- either `total == 0` and the validity range is entirely after `close_time`, or the validity range is entirely after `reveal_deadline`;
- the thread NFT is burned;
- no input at the vesting address (the prize stays locked for the sponsor to recover through vesting `Cancel` after `recovery_time`), and no other script input at all (entry boxes stay with their players).

### 4.5 Issue and burn tickets

- **Issue:** the ticket issuer (from settings) authorises the transaction (`is_authorized`) and every quantity minted under the policy is positive.
- **Burn:** every quantity under the policy is negative. Anyone can burn tickets they hold.

## 5. Invariants

- **I1.** Only the issuer creates tickets.
- **I2.** No entry after `close_time`, and no draw before it.
- **I3.** No player exceeds the cap in a raffle.
- **I4.** Entered tickets are destroyed, so they can't be entered twice.
- **I5.** The draw result is fixed by the commitment and the entry list. Nobody can change it at draw time.
- **I6.** The prize can only go to the computed winner, or back to the sponsor after `recovery_time` if no draw happened.
- **I7.** A prize can't be claimed by a different raffle, because its datum must equal that raffle's `prize`, and only one vesting input is allowed per draw.
- **I8.** An entry box's ada only ever goes back to its player: on `Reclaim` (the player signs) or on a sweep (a refund output to the player's key).

`on-chain/lib/la_vuelta/utils.ak` and `draw.ak` check the merging and the winner pick with fuzzed properties (`prop_*`): merging sorted credits in one pass equals adding them one by one, the result is strictly sorted with one pair per player and keeps the ticket sum, every refund is needed, and `pick` always returns the entrant who owns the ticket index, with each player owning exactly as many indices as tickets.

## 6. Known limitations (honest list)

- **Two-party randomness.** The result depends on both the operator's and the sponsor's secrets. Neither can predict it alone while entries are open, so neither can steer it by entering under other keys. If operator and sponsor collude, they could; a randomness oracle (Charli3, Orcfax) would remove that too.
- **A party can refuse to reveal.** Then the raffle is voided after `reveal_deadline` and the prize goes back to the sponsor through vesting `Cancel`. The sponsor reveals first, without knowing the result, so its refusal can't depend on who wins; it only gets its own prize back, in public, which is a reputational cost. The operator reveals second and so can know the winner before deciding; refusing gains it nothing and returns the prize to the sponsor, but it can veto a winner. Players lose that week's entered tickets. Making `Void` wait longer once the sponsor has revealed would not limit this veto: the veto is simply not revealing, and `Void` only removes the state UTxO (the sponsor recovers the prize through vesting either way). What would limit it is a cost or a fallback: an operator bond paid out to the entrants if there is no draw by `reveal_deadline`, or a randomness oracle instead of the operator's secret.
- **Ticket issuing is trusted.** On-chain we only check the issuer's signature. Anti-cheat (location, cashier one-time codes, limits per day) is enforced by the backend before signing.
- **Scale.** Entries live in one datum, so a raffle tops out at a few hundred distinct players per week (see SECURITY.md for measured limits). Enough for one barrio. Entry boxes remove contention and batch the datum rewrites, but not the size of the datum. The per-player refund check adds an output and some execution cost per box; the measured limits are in SECURITY.md. The next step is one UTxO per entry, with a Merkle root fixed at close.
- **Legal.** Argentine promotions must allow free participation ("sin obligación de compra"). The free daily ticket per shop is that route, and it's off-chain policy.
