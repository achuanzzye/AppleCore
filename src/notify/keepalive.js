// 静音音频保活：生成期间循环播放一段无声 WAV，尽量让 iOS 不冻结页面。
// 机制与百宝箱的完成音保活相同（手势解锁 + 静音循环），效果取决于系统调度，属于实验性。
// 另仿照官方 Silence Player 注册 MediaSession：播放期间系统认它是"正在播放"的媒体，
// 通知栏会挂一个播放卡片（不下滑通知栏就看不见），iOS 也更不容易掐掉它。
const SILENT_WAV = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEAESsAACJWAAACABAAZGF0YQQAAAAAAA==';

export function createKeepAlive() {
    let audio = null;
    let unlocked = false;
    let unlocking = false;
    let playing = false;

    function ensureAudio() {
        if (!audio) {
            audio = new Audio(SILENT_WAV);
            audio.loop = true;
            audio.preload = 'auto';
        }
        return audio;
    }

    // ---- MediaSession：让系统把静音循环认作正在播放的媒体 ----
    function setMediaSession() {
        try {
            const ms = navigator.mediaSession;
            if (!ms) return;
            ms.metadata = new MediaMetadata({ title: '生成保活中', artist: 'AppleCore' });
            ms.setActionHandler('play', () => void start());
            ms.setActionHandler('pause', () => stop());
        } catch { /* 不支持就当没有 */ }
    }

    function clearMediaSession() {
        try {
            const ms = navigator.mediaSession;
            if (!ms) return;
            ms.metadata = null;
            ms.setActionHandler('play', null);
            ms.setActionHandler('pause', null);
        } catch { /* ignore */ }
    }

    async function unlock() {
        if (unlocked || unlocking || playing) return;
        unlocking = true;
        try {
            const a = ensureAudio();
            a.currentTime = 0;
            await a.play();
            a.pause();
            a.currentTime = 0;
            unlocked = true;
        } catch { /* 没解锁成，等下一次手势 */ } finally {
            unlocking = false;
        }
    }

    const unlockEvents = [
        ['pointerdown', { capture: true, passive: true }],
        ['touchstart', { capture: true, passive: true }],
        ['click', { capture: true, passive: true }],
        ['keydown', { capture: true }],
    ];
    for (const [name, opts] of unlockEvents) document.addEventListener(name, unlock, opts);

    async function start() {
        if (playing) return;
        try {
            const a = ensureAudio();
            await a.play();
            playing = true;
            setMediaSession();
        } catch { /* 未解锁时开始不了，下次生成再试 */ }
    }

    function stop() {
        if (audio && playing) {
            audio.pause();
            audio.currentTime = 0;
        }
        playing = false;
        clearMediaSession();
    }

    function destroy() {
        stop();
        for (const [name, opts] of unlockEvents) document.removeEventListener(name, unlock, opts);
        audio = null;
    }

    return { start, stop, destroy };
}
