# Security review

Status: done on 2026-12-11. Internal adversarial review of the La Vuelta contracts, done before the hackathon demo. It is not an external audit.

Scope: `on-chain/validators/raffle.ak`, `on-chain/validators/tickets.ak`, `on-chain/lib/la_vuelta/{model,draw,utils}.ak`, how they compose with ContractsLibrary v0.2.0 (`settings_typed`, linear vesting, `authorization`, `withdraw_zero`), the transaction builders in `off-chain/src/contract.ts`, and the backend in `frontend/server/api.ts` (read only, issues described here, not changed).

## Threat model

### Actors

| Actor | What they control | Trusted for |
|---|---|---|
| Player | Their own key and wallet. Can build any transaction they like. | Nothing. |
| Ticket issuer | The key named `ticket_issuer` in settings. Mints tickets. | Issuing tickets only for real scans and purchases (anti-cheat lives off-chain). |
| Operator | The key named `operator` in settings. Opens and voids raffles, holds the operator secret. | Opening raffles with sane times and labels. Revealing its secret. Not colluding with the sponsor. |
| Sponsor | The prize's `locker` credential. Co-signs the opening, holds the sponsor secret. | Revealing its secret. Not colluding with the operator. |
| Settings admin | The settings `apply` and `propose` credentials. Can change the config after the delay, or close the settings UTxO. | Not replacing the issuer or operator with a hostile key. |
| Anyone else | Can watch the mempool, send arbitrary UTxOs to any script address, and build transactions from public data. | Nothing. |

### Trust assumptions

- The issuer is fully trusted for ticket supply. On-chain only checks its signature (I1). A compromised issuer key can mint any number of tickets of any week to any number of keys; the per-player cap then only limits each key, not each person.
- Fairness of the draw (I5) needs at least one of operator and sponsor to be honest and to keep its secret private until close.
- In the current demo backend the same server holds the issuer key, the operator key, the operator secret, the sponsor wallet and the sponsor secret. In that deployment the two-party randomness reduces to one party (see finding B1).

## Invariants and what they rely on

- **I1. Only the issuer creates tickets.** `tickets.mint` with `Issue` needs the `ticket_issuer` signature from the settings UTxO, found by the settings policy and token name, which are validator parameters. `Burn` needs every quantity negative, and mixed mint and burn fails both branches. Relies on the issuer key and the settings admin being honest. Tests: `tickets.anyone_else_issuing_tickets`, `tickets.burn_mixed_with_mint`, `tickets.issue_without_settings_reference`.
- **I2. No entry after close, no draw before it.** Enter needs the whole validity range before `close_time`, Draw the whole range after it. A range open at the wrong end fails. Relies on the ledger checking the validity interval against the slot. Tests: `raffle.enter_range_straddling_close`, `raffle.draw_before_close`, `raffle.draw_with_an_open_ended_range`.
- **I3. No player exceeds the cap in a raffle.** The new count for the signing key is checked against the current `max_tickets_per_player`. Per key, not per person (F12), and a lowered cap does not shrink existing entries (F11). Tests: `raffle.enter_over_the_cap`, `raffle.enter_up_to_the_cap`.
- **I4. Entered tickets are destroyed.** Enter requires the ticket policy's mint to be exactly `[(week, -n)]`. One raffle input per transaction, and after F5 no other script input, so one burn is credited once. Tests: `raffle.enter_burning_fewer_tickets_than_claimed`, `raffle.enter_minting_other_tickets_in_the_same_tx`, `raffle.enter_two_raffles_with_one_burn`, `raffle.enter_two_deployments_with_one_burn`.
- **I5. The result is fixed by the commitments and the entry list.** Both commitments are in the datum from Open, Enter can only change `entries` and `total`, and Draw recomputes the winner from both revealed secrets and the frozen list. Relies on at least one of operator and sponsor being honest and keeping its secret until close (F4, B1), and does not stop a party from aborting (F6). Tests: `raffle.enter_changing_the_commitment`, `raffle.draw_with_the_wrong_secret`, `raffle.draw_with_the_secrets_swapped`, `draw.winner_always_an_entrant`.
- **I6. The prize goes only to the winner, or back to the sponsor after `recovery_time`.** Draw requires the computed winner's key to receive both the prize input's value and the promised totals (F1). The vesting validator requires the raffle's withdraw-0 to claim, and Open forces `end_time <= close_time` and `recovery_time > reveal_deadline`, and a well-formed bundle (F3). Void takes no vesting input. Tests: `raffle.draw_paying_someone_else`, `raffle.draw_paying_only_part_of_the_prize`, `raffle.draw_with_a_dust_copy_of_the_prize`, `raffle.void_that_takes_the_prize`.
- **I7. A prize can't be claimed by a different raffle.** The prize datum must equal the raffle's `prize`, only one vesting input is allowed, and since F2 each raffle locks its own prize when it opens. Two raffles may have identical prize datums (the datum has no raffle id), but each has its own funded UTxO, and F1 stops a draw from settling for less. Tests: `raffle.draw_claiming_a_different_prize`, `raffle.draw_claiming_two_prizes`, `raffle.open_without_locking_the_prize`.

