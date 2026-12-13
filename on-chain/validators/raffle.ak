//// Raffle validator. See `spec/la-vuelta.md` §3.3 and §4.1 to §4.4.
////
//// One multivalidator with four handlers sharing one script hash:
//// - `mint`: the raffle thread NFT (open a raffle, burn it when settled);
//// - `spend`: the raffle state UTxO (players enter, or settle via withdraw);
//// - `withdraw`: the withdraw-0 handler that validates a draw or a void. Its
////   presence is also what satisfies the prize's vesting beneficiary
////   (`Script(raffle)`, ContractsLibrary pluggable authorization);
//// - `publish`: lets the withdraw-0 credential be registered once.

use aiken/cbor
use aiken/collection/dict
use aiken/collection/list
use aiken/collection/pairs
use aiken/crypto.{ScriptHash, VerificationKeyHash, blake2b_256}
use aiken/interval.{is_entirely_after, is_entirely_before}
use aiken/primitive/bytearray
use cardano/address.{Credential, Script, VerificationKey}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, find_input,
}
use contracts_library/authorization
use contracts_library/vesting/linear.{bundle_well_formed}
use contracts_library/vesting/types.{VestedAsset, VestingDatum}
use contracts_library/withdraw_zero.{accept_registration}
use la_vuelta/draw
use la_vuelta/fixtures as fx
use la_vuelta/model.{
  CloseThread, Config, Draw, Enter, EnterBatch, EntryBox, Open, RaffleDatum, RaffleMint, RaffleSpend,
  RaffleWithdraw, Reveal, Settle, Void,
}
use la_vuelta/utils.{
  Credit, add_entry, inputs_at, merge_entries, outputs_at, paid_to_key,
  promised, read_config, settle_credits, sort_credits, value_covers,
}

validator raffle(
  settings_policy: PolicyId,
  settings_token_name: AssetName,
  ticket_policy: PolicyId,
  vesting_hash: ScriptHash,
) {
  mint(redeemer: RaffleMint, own_policy: PolicyId, tx: Transaction) {
    let minted = assets.tokens(tx.mint, own_policy) |> dict.to_pairs
    when redeemer is {
      Open { seed } -> {
        let config = read_config(tx, settings_policy, settings_token_name)
        expect [Pair(name, 1)] = minted
        // Unique name: derived from a seed input this transaction spends.
        expect Some(_) = find_input(tx.inputs, seed)
        expect name == blake2b_256(cbor.serialise(seed))
        // The NFT goes to a fresh, well-formed raffle state at our address.
        expect [state] = outputs_at(tx.outputs, Script(own_policy))
        expect InlineDatum(raw) = state.datum
        expect datum: RaffleDatum = raw
        and {
          authorization.is_authorized(
            config.operator,
            tx.extra_signatories,
            tx.withdrawals,
          ),
          assets.without_lovelace(state.value) == assets.from_asset(
            own_policy,
            name,
            1,
          ),
          state.reference_script == None,
          datum.raffle_id == name,
          datum.entries == [],
          datum.total == 0,
          datum.sponsor_reveal == None,
          bytearray.length(datum.commitment) == 32,
          bytearray.length(datum.sponsor_commitment) == 32,
          datum.sponsor_commitment != datum.commitment,
          // The sponsor (the prize's locker) signs, so its commitment is its
          // own, and it is not the operator.
          datum.prize.locker != config.operator,
          authorization.is_authorized(
            datum.prize.locker,
            tx.extra_signatories,
            tx.withdrawals,
          ),
          datum.close_time < datum.reveal_deadline,
          prize_payable_by(datum, own_policy),
          // The prize is locked in this same transaction, holding what its
          // datum promises, so the raffle can't open against a missing or
          // underfunded prize.
          prize_locked(tx.outputs, datum.prize, vesting_hash),
        }
      }
      CloseThread -> {
        expect minted != []
        list.all(minted, fn(Pair(_, quantity)) { quantity < 0 })
      }
    }
  }

  spend(
    datum: Option<RaffleDatum>,
    redeemer: RaffleSpend,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(d) = datum
    expect Some(own_input) = find_input(tx.inputs, own_ref)
    let own_credential = own_input.output.address.payment_credential
    expect Script(own_hash) = own_credential
    when redeemer is {
      Enter { player, amount } -> {
        let config = read_config(tx, settings_policy, settings_token_name)
        let entries =
          add_entry(d.entries, player, amount, config.max_tickets_per_player)
        let next = continuation(tx.outputs, own_input.output)
        and {
          // Exactly one raffle per transaction, holding its thread NFT.
          list.length(inputs_at(tx.inputs, own_credential)) == 1,
          // And no other script input at all, so the ticket burn below can't
          // also be counted by another validator that reads the same burn
          // (another raffle deployment sharing the ticket policy).
          only_script_input(tx.inputs, own_ref),
          assets.quantity_of(own_input.output.value, own_hash, d.raffle_id) == 1,
          // Entries only before close.
          is_entirely_before(tx.validity_range, d.close_time),
          // The player signs and is not the operator.
          list.has(tx.extra_signatories, player),
          VerificationKey(player) != config.operator,
          // Exactly `amount` tickets of this raffle's week are burned.
          amount > 0,
          (assets.tokens(tx.mint, ticket_policy) |> dict.to_pairs) == [
            Pair(d.week, -amount),
          ],
          (assets.tokens(tx.mint, own_hash) |> dict.to_pairs) == [],
          // The state continues with only entries and total changed.
          next == RaffleDatum { ..d, entries: entries, total: d.total + amount },
        }
      }
      // Sweep entry boxes in. Every other script input must be an entry box
      // for this raffle (see `credit_boxes`), and the burn must match.
      EnterBatch -> {
        let config = read_config(tx, settings_policy, settings_token_name)
        let (entries, added) =
          credit_boxes(tx.inputs, tx.outputs, own_ref, d, config, ticket_policy)
        let next = continuation(tx.outputs, own_input.output)
        and {
          list.length(inputs_at(tx.inputs, own_credential)) == 1,
          assets.quantity_of(own_input.output.value, own_hash, d.raffle_id) == 1,
          is_entirely_before(tx.validity_range, d.close_time),
          added > 0,
          (assets.tokens(tx.mint, ticket_policy) |> dict.to_pairs) == [
            Pair(d.week, -added),
          ],
          (assets.tokens(tx.mint, own_hash) |> dict.to_pairs) == [],
          next == RaffleDatum { ..d, entries: entries, total: d.total + added },
        }
      }
      // Draw or void: the withdraw-0 handler below must run and approve.
      Settle -> pairs.has_key(tx.withdrawals, own_credential)
      // The sponsor publishes its secret, after close and before the reveal
      // deadline. It can't know the operator's secret yet, so it can't make
      // this depend on who would win.
      Reveal { sponsor_secret } -> {
        let next = continuation(tx.outputs, own_input.output)
        and {
          only_script_input(tx.inputs, own_ref),
          assets.quantity_of(own_input.output.value, own_hash, d.raffle_id) == 1,
          is_entirely_after(tx.validity_range, d.close_time),
          is_entirely_before(tx.validity_range, d.reveal_deadline),
          authorization.is_authorized(
            d.prize.locker,
            tx.extra_signatories,
            tx.withdrawals,
          ),
          d.sponsor_reveal == None,
          blake2b_256(sponsor_secret) == d.sponsor_commitment,
          assets.is_zero(tx.mint),
          next == RaffleDatum { ..d, sponsor_reveal: Some(sponsor_secret) },
        }
      }
    }
  }

  withdraw(redeemer: RaffleWithdraw, credential: Credential, tx: Transaction) {
    expect Script(own_hash) = credential
    // Exactly one raffle state is settled, and its thread NFT is burned.
    expect [state] = inputs_at(tx.inputs, credential)
    expect InlineDatum(raw) = state.output.datum
    expect d: RaffleDatum = raw
    expect assets.quantity_of(state.output.value, own_hash, d.raffle_id) == 1
    expect
      (assets.tokens(tx.mint, own_hash) |> dict.to_pairs) == [
        Pair(d.raffle_id, -1),
      ]
    let prize_inputs = inputs_at(tx.inputs, Script(vesting_hash))
    when redeemer is {
      Draw { secret } -> {
        // The sponsor has already revealed (see `Reveal`).
        expect Some(sponsor_secret) = d.sponsor_reveal
        expect [prize_input] = prize_inputs
        expect InlineDatum(prize_raw) = prize_input.output.datum
        expect prize: VestingDatum = prize_raw
        and {
          is_entirely_after(tx.validity_range, d.close_time),
          blake2b_256(secret) == d.commitment,
          blake2b_256(sponsor_secret) == d.sponsor_commitment,
          d.total > 0,
          // This raffle's own prize, not another raffle's.
          prize == d.prize,
          // No other script input, so the winner's payment below can't also
          // satisfy another validator (another raffle deployment's draw).
          list.all(
            tx.inputs,
            fn(input) {
              when input.output.address.payment_credential is {
                VerificationKey(_) -> True
                other -> other == credential || other == Script(vesting_hash)
              }
            },
          ),
          // The computed winner receives the whole prize input, and at least
          // what the prize datum promises (a dust copy of the datum is not
          // the prize).
          {
            let paid =
              paid_to_key(
                tx.outputs,
                draw.winner(secret, sponsor_secret, d.entries, d.total),
              )
            and {
              value_covers(paid, prize_input.output.value),
              value_covers(paid, promised(d.prize.vesting)),
            }
          },
        }
      }
      Void -> {
        let config = read_config(tx, settings_policy, settings_token_name)
        and {
          authorization.is_authorized(
            config.operator,
            tx.extra_signatories,
            tx.withdrawals,
          ),
          // The prize is not touched: the sponsor recovers it via vesting.
          prize_inputs == [],
          // Nothing else locked by a script is spent alongside (in particular
          // no entry boxes, which stay with their players).
          only_script_input(tx.inputs, state.output_reference),
          or {
            d.total == 0 && is_entirely_after(tx.validity_range, d.close_time),
            is_entirely_after(tx.validity_range, d.reveal_deadline),
          },
        }
      }
    }
  }

  publish(_redeemer: Data, certificate: Certificate, _tx: Transaction) {
    accept_registration(certificate)
  }

  else(_) {
    fail
  }
}

