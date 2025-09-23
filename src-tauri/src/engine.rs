use crate::types::{RunConfig, RunRecord, ScoreSummary, Stream, TrialSnapshot};
use std::sync::{Arc, Mutex};

// RNG helpers
fn xorshift32(mut x: u32) -> impl FnMut() -> f32 {
    move || {
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        (x as f32) / (u32::MAX as f32 + 1.0)
    }
}

fn choice_int(rng: &mut impl FnMut() -> f32, max_exclusive: u32) -> u32 {
    (rng() * (max_exclusive as f32)) as u32
}

fn is_match(stream: &[u8], index: usize, n: u32) -> bool {
    if index < n as usize { return false; }
    stream[index] == stream[index - n as usize]
}

fn points_for_streak(streak: u32) -> u32 {
    if streak == 0 { return 0; }
    if streak <= 8 { return 1u32 << (streak - 1); }
    256 + (streak - 8) * 32
}

/// Internal engine state. Not exposed directly; accessed via Tauri commands.
pub struct Engine {
    pub(crate) cfg: Option<RunConfig>,
    pub(crate) visual: Vec<u8>,
    pub(crate) audio: Vec<u8>,
    pub(crate) trial_index: isize,
    // per-trial flags
    pub(crate) pressed_v: bool,
    pub(crate) pressed_a: bool,
    pub(crate) credit_v: bool,
    pub(crate) credit_a: bool,
    // scoring
    pub(crate) v: u32,
    pub(crate) a: u32,
    pub(crate) vp: u32,
    pub(crate) ap: u32,
    pub(crate) streak_v: u32,
    pub(crate) streak_a: u32,
    pub(crate) penalty_streak_v: u32,
    pub(crate) penalty_streak_a: u32,
    pub(crate) max_streak_v: u32,
    pub(crate) max_streak_a: u32,
    pub(crate) wrong_v: u32,
    pub(crate) wrong_a: u32,
    pub(crate) miss_v: u32,
    pub(crate) miss_a: u32,
    pub(crate) history: Vec<RunRecord>,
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

impl Engine {
    pub fn set_initial_history(&mut self, history: Vec<RunRecord>) {
        self.history = history;
    }

    pub fn start(&mut self, mut cfg: RunConfig) {
        let len = cfg.length.max(1);
        let letters = if cfg.letters.is_empty() { "chklqsrt".to_string() } else { cfg.letters.to_lowercase() };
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

    pub fn begin_trial(&mut self) -> Option<TrialSnapshot> {
        let (n, letters) = {
            let cfg = self.cfg.as_ref()?;
            (cfg.n, cfg.letters.clone())
        };
        self.evaluate_end_of_trial();
        let prev_vp = self.vp as i32;
        let prev_ap = self.ap as i32;
        self.trial_index += 1;
        let i = self.trial_index as usize;
        if i >= self.visual.len() { return None; }
        self.pressed_v = false;
        self.pressed_a = false;
        self.credit_v = false;
        self.credit_a = false;
        let vis = self.visual[i];
        let aud = self.audio[i];
        let letter_byte = letters.as_bytes()[aud as usize];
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

    pub fn press(&mut self, stream: Stream) {
        let cfg = match self.cfg.as_ref() { Some(c) => c, None => return };
        let i = if self.trial_index < 0 { return } else { self.trial_index as usize };
        match stream {
            Stream::Visual => {
                if self.credit_v { return; }
                self.pressed_v = true;
                let m = is_match(&self.visual, i, cfg.n);
                if m {
                    self.v += 1;
                    self.streak_v += 1;
                    self.penalty_streak_v = 0;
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
                if self.credit_a { return; }
                self.pressed_a = true;
                let m = is_match(&self.audio, i, cfg.n);
                if m {
                    self.a += 1;
                    self.streak_a += 1;
                    self.penalty_streak_a = 0;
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

    pub fn evaluate_end_of_trial(&mut self) {
        let cfg = match self.cfg.as_ref() { Some(c) => c, None => return };
        let i = if self.trial_index < 0 { return } else { self.trial_index as usize };
        if is_match(&self.visual, i, cfg.n) {
            if !self.pressed_v {
                self.miss_v += 1;
                self.streak_v = 0;
            }
        } else if !self.pressed_v {
            self.streak_v += 1;
            self.max_streak_v = self.max_streak_v.max(self.streak_v);
        }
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

    pub fn finish(&mut self) -> ScoreSummary {
        self.evaluate_end_of_trial();
        let summary = self.snapshot_scores();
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
            if self.history.len() > 50 { self.history.truncate(50); }
        }
        let history = std::mem::take(&mut self.history);
        *self = Engine::default();
        self.history = history;
        summary
    }

    pub fn snapshot_scores(&self) -> ScoreSummary {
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

pub type SharedEngine = Arc<Mutex<Engine>>;
