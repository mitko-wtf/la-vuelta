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

## Known limitations

## Measured limits
