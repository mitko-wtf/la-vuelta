//// Tickets minting policy. See `spec/la-vuelta.md` §3.2 and §4.5.
//// Only the ticket issuer named in the settings UTxO can create tickets.
//// Anyone can burn tickets they hold (that is how raffle entries work).

use aiken/collection/dict
use aiken/collection/list
use cardano/address.{Script, VerificationKey}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}
use contracts_library/authorization
use la_vuelta/fixtures as fx
use la_vuelta/model.{Burn, Issue, TicketAction}
use la_vuelta/model
use la_vuelta/utils.{read_config}

validator tickets(settings_policy: PolicyId, settings_token_name: AssetName) {
  mint(redeemer: TicketAction, policy_id: PolicyId, tx: Transaction) {
    let minted = assets.tokens(tx.mint, policy_id) |> dict.to_pairs
    expect minted != []
    when redeemer is {
      Issue -> {
        let config = read_config(tx, settings_policy, settings_token_name)
        and {
          authorization.is_authorized(
            config.ticket_issuer,
            tx.extra_signatories,
            tx.withdrawals,
          ),
          list.all(minted, fn(Pair(_, quantity)) { quantity > 0 }),
        }
      }
      Burn -> list.all(minted, fn(Pair(_, quantity)) { quantity < 0 })
    }
  }

  else(_) {
    fail
  }
}

// ---------------------------------- tests -----------------------------------

fn issue_tx(quantity: Int, signer: ByteArray) -> Transaction {
  Transaction {
    ..fx.base_tx(),
    mint: assets.from_asset(fx.ticket_policy, fx.week, quantity),
    extra_signatories: [signer],
  }
}

fn run(redeemer: TicketAction, tx: Transaction) -> Bool {
  tickets.mint(
    fx.settings_policy,
    fx.settings_token_name,
    redeemer,
    fx.ticket_policy,
    tx,
  )
}

test issuer_issues_tickets() {
  run(Issue, issue_tx(3, fx.issuer))
}

test anyone_else_issuing_tickets() fail {
  run(Issue, issue_tx(3, fx.alice))
}

test operator_issuing_tickets() fail {
  run(Issue, issue_tx(3, fx.operator))
}

test issue_that_burns() fail {
  run(Issue, issue_tx(-3, fx.issuer))
}

test issue_without_settings_reference() fail {
  run(Issue, Transaction { ..issue_tx(3, fx.issuer), reference_inputs: [] })
}

test player_burns_tickets() {
  run(Burn, issue_tx(-3, fx.alice))
}

test burn_that_mints() fail {
  run(Burn, issue_tx(3, fx.alice))
}

test burn_mixed_with_mint() fail {
  let tx =
    Transaction {
      ..issue_tx(-3, fx.alice),
      mint: assets.from_asset(fx.ticket_policy, fx.week, -3)
        |> assets.add(fx.ticket_policy, "2026-W51", 5),
    }
  run(Burn, tx)
}

test nothing_minted() fail {
  run(Burn, Transaction { ..fx.base_tx(), mint: assets.zero })
}

// Pluggable authorization: the issuer can be a script (a multisig, a DAO),
// satisfied by running it as a withdraw-0 (ContractsLibrary `authorization`).

fn with_script_issuer(tx: Transaction) -> Transaction {
  let config =
    model.Config { ..fx.config(), ticket_issuer: Script(fx.multisig_hash) }
  Transaction { ..tx, reference_inputs: [fx.settings_input_with(config)] }
}

test script_issuer_that_ran_issues_tickets() {
  let tx = with_script_issuer(issue_tx(3, fx.alice))
  run(Issue, Transaction { ..tx, withdrawals: [Pair(Script(fx.multisig_hash), 0)] })
}

test script_issuer_that_did_not_run() fail {
  run(Issue, with_script_issuer(issue_tx(3, fx.issuer)))
}

/// A withdraw-0 of some other script is not the issuer's.
test script_issuer_with_another_scripts_withdrawal() fail {
  let tx = with_script_issuer(issue_tx(3, fx.alice))
  run(Issue, Transaction { ..tx, withdrawals: [Pair(Script(fx.raffle_hash), 0)] })
}

/// The config holds a credential, not a bare key: the issuer key's hash as a
/// script credential is a different authority.
test key_signature_does_not_satisfy_a_script_with_the_same_hash() fail {
  let config =
    model.Config { ..fx.config(), ticket_issuer: Script(fx.issuer) }
  let tx = issue_tx(3, fx.issuer)
  run(Issue, Transaction { ..tx, reference_inputs: [fx.settings_input_with(config)] })
}

test key_issuer_is_a_verification_key_credential() {
  fx.config().ticket_issuer == VerificationKey(fx.issuer)
}