/// A raffle can only be opened with a prize that this raffle script can claim
/// once it closes, and that the sponsor cannot take back while a draw is still
/// allowed.
fn prize_payable_by(datum: RaffleDatum, own_policy: PolicyId) -> Bool {
  let p = datum.prize
  and {
    p.beneficiary == Script(own_policy),
    p.start_time < p.end_time,
    p.end_time <= datum.close_time,
    p.recovery_time > datum.reveal_deadline,
    // The vesting validator refuses to `Claim` a malformed bundle but still
    // lets the locker `Cancel` it, which would make the raffle undrawable.
    bundle_well_formed(p.vesting),
  }
}

/// Credit every entry box in `inputs` to its player. A box is any input,
/// other than the raffle state, whose payment credential is a script. Every
/// such input must be a box for this raffle (inline `EntryBox` datum with our
/// `raffle_id`, holding only ada and a positive number of this week's
/// tickets) or the whole transaction fails. Returns the new entries and the
/// number of tickets credited; the caller checks that exactly that many are
/// burned.
///
/// Each box's ada goes back to its player: the lovelace of a player's boxes
/// is totalled, and `outputs` must pay that player's key at least that much,
/// in one output per player, in ascending player order (`refunds_paid`). The
/// sweeper pays the fee from its own inputs, so sweeping is not a way to
/// collect the boxes' ada.
///
/// We don't check which script holds a box. The real `entry_box` script only
/// lets a box be swept by an `EnterBatch` of its own raffle, so its tickets
/// can't be taken any other way. A "box" at some other script is spent under
/// that script's rules, and its tickets are credited only if the same number
/// is burned in this transaction, so it can't create entries out of nothing.
fn credit_boxes(
  inputs: List<Input>,
  outputs: List<Output>,
  own_ref: OutputReference,
  d: RaffleDatum,
  config: Config,
  ticket_policy: PolicyId,
) -> (Pairs<VerificationKeyHash, Int>, Int) {
  let raffle_id = d.raffle_id
  let week = d.week
  let operator = config.operator
  // Tickets and lovelace per box, in no particular order.
  let credits =
    list.foldl(
      inputs,
      [],
      fn(input, acc) {
        when input.output.address.payment_credential is {
          VerificationKey(_) -> acc
          Script(_) ->
            if input.output_reference == own_ref {
              acc
            } else {
              expect InlineDatum(raw) = input.output.datum
              expect box: EntryBox = raw
              // Only ada and one asset class: this week's tickets.
              expect [_ada, Pair(policy, tokens)] =
                assets.to_dict(input.output.value) |> dict.to_pairs
              expect [Pair(name, tickets)] = dict.to_pairs(tokens)
              expect and {
                  box.raffle_id == raffle_id,
                  policy == ticket_policy,
                  name == week,
                  tickets > 0,
                  VerificationKey(box.player) != operator,
                }
              [
                Pair(
                  box.player,
                  Credit {
                    tickets,
                    lovelace: assets.lovelace_of(input.output.value),
                  },
                ),
                ..acc
              ]
            }
        }
      },
    )
  // One pair per player, sorted by player key, each player's ada refunded.
  let tickets = settle_credits(sort_credits(credits), outputs)
  let added = list.foldl(tickets, 0, fn(Pair(_, n), sum) { n + sum })
  (merge_entries(d.entries, tickets, config.max_tickets_per_player), added)
}

/// The single continuation of `own` at the same address: same non-ada value,
/// at least the same ada, no reference script, an inline raffle datum.
fn continuation(outputs: List<Output>, own: Output) -> RaffleDatum {
  expect [next] = outputs_at(outputs, own.address.payment_credential)
  expect InlineDatum(raw) = next.datum
  expect datum: RaffleDatum = raw
  expect and {
      next.address == own.address,
      next.reference_script == None,
      assets.without_lovelace(next.value) == assets.without_lovelace(own.value),
      assets.lovelace_of(next.value) >= assets.lovelace_of(own.value),
    }
  datum
}

/// Every input other than `own_ref` is locked by a key.
fn only_script_input(inputs: List<Input>, own_ref: OutputReference) -> Bool {
  list.all(
    inputs,
    fn(input) {
      input.output_reference == own_ref || when
        input.output.address.payment_credential
      is {
        VerificationKey(_) -> True
        Script(_) -> False
      }
    },
  )
}

/// Some output of this transaction locks `prize` at the vesting script, with
/// an inline datum equal to it and at least the promised assets.
fn prize_locked(
  outputs: List<Output>,
  prize: VestingDatum,
  vesting_hash: ScriptHash,
) -> Bool {
  let prize_data: Data = prize
  list.any(
    outputs_at(outputs, Script(vesting_hash)),
    fn(output) {
      output.datum == InlineDatum(prize_data) && value_covers(
        output.value,
        promised(prize.vesting),
      )
    },
  )
}

// ---------------------------------- tests -----------------------------------
// Each attack test mirrors a valid transaction with one thing changed.


fn enter_tx(
  before: RaffleDatum,
  after: RaffleDatum,
  player: ByteArray,
  burned: Int,
) -> Transaction {
  Transaction {
    ..fx.base_tx(),
    inputs: [fx.raffle_input(before), fx.wallet_input(player, 5)],
    outputs: [fx.raffle_output(after)],
    mint: assets.from_asset(fx.ticket_policy, fx.week, -burned),
    extra_signatories: [player],
    validity_range: fx.before_close(),
  }
}

fn run_enter(
  before: RaffleDatum,
  player: ByteArray,
  amount: Int,
  tx: Transaction,
) -> Bool {
  raffle.spend(
    fx.settings_policy,
    fx.settings_token_name,
    fx.ticket_policy,
    fx.vesting_hash,
    Some(before),
    Enter { player, amount },
    fx.out_ref(0),
    tx,
  )
}

test enter_first_entry() {
  let before = fx.raffle_datum([], 0)
  let after = fx.raffle_datum([Pair(fx.alice, 10)], 10)
  run_enter(before, fx.alice, 10, enter_tx(before, after, fx.alice, 10))
}

test enter_adds_to_existing_entry() {
  let before = fx.raffle_datum([Pair(fx.alice, 10), Pair(fx.bob, 5)], 15)
  let after = fx.raffle_datum([Pair(fx.alice, 30), Pair(fx.bob, 5)], 35)
  run_enter(before, fx.alice, 20, enter_tx(before, after, fx.alice, 20))
}

test enter_up_to_the_cap() {
  let before = fx.raffle_datum([Pair(fx.alice, 40)], 40)
  let after = fx.raffle_datum([Pair(fx.alice, 50)], 50)
  run_enter(before, fx.alice, 10, enter_tx(before, after, fx.alice, 10))
}

test enter_over_the_cap() fail {
  let before = fx.raffle_datum([Pair(fx.alice, 45)], 45)
  let after = fx.raffle_datum([Pair(fx.alice, 55)], 55)
  run_enter(before, fx.alice, 10, enter_tx(before, after, fx.alice, 10))
}

