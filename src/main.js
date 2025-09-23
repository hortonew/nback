// Dual N-Back MVP engine

// Simple seeded PRNGs (xorshift32 + Mulberry32 fallback)
function toSeed32(val) {
    if (typeof val === 'number' && Number.isFinite(val)) return (val >>> 0) || 1;
    if (typeof val === 'string') {
        // allow hex like 0xDEADBEEF
        const trimmed = val.trim();
        let n = 0;
        if (/^0x[0-9a-fA-F]+$/.test(trimmed)) {
            n = parseInt(trimmed, 16);
        } else if (/^\d+$/.test(trimmed)) {
            n = parseInt(trimmed, 10);
        } else {
            // hash string
            for (let i = 0; i < trimmed.length; i++) {
                n = (n * 31 + trimmed.charCodeAt(i)) >>> 0;
            }
        }
        return (n >>> 0) || 1;
    }
    // random seed if absent
    return (Math.random() * 0xffffffff) >>> 0 || 1;
}

function xorshift32(seed) {
    let x = seed >>> 0;
    return function () {
        x ^= x << 13; x >>>= 0;
        x ^= x >>> 17; x >>>= 0;
        x ^= x << 5; x >>>= 0;
        return (x >>> 0) / 0x100000000;
    };
}

// Utilities
function choiceInt(rng, maxExclusive) { return Math.floor(rng() * maxExclusive); }

function generateRun(seed, length = 20, letters = 'abcdefghijklmnopqrstuvwxyz') {
    const rng = xorshift32(seed);
    const visual = Array.from({ length }, () => choiceInt(rng, 9));
    const L = Math.max(1, letters.length);
    const audio = Array.from({ length }, () => choiceInt(rng, L));
    return { visual, audio };
}

// Audio engine: simple tone using WebAudio oscillator
class AudioEngine {
    constructor() {
        this.ctx = null;
        this.gain = null;
        this.buffers = new Map(); // key: 'a'..'z' -> AudioBuffer
        this.useLetters = true;   // try spoken letters first (samples or TTS)
        this.synth = (typeof window !== 'undefined' ? window.speechSynthesis : null);
        // Prefer to avoid TTS on Android/mobile WebViews where it's unreliable
        const ua = (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '';
        this.allowTTS = !/Android|Mobile/i.test(ua);
    }
    ensure() {
        if (!this.ctx) {
            this.ctx = new (window.AudioContext || window.webkitAudioContext)();
            this.gain = this.ctx.createGain();
            this.gain.gain.value = 0.25;
            this.gain.connect(this.ctx.destination);
        }
    }
    async resume() {
        this.ensure();
        try {
            if (this.ctx && this.ctx.state === 'suspended') {
                await this.ctx.resume();
                // console.debug('AudioContext resumed');
            }
        } catch (e) {
            console.warn('AudioContext resume failed:', e);
        }
    }
    indexToLetter(index) {
        const letters = (state.letters || 'CHKLQSRT').toLowerCase();
        return letters[index % letters.length];
    }
    async loadBuffer(letter) {
        if (this.buffers.has(letter)) return this.buffers.get(letter);
        this.ensure();
        const candidates = [
            `assets/letters/${letter}.wav`,
            `/assets/letters/${letter}.wav`,
        ];
        for (const url of candidates) {
            try {
                const res = await fetch(url);
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const arr = await res.arrayBuffer();
                const buf = await this.ctx.decodeAudioData(arr);
                this.buffers.set(letter, buf);
                return buf;
            } catch (e) {
                // try next candidate
            }
        }
        // No sample available in assets – caller will fallback to TTS/tone
        console.debug('Letter sample not available at expected paths, will fallback to TTS/tone:', letter);
        return null;
    }
    playBuffer(buf) {
        this.ensure();
        if (!buf) return;
        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        src.connect(this.gain);
        const now = this.ctx.currentTime;
        try {
            src.start(now);
        } catch (e) {
            console.warn('Failed to start buffer source:', e);
        }
        src.onended = () => {
            try { src.disconnect(); } catch { /* noop */ }
        };
    }
    speakLetter(letter) {
        try {
            if (!this.allowTTS) return false;
            if (!this.synth || typeof SpeechSynthesisUtterance === 'undefined') return false;
            const voices = (typeof this.synth.getVoices === 'function') ? (this.synth.getVoices() || []) : [];
            if (!voices || voices.length === 0) {
                // voices not ready/available; avoid claiming success so we can fallback
                return false;
            }
            // Cancel any in-flight utterances to avoid overlap
            try { this.synth.cancel(); } catch { /* noop */ }
            const u = new SpeechSynthesisUtterance(String(letter || '').toUpperCase());
            u.lang = 'en-US';
            u.rate = 0.8; // slower, clearer
            u.pitch = 1.0;
            u.volume = 1.0;
            this.synth.speak(u);
            return true;
        } catch {
            return false;
        }
    }
    playTone(index, duration = 0.2) {
        this.ensure();
        const freqs = [261.63, 293.66, 329.63, 349.23, 392.00, 440.00, 493.88, 523.25];
        const f = freqs[index % freqs.length];
        const osc = this.ctx.createOscillator();
        const amp = this.ctx.createGain();
        amp.gain.setValueAtTime(0.0001, this.ctx.currentTime);
        amp.gain.exponentialRampToValueAtTime(1.0, this.ctx.currentTime + 0.01);
        amp.gain.exponentialRampToValueAtTime(0.0001, this.ctx.currentTime + duration);
        osc.type = 'sine';
        osc.frequency.value = f;
        osc.connect(amp);
        amp.connect(this.gain);
        const now = this.ctx.currentTime;
        osc.start(now);
        osc.stop(now + duration + 0.01);
        osc.onended = () => { osc.disconnect(); amp.disconnect(); };
    }
    async playLetterIndex(index) {
        await this.resume();
        const letter = this.indexToLetter(index);
        if (this.useLetters) {
            // Try local sample first
            const buf = await this.loadBuffer(letter);
            if (buf) { this.playBuffer(buf); return; }
            // Fall back to speech synthesis
            if (this.speakLetter(letter)) return;
        }
        // Final fallback: simple tone
        this.playTone(index);
    }
    // UI feedback beeps
    beep(freq = 880, duration = 0.08, gain = 0.2) {
        this.ensure();
        const now = this.ctx.currentTime;
        const osc = this.ctx.createOscillator();
        const amp = this.ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now);
        amp.gain.setValueAtTime(0.0001, now);
        amp.gain.exponentialRampToValueAtTime(gain, now + 0.01);
        amp.gain.exponentialRampToValueAtTime(0.0001, now + duration);
        osc.connect(amp);
        amp.connect(this.gain);
        osc.start(now);
        osc.stop(now + duration + 0.02);
        osc.onended = () => { osc.disconnect(); amp.disconnect(); };
    }
    playUiClick() {
        this.beep(1200, 0.06, 0.18);
    }
    playUiError() {
        // two short low beeps
        this.beep(240, 0.08, 0.22);
        setTimeout(() => this.beep(200, 0.08, 0.22), 90);
    }
}