Also relied on throughout: the thread NFT is unique (its name is the hash of a spent seed, and the mint must be exactly one token), it can only leave the raffle address by being burned (Enter keeps the value, Draw and Void burn exactly that one token), and no other token can be minted under the raffle policy except at Open. Tests: `raffle.open_with_a_made_up_id`, `raffle.open_minting_two_threads`, `raffle.enter_minting_a_raffle_token_on_the_side`, `raffle.draw_minting_a_new_thread_on_the_side`, `raffle.void_minting_a_new_thread_on_the_side`, `raffle.close_thread_cannot_mint`.

## Findings

| ID | Severity | Title | Status |
|---|---|---|---|
| F1 | High | A draw could pay out a dust copy of the prize | Fixed |
| F2 | Medium | A raffle could open against a missing or underfunded prize | Fixed |
| F3 | Medium | A malformed prize bundle made the raffle undrawable while the sponsor could still cancel | Fixed |
| F4 | Low | The operator could be its own sponsor | Fixed (trivial case only) |
| F5 | Medium | One ticket burn or one winner payment could count for two raffle deployments | Fixed |
| F6 | Medium | The last party to reveal holds a free option to abort | Fixed for the sponsor; operator veto accepted |
| F7 | Medium | A raffle can be filled up with many small entries | Accepted, needs a decision |
| F8 | Low | Anyone who sees the secrets can submit the draw | Accepted |
| F9 | Low | The state UTxO's ada, paid by entrants, goes to whoever settles | Accepted |
| F10 | Informational | The raffle's withdraw-0 authorises every `Script(raffle)` check in the transaction | Accepted |
| F11 | Informational | Settings changes apply to raffles already open | Accepted |
| F12 | Informational | Tickets are transferable, so the cap is per key, not per person | Accepted |
| B1 | High (demo trust) | The demo backend holds both secrets, the operator key and the issuer key | Open, needs a decision |
| B2 | High | Unauthenticated cashier and merchant endpoints mint tickets for anyone | Open |
| B3 | Medium | New-address funding lets anyone drain the backend wallet | Open |
| B4 | Medium | Admin endpoints are open when `ADMIN_TOKEN` is unset | Open |
| B5 | Medium | Issue batches can be minted twice after a confirmation timeout | Open |
| B6 | Low | The draw endpoint can only pay winners it issued tickets to | Open |

### F1. A draw could pay out a dust copy of the prize (high, fixed)

