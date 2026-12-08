// 楼层管理器：整层编辑页。顶部查找替换工具区 + 正文编辑器（AppleCore 的
// CodeMirror，宏高亮；加载失败时退回原生 textarea 照常可用）。
// 查找替换只改草稿，点「保存」才走 st.js 的保存协议落盘。
import { mountEditor } from '../editor/mount.js';
import { getChat, getChatId, isGenerating, saveFloorText, toast } from './st.js';

/** 柏宝砚同款替换引擎：非正则 split/join 计数；正则支持 /pattern/flags 字面量与 $1 捕获组 */
export function applyReplace(text, find, replacement, isRegex) {
    if (!find) throw new Error('查找内容不能为空');
    if (!isRegex) {
        const parts = text.split(find);
        return { text: parts.join(replacement), count: parts.length - 1 };
    }
    let pattern = find;
    let flags = 'g';
    const literal = /^\/(.*)\/([a-z]*)$/s.exec(find);
    if (literal) {
        pattern = literal[1];
        flags = literal[2].includes('g') ? literal[2] : `${literal[2]}g`;
    }
    const re = new RegExp(pattern, flags);
    const count = (text.match(re) || []).length;
    return { text: text.replace(re, replacement), count };
}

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

    const replaceBar = el('div', 'acf-replace');
    const findInput = el('input', 'acf-replace-find');
    findInput.type = 'text';
    findInput.placeholder = '查找（正则支持 /pattern/gi）';
    const replaceInput = el('input', 'acf-replace-with');
    replaceInput.type = 'text';
    replaceInput.placeholder = '替换为（留空即删除）';
    const regexLabel = el('label', 'acf-replace-regex');
    const regexBox = el('input');
    regexBox.type = 'checkbox';
    regexLabel.append(regexBox, document.createTextNode('正则'));
    const replaceBtn = el('button', 'acf-btn acf-replace-go', '替换');
    replaceBtn.type = 'button';
    replaceBar.append(findInput, replaceInput, regexLabel, replaceBtn);

    const textarea = el('textarea', 'acf-textarea');
    textarea.value = original;
    textarea.placeholder = '这一层的内容…';

    container.append(head, replaceBar, textarea);

    const getDraft = () => handle?.getValue() ?? textarea.value;
    const isDirty = () => getDraft() !== original;

    mountEditor(textarea, { language: 'macro', sync: 'silent' }).then((mounted) => {
        if (disposed) {
            mounted?.destroy();
            return;
        }
        handle = mounted;
    }).catch(() => { /* CM 加载失败：原生 textarea 照常可用 */ });

    replaceBtn.addEventListener('click', () => {
        let result;
        try {
            result = applyReplace(getDraft(), findInput.value, replaceInput.value, regexBox.checked);
        } catch (error) {
            toast('error', String(error?.message ?? error));
            return;
        }
        if (result.count === 0) {
            toast('info', '当前楼层没有匹配内容');
            return;
        }
        if (result.text === getDraft()) {
            toast('info', '替换后内容没有变化');
            return;
        }
        textarea.value = result.text;
        handle?.syncFromSource();
        toast('success', `已替换 ${result.count} 处（未保存）`);
    });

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
