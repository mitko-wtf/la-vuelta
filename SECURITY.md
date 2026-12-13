# Security review

Status: first round and second round done on 2026-12-11. Internal adversarial review of the La Vuelta contracts, done before the hackathon demo. It is not an external audit. The second round added the on-chain sponsor reveal (F6), entry boxes with batched entry (`entry_box` validator, raffle `EnterBatch`), sorted entries and reference scripts; findings F13 to F16 and the measured limits come from that round. A third pass on 2026-12-12 rechecked the backend findings against the code (B1 to B6 below) and added V1 to V3 after a judge-style review.

Scope: `on-chain/validators/raffle.ak`, `on-chain/validators/tickets.ak`, `on-chain/validators/entry_box.ak`, `on-chain/lib/la_vuelta/{model,draw,utils}.ak`, how they compose with ContractsLibrary v0.2.0 (`settings_typed`, linear vesting, `authorization`, `withdraw_zero`), the transaction builders in `off-chain/src/contract.ts`, and the backend in `frontend/server/api.ts`. Line numbers below refer to the files at the commit that last edited this document.

## Threat model

### Actors

| Actor | What they control | Trusted for |
|---|---|---|
| Player | Their own key and wallet. Can build any transaction they like. | Nothing. |
| Ticket issuer | The key named `ticket_issuer` in settings. Mints tickets. | Issuing tickets only for real scans and purchases (anti-cheat lives off-chain). |
| Operator | The key named `operator` in settings. Opens and voids raffles, holds the operator secret. | Opening raffles with sane times and labels. Revealing its secret. Not colluding with the sponsor. |
| Sponsor | The prize's `locker` credential. Co-signs the opening, holds the sponsor secret. | Revealing its secret. Not colluding with the operator. |
| Settings admin | The settings `apply` and `propose` credentials. Can change the config after the delay, or close the settings UTxO. | Not replacing the issuer or operator with a hostile key. |
| Sweeper | Whoever builds an `EnterBatch` (normally the operator). Chooses which entry boxes to include and keeps their ada. | Nothing on-chain; it can only leave boxes out. |
| Anyone else | Can watch the mempool, send arbitrary UTxOs to any script address (including fake entry boxes), and build transactions from public data. | Nothing. |

### Trust assumptions

- The issuer is fully trusted for ticket supply. On-chain only checks its signature (I1). A compromised issuer key can mint any number of tickets of any week to any number of keys; the per-player cap then only limits each key, not each person.
- Fairness of the draw (I5) needs at least one of operator and sponsor to be honest and to keep its secret private until close.
- In the current demo backend the same server holds the issuer key, the operator key, the operator secret, the sponsor wallet and the sponsor secret. In that deployment the two-party randomness reduces to one party (see findings B1 and V3).

## Invariants and what they rely on

