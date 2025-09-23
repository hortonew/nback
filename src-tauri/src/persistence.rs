use crate::types::{RunConfig, RunRecord};
use std::env;
use std::fs::{File, create_dir_all};
use std::io::{Read, Write};
use std::path::PathBuf;

pub fn history_path() -> PathBuf {
    let base = env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    base.join("nback_history.json")
}

pub fn load_history_from_disk() -> Vec<RunRecord> {
    let path = history_path();
    if !path.exists() {
        return Vec::new();
    }
    let mut f = match File::open(&path) {
        Ok(f) => f,
        Err(_) => return Vec::new(),
    };
    let mut s = String::new();
    if f.read_to_string(&mut s).is_err() {
        return Vec::new();
    }
    serde_json::from_str(&s).unwrap_or_default()
}

pub fn save_history_to_disk(history: &[RunRecord]) -> std::io::Result<()> {
    let path = history_path();
    if let Some(parent) = path.parent() {
        create_dir_all(parent)?;
    }
    let mut f = File::create(path)?;
    let json = serde_json::to_string_pretty(history).unwrap_or_else(|_| "[]".to_string());
    f.write_all(json.as_bytes())
}

pub fn config_path() -> PathBuf {
    let base = env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    base.join("nback_config.json")
}

pub fn load_config_from_disk() -> Option<RunConfig> {
    let path = config_path();
    if !path.exists() {
        return None;
    }
    let mut f = File::open(&path).ok()?;
    let mut s = String::new();
    if f.read_to_string(&mut s).is_err() {
        return None;
    }
    serde_json::from_str::<RunConfig>(&s).ok()
}

pub fn save_config_to_disk(cfg: &RunConfig) -> std::io::Result<()> {
    let path = config_path();
    if let Some(parent) = path.parent() {
        create_dir_all(parent)?;
    }
    let mut f = File::create(path)?;
    let json = serde_json::to_string_pretty(cfg).unwrap_or_else(|_| "{}".to_string());
    f.write_all(json.as_bytes())
}
