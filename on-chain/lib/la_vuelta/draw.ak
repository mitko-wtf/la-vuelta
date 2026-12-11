//// Winner selection for the commit-reveal draw. See `spec/la-vuelta.md` §4.3.

use aiken/cbor
use aiken/crypto.{VerificationKeyHash, blake2b_256}
use aiken/fuzz
use aiken/primitive/bytearray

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