The Draw check found "exactly one input at the vesting address whose datum equals the raffle's `prize`" and required the winner to get that input's value. But the vesting address accepts any payment, and the prize datum is public. Anyone can create a UTxO at the vesting address with the same datum and 2 ada. Whoever builds the draw (the operator, or the sponsor once it has both secrets) could spend that copy, pay the winner 2 ada, and leave the real prize locked. After `recovery_time` the sponsor takes the real prize back through vesting `Cancel`. The linear vesting validator does not help: once fully vested it requires no remainder, and it never compares the UTxO's value with the datum's `vesting` totals. This breaks I6 in spirit (the winner does not get the advertised prize) and is a cheap way for a sponsor to dodge paying.

Fix: the Draw handler now also requires the winner to receive at least `promised(prize.vesting)`, the totals the datum promises. A dust copy no longer satisfies the draw unless the builder tops it up to the full prize from its own funds. The off-chain `prizeUtxo` lookup now skips UTxOs that hold less than the promised totals, so the honest builder never picks a copy.

Test: `raffle.draw_with_a_dust_copy_of_the_prize` (failed before the fix, passes now).

### F2. A raffle could open against a missing or underfunded prize (medium, fixed)

Open checked the prize datum's shape but not that a prize existed. The off-chain builder happens to lock the prize in the same transaction, but the validator did not require it. An operator and sponsor could open a raffle advertising a prize that was never locked, or locked with less than the datum says. Players would burn tickets into a raffle that can only end in a void. After F1 the winner could no longer be shortchanged, but the tickets would still be lost.

Fix: Open now requires an output at the vesting script, in the same transaction, with an inline datum equal to `prize` and a value covering the promised totals. This matches what `openRaffle` already builds with ContractsLibrary `lockParts`.

Tests: `raffle.open_without_locking_the_prize`, `raffle.open_with_an_underfunded_prize_lock`.

Residual: the sponsor can still take the prize back with vesting `Cancel` after `recovery_time`. That is by design, and Open forces `recovery_time > reveal_deadline`. Two raffles can also share an identical prize datum (the datum has no raffle id); with F2 each raffle has locked its own copy, so each draw finds a funded prize.

### F3. A malformed prize bundle made the raffle undrawable (medium, fixed)

The linear vesting validator checks `bundle_well_formed` (assets in ascending order, none listed twice, no negative total) on `Claim` only. `Cancel` works with any bundle. A sponsor could open a raffle whose prize lists the same asset twice: it looks normal in an app, but no draw can ever claim it, and the sponsor recovers it after `recovery_time` without having to publicly withhold its secret.

Fix: Open now requires `bundle_well_formed(prize.vesting)` (imported from ContractsLibrary, so the rule is the same one vesting uses).

Test: `raffle.open_with_a_malformed_prize_bundle`.

### F4. The operator could be its own sponsor (low, fixed for the trivial case)

The two-party draw assumes operator and sponsor are different parties. Open did not stop the prize's `locker` from being the operator key itself, in which case one party knows both secrets while entries are open and can steer the result by entering at the last moment under other keys (it can compute the winner for any entry list).

Fix: Open now requires `prize.locker != VerificationKey(operator)`. This only blocks the obvious case. An operator using a second key as "sponsor" can't be detected on-chain; that stays a trust assumption (see B1 for the current backend).

Test: `raffle.open_with_the_operator_as_sponsor`.

### F5. One burn or one payment could count for two raffle deployments (medium, fixed)

Enter checks "the transaction burns exactly `n` tickets of `week`", and Draw checks "the winner's key receives at least the prize". Both are checks on the whole transaction, so a second validator running the same check in the same transaction is satisfied by the same burn or payment (double satisfaction). Within one deployment this was already blocked (one raffle input per transaction). But the tickets script only depends on the settings parameters, so any new raffle deployment against the same settings shares the ticket policy. That is the case right now: the fixes in this review change the raffle hash, and the tickets hash stays the same, so the preprod raffle from commit `a15b37f` and a new one would accept the same tickets.

- Enter: a player enters 10 tickets into an old raffle and a new raffle with one burn of 10.
- Draw: the drawer settles an old and a new raffle with the same winner in one transaction and pays that winner once.

