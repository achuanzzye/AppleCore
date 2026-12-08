// 楼层管理器：整层编辑页。正文编辑器是 AppleCore 的 CodeMirror（宏高亮；
// 加载失败时退回原生 textarea 照常可用）。查找替换用编辑器工具条自带的
// 查找替换面板，不另设替换条。点「保存」才走 st.js 的保存协议落盘。
import { mountEditor } from '../editor/mount.js';
import { getChat, getChatId, isGenerating, saveFloorText, toast } from './st.js';

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

/**
 * @param {HTMLElement} container 窗口主体区（编辑页独占填充）
 * @param {{ index: number, onExit: (saved: boolean) => void }} options
 * @returns {() => void} destroy
 */
export function openFloorEditor(container, { index, onExit }) {
    const chat = getChat();
    const message = chat?.[index];
    if (!message) {
        toast('error', '这一层已经不存在了');
        onExit(false);
        return () => {};
    }
    const original = message.mes ?? '';
    const chatIdAtOpen = getChatId();
    let handle = null;
    let disposed = false;
    let backArmed = false;
    let backArmTimer = 0;

    container.innerHTML = '';
    container.classList.add('applecore-floor-editing');

    const head = el('div', 'acf-edit-head');
    const backBtn = el('button', 'acf-btn acf-back', '‹ 返回');
    backBtn.type = 'button';
    const title = el('div', 'acf-edit-title', `编辑第 ${index} 层 · ${message.name ?? ''}`);
    const saveBtn = el('button', 'acf-btn acf-save', '保存');
    saveBtn.type = 'button';
    head.append(backBtn, title, saveBtn);

    const textarea = el('textarea', 'acf-textarea text_pole');
    textarea.value = original;
    textarea.placeholder = '这一层的内容…';

    container.append(head, textarea);

    const getDraft = () => handle?.getValue() ?? textarea.value;
    const isDirty = () => getDraft() !== original;

    mountEditor(textarea, { language: 'macro', sync: 'silent' }).then((mounted) => {
        if (disposed) {
            mounted?.destroy();
            return;
        }
        handle = mounted;
    }).catch(() => { /* CM 加载失败：原生 textarea 照常可用 */ });

    saveBtn.addEventListener('click', async () => {
        if (isGenerating()) {
            toast('warning', '正在生成中，等生成结束再保存');
            return;
        }
        saveBtn.disabled = true;
        const result = await saveFloorText(index, getDraft(), original, chatIdAtOpen);
        saveBtn.disabled = false;
        if (result.ok) {
            toast('success', `第 ${index} 层已保存`);
            onExit(true);
        } else {
            toast('error', result.reason ?? '保存失败');
        }
    });

    backBtn.addEventListener('click', () => {
        if (isDirty() && !backArmed) {
            backArmed = true;
            backBtn.textContent = '放弃修改？再点一次';
            backBtn.classList.add('acf-armed');
            clearTimeout(backArmTimer);
            backArmTimer = setTimeout(() => {
                backArmed = false;
                backBtn.textContent = '‹ 返回';
                backBtn.classList.remove('acf-armed');
            }, 2500);
            return;
        }
        onExit(false);
    });

    return () => {
        disposed = true;
        clearTimeout(backArmTimer);
        handle?.destroy();
        handle = null;
        container.classList.remove('applecore-floor-editing');
        container.innerHTML = '';
    };
}
