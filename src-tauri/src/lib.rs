//! Dual N‑Back core engine for the Tauri app.
//!
//! This crate is organized into small modules for maintainability:
//! - `types`: Shared data structures exposed to the frontend (serde‑serializable).
//! - `engine`: Core game logic (RNG, sequence generation, scoring, lifecycle).
//! - `persistence`: Load/save history from/to disk.
//! - `commands`: Tauri command endpoints that call into the engine.

mod commands;
mod engine;
mod persistence;
mod types;

pub use commands::*;

use engine::{Engine, SharedEngine};
use persistence::load_history_from_disk;
use std::sync::{Arc, Mutex};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut initial = Engine::default();
    // Load history from disk at startup
    initial.set_initial_history(load_history_from_disk());
    let engine: SharedEngine = Arc::new(Mutex::new(initial));
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .manage(engine)
        .invoke_handler(tauri::generate_handler![
            commands::start_run,
            commands::begin_trial,
            commands::press,
            commands::end_trial,
            commands::finish_run,
            commands::get_scores,
            commands::get_history,
            commands::clear_history,
            commands::get_timeline,
            commands::get_saved_config,
            commands::save_config,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
