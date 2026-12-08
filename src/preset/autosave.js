// 预设自动保存：ST 本身不会自动保存预设改动（改完条目/参数切换预设就丢），
// 这里在编辑动作后防抖 1 秒，替用户点一次「更新预设」。
//
// 保存路径（按优先级）：
//   1. 点 #update_oai_preset（ST 原生的更新当前预设按钮，走它自己的落盘逻辑）；
//   2. 按钮不存在时，尝试 getContext() 暴露的预设保存能力；都没有就放弃并打警告。
// 注意：若 ST 对「更新」弹覆盖确认框，那是 ST 的原生行为，我们不补丁弹窗——README 里有说明。
// 生成中不保存：跳过并在 3 秒后重试一次，避免和生成抢设置。

import { isGenerating } from './st.js';

const SAVE_BUTTON_ID = 'update_oai_preset';

export function saveCurrentPresetNow() {
    // 唯一可靠的存档入口就是原生「更新预设」按钮：它的处理函数用 oai_settings 的
    // 当前名调 saveOpenAIPreset（triggerUi=false，不触发 change、不重渲染），
    // 存的是完整活设置（含 extensions），并同步更新 ST 内存里的预设数组。
    // 两个旧毛病都出在这一步的门槛上：
    //   1. 旧实现要求按钮「可见」（offsetParent 非 null）才肯点——TT 里按钮可能
    //      位于收起的区域，检查不过就整次保存被跳过。程序化 click 对不可见按钮
    //      一样有效，现在只要求按钮存在且未禁用。
    //   2. 旧兜底走 getPresetManager('openai').savePreset(name)——查 ST 源码确认：
    //      PresetManager.getPresetSettings 根本没有 openai 分支（会返回 {}），
    //      且 savePreset 存完还会给 select 触发一次 change。那条路对 Chat Completion
    //      预设是错的（轻则存空、重则假装切换预设），已删除，绝不能恢复。
    const btn = document.getElementById(SAVE_BUTTON_ID);
    if (btn && !btn.disabled) {
        btn.click();
        return true;
    }
    console.warn('[AppleCore] 自动保存：找不到 #update_oai_preset 按钮，已跳过。');
    return false;
}

/**
 * 绑定自动保存的触发点。opts: { isEnabled: () => bool }
 * 返回 { schedule, flush, cancelPending, destroy }。
 *
 * 脏标记门控（实测修的）：以前任何路径喊一声 schedule()，1 秒后就点更新按钮。
 * 切换预设的 select 偏偏也在 #openai_settings 里面，它的 change 被误判成「编辑」，
 * 于是切换约 1 秒后列表被保存动作又重渲染了一次（刷新两次）。现在：
 *   - schedule() 只由真正的用户编辑调用，置 dirty 并防抖 1 秒；run() 没脏数据直接返回；
 *   - flush() 把待保存改动立刻存掉。触发点有两个，层层兜底：
 *       a. 用户手指按到预设 select 的 pointerdown/touchstart（捕获阶段）——这时切换
 *          还没开始，oai_settings 铁定还是旧预设，是最稳的存档点；
 *       b. select 的 change 捕获阶段——赶在 ST 自己的 change 处理加载新预设之前。
 *     只靠 (b) 时实测出过事：新建分组后立刻切换，回来分组没存上（删除分组那次间隔久、
 *     1 秒防抖先跑完才显得正常）。TT 的切换时序和原版 ST 不完全一致，change 捕获
 *     阶段 flush 扑空的原因没法在源码层完全确认，所以改用 (a) 在切换意图出现时就存。
 *   - cancelPending() 供切换后的重装饰路径调用，清掉残留的待保存，
 *     保证切换之后绝不会再冒出一次保存→重渲染。
 */
