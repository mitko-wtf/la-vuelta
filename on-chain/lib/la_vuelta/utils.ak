//// Shared helpers for the La Vuelta validators.

use aiken/builtin
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Address, Credential, VerificationKey}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{Input, Output, Transaction}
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
/// stay as separate, adjacent pairs; `merge_entries` adds them up.
pub fn sort_credits(
  credits: Pairs<VerificationKeyHash, Int>,
) -> Pairs<VerificationKeyHash, Int> {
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
  xs: Pairs<VerificationKeyHash, Int>,
  a: Pairs<VerificationKeyHash, Int>,
  b: Pairs<VerificationKeyHash, Int>,
) -> (Pairs<VerificationKeyHash, Int>, Pairs<VerificationKeyHash, Int>) {
  when xs is {
    [] -> (a, b)
    [x, ..rest] -> halve(rest, b, [x, ..a])
  }
}

fn merge_sorted(
  a: Pairs<VerificationKeyHash, Int>,
  b: Pairs<VerificationKeyHash, Int>,
) -> Pairs<VerificationKeyHash, Int> {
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