test enter_after_close() fail {
  let before = fx.raffle_datum([], 0)
  let after = fx.raffle_datum([Pair(fx.alice, 10)], 10)
  let tx =
    Transaction {
      ..enter_tx(before, after, fx.alice, 10),
      validity_range: fx.after_close(),
    }
  run_enter(before, fx.alice, 10, tx)
}

test enter_range_straddling_close() fail {
  let before = fx.raffle_datum([], 0)
  let after = fx.raffle_datum([Pair(fx.alice, 10)], 10)
  let tx =
    Transaction {
      ..enter_tx(before, after, fx.alice, 10),
      validity_range: interval.between(1000, fx.close_time + 10),
    }
  run_enter(before, fx.alice, 10, tx)
}

test enter_without_burning_tickets() fail {
  let before = fx.raffle_datum([], 0)
  let after = fx.raffle_datum([Pair(fx.alice, 10)], 10)
  let tx = Transaction { ..enter_tx(before, after, fx.alice, 10), mint: assets.zero }
  run_enter(before, fx.alice, 10, tx)
}

test enter_burning_fewer_tickets_than_claimed() fail {
  let before = fx.raffle_datum([], 0)
  let after = fx.raffle_datum([Pair(fx.alice, 10)], 10)
  run_enter(before, fx.alice, 10, enter_tx(before, after, fx.alice, 3))
}

test enter_with_last_weeks_tickets() fail {
  let before = fx.raffle_datum([], 0)
  let after = fx.raffle_datum([Pair(fx.alice, 10)], 10)
  let tx =
    Transaction {
      ..enter_tx(before, after, fx.alice, 10),
      mint: assets.from_asset(fx.ticket_policy, "2026-W49", -10),
    }
  run_enter(before, fx.alice, 10, tx)
}

test enter_without_player_signature() fail {
  let before = fx.raffle_datum([], 0)
  let after = fx.raffle_datum([Pair(fx.alice, 10)], 10)
  let tx =
    Transaction {
      ..enter_tx(before, after, fx.alice, 10),
      extra_signatories: [fx.bob],
    }
  run_enter(before, fx.alice, 10, tx)
}

test enter_by_operator() fail {
  let before = fx.raffle_datum([], 0)
  let after = fx.raffle_datum([Pair(fx.operator, 10)], 10)
  run_enter(before, fx.operator, 10, enter_tx(before, after, fx.operator, 10))
}

test enter_inflating_the_total() fail {
  let before = fx.raffle_datum([], 0)
  let after = fx.raffle_datum([Pair(fx.alice, 10)], 99)
  run_enter(before, fx.alice, 10, enter_tx(before, after, fx.alice, 10))
}

test enter_rewriting_another_players_entry() fail {
  let before = fx.raffle_datum([Pair(fx.bob, 20)], 20)
  let after = fx.raffle_datum([Pair(fx.bob, 1), Pair(fx.alice, 10)], 11)
  run_enter(before, fx.alice, 10, enter_tx(before, after, fx.alice, 10))
}

test enter_changing_the_commitment() fail {
  let before = fx.raffle_datum([], 0)
  let after =
    RaffleDatum {
      ..fx.raffle_datum([Pair(fx.alice, 10)], 10),
      commitment: blake2b_256("another secret"),
    }
  run_enter(before, fx.alice, 10, enter_tx(before, after, fx.alice, 10))
}

test enter_taking_the_thread_nft() fail {
  let before = fx.raffle_datum([], 0)
  let after = fx.raffle_datum([Pair(fx.alice, 10)], 10)
  let tx = enter_tx(before, after, fx.alice, 10)
  let stripped =
    Output { ..fx.raffle_output(after), value: assets.from_lovelace(5_000_000) }
  run_enter(before, fx.alice, 10, Transaction { ..tx, outputs: [stripped] })
}

// Draw ------------------------------------------------------------------------

fn entries() -> Pairs<ByteArray, Int> {
  [Pair(fx.alice, 30), Pair(fx.bob, 20)]
}

fn draw_tx(pay_to: ByteArray) -> Transaction {
  let d = fx.revealed(fx.raffle_datum(entries(), 50))
  Transaction {
    ..fx.base_tx(),
    inputs: [
      fx.raffle_input(d),
      fx.prize_input(fx.prize()),
      fx.wallet_input(fx.operator, 5),
    ],
    outputs: [fx.pay_to(pay_to, 100_000_000)],
    mint: assets.from_asset(fx.raffle_hash, fx.raffle_id, -1),
    withdrawals: [Pair(Script(fx.raffle_hash), 0)],
    extra_signatories: [fx.operator],
    validity_range: fx.after_close(),
  }
}

fn run_draw(secret: ByteArray, tx: Transaction) -> Bool {
  raffle.withdraw(
    fx.settings_policy,
    fx.settings_token_name,
    fx.ticket_policy,
    fx.vesting_hash,
    Draw { secret },
    Script(fx.raffle_hash),
    tx,
  )
}

fn the_winner() -> ByteArray {
  draw.winner(fx.secret, fx.sponsor_secret, entries(), 50)
}

fn the_loser() -> ByteArray {
  if the_winner() == fx.alice {
    fx.bob
  } else {
    fx.alice
  }
}

test draw_pays_the_winner() {
  run_draw(fx.secret, draw_tx(the_winner()))
}

test draw_spend_needs_the_withdraw_handler() {
  let d = fx.revealed(fx.raffle_datum(entries(), 50))
  raffle.spend(
    fx.settings_policy,
    fx.settings_token_name,
    fx.ticket_policy,
    fx.vesting_hash,
    Some(d),
    Settle,
    fx.out_ref(0),
    draw_tx(the_winner()),
  )
}

test settle_without_the_withdraw_handler() fail {
  let d = fx.revealed(fx.raffle_datum(entries(), 50))
  raffle.spend(
    fx.settings_policy,
    fx.settings_token_name,
    fx.ticket_policy,
    fx.vesting_hash,
    Some(d),
    Settle,
    fx.out_ref(0),
    Transaction { ..draw_tx(the_winner()), withdrawals: [] },
  )
}

test draw_paying_someone_else() fail {
  run_draw(fx.secret, draw_tx(the_loser()))
}

test draw_paying_only_part_of_the_prize() fail {
  let tx = draw_tx(the_winner())
  run_draw(
    fx.secret,
    Transaction { ..tx, outputs: [fx.pay_to(the_winner(), 60_000_000)] },
  )
}

/// Draw with a datum whose `sponsor_reveal` was set to something else (it
/// can't be, since Reveal checks the commitment; this checks Draw re-checks).
fn draw_with_reveal(reveal: Option<ByteArray>) -> Bool {
  let d =
    RaffleDatum { ..fx.raffle_datum(entries(), 50), sponsor_reveal: reveal }
  let tx = draw_tx(the_winner())
  expect [_, prize, wallet] = tx.inputs
  run_draw(fx.secret, Transaction { ..tx, inputs: [fx.raffle_input(d), prize, wallet] })
}

test draw_with_the_wrong_sponsor_secret() fail {
  draw_with_reveal(Some("not the sponsor's secret"))
}

test draw_before_the_sponsor_reveals() fail {
  draw_with_reveal(None)
}

test draw_with_the_secrets_swapped() fail {
  run_draw(fx.sponsor_secret, draw_tx(the_winner()))
}

test draw_with_the_wrong_secret() fail {
  run_draw("not the committed secret", draw_tx(the_winner()))
}

test draw_before_close() fail {
  let tx = draw_tx(the_winner())
  run_draw(fx.secret, Transaction { ..tx, validity_range: fx.before_close() })
}

test draw_without_burning_the_thread_nft() fail {
  let tx = draw_tx(the_winner())
  run_draw(fx.secret, Transaction { ..tx, mint: assets.zero })
}

test draw_claiming_a_different_prize() fail {
  let other = VestingDatum { ..fx.prize(), recovery_time: 99_999 }
  let tx = draw_tx(the_winner())
  let d = fx.revealed(fx.raffle_datum(entries(), 50))
  run_draw(
    fx.secret,
    Transaction {
      ..tx,
      inputs: [
        fx.raffle_input(d),
        fx.prize_input(other),
        fx.wallet_input(fx.operator, 5),
      ],
    },
  )
}

test draw_claiming_two_prizes() fail {
  let tx = draw_tx(the_winner())
  let d = fx.revealed(fx.raffle_datum(entries(), 50))
  let second = Input { ..fx.prize_input(fx.prize()), output_reference: fx.out_ref(2) }
  run_draw(
    fx.secret,
    Transaction {
      ..tx,
      inputs: [fx.raffle_input(d), fx.prize_input(fx.prize()), second],
    },
  )
}