const audioEngine = new AudioEngine();
// Tauri v2 invoke detection
const isTauri = !!(window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === 'function');
const tauriInvoke = isTauri ? window.__TAURI__.core.invoke : null;

// DOM refs
let nInput, seedInput, startBtn, stopBtn, replaySelect, randomSeedBtn;
let trialLabel, seedLabel, nLabel, scoreVisualEl, scoreAudioEl;
let lettersInput;
let eyesBtn, earsBtn;
let gridCells = [];
let appEl;
let navPlayBtn, navScoresBtn, navConfigBtn;
let stageEl, gridEl;
let debugToggle, debugTableBody;

// State
const TRIAL_MS = 2000;
const ON_MS = 1500;
const RUN_LEN = 20;

let state = {
    running: false,
    n: 2,
    seed: 0,
    sequences: null,
    trialIndex: -1,
    timer: null,
    visualCreditGiven: false,
    audioCreditGiven: false,
    // Counts (number of correct presses)
    scoreVisual: 0,
    scoreAudio: 0,
    // Points (exponential with streak)
    pointsVisual: 0,
    pointsAudio: 0,
    prevPointsVisual: 0,
    prevPointsAudio: 0,
    prevPointsVisual: 0,
    prevPointsAudio: 0,
    // Streaks
    streakV: 0,
    streakA: 0,
    maxStreakV: 0,
    maxStreakA: 0,
    prevPenaltyStreakV: 0,
    prevPenaltyStreakA: 0,
    // Per-trial press flags
    pressedV: false,
    pressedA: false,
    // Errors
    wrongV: 0,
    wrongA: 0,
    missV: 0,
    missA: 0,
    letters: 'CHKLQSRT', // default allowed letters
    // Debug
    debug: false,
    // Rust engine integration
    useRust: isTauri,
    lastSnapshot: null,
    // Chart.js instance for scoreboard (if loaded)
    _scoreChart: null,
};

// Config persistence helpers (via Tauri backend)
function sanitizeLettersInput(raw) {
    const cleaned = String(raw || '').toUpperCase().replace(/[^A-Z]/g, '');
    const unique = Array.from(new Set((cleaned || 'CHKLQSRT').split('')));
    return unique.join('');
}

async function loadSavedConfig() {
    if (!isTauri || !tauriInvoke) return false;
    try {
        const cfg = await tauriInvoke('get_saved_config');
        if (!cfg) return false;
        if (nInput) nInput.value = String(cfg.n || 2);
        if (seedInput) seedInput.value = '0x' + ((Number((cfg.seed >>> 0)) >>> 0).toString(16).toUpperCase());
        if (lettersInput) lettersInput.value = sanitizeLettersInput(cfg.letters || 'CHKLQSRT');
        state.n = Math.max(1, Math.min(8, Number(cfg.n || 2)));
        state.seed = toSeed32(cfg.seed >>> 0);
        state.letters = sanitizeLettersInput(cfg.letters || 'CHKLQSRT');
        return true;
    } catch {
        return false;
    }
}

let saveCfgTimer = null;
function scheduleSaveConfig() {
    if (!isTauri || !tauriInvoke) return;
    if (saveCfgTimer) clearTimeout(saveCfgTimer);
    saveCfgTimer = setTimeout(async () => {
        try {
            const nVal = Math.max(1, Math.min(8, Number(nInput && nInput.value || state.n || 2)));
            const seedVal = toSeed32(seedInput && seedInput.value ? seedInput.value : state.seed || 1);
            const lettersVal = sanitizeLettersInput(lettersInput && lettersInput.value);
            await tauriInvoke('save_config', { cfg: { n: nVal, seed: seedVal >>> 0, letters: lettersVal, length: RUN_LEN } });
        } catch { /* ignore */ }
    }, 200);
}