Fix: Enter now requires that the raffle state is the only script input. Draw requires that the only script inputs are the raffle state and the one prize input. Collateral is not in `tx.inputs`, and the off-chain builders only add key-locked wallet inputs, so nothing legitimate breaks.

Tests: `raffle.enter_two_deployments_with_one_burn`, `raffle.draw_two_deployments_with_one_payment`.

Residual: the old preprod raffle validator does not have this check, so a transaction that enters only the old raffle is still validated by old rules. Retire the old deployment (void its raffles, let sponsors cancel) before opening raffles on the new one.

### F6. The last party to reveal holds a free option to abort (medium, fixed for the sponsor, operator veto accepted)

Before this change, Draw took both secrets in one redeemer, so one party had to hand its secret to the other off-chain first. The second party then knew the winner before anything was on-chain and could decide not to reveal. A sponsor that revealed last could get its prize back whenever it disliked the result.

Fix (second round): the sponsor now reveals on-chain first. `Reveal { sponsor_secret }` is a raffle spend allowed only after close and before `reveal_deadline`, authorised by the prize's `locker`, checked against `sponsor_commitment`, and it writes the secret into a new datum field `sponsor_reveal`. Draw is now `Draw { secret }` and needs `sponsor_reveal == Some(s)`; the seed is unchanged (`secret ++ s ++ serialise(entries)`). When the sponsor decides whether to reveal, it can't know the operator's secret, so its choice can't depend on the winner. A sponsor that never reveals gets its prize back after `recovery_time`, in public, regardless of who would have won.

Still accepted: the operator reveals second, so after the sponsor's reveal it can compute the winner and refuse to draw (or void after `reveal_deadline`, which Void still allows). It gains nothing (the prize returns to the sponsor) but it can veto a winner. A bond lost on a void with entries would discourage that; not implemented.

Tests: `raffle.reveal_after_close`, `raffle.reveal_before_close`, `raffle.reveal_after_the_deadline`, `raffle.reveal_without_the_sponsor`, `raffle.reveal_the_wrong_secret`, `raffle.reveal_twice`, `raffle.reveal_changing_the_entries`, `raffle.reveal_with_another_script_input`, `raffle.reveal_while_minting`, `raffle.reveal_taking_the_thread_nft`, `raffle.draw_before_the_sponsor_reveals`, `raffle.draw_with_the_wrong_sponsor_secret`, `raffle.open_with_the_sponsor_secret_already_revealed`, `raffle.draw_after_the_reveal_deadline_is_still_allowed`.

### F7. A raffle can be filled up with many small entries (medium, accepted, needs a decision)

Entries live in one datum, and every Enter rewrites it. With inline scripts the Enter transaction hits the 16 KB size limit at roughly 250 distinct players (see measured limits). After that nobody new can enter, so an attacker with about 250 keys holding one ticket each can close a raffle to everyone else. With the current backend, tickets are free (one scan per shop per address per day) and addresses are free (B2, B3), so this is cheap. Options: publish the raffle validator as a reference script (roughly doubles the limit), a minimum entry size, or the one-UTxO-per-entry design from the spec's limitations.

### F8. Anyone who sees the secrets can submit the draw (low, accepted)

Draw requires no signature. Once a draw transaction is in the mempool, anyone can copy both secrets into their own draw. The winner is fixed, so the prize still goes to the right key, but the copier keeps the raffle state's ada and chooses the stake part of the winner's output (`paid_to_key` accepts any stake part on purpose, so winners with base addresses are paid). Tests: `raffle.draw_pays_the_winner_at_any_stake_address`, `raffle.draw_split_over_two_outputs_to_the_winner`. Requiring the operator's signature on Draw would remove this, at the cost of the sponsor not being able to draw alone.

### F9. The state UTxO's ada goes to whoever settles (low, accepted)

Each Enter may add ada to keep the growing datum above the minimum UTxO value (`raffle.enter_adding_ada_for_min_utxo`). Draw and Void do not say where the state's ada goes, so the settler (normally the operator) keeps it. Roughly 0.14 ada per new player. Disclose it, or refund it in a later version.