test draw_with_no_entries() fail {
  let d = fx.revealed(fx.raffle_datum([], 0))
  let tx = draw_tx(fx.alice)
  run_draw(
    fx.secret,
    Transaction {
      ..tx,
      inputs: [fx.raffle_input(d), fx.prize_input(fx.prize())],
    },
  )
}

// Void ------------------------------------------------------------------------

fn void_tx(d: RaffleDatum, range: interval.Interval) -> Transaction {
  Transaction {
    ..fx.base_tx(),
    inputs: [fx.raffle_input(d), fx.wallet_input(fx.operator, 5)],
    mint: assets.from_asset(fx.raffle_hash, fx.raffle_id, -1),
    withdrawals: [Pair(Script(fx.raffle_hash), 0)],
    extra_signatories: [fx.operator],
    validity_range: range,
  }
}

fn run_void(tx: Transaction) -> Bool {
  raffle.withdraw(
    fx.settings_policy,
    fx.settings_token_name,
    fx.ticket_policy,
    fx.vesting_hash,
    Void,
    Script(fx.raffle_hash),
    tx,
  )
}

test void_empty_raffle_after_close() {
  run_void(void_tx(fx.raffle_datum([], 0), fx.after_close()))
}

test void_raffle_with_entries_after_reveal_deadline() {
  run_void(void_tx(fx.raffle_datum(entries(), 50), fx.after_deadline()))
}

test void_raffle_with_entries_before_reveal_deadline() fail {
  run_void(void_tx(fx.raffle_datum(entries(), 50), fx.after_close()))
}

test void_empty_raffle_before_close() fail {
  run_void(void_tx(fx.raffle_datum([], 0), fx.before_close()))
}

test void_without_operator_signature() fail {
  let tx = void_tx(fx.raffle_datum([], 0), fx.after_close())
  run_void(Transaction { ..tx, extra_signatories: [fx.alice] })
}

test void_that_takes_the_prize() fail {
  let d = fx.raffle_datum([], 0)
  let tx = void_tx(d, fx.after_close())
  run_void(
    Transaction {
      ..tx,
      inputs: [fx.raffle_input(d), fx.prize_input(fx.prize())],
      outputs: [fx.pay_to(fx.operator, 100_000_000)],
    },
  )
}

// Open ------------------------------------------------------------------------

fn seed() -> Input {
  fx.wallet_input(fx.operator, 7)
}

fn opened_id() -> ByteArray {
  blake2b_256(cbor.serialise(seed().output_reference))
}

fn open_tx(d: RaffleDatum) -> Transaction {
  let state =
    Output {
      address: fx.raffle_address(),
      value: assets.from_lovelace(5_000_000)
        |> assets.add(fx.raffle_hash, d.raffle_id, 1),
      datum: InlineDatum(d),
      reference_script: None,
    }
  Transaction {
    ..fx.base_tx(),
    inputs: [seed()],
    outputs: [state, prize_lock(d.prize, 100_000_000)],
    mint: assets.from_asset(fx.raffle_hash, opened_id(), 1),
    extra_signatories: [fx.operator, fx.sponsor],
  }
}

/// The sponsor's prize lock, as ContractsLibrary `lockParts` builds it.
fn prize_lock(prize: VestingDatum, lovelace: Int) -> Output {
  Output {
    address: address.from_script(fx.vesting_hash),
    value: assets.from_lovelace(lovelace),
    datum: InlineDatum(prize),
    reference_script: None,
  }
}

fn run_open(tx: Transaction) -> Bool {
  raffle.mint(
    fx.settings_policy,
    fx.settings_token_name,
    fx.ticket_policy,
    fx.vesting_hash,
    Open { seed: seed().output_reference },
    fx.raffle_hash,
    tx,
  )
}

fn fresh() -> RaffleDatum {
  RaffleDatum { ..fx.raffle_datum([], 0), raffle_id: opened_id() }
}

test open_a_raffle() {
  run_open(open_tx(fresh()))
}

test open_without_operator() fail {
  run_open(Transaction { ..open_tx(fresh()), extra_signatories: [fx.sponsor] })
}

test open_without_sponsor_signature() fail {
  run_open(Transaction { ..open_tx(fresh()), extra_signatories: [fx.operator] })
}

test open_with_the_sponsor_commitment_equal_to_the_operators() fail {
  let d = fresh()
  run_open(open_tx(RaffleDatum { ..d, sponsor_commitment: d.commitment }))
}

test open_with_a_bad_sponsor_commitment() fail {
  run_open(open_tx(RaffleDatum { ..fresh(), sponsor_commitment: "short" }))
}

