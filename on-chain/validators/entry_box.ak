//// Entry boxes. See `spec/la-vuelta.md` §4.2.
////
//// A player who wants to enter a raffle without contending for its state
//// UTxO pays their tickets (plus min ada) to this script with an inline
//// `EntryBox { player, raffle_id }` datum. No script runs to create a box.
//// Later, anyone sweeps many boxes into the raffle in one `EnterBatch`
//// transaction; the raffle validator does all the accounting, including
//// paying each box's ada back to its player (one refund output per player).
//// Until then the player can take the box back.

use aiken/collection/list
use aiken/collection/dict
use aiken/crypto.{ScriptHash}
use cardano/address.{Script}
use cardano/assets
use cardano/transaction.{Output, OutputReference, Spend, Transaction}
use la_vuelta/fixtures as fx
use la_vuelta/model.{
  EnterBatch, EntryBox, EntryBoxAction, RaffleSpend, Reclaim, Settle, Sweep,
}

validator entry_box(raffle_hash: ScriptHash) {
  spend(
    datum: Option<EntryBox>,
    redeemer: EntryBoxAction,
    _own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(box) = datum
    when redeemer is {
      // The player takes the box back, any time.
      Reclaim -> list.has(tx.extra_signatories, box.player)
      // The box's own raffle continues in this transaction (its thread NFT
      // is in an output at the raffle script) and nothing is minted or burned
      // under the raffle policy. The NFT exists once and only ever sits in
      // its raffle state, so it was spent here and continued; without a
      // raffle mint this is not an Open, Draw or Void. Of the raffle spends
      // that continue the state, Enter and Reveal refuse any other script
      // input (such as this box), so only `EnterBatch` is left, and that one
      // credits this box. Checking outputs and mint, rather than finding the
      // state among the inputs and reading its redeemer, keeps the cost per
      // box low (the builder puts the state output first).
      Sweep -> and {
          list.any(
            tx.outputs,
            fn(output) {
              output.address.payment_credential == Script(raffle_hash) && assets.quantity_of(
                output.value,
                raffle_hash,
                box.raffle_id,
              ) == 1
            },
          ),
          dict.is_empty(assets.tokens(tx.mint, raffle_hash)),
        }
    }
  }

  else(_) {
    fail
  }
}

// ---------------------------------- tests -----------------------------------

/// A sweep as `EnterBatch` builds it: the raffle state in and out, the box in.
/// The redeemer list is included for realism; the box does not read it.
fn sweep_tx(raffle_redeemer: RaffleSpend) -> Transaction {
  let d = fx.raffle_datum([], 0)
  let raffle_redeemer: Data = raffle_redeemer
  Transaction {
    ..fx.base_tx(),
    inputs: [fx.raffle_input(d), fx.box_input(fx.alice, 10, 20)],
    outputs: [fx.raffle_output(fx.raffle_datum([Pair(fx.alice, 10)], 10))],
    mint: assets.from_asset(fx.ticket_policy, fx.week, -10),
    redeemers: [Pair(Spend(fx.out_ref(0)), raffle_redeemer)],
  }
}

fn run(redeemer: EntryBoxAction, tx: Transaction) -> Bool {
  entry_box.spend(
    fx.raffle_hash,
    Some(EntryBox { player: fx.alice, raffle_id: fx.raffle_id }),
    redeemer,
    fx.out_ref(20),
    tx,
  )
}

test reclaim_by_the_player() {
  run(Reclaim, Transaction { ..fx.base_tx(), extra_signatories: [fx.alice] })
}

test reclaim_by_someone_else() fail {
  run(Reclaim, Transaction { ..fx.base_tx(), extra_signatories: [fx.bob] })
}

test sweep_into_its_raffle() {
  run(Sweep, sweep_tx(EnterBatch))
}

test sweep_without_the_raffle() fail {
  let tx = sweep_tx(EnterBatch)
  run(
    Sweep,
    Transaction { ..tx, inputs: [fx.box_input(fx.alice, 10, 20)], outputs: [] },
  )
}

/// A Void or Draw burns the thread NFT, so there is no state output.
test sweep_in_a_void() fail {
  let tx = sweep_tx(Settle)
  run(
    Sweep,
    Transaction {
      ..tx,
      outputs: [],
      mint: assets.from_asset(fx.raffle_hash, fx.raffle_id, -1),
    },
  )
}

/// Even with an NFT output, any raffle-policy mint or burn rules the sweep
/// out (here an Open whose new NFT name someone predicted).
test sweep_in_an_open() fail {
  let tx = sweep_tx(EnterBatch)
  run(Sweep, Transaction { ..tx, mint: assets.from_asset(fx.raffle_hash, fx.raffle_id, 1) })
}

test sweep_into_another_raffle() fail {
  let tx = sweep_tx(EnterBatch)
  let other =
    Output {
      ..fx.raffle_output(fx.raffle_datum([], 0)),
      value: assets.from_lovelace(5_000_000)
        |> assets.add(fx.raffle_hash, "another raffle", 1),
    }
  run(Sweep, Transaction { ..tx, outputs: [other] })
}

/// The NFT must be at the raffle script, not anywhere.
test sweep_with_the_nft_elsewhere() fail {
  let tx = sweep_tx(EnterBatch)
  let elsewhere =
    Output { ..fx.raffle_output(fx.raffle_datum([], 0)), address: address.from_verification_key(fx.bob) }
  run(Sweep, Transaction { ..tx, outputs: [elsewhere] })
}

// Budget probe: one box's Sweep check in a transaction with 40 other boxes.
test budget_sweep_one_box_of_40() {
  let tx = sweep_tx(EnterBatch)
  let others =
    list.range(1, 40) |> list.map(fn(i) { fx.box_input(fx.bob, 1, 100 + i) })
  run(Sweep, Transaction { ..tx, inputs: list.concat(others, tx.inputs) })
}

test budget_sweep_fixture_40() {
  let tx = sweep_tx(EnterBatch)
  let others =
    list.range(1, 40) |> list.map(fn(i) { fx.box_input(fx.bob, 1, 100 + i) })
  let t = Transaction { ..tx, inputs: list.concat(others, tx.inputs) }
  list.length(t.inputs) > 40
}
