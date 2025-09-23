use crate::engine::SharedEngine;
use crate::persistence::{load_config_from_disk, load_history_from_disk, save_config_to_disk, save_history_to_disk};
use crate::types::{RunConfig, ScoreSummary, Stream, TrialSnapshot};
use tauri::AppHandle;
use tauri::Manager;

#[tauri::command]
pub fn start_run(state: tauri::State<'_, SharedEngine>, cfg: RunConfig) -> Result<(), String> {
    let mut engine = state.lock().map_err(|_| "engine lock")?;
    // Persist the last-used config so the app can restore it on next launch.
    let _ = save_config_to_disk(&cfg);
    engine.start(cfg);
    Ok(())
}

#[tauri::command]
pub fn begin_trial(state: tauri::State<'_, SharedEngine>) -> Result<Option<TrialSnapshot>, String> {
    let mut engine = state.lock().map_err(|_| "engine lock")?;
    Ok(engine.begin_trial())
}

#[tauri::command]
pub fn press(state: tauri::State<'_, SharedEngine>, stream: Stream) -> Result<(), String> {
    let mut engine = state.lock().map_err(|_| "engine lock")?;
    engine.press(stream);
    Ok(())
}

#[tauri::command]
pub fn end_trial(state: tauri::State<'_, SharedEngine>) -> Result<(), String> {
    let mut engine = state.lock().map_err(|_| "engine lock")?;
    engine.evaluate_end_of_trial();
    Ok(())
}

#[tauri::command]
pub fn finish_run(state: tauri::State<'_, SharedEngine>) -> Result<ScoreSummary, String> {
    let mut engine = state.lock().map_err(|_| "engine lock")?;
    let summary = engine.finish();
    let history = engine.history.clone();
    let _ = save_history_to_disk(&history);
    Ok(summary)
}

#[tauri::command]
pub fn get_scores(state: tauri::State<'_, SharedEngine>) -> Result<ScoreSummary, String> {
    let engine = state.lock().map_err(|_| "engine lock")?;
    Ok(engine.snapshot_scores())
}

#[tauri::command]
pub fn get_history(state: tauri::State<'_, SharedEngine>) -> Result<Vec<crate::types::RunRecord>, String> {
    let engine = state.lock().map_err(|_| "engine lock")?;
    Ok(engine.history.clone())
}

#[tauri::command]
pub fn clear_history(state: tauri::State<'_, SharedEngine>) -> Result<(), String> {
    {
        let mut engine = state.lock().map_err(|_| "engine lock")?;
        engine.history.clear();
    }
    // overwrite disk
    let _ = save_history_to_disk(&[]);
    Ok(())
}

#[tauri::command]
pub fn get_timeline(state: tauri::State<'_, SharedEngine>) -> Result<Vec<TrialSnapshot>, String> {
    let engine = state.lock().map_err(|_| "engine lock")?;
    let mut list = Vec::new();
    if engine.cfg.is_none() {
        return Ok(list);
    }
    let cfg = engine.cfg.as_ref().unwrap();
    let letters = cfg.letters.clone();
    let n = cfg.n;
    for i in 0..engine.visual.len().min(engine.audio.len()) {
        let vis = engine.visual[i];
        let aud = engine.audio[i];
        let letter_byte = letters.as_bytes()[aud as usize];
        list.push(TrialSnapshot {
            trial_index: i,
            visual_index: vis,
            audio_index: aud,
            letter: (letter_byte as char).to_ascii_uppercase(),
            v_match: if i < n as usize {
                false
            } else {
                engine.visual[i] == engine.visual[i - n as usize]
            },
            a_match: if i < n as usize {
                false
            } else {
                engine.audio[i] == engine.audio[i - n as usize]
            },
            vp_delta: 0,
            ap_delta: 0,
        });
    }
    Ok(list)
}

#[tauri::command]
pub fn get_saved_config() -> Option<RunConfig> {
    load_config_from_disk()
}

#[tauri::command]
pub fn save_config(cfg: RunConfig) -> Result<(), String> {
    crate::persistence::save_config_to_disk(&cfg).map_err(|e| e.to_string())
}

pub fn manage_state_on_app_start(app: &AppHandle) {
    let state: tauri::State<'_, SharedEngine> = app.state();
    if let Ok(mut engine) = state.lock() {
        let history = load_history_from_disk();
        engine.set_initial_history(history);
    }
}