function setRunning(running) {
    state.running = running;
    startBtn.disabled = running;
    if (startBtn) {
        startBtn.setAttribute('title', running ? 'Start is disabled during a run' : 'Start a new run');
        startBtn.setAttribute('aria-disabled', running.toString());
    }
    stopBtn.disabled = !running;
    // Clarify state via tooltip and ARIA
    if (stopBtn) {
        stopBtn.setAttribute('title', running ? 'Stop the current run' : 'Stop is inactive (no run in progress)');
        stopBtn.setAttribute('aria-disabled', (!running).toString());
    }
    nInput.disabled = running;
    seedInput.disabled = running;
    replaySelect.disabled = running;
    randomSeedBtn.disabled = running;
}

function clearHighlights() {
    gridCells.forEach(c => c.classList.remove('active'));
}

function highlightCell(idx) {
    clearHighlights();
    const el = gridCells[idx];
    if (el) el.classList.add('active');
}

function updateStatus() {
    trialLabel.textContent = Math.max(0, state.trialIndex + 1);
    seedLabel.textContent = '0x' + (state.seed >>> 0).toString(16).toUpperCase();
    nLabel.textContent = String(state.n);
    // Show points live
    scoreVisualEl.textContent = String(state.pointsVisual);
    scoreAudioEl.textContent = String(state.pointsAudio);
}

async function scheduleTrialTick() {
    const startTime = performance.now();
    const idx = state.trialIndex;
    let visIdx, audIdx;
    if (state.useRust) {
        let snap = null;
        try {
            snap = await tauriInvoke('begin_trial');
        } catch (e) {
            console.error('begin_trial failed:', e);
            // Fallback to JS engine for the rest of the run
            state.useRust = false;
            if (!state.sequences) {
                state.sequences = generateRun(state.seed, RUN_LEN, state.letters.toLowerCase());
            }
        }
        if (snap) {
            state.lastSnapshot = snap;
            visIdx = Number(snap.visual_index);
            audIdx = Number(snap.audio_index);
            highlightCell(visIdx);
            audioEngine.playLetterIndex(audIdx);
            // Non-fatal score refresh
            try {
                const scores = await tauriInvoke('get_scores');
                state.pointsVisual = Number(scores.vp || 0);
                state.pointsAudio = Number(scores.ap || 0);
            } catch (e) {
                console.warn('get_scores failed:', e);
            }
            updateStatus();
            appendDebugRowFromSnapshot(snap);
            // Initialize per-trial delta baseline
            state.prevPointsVisual = state.pointsVisual;
            state.prevPointsAudio = state.pointsAudio;
            // Ensure last row shows zero deltas at start
            if (debugTableBody && debugTableBody.lastElementChild) {
                const row = debugTableBody.lastElementChild;
                if (row && row.cells && row.cells.length >= 8) {
                    row.cells[6].textContent = '0';
                    row.cells[7].textContent = '0';
                }
            }
        }
    }
    if (!state.useRust) {
        const vis = state.sequences.visual[idx];
        const aud = state.sequences.audio[idx];
        visIdx = vis; audIdx = aud;
        highlightCell(visIdx);
        audioEngine.playLetterIndex(audIdx);
        appendDebugRow(idx, visIdx, audIdx);
    }
    // allow responses in this window; reset per-trial credits
    state.visualCreditGiven = false;
    state.audioCreditGiven = false;
    state.pressedV = false;
    state.pressedA = false;


    // turn off visual at ON_MS
    setTimeout(() => {
        clearHighlights();
    }, ON_MS);

    // schedule next trial or stop
    const remaining = TRIAL_MS - (performance.now() - startTime);
    state.timer = setTimeout(nextTrial, Math.max(0, remaining));
}

function nextTrial() {
    if (!state.running) return;
    // Evaluate end of previous trial (JS engine only; Rust handles this inside begin_trial)
    if (!state.useRust) evaluateEndOfTrial();
    state.trialIndex++;
    if (state.trialIndex >= RUN_LEN) {
        finishRun();
        return;
    }
    updateStatus();
    scheduleTrialTick();
}

async function finishRun() {
    setRunning(false);
    clearTimeout(state.timer);
    state.timer = null;
    clearHighlights();
    if (state.useRust) {
        try {
            await tauriInvoke('finish_run');
        } catch (e) {
            console.error('finish_run failed:', e);
        }
    } else {
        // Save run to history (JS engine)
        saveRunHistory({
            seed: state.seed >>> 0,
            n: state.n,
            letters: state.letters,
            v: state.scoreVisual,
            a: state.scoreAudio,
            vp: state.pointsVisual,
            ap: state.pointsAudio,
            wrongV: state.wrongV,
            wrongA: state.wrongA,
            missV: state.missV,
            missA: state.missA,
            maxStreakV: state.maxStreakV,
            maxStreakA: state.maxStreakA,
            total: state.pointsVisual + state.pointsAudio,
            ts: Date.now(),
        });
    }
    refreshReplaySelect();
    renderScoreboard();
}

async function startRun(withSeed, withN) {
    if (state.running) return;
    state.n = Math.max(1, Math.min(8, Number(withN) || 2));
    state.seed = toSeed32(withSeed);
    if (!state.useRust) {
        state.sequences = generateRun(state.seed, RUN_LEN, state.letters.toLowerCase());
    } else {
        try {
            await tauriInvoke('start_run', { cfg: { n: state.n, seed: state.seed >>> 0, letters: state.letters, length: RUN_LEN } });
        } catch (e) {
            console.error('start_run failed:', e);
            // fallback to JS engine
            state.useRust = false;
            state.sequences = generateRun(state.seed, RUN_LEN, state.letters.toLowerCase());
        }
    }
    state.trialIndex = -1;
    state.scoreVisual = 0;
    state.scoreAudio = 0;
    state.pointsVisual = 0;
    state.pointsAudio = 0;
    state.prevPointsVisual = 0;
    state.prevPointsAudio = 0;
    state.streakV = 0;
    state.streakA = 0;
    state.maxStreakV = 0;
    state.maxStreakA = 0;
    state.prevPenaltyStreakV = 0;
    state.prevPenaltyStreakA = 0;
    state.pressedV = false;
    state.pressedA = false;
    state.wrongV = 0;
    state.wrongA = 0;
    state.missV = 0;
    state.missA = 0;
    // Reset debug table on new run
    resetDebugTable();
    updateStatus();
    setRunning(true);
    nextTrial();
}

