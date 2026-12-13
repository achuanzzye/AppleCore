// 编辑器挂载层：把一个原生 textarea 升级为 AppleCore 编辑器（CodeMirror 6）。
// 契约照 TauriTavern：隐藏原 textarea、编辑器占据原框的位置与尺寸、内容经
// flush 写回 textarea，酒馆自己的保存/计数逻辑无感。写回分两档：静默（只改
// value）和带事件（派发 input），由各挂载点按酒馆的监听方式选（见 sites.js）。
// 某框旁边已有 TT 的编辑器（.tt-codemirror-editor）时一律跳过，绝不双挂。
let bundlePromise = null;
function loadBundle() {
    bundlePromise ??= import('../../lib/cm-editor.js');
    return bundlePromise;
}

// 平台隔离策略与 TT 一致：WebKit 宿主（iOS/macOS）放页面里（shadow DOM 有选区
// bug），Chromium 宿主（Windows/Android）放 shadow root（避免页面 :has() 规则
// 在每次按键时重算）。
function isolatesEditor() {
    const ua = navigator.userAgent || '';
    const webkit = /AppleWebKit/.test(ua) && !/Chrome\/|Chromium\/|Edg\/|OPR\/|SamsungBrowser\//.test(ua);
    return !webkit;
}

const PHRASES = {
    Undo: '撤销', Redo: '重做', 'Copy all': '复制全部', 'Editor tools': '编辑器工具',
    'Find and replace': '查找和替换', Find: '查找', Replace: '替换',
    Next: '下一个', Previous: '上一个', All: '全部',
    'Case sensitive': '区分大小写', 'Regular expression': '正则表达式', 'Whole word': '全词匹配',
    'Replace all': '全部替换', Close: '关闭', 'Toggle replace': '展开替换',
    'No matches': '没有匹配', 'Invalid regular expression': '正则表达式无效', Fullscreen: '全屏',
    'current match': '当前匹配', 'on line': '行',
    'replaced match on line $': '已替换第 $ 行的匹配', 'replaced $ matches': '已替换 $ 处匹配',
};

function getEditorName(source) {
    if (source.id) {
        const label = document.querySelector(`label[for="${CSS.escape(source.id)}"]`);
        const text = label?.textContent?.trim();
        if (text) return text;
    }
    return source.getAttribute('aria-label')
        || source.placeholder?.split('\n')[0]
        || source.name
        || '编辑器';
}

async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
        window.toastr?.info('已复制', '', { timeOut: 1500 });
    } catch (error) {
        window.toastr?.error(String(error), '复制失败');
    }
}

/** @type {Map<HTMLTextAreaElement, object>} */
const mounted = new Map();

export function getHandle(source) {
    return mounted.get(source) ?? null;
}

export function allHandles() {
    return [...mounted.values()];
}

/**
 * @param {HTMLTextAreaElement} source
 * @param {{ language?: string|null, format?: {label:string, run:(text:string)=>string}|null,
 *           sync?: 'silent'|'input', inputDelay?: number, minHeight?: string,
 *           onChange?: () => void }} [options]
 * @returns {Promise<object|null>} handle 或 null（已挂载/TT 已挂载/元素已失效）
 */
