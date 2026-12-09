// 生成完成通知：系统通知走 TT 的原生桥（只发通知、不起灵动岛），提示音我们自己放。
// 用前把 TT 设置里的自带生成通知关掉，否则会双份、还会带灵动岛。
import { getCtx } from '../wb/st.js';
import { playSound } from '../notify/sound.js';

async function systemNotify(title, body) {
    const dto = { title, body };
    try {
        const inv = window.__TAURI__?.core?.invoke;
        if (typeof inv === 'function') { await inv('show_system_notification', { dto }); return true; }
    } catch { /* fall through */ }
    try {
        const safe = window.__TAURITAVERN__?.invoke?.safeInvoke;
        if (typeof safe === 'function') { await safe('show_system_notification', { dto }); return true; }
    } catch { /* ignore */ }
    return false;
}

export default {
    id: 'generation-notify',
    title: '生成完成通知',
    desc: '生成完成时发系统通知 + 提示音。需先关掉 TT 自带的生成通知，不然会双份还带灵动岛',
    category: '优化',
    fields: [
        {
            key: 'sound', type: 'select', label: '提示音', default: 'bubble',
            options: [
                { value: 'bubble', label: 'Q弹气泡' },
                { value: 'sound01', label: 'iOS · Sound01' },
                { value: 'alert1', label: 'iOS · Alert1' },
                { value: 'tritone', label: '三全音（合成）' },
                { value: 'custom', label: '自定义' },
                { value: 'none', label: '无' },
            ],
        },
        { key: 'customUrl', type: 'text', label: '自定义音效地址', placeholder: 'https://…/sound.mp3', default: '' },
        {
            key: 'volume', type: 'select', label: '音量', default: '1',
            options: [
                { value: '1', label: '100%' },
                { value: '0.7', label: '70%' },
                { value: '0.4', label: '40%' },
            ],
        },
        { key: 'systemNotify', type: 'checkbox', label: '系统通知（切到后台时能看到）', default: true },
        { key: 'backgroundOnly', type: 'checkbox', label: '系统通知仅在后台/未聚焦时发', default: true },
    ],
    init(ctx) {
        const st = getCtx();
        const types = st?.eventTypes ?? {};
        const on = (name, fn) => { try { st?.eventSource?.on?.(name, fn); } catch { /* ignore */ } };
        const off = (name, fn) => { try { st?.eventSource?.removeListener?.(name, fn); } catch { /* ignore */ } };

        let active = false;
        let stopped = false;
        let lastFiredAt = 0;

        const opts = () => ctx.settings ?? {};
        const inBackground = () => document.visibilityState === 'hidden' || (typeof document.hasFocus === 'function' && !document.hasFocus());

        const fire = () => {
            const now = Date.now();
            if (now - lastFiredAt < 1500) return;
            lastFiredAt = now;
            const o = opts();
            playSound(o.sound ?? 'bubble', { url: o.customUrl ?? '', volume: Number(o.volume ?? 1) });
            if (o.systemNotify !== false && (o.backgroundOnly === false || inBackground())) {
                const c = getCtx();
                const name = c?.characters?.[c?.characterId]?.name;
                void systemNotify(name || '生成完成', name ? `${name} 的回复好了` : '回复好了，点回来继续聊');
            }
        };

        const started = (_type, _options, dryRun) => {
            if (dryRun) return;
            active = true;
            stopped = false;
        };
        const stoppedHandler = () => { if (active) stopped = true; };
        const ended = () => {
            const should = active && !stopped;
            active = false;
            stopped = false;
            if (should) fire();
        };
        const chatChanged = () => { active = false; stopped = false; };

        on(types.GENERATION_STARTED || 'generation_started', started);
        on(types.GENERATION_STOPPED || 'generation_stopped', stoppedHandler);
        on(types.GENERATION_ENDED || 'generation_ended', ended);
        on(types.CHAT_CHANGED || 'chat_changed', chatChanged);

        // 面板里改提示音/音量/地址时试听一次（读 DOM 里的新值，不等保存时序）
        const root = ctx.root;
        const preview = (e) => {
            const input = e.target;
            const wrap = input.closest?.('.applecore_module');
            if (!wrap || wrap.dataset.module !== 'generation-notify') return;
            if (!/generation-notify\.(sound|volume|customUrl)$/.test(input.name || '')) return;
            const get = (key) => wrap.querySelector(`[name="generation-notify.${key}"]`)?.value ?? '';
            playSound(get('sound') || 'bubble', { url: get('customUrl'), volume: Number(get('volume') || 1) });
        };
        root?.addEventListener('change', preview);

        return () => {
            off(types.GENERATION_STARTED || 'generation_started', started);
            off(types.GENERATION_STOPPED || 'generation_stopped', stoppedHandler);
            off(types.GENERATION_ENDED || 'generation_ended', ended);
            off(types.CHAT_CHANGED || 'chat_changed', chatChanged);
            root?.removeEventListener('change', preview);
        };
    },
};
