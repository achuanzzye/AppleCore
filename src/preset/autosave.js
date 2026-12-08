// 预设自动保存：ST 本身不会自动保存预设改动（改完条目/参数切换预设就丢），
// 这里在编辑动作后防抖 1 秒，替用户点一次「更新预设」。
//
// 保存路径（按优先级）：
//   1. 点 #update_oai_preset（ST 原生的更新当前预设按钮，走它自己的落盘逻辑）；
//   2. 按钮不存在时，尝试 getContext() 暴露的预设保存能力；都没有就放弃并打警告。
// 注意：若 ST 对「更新」弹覆盖确认框，那是 ST 的原生行为，我们不补丁弹窗——README 里有说明。
// 生成中不保存：跳过并在 3 秒后重试一次，避免和生成抢设置。

import { getPresetName, isGenerating } from './st.js';

const SAVE_BUTTON_ID = 'update_oai_preset';

export function saveCurrentPresetNow() {
    const btn = document.getElementById(SAVE_BUTTON_ID);
    if (btn && !btn.classList.contains('disabled') && btn.offsetParent !== null) {
        btn.click();
        return true;
    }
    try {
        const ctx = window.SillyTavern?.getContext?.();
        const manager = ctx?.getPresetManager?.('openai');
        const name = getPresetName();
        if (manager && name && typeof manager.savePreset === 'function') {
            manager.savePreset(name);
            return true;
        }
    } catch { /* 落空就放弃 */ }
    console.warn('[AppleCore] 自动保存：找不到可用的预设保存入口，已跳过。');
    return false;
}

/**
 * 绑定自动保存的触发点。opts: { isEnabled: () => bool }
 * 返回 { schedule, destroy }：schedule 供分组自身的改动调用（同一套防抖与生成避让）。
 */
export function initAutosave({ isEnabled }) {
    let timer = null;
    let retried = false;

    const run = () => {
        timer = null;
        if (!isEnabled()) return;
        if (isGenerating()) {
            if (!retried) { retried = true; timer = setTimeout(run, 3000); }
            return;
        }
        retried = false;
        saveCurrentPresetNow();
    };

    const schedule = () => {
        if (!isEnabled()) return;
        retried = false;
        clearTimeout(timer);
        timer = setTimeout(run, 1000);
    };

    const onClick = (e) => {
        const t = e.target;
        // 条目编辑弹窗的保存按钮、列表里的条目开关，点完都算一次编辑
        if (t.closest?.('#completion_prompt_manager_popup_entry_form_save, .prompt-manager-toggle-action')) schedule();
    };
    const onChange = (e) => {
        // 预设参数区（#openai_settings）里的任何 change 都算编辑；用 change 不用 input，避免打字时狂存
        if (e.target.closest?.('#openai_settings')) schedule();
    };

    document.addEventListener('click', onClick, true);
    document.addEventListener('change', onChange, true);

    return {
        schedule,
        destroy() {
            clearTimeout(timer);
            document.removeEventListener('click', onClick, true);
            document.removeEventListener('change', onChange, true);
        },
    };
}
