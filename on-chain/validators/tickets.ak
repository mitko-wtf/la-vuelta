//// Tickets minting policy. See `spec/la-vuelta.md` §3.2 and §4.5.
//// Only the ticket issuer named in the settings UTxO can create tickets.
//// Anyone can burn tickets they hold (that is how raffle entries work).

use aiken/collection/dict
use aiken/collection/list
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}
use la_vuelta/fixtures as fx
use la_vuelta/model.{Burn, Issue, TicketAction}
use la_vuelta/utils.{read_config}

validator tickets(settings_policy: PolicyId, settings_token_name: AssetName) {
  mint(redeemer: TicketAction, policy_id: PolicyId, tx: Transaction) {
    let minted = assets.tokens(tx.mint, policy_id) |> dict.to_pairs
    expect minted != []
    when redeemer is {
      Issue -> {
        let config = read_config(tx, settings_policy, settings_token_name)
        and {
          list.has(tx.extra_signatories, config.ticket_issuer),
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