export async function mountEditor(source, { language = null, format = null, sync = 'silent', inputDelay = 250, minHeight = null, onChange = null } = {}) {
    if (!(source instanceof HTMLTextAreaElement)) return null;
    if (mounted.has(source)) return mounted.get(source);
    // TT 的编辑器在场就让路（用户还没关 TT 编辑器时不双挂）
    if (source.nextElementSibling?.classList?.contains('tt-codemirror-editor')) return null;

    const { createCodeMirrorView } = await loadBundle();
    if (!source.isConnected || mounted.has(source)) return mounted.get(source) ?? null;
    if (source.nextElementSibling?.classList?.contains('tt-codemirror-editor')) return null;

    const sourceDisplay = source.style.display;
    const focused = document.activeElement === source;
    const [anchor, head] = source.selectionDirection === 'backward'
        ? [source.selectionEnd, source.selectionStart]
        : [source.selectionStart, source.selectionEnd];

    // 与 TT 相同：量尺寸前先把源框移出布局流的自动高度计算（field-sizing 的框除外）
    const sourceContentVisibility = source.style.contentVisibility;
    source.style.contentVisibility = 'hidden';
    const sourceStyle = getComputedStyle(source);
    if (sourceStyle.getPropertyValue('field-sizing') === 'content') source.style.contentVisibility = sourceContentVisibility;
    const wrapper = document.createElement('div');
    wrapper.className = 'applecore-cm-editor';
    wrapper.style.flex = sourceStyle.flex;
    // minHeight 覆盖：源框太矮的挂载点（酒馆助手三行框）把编辑器撑高；
    // 源框本身高的（放大弹窗）不受影响，height 仍按源框量
    wrapper.style.minHeight = minHeight ?? sourceStyle.minHeight;
    wrapper.style.font = sourceStyle.font;
    wrapper.style.textAlign = sourceStyle.textAlign;
    wrapper.style.backgroundColor = sourceStyle.backgroundColor;
    wrapper.style.borderRadius = sourceStyle.borderRadius;
    wrapper.style.width = '100%';
    wrapper.style.height = `${source.offsetHeight}px`;
    wrapper.style.overflow = 'hidden';

    let inputTimer = 0;
    const editor = createCodeMirrorView(wrapper, {
        isolated: isolatesEditor(),
        doc: source.value,
        readOnly: source.disabled || source.readOnly,
        ariaLabel: getEditorName(source),
        describedBy: source.ariaDescribedByElements ?? null,
        placeholder: source.placeholder,
        selection: focused ? { anchor, head } : undefined,
        resize: sourceStyle.resize,
        format,
        language,
        phrases: PHRASES,
        onCopy: copyText,
        onFullscreen: () => openEditorFullscreen(source),
        onChange() {
            // 每次编辑先静默同步 value（任何时刻读 textarea 都是新值），
            // 需要事件的挂载点再防抖派发 input，模拟真人打字。
            if (source.value !== editor.getValue()) source.value = editor.getValue();
            if (sync === 'input') {
                clearTimeout(inputTimer);
                inputTimer = setTimeout(() => source.dispatchEvent(new Event('input', { bubbles: true })), inputDelay);
            }
            onChange?.();
        },
    });

    const handle = {
        source,
        wrapper,
        getValue: () => editor.getValue(),
        focus: () => editor.focus(),
        requestMeasure: () => editor.requestMeasure(),
        /** 编辑器当前是否持有焦点（焦点在工具条/查找面板也算） */
        hasFocus: () => wrapper.contains(document.activeElement) || wrapper.shadowRoot?.activeElement != null,
        /** 把编辑器内容写回 textarea；input/change 按需派发，模拟原生框的行为 */
        flush({ input = false, change = false } = {}) {
            const value = editor.getValue();
            const changed = source.value !== value;
            if (changed) source.value = value;
            if (changed && input) source.dispatchEvent(new Event('input', { bubbles: true }));
            if (changed && change) source.dispatchEvent(new Event('change', { bubbles: true }));
            return changed;
        },
        /** 酒馆从外部改了 textarea 的值（切角色/切预设等）时，把编辑器重置过去 */
        syncFromSource() {
            if (editor.getValue() !== source.value) editor.reset(source.value, source.disabled || source.readOnly);
            else editor.setReadOnly(source.disabled || source.readOnly);
        },
        destroy() {
            mounted.delete(source);
            clearTimeout(inputTimer);
            editor.destroy();
            wrapper.remove();
            source.style.display = sourceDisplay;
            source.style.contentVisibility = sourceContentVisibility;
        },
    };

    mounted.set(source, handle);
    source.insertAdjacentElement('afterend', wrapper);
    source.style.display = 'none';
    source.style.contentVisibility = sourceContentVisibility;
    if (focused) editor.focus();
    return handle;
}

