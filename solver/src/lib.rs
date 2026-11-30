//! Shared pieces of the PokerTrainer solver tools: spot configs, building a game
//! from a spot and board, and turning solver nodes into JSON for the web app.

pub mod locks;
pub mod multiway;
pub mod preflop;
pub mod profile;

use postflop_solver::*;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// Chip units per big blind. The solver works in integers, so we use 1/20 bb.
pub const CHIPS_PER_BB: f64 = 20.0;

#[derive(Serialize, Deserialize, Clone)]
pub struct StreetBets {
    pub oop: String,
    pub ip: String,
    pub raise: String,
    #[serde(default)]
    pub donk: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Bets {
    pub flop: StreetBets,
    pub turn: StreetBets,
    pub river: StreetBets,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Ranges {
    pub oop: String,
    pub ip: String,
}

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
pub struct Rake {
    #[serde(default)]
    pub rate: f64,
    #[serde(default)]
    pub cap_bb: f64,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Spot {
    #[serde(default)]
    pub id: String,
    pub pot_bb: f64,
    pub stack_bb: f64,
    pub ranges: Ranges,
    pub bets: Bets,
    #[serde(default)]
    pub rake: Rake,
}

/// Identifies the game tree a spot builds on a board, ignoring the spot's id.
pub fn tree_key(spot: &Spot, board: &str) -> String {
    let spot = Spot { id: String::new(), ..spot.clone() };
    format!("{}|{board}", serde_json::to_string(&spot).unwrap_or_default())
}

pub fn bet_sizes(s: &StreetBets) -> Result<[BetSizeOptions; 2], String> {
    Ok([
        BetSizeOptions::try_from((s.oop.as_str(), s.raise.as_str()))?,
        BetSizeOptions::try_from((s.ip.as_str(), s.raise.as_str()))?,
    ])
}

pub fn donk_sizes(s: &StreetBets) -> Result<Option<DonkSizeOptions>, String> {
    s.donk
        .as_deref()
        .map(DonkSizeOptions::try_from)
        .transpose()
}

pub fn bb(chips: i32) -> f64 {
    round(chips as f64 / CHIPS_PER_BB, 2)
}

pub fn round(x: f64, digits: i32) -> f64 {
    let m = 10f64.powi(digits);
    (x * m).round() / m
}

/// What each player has put in on the current street, in chips.
///
/// postflop-solver's `total_bet_amount` counts the whole hand, while the amounts in `Bet`, `Raise`
/// and `AllIn` are for the current street. This replays the game's history to find what both
/// players had in when the street began. It leaves the game at the same node, but with the
/// normalized weights no longer cached.
pub fn street_bets(game: &mut PostFlopGame) -> [i32; 2] {
    let total = game.total_bet_amount();
    let history = game.history().to_vec();
    game.back_to_root();
    let mut start = 0;
    for &step in &history {
        if game.is_chance_node() {
            // Both players have put in the same amount when a street ends.
            start = game.total_bet_amount()[0];
        }
        game.play(step);
    }
    [total[0] - start, total[1] - start]
}

/// Describes an action as JSON, with sizes in bb and as a fraction of the pot before the action.
/// `pot_chips` is the whole pot; `street_bets` is what each player has put in on this street
/// (see [`street_bets`]).
pub fn action_json(action: &Action, pot_chips: i32, street_bets: [i32; 2], player: usize) -> Value {
    let to_call = (street_bets[player ^ 1] - street_bets[player]).max(0);
    let sized = |kind: &str, to: i32| {
        // `to` is the player's total commitment on this street; the extra chips put in
        // beyond calling, relative to the pot after calling, is the conventional "% pot".
        let added = to - street_bets[player];
        let pot_after_call = pot_chips + to_call;
        let pct = ((added - to_call) as f64 / pot_after_call as f64 * 100.0).round() as i64;
        json!({ "type": kind, "to_bb": bb(to), "add_bb": bb(added), "pct": pct })
    };
    match *action {
        Action::Fold => json!({ "type": "fold" }),
        Action::Check => json!({ "type": "check" }),
        Action::Call => json!({ "type": "call", "add_bb": bb(to_call) }),
        Action::Bet(to) => sized("bet", to),
        Action::Raise(to) => sized("raise", to),
        Action::AllIn(to) => sized("allin", to),
        _ => json!({ "type": "other" }),
    }
}

pub fn action_label(v: &Value) -> String {
    match v["type"].as_str().unwrap_or("") {
        "fold" => "Fold".into(),
        "check" => "Check".into(),
        "call" => "Call".into(),
        "bet" => format!("Bet {}%", v["pct"]),
        "raise" => format!("Raise {}bb", v["to_bb"]),
        "allin" => "All-in".into(),
        _ => "?".into(),
    }
}


/// The rake cap in chips. A cap of 0 means no cap, as in the preflop and multiway solvers;
/// postflop-solver takes a cap of 0 as no rake at all, so it gets the biggest pot there can be.
pub fn rake_cap_chips(spot: &Spot) -> f64 {
    if spot.rake.rate > 0.0 && spot.rake.cap_bb <= 0.0 {
        (spot.pot_bb + 2.0 * spot.stack_bb) * CHIPS_PER_BB
    } else {
        spot.rake.cap_bb * CHIPS_PER_BB
    }
}

/// Builds an unsolved game for a spot on a board of 3, 4 or 5 cards (e.g. "Ks7d2c" or "Ks7d2cQh").
/// Returns the game and the starting pot in chips. Memory is not allocated yet.
pub fn build_game(spot: &Spot, board: &str) -> Result<(PostFlopGame, i32), String> {
    if board.len() < 6 || board.len() > 10 || board.len() % 2 != 0 {
        return Err(format!("board must be 3 to 5 cards, got {board:?}"));
    }
    let flop = flop_from_str(&board[..6])?;
    let turn = if board.len() >= 8 { card_from_str(&board[6..8])? } else { NOT_DEALT };
    let river = if board.len() == 10 { card_from_str(&board[8..10])? } else { NOT_DEALT };
    let initial_state = match board.len() {
        6 => BoardState::Flop,
        8 => BoardState::Turn,
        _ => BoardState::River,
    };
    let card_config = CardConfig {
        range: [spot.ranges.oop.parse()?, spot.ranges.ip.parse()?],
        flop,
        turn,
        river,
    };

    let starting_pot = (spot.pot_bb * CHIPS_PER_BB).round() as i32;
    let tree_config = TreeConfig {
        initial_state,
        starting_pot,
        effective_stack: (spot.stack_bb * CHIPS_PER_BB).round() as i32,
        rake_rate: spot.rake.rate,
        rake_cap: rake_cap_chips(spot),
        flop_bet_sizes: bet_sizes(&spot.bets.flop)?,
        turn_bet_sizes: bet_sizes(&spot.bets.turn)?,
        river_bet_sizes: bet_sizes(&spot.bets.river)?,
        turn_donk_sizes: donk_sizes(&spot.bets.turn)?,
        river_donk_sizes: donk_sizes(&spot.bets.river)?,
        add_allin_threshold: 1.5,
        force_allin_threshold: 0.15,
        merging_threshold: 0.1,
    };

    let action_tree = ActionTree::new(tree_config)?;
    let game = PostFlopGame::with_config(card_config, action_tree)?;
    Ok((game, starting_pot))
}

/// Range-wide action frequencies of the player to act, weighted by reach.
pub fn range_frequencies(game: &PostFlopGame) -> Vec<f64> {
    let player = game.current_player();
    let n_hands = game.private_cards(player).len();
    let strategy = game.strategy();
    let reach = game.weights(player);
    let n_actions = strategy.len() / n_hands.max(1);
    let total: f64 = reach.iter().map(|&w| w as f64).sum();
    (0..n_actions)
        .map(|a| {
            let f: f64 = (0..n_hands)
                .map(|h| strategy[a * n_hands + h] as f64 * reach[h] as f64)
                .sum();
            if total > 0.0 { round(f / total, 4) } else { 0.0 }
        })
        .collect()
}

/// Describes the current decision node: actions, and for every hand of the player to act
/// `[reach, strategy..., ev..., equity]` (null when the hand doesn't reach this node).
/// The game must be solved and positioned at a decision node.
pub fn decision_node_json(game: &mut PostFlopGame, starting_pot: i32) -> Value {
    let street_bets = street_bets(game);
    game.cache_normalized_weights();

    let player = game.current_player();
    let total = game.total_bet_amount();
    let pot = starting_pot + total[0] + total[1];
    let actions = game.available_actions();
    let actions_json: Vec<Value> = actions
        .iter()
        .map(|a| action_json(a, pot, street_bets, player))
        .collect();

    let n_hands = game.private_cards(player).len();
    let n_actions = actions.len();
    let strategy = game.strategy();
    let ev = game.expected_values_detail(player);
    let reach = game.weights(player).to_vec();
    let combos = game.normalized_weights(player).to_vec();
    let equity = game.equity(player);

    // Range-wide equity and EV for both players, weighted by combos reaching this node.
    let mut range_eq = [0.0; 2];
    let mut range_ev = [0.0; 2];
    for p in 0..2 {
        let w = game.normalized_weights(p);
        range_eq[p] = round(compute_average(&game.equity(p), w) as f64, 4);
        range_ev[p] = round(compute_average(&game.expected_values(p), w) as f64 / CHIPS_PER_BB, 2);
    }

    let mut hands = Vec::with_capacity(n_hands);
    for h in 0..n_hands {
        if combos[h] <= 0.0 || reach[h] <= 1e-4 {
            hands.push(Value::Null);
            continue;
        }
        let mut row = Vec::with_capacity(2 + 2 * n_actions);
        row.push(json!(round(reach[h] as f64, 3)));
        for a in 0..n_actions {
            row.push(json!(round(strategy[a * n_hands + h] as f64, 3)));
        }
        for a in 0..n_actions {
            row.push(json!(round(ev[a * n_hands + h] as f64 / CHIPS_PER_BB, 2)));
        }
        row.push(json!(round(equity[h] as f64, 3)));
        hands.push(Value::Array(row));
    }

    json!({
        "player": if player == 0 { "oop" } else { "ip" },
        "pot_bb": bb(pot),
        "to_call_bb": bb((street_bets[player ^ 1] - street_bets[player]).max(0)),
        "actions": actions_json,
        "equity": range_eq,
        "ev_bb": range_ev,
        "hands": hands,
    })
}

fn side_name(player: usize) -> &'static str {
    if player == 0 {
        "oop"
    } else {
        "ip"
    }
}

/// Every hand of `player` at the current node as `[reach, equity]`, or null when it doesn't get
/// here (the same cut as [`decision_node_json`]). Equity is against the other player's range at
/// the node, so for the player who isn't to act it's against the range the decision is made with.
pub fn range_json(game: &mut PostFlopGame, player: usize) -> Vec<Value> {
    game.cache_normalized_weights();
    let reach = game.weights(player).to_vec();
    let combos = game.normalized_weights(player).to_vec();
    let equity = game.equity(player);
    (0..reach.len())
        .map(|h| {
            if combos[h] <= 0.0 || reach[h] <= 1e-4 {
                Value::Null
            } else {
                json!([round(reach[h] as f64, 3), round(equity[h] as f64, 3)])
            }
        })
        .collect()
}

/// How far the hands at the current decision are from their own best play, on average (weighted by
/// the combos that get here), as a share of the pot. Every action a hand mixes is worth the same
/// once a solve has settled, so this is about zero there, and large on lines the solve rarely
/// reached. Needs the normalized weights cached.
fn unsettled(game: &PostFlopGame, pot: i32) -> f64 {
    let player = game.current_player();
    let n_hands = game.private_cards(player).len();
    let n_actions = game.available_actions().len();
    let strategy = game.strategy();
    let ev = game.expected_values_detail(player);
    let combos = game.normalized_weights(player);
    let (mut total, mut weight) = (0.0f64, 0.0f64);
    for h in 0..n_hands {
        let w = combos[h] as f64;
        if w <= 0.0 {
            continue;
        }
        let mut best = f64::NEG_INFINITY;
        let mut mix = 0.0;
        for a in 0..n_actions {
            let e = ev[a * n_hands + h] as f64;
            best = best.max(e);
            mix += strategy[a * n_hands + h] as f64 * e;
        }
        total += w * (best - mix).max(0.0);
        weight += w;
    }
    if weight > 0.0 && pot > 0 {
        total / weight / pot as f64
    } else {
        0.0
    }
}

/// How the player who answers an action plays, at the node right after it: `{type: "decision",
/// player, pot_bb, to_call_bb, actions, freq, hands, unsettled, called}`, or `{type: "chance"}` or
/// `{type: "terminal"}` when nobody decides next on this street. `hands` is their strategy for
/// every hand (null for hands that don't get here), in the order of their private cards.
/// `called` is the equity of every hand of `actor` (who took the action) against the range that
/// calls it, null for hands that never take it; it's there when calling is one of the answers.
fn answer_json(game: &mut PostFlopGame, starting_pot: i32, actor: usize) -> Value {
    if game.is_terminal_node() {
        return json!({ "type": "terminal" });
    }
    if game.is_chance_node() {
        return json!({ "type": "chance" });
    }
    let player = game.current_player();
    let street = street_bets(game);
    game.cache_normalized_weights();
    let total = game.total_bet_amount();
    let pot = starting_pot + total[0] + total[1];
    let actions = game.available_actions();
    let n_hands = game.private_cards(player).len();
    let strategy = game.strategy();
    let reach = game.weights(player).to_vec();
    let hands: Vec<Value> = (0..n_hands)
        .map(|h| {
            if reach[h] <= 1e-4 {
                Value::Null
            } else {
                json!((0..actions.len()).map(|a| round(strategy[a * n_hands + h] as f64, 3)).collect::<Vec<_>>())
            }
        })
        .collect();
    let mut out = json!({
        "type": "decision",
        "player": side_name(player),
        "pot_bb": bb(pot),
        "to_call_bb": bb((street[player ^ 1] - street[player]).max(0)),
        "actions": actions.iter().map(|a| action_json(a, pot, street, player)).collect::<Vec<_>>(),
        "freq": range_frequencies(game),
        "hands": hands,
        "unsettled": round(unsettled(game, pot), 3),
    });
    if let Some(call) = actions.iter().position(|a| matches!(a, Action::Call)) {
        // After the call the actor's equity is against the calling range, on every runout left.
        game.play(call);
        game.cache_normalized_weights();
        let equity = game.equity(actor);
        let combos = game.normalized_weights(actor);
        out["called"] = json!(equity
            .iter()
            .zip(combos)
            .map(|(&e, &w)| if w > 0.0 { json!(round(e as f64, 3)) } else { Value::Null })
            .collect::<Vec<_>>());
    }
    out
}

/// What the review coach needs at a decision: the node as [`decision_node_json`] gives it, with
/// `combos` and `board` (the solve's `board` as given, plus the cards dealt on the way), plus
/// `other` (the other player's range there: `{player, combos, hands}` with `[reach, equity]` per
/// hand) and `answers` (for each action, how the other player answers it: see [`answer_json`]).
/// Leaves the game at the node.
pub fn coach_json(game: &mut PostFlopGame, starting_pot: i32, board: &str, history: &[usize]) -> Result<Value, String> {
    let actors = locks::navigate(game, history)?;
    if game.is_terminal_node() || game.is_chance_node() {
        return Err("The coach explains decisions, and the hand has no decision at this point.".into());
    }
    let mut board = board.to_string();
    for (&step, actor) in history.iter().zip(&actors) {
        if actor.is_none() {
            board.push_str(&card_to_string(step as u8)?);
        }
    }
    let hero = game.current_player();
    let villain = hero ^ 1;
    let mut node = decision_node_json(game, starting_pot);
    node["combos"] = json!(holes_to_strings(game.private_cards(hero))?);
    node["board"] = json!(board);
    node["other"] = json!({
        "player": side_name(villain),
        "combos": holes_to_strings(game.private_cards(villain))?,
        "hands": range_json(game, villain),
    });
    let n_actions = game.available_actions().len();
    let mut path = history.to_vec();
    let mut answers = Vec::with_capacity(n_actions);
    for a in 0..n_actions {
        path.push(a);
        locks::navigate(game, &path)?;
        answers.push(answer_json(game, starting_pot, hero));
        path.pop();
    }
    node["answers"] = json!(answers);
    locks::navigate(game, history)?;
    Ok(node)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn street(bets: &str) -> StreetBets {
        StreetBets { oop: bets.into(), ip: bets.into(), raise: String::new(), donk: None }
    }

    /// A rake with no cap is taken from every pot, however big; a cap of 0 isn't "no rake".
    #[test]
    fn rake_without_a_cap_is_still_taken() {
        let mut spot = Spot {
            id: String::new(),
            pot_bb: 10.0,
            stack_bb: 50.0,
            ranges: Ranges { oop: "AA".into(), ip: "KK".into() },
            bets: Bets { flop: street("50%"), turn: street("50%"), river: street("50%") },
            rake: Rake { rate: 0.05, cap_bb: 0.0 },
        };
        assert_eq!(rake_cap_chips(&spot), 110.0 * CHIPS_PER_BB);
        spot.rake.cap_bb = 3.0;
        assert_eq!(rake_cap_chips(&spot), 3.0 * CHIPS_PER_BB);
        spot.rake = Rake::default();
        assert_eq!(rake_cap_chips(&spot), 0.0);

        // On the river AA beats KK every time, KK never pays a bet, so AA wins the pot of 10bb
        // less 5% rake. With a cap of 0 taken as no rake, it would win all 10bb.
        spot.rake = Rake { rate: 0.05, cap_bb: 0.0 };
        let (mut game, pot) = build_game(&spot, "Qs7d2c5h3s").unwrap();
        game.allocate_memory(false);
        solve(&mut game, 200, 0.0, false);
        let node = decision_node_json(&mut game, pot);
        let ev = node["ev_bb"][0].as_f64().unwrap();
        assert!((ev - 9.5).abs() < 0.05, "AA's EV {ev}");
    }

    /// The coach gets the other player's range with its equity, and how they answer each action,
    /// with the bettor's equity against the hands that call.
    #[test]
    fn coach_answers_and_called_equity() {
        // On this river AA is ahead of KK and 66 behind: OOP bets AA for value and 66 as a bluff.
        let spot = Spot {
            id: String::new(),
            pot_bb: 10.0,
            stack_bb: 50.0,
            ranges: Ranges { oop: "AA,66".into(), ip: "KK".into() },
            bets: Bets { flop: street("50%"), turn: street("50%"), river: street("50%") },
            rake: Rake::default(),
        };
        let (mut game, pot) = build_game(&spot, "Qs7d2c5h3s").unwrap();
        game.allocate_memory(false);
        solve(&mut game, 300, 0.0, false);
        let node = coach_json(&mut game, pot, "Qs7d2c5h3s", &[]).unwrap();
        assert_eq!(node["player"], "oop");
        assert_eq!(node["board"], "Qs7d2c5h3s");
        let combos: Vec<&str> = node["combos"].as_array().unwrap().iter().map(|c| c.as_str().unwrap()).collect();
        let other = &node["other"];
        assert_eq!(other["player"], "ip");
        // KK beats the six 66 combos and loses to the six AA combos.
        for h in other["hands"].as_array().unwrap() {
            assert!((h[1].as_f64().unwrap() - 0.5).abs() < 1e-3, "KK's equity {h}");
        }
        let actions = node["actions"].as_array().unwrap();
        let bet = actions.iter().position(|a| a["type"] == "bet").unwrap();
        let check = actions.iter().position(|a| a["type"] == "check").unwrap();
        let answer = &node["answers"][bet];
        assert_eq!(answer["type"], "decision");
        assert_eq!(answer["player"], "ip");
        let kinds: Vec<&str> = answer["actions"].as_array().unwrap().iter().map(|a| a["type"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["fold", "call"]);
        assert_eq!(answer["hands"].as_array().unwrap().len(), other["combos"].as_array().unwrap().len());
        // AA always bets, so it has an equity when called: it wins every time.
        let called = answer["called"].as_array().unwrap();
        for (combo, eq) in combos.iter().zip(called) {
            if combo.starts_with('A') {
                assert_eq!(eq.as_f64(), Some(1.0), "{combo}");
            } else if let Some(e) = eq.as_f64() {
                assert_eq!(e, 0.0, "{combo}");
            }
        }
        // The solve has settled: KK's call and fold are worth about the same.
        assert!(answer["unsettled"].as_f64().unwrap() < 0.01, "{}", answer["unsettled"]);
        // After a check IP can't call, so there's no equity when called.
        assert_eq!(node["answers"][check]["type"], "decision");
        assert!(node["answers"][check].get("called").is_none());
        // The game is left at the node it explains.
        assert!(game.history().is_empty());
        // A history that ends the hand isn't a decision.
        assert!(coach_json(&mut game, pot, "Qs7d2c5h3s", &[check, 0]).is_err());
    }

    /// Bets on a later street are sized against that street, not the whole hand.
    #[test]
    fn later_street_sizes_are_per_street() {
        let spot = Spot {
            id: String::new(),
            pot_bb: 10.0,
            stack_bb: 50.0,
            ranges: Ranges { oop: "AA".into(), ip: "KK".into() },
            bets: Bets { flop: street("50%"), turn: street("50%"), river: street("50%") },
            rake: Rake::default(),
        };
        let (mut game, pot) = build_game(&spot, "Qs7d2c5h").unwrap();
        game.allocate_memory(false);
        solve(&mut game, 20, 0.0, false);

        let kind = |node: &Value, t: &str| node["actions"].as_array().unwrap().iter().position(|a| a["type"] == t).unwrap();
        // Turn: OOP bets half the pot (5bb) and IP calls.
        let turn = decision_node_json(&mut game, pot);
        assert_eq!(turn["actions"][kind(&turn, "bet")]["add_bb"], 5.0);
        game.play(kind(&turn, "bet"));
        let facing = decision_node_json(&mut game, pot);
        game.play(kind(&facing, "call"));
        game.play(card_from_str("9c").unwrap() as usize);

        // River: the pot is 20bb, so half the pot is 10bb.
        let river = decision_node_json(&mut game, pot);
        assert_eq!(river["pot_bb"], 20.0);
        assert_eq!(river["to_call_bb"], 0.0);
        let bet = &river["actions"][kind(&river, "bet")];
        assert_eq!((bet["add_bb"].as_f64(), bet["to_bb"].as_f64(), bet["pct"].as_i64()), (Some(10.0), Some(10.0), Some(50)));

        game.play(kind(&river, "bet"));
        let facing = decision_node_json(&mut game, pot);
        assert_eq!(facing["to_call_bb"], 10.0);
        assert_eq!(facing["actions"][kind(&facing, "call")]["add_bb"], 10.0);
        // All-in is the 45bb left behind.
        assert_eq!(facing["actions"][kind(&facing, "allin")]["add_bb"], 45.0);
    }

    /// A turn spot from the ranges a flop line leaves, combo by combo with weights, as the Study
    /// tab sends them to pt-server: the weights are kept, and combos with a board card are out.
    #[test]
    fn turn_spot_from_weighted_combos() {
        let spot = Spot {
            id: String::new(),
            pot_bb: 12.0,
            stack_bb: 44.0,
            ranges: Ranges { oop: "AsAh:0.25,KsKh,KdKc:0.5,Qs7s:0.75,QcJc".into(), ip: "QhQd,JsJh:0.4,9c8c,7d6d:0.3".into() },
            bets: Bets { flop: street("50%"), turn: street("66%"), river: street("75%") },
            rake: Rake::default(),
        };
        let (mut game, pot) = build_game(&spot, "Qc7d2h5s").unwrap();
        game.allocate_memory(false);
        solve(&mut game, 50, 0.0, false);
        game.cache_normalized_weights();
        let combos = holes_to_strings(game.private_cards(0)).unwrap();
        let weights = game.initial_weights(0);
        let weight = |c: &str| combos.iter().position(|x| x == c).map(|i| weights[i]);
        assert_eq!(weight("AsAh"), Some(0.25));
        assert_eq!(weight("KsKh"), Some(1.0));
        assert_eq!(weight("KdKc"), Some(0.5));
        assert_eq!(weight("Qs7s"), Some(0.75));
        // QcJc and 7d6d hold a board card.
        assert_eq!(combos.len(), 4);
        let ip = holes_to_strings(game.private_cards(1)).unwrap();
        assert_eq!(ip, vec!["9c8c", "JsJh", "QhQd"].iter().map(|s| s.to_string()).collect::<Vec<_>>());
        let node = decision_node_json(&mut game, pot);
        assert_eq!(node["pot_bb"], 12.0);
        assert_eq!(node["actions"][1]["add_bb"], 7.9); // 66% of 12bb, in 1/20 bb chips
    }
}
