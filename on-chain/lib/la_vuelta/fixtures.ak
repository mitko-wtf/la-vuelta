//// Test fixtures for the La Vuelta validators. Used only by tests.

use aiken/crypto.{blake2b_256}
use aiken/interval
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/settings/types.{SettingsDatum} as settings_types
use contracts_library/vesting/types.{VestedAsset, VestingDatum}
use la_vuelta/model.{Config, EntryBox, RaffleDatum, SettingsValue}

// Script hashes and token names (28-byte hashes).
pub const settings_policy =
  #"5e7700000000000000000000000000000000000000000000000000aa"

/// ContractsLibrary settings NFT name ("settings").
pub const settings_token_name = "settings"

pub const ticket_policy =
  #"7c1c00000000000000000000000000000000000000000000000000bb"

/// The ContractsLibrary linear vesting validator hash (v0.2.0).
pub const vesting_hash =
  #"22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1"

/// The entry_box script (parameterised by the raffle hash).
pub const entry_box_hash =
  #"e7b000000000000000000000000000000000000000000000000000ee"

pub const raffle_hash =
  #"0aff00000000000000000000000000000000000000000000000000dd"

// Keys.
pub const operator = #"0b0000000000000000000000000000000000000000000000000000e1"

pub const issuer = #"155000000000000000000000000000000000000000000000000000e2"

pub const sponsor = #"5b0000000000000000000000000000000000000000000000000000e3"

pub const alice = #"a11ce0000000000000000000000000000000000000000000000000e4"

pub const bob = #"b0b000000000000000000000000000000000000000000000000000e5"

pub const week = "2026-W50"

pub const secret = "la vuelta secret for week 50"

pub const sponsor_secret = "sponsor secret for week 50"

pub const close_time = 5000

pub const reveal_deadline = 8000

pub const raffle_id =
  #"00000000000000000000000000000000000000000000000000000000000000f1"

pub fn config() -> Config {
  Config {
    ticket_issuer: VerificationKey(issuer),
    operator: VerificationKey(operator),
    max_tickets_per_player: 50,
  }
}

/// A script that stands in for a multisig or DAO in authorization tests.
pub const multisig_hash =
  #"3a1700000000000000000000000000000000000000000000000000ff"

pub fn out_ref(index: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"1111111111111111111111111111111111111111111111111111111111111111",
    output_index: index,
  }
}

/// The settings UTxO, passed as a reference input.
pub fn settings_input() -> Input {
  settings_input_with(config())
}

/// The settings UTxO holding `config`.
pub fn settings_input_with(config: Config) -> Input {
  Input {
    output_reference: out_ref(90),
    output: Output {
      address: address.from_script(settings_policy),
      value: assets.from_lovelace(2_000_000)
        |> assets.add(settings_policy, settings_token_name, 1),
      datum: InlineDatum(
        SettingsDatum {
          current: SettingsValue { config },
          next: None,
          next_apply: None,
        },
      ),
      reference_script: None,
    },
  }
}

pub fn prize() -> VestingDatum {
  VestingDatum {
    beneficiary: Script(raffle_hash),
    locker: VerificationKey(sponsor),
    vesting: [VestedAsset { policy: "", name: "", total: 100_000_000 }],
    start_time: 0,
    end_time: 1000,
    recovery_time: 10_000,
  }
}

pub fn raffle_datum(entries: Pairs<ByteArray, Int>, total: Int) -> RaffleDatum {
  RaffleDatum {
    raffle_id,
    label: "Noche de vermut para 6",
    week,
    close_time,
    reveal_deadline,
    commitment: blake2b_256(secret),
    sponsor_commitment: blake2b_256(sponsor_secret),
    prize: prize(),
    entries,
    total,
    sponsor_reveal: None,
  }
}

/// The same raffle after the sponsor has revealed its secret.
pub fn revealed(datum: RaffleDatum) -> RaffleDatum {
  RaffleDatum { ..datum, sponsor_reveal: Some(sponsor_secret) }
}

pub fn raffle_address() -> Address {
  address.from_script(raffle_hash)
}

pub fn raffle_output(datum: RaffleDatum) -> Output {
  Output {
    address: raffle_address(),
    value: assets.from_lovelace(5_000_000)
      |> assets.add(raffle_hash, raffle_id, 1),
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

pub fn raffle_input(datum: RaffleDatum) -> Input {
  Input { output_reference: out_ref(0), output: raffle_output(datum) }
}

pub fn prize_input(datum: VestingDatum) -> Input {
  Input {
    output_reference: out_ref(1),
    output: Output {
      address: address.from_script(vesting_hash),
      value: assets.from_lovelace(100_000_000),
      datum: InlineDatum(datum),
      reference_script: None,
    },
  }
}

pub fn wallet_input(owner: ByteArray, index: Int) -> Input {
  Input {
    output_reference: out_ref(index),
    output: Output {
      address: address.from_verification_key(owner),
      value: assets.from_lovelace(50_000_000),
      datum: transaction.NoDatum,
      reference_script: None,
    },
  }
}

pub fn pay_to(owner: ByteArray, lovelace: Int) -> Output {
  Output {
    address: address.from_verification_key(owner),
    value: assets.from_lovelace(lovelace),
    datum: transaction.NoDatum,
    reference_script: None,
  }
}

/// A validity range entirely before close.
pub fn before_close() -> interval.Interval {
  interval.between(1000, close_time - 1)
}

/// A validity range entirely after close but before the reveal deadline.
pub fn after_close() -> interval.Interval {
  interval.between(close_time + 1, reveal_deadline - 1)
}

/// A validity range entirely after the reveal deadline.
pub fn after_deadline() -> interval.Interval {
  interval.between(reveal_deadline + 1, reveal_deadline + 1000)
}

pub fn base_tx() -> Transaction {
  Transaction { ..placeholder, reference_inputs: [settings_input()] }
}

/// An entry box for `player` in this raffle holding `tickets` of `week`.
pub fn box_input(player: ByteArray, tickets: Int, index: Int) -> Input {
  Input {
    output_reference: out_ref(index),
    output: Output {
      address: address.from_script(entry_box_hash),
      value: assets.from_lovelace(1_500_000)
        |> assets.add(ticket_policy, week, tickets),
      datum: InlineDatum(EntryBox { player, raffle_id }),
      reference_script: None,
    },
  }
}
