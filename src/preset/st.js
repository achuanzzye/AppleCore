// 酒馆 API 访问层：所有对 SillyTavern / TauriTavern 内部对象的访问都收在这里，且全部特性检测。
//
// 访问路径（按优先级）：
//   1. window.SillyTavern.getContext() —— ST 官方给扩展的上下文对象。
//      - 预设管理器：context 没有直接暴露时，用下面第 2 条的全局兜底。
//      - Chat Completion 设置：getContext() 不直接给 oai_settings；ST 把它放在
//        context.chatCompletionSettings（部分版本）——检测到就用。
//   2. 众所周知的 DOM 入口：预设名读 #settings_preset_openai 的选中项，
//      条目顺序读列表里 li 的 data-pm-identifier。
//   3. promptManager 本体没有稳定的全局变量，所以拿不到时顺序层自动降级为纯 DOM 模式：
//      顺序 = DOM 顺序，enabled = 条目有没有 completion_prompt_manager_prompt_disabled 类。
//
// 任何一步失败都返回 null / 空，绝不抛错——TT 和 ST 的内部结构不完全一致，宁可降级不要白屏。

export function getContext() {
    try {
        return window.SillyTavern?.getContext?.() ?? null;
    } catch {
        return null;
    }
}

/** 当前 Chat Completion 预设名，拿不到返回 '' */
export function getPresetName() {
    const oai = getOaiSettings();
    if (typeof oai?.preset_settings_openai === 'string' && oai.preset_settings_openai) {
        return oai.preset_settings_openai;
    }
    const select = document.getElementById('settings_preset_openai');
    return select?.selectedOptions?.[0]?.textContent?.trim() || select?.value || '';
}

/** oai_settings 对象（活引用）。拿不到返回 null，此时分组数据走兜底存储。 */
export function getOaiSettings() {
    const ctx = getContext();
    const candidates = [
        ctx?.chatCompletionSettings,
        // 个别版本把 openai 设置挂在别处，多试几个已知位置
        ctx?.openaiSettings,
        window.oai_settings,
    ];
    for (const c of candidates) {
        if (c && typeof c === 'object' && ('preset_settings_openai' in c || 'prompts' in c)) return c;
    }
    return null;
}

/**
 * promptManager 本体。ST 没有给它留稳定的全局入口，这里把能试的都试一遍；
 * 拿不到就返回 null，上层自动降级为 DOM 模式。
 */
export function getPromptManager() {
    const ctx = getContext();
    const candidates = [
        ctx?.promptManager,
        window.promptManager,
        // ST 的 PromptManager 实例会挂在它自己的模块作用域里，扩展通常拿不到；
        // 若未来版本暴露，这个候选列表不用改结构，加一行即可。
    ];
    for (const c of candidates) {
        if (c && typeof c.getPromptOrderForCharacter === 'function') return c;
    }
    return null;
}

/**
 * 当前 prompt_order（活数组 [{identifier, enabled}]）。
 * 拿到 promptManager 时返回它的活数组，改它再调 savePromptOrder() 即可生效；
 * 否则返回 null。
 */
export function getPromptOrder() {
    const pm = getPromptManager();
    if (!pm) return null;
    try {
        return pm.getPromptOrderForCharacter(pm.activeCharacter) ?? null;
    } catch {
        return null;
    }
}

/** prompt_order 改动后让 ST 落盘 / 重渲染（尽力而为）。 */
export function savePromptOrder() {
    const pm = getPromptManager();
    try {
        pm?.saveServiceSettings?.();
    } catch { /* 降级模式下没有这一步，DOM 顺序由原生 sortable 自己保存 */ }
}

/** 是否正在生成（自动保存要避开这个时段）。 */
export function isGenerating() {
    try {
        const ctx = getContext();
        if (typeof ctx?.isGenerating === 'function') return !!ctx.isGenerating();
    } catch { /* ignore */ }
    // 兜底：发送按钮处于停止态时一般就是在生成
    return !!document.querySelector('#mes_stop:not(.displayNone), #send_but.fa-circle-stop');
}

/**
 * 让用户输入一段文字（重命名 / 新建分组用）。
 * 优先 ST 的通用弹窗（getContext().callGenericPopup 或全局函数），兜底用原生 prompt()。
 * 返回字符串或 null（取消）。
 */
export async function askText(title, initialValue = '') {
    const ctx = getContext();
    const popup = ctx?.callGenericPopup ?? window.callGenericPopup;
    if (typeof popup === 'function') {
        try {
            const POPUP_TYPE = window.POPUP_TYPE ?? { INPUT: 'input' };
            const result = await popup(title, POPUP_TYPE.INPUT, initialValue);
            return typeof result === 'string' ? result : null;
        } catch { /* 落到原生 prompt 兜底 */ }
    }
    const result = window.prompt(title, initialValue);
    return result ?? null;
}

/** 确认框：优先 ST 通用弹窗的 CONFIRM 类型，兜底原生 confirm()。 */
export async function askConfirm(title) {
    const ctx = getContext();
    const popup = ctx?.callGenericPopup ?? window.callGenericPopup;
    if (typeof popup === 'function' && window.POPUP_TYPE?.CONFIRM) {
        try {
            const result = await popup(title, window.POPUP_TYPE.CONFIRM);
            // ST 的 CONFIRM 弹窗肯定时返回真值（POPUP_RESULT.AFFIRMATIVE = 1）
            return !!result;
        } catch { /* 落到原生 confirm 兜底 */ }
    }
    return window.confirm(title);
}

/**
 * 订阅 ST 事件总线（尽力而为）。返回取消订阅函数或 null。
 * 只用来监听预设切换；拿不到事件总线时上层还有 select 的 change 事件兜底。
 */
export function onStEvent(eventName, handler) {
    try {
        const ctx = getContext();
        const source = ctx?.eventSource;
        if (source && typeof source.on === 'function' && eventName) {
            source.on(eventName, handler);
            return () => { try { source.removeListener?.(eventName, handler); } catch { /* ignore */ } };
        }
    } catch { /* ignore */ }
    return null;
}

export function getPresetChangedEventName() {
    try {
        const types = getContext()?.eventTypes ?? window.event_types;
        return types?.OAI_PRESET_CHANGED_AFTER ?? types?.PRESET_CHANGED_AFTER ?? null;
    } catch {
        return null;
    }
}
