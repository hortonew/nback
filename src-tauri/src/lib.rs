//! Dual N‑Back core engine for the Tauri app.
//!
//! This module owns the seeded RNG, sequence generation, scoring rules,
//! per‑trial lifecycle, and a small in‑memory history. The frontend (JS)
//! calls into these commands to drive the game loop.

use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

// ----- RNG -----
/// Create a small, fast 32‑bit XorShift PRNG as a stateful closure.
///
/// Input/Output
/// - `x`: initial 32‑bit seed; state is updated on every call.
/// - Returns a `FnMut() -> f32` closure that yields values in [0.0, 1.0).
///
/// Notes
/// - This is not cryptographically secure; it's used only for predictable,
///   reproducible gameplay sequences from a seed.
/// - The distribution is uniform enough for simple indexing.
fn xorshift32(mut x: u32) -> impl FnMut() -> f32 {
    move || {
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        (x as f32) / (u32::MAX as f32 + 1.0)
    }
}

/// Choose an integer in the range [0, max_exclusive) using the provided RNG closure.
fn choice_int(rng: &mut impl FnMut() -> f32, max_exclusive: u32) -> u32 {
    (rng() * (max_exclusive as f32)) as u32
}

// ----- Types -----
/// Configuration for a run (seeded sequence generation and parameters).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunConfig {
    pub n: u32,
    pub seed: u32,
    pub letters: String,
    pub length: usize,
}

/// Stream selector for scoring/presses.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Stream {
    Visual,
    Audio,
}

/// Snapshot of a single trial used by the UI for debug/timeline visualization.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrialSnapshot {
    /// Zero‑based trial number.
    pub trial_index: usize,
    /// Visual cell index (0..=8) to highlight.
    pub visual_index: u8,
    /// Audio letter index into `letters` (0..letters.len()-1).
    pub audio_index: u8,
    /// The actual letter character for this trial (uppercased for display).
    pub letter: char,
    /// Whether the visual stream matches the position N trials ago.
    pub v_match: bool,
    /// Whether the audio stream matches the letter N trials ago.
    pub a_match: bool,
    /// Delta in visual points since the previous trial finalized.
    pub vp_delta: i32,
    /// Delta in audio points since the previous trial finalized.
    pub ap_delta: i32,
}

/// Summary of scores and counters for a completed (or in‑progress) run.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ScoreSummary {
    /// Number of correct presses on the visual stream.
    pub v: u32,
    /// Number of correct presses on the audio stream.
    pub a: u32,
    /// Visual points (streak‑weighted, with wrong‑press penalties).
    pub vp: u32,
    /// Audio points (streak‑weighted, with wrong‑press penalties).
    pub ap: u32,
    /// Wrong presses on visual.
    pub wrong_v: u32,
    /// Wrong presses on audio.
    pub wrong_a: u32,
    /// Missed matches on visual (match occurred but no press).
    pub miss_v: u32,
    /// Missed matches on audio (match occurred but no press).
    pub miss_a: u32,
    /// Longest maintained streak on visual.
    pub max_streak_v: u32,
    /// Longest maintained streak on audio.
    pub max_streak_a: u32,
    /// Convenience: `vp + ap`.
    pub total: u32,
}

/// Persisted record of a finished run kept in process memory (last ~50).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunRecord {
    pub seed: u32,
    pub n: u32,
    pub letters: String,
    pub v: u32,
    pub a: u32,
    pub vp: u32,
    pub ap: u32,
    pub wrong_v: u32,
    pub wrong_a: u32,
    pub miss_v: u32,
    pub miss_a: u32,
    pub max_streak_v: u32,
    pub max_streak_a: u32,
    pub total: u32,
    pub ts: i64,
}

/// Internal engine state. Not exposed directly; accessed via Tauri commands.
struct Engine {
    cfg: Option<RunConfig>,
    visual: Vec<u8>,
    audio: Vec<u8>,
    trial_index: isize,
    // per-trial flags
    pressed_v: bool,
    pressed_a: bool,
    credit_v: bool,
    credit_a: bool,
    // scoring
    v: u32,
    a: u32,
    vp: u32,
    ap: u32,
    streak_v: u32,
    streak_a: u32,
    penalty_streak_v: u32,
    penalty_streak_a: u32,
    max_streak_v: u32,
    max_streak_a: u32,
    wrong_v: u32,
    wrong_a: u32,
    miss_v: u32,
    miss_a: u32,
    history: Vec<RunRecord>,
}

