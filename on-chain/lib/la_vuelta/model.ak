//// La Vuelta on-chain types. See `spec/la-vuelta.md` §3.

use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Credential}
use cardano/assets.{AssetName}
use cardano/transaction.{OutputReference}
use contracts_library/vesting/types.{VestingDatum}

/// Protocol configuration, stored in the ContractsLibrary settings UTxO.
/// The two roles are ContractsLibrary pluggable-authorization credentials
/// (`contracts_library/authorization.is_authorized`): a key signs, a script
/// runs as a withdraw-0. Either can be swapped (say, for a multisig) with a
/// settings update, without redeploying the validators.
pub type Config {
  /// Who mints tickets after a confirmed scan or purchase (the backend).
  ticket_issuer: Credential,
  /// Who opens and voids raffles.
  operator: Credential,
  /// Maximum tickets one player may enter into one raffle.
  max_tickets_per_player: Int,
}

/// The settings `current` value. A single-field constructor, so it also
/// satisfies the ContractsLibrary `settings_typed` shape (`Constr(0, [_])`).
pub type SettingsValue {
  config: Config,
}

/// Redeemer for the tickets minting policy.
pub type TicketAction {
  Issue
  Burn
}

/// State of one raffle, held inline at the raffle script address next to its
/// thread NFT.
pub type RaffleDatum {
  raffle_id: AssetName,
  label: ByteArray,
  week: AssetName,
  close_time: Int,
  reveal_deadline: Int,
  /// Operator's commitment: `blake2b_256(secret)`.
  commitment: ByteArray,
  /// Sponsor's commitment: `blake2b_256(sponsor_secret)`. The sponsor signs
  /// the raffle opening, so the operator cannot choose this one.
  sponsor_commitment: ByteArray,
  prize: VestingDatum,
  entries: Pairs<VerificationKeyHash, Int>,
  total: Int,
  /// The sponsor's secret, published on-chain after close and before the
  /// reveal deadline (`Reveal`). `None` until then. The sponsor reveals first,
  /// before anyone knows the operator's secret, so it can't abort on the
  /// result.
  sponsor_reveal: Option<ByteArray>,
}

/// Redeemer for spending a raffle state UTxO.
pub type RaffleSpend {
  /// A player burns `amount` tickets and adds them to their entry.
  Enter { player: VerificationKeyHash, amount: Int }
  /// Draw or void. Validated by the raffle's withdraw-0 handler.
  Settle
  /// The sponsor publishes its secret into the datum, after close.
  Reveal { sponsor_secret: ByteArray }
  /// Sweep entry boxes into the raffle: every other script input is a box for
  /// this raffle, and its tickets are added to its player's entry.
  EnterBatch
}

/// Datum of an entry box: a UTxO at the `entry_box` script holding a player's
/// tickets for one raffle until they are swept in (or reclaimed).
pub type EntryBox {
  player: VerificationKeyHash,
  raffle_id: AssetName,
}

/// Redeemer for spending an entry box.
pub type EntryBoxAction {
  /// The player takes the box back. Any time.
  Reclaim
  /// The box is swept into its raffle by an `EnterBatch` spend of that
  /// raffle's state in the same transaction.
  Sweep
}

/// Redeemer for the raffle thread NFT policy.
pub type RaffleMint {
  /// Mint the thread NFT. Its name is `blake2b_256(serialise(seed))`, and
  /// `seed` must be spent by this transaction, so the name is unique.
  Open { seed: OutputReference }
  CloseThread
}

/// Redeemer for the raffle withdraw-0 handler.
pub type RaffleWithdraw {
  /// The operator reveals its secret. The sponsor's secret is already in the
  /// datum (`sponsor_reveal`); neither party alone fixes the result.
  Draw { secret: ByteArray }
  Void
}