export function initAutosave({ isEnabled }) {
    let timer = null;
    let retried = false;
    let dirty = false;

    let genDefers = 0; // 因「生成中」推迟的次数；见 run() 里的上限逻辑
    let warnedStuck = false; // 「生成中标记疑似卡住」的提示每会话只弹一次

    const run = (force = false) => {
        timer = null;
        if (!dirty) return;
        if (!isEnabled()) { dirty = false; return; }
        if (!force && isGenerating()) {
            // 生成中先推迟，但设上限：推迟满 2 次（约 6 秒）还显示在生成，就当标记
            // 卡住了照常存，并弹一次提示让用户能看见这条诊断——旧版本在这里无限
            // 静默推迟/丢弃，是「等多久自动保存都不生效」的最可能机制。真生成时
            // 点一次更新预设也无害（和用户手动点的是同一个按钮）。
            genDefers += 1;
            if (genDefers <= 2) { timer = setTimeout(() => run(), 3000); return; }
            if (!warnedStuck) {
                warnedStuck = true;
                try { window.toastr?.warning('自动保存：生成状态标记长时间未解除，已照常保存一次。若常出现请告诉开发者。', 'AppleCore'); } catch { /* ignore */ }
            }
        }
        genDefers = 0;
        retried = false;
        if (saveCurrentPresetNow()) dirty = false; // 存失败就留着脏标记，等下一次 schedule/flush 再试
    };

    const schedule = () => {
        if (!isEnabled()) return;
        dirty = true;
        retried = false;
        clearTimeout(timer);
        timer = setTimeout(run, 1000);
    };

    /** 立刻保存（切换预设前冲掉旧预设的待保存改动）；没脏数据就什么都不做。
     *  切换路径强制存（force）：哪怕正生成也要存——不存就是丢改动，比生成中点一次
     *  更新按钮的代价大得多；且 flush 之后紧跟着 cancelPending 会清脏标记，
     *  推迟在这里等于直接丢弃。 */
    const flush = () => {
        if (!dirty) return;
        clearTimeout(timer);
        timer = null;
        run(true);
    };

    /** 丢弃待保存（切换预设后的重装饰路径专用）：清计时器和脏标记，不保存。 */
    const cancelPending = () => {
        clearTimeout(timer);
        timer = null;
        dirty = false;
        retried = false;
    };

    const onClick = (e) => {
        const t = e.target;
        // 条目编辑弹窗的保存按钮、列表里的条目开关，点完都算一次编辑
        if (t.closest?.('#completion_prompt_manager_popup_entry_form_save, .prompt-manager-toggle-action')) schedule();
    };
    const onChange = (e) => {
        // 切换预设的 select 也在 #openai_settings 里，但它不是编辑，绝不能 schedule（见文件头注释）
        if (e.target.id === 'settings_preset_openai') return;
        // 预设参数区（#openai_settings）里的任何 change 都算编辑；用 change 不用 input，避免打字时狂存
        if (e.target.closest?.('#openai_settings')) schedule();
    };
    const onPresetSwitchCapture = (e) => {
        // 捕获阶段（document 上）先于 ST 挂在 select 自身的 change 处理：先存旧预设，再放行切换
        if (e.target.id === 'settings_preset_openai') flush();
    };
    const onPresetSelectPress = (e) => {
        // 手指按到预设 select = 切换意图出现。此刻切换 machinery 还没动，
        // oai_settings 还是旧预设，先把待保存改动存掉（见文件头 (a)）。
        if (e.target.id === 'settings_preset_openai') flush();
    };

    document.addEventListener('click', onClick, true);
    document.addEventListener('change', onChange, true);
    document.addEventListener('change', onPresetSwitchCapture, true);
    document.addEventListener('pointerdown', onPresetSelectPress, true);
    document.addEventListener('touchstart', onPresetSelectPress, true);

    return {
        schedule,
        flush,
        cancelPending,
        destroy() {
            clearTimeout(timer);
            dirty = false;
            document.removeEventListener('click', onClick, true);
            document.removeEventListener('change', onChange, true);
            document.removeEventListener('change', onPresetSwitchCapture, true);
            document.removeEventListener('pointerdown', onPresetSelectPress, true);
            document.removeEventListener('touchstart', onPresetSelectPress, true);
        },
    };
}
