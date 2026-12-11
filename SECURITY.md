# Security review

Status: in progress. Internal adversarial review of the La Vuelta contracts, done before the hackathon demo. It is not an external audit.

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

(filled in below)

## Findings

| ID | Severity | Title | Status |
|---|---|---|---|
| F1 | High | A draw could pay out a dust copy of the prize | Fixed |
| F2 | Medium | A raffle could open against a missing or underfunded prize | Fixed |
| F3 | Medium | A malformed prize bundle made the raffle undrawable while the sponsor could still cancel | Fixed |
| F4 | Low | The operator could be its own sponsor | Fixed (trivial case only) |
| F5 | Medium | One ticket burn or one winner payment could count for two raffle deployments | Fixed |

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

## Known limitations

## Measured limits