impl Default for Engine {
    fn default() -> Self {
        Self {
            cfg: None,
            visual: vec![],
            audio: vec![],
            trial_index: -1,
            pressed_v: false,
            pressed_a: false,
            credit_v: false,
            credit_a: false,
            v: 0,
            a: 0,
            vp: 0,
            ap: 0,
            streak_v: 0,
            streak_a: 0,
            penalty_streak_v: 0,
            penalty_streak_a: 0,
            max_streak_v: 0,
            max_streak_a: 0,
            wrong_v: 0,
            wrong_a: 0,
            miss_v: 0,
            miss_a: 0,
            history: Vec::new(),
        }
    }
}

// ----- Persistence (history on disk) -----
fn history_path() -> Option<PathBuf> {
    let proj = directories::ProjectDirs::from("com", "nback", "nback")?;
    let mut p = proj.data_dir().to_path_buf();
    p.push("nback_history.json");
    Some(p)
}

fn load_history_from_disk() -> Vec<RunRecord> {
    // Primary location: per-user data dir
    if let Some(p) = history_path() {
        if let Ok(mut f) = File::open(&p) {
            let mut s = String::new();
            if f.read_to_string(&mut s).is_ok() {
                if let Ok(v) = serde_json::from_str::<Vec<RunRecord>>(&s) {
                    return v;
                }
            }
        }
    }
    // Fallback: local working directory (useful for dev/migration)
    let local = Path::new("nback_history.json");
    if let Ok(mut f) = File::open(local) {
        let mut s = String::new();
        if f.read_to_string(&mut s).is_ok() {
            if let Ok(v) = serde_json::from_str::<Vec<RunRecord>>(&s) {
                return v;
            }
        }
    }
    Vec::new()
}

fn save_history_to_disk(list: &[RunRecord]) {
    if let Some(p) = history_path() {
        if let Some(parent) = p.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(mut f) = OpenOptions::new().create(true).truncate(true).write(true).open(&p) {
            if let Ok(json) = serde_json::to_string_pretty(list) {
                let _ = f.write_all(json.as_bytes());
            }
        }
    }
}

fn is_match(stream: &[u8], index: usize, n: u32) -> bool {
    if index < n as usize {
        return false;
    }
    stream[index] == stream[index - n as usize]
}

/// Points curve for a given streak length. Caps growth past 8 for stability.
fn points_for_streak(streak: u32) -> u32 {
    if streak == 0 {
        return 0;
    }
    if streak <= 8 {
        return 1u32 << (streak - 1);
    }
    256 + (streak - 8) * 32
}

impl Engine {
    /// Start a new run: generate seeded visual/audio sequences and reset counters.
    fn start(&mut self, mut cfg: RunConfig) {
        let len = cfg.length.max(1);
        let letters = if cfg.letters.is_empty() {
            "chklqsrt".to_string()
        } else {
            cfg.letters.to_lowercase()
        };
        cfg.letters = letters.clone();
        let mut rng = xorshift32(cfg.seed);
        self.visual = (0..len).map(|_| choice_int(&mut rng, 9) as u8).collect();
        let l = letters.len().max(1) as u32;
        self.audio = (0..len).map(|_| choice_int(&mut rng, l) as u8).collect();
        self.cfg = Some(cfg);
        self.trial_index = -1;
        self.pressed_v = false;
        self.pressed_a = false;
        self.credit_v = false;
        self.credit_a = false;
        self.v = 0;
        self.a = 0;
        self.vp = 0;
        self.ap = 0;
        self.streak_v = 0;
        self.streak_a = 0;
        self.max_streak_v = 0;
        self.max_streak_a = 0;
        self.wrong_v = 0;
        self.wrong_a = 0;
        self.miss_v = 0;
        self.miss_a = 0;
    }

    /// Advance to the next trial, finalizing the previous trial's passive effects
    /// (streak maintenance/misses), then return a snapshot of the new trial.
    ///
    /// Returns `None` when the sequence is exhausted.
    fn begin_trial(&mut self) -> Option<TrialSnapshot> {
        // Clone needed config fields up-front to avoid borrow conflicts
        let (n, letters) = {
            let cfg = self.cfg.as_ref()?;
            (cfg.n, cfg.letters.clone())
        };
        // evaluate end of previous trial first
        self.evaluate_end_of_trial();
        let prev_vp = self.vp as i32;
        let prev_ap = self.ap as i32;
        self.trial_index += 1;
        let i = self.trial_index as usize;
        if i >= self.visual.len() {
            return None;
        }
        self.pressed_v = false;
        self.pressed_a = false;
        self.credit_v = false;
        self.credit_a = false;
        let vis = self.visual[i];
        let aud = self.audio[i];
        let letter_byte = letters.as_bytes()[aud as usize];
        // Compute deltas since previous trial end
        let vp_delta = (self.vp as i32) - prev_vp;
        let ap_delta = (self.ap as i32) - prev_ap;
        Some(TrialSnapshot {
            trial_index: i,
            visual_index: vis,
            audio_index: aud,
            letter: (letter_byte as char).to_ascii_uppercase(),
            v_match: is_match(&self.visual, i, n),
            a_match: is_match(&self.audio, i, n),
            vp_delta,
            ap_delta,
        })
    }