/**
 * 把已挂载的编辑器搬进全屏浮层编辑（替代酒馆原生的放大弹窗，它打开的是被
 * 隐藏的原 textarea）。关闭时原样搬回。
 * 浮层本身是原生 <dialog> + showModal()：正则编辑窗也是原生 dialog
 * （浏览器顶层），普通 div 再大的 z-index 都盖不过它；后开的 dialog
 * 才能盖在它上面。抽屉里的编辑器本来就能盖，改成 dialog 之后照样盖得住。
 * @param {HTMLTextAreaElement} source
 * @returns {boolean} 是否打开了全屏
 */
export function openEditorFullscreen(source) {
    const handle = mounted.get(source);
    if (!handle) return false;
    if (document.querySelector('.applecore-cm-fullscreen')) return true;

    const { width, height, flex } = handle.wrapper.style;
    const overlay = document.createElement('dialog');
    overlay.className = 'applecore-cm-fullscreen';
    // 浮层是 body 级 UI：拦下指针事件，免得酒馆的抽屉自动关闭把背后的抽屉关掉。
    // touchmove 也要拦：酒馆助手弹窗的 body-scroll-lock 在 document 上
    // preventDefault 所有 touchmove，它靠弹窗内的 touchstart 记起始位置判断
    // 能不能滚；全屏的 touchstart 被我们拦下后它判断失灵，会把编辑器滚动
    // 一起锁死（2026-12-13 实测全屏划不动）。拦在浮层上它就看不见，
    // 编辑器自己的滚动照常。
    for (const type of ['touchstart', 'touchmove', 'touchend', 'pointerdown', 'mousedown', 'click']) {
        overlay.addEventListener(type, event => event.stopPropagation());
    }
    const bar = document.createElement('div');
    bar.className = 'applecore-cm-fullscreen-bar';
    const title = document.createElement('span');
    title.textContent = getEditorName(source);
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'applecore-cm-fullscreen-close';
    closeBtn.textContent = '✕';
    closeBtn.setAttribute('aria-label', '关闭');
    bar.append(title, closeBtn);
    const body = document.createElement('div');
    body.className = 'applecore-cm-fullscreen-body';
    overlay.append(bar, body);
    document.body.append(overlay);
    try {
        overlay.showModal();
    } catch {
        // 极旧环境没有 showModal：退回普通浮层（至少抽屉里的全屏还能用）
        overlay.style.display = 'flex';
    }
    body.append(handle.wrapper);
    handle.wrapper.style.width = '100%';
    handle.wrapper.style.height = '100%';
    handle.wrapper.style.flex = '1';
    handle.requestMeasure();
    handle.focus();

    let closed = false;
    const close = () => {
        if (closed) return;
        closed = true;
        document.removeEventListener('keydown', onKey, true);
        Object.assign(handle.wrapper.style, { width, height, flex });
        if (source.isConnected) {
            source.insertAdjacentElement('afterend', handle.wrapper);
            handle.requestMeasure();
        } else {
            handle.destroy();
        }
        if (overlay.open) { try { overlay.close(); } catch { /* ignore */ } }
        overlay.remove();
    };
    const onKey = event => { if (event.key === 'Escape') { event.stopPropagation(); close(); } };
    document.addEventListener('keydown', onKey, true);
    // 原生 dialog 的 Escape 会先发 cancel 再关：接住它走同一套搬回逻辑，
    // 别让 dialog 自己关了、编辑器还留在浮层里。
    overlay.addEventListener('cancel', event => { event.preventDefault(); close(); });
    overlay.addEventListener('close', () => close());
    closeBtn.addEventListener('click', close);
    return true;
}
