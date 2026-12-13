//// Shared helpers for the La Vuelta validators.

use aiken/builtin
use aiken/cbor
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/fuzz
use aiken/primitive/bytearray
use cardano/address.{Address, Credential, Script, VerificationKey}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{Input, Output, Transaction}
use la_vuelta/fuzzers
use contracts_library/settings/utils.{get_settings_datum}
use contracts_library/vesting/types.{VestedAsset}
use la_vuelta/model.{Config, SettingsValue}

/// Read the protocol config from the settings UTxO passed as a reference
/// input. `settings_policy` and `settings_token_name` must be validator
/// parameters (see ContractsLibrary `get_settings_datum`).
pub fn read_config(
  tx: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> Config {
  let settings = get_settings_datum(tx, settings_policy, settings_token_name)
  expect value: SettingsValue = settings.current
  value.config
}

/// Inputs whose payment credential is `credential`.
pub fn inputs_at(inputs: List<Input>, credential: Credential) -> List<Input> {
  list.filter(
    inputs,
    fn(input) { input.output.address.payment_credential == credential },
  )
}

/// Outputs whose payment credential is `credential`.
pub fn outputs_at(outputs: List<Output>, credential: Credential) -> List<Output> {
  list.filter(
    outputs,
    fn(output) { output.address.payment_credential == credential },
  )
}

/// Total value paid to a verification key, whatever its stake part.
pub fn paid_to_key(outputs: List<Output>, key: VerificationKeyHash) -> Assets {
  outputs_at(outputs, VerificationKey(key))
    |> list.foldl(assets.zero, fn(output, acc) { assets.merge(acc, output.value) })
}

/// Does `left` hold at least every asset quantity in `right` (ada included)?
pub fn value_covers(left: Assets, right: Assets) -> Bool {
  assets.flatten(right)
    |> list.all(
        fn(asset) {
          let (policy, name, quantity) = asset
          assets.quantity_of(left, policy, name) >= quantity
        },
      )
}

/// The assets a vesting datum promises in total (`vesting` totals). A prize
/// UTxO can hold less than this, since anyone can pay to the vesting address
/// with any datum, so a draw checks the winner gets at least this much too.
pub fn promised(vesting: List<VestedAsset>) -> Assets {
  list.foldl(
    vesting,
    assets.zero,
    fn(asset, acc) { assets.add(acc, asset.policy, asset.name, asset.total) },
  )
}

/// Same address (payment and stake parts).
pub fn same_address(a: Address, b: Address) -> Bool {
  a == b
}

/// Add `amount` to `player`'s entry. Entries are kept sorted by player key
/// (ascending bytes), so a new player is inserted in place. Fails if the
/// player's new count is above `cap`.
pub fn add_entry(
  entries: Pairs<VerificationKeyHash, Int>,
  player: VerificationKeyHash,
  amount: Int,
  cap: Int,
) -> Pairs<VerificationKeyHash, Int> {
  when entries is {
    [] -> {
      expect amount <= cap
      [Pair(player, amount)]
    }
    [Pair(p, c), ..rest] ->
      if p == player {
        expect c + amount <= cap
        [Pair(p, c + amount), ..rest]
      } else if builtin.less_than_bytearray(player, p) {
        expect amount <= cap
        [Pair(player, amount), ..entries]
      } else {
        [Pair(p, c), ..add_entry(rest, player, amount, cap)]
      }
  }
}

/// Sort credits by player key (merge sort, O(n log n)). Duplicate players
/// stay as separate, adjacent pairs; `merge_entries` and `group_credits` add
/// them up. Generic in the value, so a sweep can sort tickets and lovelace
/// together.
pub fn sort_credits(credits: Pairs<VerificationKeyHash, a>) -> Pairs<VerificationKeyHash, a> {
  when credits is {
    [] -> []
    [_] -> credits
    _ -> {
      let (left, right) = halve(credits, [], [])
      merge_sorted(sort_credits(left), sort_credits(right))
    }
  }
}

fn halve(
  xs: Pairs<VerificationKeyHash, a>,
  a: Pairs<VerificationKeyHash, a>,
  b: Pairs<VerificationKeyHash, a>,
) -> (Pairs<VerificationKeyHash, a>, Pairs<VerificationKeyHash, a>) {
  when xs is {
    [] -> (a, b)
    [x, ..rest] -> halve(rest, b, [x, ..a])
  }
}

fn merge_sorted(
  a: Pairs<VerificationKeyHash, a>,
  b: Pairs<VerificationKeyHash, a>,
) -> Pairs<VerificationKeyHash, a> {
  when a is {
    [] -> b
    [Pair(ka, va), ..ra] ->
      when b is {
        [] -> a
        [Pair(kb, vb), ..rb] ->
          if builtin.less_than_bytearray(kb, ka) {
            [Pair(kb, vb), ..merge_sorted(a, rb)]
          } else {
            [Pair(ka, va), ..merge_sorted(ra, b)]
          }
      }
  }
}

/// What one sweep owes one player: the tickets their boxes hold (credited to
/// their entry) and the lovelace those boxes hold (paid back to them).
pub type Credit {
  tickets: Int,
  lovelace: Int,
}

/// Settle a sweep's credits, sorted by player (`sort_credits`; a player may
/// appear more than once): add up each player's tickets and lovelace, check
/// that `outputs` pays each player back at least their lovelace, and return
/// the tickets, one pair per player, still sorted.
///
/// A refund is an output whose payment credential is the player's key (any
/// stake part). Refunds must appear in the same order as the players
/// (ascending key), with any other outputs in between, so this is one pass
/// over the outputs, and each player's refund is a different output. Fails if
/// a refund is missing or short.
pub fn settle_credits(
  sorted: Pairs<VerificationKeyHash, Credit>,
  outputs: List<Output>,
) -> Pairs<VerificationKeyHash, Int> {
  when sorted is {
    [] -> []
    [Pair(player, credit), ..rest] ->
      settle_player(player, credit.tickets, credit.lovelace, rest, outputs)
  }
}

fn settle_player(
  player: VerificationKeyHash,
  tickets: Int,
  lovelace: Int,
  rest: Pairs<VerificationKeyHash, Credit>,
  outputs: List<Output>,
) -> Pairs<VerificationKeyHash, Int> {
  when rest is {
    [] ->
      if refunds_paid(outputs, [Pair(player, Credit { tickets, lovelace })]) {
        [Pair(player, tickets)]
      } else {
        fail @"entry box refund missing"
      }
    [Pair(next, credit), ..more] ->
      if next == player {
        settle_player(
          player,
          tickets + credit.tickets,
          lovelace + credit.lovelace,
          more,
          outputs,
        )
      } else {
        [
          Pair(player, tickets),
          ..settle_player(
            next,
            credit.tickets,
            credit.lovelace,
            more,
            after_refund(outputs, player, lovelace),
          )
        ]
      }
  }
}

/// The outputs after the first one that pays `player`'s key at least
/// `lovelace`. Fails if there is none.
fn after_refund(
  outputs: List<Output>,
  player: VerificationKeyHash,
  lovelace: Int,
) -> List<Output> {
  when outputs is {
    [] -> fail @"entry box refund missing"
    [output, ..more] ->
      if pays(output, player, lovelace) {
        more
      } else {
        after_refund(more, player, lovelace)
      }
  }
}

fn pays(output: Output, player: VerificationKeyHash, lovelace: Int) -> Bool {
  when output.address.payment_credential is {
    VerificationKey(key) ->
      key == player && assets.lovelace_of(output.value) >= lovelace
    Script(_) -> False
  }
}

/// Every player in `owed` (sorted, one credit per player) is paid back at
/// least their lovelace by an output to their key, in order (see
/// `settle_credits`). Used by tests and as the last step of a settlement.
pub fn refunds_paid(
  outputs: List<Output>,
  owed: Pairs<VerificationKeyHash, Credit>,
) -> Bool {
  when owed is {
    [] -> True
    [Pair(player, credit), ..rest] ->
      when outputs is {
        [] -> False
        [output, ..more] ->
          if pays(output, player, credit.lovelace) {
            refunds_paid(more, rest)
          } else {
            refunds_paid(more, owed)
          }
      }
  }
}

/// Merge `credits` (sorted by key; the same player may appear more than
/// once) into the sorted `entries` in one pass, failing if any player ends
/// above `cap`. The result is sorted with one pair per player.
pub fn merge_entries(
  entries: Pairs<VerificationKeyHash, Int>,
  credits: Pairs<VerificationKeyHash, Int>,
  cap: Int,
) -> Pairs<VerificationKeyHash, Int> {
  when credits is {
    [] -> entries
    [Pair(q, t), ..more] ->
      when entries is {
        [] -> {
          expect t <= cap
          merge_entries([Pair(q, t)], more, cap)
        }
        [Pair(p, c), ..rest] ->
          if p == q {
            expect c + t <= cap
            merge_entries([Pair(p, c + t), ..rest], more, cap)
          } else if builtin.less_than_bytearray(p, q) {
            [Pair(p, c), ..merge_entries(rest, credits, cap)]
          } else {
            expect t <= cap
            merge_entries([Pair(q, t), ..entries], more, cap)
          }
      }
  }
}

// ---------------------------------- tests -----------------------------------

test add_entry_new_player_goes_in_key_order() {
  add_entry([Pair(#"aa", 3), Pair(#"cc", 1)], #"bb", 2, 50) == [
    Pair(#"aa", 3),
    Pair(#"bb", 2),
    Pair(#"cc", 1),
  ]
}

test add_entry_new_player_first() {
  add_entry([Pair(#"bb", 3)], #"aa", 2, 50) == [Pair(#"aa", 2), Pair(#"bb", 3)]
}

test add_entry_existing_player() {
  add_entry([Pair(#"aa", 3), Pair(#"bb", 2)], #"aa", 4, 50) == [
    Pair(#"aa", 7),
    Pair(#"bb", 2),
  ]
}

test add_entry_over_the_cap() fail {
  add_entry([Pair(#"aa", 48)], #"aa", 4, 50) == []
}

test merge_entries_interleaves() {
  merge_entries(
    [Pair(#"aa", 1), Pair(#"cc", 1)],
    [Pair(#"00", 5), Pair(#"bb", 2), Pair(#"cc", 3), Pair(#"dd", 4)],
    50,
  ) == [
    Pair(#"00", 5),
    Pair(#"aa", 1),
    Pair(#"bb", 2),
    Pair(#"cc", 4),
    Pair(#"dd", 4),
  ]
}

test merge_entries_over_the_cap() fail {
  merge_entries([Pair(#"aa", 45)], [Pair(#"aa", 6)], 50) == []
}

test value_covers_more_is_fine() {
  value_covers(assets.from_lovelace(5), assets.from_lovelace(4))
}

test value_covers_less_fails() {
  !value_covers(assets.from_lovelace(3), assets.from_lovelace(4))
}

test sort_credits_sorts() {
  sort_credits([Pair(#"cc", 1), Pair(#"aa", 1), Pair(#"bb", 1), Pair(#"aa", 2)]) == [
    Pair(#"aa", 1),
    Pair(#"aa", 2),
    Pair(#"bb", 1),
    Pair(#"cc", 1),
  ] || sort_credits(
    [Pair(#"cc", 1), Pair(#"aa", 1), Pair(#"bb", 1), Pair(#"aa", 2)],
  ) == [Pair(#"aa", 2), Pair(#"aa", 1), Pair(#"bb", 1), Pair(#"cc", 1)]
}

test merge_entries_adds_up_duplicates() {
  merge_entries(
    [Pair(#"bb", 1)],
    [Pair(#"aa", 2), Pair(#"aa", 3), Pair(#"bb", 4), Pair(#"bb", 5)],
    50,
  ) == [Pair(#"aa", 5), Pair(#"bb", 10)]
}

test merge_entries_duplicates_over_the_cap() fail {
  merge_entries([], [Pair(#"aa", 30), Pair(#"aa", 30)], 50) == []
}

// ------------------------------------------------------------- properties
// Fuzzed with random entry lists and random credits (the same player often
// several times, in any order). `add_entry`, one credit at a time, is the
// simple reference that `merge_entries` (one pass over sorted credits) must
// agree with.

/// A cap no random input reaches, for the properties about merging itself.
const no_cap = 1_000_000

fn one_by_one(
  entries: Pairs<VerificationKeyHash, Int>,
  credits: Pairs<VerificationKeyHash, Int>,
  cap: Int,
) -> Pairs<VerificationKeyHash, Int> {
  list.foldl(credits, entries, fn(Pair(p, t), acc) { add_entry(acc, p, t, cap) })
}

fn entries_and_credits() -> Fuzzer<
  (Pairs<VerificationKeyHash, Int>, Pairs<VerificationKeyHash, Int>),
> {
  fuzz.both(fuzzers.entries(), fuzzers.credits())
}

test prop_merge_entries_equals_add_entry_one_by_one(
  input via entries_and_credits(),
) {
  let (entries, credits) = input
  merge_entries(entries, sort_credits(credits), no_cap) == one_by_one(
    entries,
    credits,
    no_cap,
  )
}

test prop_merge_entries_strictly_sorted_unique_keys(
  input via entries_and_credits(),
) {
  let (entries, credits) = input
  fuzzers.strictly_sorted(merge_entries(entries, sort_credits(credits), no_cap))
}

test prop_merge_entries_preserves_the_ticket_sum(
  input via entries_and_credits(),
) {
  let (entries, credits) = input
  fuzzers.total(merge_entries(entries, sort_credits(credits), no_cap)) == fuzzers.total(
    entries,
  ) + fuzzers.total(credits)
}

/// Every player who had an entry or got a credit has exactly one pair.
test prop_merge_entries_keeps_every_player(input via entries_and_credits()) {
  let (entries, credits) = input
  let merged = merge_entries(entries, sort_credits(credits), no_cap)
  list.all(
    list.concat(entries, credits),
    fn(Pair(p, _)) { list.count(merged, fn(Pair(q, _)) { q == p }) == 1 },
  )
}

/// With a real cap: when no player ends above it, merging succeeds and still
/// agrees with entering one credit at a time (which checks the cap at every
/// step). Inputs where some player would end above it are not checked here;
/// `merge_entries_over_the_cap` and friends show those fail.
test prop_merge_entries_with_a_cap(input via entries_and_credits()) {
  let (entries, credits) = input
  let cap = 40
  let totals = one_by_one(entries, credits, no_cap)
  if list.all(totals, fn(Pair(_, n)) { n <= cap }) {
    merge_entries(entries, sort_credits(credits), cap) == totals
  } else {
    True
  }
}

test prop_sort_credits_sorts_and_keeps_every_credit(
  credits via fuzzers.credits(),
) {
  let sorted = sort_credits(credits)
  and {
    fuzzers.sorted(sorted),
    list.length(sorted) == list.length(credits),
    // Same multiset: the same totals per player.
    one_by_one([], sorted, no_cap) == one_by_one([], credits, no_cap),
  }
}

// Refunds in a sweep: random boxes (player, tickets, lovelace), the outputs
// a correct sweep makes (one refund per player, in key order, with unrelated
// outputs in between), and the same outputs with one refund removed or short.

fn boxes() -> Fuzzer<Pairs<VerificationKeyHash, Credit>> {
  fuzz.list_between(
    fuzz.map3(
      fuzzers.player(),
      fuzz.int_between(1, 20),
      fuzz.int_between(1_000_000, 3_000_000),
      fn(p, t, l) { Pair(fuzzers.key(p), Credit { tickets: t, lovelace: l }) },
    ),
    1,
    25,
  )
}

/// What each player is owed, aggregated by the reference `add_entry`.
fn owed(
  credits: Pairs<VerificationKeyHash, Credit>,
) -> Pairs<VerificationKeyHash, Int> {
  list.foldl(
    credits,
    [],
    fn(Pair(p, c), acc) { add_entry(acc, p, c.lovelace, 1_000_000_000_000) },
  )
}

fn pay(key: VerificationKeyHash, lovelace: Int) -> Output {
  Output {
    address: address.from_verification_key(key),
    value: assets.from_lovelace(lovelace),
    datum: transaction.NoDatum,
    reference_script: None,
  }
}

/// The sweeper's change, between refunds.
fn noise() -> Output {
  Output {
    address: address.from_verification_key(#"0b0b"),
    value: assets.from_lovelace(50_000_000),
    datum: transaction.NoDatum,
    reference_script: None,
  }
}

fn refund_outputs(owed: Pairs<VerificationKeyHash, Int>) -> List<Output> {
  list.foldr(owed, [], fn(Pair(p, l), acc) { [noise(), pay(p, l), ..acc] })
}

fn as_credits(
  owed: Pairs<VerificationKeyHash, Int>,
) -> Pairs<VerificationKeyHash, Credit> {
  list.map(owed, fn(Pair(p, l)) { Pair(p, Credit { tickets: 0, lovelace: l }) })
}

test prop_settle_credits_with_exact_refunds(credits via boxes()) {
  let tickets =
    list.map(credits, fn(Pair(p, c)) { Pair(p, c.tickets) })
  settle_credits(sort_credits(credits), refund_outputs(owed(credits))) == one_by_one(
    [],
    tickets,
    no_cap,
  )
}

fn boxes_and_a_player() -> Fuzzer<(Pairs<VerificationKeyHash, Credit>, Int)> {
  let credits <- fuzz.and_then(boxes())
  let (i, _) <- fuzz.map(fuzz.pick(owed(credits)))
  (credits, i)
}

/// Remove any one player's refund, or make it one lovelace short, and the
/// refunds no longer check out.
test prop_refunds_paid_needs_every_refund(input via boxes_and_a_player()) {
  let (credits, i) = input
  let owed = owed(credits)
  let missing = list.concat(list.take(owed, i), list.drop(owed, i + 1))
  let short =
    list.indexed_map(
      owed,
      fn(j, Pair(p, l)) {
        if j == i {
          Pair(p, l - 1)
        } else {
          Pair(p, l)
        }
      },
    )
  and {
    refunds_paid(refund_outputs(owed), as_credits(owed)),
    !refunds_paid(refund_outputs(missing), as_credits(owed)),
    !refunds_paid(refund_outputs(short), as_credits(owed)),
  }
}

/// Mirrors "config datum" in off-chain/src/contract.test.ts, so the settings
/// datum the off-chain code writes is the `Config` the validators read.
test config_serialises_like_off_chain() {
  let alice = #"a11ce0000000000000000000000000000000000000000000000000e4"
  let op = #"0b0000000000000000000000000000000000000000000000000000e1"
  let value =
    SettingsValue {
      config: Config {
        ticket_issuer: VerificationKey(alice),
        operator: Script(op),
        max_tickets_per_player: 50,
      },
    }
  cbor.serialise(value) == bytearray.concat(
    #"d8799fd8799fd8799f581c",
    bytearray.concat(
      alice,
      bytearray.concat(#"ffd87a9f581c", bytearray.concat(op, #"ff1832ffff")),
    ),
  )
}
