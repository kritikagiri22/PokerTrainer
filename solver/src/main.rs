//! pt-solver: solves one flop for one spot and exports every flop decision node
//! (strategy + per-action EV for each combo) as JSON for the web viewer/trainer.
//!
//! With `--turns` it also exports a turn report after every flop line that reaches the turn with
//! decisions left: for each turn card, how the first player to act on the turn plays (range-wide
//! frequencies) and both ranges' equity and EV. scripts/build_library.py packs this into the
//! solution library.
//!
//! Usage:
//!   pt-solver --spot spots/btn_vs_bb_srp.json --flop AsKd7c --out AsKd7c.json
//!             [--iters 300] [--accuracy 0.5] [--threads N] [--turns]
//!   (the board can also be 4 or 5 cards: the spot then starts on the turn or the river)
//!   pt-solver --spot spots/btn_vs_bb_srp.json --flop AsKd7c --count     # only print the tree's memory

use postflop_solver::*;
use pt_solver::*;
use serde_json::{json, Value};
use std::time::Instant;

/// How often (in iterations) the solver measures exploitability; it costs about one iteration.
const CHECK_EVERY: u32 = 10;

struct Args {
    spot: String,
    flop: String,
    out: Option<String>,
    iters: u32,
    accuracy: f32,
    threads: Option<usize>,
    turns: bool,
    count: bool,
}

fn parse_args() -> Result<Args, String> {
    let mut spot = None;
    let mut flop = None;
    let mut out = None;
    let mut iters = 300;
    let mut accuracy = 0.5;
    let mut threads = None;
    let mut turns = false;
    let mut count = false;
    let mut it = std::env::args().skip(1);
    while let Some(a) = it.next() {
        match a.as_str() {
            "--turns" => {
                turns = true;
                continue;
            }
            "--count" => {
                count = true;
                continue;
            }
            _ => {}
        }
        let mut val = || it.next().ok_or(format!("missing value for {a}"));
        match a.as_str() {
            "--spot" => spot = Some(val()?),
            "--flop" => flop = Some(val()?),
            "--out" => out = Some(val()?),
            "--iters" => iters = val()?.parse().map_err(|e| format!("--iters: {e}"))?,
            "--accuracy" => accuracy = val()?.parse().map_err(|e| format!("--accuracy: {e}"))?,
            "--threads" => threads = Some(val()?.parse().map_err(|e| format!("--threads: {e}"))?),
            _ => return Err(format!("unknown argument {a}")),
        }
    }
    if out.is_none() && !count {
        return Err("--out is required".into());
    }
    Ok(Args {
        spot: spot.ok_or("--spot is required")?,
        flop: flop.ok_or("--flop is required")?,
        out,
        iters,
        accuracy,
        threads,
        turns,
        count,
    })
}

/// Walks every decision node on the flop (stops at the turn card or a terminal node), and with
/// `turns` reports every turn card after each line that reaches the turn.
fn export_nodes(
    game: &mut PostFlopGame,
    path: &mut Vec<String>,
    history: &mut Vec<usize>,
    starting_pot: i32,
    nodes: &mut Vec<Value>,
    turns: &mut Option<Vec<Value>>,
) {
    if game.is_terminal_node() || game.is_chance_node() {
        return;
    }
    let mut node = decision_node_json(game, starting_pot);
    node["path"] = json!(path.clone());
    let actions_json = node["actions"].as_array().cloned().unwrap_or_default();
    nodes.push(node);

    for (i, a) in actions_json.iter().enumerate() {
        path.push(action_label(a));
        history.push(i);
        game.play(i);
        if let Some(reports) = turns.as_mut() {
            if game.is_chance_node() {
                if let Some(report) = turn_report(game, history, path, starting_pot) {
                    reports.push(report);
                }
            }
        }
        export_nodes(game, path, history, starting_pot, nodes, turns);
        history.pop();
        path.pop();
        game.apply_history(history);
    }
}

