//// La Vuelta on-chain types. See `spec/la-vuelta.md` §3.

use aiken/crypto.{VerificationKeyHash}
use cardano/assets.{AssetName}
use cardano/transaction.{OutputReference}
use contracts_library/vesting/types.{VestingDatum}

/// Protocol configuration, stored in the ContractsLibrary settings UTxO.
pub type Config {
  /// Backend key that mints tickets after a confirmed scan or purchase.
  ticket_issuer: VerificationKeyHash,
  /// Key that opens, draws and voids raffles.
  operator: VerificationKeyHash,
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
