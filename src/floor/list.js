// 楼层管理器：窗口外壳 + 楼层列表页 + 魔法棒入口注入。
// 列表是 chat 数组的实时视图，本体不存数据；编辑页在 editor.js。
// 窗口是 body 级 overlay：ST 在 html 上监听 touchstart/mousedown 关抽屉，
// 窗口内全部交互必须 stopPropagation（红线，与编辑器全屏层同一先例）。
import { deleteSingleFloor, formatMessage, getChat, isGenerating, setFloorHidden, toast } from './st.js';
import { openFloorEditor } from './editor.js';

const PAGE_SIZE = 30;
const WAND_CONTAINER_ID = 'applecore_floor_wand';

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

const plainDiv = document.createElement('div');
/** 预览用纯文本：剥 <think> 思维块与 HTML 标签，折叠空白 */
export function plainText(mes) {
    const withoutThink = String(mes ?? '').replace(/<think>[\s\S]*?<\/think>/gi, ' ');
    plainDiv.innerHTML = withoutThink.replace(/<br\s*\/?>/gi, '\n');
    return (plainDiv.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function escapeHtml(text) {
    return text.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

/** 搜索命中片段：以命中点为中心截前后各 48 字，命中处 <mark> */
function searchSnippet(text, query) {
    const at = text.toLowerCase().indexOf(query.toLowerCase());
    if (at === -1) return escapeHtml(text.slice(0, 140));
    const start = Math.max(0, at - 48);
    const end = Math.min(text.length, at + query.length + 48);
    const before = (start > 0 ? '…' : '') + text.slice(start, at);
    const hit = text.slice(at, at + query.length);
    const after = text.slice(at + query.length, end) + (end < text.length ? '…' : '');
    return `${escapeHtml(before)}<mark>${escapeHtml(hit)}</mark>${escapeHtml(after)}`;
}

export function initFloorManager({ isEnabled }) {
    let win = null;
    let headEl = null;
    let listView = null;
    let editorView = null;
    let rowsBox = null;
    let countLabel = null;
    let searchInput = null;
    let pagerLabel = null;
    let destroyEditor = null;
    let pollTimer = 0;
    let disposed = false;

    const state = {
        page: 0,
        filter: 'all',
        query: '',
        sortDesc: true,
        expanded: new Set(),
        armedDelete: -1,
        armTimer: 0,
        highlight: -1,
    };

    /* ---------- 魔法棒入口 ---------- */

    function injectWandItem() {
        const menu = document.querySelector('#extensionsMenu');
        if (!menu || menu.querySelector(`#${WAND_CONTAINER_ID}`)) return true;
        const container = el('div', 'extension_container');
        container.id = WAND_CONTAINER_ID;
        const item = el('div', 'list-group-item flex-container flexGap5');
        const icon = el('i', 'fa-solid fa-layer-group extensionsMenuExtensionButton');
        const label = el('span', '', '楼层管理器');
        item.append(icon, label);
        item.addEventListener('click', () => openWindow());
        container.append(item);
        menu.append(container);
        return true;
    }

    function startWandPoll() {
        let tries = 0;
        const tick = () => {
            if (disposed || !isEnabled()) return;
            if (injectWandItem()) return;
            if (++tries < 40) pollTimer = setTimeout(tick, 500);
        };
        tick();
    }

    /* ---------- 窗口外壳 ---------- */

    function buildWindow() {
        win = el('div', 'applecore-floor-window');
        win.hidden = true;
        // 红线：窗口内交互不许冒泡到 html，否则 ST 会把背后的抽屉关掉
        for (const type of ['touchstart', 'touchend', 'pointerdown', 'mousedown', 'click']) {
            win.addEventListener(type, (event) => event.stopPropagation());
        }
        // 点窗口外的遮罩空白处关闭（编辑中不响应，先走编辑页的返回）
        win.addEventListener('click', (event) => {
            if (event.target === win && !destroyEditor) closeWindow();
        });
        // 悬浮窗：面板浮在遮罩上，不占满整页；顶部留高躲开被主题改过的顶栏
        const panel = el('div', 'acf-panel');

        headEl = el('div', 'acf-head');
        const head = headEl;
        const title = el('div', 'acf-title', '楼层管理器');
        countLabel = el('span', 'acf-count');
        title.append(countLabel);
        const closeBtn = el('button', 'acf-btn acf-close', '✕');
        closeBtn.type = 'button';
        closeBtn.addEventListener('click', closeWindow);
        head.append(title, closeBtn);

        listView = el('div', 'acf-list-view');
        const tools = el('div', 'acf-tools');
        searchInput = el('input', 'acf-search text_pole');
        searchInput.type = 'text';
        searchInput.placeholder = '输入楼层号跳转，或关键词搜索';
        let searchTimer = 0;
        searchInput.addEventListener('input', () => {
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => applyQuery(searchInput.value.trim()), 250);
        });
        searchInput.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') {
                clearTimeout(searchTimer);
                applyQuery(searchInput.value.trim());
            }
            if (event.key === 'Escape') searchInput.blur();
            event.stopPropagation();
        });
        const sortBtn = el('button', 'acf-btn acf-sort', '最新在前');
        sortBtn.type = 'button';
        sortBtn.addEventListener('click', () => {
            state.sortDesc = !state.sortDesc;
            sortBtn.textContent = state.sortDesc ? '最新在前' : '最早在前';
            state.page = 0;
            renderList();
        });
        tools.append(searchInput, sortBtn);

        const filters = el('div', 'acf-filters');
        for (const [key, label] of [['all', '全部'], ['char', '角色'], ['user', '用户'], ['hidden', '隐藏']]) {
            const chip = el('button', `acf-chip${state.filter === key ? ' acf-chip-on' : ''}`, label);
            chip.type = 'button';
            chip.dataset.filter = key;
            chip.addEventListener('click', () => {
                state.filter = key;
                state.page = 0;
                filters.querySelectorAll('.acf-chip').forEach((c) => c.classList.toggle('acf-chip-on', c.dataset.filter === key));
                renderList();
            });
            filters.append(chip);
        }

        rowsBox = el('div', 'acf-rows');

        const pager = el('div', 'acf-pager');
        const prevBtn = el('button', 'acf-btn', '‹ 上一页');
        prevBtn.type = 'button';
        prevBtn.addEventListener('click', () => { if (state.page > 0) { state.page--; renderList(); } });
        pagerLabel = el('span', 'acf-pager-label');
        const nextBtn = el('button', 'acf-btn', '下一页 ›');
        nextBtn.type = 'button';
        nextBtn.addEventListener('click', () => { state.page++; renderList(); });
        pager.append(prevBtn, pagerLabel, nextBtn);

        listView.append(tools, filters, rowsBox, pager);
        editorView = el('div', 'acf-editor-view');
        editorView.hidden = true;
        panel.append(head, listView, editorView);
        win.append(panel);
        document.body.append(win);
    }

    function openWindow() {
        if (!win) buildWindow();
        closeEditor();
        state.expanded.clear();
        state.armedDelete = -1;
        renderList();
        win.hidden = false;
    }

    function closeWindow() {
        closeEditor();
        if (win) win.hidden = true;
    }

    function closeEditor() {
        if (destroyEditor) {
            destroyEditor();
            destroyEditor = null;
        }
        if (editorView) editorView.hidden = true;
        if (listView) listView.hidden = false;
        if (headEl) headEl.hidden = false;
    }

    function openEditor(index) {
        if (!win) buildWindow();
        listView.hidden = true;
        editorView.hidden = false;
        // 编辑页整行窗口标题头都藏掉：它带的叉号在编辑页多余（上一轮反馈），
        // 留着还会把编辑页标题顶到和列表页不同的高度。编辑头与列表头同规格，
        // 藏掉后两页标题严丝合缝同高。
        if (headEl) headEl.hidden = true;
        destroyEditor = openFloorEditor(editorView, {
            index,
            onExit: () => {
                closeEditor();
                renderList();
            },
        });
    }

    /* ---------- 列表 ---------- */

    function filteredIndices(chat) {
        let indices = chat.map((_, i) => i);
        if (state.filter === 'char') indices = indices.filter((i) => !chat[i].is_user);
        else if (state.filter === 'user') indices = indices.filter((i) => chat[i].is_user);
        else if (state.filter === 'hidden') indices = indices.filter((i) => chat[i].is_system);
        const query = state.query;
        if (query && !/^\d+$/.test(query)) {
            const lower = query.toLowerCase();
            indices = indices.filter((i) => plainText(chat[i].mes).toLowerCase().includes(lower));
        }
        if (state.sortDesc) indices.reverse();
        return indices;
    }

    function applyQuery(query) {
        state.query = query;
        state.page = 0;
        state.highlight = -1;
        if (/^\d+$/.test(query)) {
            // 纯数字 = 跳转：切回无搜索状态，定位到该层所在页并高亮
            const chat = getChat();
            const target = Number(query);
            state.query = '';
            if (chat && chat[target]) {
                const indices = filteredIndices(chat);
                const at = indices.indexOf(target);
                if (at !== -1) {
                    state.page = Math.floor(at / PAGE_SIZE);
                    state.highlight = target;
                }
            }
        }
        renderList();
        if (state.highlight !== -1) {
            rowsBox?.querySelector('.acf-row-flash')?.scrollIntoView({ block: 'center' });
        }
    }

    function renderList() {
        if (!rowsBox) return;
        const chat = getChat();
        if (!chat) {
            countLabel.textContent = '';
            rowsBox.innerHTML = '';
            rowsBox.append(el('div', 'acf-empty', '拿不到当前聊天'));
            pagerLabel.textContent = '';
            return;
        }
        countLabel.textContent = `共 ${chat.length} 层`;
        const indices = filteredIndices(chat);
        const pages = Math.max(1, Math.ceil(indices.length / PAGE_SIZE));
        state.page = Math.min(state.page, pages - 1);
        const slice = indices.slice(state.page * PAGE_SIZE, (state.page + 1) * PAGE_SIZE);
        pagerLabel.textContent = `第 ${state.page + 1} / ${pages} 页`;

        rowsBox.innerHTML = '';
        if (!slice.length) {
            rowsBox.append(el('div', 'acf-empty', chat.length ? '没有符合条件的楼层' : '这个聊天还没有楼层'));
            return;
        }
        for (const index of slice) rowsBox.append(buildRow(chat, index));
        rowsBox.scrollTop = 0;
    }

    function buildRow(chat, index) {
        const message = chat[index];
        const row = el('div', `acf-row${state.highlight === index ? ' acf-row-flash' : ''}`);

        const head = el('div', 'acf-row-head');
        head.append(el('span', 'acf-floor', `#${index}`));
        head.append(el('span', 'acf-name', message.name ?? ''));
        head.append(el('span', `acf-tag ${message.is_user ? 'acf-tag-user' : 'acf-tag-char'}`, message.is_user ? 'User' : 'Char'));
        if (message.is_system) {
            const ghost = el('i', 'fa-solid fa-ghost acf-ghost');
            ghost.title = '已隐藏（不参与上下文）';
            head.append(ghost);
        }
        const actions = el('span', 'acf-actions');
        const editBtn = iconBtn('fa-solid fa-pen', '编辑这一层', (event) => {
            event.stopPropagation();
            openEditor(index);
        });
        const hideBtn = iconBtn(message.is_system ? 'fa-solid fa-eye-slash' : 'fa-solid fa-eye', message.is_system ? '显示这一层' : '隐藏这一层', async (event) => {
            event.stopPropagation();
            if (isGenerating()) { toast('warning', '正在生成中，等生成结束再操作'); return; }
            // 静默切换：图标与幽灵标自己会变，不弹通知（用户嫌烦）；只在真失败时出声
            if (!await setFloorHidden(index, !message.is_system)) {
                toast('error', '隐藏/显示失败');
            }
            renderList();
        });
        const delBtn = iconBtn('fa-solid fa-trash', '只删除这一层', async (event) => {
            event.stopPropagation();
            if (state.armedDelete !== index) {
                state.armedDelete = index;
                delBtn.classList.add('acf-armed');
                delBtn.title = `再点一次：只删除第 ${index} 层`;
                clearTimeout(state.armTimer);
                state.armTimer = setTimeout(() => {
                    state.armedDelete = -1;
                    delBtn.classList.remove('acf-armed');
                    delBtn.title = '只删除这一层';
                }, 2500);
                return;
            }
            clearTimeout(state.armTimer);
            state.armedDelete = -1;
            if (isGenerating()) { toast('warning', '正在生成中，等生成结束再删除'); renderList(); return; }
            const lengthBefore = getChat()?.length ?? 0;
            await deleteSingleFloor(index);
            const lengthAfter = getChat()?.length ?? 0;
            if (lengthAfter === lengthBefore - 1) {
                toast('success', `第 ${index} 层已删除`);
                state.expanded.clear();
            } else {
                toast('error', '删除没有生效');
            }
            renderList();
        });
        actions.append(editBtn, hideBtn, delBtn);
        head.append(actions);

        const text = plainText(message.mes);
        const preview = el('div', 'acf-preview');
        if (state.query && !/^\d+$/.test(state.query)) preview.innerHTML = searchSnippet(text, state.query);
        else preview.textContent = text.slice(0, 140) || '（空）';

        const full = el('div', 'acf-full');
        full.hidden = !state.expanded.has(index);
        if (!full.hidden) full.innerHTML = formatMessage(message.mes ?? '', message, index);

        head.addEventListener('click', () => toggleExpand(index, full, message));
        preview.addEventListener('click', () => toggleExpand(index, full, message));
        row.append(head, preview, full);
        return row;
    }

    function toggleExpand(index, full, message) {
        if (state.expanded.has(index)) {
            state.expanded.delete(index);
            full.hidden = true;
            return;
        }
        state.expanded.add(index);
        if (!full.innerHTML) full.innerHTML = formatMessage(message.mes ?? '', message, index);
        full.hidden = false;
    }

    function iconBtn(iconClass, title, onClick) {
        const btn = el('button', 'acf-icon-btn');
        btn.type = 'button';
        btn.title = title;
        btn.append(el('i', iconClass));
        btn.addEventListener('click', onClick);
        return btn;
    }

    /* ---------- 生命周期 ---------- */

    startWandPoll();

    return () => {
        disposed = true;
        clearTimeout(pollTimer);
        clearTimeout(state.armTimer);
        closeEditor();
        win?.remove();
        win = null;
        document.querySelector(`#${WAND_CONTAINER_ID}`)?.remove();
    };
}