    /// Handle a user press for a given stream (visual or audio).
    ///
    /// - Awards points using the current streak on a correct match.
    /// - Applies an exponential penalty (with its own penalty streak) on wrong presses.
    /// - Ensures only the first press per stream per trial counts.
    fn press(&mut self, stream: Stream) {
        let cfg = match self.cfg.as_ref() {
            Some(c) => c,
            None => return,
        };
        let i = if self.trial_index < 0 { return } else { self.trial_index as usize };
        match stream {
            Stream::Visual => {
                if self.credit_v {
                    return;
                }
                self.pressed_v = true;
                let m = is_match(&self.visual, i, cfg.n);
                if m {
                    self.v += 1;
                    self.streak_v += 1;
                    self.penalty_streak_v = 0; // reset penalty streak on success
                    self.max_streak_v = self.max_streak_v.max(self.streak_v);
                    self.vp += points_for_streak(self.streak_v);
                } else {
                    self.wrong_v += 1;
                    self.penalty_streak_v += 1;
                    let penalty = points_for_streak(self.penalty_streak_v);
                    self.vp = self.vp.saturating_sub(penalty);
                    self.streak_v = 0;
                }
                self.credit_v = true;
            }
            Stream::Audio => {
                if self.credit_a {
                    return;
                }
                self.pressed_a = true;
                let m = is_match(&self.audio, i, cfg.n);
                if m {
                    self.a += 1;
                    self.streak_a += 1;
                    self.penalty_streak_a = 0; // reset penalty streak on success
                    self.max_streak_a = self.max_streak_a.max(self.streak_a);
                    self.ap += points_for_streak(self.streak_a);
                } else {
                    self.wrong_a += 1;
                    self.penalty_streak_a += 1;
                    let penalty = points_for_streak(self.penalty_streak_a);
                    self.ap = self.ap.saturating_sub(penalty);
                    self.streak_a = 0;
                }
                self.credit_a = true;
            }
        }
    }

    /// Apply end‑of‑trial passive updates:
    /// - If there was a match and the user didn't press: record a miss and reset streak.
    /// - If there wasn't a match and the user didn't press: advance streak (no points yet).
    fn evaluate_end_of_trial(&mut self) {
        let cfg = match self.cfg.as_ref() {
            Some(c) => c,
            None => return,
        };
        let i = if self.trial_index < 0 { return } else { self.trial_index as usize };
        // Visual
        if is_match(&self.visual, i, cfg.n) {
            if !self.pressed_v {
                self.miss_v += 1;
                self.streak_v = 0;
            }
        } else if !self.pressed_v {
            self.streak_v += 1;
            self.max_streak_v = self.max_streak_v.max(self.streak_v);
        }
        // Audio
        if is_match(&self.audio, i, cfg.n) {
            if !self.pressed_a {
                self.miss_a += 1;
                self.streak_a = 0;
            }
        } else if !self.pressed_a {
            self.streak_a += 1;
            self.max_streak_a = self.max_streak_a.max(self.streak_a);
        }
    }

    /// Finalize the run, return a score summary, append a history record, and reset the engine.
    fn finish(&mut self) -> ScoreSummary {
        // evaluate last trial in case run stops immediately after a trial begins
        self.evaluate_end_of_trial();
        let summary = self.snapshot_scores();
        // Append to history (keep last 50)
        if let Some(cfg) = self.cfg.clone() {
            let record = RunRecord {
                seed: cfg.seed,
                n: cfg.n,
                letters: cfg.letters,
                v: summary.v,
                a: summary.a,
                vp: summary.vp,
                ap: summary.ap,
                wrong_v: summary.wrong_v,
                wrong_a: summary.wrong_a,
                miss_v: summary.miss_v,
                miss_a: summary.miss_a,
                max_streak_v: summary.max_streak_v,
                max_streak_a: summary.max_streak_a,
                total: summary.total,
                ts: chrono::Utc::now().timestamp_millis(),
            };
            self.history.insert(0, record);
            if self.history.len() > 50 {
                self.history.truncate(50);
            }
        }
        // Reset engine to idle but preserve history
        let history = std::mem::take(&mut self.history);
        *self = Engine::default();
        self.history = history;
        summary
    }

    /// Produce a read‑only snapshot of the current tallies and points.
    fn snapshot_scores(&self) -> ScoreSummary {
        ScoreSummary {
            v: self.v,
            a: self.a,
            vp: self.vp,
            ap: self.ap,
            wrong_v: self.wrong_v,
            wrong_a: self.wrong_a,
            miss_v: self.miss_v,
            miss_a: self.miss_a,
            max_streak_v: self.max_streak_v,
            max_streak_a: self.max_streak_a,
            total: self.vp + self.ap,
        }
    }
}

