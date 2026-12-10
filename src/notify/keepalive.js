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
    // 全页面只有一个 MediaSession，谁最后设置就显示谁，所以先让路：
    // 主题音乐播放器正在播、或已经挂了媒体信息时，一律不碰它（保活照常跑，只是不挂卡片）。
    let sessionMeta = null;

    function otherMediaPlaying() {
        for (const el of document.querySelectorAll('audio, video')) {
            if (el === audio) continue;
            if (!el.paused && !el.ended) return true;
        }
        return false;
    }

    function setMediaSession() {
        try {
            const ms = navigator.mediaSession;
            if (!ms) return;
            if (ms.metadata) return;
            if (otherMediaPlaying()) return;
            sessionMeta = new MediaMetadata({ title: '生成保活中', artist: 'AppleCore' });
            ms.metadata = sessionMeta;
            ms.setActionHandler('play', () => void start());
            ms.setActionHandler('pause', () => stop());
        } catch { /* 不支持就当没有 */ }
    }

    function clearMediaSession() {
        try {
            const ms = navigator.mediaSession;
            if (!ms || !sessionMeta) return;
            // 只清自己的：生成期间主题播放器接管了会话，就别动别人的
            if (ms.metadata === sessionMeta) {
                ms.metadata = null;
                ms.setActionHandler('play', null);
                ms.setActionHandler('pause', null);
            }
            sessionMeta = null;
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
