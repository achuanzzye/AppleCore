// 生成保活：生成期间循环播放静音音频，尽量让 iOS 不冻结页面（实验性，效果看系统脸色）。
// 与 TT 的原生保活无关，不会起灵动岛；和「生成完成通知」是两个独立开关。
import { getCtx } from '../wb/st.js';
import { createKeepAlive } from '../notify/keepalive.js';

export default {
    id: 'keep-alive',
    title: '生成保活',
    desc: '生成期间播放静音音频保活，切后台回来生成不断（实验性；生成时通知栏会显示一个播放卡片，停了就消失）',
    category: '优化',
    fields: [],
    init() {
        const st = getCtx();
        const types = st?.eventTypes ?? {};
        const on = (name, fn) => { try { st?.eventSource?.on?.(name, fn); } catch { /* ignore */ } };
        const off = (name, fn) => { try { st?.eventSource?.removeListener?.(name, fn); } catch { /* ignore */ } };
        const keepAlive = createKeepAlive();

        const started = (_type, _options, dryRun) => { if (!dryRun) void keepAlive.start(); };
        const stop = () => keepAlive.stop();

        on(types.GENERATION_STARTED || 'generation_started', started);
        on(types.GENERATION_ENDED || 'generation_ended', stop);
        on(types.GENERATION_STOPPED || 'generation_stopped', stop);
        on(types.CHAT_CHANGED || 'chat_changed', stop);

        return () => {
            off(types.GENERATION_STARTED || 'generation_started', started);
            off(types.GENERATION_ENDED || 'generation_ended', stop);
            off(types.GENERATION_STOPPED || 'generation_stopped', stop);
            off(types.CHAT_CHANGED || 'chat_changed', stop);
            keepAlive.destroy();
        };
    },
};