function stopRun() {
    if (!state.running) return;
    setRunning(false);
    clearTimeout(state.timer);
    state.timer = null;
    clearHighlights();
    if (state.useRust) {
        // Treat stop as finish to properly snapshot and reset Rust engine
        tauriInvoke('finish_run').catch(() => { });
    }
}

function isMatch(streamArr, index, n) {
    if (index < n) return false;
    return streamArr[index] === streamArr[index - n];
}

// Points curve for a given streak (>=1). Exponential-like growth.
function pointsForStreak(streak) {
    // 1, 2, 4, 7, 11, 16, ... (triangular growth on top of doubling)
    // Simple exponential-ish: 2^(streak-1)
    // To keep values tame, use (streak <= 8) ? 2^(s-1) : 256 + (s-8)*32
    if (streak <= 0) return 0;
    if (streak <= 8) return Math.pow(2, streak - 1);
    return 256 + (streak - 8) * 32;
}

// At end of trial, handle correct no-op and misses per stream
function evaluateEndOfTrial() {
    const i = state.trialIndex;
    if (i < 0 || i >= RUN_LEN) return;
    // Visual stream
    const vMatch = isMatch(state.sequences.visual, i, state.n);
    if (vMatch) {
        // If match occurred and user didn't press -> miss
        if (!state.pressedV) {
            state.missV += 1;
            state.streakV = 0;
        }
    } else {
        // No match: correct behavior is no press; keep streak going if they didn't press
        if (!state.pressedV) {
            state.streakV = (state.streakV || 0) + 1;
            state.maxStreakV = Math.max(state.maxStreakV, state.streakV);
            // No points for a no-op, but maintaining streak increases potential next-press value
        }
        // If they pressed, it was already counted as wrongV in handleResponse
    }
    // Audio stream
    const aMatch = isMatch(state.sequences.audio, i, state.n);
    if (aMatch) {
        if (!state.pressedA) {
            state.missA += 1;
            state.streakA = 0;
        }
    } else {
        if (!state.pressedA) {
            state.streakA = (state.streakA || 0) + 1;
            state.maxStreakA = Math.max(state.maxStreakA, state.streakA);
        }
    }
}

async function handleResponse(stream) {
    if (!state.running) return;
    // Only within current trial window; since trials are timer-driven, we accept at any time during TRIAL_MS
    const i = state.trialIndex;
    if (i < 0 || i >= RUN_LEN) return;
    let correct = false;
    if (stream === 'visual') {
        if (state.visualCreditGiven) return;
        state.pressedV = true;
        const oldPV = state.pointsVisual;
        if (state.useRust) {
            const snap = state.lastSnapshot || {};
            correct = !!snap.v_match;
            try { await tauriInvoke('press', { stream: 'visual' }); } catch { }
            try {
                const sc = await tauriInvoke('get_scores');
                state.pointsVisual = Number(sc.vp || 0);
                state.pointsAudio = Number(sc.ap || 0);
            } catch { }
        } else {
            const match = isMatch(state.sequences.visual, i, state.n);
            correct = match;
            if (match) {
                state.scoreVisual += 1;
                state.streakV = (state.streakV || 0) + 1;
                state.maxStreakV = Math.max(state.maxStreakV, state.streakV);
                state.pointsVisual += pointsForStreak(state.streakV);
            } else {
                state.wrongV += 1;
                // exponential penalty on wrong press
                state.streakV = 0;
                state.prevPenaltyStreakV = (state.prevPenaltyStreakV || 0) + 1;
                state.pointsVisual = Math.max(0, state.pointsVisual - pointsForStreak(state.prevPenaltyStreakV));
                // reset audio penalty only on audio success (handled below)
            }
        }
        state.visualCreditGiven = true;
        const visIdx = state.useRust && state.lastSnapshot ? Number(state.lastSnapshot.visual_index) : state.sequences.visual[i];
        const cell = gridCells[visIdx];
        if (cell) flashElement(cell, correct ? 'cell-flash-success' : 'cell-flash-error');
        if (eyesBtn) flashElement(eyesBtn, correct ? 'flash-success' : 'flash-error');
        // Update debug delta cell for visual
        const dv = state.pointsVisual - oldPV;
        if (debugTableBody && debugTableBody.lastElementChild && Number.isFinite(dv)) {
            const row = debugTableBody.lastElementChild;
            if (row && row.cells && row.cells.length >= 8) {
                const cur = Number(row.cells[6].textContent) || 0;
                row.cells[6].textContent = String(cur + dv);
            }
        }
    } else if (stream === 'audio') {
        if (state.audioCreditGiven) return;
        state.pressedA = true;
        const oldPA = state.pointsAudio;
        if (state.useRust) {
            const snap = state.lastSnapshot || {};
            correct = !!snap.a_match;
            try { await tauriInvoke('press', { stream: 'audio' }); } catch { }
            try {
                const sc = await tauriInvoke('get_scores');
                state.pointsVisual = Number(sc.vp || 0);
                state.pointsAudio = Number(sc.ap || 0);
            } catch { }
        } else {
            const match = isMatch(state.sequences.audio, i, state.n);
            correct = match;
            if (match) {
                state.scoreAudio += 1;
                state.streakA = (state.streakA || 0) + 1;
                state.maxStreakA = Math.max(state.maxStreakA, state.streakA);
                state.pointsAudio += pointsForStreak(state.streakA);
                state.prevPenaltyStreakA = 0;
            } else {
                state.wrongA += 1;
                state.streakA = 0;
                state.prevPenaltyStreakA = (state.prevPenaltyStreakA || 0) + 1;
                state.pointsAudio = Math.max(0, state.pointsAudio - pointsForStreak(state.prevPenaltyStreakA));
            }
        }
        state.audioCreditGiven = true;
        if (earsBtn) flashElement(earsBtn, correct ? 'flash-success' : 'flash-error');
        // Update debug delta cell for audio
        const da = state.pointsAudio - oldPA;
        if (debugTableBody && debugTableBody.lastElementChild && Number.isFinite(da)) {
            const row = debugTableBody.lastElementChild;
            if (row && row.cells && row.cells.length >= 8) {
                const cur = Number(row.cells[7].textContent) || 0;
                row.cells[7].textContent = String(cur + da);
            }
        }
    }
    // Play UI feedback sounds
    if (correct) audioEngine.playUiClick(); else audioEngine.playUiError();
    updateStatus();
}

