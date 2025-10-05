# N-Back

A cross-platform Dual N-Back cognitive training game built with Tauri, Rust, and vanilla JavaScript.

Main Screen

![Main Screen](./images/main.png)

Score Screen

![Score Screen](./images/scores.png)

Config Screen

![Config Screen](./images/config.png)

## Tech Stack

- **Backend**: Rust (Tauri 2.0)
- **Frontend**: Vanilla JavaScript, HTML, CSS
- **Charts**: Chart.js (vendored)
- **Persistence**: JSON-based local storage
- **Targets**: Desktop (macOS, Windows, Linux) & Android

## Key Features

- Dual N-Back training with visual and audio streams
- Configurable difficulty (N level), sequence length, and letter sets
- Seeded random generation for reproducible sequences
- Streak-based scoring system with bonus points
- Performance tracking and history visualization
- Audio playback of letter sequences
- Statistics dashboard with Chart.js graphs
- JSON-based configuration and history persistence

## Development

### Prerequisites

- Rust (latest stable)
- [just](https://github.com/casey/just) command runner
- Platform-specific tools for Tauri (see [Tauri Prerequisites](https://v2.tauri.app/start/prerequisites/))

### Quick Start

```bash
# List available commands
just

# Run in development mode
just dev

# Build for production (desktop)
just run
```

### Android Development

```bash
# Initialize Android (first time or after config changes)
just android-rebuild

# Run on Android emulator
just android

# Build debug APK
just apk
```

### iOS Development

Possible, but not currently configured.

## Project Structure

- `src/` - Frontend (HTML, CSS, JS)
  - `main.js` - Game UI logic and frontend engine
  - `index.html` - Main application interface
  - `styles.css` - Application styling
  - `assets/letters/` - Audio files for letter playback (a-z) generated via `scripts/generate_letters.zsh`
  - `assets/vendor/` - Vendored Chart.js library
- `src-tauri/src/` - Rust backend
  - `lib.rs` - Main library file/entry point
  - `engine.rs` - Core game logic (RNG, sequence generation, scoring)
  - `commands.rs` - Tauri command endpoints
  - `types.rs` - Shared data structures
  - `persistence.rs` - JSON-based config and history storage
- `scripts/` - Build utilities
  - `generate_letters.zsh` - Script for generating letter audio files
