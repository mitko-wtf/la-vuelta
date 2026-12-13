//// Winner selection for the commit-reveal draw. See `spec/la-vuelta.md` §4.3.

use aiken/cbor
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash, blake2b_256}
use aiken/fuzz
use aiken/primitive/bytearray
use la_vuelta/fuzzers

/// The random number the draw uses: a hash of both revealed secrets and the
/// frozen entry list. Both secrets are committed before any entry, and the
/// entry list is fixed at close, so nobody can change the result at draw
/// time, and the operator alone can't predict it while entries are open.
pub fn draw_seed(
  secret: ByteArray,
  sponsor_secret: ByteArray,
  entries: Pairs<VerificationKeyHash, Int>,
) -> Int {
  bytearray.concat(secret, bytearray.concat(sponsor_secret, cbor.serialise(entries)))
    |> blake2b_256
    |> bytearray.to_int_big_endian
}

/// Pick the winner for ticket index `r` (0 <= r < total). Entries are walked
/// in order and the first player whose running total exceeds `r` wins, so each
/// ticket is equally likely.
pub fn pick(entries: Pairs<VerificationKeyHash, Int>, r: Int) -> VerificationKeyHash {
  when entries is {
    [] -> fail @"no entries"
    [Pair(player, count), ..rest] ->
      if r < count {
        player
      } else {
        pick(rest, r - count)
      }
  }
}

/// The winner of a raffle with these entries and this revealed secret.
pub fn winner(
  secret: ByteArray,
  sponsor_secret: ByteArray,
  entries: Pairs<VerificationKeyHash, Int>,
  total: Int,
) -> VerificationKeyHash {
  pick(entries, draw_seed(secret, sponsor_secret, entries) % total)
}

// ---------------------------------- tests -----------------------------------

const alice = #"aa"

const bob = #"bb"

const carol = #"cc"

test pick_first_ticket_goes_to_first_player() {
  pick([Pair(alice, 3), Pair(bob, 2)], 0) == alice
}

test pick_last_ticket_of_first_player() {
  pick([Pair(alice, 3), Pair(bob, 2)], 2) == alice
}

test pick_boundary_moves_to_next_player() {
  pick([Pair(alice, 3), Pair(bob, 2)], 3) == bob
}

test pick_last_ticket_overall() {
  pick([Pair(alice, 3), Pair(bob, 2), Pair(carol, 1)], 5) == carol
}

test pick_out_of_range_fails() fail {
  pick([Pair(alice, 3), Pair(bob, 2)], 5) == bob
}

test winner_is_deterministic() {
  let entries = [Pair(alice, 10), Pair(bob, 40), Pair(carol, 1)]
  winner("secret", "sponsor", entries, 51) == winner("secret", "sponsor", entries, 51)
}

test winner_always_an_entrant(secret via fuzz_bytes()) {
  let entries = [Pair(alice, 10), Pair(bob, 40), Pair(carol, 1)]
  let w = winner(secret, "sponsor", entries, 51)
  w == alice || w == bob || w == carol
}

fn fuzz_bytes() -> Fuzzer<ByteArray> {
  fuzz.bytearray_between(1, 64)
}

test entries_serialise_like_off_chain() {
  // Mirrors `serialiseEntries` in off-chain/src/contract.test.ts, so the
  // winner the app computes is the winner the validator checks.
  let a = #"a11ce0000000000000000000000000000000000000000000000000e4"
  let b = #"b0b000000000000000000000000000000000000000000000000000e5"
  cbor.serialise([Pair(a, 30), Pair(b, 20)]) == bytearray.concat(
    #"a2581c",
    bytearray.concat(
      a,
      bytearray.concat(#"181e581c", bytearray.concat(b, #"14")),
    ),
  )
}

// ------------------------------------------------------------- properties
// Random entry lists (sorted, one pair per player, 1 to 10 tickets each).

/// Entries and a ticket index `r` with `0 <= r < total`.
fn entries_and_index() -> Fuzzer<(Pairs<VerificationKeyHash, Int>, Int)> {
  let entries <- fuzz.and_then(fuzzers.entries_between(1, 12))
  let r <- fuzz.map(fuzz.int_between(0, fuzzers.total(entries) - 1))
  (entries, r)
}

/// The owner of ticket `r`, found a different way: the entry whose range
/// `[start, start + count)` holds `r`.
fn owner(entries: Pairs<VerificationKeyHash, Int>, r: Int) -> VerificationKeyHash {
  let ranges =
    list.foldl(
      entries,
      ([], 0),
      fn(Pair(p, n), acc) {
        let (out, start) = acc
        ([(p, start, start + n), ..out], start + n)
      },
    ).1st
  expect Some((p, _, _)) =
    list.find(ranges, fn(range) { range.2nd <= r && r < range.3rd })
  p
}

test prop_pick_returns_an_entrant(input via entries_and_index()) {
  let (entries, r) = input
  let w = pick(entries, r)
  list.any(entries, fn(Pair(p, _)) { p == w })
}

test prop_pick_is_the_owner_of_the_ticket(input via entries_and_index()) {
  let (entries, r) = input
  pick(entries, r) == owner(entries, r)
}

/// Each player's first and last ticket go to that player, so moving across
/// a boundary moves to the next player.
test prop_pick_respects_boundaries(
  entries via fuzzers.entries_between(1, 12),
) {
  list.foldl(
    entries,
    (True, 0),
    fn(Pair(p, n), acc) {
      let (ok, start) = acc
      (ok && pick(entries, start) == p && pick(entries, start + n - 1) == p, start + n)
    },
  ).1st
}

/// Fairness: over every ticket index, each player wins exactly as many
/// indices as they have tickets.
test prop_pick_wins_in_proportion_to_tickets(
  entries via fuzzers.entries_between(1, 8),
) {
  let winners = list.map(list.range(0, fuzzers.total(entries) - 1), fn(r) { pick(entries, r) })
  list.all(entries, fn(Pair(p, n)) { list.count(winners, fn(w) { w == p }) == n })
}

/// The draw's winner is always an entrant, for random secrets and lists.
test prop_winner_is_an_entrant(
  input via fuzz.both(fuzz.bytearray_between(1, 64), fuzzers.entries_between(1, 12)),
) {
  let (secret, entries) = input
  let w = winner(secret, "sponsor", entries, fuzzers.total(entries))
  list.any(entries, fn(Pair(p, _)) { p == w })
}