test open_with_a_made_up_id() fail {
  let d = RaffleDatum { ..fresh(), raffle_id: #"0102" }
  let tx = open_tx(d)
  run_open(Transaction { ..tx, mint: assets.from_asset(fx.raffle_hash, #"0102", 1) })
}

test open_with_preloaded_entries() fail {
  run_open(open_tx(RaffleDatum { ..fresh(), entries: [Pair(fx.alice, 50)], total: 50 }))
}

test open_with_a_prize_the_sponsor_can_take_back_early() fail {
  let early = VestingDatum { ..fx.prize(), recovery_time: fx.reveal_deadline }
  run_open(open_tx(RaffleDatum { ..fresh(), prize: early }))
}

test open_with_a_prize_not_vested_by_close() fail {
  let late = VestingDatum { ..fx.prize(), end_time: fx.close_time + 1 }
  run_open(open_tx(RaffleDatum { ..fresh(), prize: late }))
}

test open_with_a_prize_for_someone_else() fail {
  let elsewhere = VestingDatum { ..fx.prize(), beneficiary: VerificationKey(fx.operator) }
  run_open(open_tx(RaffleDatum { ..fresh(), prize: elsewhere }))
}

test open_with_a_seed_it_does_not_spend() fail {
  let tx = open_tx(fresh())
  run_open(Transaction { ..tx, inputs: [fx.wallet_input(fx.operator, 8)] })
}

test open_with_a_bad_commitment() fail {
  run_open(open_tx(RaffleDatum { ..fresh(), commitment: "short" }))
}

// Review findings -------------------------------------------------------------

/// F1: anyone can send a few ada to the vesting address with a copy of this
/// raffle's prize datum. A draw that spends the copy instead of the real
/// prize must not pass: the winner is owed the prize the datum promises.
test draw_with_a_dust_copy_of_the_prize() fail {
  let d = fx.revealed(fx.raffle_datum(entries(), 50))
  let copy =
    Input {
      ..fx.prize_input(fx.prize()),
      output: Output {
        ..fx.prize_input(fx.prize()).output,
        value: assets.from_lovelace(2_000_000),
      },
    }
  run_draw(
    fx.secret,
    Transaction {
      ..draw_tx(the_winner()),
      inputs: [fx.raffle_input(d), copy, fx.wallet_input(fx.operator, 5)],
      outputs: [fx.pay_to(the_winner(), 2_000_000)],
    },
  )
}

/// F2: a raffle must not open against a prize that does not exist. Players
/// would burn tickets into a raffle that can never be drawn.
test open_without_locking_the_prize() fail {
  let tx = open_tx(fresh())
  expect [state, _] = tx.outputs
  run_open(Transaction { ..tx, outputs: [state] })
}

/// F2: the prize lock must hold what the prize datum promises.
test open_with_an_underfunded_prize_lock() fail {
  let tx = open_tx(fresh())
  expect [state, _] = tx.outputs
  run_open(Transaction { ..tx, outputs: [state, prize_lock(fx.prize(), 2_000_000)] })
}

/// F3: a prize bundle the vesting validator will refuse to `Claim` (here an
/// asset listed twice) can still be recovered by the sponsor with `Cancel`,
/// so it would be a silent way out of paying.
test open_with_a_malformed_prize_bundle() fail {
  let twice =
    VestingDatum {
      ..fx.prize(),
      vesting: [
        VestedAsset { policy: "", name: "", total: 50_000_000 },
        VestedAsset { policy: "", name: "", total: 50_000_000 },
      ],
    }
  let d = RaffleDatum { ..fresh(), prize: twice }
  let tx = open_tx(d)
  expect [state, _] = tx.outputs
  run_open(Transaction { ..tx, outputs: [state, prize_lock(twice, 100_000_000)] })
}

// Negative tests from the review: attacks that are already blocked ----------

fn first_entry() -> (RaffleDatum, RaffleDatum, Transaction) {
  let before = fx.raffle_datum([], 0)
  let after = fx.raffle_datum([Pair(fx.alice, 10)], 10)
  (before, after, enter_tx(before, after, fx.alice, 10))
}

test enter_minting_a_raffle_token_on_the_side() fail {
  let (before, _, tx) = first_entry()
  let mint = assets.add(tx.mint, fx.raffle_hash, "extra", 1)
  run_enter(before, fx.alice, 10, Transaction { ..tx, mint: mint })
}

test enter_minting_other_tickets_in_the_same_tx() fail {
  let (before, _, tx) = first_entry()
  let mint = assets.add(tx.mint, fx.ticket_policy, "2026-W51", 5)
  run_enter(before, fx.alice, 10, Transaction { ..tx, mint: mint })
}

test enter_with_a_negative_amount() fail {
  let before = fx.raffle_datum([Pair(fx.alice, 10)], 10)
  let after = fx.raffle_datum([Pair(fx.alice, 5)], 5)
  let tx =
    Transaction {
      ..enter_tx(before, after, fx.alice, 0),
      mint: assets.from_asset(fx.ticket_policy, fx.week, 5),
    }
  run_enter(before, fx.alice, -5, tx)
}

test enter_two_raffles_with_one_burn() fail {
  let (before, after, tx) = first_entry()
  let other = Input { ..fx.raffle_input(before), output_reference: fx.out_ref(3) }
  run_enter(
    before,
    fx.alice,
    10,
    Transaction {
      ..tx,
      inputs: [fx.raffle_input(before), other],
      outputs: [fx.raffle_output(after), fx.raffle_output(after)],
    },
  )
}

test enter_moving_the_state_to_another_stake_address() fail {
  let (before, after, tx) = first_entry()
  let moved =
    Output {
      ..fx.raffle_output(after),
      address: address.from_script(fx.raffle_hash)
        |> address.with_delegation_key(fx.alice),
    }
  run_enter(before, fx.alice, 10, Transaction { ..tx, outputs: [moved] })
}

test enter_adding_a_reference_script() fail {
  let (before, after, tx) = first_entry()
  let out = Output { ..fx.raffle_output(after), reference_script: Some(fx.raffle_hash) }
  run_enter(before, fx.alice, 10, Transaction { ..tx, outputs: [out] })
}

test enter_adding_a_token_to_the_state() fail {
  let (before, after, tx) = first_entry()
  let out =
    Output {
      ..fx.raffle_output(after),
      value: assets.add(fx.raffle_output(after).value, fx.ticket_policy, "junk", 1),
    }
  run_enter(before, fx.alice, 10, Transaction { ..tx, outputs: [out] })
}

test enter_adding_ada_for_min_utxo() {
  let (before, after, tx) = first_entry()
  let out =
    Output {
      ..fx.raffle_output(after),
      value: assets.add(fx.raffle_output(after).value, "", "", 1_000_000),
    }
  run_enter(before, fx.alice, 10, Transaction { ..tx, outputs: [out] })
}

test enter_on_a_state_without_the_thread_nft() fail {
  let before = fx.raffle_datum([], 0)
  let after = fx.raffle_datum([Pair(fx.alice, 10)], 10)
  let fake =
    Input {
      ..fx.raffle_input(before),
      output: Output { ..fx.raffle_output(before), value: assets.from_lovelace(5_000_000) },
    }
  let out = Output { ..fx.raffle_output(after), value: assets.from_lovelace(5_000_000) }
  run_enter(
    before,
    fx.alice,
    10,
    Transaction { ..enter_tx(before, after, fx.alice, 10), inputs: [fake], outputs: [out] },
  )
}

test draw_settling_two_raffles_at_once() fail {
  let d = fx.revealed(fx.raffle_datum(entries(), 50))
  let tx = draw_tx(the_winner())
  let other = Input { ..fx.raffle_input(d), output_reference: fx.out_ref(4) }
  run_draw(
    fx.secret,
    Transaction { ..tx, inputs: [fx.raffle_input(d), other, fx.prize_input(fx.prize())] },
  )
}

test draw_minting_a_new_thread_on_the_side() fail {
  let tx = draw_tx(the_winner())
  run_draw(
    fx.secret,
    Transaction { ..tx, mint: assets.add(tx.mint, fx.raffle_hash, "new", 1) },
  )
}

test draw_with_a_second_prize_at_another_stake_address() fail {
  let d = fx.revealed(fx.raffle_datum(entries(), 50))
  let tx = draw_tx(the_winner())
  let staked =
    Input {
      output_reference: fx.out_ref(2),
      output: Output {
        ..fx.prize_input(fx.prize()).output,
        address: address.from_script(fx.vesting_hash)
          |> address.with_delegation_key(fx.operator),
      },
    }
  run_draw(
    fx.secret,
    Transaction { ..tx, inputs: [fx.raffle_input(d), fx.prize_input(fx.prize()), staked] },
  )
}

test draw_pays_the_winner_at_any_stake_address() {
  let tx = draw_tx(the_winner())
  let out =
    Output {
      ..fx.pay_to(the_winner(), 100_000_000),
      address: address.from_verification_key(the_winner())
        |> address.with_delegation_key(fx.bob),
    }
  run_draw(fx.secret, Transaction { ..tx, outputs: [out] })
}

test draw_split_over_two_outputs_to_the_winner() {
  let tx = draw_tx(the_winner())
  run_draw(
    fx.secret,
    Transaction {
      ..tx,
      outputs: [fx.pay_to(the_winner(), 60_000_000), fx.pay_to(the_winner(), 40_000_000)],
    },
  )
}

test draw_after_the_reveal_deadline_is_still_allowed() {
  let tx = draw_tx(the_winner())
  run_draw(fx.secret, Transaction { ..tx, validity_range: fx.after_deadline() })
}

test draw_with_an_open_ended_range() fail {
  let tx = draw_tx(the_winner())
  run_draw(
    fx.secret,
    Transaction { ..tx, validity_range: interval.before(fx.reveal_deadline) },
  )
}

test void_minting_a_new_thread_on_the_side() fail {
  let tx = void_tx(fx.raffle_datum([], 0), fx.after_close())
  run_void(Transaction { ..tx, mint: assets.add(tx.mint, fx.raffle_hash, "new", 1) })
}

test close_thread_cannot_mint() fail {
  raffle.mint(
    fx.settings_policy,
    fx.settings_token_name,
    fx.ticket_policy,
    fx.vesting_hash,
    CloseThread,
    fx.raffle_hash,
    Transaction { ..fx.base_tx(), mint: assets.from_asset(fx.raffle_hash, "x", 1) },
  )
}

test open_minting_two_threads() fail {
  let tx = open_tx(fresh())
  run_open(Transaction { ..tx, mint: assets.add(tx.mint, fx.raffle_hash, "twin", 1) })
}

test open_with_an_extra_token_in_the_state() fail {
  let tx = open_tx(fresh())
  expect [state, lock] = tx.outputs
  let stuffed =
    Output { ..state, value: assets.add(state.value, fx.ticket_policy, fx.week, 100) }
  run_open(Transaction { ..tx, outputs: [stuffed, lock] })
}

test open_with_a_reference_script_in_the_state() fail {
  let tx = open_tx(fresh())
  expect [state, lock] = tx.outputs
  run_open(
    Transaction {
      ..tx,
      outputs: [Output { ..state, reference_script: Some(fx.raffle_hash) }, lock],
    },
  )
}

test open_with_two_state_outputs() fail {
  let tx = open_tx(fresh())
  expect [state, lock] = tx.outputs
  run_open(Transaction { ..tx, outputs: [state, state, lock] })
}

test open_with_a_script_sponsor_that_did_not_run() fail {
  let prize = VestingDatum { ..fx.prize(), locker: Script(fx.ticket_policy) }
  let d = RaffleDatum { ..fresh(), prize: prize }
  let tx = open_tx(d)
  run_open(Transaction { ..tx, extra_signatories: [fx.operator] })
}

test open_with_a_script_sponsor_that_ran() {
  let prize = VestingDatum { ..fx.prize(), locker: Script(fx.ticket_policy) }
  let d = RaffleDatum { ..fresh(), prize: prize }
  let tx = open_tx(d)
  run_open(
    Transaction {
      ..tx,
      extra_signatories: [fx.operator],
      withdrawals: [Pair(Script(fx.ticket_policy), 0)],
    },
  )
}

test open_with_close_after_reveal_deadline() fail {
  run_open(open_tx(RaffleDatum { ..fresh(), reveal_deadline: fx.close_time }))
}

// Pluggable authorization for the operator -----------------------------------
// The operator is a ContractsLibrary credential: a key signs, a script (a
// multisig, a DAO) runs as a withdraw-0.

fn script_operator() -> Config {
  Config { ..fx.config(), operator: Script(fx.multisig_hash) }
}

fn with_config(tx: Transaction, config: Config) -> Transaction {
  Transaction { ..tx, reference_inputs: [fx.settings_input_with(config)] }
}

test open_with_a_script_operator_that_ran() {
  let tx = with_config(open_tx(fresh()), script_operator())
  run_open(
    Transaction {
      ..tx,
      extra_signatories: [fx.sponsor],
      withdrawals: [Pair(Script(fx.multisig_hash), 0)],
    },
  )
}

test open_with_a_script_operator_that_did_not_run() fail {
  let tx = with_config(open_tx(fresh()), script_operator())
  run_open(Transaction { ..tx, extra_signatories: [fx.operator, fx.sponsor] })
}

test open_with_the_script_operator_as_sponsor() fail {
  let prize = VestingDatum { ..fx.prize(), locker: Script(fx.multisig_hash) }
  let tx = with_config(open_tx(RaffleDatum { ..fresh(), prize: prize }), script_operator())
  run_open(
    Transaction {
      ..tx,
      extra_signatories: [],
      withdrawals: [Pair(Script(fx.multisig_hash), 0)],
    },
  )
}

test void_with_a_script_operator_that_ran() {
  let tx = with_config(void_tx(fx.raffle_datum([], 0), fx.after_close()), script_operator())
  run_void(
    Transaction {
      ..tx,
      extra_signatories: [],
      withdrawals: [Pair(Script(fx.raffle_hash), 0), Pair(Script(fx.multisig_hash), 0)],
    },
  )
}

test void_with_a_script_operator_that_did_not_run() fail {
  let tx = with_config(void_tx(fx.raffle_datum([], 0), fx.after_close()), script_operator())
  run_void(tx)
}

/// With a script operator, a player whose key hash happens to equal the
/// script hash is a different credential and may enter.
test enter_when_the_operator_is_a_script() {
  let before = fx.raffle_datum([], 0)
  let after = fx.raffle_datum([Pair(fx.alice, 10)], 10)
  let config = Config { ..fx.config(), operator: Script(fx.alice) }
  run_enter(before, fx.alice, 10, with_config(enter_tx(before, after, fx.alice, 10), config))
}

// Budget probes ---------------------------------------------------------------
// Worst case for each action with `n` distinct players already entered: a new
// player appends at the end of the list. The reported units include building
// the fixture, so they overestimate the validator's own cost.

fn many(n: Int) -> Pairs<ByteArray, Int> {
  list.range(1, n)
    |> list.map(
        fn(i) {
          Pair(
            bytearray.concat(
              #"00000000000000000000000000000000000000000000000000",
              bytearray.from_int_big_endian(i, 3),
            ),
            50,
          )
        },
      )
}

fn enter_with(n: Int) -> Bool {
  let before = fx.raffle_datum(many(n), 50 * n)
  let after =
    fx.raffle_datum(list.concat(many(n), [Pair(fx.alice, 50)]), 50 * n + 50)
  run_enter(before, fx.alice, 50, enter_tx(before, after, fx.alice, 50))
}

fn draw_with(n: Int) -> Bool {
  let es = many(n)
  let d = fx.revealed(fx.raffle_datum(es, 50 * n))
  let w = draw.winner(fx.secret, fx.sponsor_secret, es, 50 * n)
  run_draw(
    fx.secret,
    Transaction {
      ..draw_tx(w),
      inputs: [fx.raffle_input(d), fx.prize_input(fx.prize())],
    },
  )
}

test budget_enter_100() {
  enter_with(100)
}

test budget_enter_300() {
  enter_with(300)
}

test budget_enter_450() {
  enter_with(450)
}

test budget_draw_100() {
  draw_with(100)
}

test budget_draw_450() {
  draw_with(450)
}

fn enter_fixture_only(n: Int) -> Bool {
  let before = fx.raffle_datum(many(n), 50 * n)
  let after =
    fx.raffle_datum(list.concat(many(n), [Pair(fx.alice, 50)]), 50 * n + 50)
  let tx = enter_tx(before, after, fx.alice, 50)
  list.length(tx.outputs) == 1 && before.total < after.total
}

test budget_fixture_450() {
  enter_fixture_only(450)
}

test budget_fixture_300() {
  enter_fixture_only(300)
}

/// F4: the two-party draw only means something if the sponsor is not the
/// operator. A second key held by the operator can't be detected on-chain,
/// but the trivial case can.
test open_with_the_operator_as_sponsor() fail {
  let prize = VestingDatum { ..fx.prize(), locker: VerificationKey(fx.operator) }
  let d = RaffleDatum { ..fresh(), prize: prize }
  run_open(Transaction { ..open_tx(d), extra_signatories: [fx.operator] })
}

/// F5: a second raffle deployment that shares the ticket policy (for example
/// the preprod deployment from before this review, since the tickets script
/// did not change) runs the same Enter check. One burn of 10 tickets must not
/// count as an entry in both raffles.
test enter_two_deployments_with_one_burn() fail {
  let (before, after, tx) = first_entry()
  let old_hash = #"01d000000000000000000000000000000000000000000000000000dd"
  let old_state =
    Input {
      output_reference: fx.out_ref(6),
      output: Output {
        ..fx.raffle_output(before),
        address: address.from_script(old_hash),
        value: assets.from_lovelace(5_000_000)
          |> assets.add(old_hash, fx.raffle_id, 1),
      },
    }
  let old_next =
    Output {
      ..old_state.output,
      datum: InlineDatum(after),
    }
  run_enter(
    before,
    fx.alice,
    10,
    Transaction {
      ..tx,
      inputs: [fx.raffle_input(before), old_state, fx.wallet_input(fx.alice, 5)],
      outputs: [fx.raffle_output(after), old_next],
    },
  )
}

/// F5: the same on the draw side. Two raffles from different deployments with
/// the same winner must not share one payment to that winner.
test draw_two_deployments_with_one_payment() fail {
  let d = fx.revealed(fx.raffle_datum(entries(), 50))
  let tx = draw_tx(the_winner())
  let old_hash = #"01d000000000000000000000000000000000000000000000000000dd"
  let old_state =
    Input {
      output_reference: fx.out_ref(6),
      output: Output {
        ..fx.raffle_output(d),
        address: address.from_script(old_hash),
        value: assets.from_lovelace(5_000_000)
          |> assets.add(old_hash, fx.raffle_id, 1),
      },
    }
  run_draw(
    fx.secret,
    Transaction {
      ..tx,
      inputs: [fx.raffle_input(d), fx.prize_input(fx.prize()), old_state],
    },
  )
}

// Reveal (F6) -------------------------------------------------------------------

fn reveal_tx(before: RaffleDatum, after: RaffleDatum) -> Transaction {
  Transaction {
    ..fx.base_tx(),
    inputs: [fx.raffle_input(before), fx.wallet_input(fx.sponsor, 5)],
    outputs: [fx.raffle_output(after)],
    extra_signatories: [fx.sponsor],
    validity_range: fx.after_close(),
  }
}

fn run_reveal(before: RaffleDatum, secret: ByteArray, tx: Transaction) -> Bool {
  raffle.spend(
    fx.settings_policy,
    fx.settings_token_name,
    fx.ticket_policy,
    fx.vesting_hash,
    Some(before),
    Reveal { sponsor_secret: secret },
    fx.out_ref(0),
    tx,
  )
}

fn closed() -> RaffleDatum {
  fx.raffle_datum(entries(), 50)
}

test reveal_after_close() {
  run_reveal(closed(), fx.sponsor_secret, reveal_tx(closed(), fx.revealed(closed())))
}

test reveal_before_close() fail {
  let tx = reveal_tx(closed(), fx.revealed(closed()))
  run_reveal(closed(), fx.sponsor_secret, Transaction { ..tx, validity_range: fx.before_close() })
}

test reveal_after_the_deadline() fail {
  let tx = reveal_tx(closed(), fx.revealed(closed()))
  run_reveal(closed(), fx.sponsor_secret, Transaction { ..tx, validity_range: fx.after_deadline() })
}

test reveal_without_the_sponsor() fail {
  let tx = reveal_tx(closed(), fx.revealed(closed()))
  run_reveal(closed(), fx.sponsor_secret, Transaction { ..tx, extra_signatories: [fx.operator] })
}

test reveal_the_wrong_secret() fail {
  let after = RaffleDatum { ..closed(), sponsor_reveal: Some("guess") }
  run_reveal(closed(), "guess", reveal_tx(closed(), after))
}

test reveal_twice() fail {
  let done = fx.revealed(closed())
  run_reveal(done, fx.sponsor_secret, reveal_tx(done, done))
}

test reveal_changing_the_entries() fail {
  let after = fx.revealed(fx.raffle_datum([Pair(fx.alice, 50)], 50))
  run_reveal(closed(), fx.sponsor_secret, reveal_tx(closed(), after))
}

test reveal_with_another_script_input() fail {
  let tx = reveal_tx(closed(), fx.revealed(closed()))
  run_reveal(
    closed(),
    fx.sponsor_secret,
    Transaction { ..tx, inputs: [fx.raffle_input(closed()), fx.prize_input(fx.prize())] },
  )
}

test reveal_while_minting() fail {
  let tx = reveal_tx(closed(), fx.revealed(closed()))
  run_reveal(
    closed(),
    fx.sponsor_secret,
    Transaction { ..tx, mint: assets.from_asset(fx.ticket_policy, fx.week, -1) },
  )
}

test reveal_taking_the_thread_nft() fail {
  let tx = reveal_tx(closed(), fx.revealed(closed()))
  let out =
    Output { ..fx.raffle_output(fx.revealed(closed())), value: assets.from_lovelace(5_000_000) }
  run_reveal(closed(), fx.sponsor_secret, Transaction { ..tx, outputs: [out] })
}

test open_with_the_sponsor_secret_already_revealed() fail {
  run_open(open_tx(fx.revealed(fresh())))
}

// EnterBatch (entry boxes) ----------------------------------------------------

/// The refund outputs a correct sweep of `boxes` carries: one per player,
/// in ascending player order, paying back the lovelace of that player's boxes.
fn refunds(boxes: List<Input>) -> List<Output> {
  list.map(
    boxes,
    fn(input) {
      expect InlineDatum(raw) = input.output.datum
      expect box: EntryBox = raw
      Pair(box.player, Credit { tickets: 0, lovelace: assets.lovelace_of(input.output.value) })
    },
  )
    |> sort_credits
    |> list.foldr(
        [],
        fn(Pair(player, credit), acc) {
          when acc is {
            [Pair(p, l), ..rest] ->
              if p == player {
                [Pair(p, l + credit.lovelace), ..rest]
              } else {
                [Pair(player, credit.lovelace), ..acc]
              }
            [] -> [Pair(player, credit.lovelace)]
          }
        },
      )
    |> list.map(fn(Pair(player, lovelace)) { fx.pay_to(player, lovelace) })
}

fn batch_tx(
  before: RaffleDatum,
  after: RaffleDatum,
  boxes: List<Input>,
  burned: Int,
) -> Transaction {
  Transaction {
    ..fx.base_tx(),
    inputs: list.concat([fx.raffle_input(before), fx.wallet_input(fx.operator, 5)], boxes),
    outputs: [fx.raffle_output(after), ..refunds(boxes)],
    mint: assets.from_asset(fx.ticket_policy, fx.week, -burned),
    validity_range: fx.before_close(),
  }
}

fn run_batch(before: RaffleDatum, tx: Transaction) -> Bool {
  raffle.spend(
    fx.settings_policy,
    fx.settings_token_name,
    fx.ticket_policy,
    fx.vesting_hash,
    Some(before),
    EnterBatch,
    fx.out_ref(0),
    tx,
  )
}

fn two_boxes() -> List<Input> {
  [fx.box_input(fx.alice, 10, 20), fx.box_input(fx.bob, 5, 21)]
}

test batch_two_new_players() {
  let before = fx.raffle_datum([], 0)
  let after = fx.raffle_datum([Pair(fx.alice, 10), Pair(fx.bob, 5)], 15)
  run_batch(before, batch_tx(before, after, two_boxes(), 15))
}

test batch_out_of_key_order() fail {
  let before = fx.raffle_datum([Pair(fx.bob, 20)], 20)
  let after = fx.raffle_datum([Pair(fx.bob, 25), Pair(fx.alice, 10)], 35)
  run_batch(before, batch_tx(before, after, two_boxes(), 15))
}

test enter_inserts_in_key_order() {
  let before = fx.raffle_datum([Pair(fx.bob, 20)], 20)
  let after = fx.raffle_datum([Pair(fx.alice, 10), Pair(fx.bob, 20)], 30)
  run_enter(before, fx.alice, 10, enter_tx(before, after, fx.alice, 10))
}

test batch_adds_to_an_existing_entry() {
  let before = fx.raffle_datum([Pair(fx.bob, 20)], 20)
  let after = fx.raffle_datum([Pair(fx.alice, 10), Pair(fx.bob, 25)], 35)
  run_batch(before, batch_tx(before, after, two_boxes(), 15))
}

test batch_same_player_two_boxes_over_the_cap() fail {
  let before = fx.raffle_datum([Pair(fx.alice, 30)], 30)
  let boxes = [fx.box_input(fx.alice, 15, 20), fx.box_input(fx.alice, 10, 21)]
  let after = fx.raffle_datum([Pair(fx.alice, 55)], 55)
  run_batch(before, batch_tx(before, after, boxes, 25))
}

test batch_burning_less_than_the_boxes_hold() fail {
  let before = fx.raffle_datum([], 0)
  let after = fx.raffle_datum([Pair(fx.alice, 10), Pair(fx.bob, 5)], 15)
  run_batch(before, batch_tx(before, after, two_boxes(), 10))
}

test batch_crediting_the_wrong_player() fail {
  let before = fx.raffle_datum([], 0)
  let after = fx.raffle_datum([Pair(fx.bob, 15)], 15)
  run_batch(before, batch_tx(before, after, two_boxes(), 15))
}

test batch_with_a_box_for_another_raffle() fail {
  let before = fx.raffle_datum([], 0)
  let other =
    Input {
      ..fx.box_input(fx.alice, 10, 20),
      output: Output {
        ..fx.box_input(fx.alice, 10, 20).output,
        datum: InlineDatum(EntryBox { player: fx.alice, raffle_id: "another" }),
      },
    }
  let after = fx.raffle_datum([Pair(fx.alice, 10)], 10)
  run_batch(before, batch_tx(before, after, [other], 10))
}

test batch_with_last_weeks_tickets() fail {
  let before = fx.raffle_datum([], 0)
  let old =
    Input {
      ..fx.box_input(fx.alice, 10, 20),
      output: Output {
        ..fx.box_input(fx.alice, 10, 20).output,
        value: assets.from_lovelace(1_500_000)
          |> assets.add(fx.ticket_policy, "2026-W49", 10),
      },
    }
  let after = fx.raffle_datum([Pair(fx.alice, 10)], 10)
  let tx = batch_tx(before, after, [old], 0)
  run_batch(
    before,
    Transaction { ..tx, mint: assets.from_asset(fx.ticket_policy, "2026-W49", -10) },
  )
}

/// A box holding anything else (here a second token) is refused rather than
/// letting the sweeper keep the extra asset.
test batch_with_a_box_holding_another_token() fail {
  let before = fx.raffle_datum([], 0)
  let extra =
    Input {
      ..fx.box_input(fx.alice, 10, 20),
      output: Output {
        ..fx.box_input(fx.alice, 10, 20).output,
        value: assets.add(fx.box_input(fx.alice, 10, 20).output.value, fx.settings_policy, "nft", 1),
      },
    }
  let after = fx.raffle_datum([Pair(fx.alice, 10)], 10)
  run_batch(before, batch_tx(before, after, [extra], 10))
}

test batch_with_an_empty_box() fail {
  let before = fx.raffle_datum([], 0)
  let empty =
    Input {
      ..fx.box_input(fx.alice, 10, 20),
      output: Output { ..fx.box_input(fx.alice, 10, 20).output, value: assets.from_lovelace(1_500_000) },
    }
  let after = fx.raffle_datum([Pair(fx.alice, 0)], 0)
  run_batch(before, batch_tx(before, after, [empty], 0))
}

test batch_with_an_operator_box() fail {
  let before = fx.raffle_datum([], 0)
  let after = fx.raffle_datum([Pair(fx.operator, 10)], 10)
  run_batch(before, batch_tx(before, after, [fx.box_input(fx.operator, 10, 20)], 10))
}

test batch_after_close() fail {
  let before = fx.raffle_datum([], 0)
  let after = fx.raffle_datum([Pair(fx.alice, 10), Pair(fx.bob, 5)], 15)
  let tx = batch_tx(before, after, two_boxes(), 15)
  run_batch(before, Transaction { ..tx, validity_range: fx.after_close() })
}

test batch_with_no_boxes() fail {
  let before = fx.raffle_datum([], 0)
  run_batch(before, batch_tx(before, before, [], 0))
}

/// Any other script input must be a box for this raffle; here the prize.
test batch_with_another_script_input() fail {
  let before = fx.raffle_datum([], 0)
  let after = fx.raffle_datum([Pair(fx.alice, 10), Pair(fx.bob, 5)], 15)
  let tx = batch_tx(before, after, two_boxes(), 15)
  run_batch(
    before,
    Transaction { ..tx, inputs: list.concat(tx.inputs, [fx.prize_input(fx.prize())]) },
  )
}

test batch_minting_a_raffle_token_on_the_side() fail {
  let before = fx.raffle_datum([], 0)
  let after = fx.raffle_datum([Pair(fx.alice, 10), Pair(fx.bob, 5)], 15)
  let tx = batch_tx(before, after, two_boxes(), 15)
  run_batch(before, Transaction { ..tx, mint: assets.add(tx.mint, fx.raffle_hash, "x", 1) })
}

/// A key-locked input carrying an EntryBox-shaped datum is not a box: it is
/// ignored, so its tickets can't be credited.
test batch_ignores_key_locked_lookalikes() fail {
  let before = fx.raffle_datum([], 0)
  let lookalike =
    Input {
      ..fx.box_input(fx.alice, 10, 20),
      output: Output {
        ..fx.box_input(fx.alice, 10, 20).output,
        address: address.from_verification_key(fx.alice),
      },
    }
  let after = fx.raffle_datum([Pair(fx.alice, 10)], 10)
  run_batch(before, batch_tx(before, after, [lookalike], 10))
}

// V2: the boxes' ada goes back to their players ------------------------------
// The valid sweep is `batch_two_new_players`: alice (1.5 ada box) and bob
// (1.5 ada box) each get an output paying their box's ada back.

fn two_new_players() -> (RaffleDatum, Transaction) {
  let before = fx.raffle_datum([], 0)
  let after = fx.raffle_datum([Pair(fx.alice, 10), Pair(fx.bob, 5)], 15)
  (before, batch_tx(before, after, two_boxes(), 15))
}

fn with_outputs(tx: Transaction, refund_outputs: List<Output>) -> Transaction {
  expect [state, ..] = tx.outputs
  Transaction { ..tx, outputs: [state, ..refund_outputs] }
}

/// The attack the review found: a bot sweeps pending boxes and keeps their ada.
test batch_sweeper_keeps_the_boxes_ada() fail {
  let (before, tx) = two_new_players()
  run_batch(before, with_outputs(tx, [fx.pay_to(fx.operator, 3_000_000)]))
}

test batch_refund_to_the_wrong_key() fail {
  let (before, tx) = two_new_players()
  run_batch(
    before,
    with_outputs(tx, [fx.pay_to(fx.bob, 1_500_000), fx.pay_to(fx.bob, 1_500_000)]),
  )
}

test batch_refund_one_lovelace_short() fail {
  let (before, tx) = two_new_players()
  run_batch(
    before,
    with_outputs(tx, [fx.pay_to(fx.alice, 1_499_999), fx.pay_to(fx.bob, 1_500_000)]),
  )
}

test batch_refund_missing_for_one_player() fail {
  let (before, tx) = two_new_players()
  run_batch(before, with_outputs(tx, [fx.pay_to(fx.alice, 1_500_000)]))
}

/// The refund to a script address with the player's key as stake part is not
/// a refund to the player.
test batch_refund_to_a_script_staked_by_the_player() fail {
  let (before, tx) = two_new_players()
  let trap =
    Output {
      ..fx.pay_to(fx.alice, 1_500_000),
      address: address.from_script(fx.vesting_hash)
        |> address.with_delegation_key(fx.alice),
    }
  run_batch(before, with_outputs(tx, [trap, fx.pay_to(fx.bob, 1_500_000)]))
}

/// Refunds go in ascending player order (one pass over the outputs).
test batch_refunds_out_of_order() fail {
  let (before, tx) = two_new_players()
  run_batch(
    before,
    with_outputs(tx, [fx.pay_to(fx.bob, 1_500_000), fx.pay_to(fx.alice, 1_500_000)]),
  )
}

test batch_refunds_with_other_outputs_in_between() {
  let (before, tx) = two_new_players()
  run_batch(
    before,
    with_outputs(
      tx,
      [
        fx.pay_to(fx.operator, 9_000_000),
        fx.pay_to(fx.alice, 1_500_000),
        fx.pay_to(fx.operator, 1_000_000),
        fx.pay_to(fx.bob, 1_500_000),
      ],
    ),
  )
}

test batch_refund_at_any_stake_address() {
  let (before, tx) = two_new_players()
  let staked =
    Output {
      ..fx.pay_to(fx.alice, 1_500_000),
      address: address.from_verification_key(fx.alice)
        |> address.with_delegation_key(fx.bob),
    }
  run_batch(before, with_outputs(tx, [staked, fx.pay_to(fx.bob, 1_500_000)]))
}

/// Two boxes of one player: one refund output covering both.
test batch_one_refund_for_two_boxes() {
  let before = fx.raffle_datum([], 0)
  let boxes = [fx.box_input(fx.alice, 15, 20), fx.box_input(fx.alice, 10, 21)]
  let after = fx.raffle_datum([Pair(fx.alice, 25)], 25)
  let tx = batch_tx(before, after, boxes, 25)
  run_batch(before, with_outputs(tx, [fx.pay_to(fx.alice, 3_000_000)]))
}

/// ...which must cover both boxes, not just one.
test batch_one_box_refunded_of_two() fail {
  let before = fx.raffle_datum([], 0)
  let boxes = [fx.box_input(fx.alice, 15, 20), fx.box_input(fx.alice, 10, 21)]
  let after = fx.raffle_datum([Pair(fx.alice, 25)], 25)
  let tx = batch_tx(before, after, boxes, 25)
  run_batch(before, with_outputs(tx, [fx.pay_to(fx.alice, 1_500_000)]))
}

/// Two half refunds to the same player don't add up: each player gets one
/// output covering all of their boxes.
test batch_refund_split_over_two_outputs() fail {
  let before = fx.raffle_datum([], 0)
  let boxes = [fx.box_input(fx.alice, 15, 20), fx.box_input(fx.alice, 10, 21)]
  let after = fx.raffle_datum([Pair(fx.alice, 25)], 25)
  let tx = batch_tx(before, after, boxes, 25)
  run_batch(
    before,
    with_outputs(tx, [fx.pay_to(fx.alice, 1_500_000), fx.pay_to(fx.alice, 1_500_000)]),
  )
}

/// Entry boxes left at close can't be taken by a void.
test void_with_an_entry_box() fail {
  let tx = void_tx(fx.raffle_datum([], 0), fx.after_close())
  run_void(Transaction { ..tx, inputs: list.concat(tx.inputs, [fx.box_input(fx.alice, 10, 20)]) })
}

// Budget probes for EnterBatch: `b` new players' boxes swept into a raffle
// that already has `n` players (worst case: every box appends at the end).

fn batch_with(n: Int, b: Int) -> Bool {
  batch_with_mode(n, b, False)
}

fn batch_with_mode(n: Int, b: Int, fixture_only: Bool) -> Bool {
  let existing = many(n)
  let boxes =
    list.range(1, b)
      |> list.map(
          fn(i) {
            let key =
              bytearray.concat(
                #"ff000000000000000000000000000000000000000000000000",
                bytearray.from_int_big_endian(i, 3),
              )
            fx.box_input(key, 10, 100 + i)
          },
        )
  let added =
    list.map(
      boxes,
      fn(input) {
        expect InlineDatum(raw) = input.output.datum
        expect box: EntryBox = raw
        Pair(box.player, 10)
      },
    )
  let before = fx.raffle_datum(existing, 50 * n)
  let after = fx.raffle_datum(list.concat(existing, added), 50 * n + 10 * b)
  let tx = batch_tx(before, after, boxes, 10 * b)
  if fixture_only {
    list.length(tx.inputs) > b && before.total < after.total
  } else {
    run_batch(before, tx)
  }
}

test budget_batch_fixture_100_plus_40() {
  batch_fixture(100, 40)
}

fn batch_fixture(n: Int, b: Int) -> Bool {
  batch_with_mode(n, b, True)
}

test budget_batch_0_plus_40() {
  batch_with(0, 40)
}

test budget_batch_100_plus_40() {
  batch_with(100, 40)
}

test budget_batch_200_plus_40() {
  batch_with(200, 40)
}

test budget_batch_fixture_0_plus_40() {
  batch_fixture(0, 40)
}

test budget_batch_fixture_200_plus_40() {
  batch_fixture(200, 40)
}

test budget_batch_0_plus_20() {
  batch_with(0, 20)
}

test budget_batch_fixture_0_plus_20() {
  batch_fixture(0, 20)
}
