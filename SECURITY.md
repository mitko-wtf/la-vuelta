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

### F1. A draw could pay out a dust copy of the prize (high, fixed)

The Draw check found "exactly one input at the vesting address whose datum equals the raffle's `prize`" and required the winner to get that input's value. But the vesting address accepts any payment, and the prize datum is public. Anyone can create a UTxO at the vesting address with the same datum and 2 ada. Whoever builds the draw (the operator, or the sponsor once it has both secrets) could spend that copy, pay the winner 2 ada, and leave the real prize locked. After `recovery_time` the sponsor takes the real prize back through vesting `Cancel`. The linear vesting validator does not help: once fully vested it requires no remainder, and it never compares the UTxO's value with the datum's `vesting` totals. This breaks I6 in spirit (the winner does not get the advertised prize) and is a cheap way for a sponsor to dodge paying.

Fix: the Draw handler now also requires the winner to receive at least `promised(prize.vesting)`, the totals the datum promises. A dust copy no longer satisfies the draw unless the builder tops it up to the full prize from its own funds. The off-chain `prizeUtxo` lookup now skips UTxOs that hold less than the promised totals, so the honest builder never picks a copy.

Test: `raffle.draw_with_a_dust_copy_of_the_prize` (failed before the fix, passes now).

## Known limitations

## Measured limits
