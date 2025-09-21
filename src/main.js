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

function generateRun(seed, length = 20) {
    const rng = xorshift32(seed);
    const visual = Array.from({ length }, () => choiceInt(rng, 9));
    // Use 26 letters (a..z) for audio indices
    const audio = Array.from({ length }, () => choiceInt(rng, 26));
    return { visual, audio };
}

// Audio engine: simple tone using WebAudio oscillator
class AudioEngine {
    constructor() {
        this.ctx = null;
        this.gain = null;
        this.buffers = new Map(); // key: 'a'..'z' -> AudioBuffer
        this.useLetters = true;   // default to letter samples
    }
    ensure() {
        if (!this.ctx) {
            this.ctx = new (window.AudioContext || window.webkitAudioContext)();
            this.gain = this.ctx.createGain();
            this.gain.gain.value = 0.25;
            this.gain.connect(this.ctx.destination);
        }
    }
    indexToLetter(index) {
        const letters = 'abcdefghijklmnopqrstuvwxyz';
        return letters[index % letters.length];
    }
    async loadBuffer(letter) {
        if (this.buffers.has(letter)) return this.buffers.get(letter);
        this.ensure();
        const url = `assets/letters/${letter}.wav`;
        try {
            const res = await fetch(url);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const arr = await res.arrayBuffer();
            const buf = await this.ctx.decodeAudioData(arr);
            this.buffers.set(letter, buf);
            return buf;
        } catch (e) {
            console.warn('Letter audio load failed, falling back to tone:', letter, e);
            return null;
        }
    }
    playBuffer(buf) {
        this.ensure();
        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        src.connect(this.gain);
        src.start();
        src.onended = () => src.disconnect();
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
        const letter = this.indexToLetter(index);
        const buf = await this.loadBuffer(letter);
        if (buf) this.playBuffer(buf); else this.playTone(index);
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

// DOM refs
let nInput, seedInput, startBtn, stopBtn, replaySelect, randomSeedBtn;
let trialLabel, seedLabel, nLabel, scoreVisualEl, scoreAudioEl;
let eyesBtn, earsBtn;
let gridCells = [];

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
    scoreVisual: 0,
    scoreAudio: 0,
};

function setRunning(running) {
    state.running = running;
    startBtn.disabled = running;
    stopBtn.disabled = !running;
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
    scoreVisualEl.textContent = String(state.scoreVisual);
    scoreAudioEl.textContent = String(state.scoreAudio);
}

function scheduleTrialTick() {
    const startTime = performance.now();
    const idx = state.trialIndex;
    const visIdx = state.sequences.visual[idx];
    const audIdx = state.sequences.audio[idx];
    // onset
    highlightCell(visIdx);
    // Try to play letter sample; fallback handled inside
    audioEngine.playLetterIndex(audIdx);
    // allow responses in this window; reset per-trial credits
    state.visualCreditGiven = false;
    state.audioCreditGiven = false;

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
    state.trialIndex++;
    if (state.trialIndex >= RUN_LEN) {
        finishRun();
        return;
    }
    updateStatus();
    scheduleTrialTick();
}

function finishRun() {
    setRunning(false);
    clearTimeout(state.timer);
    state.timer = null;
    clearHighlights();
    // Save run to history
    saveRunHistory({ seed: state.seed >>> 0, n: state.n, ts: Date.now() });
    refreshReplaySelect();
}

function startRun(withSeed, withN) {
    if (state.running) return;
    state.n = Math.max(1, Math.min(8, Number(withN) || 2));
    state.seed = toSeed32(withSeed);
    state.sequences = generateRun(state.seed, RUN_LEN);
    state.trialIndex = -1;
    state.scoreVisual = 0;
    state.scoreAudio = 0;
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
}

function isMatch(streamArr, index, n) {
    if (index < n) return false;
    return streamArr[index] === streamArr[index - n];
}

function handleResponse(stream) {
    if (!state.running) return;
    // Only within current trial window; since trials are timer-driven, we accept at any time during TRIAL_MS
    const i = state.trialIndex;
    if (i < 0 || i >= RUN_LEN) return;
    let correct = false;
    if (stream === 'visual') {
        if (state.visualCreditGiven) return;
        correct = isMatch(state.sequences.visual, i, state.n);
        if (correct) state.scoreVisual += 1;
        state.visualCreditGiven = true;
        // Visual feedback: flash the visual cell and the Eyes button
        const visIdx = state.sequences.visual[i];
        const cell = gridCells[visIdx];
        if (cell) flashElement(cell, correct ? 'cell-flash-success' : 'cell-flash-error');
        if (eyesBtn) flashElement(eyesBtn, correct ? 'flash-success' : 'flash-error');
    } else if (stream === 'audio') {
        if (state.audioCreditGiven) return;
        correct = isMatch(state.sequences.audio, i, state.n);
        if (correct) state.scoreAudio += 1;
        state.audioCreditGiven = true;
        // Audio feedback: flash the Ears button
        if (earsBtn) flashElement(earsBtn, correct ? 'flash-success' : 'flash-error');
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

// History persistence
const HISTORY_KEY = 'nback_runs_v1';
function loadHistory() {
    try {
        const raw = localStorage.getItem(HISTORY_KEY);
        if (!raw) return [];
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) return arr;
    } catch { }
    return [];
}
function saveRunHistory(run) {
    const list = loadHistory();
    list.unshift(run);
    while (list.length > 10) list.pop();
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
}
function refreshReplaySelect() {
    const list = loadHistory();
    replaySelect.innerHTML = '<option value="">Recent runs…</option>';
    for (const item of list) {
        const opt = document.createElement('option');
        opt.value = String(item.seed);
        const time = new Date(item.ts).toLocaleString();
        opt.textContent = `${time} — N=${item.n} — 0x${(item.seed >>> 0).toString(16).toUpperCase()}`;
        opt.dataset.n = String(item.n);
        replaySelect.appendChild(opt);
    }
}

function randomizeSeedField() {
    const s = (Math.random() * 0xffffffff) >>> 0;
    seedInput.value = '0x' + s.toString(16).toUpperCase();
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

    refreshReplaySelect();
    randomizeSeedField();
    updateStatus();

    // Preload letters in the background (non-blocking)
    (async () => {
        try {
            const letters = 'abcdefghijklmnopqrstuvwxyz'.split('');
            for (const l of letters) {
                // fire and forget; wait a tiny tick between to avoid burst
                audioEngine.loadBuffer(l);
                await new Promise(r => setTimeout(r, 5));
            }
        } catch { }
    })();

    startBtn.addEventListener('click', () => {
        const n = Number(nInput.value);
        const seedVal = seedInput.value || seedLabel.textContent;
        startRun(seedVal, n);
    });
    stopBtn.addEventListener('click', stopRun);
    randomSeedBtn.addEventListener('click', () => {
        randomizeSeedField();
    });
    replaySelect.addEventListener('change', () => {
        const opt = replaySelect.selectedOptions[0];
        if (opt && opt.value) {
            seedInput.value = '0x' + (Number(opt.value) >>> 0).toString(16).toUpperCase();
            if (opt.dataset.n) nInput.value = opt.dataset.n;
        }
    });
    eyesBtn.addEventListener('click', () => handleResponse('visual'));
    earsBtn.addEventListener('click', () => handleResponse('audio'));
    window.addEventListener('keydown', onKey);
});
