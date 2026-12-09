// 静音音频保活：生成期间循环播放一段无声 WAV，尽量让 iOS 不冻结页面。
// 机制与百宝箱的完成音保活相同（手势解锁 + 静音循环），效果取决于系统调度，属于实验性。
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

    return {
        async start() {
            if (playing) return;
            try {
                const a = ensureAudio();
                await a.play();
                playing = true;
            } catch { /* 未解锁时开始不了，下次生成再试 */ }
        },
        stop() {
            if (audio && playing) {
                audio.pause();
                audio.currentTime = 0;
            }
            playing = false;
        },
        destroy() {
            this.stop();
            for (const [name, opts] of unlockEvents) document.removeEventListener(name, unlock, opts);
            audio = null;
        },
    };
}
