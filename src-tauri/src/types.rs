use serde::{Deserialize, Serialize};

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