function flashElement(el, className, ms = 180) {
    if (!el) return;
    el.classList.add(className);
    setTimeout(() => el.classList.remove(className), ms);
}

// History & timeline: try Tauri backend when available; fallback to localStorage
const HISTORY_KEY = 'nback_runs_v1';
async function loadHistory() {
    const canInvoke = !!(window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === 'function');
    if (canInvoke) {
        try {
            const list = await tauriInvoke('get_history');
            return Array.isArray(list) ? list : [];
        } catch (e) {
            console.warn('get_history failed, falling back to local storage:', e);
        }
    }
    try {
        const raw = localStorage.getItem(HISTORY_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        return Array.isArray(arr) ? arr : [];
    } catch {
        return [];
    }
}
function saveRunHistory(run) {
    if (state.useRust) return; // Rust persists history
    const list = (function () { try { return loadHistorySync(); } catch { return []; } })();
    list.unshift(run);
    while (list.length > 10) list.pop();
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
}
function loadHistorySync() {
    try {
        const raw = localStorage.getItem(HISTORY_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        return Array.isArray(arr) ? arr : [];
    } catch { return []; }
}
async function clearHistory() {
    if (state.useRust) { try { await tauriInvoke('clear_history'); } catch { } }
    else { localStorage.removeItem(HISTORY_KEY); }
}
async function refreshReplaySelect() {
    const list = await loadHistory();
    replaySelect.innerHTML = '<option value="">Recent runs…</option>';
    for (const item of list) {
        const opt = document.createElement('option');
        opt.value = String(item.seed);
        const time = new Date(item.ts).toLocaleString();
        const letters = item.letters || 'CHKLQSRT';
        const vPts = item.vp ?? item.v ?? 0;
        const aPts = item.ap ?? item.a ?? 0;
        const total = (item.total ?? (vPts + aPts));
        opt.textContent = `${time} — N=${item.n} — L=${letters} — 0x${(item.seed >>> 0).toString(16).toUpperCase()} — Σ=${total}`;
        opt.dataset.n = String(item.n);
        opt.dataset.letters = letters;
        replaySelect.appendChild(opt);
    }
}

function randomizeSeedField() {
    const s = (Math.random() * 0xffffffff) >>> 0;
    seedInput.value = '0x' + s.toString(16).toUpperCase();
}

// Scoreboard rendering
async function renderScoreboard() {
    const runs = await loadHistory();
    renderRunsTable(runs);
    renderTrendChart(runs);
}

function renderRunsTable(runs) {
    const tbody = document.getElementById('runs-table-body');
    if (!tbody) return;
    tbody.innerHTML = '';
    for (const r of runs) {
        const tr = document.createElement('tr');
        const time = new Date(r.ts).toLocaleString();
        const seedHex = '0x' + (r.seed >>> 0).toString(16).toUpperCase();
        const vPts = r.vp ?? r.v ?? 0;
        const aPts = r.ap ?? r.a ?? 0;
        const total = r.total ?? (vPts + aPts);
        tr.innerHTML = `
          <td>${time}</td>
          <td>${seedHex}</td>
          <td>${r.n}</td>
          <td>${r.letters || 'CHKLQSRT'}</td>
                    <td>${vPts}</td>
                    <td>${aPts}</td>
          <td>${total}</td>
        `;
        tbody.appendChild(tr);
    }
}

function renderTrendChart(runs) {
    const canvas = document.getElementById('score-chart');
    if (!canvas) return;
    // If Chart.js is available, render a polished chart; otherwise fallback to basic canvas
    if (window.Chart) {
        // Detect whether a time adapter is available for Chart.js
        const hasTimeAdapter = !!(window.Chart._adapters && window.Chart._adapters._date && typeof window.Chart._adapters._date.parse === 'function');

        // Build data series and labels
        const rawDates = runs.map((r, i) => new Date(r.ts || Date.now() - i * 1000));
        const labels = hasTimeAdapter
            ? rawDates
            : runs.map((r) => {
                const d = new Date(r.ts || Date.now());
                // Short, locale-friendly label without relying on an adapter
                return d.toLocaleDateString(undefined, { month: 'short', day: '2-digit' }) + ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
            });
        const totals = runs.map(r => r.total ?? ((r.vp ?? r.v ?? 0) + (r.ap ?? r.a ?? 0)));
        const visuals = runs.map(r => (r.vp ?? r.v ?? 0));
        const audios = runs.map(r => (r.ap ?? r.a ?? 0));

        const data = {
            labels,
            datasets: [
                {
                    label: 'Total',
                    data: totals,
                    borderColor: 'rgba(20,184,166,0.95)',
                    backgroundColor: 'rgba(20,184,166,0.2)',
                    tension: 0.25,
                    borderWidth: 2,
                    pointRadius: 2.5,
                },
                {
                    label: 'Visual',
                    data: visuals,
                    borderColor: 'rgba(59,130,246,0.9)',
                    backgroundColor: 'rgba(59,130,246,0.15)',
                    tension: 0.25,
                    borderWidth: 1.5,
                    pointRadius: 2,
                },
                {
                    label: 'Audio',
                    data: audios,
                    borderColor: 'rgba(234,88,12,0.9)',
                    backgroundColor: 'rgba(234,88,12,0.15)',
                    tension: 0.25,
                    borderWidth: 1.5,
                    pointRadius: 2,
                },
            ],
        };

        // Create or update existing chart instance
        if (state._scoreChart) {
            state._scoreChart.data = data;
            state._scoreChart.update();
            return;
        }

        const ctx = canvas.getContext('2d');
        state._scoreChart = new window.Chart(ctx, {
            type: 'line',
            data,
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: true, position: 'top' },
                    tooltip: { mode: 'index', intersect: false },
                    title: { display: false },
                },
                interaction: { mode: 'nearest', axis: 'x', intersect: false },
                scales: {
                    x: hasTimeAdapter
                        ? {
                            type: 'time',
                            time: { unit: 'minute', tooltipFormat: 'PP p' },
                            ticks: { color: 'rgba(75,85,99,0.9)' },
                            grid: { color: 'rgba(148,163,184,0.2)' },
                        }
                        : {
                            type: 'category',
                            ticks: { color: 'rgba(75,85,99,0.9)' },
                            grid: { color: 'rgba(148,163,184,0.2)' },
                        },
                    y: {
                        beginAtZero: true,
                        ticks: { color: 'rgba(75,85,99,0.9)' },
                        grid: { color: 'rgba(148,163,184,0.2)' },
                    },
                },
            },
        });
        // Ensure initial resize after becoming visible
        setTimeout(() => { try { state._scoreChart && state._scoreChart.resize(); } catch { } }, 0);
        // Listen to window resizes to fill width/height
        window.addEventListener('resize', () => { try { state._scoreChart && state._scoreChart.resize(); } catch { } });
        return;
    }

    // Fallback: existing lightweight canvas renderer
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const cssWidth = canvas.clientWidth || 600;
    const cssHeight = canvas.getAttribute('height') ? Number(canvas.getAttribute('height')) : 120;
    canvas.width = Math.floor(cssWidth * dpr);
    canvas.height = Math.floor(cssHeight * dpr);
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    const totals = runs.map(r => r.total ?? ((r.vp ?? r.v ?? 0) + (r.ap ?? r.a ?? 0)));
    if (totals.length === 0) return;
    const max = Math.max(1, ...totals);
    const padX = 8, padY = 8;
    const W = cssWidth - padX * 2, H = cssHeight - padY * 2;

    ctx.strokeStyle = 'rgba(20,184,166,0.6)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX, padY + H);
    ctx.lineTo(padX + W, padY + H);
    ctx.moveTo(padX, padY);
    ctx.lineTo(padX, padY + H);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(20,184,166,0.9)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    totals.forEach((t, i) => {
        const x = padX + (i / Math.max(1, totals.length - 1)) * W;
        const y = padY + H - (t / max) * H;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.fillStyle = 'rgba(20,184,166,0.9)';
    totals.forEach((t, i) => {
        const x = padX + (i / Math.max(1, totals.length - 1)) * W;
        const y = padY + H - (t / max) * H;
        ctx.beginPath();
        ctx.arc(x, y, 2.5, 0, Math.PI * 2);
        ctx.fill();
    });
}

// Keyboard shortcuts: A -> eyes, L -> ears, Space -> start/stop
function onKey(e) {
    if (e.repeat) return;
    const keyRaw = e.key;
    const key = keyRaw.toLowerCase();
    // Visual: A or ArrowLeft
    if (key === 'a' || key === 'arrowleft') {
        handleResponse('visual');
    }
    // Audio: D or ArrowRight (keep legacy 'L' support too)
    else if (key === 'd' || key === 'arrowright' || key === 'l') {
        handleResponse('audio');
    }
    else if (key === ' ') {
        e.preventDefault();
        if (state.running) stopRun(); else startBtn.click();
    }
}

window.addEventListener('DOMContentLoaded', () => {
    nInput = document.querySelector('#n-input');
    seedInput = document.querySelector('#seed-input');
    lettersInput = document.querySelector('#letters-input');
    startBtn = document.querySelector('#start-btn');
    stopBtn = document.querySelector('#stop-btn');
    replaySelect = document.querySelector('#replay-select');
    randomSeedBtn = document.querySelector('#random-seed-btn');
    trialLabel = document.querySelector('#trial-label');
    seedLabel = document.querySelector('#seed-label');
    nLabel = document.querySelector('#n-label');
    scoreVisualEl = document.querySelector('#score-visual');
    scoreAudioEl = document.querySelector('#score-audio');
    eyesBtn = document.querySelector('#eyes-btn');
    earsBtn = document.querySelector('#ears-btn');
    gridCells = Array.from(document.querySelectorAll('.cell'));
    navPlayBtn = document.querySelector('#nav-play-btn');
    navScoresBtn = document.querySelector('#nav-scores-btn');
    navConfigBtn = document.querySelector('#nav-config-btn');
    appEl = document.querySelector('.app');
    stageEl = document.querySelector('.stage');
    gridEl = document.getElementById('grid');
    debugToggle = document.querySelector('#debug-toggle');
    debugTableBody = document.querySelector('#debug-table-body');

    // Load saved config first (if available), then populate history/scoreboard
    (async () => {
        const hadSaved = await loadSavedConfig();
        refreshReplaySelect();
        renderScoreboard();
        if (!hadSaved && (!seedInput || !seedInput.value)) randomizeSeedField();
        updateStatus();
    })();
    setTimeout(() => { refreshReplaySelect(); renderScoreboard(); }, 300);
    setTimeout(() => { refreshReplaySelect(); renderScoreboard(); }, 1000);

    // Prepare to unlock/resume audio on first interaction
    const unlockOnce = async () => {
        document.removeEventListener('pointerdown', unlockOnce);
        document.removeEventListener('touchstart', unlockOnce);
        document.removeEventListener('keydown', unlockOnce);
        await audioEngine.resume();
    };
    document.addEventListener('pointerdown', unlockOnce, { passive: true });
    document.addEventListener('touchstart', unlockOnce, { passive: true });
    document.addEventListener('keydown', unlockOnce);

    // Defer preloading until after user presses Start (reduces autoplay policy issues)
    async function preloadLettersAsync() {
        try {
            await audioEngine.resume();
            const allowed = (state.letters || 'CHKLQSRT').toLowerCase();
            const letters = allowed.split('');
            for (const l of letters) {
                // fire and forget; wait a tiny tick between to avoid burst
                audioEngine.loadBuffer(l).catch(() => { });
                await new Promise(r => setTimeout(r, 5));
            }
        } catch { }
    }

    function updateViewToggleButtons() {
        if (!appEl) return;
        const isScores = appEl.classList.contains('view-scores');
        const isConfig = appEl.classList.contains('view-config');
        const isPlay = !isScores && !isConfig;
        if (navPlayBtn) navPlayBtn.setAttribute('aria-pressed', isPlay ? 'true' : 'false');
        if (navScoresBtn) navScoresBtn.setAttribute('aria-pressed', isScores ? 'true' : 'false');
        if (navConfigBtn) navConfigBtn.setAttribute('aria-pressed', isConfig ? 'true' : 'false');
    }

    // Fit grid to available stage size (square) so it visibly scales with window
    function fitGrid() {
        if (!stageEl || !gridEl) return;
        const style = getComputedStyle(stageEl);
        if (style.display === 'none') return; // hidden in scores view
        const rect = stageEl.getBoundingClientRect();
        const padL = parseFloat(style.paddingLeft) || 0;
        const padR = parseFloat(style.paddingRight) || 0;
        const padT = parseFloat(style.paddingTop) || 0;
        const padB = parseFloat(style.paddingBottom) || 0;
        const availW = Math.max(0, rect.width - padL - padR);
        const availH = Math.max(0, rect.height - padT - padB);
        const size = Math.floor(Math.min(availW, availH));
        if (size > 0) {
            gridEl.style.width = size + 'px';
            gridEl.style.height = size + 'px';
        }
    }

    // Observe stage size changes for dynamic fit
    if (window.ResizeObserver && stageEl) {
        const ro = new ResizeObserver(() => fitGrid());
        ro.observe(stageEl);
    } else {
        window.addEventListener('resize', fitGrid);
        window.addEventListener('orientationchange', fitGrid);
    }

    if (navPlayBtn) navPlayBtn.addEventListener('click', () => {
        if (appEl) appEl.classList.remove('view-scores', 'view-config');
        updateViewToggleButtons();
        setTimeout(() => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fitGrid) : fitGrid()), 0);
    });
    if (navScoresBtn) navScoresBtn.addEventListener('click', () => {
        if (appEl) appEl.classList.add('view-scores');
        if (appEl) appEl.classList.remove('view-config');
        // Recreate the chart when entering Scores to ensure it measures visible width
        if (state._scoreChart) {
            try { state._scoreChart.destroy(); } catch { }
            state._scoreChart = null;
        }
        renderScoreboard();
        updateViewToggleButtons();
        // Resize chart after view becomes visible
        setTimeout(() => { try { state._scoreChart && state._scoreChart.resize(); } catch { } }, 0);
    });
    if (navConfigBtn) navConfigBtn.addEventListener('click', () => {
        if (appEl) appEl.classList.add('view-config');
        if (appEl) appEl.classList.remove('view-scores');
        updateViewToggleButtons();
    });

    updateViewToggleButtons();

    startBtn.addEventListener('click', async () => {
        await audioEngine.resume();
        const n = Number(nInput.value);
        const seedVal = seedInput.value || seedLabel.textContent;
        // sanitize letters input (A–Z, unique)
        const raw = (lettersInput && lettersInput.value ? lettersInput.value : '').toUpperCase();
        const letters = sanitizeLettersInput(raw);
        state.letters = letters;
        // Switch to Play view when starting a run
        if (appEl) appEl.classList.remove('view-scores', 'view-config');
        updateViewToggleButtons();
        startRun(seedVal, n);
        // kick off background preload after run starts
        preloadLettersAsync();
    });
    stopBtn.addEventListener('click', stopRun);
    randomSeedBtn.addEventListener('click', async () => {
        await audioEngine.resume();
        randomizeSeedField();
    });
    replaySelect.addEventListener('change', () => {
        const opt = replaySelect.selectedOptions[0];
        if (opt && opt.value) {
            seedInput.value = '0x' + (Number(opt.value) >>> 0).toString(16).toUpperCase();
            if (opt.dataset.n) nInput.value = opt.dataset.n;
            if (opt.dataset.letters && lettersInput) lettersInput.value = opt.dataset.letters;
            scheduleSaveConfig();
        }
    });
    // Persist config promptly when user edits fields
    if (nInput) nInput.addEventListener('input', scheduleSaveConfig);
    if (seedInput) seedInput.addEventListener('input', scheduleSaveConfig);
    if (lettersInput) lettersInput.addEventListener('input', scheduleSaveConfig);
    eyesBtn.addEventListener('click', async () => { await audioEngine.resume(); handleResponse('visual'); });
    earsBtn.addEventListener('click', async () => { await audioEngine.resume(); handleResponse('audio'); });
    window.addEventListener('keydown', async (e) => { await audioEngine.resume(); onKey(e); });

    // Debug toggle: default off; persist user preference
    const DEBUG_KEY = 'nback_debug_enabled';
    if (debugToggle) {
        try {
            const saved = localStorage.getItem(DEBUG_KEY);
            state.debug = saved === '1' ? true : false;
        } catch { state.debug = false; }
        debugToggle.checked = !!state.debug;
        updateDebugPanelVisibility();
        if (state.debug) rebuildDebugTimeline();
        debugToggle.addEventListener('change', () => {
            state.debug = !!debugToggle.checked;
            try { localStorage.setItem(DEBUG_KEY, state.debug ? '1' : '0'); } catch { }
            updateDebugPanelVisibility();
            if (state.debug) {
                rebuildDebugTimeline();
            } else {
                resetDebugTable();
            }
            setTimeout(() => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fitGrid) : fitGrid()), 0);
        });
    }

    // Initial fit after layout settles
    setTimeout(() => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fitGrid) : fitGrid()), 0);
});