- **I1. Only the issuer creates tickets.** `tickets.mint` with `Issue` needs the `ticket_issuer` signature from the settings UTxO, found by the settings policy and token name, which are validator parameters. `Burn` needs every quantity negative, and mixed mint and burn fails both branches. Relies on the issuer key and the settings admin being honest. Tests: `tickets.anyone_else_issuing_tickets`, `tickets.burn_mixed_with_mint`, `tickets.issue_without_settings_reference`.
- **I2. No entry after close, no draw before it.** Enter needs the whole validity range before `close_time`, Draw the whole range after it. A range open at the wrong end fails. Relies on the ledger checking the validity interval against the slot. Tests: `raffle.enter_range_straddling_close`, `raffle.draw_before_close`, `raffle.draw_with_an_open_ended_range`.
- **I3. No player exceeds the cap in a raffle.** The new count for the signing key (Enter) or for every player touched by a batch (EnterBatch, several boxes of one player added up) is checked against the current `max_tickets_per_player`. Per key, not per person (F12), and a lowered cap does not shrink existing entries (F11). Tests: `raffle.enter_over_the_cap`, `raffle.enter_up_to_the_cap`, `raffle.batch_same_player_two_boxes_over_the_cap`, `utils.merge_entries_duplicates_over_the_cap`.
- **I4. Entered tickets are destroyed.** Enter requires the ticket policy's mint to be exactly `[(week, -n)]`. One raffle input per transaction, and after F5 no other script input, so one burn is credited once. EnterBatch credits exactly the week tickets held by the boxes it counts and requires exactly that many burned. Tests: `raffle.enter_burning_fewer_tickets_than_claimed`, `raffle.enter_minting_other_tickets_in_the_same_tx`, `raffle.enter_two_raffles_with_one_burn`, `raffle.enter_two_deployments_with_one_burn`, `raffle.batch_burning_less_than_the_boxes_hold`.
- **I5. The result is fixed by the commitments and the entry list.** Both commitments are in the datum from Open, Enter and EnterBatch can only change `entries` and `total` (and only before close), Reveal can only set `sponsor_reveal` (and only after close), and Draw recomputes the winner from the operator's secret, the revealed sponsor secret and the frozen list. Relies on at least one of operator and sponsor being honest and keeping its secret until close (F4, B1). The sponsor can no longer abort depending on the result; the operator still can (F6). Tests: `raffle.enter_changing_the_commitment`, `raffle.draw_with_the_wrong_secret`, `raffle.draw_with_the_secrets_swapped`, `draw.winner_always_an_entrant`.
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
| F7 | Medium | A raffle can be filled up with many small entries | Mitigated (ceiling about 490 with reference scripts); accepted |
| F8 | Low | Anyone who sees the secrets can submit the draw | Accepted |
| F9 | Low | The state UTxO's ada, paid by entrants, goes to whoever settles | Accepted |
| F10 | Informational | The raffle's withdraw-0 authorises every `Script(raffle)` check in the transaction | Accepted |
| F11 | Informational | Settings changes apply to raffles already open | Accepted |
| F12 | Informational | Tickets are transferable, so the cap is per key, not per person | Accepted |
| F13 | Medium | Entry boxes could be taken by a Void (or any raffle spend other than EnterBatch) | Fixed |
| F14 | Informational | Entry boxes are identified by shape, not by script hash | Accepted, reasoning below |
| F15 | Low | Anyone can create a box naming any player, and the sweeper chooses which boxes go in | Accepted |
| F16 | Low | A long sponsor secret or a full datum can make the reveal too big | Accepted |
| B1 | High (demo trust) | The demo backend holds both secrets, the operator key and the issuer key | Accepted for the demo, disclosed (see V3) |
| B2 | High | Unauthenticated cashier and merchant endpoints mint tickets for anyone | Fixed (shop PINs) |
| B3 | Medium | New-address funding lets anyone drain the backend wallet | Mitigated (shop visits only, daily cap) |
| B4 | Medium | Admin endpoints are open when `ADMIN_TOKEN` is unset | Fixed (localhost only without a token) |
| B5 | Medium | Issue batches can be minted twice after a confirmation timeout | Fixed (no requeue after submit) |
| B6 | Low | The draw endpoint can only pay winners it issued tickets to | Fixed (enterprise-address fallback) |
| V1 | Medium | Free scans could be claimed for any shop from anywhere (sybil scans) | Mitigated (sticker token, caps); residual accepted |
| V2 | Low | Entry-box min ada goes to whoever sweeps first | Open |
| V3 | Medium (demo trust) | The demo server holds operator and sponsor secrets; the operator can void after the sponsor's reveal | Accepted for the demo, disclosed |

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

### F7. A raffle can be filled up with many small entries (medium, mitigated, accepted)

Entries live in one datum, and every Enter or sweep rewrites it, so the number of distinct players per raffle is capped by the 16,384-byte transaction size. Once a raffle is full nobody new can enter, so an attacker with enough keys holding one ticket each can close a raffle to everyone else. Addresses are free, and tickets are limited only by the backend's rules (B2, B3, V1).

Second round: with the scripts published as reference scripts, the measured ceiling is **493 distinct players** (it was about 250 with inline scripts), and entry boxes let the operator sweep many players at once instead of each player contending for the state. The attack still works, it just needs about twice as many keys. Remaining options: a minimum entry size, or the one-UTxO-per-entry design from the spec's limitations.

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

### F13. Entry boxes could be taken by a Void (medium, fixed during the second round)