/// The turn report for the chance node the game is at (reached by `history`): for every turn
/// card, the first turn decision's range-wide frequencies and both ranges' equity and EV.
/// None when nobody decides anything on the turn (an all-in was called on the flop).
fn turn_report(game: &mut PostFlopGame, history: &[usize], path: &[String], starting_pot: i32) -> Option<Value> {
    let total = game.total_bet_amount();
    let pot = starting_pot + total[0] + total[1];
    let mask = game.possible_cards();
    let mut first: Option<(usize, Vec<Value>)> = None;
    let mut cards = Vec::new();
    for card in 0..52u8 {
        if mask & (1u64 << card) == 0 {
            continue;
        }
        game.play(card as usize);
        if !game.is_terminal_node() && !game.is_chance_node() {
            game.cache_normalized_weights();
            let player = game.current_player();
            // The turn starts a new street, so nobody has bet on it yet.
            let actions: Vec<Value> = game.available_actions().iter().map(|a| action_json(a, pot, [0, 0], player)).collect();
            let mut eq = [0.0; 2];
            let mut ev = [0.0; 2];
            for p in 0..2 {
                let w = game.normalized_weights(p);
                eq[p] = round(compute_average(&game.equity(p), w) as f64, 4);
                ev[p] = round(compute_average(&game.expected_values(p), w) as f64 / CHIPS_PER_BB, 3);
            }
            let mut entry = json!({
                "card": card_to_string(card).unwrap_or_default(),
                "freq": range_frequencies(game),
                "equity": eq,
                "ev_bb": ev,
            });
            match &first {
                None => first = Some((player, actions)),
                // The first decision has the same actions on every card in these trees; if one
                // ever differs, it carries its own.
                Some((_, a)) if *a != actions => entry["actions"] = json!(actions),
                _ => {}
            }
            cards.push(entry);
        }
        game.apply_history(history);
    }
    let (player, actions) = first?;
    Some(json!({
        "path": path,
        "history": history,
        "pot_bb": bb(pot),
        "player": if player == 0 { "oop" } else { "ip" },
        "actions": actions,
        "cards": cards,
    }))
}

fn run() -> Result<(), String> {
    let args = parse_args()?;
    if let Some(t) = args.threads {
        rayon::ThreadPoolBuilder::new()
            .num_threads(t)
            .build_global()
            .map_err(|e| e.to_string())?;
    }

    let spot: Spot = serde_json::from_str(
        &std::fs::read_to_string(&args.spot).map_err(|e| format!("{}: {e}", args.spot))?,
    )
    .map_err(|e| format!("{}: {e}", args.spot))?;

    let (mut game, starting_pot) = build_game(&spot, &args.flop)?;
    let (_, mem_compressed) = game.memory_usage();
    if args.count {
        println!("{}", json!({ "memory_gb": round(mem_compressed as f64 / 1e9, 3) }));
        return Ok(());
    }
    eprintln!(
        "[{} {}] memory {:.2} GB (compressed)",
        spot.id,
        args.flop,
        mem_compressed as f64 / 1e9
    );
    game.allocate_memory(true);

    let t0 = Instant::now();
    let target = starting_pot as f32 * args.accuracy / 100.0;
    let mut iterations = 0;
    let mut exploitability = f32::INFINITY;
    while iterations < args.iters {
        solve_step(&game, iterations);
        iterations += 1;
        if iterations % CHECK_EVERY == 0 || iterations == args.iters {
            exploitability = compute_exploitability(&game);
            if exploitability <= target {
                break;
            }
        }
    }
    finalize(&mut game);
    let secs = t0.elapsed().as_secs_f64();
    let expl_pct = exploitability as f64 / starting_pot as f64 * 100.0;
    eprintln!(
        "[{} {}] solved in {:.0}s ({iterations} iterations), exploitability {:.2}% pot",
        spot.id, args.flop, secs, expl_pct
    );

    let hands = [
        holes_to_strings(game.private_cards(0))?,
        holes_to_strings(game.private_cards(1))?,
    ];
    let weights: Vec<Vec<f64>> = (0..2)
        .map(|p| game.initial_weights(p).iter().map(|&w| round(w as f64, 5)).collect())
        .collect();
    let mut nodes = Vec::new();
    let mut turns = if args.turns { Some(Vec::new()) } else { None };
    game.back_to_root();
    let t1 = Instant::now();
    export_nodes(&mut game, &mut Vec::new(), &mut Vec::new(), starting_pot, &mut nodes, &mut turns);
    if args.turns {
        eprintln!("[{} {}] exported in {:.1}s", spot.id, args.flop, t1.elapsed().as_secs_f64());
    }

    let mut out = json!({
        "spot": spot.id,
        "flop": args.flop,
        "pot_bb": spot.pot_bb,
        "stack_bb": spot.stack_bb,
        "exploitability_pct": round(expl_pct, 3),
        "iterations": iterations,
        "solve_seconds": round(secs, 1),
        "hands": { "oop": hands[0], "ip": hands[1] },
        "weights": { "oop": weights[0], "ip": weights[1] },
        "nodes": nodes,
    });
    if let Some(t) = turns {
        out["turns"] = json!(t);
    }

    let path = args.out.unwrap();
    if let Some(dir) = std::path::Path::new(&path).parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    // Written next to the target and renamed, so a stopped run never leaves half a file.
    let tmp = format!("{path}.tmp");
    std::fs::write(&tmp, serde_json::to_string(&out).map_err(|e| e.to_string())?)
        .map_err(|e| format!("{tmp}: {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("{path}: {e}"))?;
    Ok(())
}

fn main() {
    if let Err(e) = run() {
        eprintln!("error: {e}");
        std::process::exit(1);
    }
}
