//// Shared helpers for the La Vuelta validators.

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

/// Add `amount` to `player`'s entry, keeping the original order and appending
/// new players at the end. Returns the updated entries and the player's new
/// count.
pub fn add_entry(
  entries: Pairs<VerificationKeyHash, Int>,
  player: VerificationKeyHash,
  amount: Int,
) -> (Pairs<VerificationKeyHash, Int>, Int) {
  when entries is {
    [] -> ([Pair(player, amount)], amount)
    [Pair(p, c), ..rest] ->
      if p == player {
        ([Pair(p, c + amount), ..rest], c + amount)
      } else {
        let (updated, count) = add_entry(rest, player, amount)
        ([Pair(p, c), ..updated], count)
      }
  }
}

// ---------------------------------- tests -----------------------------------

test add_entry_new_player_appends() {
  add_entry([Pair(#"aa", 3)], #"bb", 2) == ([Pair(#"aa", 3), Pair(#"bb", 2)], 2)
}

test add_entry_existing_player_keeps_order() {
  add_entry([Pair(#"aa", 3), Pair(#"bb", 2)], #"aa", 4) == (
    [Pair(#"aa", 7), Pair(#"bb", 2)],
    7,
  )
}

test value_covers_more_is_fine() {
  value_covers(assets.from_lovelace(5), assets.from_lovelace(4))
}

test value_covers_less_fails() {
  !value_covers(assets.from_lovelace(3), assets.from_lovelace(4))
}