The first version of the `entry_box` `Sweep` check only asked that the box's raffle state be spent in the same transaction. Void spends the state too (with `Settle`) and did not restrict other script inputs, so an operator voiding a raffle could add every unswept box for it and keep the tickets and ada. Fixed twice over: Void now refuses any other script input, and `Sweep` now requires the raffle's thread NFT in an output at the raffle script and no mint or burn under the raffle policy, which only `EnterBatch` produces (argument in F14).

Tests: `raffle.void_with_an_entry_box` (failed before the Void fix, checked by removing it), `entry_box.sweep_in_a_void`, `entry_box.sweep_in_an_open`, `entry_box.sweep_into_another_raffle`, `entry_box.sweep_with_the_nft_elsewhere`, `entry_box.sweep_without_the_raffle`.

### F14. Entry boxes are identified by shape, not by script hash (informational, accepted)

`entry_box` is parameterised by the raffle hash, so the raffle can't also know the `entry_box` hash without a cycle. Instead, in `EnterBatch` every script-locked input other than the raffle state must be an entry box for this raffle (inline `EntryBox` datum with this `raffle_id`, only ada plus a positive amount of this week's tickets, player not the operator), or the transaction fails. Key-locked inputs are ignored, even if they carry an `EntryBox`-shaped datum (`raffle.batch_ignores_key_locked_lookalikes`). Why this is safe without the hash:

- Credited tickets are always burned: the transaction must burn exactly the credited total, so a "box" at some other script can't create entries out of nothing. Its tickets count for the player its datum names, exactly as if it had been a real box (`raffle.batch_burning_less_than_the_boxes_hold`).
- Real boxes can't be taken any other way: `Sweep` requires the raffle's NFT in an output at the raffle script and no raffle-policy mint or burn. The NFT exists once and only sits in its state, so the state was spent and continued. With no raffle mint, the transaction is not an Open (which mints) or a Draw or Void (which burn). Of the spends that continue the state, Enter and Reveal refuse any other script input. That leaves `EnterBatch`, which credits the box.
- Double satisfaction: one raffle state per transaction, and a box only names one raffle. A second validator that also counted the same boxes would be another script input, which `EnterBatch` refuses unless it is shaped like a box.
- Boxes that hold anything else (another token, last week's tickets) are refused rather than letting the sweeper keep the extra (`raffle.batch_with_a_box_holding_another_token`, `raffle.batch_with_last_weeks_tickets`).

Entries are now kept sorted by player key so a batch can be merged into them in one pass. The credits from the boxes are merge-sorted on-chain, so the cost grows with boxes times log of boxes, plus the number of players already in. The draw still walks the entries in datum order, so this changes nothing about fairness, but it does change which ticket index belongs to which player compared with the old "first entry" order. The off-chain `addEntries` matches it (`contract.test.ts`).

### F15. Anyone can create a box naming any player, and the sweeper chooses (low, accepted)

Creating a box is a plain payment, so anyone can lock their own tickets in a box naming someone else. That only gives tickets away, but it counts toward that player's cap, so an attacker who is willing to burn its own tickets can push a player near the cap. A box that would put its player over the cap makes the whole sweep fail, so the off-chain `sweep` leaves such boxes out; only the named player can reclaim them. The sweeper (anyone, normally the operator) also chooses which boxes go in, and can leave a player's box out until close. Players can still enter directly with Enter or reclaim their box at any time. The boxes' min ada (1.5 ada each in the builder) goes to the sweeper, so in production the backend should fund boxes.

### F16. A long sponsor secret or a full datum can make the reveal too big (low, accepted)

Reveal carries the whole datum plus the secret. Measured at 493 players, the reveal transaction is 16,113 bytes, about 130 bytes smaller than the last sweep that fit, so with a normal 32-byte secret a raffle that could be filled can still be revealed. The secret's length is not bounded on-chain (only its hash is committed), so a sponsor that chose a very long secret could make its own reveal impossible on a full raffle. That is the same as refusing to reveal: the raffle is voided and the sponsor gets its prize back, publicly.

## Backend findings (`frontend/server/api.ts`)

These matter because the on-chain code trusts the issuer for ticket supply. B1 to B6 were found in the first round (when the backend was being edited by someone else) and fixed since; each status below was rechecked against the code on 2026-12-12.

### B1. The demo backend holds both secrets, the operator key and the issuer key (high for the demo's trust story, accepted and disclosed)

Draw secrets are not written anywhere: the operator's and the demo sponsor's per-raffle secrets are derived as `HMAC(RAFFLE_SECRET or SPONSOR_SECRET, close time | label)` (`masterSecret` and `deriveSecret`, `frontend/server/api.ts:140-147`), so a restart or a host with no disk loses nothing. Both master secrets live in the same server environment. `POST /api/admin/open` derives both secrets and signs with both the backend wallet and the sponsor wallet (`api.ts:853-866`), and `settle` derives and reveals the sponsor's secret itself (`api.ts:358-365`). The same backend key is the ticket issuer and the operator. So in this deployment one machine can know both secrets while entries are open, and could mint tickets to fresh keys and enter them at the last moment to steer the result. The two-party randomness in the spec only holds when a real sponsor generates and keeps its own secret and signs with its own wallet. See V3, and the trust model in the README.

### B2. Unauthenticated cashier and merchant endpoints mint tickets for anyone (high, fixed)

Fixed: every cashier and merchant endpoint now needs the shop's staff PIN (`SHOP_PINS="slug:pin,..."`, header `x-shop-pin`; `shopAuthorized`, `api.ts:526-529`). Creating a purchase code (`api.ts:607-610`), polling it (`api.ts:623`), awarding tickets (`api.ts:811-814`) and the other merchant endpoints (`api.ts:799`, `825`, `835`) check it. A shop with no PIN configured can't use them at all. Guessing a live 6-digit code is capped per IP (see V1).

### B3. New-address funding lets anyone drain the backend wallet (medium, mitigated)

Fixed as suggested: `enqueue` (`api.ts:249-265`) funds a new address (3 ada) only on its first real shop visit (a scan or a purchase), and at most `FUND_DAILY_CAP` new players a day (default 50, `api.ts:246`). The worst case is 150 ada a day. Scans now also need the sticker token and are capped per shop (V1).

### B4. Admin endpoints are open when `ADMIN_TOKEN` is unset (medium, fixed)

Fixed: `adminAuthorized` (`api.ts:532-535`) requires `ADMIN_TOKEN` when it is set; when it is not, only a request from the machine itself is accepted (loopback socket address and no `X-Forwarded-For`, `fromLocalhost`, `api.ts:477-480`), so a hosted server without a token fails closed. The hosted blueprint (`render.yaml`) sets `ADMIN_TOKEN`.

### B5. Issue batches can be minted twice after a confirmation timeout (medium, fixed)

Fixed: `flush` (`api.ts:199-234`) requeues a batch only if it failed before `submit()`. Once submitted, a batch is recorded and never re-issued, even if confirmation times out (`api.ts:220-229`). Residual: the queue of not-yet-submitted issues is in memory, so a restart loses those few seconds of pending tickets.

### B6. The draw endpoint can only pay winners it issued tickets to (low, fixed)

Fixed: `settle` pays the winner at the address it issued to when it knows it, and otherwise at the enterprise address of the winner's key hash, which the validator accepts (`api.ts:366-374`).

### V1. Free scans could be claimed for any shop from anywhere (medium, mitigated)

`POST /api/scan` used to accept any shop slug from anyone, so a script with many fresh addresses could collect one free ticket per shop per address per day without visiting a shop (sybil scans), and the rate limit keyed on the first `X-Forwarded-For` value, which the client controls.

Mitigations (2026-12-12):
- Sticker token: each shop's QR is `/?local=<slug>&t=<token>`, where the token is the first 10 base32 characters of `HMAC(key, "sticker|" + slug)` and the key is `SHOP_TOKEN_SECRET`, or derived from `RAFFLE_SECRET` when that is unset (`stickerKey`, `stickerToken`, `stickerTokenValid`, `api.ts:157-179`). `/api/scan` refuses a missing or wrong token (`api.ts:583-604`). Admins get every shop's link from `GET /api/admin/sticker-links` to print stickers. For local testing, `/api/config` hands the tokens only to requests from the server's own machine.
- Per-shop daily cap: at most `SHOP_DAILY_SCAN_CAP` free scan tickets per shop per day (default 300, `scansToday`, `api.ts:509-516`).
- Cashier codes: at most `CODE_FAILS_PER_HOUR` wrong codes per IP per hour (default 10, `api.ts:493-505`), so the 6-digit codes can't be brute-forced.
- Client IP: rate limits read `X-Forwarded-For` only when `TRUST_PROXY=1` (set in `render.yaml`) and then take its last hop, the one the proxy itself added; otherwise they use the socket address (`clientIp`, `api.ts:467-474`).

Residual, accepted for the pilot: the token is static, so anyone with a photo of a sticker can still scan that shop from home with many addresses, up to the shop's daily cap (and only one ticket per address per shop per day, with funding capped by B3). Per-IP limits also don't stop a botnet. The real fix is a code that changes: a rotating QR on a shop screen, or a cashier confirmation for free scans as well as for purchases.

### V2. Entry-box min ada goes to whoever sweeps first (low, open)

An entry box holds the player's tickets plus about 1.5 ada of min ada, paid by the player. `EnterBatch` credits the tickets to the right player, but the transaction does not say where the boxes' ada goes, so whoever sweeps first (normally the backend, but anyone can build a valid sweep) keeps it. See also F15 and the measured costs below. Fix: have the sweep return each box's ada to its player, or have the backend fund the boxes. Being fixed in a separate on-chain change; open until that is deployed.

### V3. One server holds both draw secrets, and the operator can void after the sponsor's reveal (medium for the demo's trust story, accepted and disclosed)

In the demo, the same server holds `RAFFLE_SECRET` and `SPONSOR_SECRET` (B1), so the commit-reveal is only two-party when a real sponsor commits and reveals with its own secret and signs with its own wallet. Separately, even with a real sponsor, the operator reveals last: after the sponsor's on-chain reveal it can compute the winner and choose not to draw, then Void after the reveal deadline (F6). There is no operator bond. The outcome of such a void is that the prize returns to the sponsor, so the operator gains nothing directly, but it can veto a winner and players lose that week's entries. Production fixes: an operator bond that is lost on a void with entries, and letting anyone draw after the deadline once both secrets are known, or a randomness beacon.

## Off-chain builders (`off-chain/src/contract.ts`)

- Winner parity: `winnerOf` and `serialiseEntries` match the validator's `draw.winner` (definite-length CBOR map, keys as byte strings, positive integers), and `draw.entries_serialise_like_off_chain` pins the encoding.
- Validity ranges: Enter sets an upper bound at least 60 s before close (rounded down to a slot), Draw and Void set a lower bound 1 s in the past and refuse to build within 2 s of close. Both match the strict `is_entirely_before` and `is_entirely_after` checks.
- Prize lookup: fixed as part of F1 to skip UTxOs holding less than the promised prize.
- `openRaffle` now sets `recovery_time = reveal_deadline + 24 h` (it was `+ 1 ms`), so a late draw does not race the sponsor's `Cancel`.
- Yaci DevKit's address query sometimes reports a `dataHash` for an inline datum that is not the hash of the datum bytes, and Mesh then refuses the UTxO (this was the intermittent integration-test failure). `withConsistentDatum` drops such a hash; the ledger does not use it for inline datums.
- `enter` and `sweep` overestimate the minimum ada (60 bytes per entry against about 32 real), which is safe.
- Reference scripts: `deployReferenceScripts` parks the raffle, tickets and entry_box scripts at the address of a native script that can only be satisfied before slot 0, so nobody can ever spend or remove them. Builders use them when `Deployment.refScripts` is set and attach the scripts inline otherwise.
- `draw` now reads the sponsor's secret from the datum, and its old `sponsorSecretHex` argument is optional and only checked. The backend's `/api/admin/draw` (not changed here) must call `revealSponsor` with the sponsor wallet after close and before drawing, or the draw will refuse to build.
- On the Yaci devnet, a validity range ending more than a few minutes ahead is refused as `PastHorizon` (the devnet's short epochs). The builders end their ranges at most 10 minutes ahead, which is fine on preprod and mainnet; devnet tests use raffles that close within a few minutes.

## Known limitations

- Fairness assumes operator and sponsor do not collude and keep their secrets until close. A randomness oracle would remove that assumption.
- The operator can still veto a winner after the sponsor's reveal by not drawing (F6). Players then lose that week's tickets.
- Ticket supply is only as good as the issuer and the backend's anti-cheat rules (B2, B3, V1). A photographed sticker can still be scanned from home, up to the shop's daily cap (V1).
- In the demo one server holds both draw secrets, and the operator can void after seeing the sponsor's reveal (B1, V3).
- Entry-box min ada goes to whoever sweeps first (V2).
- The preprod deployment from commit `a15b37f` uses the old raffle validator. Both review rounds change the raffle hash, so the new validator needs a new deployment and the old raffles should be retired (F5 residual). The tickets hash is unchanged; `entry_box` is new.
- Junk UTxOs sent to the raffle address without a thread NFT can never be spent. That only costs whoever sent them.
- No external audit, no formal verification, and the devnet integration test covers only the happy path (plus the cap and the measurement run).

## Measured limits

Measured on the local Yaci devnet (protocol limits there match mainnet: 16,384 bytes per transaction, 16.5 M memory and 10 G steps per transaction) with `off-chain/src/measure.integration.test.ts` (`LA_VUELTA_MEASURE=1`), and with `aiken check` budget probes (`budget_*`) for the per-step costs. Players in boxes hold 10 tickets each; the number of tickets does not matter, only the number of distinct players.

**Players per raffle.** With reference scripts the measurement filled a raffle to **493 distinct players**; after that even a sweep of one box (16,389 bytes) or a single Enter (16,409 bytes) is over the size limit. Reveal at 493 players: 16,113 bytes, 2.39 M memory. Draw at 493 players: 2,474 bytes, 3.16 M memory, accepted by the ledger. So the size limit binds long before the draw's budget. With inline scripts the ceiling is roughly 200 players (estimate: about 9.6 KB of scripts in each Enter or sweep).

**Boxes per sweep.** Each box adds about 84 bytes and 0.2 M memory to a sweep; each player already in adds about 31 bytes and 13 k to 20 k memory.

| Scripts | Players already in | Largest sweep | Binding limit |
|---|---|---|---|
| Inline | 0 | 65 boxes (16,078 bytes, 12.7 M) | size (70 boxes = 16,738 bytes) |
| Reference | 0 | 80 boxes (7,681 bytes, 15.9 M), accepted by the ledger | memory |
| Reference | 80 | 70 boxes (9,262 bytes, 15.3 M) | memory |
| Reference | 260 | 60 boxes (13,997 bytes, 15.9 M) | memory |
| Reference | 320 to 410 | 30 boxes | size from here on |
| Reference | 440 to 455 | 15 boxes | size |
| Reference | 470 to 477 | 7 boxes | size |
| Reference | 484 to 492 | 3, then 1 box | size |

A safe default for the backend is sweeps of 50 boxes while under 300 players, and smaller after that; the off-chain `sweep` takes any list, and a too-large one fails to build rather than on-chain.

**Fees** (devnet, reference scripts, small raffle unless stated):

| Transaction | Fee | Size | Memory |
|---|---|---|---|
| Create one entry box (plain payment) | 0.174 ada | 319 bytes | none |
| Reclaim an entry box | 0.189 ada | 404 bytes | 26 k |
| Sweep, 2 boxes | 0.420 ada | 1,056 bytes | 0.79 M |
| Sweep, each extra box | about 0.020 ada | about 84 bytes | about 0.2 M |
| Single Enter | 0.387 ada | 1,065 bytes | 0.49 M |
| Sponsor reveal | 0.347 ada (1.19 ada at 493 players) | 921 bytes | 0.31 M |
| Draw | 0.441 ada (0.742 ada at 493 players) | 2,514 bytes | 0.60 M |
| Open with prize lock | 0.369 ada | 1,087 bytes | 0.43 M |

Each box also locks 1.5 ada of min ada, which the sweeper receives. A sweep of 50 boxes therefore costs about 1.34 ada in fees and returns 75 ada of box ada to the sweeper; the boxes' creators paid 50 x (0.174 + 1.5) ada.
