//// Random inputs for the property tests in `utils.ak` and `draw.ak`. Used
//// only by tests.

use aiken/builtin
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/fuzz
use aiken/primitive/bytearray
use aiken/primitive/int

/// A 28-byte player key. Keys are ordered like their index, and only 16 of
/// them exist, so random lists name the same player often.
pub fn key(i: Int) -> VerificationKeyHash {
  bytearray.concat(
    bytearray.from_int_big_endian(i * 16 + 3, 1),
    #"00000000000000000000000000000000000000000000000000c0de",
  )
}

/// A player index (0 to 15).
pub fn player() -> Fuzzer<Int> {
  fuzz.int_between(0, 15)
}

/// Credits as a sweep collects them: any order, the same player any number
/// of times, 1 to 20 tickets each.
pub fn credits() -> Fuzzer<Pairs<VerificationKeyHash, Int>> {
  fuzz.list_between(
    fuzz.map2(player(), fuzz.int_between(1, 20), fn(p, t) { Pair(key(p), t) }),
    0,
    30,
  )
}

/// A raffle's entries: sorted by key, one pair per player, positive counts.
/// Built without the code under test.
pub fn entries_between(
  min: Int,
  max: Int,
) -> Fuzzer<Pairs<VerificationKeyHash, Int>> {
  let players <- fuzz.and_then(fuzz.set_between(player(), min, max))
  let counts <- fuzz.map(fuzz.list_between(fuzz.int_between(1, 10), 16, 16))
  list.sort(players, int.compare)
    |> list.indexed_map(
        fn(i, p) {
          expect Some(n) = list.at(counts, i)
          Pair(key(p), n)
        },
      )
}

pub fn entries() -> Fuzzer<Pairs<VerificationKeyHash, Int>> {
  entries_between(0, 12)
}

/// Sum of the counts.
pub fn total(pairs: Pairs<VerificationKeyHash, Int>) -> Int {
  list.foldl(pairs, 0, fn(Pair(_, n), sum) { n + sum })
}

/// Keys strictly ascending (sorted, no duplicates).
pub fn strictly_sorted(pairs: Pairs<VerificationKeyHash, a>) -> Bool {
  when pairs is {
    [Pair(a, _), Pair(b, x), ..rest] ->
      builtin.less_than_bytearray(a, b) && strictly_sorted([Pair(b, x), ..rest])
    _ -> True
  }
}

/// Keys ascending, duplicates allowed.
pub fn sorted(pairs: Pairs<VerificationKeyHash, a>) -> Bool {
  when pairs is {
    [Pair(a, _), Pair(b, x), ..rest] ->
      builtin.less_than_equals_bytearray(a, b) && sorted([Pair(b, x), ..rest])
    _ -> True
  }
}