type SharedEngine = Arc<Mutex<Engine>>;

#[tauri::command]
/// Start a new run with the provided configuration.
fn start_run(state: tauri::State<SharedEngine>, cfg: RunConfig) -> Result<(), String> {
    let mut eng = state.lock().map_err(|_| "state poisoned")?;
    eng.start(cfg);
    Ok(())
}

#[tauri::command]
/// Begin the next trial and return its snapshot (or an error if no more trials).
fn begin_trial(state: tauri::State<SharedEngine>) -> Result<TrialSnapshot, String> {
    let mut eng = state.lock().map_err(|_| "state poisoned")?;
    eng.begin_trial().ok_or_else(|| "no trial".to_string())
}

#[tauri::command]
/// Register a press for the given stream for the current trial.
fn press(state: tauri::State<SharedEngine>, stream: Stream) -> Result<(), String> {
    let mut eng = state.lock().map_err(|_| "state poisoned")?;
    eng.press(stream);
    Ok(())
}

#[tauri::command]
/// Explicitly end the current trial (usually not needed; `begin_trial` handles this).
fn end_trial(state: tauri::State<SharedEngine>) -> Result<(), String> {
    let mut eng = state.lock().map_err(|_| "state poisoned")?;
    eng.evaluate_end_of_trial();
    Ok(())
}

#[tauri::command]
/// Finish the run, snapshot scores, record history, and reset engine state.
fn finish_run(state: tauri::State<SharedEngine>) -> Result<ScoreSummary, String> {
    let mut eng = state.lock().map_err(|_| "state poisoned")?;
    let summary = eng.finish();
    // persist history to disk
    let hist = eng.history.clone();
    drop(eng);
    save_history_to_disk(&hist);
    Ok(summary)
}

#[tauri::command]
/// Return a read‑only score summary snapshot for the current run.
fn get_scores(state: tauri::State<SharedEngine>) -> Result<ScoreSummary, String> {
    let eng = state.lock().map_err(|_| "state poisoned")?;
    Ok(eng.snapshot_scores())
}

#[tauri::command]
/// Get in‑memory history of recent finished runs (most recent first).
fn get_history(state: tauri::State<SharedEngine>) -> Result<Vec<RunRecord>, String> {
    let eng = state.lock().map_err(|_| "state poisoned")?;
    Ok(eng.history.clone())
}

#[tauri::command]
/// Clear all in‑memory history records.
fn clear_history(state: tauri::State<SharedEngine>) -> Result<(), String> {
    let mut eng = state.lock().map_err(|_| "state poisoned")?;
    eng.history.clear();
    // also clear persisted file
    drop(eng);
    if let Some(p) = history_path() {
        let _ = fs::remove_file(p);
    }
    let _ = fs::remove_file("nback_history.json");
    Ok(())
}

#[tauri::command]
/// Return a timeline of trial snapshots up to the current trial index.
///
/// The deltas `vp_delta`/`ap_delta` are 0 for historical rows; the live
/// per‑trial delta is computed during `begin_trial` for the newest row.
fn get_timeline(state: tauri::State<SharedEngine>) -> Result<Vec<TrialSnapshot>, String> {
    let eng = state.lock().map_err(|_| "state poisoned")?;
    let (n, letters, vis, aud, upto) = match (&eng.cfg, &eng.visual, &eng.audio) {
        (Some(cfg), v, a) if !v.is_empty() && !a.is_empty() => (cfg.n, cfg.letters.clone(), v.clone(), a.clone(), eng.trial_index),
        _ => return Ok(Vec::new()),
    };
    if upto < 0 {
        return Ok(Vec::new());
    }
    let upto = upto as usize;
    let limit = upto.min(vis.len().saturating_sub(1));
    let mut out = Vec::with_capacity(limit.saturating_add(1));
    for i in 0..=limit {
        let vi = vis[i];
        let ai = aud[i];
        let letter_byte = letters.as_bytes()[ai as usize];
        out.push(TrialSnapshot {
            trial_index: i,
            visual_index: vi,
            audio_index: ai,
            letter: (letter_byte as char).to_ascii_uppercase(),
            v_match: is_match(&vis, i, n),
            a_match: is_match(&aud, i, n),
            vp_delta: 0,
            ap_delta: 0,
        });
    }
    Ok(out)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut initial = Engine::default();
    // Load history from disk at startup
    initial.history = load_history_from_disk();
    let engine: SharedEngine = Arc::new(Mutex::new(initial));
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .manage(engine)
        .invoke_handler(tauri::generate_handler![
            start_run,
            begin_trial,
            press,
            end_trial,
            finish_run,
            get_scores,
            get_history,
            clear_history,
            get_timeline,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