// Debug helpers
function updateDebugPanelVisibility() {
    const panel = document.getElementById('debug-panel');
    if (!panel) return;
    panel.classList.toggle('active', !!state.debug);
}

function resetDebugTable() {
    if (!debugTableBody) return;
    debugTableBody.innerHTML = '';
}

function appendDebugRow(i, visIdx, audIdx) {
    if (!state.debug || !debugTableBody || !state.sequences) return;
    const letters = (state.letters || 'CHKLQSRT').toLowerCase();
    const letter = letters[audIdx % letters.length];
    const vMatch = isMatch(state.sequences.visual, i, state.n);
    const aMatch = isMatch(state.sequences.audio, i, state.n);
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${i + 1}</td>
      <td>${visIdx}</td>
      <td>${audIdx}</td>
      <td>${letter.toUpperCase()}</td>
      <td>${vMatch ? '✓' : ''}</td>
            <td>${aMatch ? '✓' : ''}</td>
            <td>0</td>
            <td>0</td>
    `;
    debugTableBody.appendChild(tr);
}

function rebuildDebugTableFromState() {
    if (!state.sequences || !debugTableBody) return;
    resetDebugTable();
    const upto = Math.max(-1, Math.min(state.trialIndex, RUN_LEN - 1));
    for (let i = 0; i <= upto; i++) {
        const visIdx = state.sequences.visual[i];
        const audIdx = state.sequences.audio[i];
        // Force append even if state.debug gate is present
        const letters = (state.letters || 'CHKLQSRT').toLowerCase();
        const letter = letters[audIdx % letters.length];
        const vMatch = isMatch(state.sequences.visual, i, state.n);
        const aMatch = isMatch(state.sequences.audio, i, state.n);
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td>${i + 1}</td>
          <td>${visIdx}</td>
          <td>${audIdx}</td>
          <td>${letter.toUpperCase()}</td>
          <td>${vMatch ? '✓' : ''}</td>
          <td>${aMatch ? '✓' : ''}</td>
        `;
        debugTableBody.appendChild(tr);
    }
}