### F10. Withdraw-0 authorises every `Script(raffle)` check in the transaction (informational, accepted)

ContractsLibrary `is_authorized` treats any withdrawal from `Script(raffle)` as authorisation. In a Draw or Void transaction, any other contract that names `Script(raffle)` as a beneficiary, locker or owner is also authorised. Our Draw allows only one vesting input (whose datum must equal this raffle's prize) and, after F5, no other script inputs; Void allows no vesting input. So the raffle credential can't be used to unlock anything else in practice. Do not use `Script(raffle)` as a credential in any other contract. Tests: `raffle.draw_claiming_two_prizes`, `raffle.draw_with_a_second_prize_at_another_stake_address`, `raffle.void_that_takes_the_prize`.

### F11. Settings changes apply to raffles already open (informational, accepted)

Config is read from the settings reference input at each step, and the settings policy and token name are validator parameters (checked), so a fake settings UTxO is not accepted. After a propose and delayed apply:
- a lower cap only affects new entries (existing counts above it stay);
- a new operator can void open raffles (after their deadlines) and is the one excluded from entering, while the old operator key could then enter (it still can't predict the draw without the sponsor's secret);
- a new issuer can mint tickets for the current week.
If the settings UTxO is closed, Issue, Open, Enter and Void stop working. Draw does not read settings and still works, and sponsors can always `Cancel` after `recovery_time`, so no prize is stuck. The admin is trusted (see the threat model).

### F12. Tickets are transferable, so the cap is per key (informational, accepted)

Tickets are plain native assets. Anyone can move tickets between keys, and the cap of 50 is per verification key per raffle. A person with many keys can enter more than 50 tickets. The spec accepts this. Fairness per ticket is not affected: each ticket still has the same chance.

## Backend findings (`frontend/server/api.ts`)

Not changed in this review (another person is editing `frontend/`). These matter because the on-chain code trusts the issuer for ticket supply.

### B1. The demo backend holds both secrets, the operator key and the issuer key (high for the demo's trust story, needs a decision)

`POST /api/admin/open` generates both the operator secret and the sponsor secret, writes both to `off-chain/.secrets/`, and signs with both the backend wallet and the sponsor wallet (`SPONSOR_MNEMONIC`). The same backend key is the ticket issuer and the operator. So in this deployment one machine knows both secrets while entries are open, and can mint tickets to fresh keys and enter them at the last moment to steer the result. The two-party randomness in the spec only holds when the sponsor generates and keeps its own secret. This is fine for a demo if it is said plainly; it should not be presented as trustless.

### B2. Unauthenticated cashier and merchant endpoints mint tickets for anyone (high)

`POST /api/cashier/code` has no authentication: anyone can create a purchase code for any shop (up to 10 tickets) and redeem it with `POST /api/purchase`, as often as they like. `POST /api/merchant/award` likewise gives up to 10 tickets to any address with no authentication. Together with free addresses, ticket supply is effectively unlimited, which undoes the anti-cheat rules the issuer is trusted to enforce. Needs shop or cashier authentication (a per-shop secret, or a signed session) and rate limits.

### B3. New-address funding lets anyone drain the backend wallet (medium)

`enqueue` sends 5 ada with the first tickets to any address the backend has not seen. Addresses are free to generate and a free scan needs only a shop slug, so a script can drain the backend wallet at 5 ada per call. Fund only after a real purchase, or cap new-player funding per shop per day.

### B4. Admin endpoints are open when `ADMIN_TOKEN` is unset (medium)

`/api/admin/open` and `/api/admin/draw` only check the token if the environment variable is set. Without it, anyone can open raffles that spend the backend and sponsor wallets, or trigger draws. Fail closed when the token is missing.

### B5. Issue batches can be minted twice after a confirmation timeout (medium)

`flush` submits a batch, then waits up to about three minutes for confirmation. If that wait times out (or the provider errors), the batch is put back in the queue and minted again, even though the first transaction may still land. Requeue only if the submit itself failed, or check the chain for the first transaction before re-issuing. The queue is also in memory only, so a restart loses pending tickets.

### B6. The draw endpoint can only pay winners it issued tickets to (low)

`/api/admin/draw` looks up the winner's address in the last 2,000 issue records. A winner who received tickets by transfer, or whose record has aged out, makes the draw throw, and the raffle can only be voided after the deadline. Fall back to the enterprise address of the winner's key hash, which the validator accepts.

## Off-chain builders (`off-chain/src/contract.ts`)

- Winner parity: `winnerOf` and `serialiseEntries` match the validator's `draw.winner` (definite-length CBOR map, keys as byte strings, positive integers), and `draw.entries_serialise_like_off_chain` pins the encoding.
- Validity ranges: Enter sets an upper bound at least 60 s before close (rounded down to a slot), Draw and Void set a lower bound 1 s in the past and refuse to build within 2 s of close. Both match the strict `is_entirely_before` and `is_entirely_after` checks.
- Prize lookup: fixed as part of F1 to skip UTxOs holding less than the promised prize.
- `openRaffle` now sets `recovery_time = reveal_deadline + 24 h` (it was `+ 1 ms`), so a late draw does not race the sponsor's `Cancel`.
- Yaci DevKit's address query sometimes reports a `dataHash` for an inline datum that is not the hash of the datum bytes, and Mesh then refuses the UTxO (this was the intermittent integration-test failure). `withConsistentDatum` drops such a hash; the ledger does not use it for inline datums.
- `enter` overestimates the minimum ada (60 bytes per entry against about 32 real), which is safe.

## Known limitations

- Fairness assumes operator and sponsor do not collude and keep their secrets until close. A randomness oracle would remove that assumption.
- The operator can still veto a winner after the sponsor's reveal by not drawing (F6). Players then lose that week's tickets.
- Ticket supply is only as good as the issuer and the backend's anti-cheat rules (B2, B3).
- The preprod deployment from commit `a15b37f` uses the old raffle validator. The fixes here change the raffle hash (now `aa3bbbd7...`), so the new validator needs a new deployment and the old raffles should be retired (F5 residual). The tickets hash is unchanged.
- Junk UTxOs sent to the raffle address without a thread NFT can never be spent. That only costs whoever sent them.
- No external audit, no formal verification, and the integration test covers only the happy path.

## Measured limits

Measured with `aiken check` budget probes in `validators/raffle.ak` (`budget_*`), where each existing player has 50 tickets and a new player appends at the end (the worst case). The probes include the cost of building the test transaction, measured separately with `budget_fixture_*` and subtracted below.

| Probe | Memory (whole test) | Fixture only | Validator, approx. |
|---|---|---|---|
| Enter, 300 players | 9.94 M | 4.90 M | 5.0 M |
| Enter, 450 players | 14.64 M | 7.28 M | 7.4 M |
| Draw, 450 players | 11.18 M | not measured separately | under 11.2 M |

The per-transaction limit on preprod is 14 M memory and 10 G CPU. On a real node the datum also has to be decoded from `Data` in each handler (the probes pass it typed to `spend`), so the real cost is higher than the probe; we estimate 20 to 40 percent more.

Transaction size is the tighter limit. Each entry adds about 32 bytes to the datum, and Enter carries the whole new datum in its output. The raffle script is 6,070 bytes and the tickets script 1,151 bytes; the off-chain builder puts both inline in the Enter transaction. With about 1 KB of other transaction content, that leaves room for roughly **250 distinct players** per raffle (estimate, 16,384-byte limit). Publishing both scripts as reference scripts would raise that to about 450, but then the Draw budget at that size is close to the limit and must be measured on a devnet first. Until then keep raffles under about 250 distinct players, which also caps the Draw cost well inside the budget. Number of tickets per player does not matter, only the number of distinct players.
