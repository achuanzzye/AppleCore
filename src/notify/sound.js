// 提示音引擎：三全音（WebAudio 现场合成）/ Q弹气泡（内嵌 mp3）/ iOS 系统音（内嵌）/ 自定义 URL
import { BUBBLE_MP3 } from './bubble-data.js';
import { SOUND01_MP3 } from './sound01-data.js';
import { ALERT1_MP3 } from './alert1-data.js';

let actx = null;
function audioContext() {
    if (!actx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        actx = new AC();
    }
    if (actx.state === 'suspended') void actx.resume();
    return actx;
}

/** 三全音风格：三声上行琶音，柔和正弦 + 快速衰减。 */
export function playTriTone(volume = 1) {
    const ctx = audioContext();
    if (!ctx) return;
    const notes = [1046.5, 1318.5, 1568.0]; // C6 E6 G6
    const t0 = ctx.currentTime + 0.01;
    notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        const start = t0 + i * 0.11;
        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(0.22 * volume, start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.5);
        osc.connect(gain).connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.55);
    });
}

let fileAudio = null;
function playFile(src, volume) {
    if (!fileAudio) fileAudio = new Audio();
    fileAudio.src = src;
    fileAudio.volume = Math.min(1, Math.max(0, volume));
    fileAudio.currentTime = 0;
    void fileAudio.play().catch(() => { /* 未解锁/地址不可达时静默 */ });
}

/**
 * @param {'tritone'|'bubble'|'custom'|'none'} kind
 * @param {{ url?: string, volume?: number }} opts
 */
export function playSound(kind, { url = '', volume = 1 } = {}) {
    if (kind === 'none') return;
    if (kind === 'tritone') { playTriTone(volume); return; }
    if (kind === 'bubble') { playFile(BUBBLE_MP3, volume); return; }
    if (kind === 'sound01') { playFile(SOUND01_MP3, volume); return; }
    if (kind === 'alert1') { playFile(ALERT1_MP3, volume); return; }
    if (kind === 'custom' && url) { playFile(url, volume); return; }
    if (kind === 'custom') playTriTone(volume); // 自定义没填地址时兜底
}