async function rebuildDebugTableFromRust() {
    if (!debugTableBody) return;
    resetDebugTable();
    try {
        const snaps = await tauriInvoke('get_timeline');
        if (!Array.isArray(snaps)) return;
        for (const snap of snaps) {
            appendDebugRowFromSnapshot(snap);
        }
    } catch (e) {
        console.warn('get_timeline failed:', e);
    }
}

function rebuildDebugTimeline() {
    if (!state.debug) return;
    if (state.useRust) rebuildDebugTableFromRust();
    else rebuildDebugTableFromState();
}

// Rust snapshot -> debug row
function appendDebugRowFromSnapshot(snap) {
    try {
        if (!state.debug || !debugTableBody || !snap) return;
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td>${Number(snap.trial_index) + 1}</td>
          <td>${Number(snap.visual_index)}</td>
                    <td>${Number(snap.audio_index)}</td>
          <td>${String(snap.letter || '').toUpperCase()}</td>
          <td>${snap.v_match ? '✓' : ''}</td>
                    <td>${snap.a_match ? '✓' : ''}</td>
                    <td>${Number(snap.vp_delta) || 0}</td>
                    <td>${Number(snap.ap_delta) || 0}</td>
        `;
        debugTableBody.appendChild(tr);
    } catch (e) {
        // Non-fatal: keep the loop running
        console.warn('appendDebugRowFromSnapshot failed:', e);
    }
}
