// 世界书界面（重写版）：不再装饰原生条目列表——装饰层在 TT 里和原生
// 懒建表单互相打架（v1-v6 的卡死/折叠失效都源于此）。改为 st-mate 的路子：
// 在原生弹窗里藏起原生条目列表，自己按图渲染卡片 + 编辑器，数据直接走
// loadWorldInfo/saveWorldInfo（与「世界书管理」同一条原生通道）。
// 顶部面板（当前对话/全部/导入/新建/重命名/全局 chips/选书框）也是自绘的，
// 原生顶部两行工具条与 #wiTopBlock 一并隐藏；书的增删改都走原生数据通道
// （saveWorldInfo / 删除接口 / updateWorldInfoList 刷注册表）。
// 条目对象从 loadWorldInfo 拿到后就地改字段再整本保存，未知字段原样保留，不丢数据。

import { getCtx, loadChatOverrides, saveChatOverrides } from '../wb/st.js';
import { mountEditor } from '../editor/mount.js';
import { escapeHtml as esc } from '../core/util.js';

const POSITIONS = [
    [0, '↑ 角色设定前', '↑Char'], [1, '↓ 角色设定后', '↓Char'],
    [2, '↑ 示例消息前', '↑EM'], [3, '↓ 示例消息后', '↓EM'],
    [4, '@D 深度', ''], [5, '↑ 作者注释前', '↑AN'], [6, '↓ 作者注释后', '↓AN'],
    [7, 'Outlet', 'Outlet'],
];
const ROLES = [[0, '系统', 'SYS'], [1, '用户', 'USR'], [2, '助手', 'AI']];
const LOGICS = [[0, '与任意'], [1, '非所有'], [2, '非任意'], [3, '与所有']];
const TRIGGERS = [['normal', '普通'], ['continue', '续写'], ['impersonate', '冒充'], ['swipe', '滑动'], ['regenerate', '重新生成'], ['quiet', '安静']];
const STATES = {
    constant: { label: '一直生效', dot: 'is-constant' },
    normal: { label: '提到词触发', dot: 'is-normal' },
    vectorized: { label: '向量触发', dot: 'is-vectorized' },
};

function defaultEntry(uid) {
    return {
        uid, key: [], keysecondary: [], comment: '', content: '',
        constant: false, vectorized: false, selective: true, selectiveLogic: 0,
        addMemo: false, order: 100, position: 0, disable: false, ignoreBudget: false,
        excludeRecursion: false, preventRecursion: false,
        matchPersonaDescription: false, matchCharacterDescription: false,
        matchCharacterPersonality: false, matchCharacterDepthPrompt: false,
        matchScenario: false, matchCreatorNotes: false,
        delayUntilRecursion: 0, probability: 100, useProbability: true, depth: 4,
        outletName: '', group: '', groupOverride: false, groupWeight: 100,
        scanDepth: null, caseSensitive: null, matchWholeWords: null, useGroupScoring: null,
        automationId: '', role: 0, sticky: null, cooldown: null, delay: null,
        characterFilter: { isExclude: false, names: [], tags: [] }, triggers: [],
    };
}

const splitKeys = (s) => String(s ?? '').split(/[,，]/).map(x => x.trim()).filter(Boolean);
const stateOf = (entry) => entry.constant ? 'constant' : entry.vectorized ? 'vectorized' : 'normal';

function badgeText(entry) {
    if (Number(entry.position) === 4) {
        const role = ROLES.find(r => r[0] === Number(entry.role ?? 0))?.[2] ?? 'SYS';
        return `@D${entry.depth ?? 4} ${role}`;
    }
    return POSITIONS.find(p => p[0] === Number(entry.position))?.[2] ?? '';
}

export function initWorldbookUi({ isEnabled }) {
    const ctx0 = getCtx();
    let destroyed = false;
    let container = null;
    let bookName = '';
    let bookData = null;
    let expandedUid = null;
    let cm = null; // 当前展开条目的 CodeMirror 句柄
    let searchText = '';
    let sortMode = 'order';
    let saveTimer = null;
    let selfSaveAt = 0;
    let pollTimer = null;
    let mountTimer = null;
    let dirty = false; // 面板关着时数据被外部改过（WORLDINFO_UPDATED 到达时面板是关的），下次打开再重载

    // TT 里这个 select 的 value 不是书名（旧版预览一直读不到就是栽在这），
    // 选中项的显示文本才是书名，两边都通用；占位项（--- 选择以编辑 ---）不算书
    const isPlaceholder = (text) => !text || text.startsWith('---');
    const selectedBook = () => {
        const sel = document.querySelector('#world_editor_select');
        if (!sel) return '';
        const text = sel.options?.[sel.selectedIndex]?.text?.trim();
        return isPlaceholder(text) ? '' : text;
    };

    // 原生选书框不是当前书的权威来源：switchBook 从不回写它，它永远停在
    // ST 原生编辑器最后一次加载的那本书上。朋友的原版酒馆里它是 配件Nº，
    // 用户的 TT 里它是占位空值——两种都是陈旧值，只是表现不同。
    // 昨天的修复只拦住了“空值清掉 bookName”；非空陈旧值照样会在 200ms
    // （observer → maybeRenderOnOpen）或 3 秒（轮询）内把刚选的书弹回去。
    // 所以只有我们自己还没选书时才采纳原生框；一旦有了 bookName，就以它为准。
    const adoptNativeBook = () => {
        const name = selectedBook();
        if (name && !bookName) { void switchBook(name); return true; }
        return false;
    };

    // 抽屉到底开没开：ST 的导航抽屉用 .drawer-content（#WorldInfo）上的 openDrawer 类
    // 表示打开（doNavbarIconClick 里 openDrawer/closedDrawer 成对翻转；
    // personas.js 同款判断；style.css 里 display:none ↔ block 就是靠这个类）。
    // 关着时不取书、不建卡片：卡片列表只在打开时才建。
    const isPopupOpen = () => {
        const drawer = document.querySelector('#WorldInfo');
        return !!drawer && drawer.classList.contains('openDrawer');
    };

    // 面板打开时按需渲染：书变了就切书（switchBook 会先落盘旧书），
    // 数据脏了或还没取过就加载；其余情况列表已经在那儿了，不动。
    // 选中书没了（关着时被删了）：清掉旧书状态，显示空态。
    function maybeRenderOnOpen() {
        if (!isPopupOpen() || !container?.isConnected) return;
        if (expandedUid != null) return; // 正在编辑：别切书、别重载，别把编辑器冲掉（和 onWorldInfoUpdated 同款保护）
        // 没选书时采纳原生框；有书之后原生框的值是陈旧的，忽略它。
        if (adoptNativeBook()) return;
        const name = selectedBook();
        if (!name) {
            // 原生 select 没选中书 ≠ 我们没选书：用户是在我们自己的 select 里点的书，
            // switchBook 从不回写原生 select，所以原生 select 停在占位项是正常的，
            // 不能因此清掉 bookName。只有当 bookName 已不在书单里（关着时被删了）
            // 才清掉；否则保留书名，数据脏了或还没取过就重载。
            if (bookName && !allBookNames().includes(bookName)) {
                bookName = '';
                bookData = null;
                dirty = false;
                renderList();
            } else if (bookName && (dirty || !bookData)) {
                dirty = false;
                void loadBook(bookName);
            } else if (!bookName) {
                const listEl = container.querySelector('.acwi-list');
                if (!listEl?.children.length) renderList();
            }
            return;
        }
        // 到这里 name 一定等于 bookName：原生框非空且和我们的书不同时，
        // 它是陈旧值（adoptNativeBook 已拦住），只按我们的书名加载。
        if (dirty || !bookData) {
            dirty = false;
            void loadBook(bookName);
        }
    }

    // ---------- 数据 ----------

    async function loadBook(name) {
        const ctx = getCtx();
        if (!ctx || !name || typeof ctx.loadWorldInfo !== 'function') { bookData = null; return; }
        let data;
        try {
            data = await ctx.loadWorldInfo(name);
        } catch {
            data = null;
        }
        if (destroyed) return;
        if (bookName !== name) return; // 取回来的路上书已经切了：丢弃这份旧数据，别把旧书画到新书名下
        bookData = data;
        renderPanel();
        renderList();
    }

    function entries() {
        if (!bookData?.entries) return [];
        const list = Object.values(bookData.entries);
        if (sortMode === 'title') list.sort((a, b) => String(a.comment || '').localeCompare(String(b.comment || '')) || (a.uid - b.uid));
        else if (sortMode === 'uid') list.sort((a, b) => a.uid - b.uid);
        else list.sort((a, b) => ((a.order ?? 100) - (b.order ?? 100)) || (a.uid - b.uid));
        return list;
    }

    function entryByUid(uid) {
        return bookData?.entries?.[String(uid)] ?? bookData?.entries?.[uid] ?? null;
    }

    function scheduleSave() {
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(() => { saveTimer = null; void saveNow(); }, 600);
    }

    async function saveNow() {
        if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
        const ctx = getCtx();
        if (!ctx || !bookName || !bookData || typeof ctx.saveWorldInfo !== 'function') return;
        selfSaveAt = Date.now();
        try {
            await ctx.saveWorldInfo(bookName, bookData, true);
        } catch { /* 保存失败不打断编辑，下一次改动会再存 */ }
        selfSaveAt = Date.now();
    }

    // ---------- 书单 / 全局名单（都读原生 select 的选项文本） ----------

    const allBookNames = () => [...(document.querySelector('#world_editor_select')?.options ?? [])]
        .map(o => o.text.trim()).filter(t => !isPlaceholder(t));
    const globalBookNames = () => [...(document.querySelector('#world_info')?.selectedOptions ?? [])]
        .map(o => o.text.trim()).filter(Boolean);
    const panelSignature = () => `${allBookNames().join('|')}#${globalBookNames().join('|')}#${bookName}`;
    let lastPanelSig = '';

    function setGlobal(name, on) {
        const sel = document.querySelector('#world_info');
        if (!sel) return;
        const opt = [...sel.options].find(o => o.text.trim() === name);
        if (!opt) return;
        opt.selected = on;
        if (window.jQuery) window.jQuery(sel).trigger('change');
        else sel.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function renderPanel() {
        const panel = container?.querySelector('.acwi-panel');
        if (!panel) return;
        lastPanelSig = panelSignature();
        const books = allBookNames();
        const globals = globalBookNames();
        panel.innerHTML = `
        <div class="acwi-panel-title">🌐 当前对话</div>
        <div class="acwi-panel-btns">
            <button type="button" class="acwi-books-btn">全部（${books.length}）</button>
            <button type="button" class="acwi-import-btn">导入</button>
            <button type="button" class="acwi-export-btn">导出</button>
            <button type="button" class="acwi-create-btn">新建</button>
            <button type="button" class="acwi-rename-btn">重命名</button>
        </div>
        <div class="acwi-books" hidden></div>
        <div class="acwi-rename-row" hidden>
            <input type="text" class="text_pole acwi-rename-input" placeholder="新的书名">
            <button type="button" class="acwi-rename-go">保存</button>
            <button type="button" class="acwi-rename-cancel">取消</button>
        </div>
        ${globals.length ? `<div class="acwi-chips">${globals.map(n => `
            <button type="button" class="acwi-chip ${n === bookName ? 'is-current' : ''}" data-book="${esc(n)}">
                <span class="acwi-chip-dot"></span>${esc(n)}<span class="acwi-chip-tag">全局开启</span>
            </button>`).join('')}</div>` : ''}
        <div class="acwi-current">
            <select class="acwi-bookselect" aria-label="当前查看的世界书">
                ${books.includes(bookName) ? '' : '<option selected>--- 选择以编辑 ---</option>'}
                ${books.map(n => `<option ${n === bookName ? 'selected' : ''}>${esc(n)}</option>`).join('')}
            </select>
        </div>`;

        panel.querySelector('.acwi-books-btn').addEventListener('click', () => {
            const box = panel.querySelector('.acwi-books');
            box.hidden = !box.hidden;
            if (!box.hidden) renderBooksMenu(box);
        });
        panel.querySelector('.acwi-import-btn').addEventListener('click', () => {
            document.querySelector('#world_import_button')?.click();
        });
        panel.querySelector('.acwi-export-btn').addEventListener('click', async () => {
            // 不点原生的导出按钮：原生导出的是原生编辑器里加载的那本书，
            // 我们自绘的书没进原生编辑器，点它会导错书。直接把当前这本书存成文件。
            if (!bookName) return;
            await saveNow();
            if (!bookData) await loadBook(bookName); // loadBook 会把书填进 bookData
            const data = bookData;
            if (!data) return;
            const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${bookName}.json`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        });
        panel.querySelector('.acwi-create-btn').addEventListener('click', () => void createBook());
        panel.querySelector('.acwi-rename-btn').addEventListener('click', () => {
            if (!bookName) return;
            const row = panel.querySelector('.acwi-rename-row');
            row.hidden = !row.hidden;
            if (!row.hidden) {
                const input = row.querySelector('.acwi-rename-input');
                input.value = bookName;
                input.focus();
                input.select();
            }
        });
        panel.querySelector('.acwi-rename-cancel').addEventListener('click', () => {
            panel.querySelector('.acwi-rename-row').hidden = true;
        });
        panel.querySelector('.acwi-rename-go').addEventListener('click', () => void renameBook());
        panel.querySelectorAll('.acwi-chip').forEach(chip => {
            chip.addEventListener('click', () => void switchBook(chip.dataset.book));
        });
        panel.querySelector('.acwi-bookselect').addEventListener('change', (e) => {
            const name = e.target.options[e.target.selectedIndex]?.text?.trim();
            if (name) void switchBook(name);
        });
    }

    function renderBooksMenu(box) {
        const globals = globalBookNames();
        box.innerHTML = allBookNames().map(n => `
        <div class="acwi-book-row">
            <button type="button" class="acwi-book-name" data-book="${esc(n)}">${esc(n)}${n === bookName ? '（当前）' : ''}</button>
            <button type="button" class="acwi-book-global ${globals.includes(n) ? 'is-on' : ''}" data-book="${esc(n)}">${globals.includes(n) ? '全局开启' : '全局关闭'}</button>
            <button type="button" class="acwi-book-del" data-book="${esc(n)}">删除</button>
        </div>`).join('') || '<div class="acwi-empty">还没有世界书</div>';
        box.querySelectorAll('.acwi-book-name').forEach(btn => {
            btn.addEventListener('click', () => { box.hidden = true; void switchBook(btn.dataset.book); });
        });
        box.querySelectorAll('.acwi-book-global').forEach(btn => {
            btn.addEventListener('click', () => {
                setGlobal(btn.dataset.book, !globalBookNames().includes(btn.dataset.book));
                setTimeout(() => { renderPanel(); const b2 = container.querySelector('.acwi-books'); if (b2 && !b2.hidden) renderBooksMenu(b2); }, 150);
            });
        });
        box.querySelectorAll('.acwi-book-del').forEach(btn => {
            btn.addEventListener('click', () => {
                if (!btn.dataset.armed) {
                    btn.dataset.armed = '1';
                    btn.textContent = '确认删除';
                    btn.classList.add('is-armed');
                    setTimeout(() => { delete btn.dataset.armed; btn.textContent = '删除'; btn.classList.remove('is-armed'); }, 2500);
                    return;
                }
                void deleteBook(btn.dataset.book);
            });
        });
    }

    async function createBook() {
        const ctx = getCtx();
        if (!ctx || typeof ctx.saveWorldInfo !== 'function') return;
        // 一步新建：自动取没被占用的名字（新世界书 / 新世界书 2 / …），建完直接切过去
        const books = allBookNames();
        let name = '新世界书';
        for (let i = 2; books.includes(name); i++) name = `新世界书 ${i}`;
        try {
            await ctx.saveWorldInfo(name, { entries: {} }, true);
            // 关键一步：刷新 ST 的书名注册表 + 选书框选项（原生新建就是这么做的，
            // 只存文件的话新书永远不出现在任何列表里）
            if (typeof ctx.updateWorldInfoList === 'function') await ctx.updateWorldInfoList();
        } catch { return; }
        renderPanel();
        void switchBook(name);
    }

    async function rawDeleteBook(name) {
        const ctx = getCtx();
        if (!ctx) return false;
        try {
            const headers = typeof ctx.getRequestHeaders === 'function'
                ? ctx.getRequestHeaders()
                : { 'Content-Type': 'application/json' };
            const res = await fetch('/api/worldinfo/delete', {
                method: 'POST',
                headers,
                body: JSON.stringify({ name }),
            });
            return res.ok;
        } catch { return false; }
    }

    async function renameBook() {
        const ctx = getCtx();
        const input = container.querySelector('.acwi-rename-input');
        const newName = input?.value?.trim();
        if (!ctx || !bookName || !bookData || !newName || newName === bookName) return;
        if (allBookNames().includes(newName)) { input.value = ''; input.placeholder = '这个名字已经有了'; return; }
        const oldName = bookName;
        const wasGlobal = globalBookNames().includes(oldName);
        await saveNow(); // 先把未落盘的编辑存好，改名搬的是最新数据
        if (wasGlobal) setGlobal(oldName, false);
        try {
            await ctx.saveWorldInfo(newName, bookData, true);
        } catch { return; }
        // 与原生改名同路：存新名 + 删旧名 + 刷注册表；旧名删不掉就停手，别留半吊子状态
        if (!await rawDeleteBook(oldName)) return;
        try { if (typeof ctx.updateWorldInfoList === 'function') await ctx.updateWorldInfoList(); } catch { /* 注册表刷新失败不挡改名结果 */ }
        if (wasGlobal) setGlobal(newName, true);
        // 绑定迁移：当前聊天的绑定书、当前角色的主书/附加书（走 TavernHelper，
        // 与世界书管理同一条通道）；其他角色的附加书名单在 ST 设置内部，
        // 助手接口只给读不给写非当前角色，这部分迁不了（原生是靠握着设置对象硬改的）
        try {
            const TH = window.TavernHelper;
            if (TH) {
                if (typeof TH.getChatWorldbookName === 'function' && typeof TH.rebindChatWorldbook === 'function'
                    && TH.getChatWorldbookName('current') === oldName) {
                    await TH.rebindChatWorldbook('current', newName);
                }
                if (typeof TH.getCharWorldbookNames === 'function' && typeof TH.rebindCharWorldbooks === 'function') {
                    const bound = TH.getCharWorldbookNames('current');
                    const additional = bound?.additional ?? [];
                    if (bound && (bound.primary === oldName || additional.includes(oldName))) {
                        await TH.rebindCharWorldbooks('current', {
                            primary: bound.primary === oldName ? newName : bound.primary,
                            additional: additional.map(n => (n === oldName ? newName : n)),
                        });
                    }
                }
            }
        } catch { /* 绑定迁移失败不挡改名 */ }
        // 世界书管理在本聊天给这本书记的覆盖键跟着改名（只迁当前聊天）
        try {
            const overrides = loadChatOverrides();
            const oldPrefix = `global::${encodeURIComponent(oldName)}::`;
            const newPrefix = `global::${encodeURIComponent(newName)}::`;
            let touched = false;
            const next = {};
            for (const [k, v] of Object.entries(overrides)) {
                if (k.startsWith(oldPrefix)) { next[newPrefix + k.slice(oldPrefix.length)] = v; touched = true; }
                else next[k] = v;
            }
            if (touched) await saveChatOverrides(next);
        } catch { /* 覆盖迁移失败不挡改名 */ }
        bookName = newName;
        renderPanel();
        renderList();
    }

    async function deleteBook(name) {
        const ctx = getCtx();
        if (!ctx) return;
        if (globalBookNames().includes(name)) setGlobal(name, false);
        if (!await rawDeleteBook(name)) return;
        // 同新建：删完刷新书名注册表，选书框选项才会同步消失
        try { if (typeof ctx.updateWorldInfoList === 'function') await ctx.updateWorldInfoList(); } catch { /* 注册表刷新失败不挡删除结果 */ }
        if (name === bookName) {
            const rest = allBookNames().filter(n => n !== name);
            bookName = '';
            bookData = null;
            if (rest.length) { renderPanel(); void switchBook(rest[0]); return; }
        }
        renderPanel();
        renderList();
    }

    // ---------- 渲染：工具条 + 卡片列表 ----------

    function renderShell() {
        container.innerHTML = `
        <div class="acwi-panel"></div>
        <div class="acwi-toolbar">
            <input type="search" class="text_pole acwi-search" placeholder="搜索标题 / 关键字 / 正文…" value="${esc(searchText)}">
            <select class="text_pole acwi-sort">
                <option value="order" ${sortMode === 'order' ? 'selected' : ''}>按优先级</option>
                <option value="title" ${sortMode === 'title' ? 'selected' : ''}>按标题</option>
                <option value="uid" ${sortMode === 'uid' ? 'selected' : ''}>按 UID</option>
            </select>
            <button type="button" class="acwi-new">＋ 新条目</button>
        </div>
        <div class="acwi-list"></div>`;
        container.querySelector('.acwi-search').addEventListener('input', (e) => {
            searchText = e.target.value;
            renderList();
        });
        container.querySelector('.acwi-sort').addEventListener('change', (e) => {
            sortMode = e.target.value;
            renderList();
        });
        container.querySelector('.acwi-new').addEventListener('click', () => void createEntry());
        renderPanel(); // 壳重建后把面板一并填回去（renderList 会重建壳，别让面板变空盒子）
    }

    function matchesSearch(entry) {
        if (!searchText.trim()) return true;
        const q = searchText.trim().toLowerCase();
        return String(entry.comment || '').toLowerCase().includes(q)
            || (entry.key ?? []).join(',').toLowerCase().includes(q)
            || String(entry.content || '').toLowerCase().includes(q);
    }

    function renderList() {
        if (!container) return;
        if (!container.querySelector('.acwi-list')) renderShell();
        const listEl = container.querySelector('.acwi-list');
        if (!bookName) {
            listEl.innerHTML = '<div class="acwi-empty">先在上面选一本世界书</div>';
            return;
        }
        if (!bookData) {
            listEl.innerHTML = '<div class="acwi-empty">这本书读不出来（原生接口没给数据）</div>';
            return;
        }
        const list = entries().filter(matchesSearch);
        if (!list.length) {
            listEl.innerHTML = `<div class="acwi-empty">${searchText ? '没有匹配的条目' : `「${esc(bookName)}」没有读到条目（书本身没动，切回原生看一眼）`}</div>`;
            return;
        }
        listEl.innerHTML = list.map(cardHtml).join('');
    }

    function cardHtml(entry) {
        const state = stateOf(entry);
        const preview = String(entry.content || '').split('\n').map(s => s.trim()).find(s => s.length > 0) || '';
        const open = expandedUid === entry.uid;
        return `
        <article class="acwi-card ${entry.disable ? 'is-disabled' : ''} ${open ? 'is-open' : ''}" data-uid="${entry.uid}">
            <div class="acwi-head">
                <button type="button" class="acwi-switch" role="switch" aria-checked="${entry.disable ? 'false' : 'true'}" title="条目开关"></button>
                <button type="button" class="acwi-pill" data-state="${state}"><span class="acwi-dot ${STATES[state].dot}"></span>${STATES[state].label}</button>
                <span class="acwi-badge">${esc(badgeText(entry))}</span>
                <span class="acwi-chev"><i class="fa-solid fa-chevron-down"></i></span>
            </div>
            <div class="acwi-title">${esc(entry.comment || '（无标题）')}</div>
            ${preview ? `<div class="acwi-preview">${esc(preview)}</div>` : ''}
            ${open ? '<div class="acwi-body"></div>' : ''}
        </article>`;
    }

    function refreshCard(uid) {
        const entry = entryByUid(uid);
        const card = container?.querySelector(`.acwi-card[data-uid="${uid}"]`);
        if (!entry || !card) { renderList(); return; }
        const open = expandedUid === uid;
        const tmp = document.createElement('div');
        tmp.innerHTML = cardHtml(entry);
        const fresh = tmp.firstElementChild;
        if (open) {
            // 展开中的卡只换头三行，编辑器机身原样保留（CM 还挂在里面）
            card.querySelector('.acwi-head').replaceWith(fresh.querySelector('.acwi-head'));
            card.querySelector('.acwi-title').replaceWith(fresh.querySelector('.acwi-title'));
            const oldPreview = card.querySelector('.acwi-preview');
            const newPreview = fresh.querySelector('.acwi-preview');
            if (oldPreview && newPreview) oldPreview.replaceWith(newPreview);
            else if (oldPreview) oldPreview.remove();
            card.classList.toggle('is-disabled', !!entry.disable);
        } else {
            card.replaceWith(fresh);
        }
    }

    // ---------- 编辑器（展开区） ----------

    function fieldRow(label, inner) {
        return `<label class="acwi-field"><small>${label}</small>${inner}</label>`;
    }
    const numVal = (v) => (v == null ? '' : String(v));
    const parseNum = (s, nullable) => {
        const t = String(s).trim();
        if (t === '') return nullable ? null : 0;
        const n = Number(t);
        return Number.isFinite(n) ? n : (nullable ? null : 0);
    };
    const triOptions = (v) => `
        <option value="" ${v == null ? 'selected' : ''}>跟随全局</option>
        <option value="1" ${v === true ? 'selected' : ''}>开</option>
        <option value="0" ${v === false ? 'selected' : ''}>关</option>`;
    const parseTri = (s) => (s === '' ? null : s === '1');

    function buildEditor(card, entry) {
        const body = card.querySelector('.acwi-body');
        if (!body) return;
        const cf = entry.characterFilter ?? {};
        const cfNames = cf.names ?? entry.characterFilterNames ?? [];
        const cfTags = cf.tags ?? entry.characterFilterTags ?? [];
        const cfExclude = cf.isExclude ?? entry.characterFilterExclude ?? false;
        body.innerHTML = `
        ${fieldRow('条目标题 / 备注', `<input type="text" class="text_pole acwi-f" data-f="comment" value="${esc(entry.comment || '')}" placeholder="条目标题 / 备注">`)}
        <div class="acwi-field"><small>触发方式</small>
            <div class="acwi-seg">${Object.entries(STATES).map(([v, s]) => `<button type="button" data-state="${v}" class="${stateOf(entry) === v ? 'is-active' : ''}"><span class="acwi-dot ${s.dot}"></span>${s.label}</button>`).join('')}</div>
        </div>
        ${fieldRow('主要关键字（逗号分隔）', `<textarea class="text_pole acwi-f acwi-keys" data-f="key" rows="2" placeholder="逗号分隔列表">${esc((entry.key ?? []).join(', '))}</textarea>`)}
        <div class="acwi-field"><small>条目正文 <span class="acwi-count">${String(entry.content || '').length} 字符 · UID #${entry.uid}</span></small>
            <textarea class="text_pole acwi-content" data-f="content" rows="6">${esc(entry.content || '')}</textarea>
        </div>
        <div class="acwi-fold">
            <button type="button" class="acwi-fold-head"><span>其他设置</span><span class="acwi-fold-chev"><i class="fa-solid fa-chevron-down"></i></span></button>
            <div class="acwi-fold-body">
                ${fieldRow('逻辑', `<select class="text_pole acwi-f" data-f="selectiveLogic">${LOGICS.map(([v, l]) => `<option value="${v}" ${Number(entry.selectiveLogic ?? 0) === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`)}
                ${fieldRow('可选过滤器（逗号分隔，可留空）', `<textarea class="text_pole acwi-f acwi-keys" data-f="keysecondary" rows="2" placeholder="逗号分隔列表（如果为空则忽略）">${esc((entry.keysecondary ?? []).join(', '))}</textarea>`)}
                ${fieldRow('位置', `<select class="text_pole acwi-f" data-f="position">${POSITIONS.map(([v, l]) => `<option value="${v}" ${Number(entry.position ?? 0) === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`)}
                <div class="acwi-grid2">
                    ${fieldRow('深度（位置为 @D 时）', `<input type="number" class="text_pole acwi-f" data-f="depth" value="${numVal(entry.depth ?? 4)}">`)}
                    ${fieldRow('角色（位置为 @D 时）', `<select class="text_pole acwi-f" data-f="role">${ROLES.map(([v, l]) => `<option value="${v}" ${Number(entry.role ?? 0) === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`)}
                    ${fieldRow('顺序 / 优先级', `<input type="number" class="text_pole acwi-f" data-f="order" value="${numVal(entry.order ?? 100)}">`)}
                    ${fieldRow('触发概率 %', `<input type="number" class="text_pole acwi-f" data-f="probability" value="${numVal(entry.probability ?? 100)}">`)}
                    ${fieldRow('扫描深度（空=全局）', `<input type="number" class="text_pole acwi-f" data-f="scanDepth" value="${numVal(entry.scanDepth)}" placeholder="全局">`)}
                    ${fieldRow('组权重', `<input type="number" class="text_pole acwi-f" data-f="groupWeight" value="${numVal(entry.groupWeight ?? 100)}">`)}
                    ${fieldRow('黏性（空=关）', `<input type="number" class="text_pole acwi-f" data-f="sticky" value="${numVal(entry.sticky)}" placeholder="关">`)}
                    ${fieldRow('冷却（空=关）', `<input type="number" class="text_pole acwi-f" data-f="cooldown" value="${numVal(entry.cooldown)}" placeholder="关">`)}
                    ${fieldRow('延迟（空=关）', `<input type="number" class="text_pole acwi-f" data-f="delay" value="${numVal(entry.delay)}" placeholder="关">`)}
                    ${fieldRow('递归层级', `<input type="number" class="text_pole acwi-f" data-f="delayUntilRecursion" value="${numVal(entry.delayUntilRecursion ?? 0)}">`)}
                </div>
                ${fieldRow('包含组（同组只激活一个）', `<input type="text" class="text_pole acwi-f" data-f="group" value="${esc(entry.group || '')}" placeholder="只有一个带有相同标签的条目将被激活">`)}
                ${fieldRow('Outlet 名称', `<input type="text" class="text_pole acwi-f" data-f="outletName" value="${esc(entry.outletName || '')}">`)}
                ${fieldRow('自动化 ID', `<input type="text" class="text_pole acwi-f" data-f="automationId" value="${esc(entry.automationId || '')}">`)}
                <div class="acwi-grid2">
                    ${fieldRow('大小写敏感', `<select class="text_pole acwi-f" data-f="caseSensitive">${triOptions(entry.caseSensitive)}</select>`)}
                    ${fieldRow('匹配整词', `<select class="text_pole acwi-f" data-f="matchWholeWords">${triOptions(entry.matchWholeWords)}</select>`)}
                    ${fieldRow('组评分', `<select class="text_pole acwi-f" data-f="useGroupScoring">${triOptions(entry.useGroupScoring)}</select>`)}
                </div>
                <div class="acwi-checks">
                    ${[['useProbability', '使用概率'], ['selective', '选择性'], ['addMemo', '备忘录模式'], ['ignoreBudget', '忽略预算'],
                       ['groupOverride', '组内确定优先级'], ['excludeRecursion', '不被递归触发'], ['preventRecursion', '阻止递归触发']]
                        .map(([f, l]) => `<label class="acwi-check"><input type="checkbox" class="acwi-f" data-f="${f}" ${entry[f] ? 'checked' : ''}> ${l}</label>`).join('')}
                </div>
                <div class="acwi-field"><small>附加匹配来源</small>
                    <div class="acwi-checks">
                    ${[['matchPersonaDescription', '用户设定'], ['matchCharacterDescription', '角色描述'], ['matchCharacterPersonality', '角色性格'],
                       ['matchCharacterDepthPrompt', '角色深度提示'], ['matchScenario', '场景'], ['matchCreatorNotes', '创作者笔记']]
                        .map(([f, l]) => `<label class="acwi-check"><input type="checkbox" class="acwi-f" data-f="${f}" ${entry[f] ? 'checked' : ''}> ${l}</label>`).join('')}
                    </div>
                </div>
                ${fieldRow('绑定到角色或标签·名称（逗号分隔）', `<input type="text" class="text_pole acwi-f" data-f="cfNames" value="${esc(cfNames.join(', '))}">`)}
                ${fieldRow('绑定到角色或标签·标签（逗号分隔）', `<input type="text" class="text_pole acwi-f" data-f="cfTags" value="${esc(cfTags.join(', '))}">`)}
                <label class="acwi-check"><input type="checkbox" class="acwi-f" data-f="cfExclude" ${cfExclude ? 'checked' : ''}> 排除（绑定名单之外才触发）</label>
                <div class="acwi-field"><small>筛选生成触发器</small>
                    <div class="acwi-checks">
                    ${TRIGGERS.map(([v, l]) => `<label class="acwi-check"><input type="checkbox" class="acwi-trg" value="${v}" ${(entry.triggers ?? []).includes(v) ? 'checked' : ''}> ${l}</label>`).join('')}
                    </div>
                </div>
            </div>
        </div>
        <div class="acwi-foot">
            <span>条目 UID #${entry.uid}</span>
            <span class="acwi-foot-btns">
                <button type="button" class="acwi-dup">复制条目</button>
                <button type="button" class="acwi-del">删除条目</button>
            </span>
        </div>`;

        // —— 字段回写：改哪项存哪项，防抖整本保存 ——
        const onField = (e) => {
            const el = e.target.closest('.acwi-f');
            if (!el) return;
            const f = el.dataset.f;
            const v = el.type === 'checkbox' ? el.checked : el.value;
            switch (f) {
                case 'comment': entry.comment = v; refreshCard(entry.uid); break;
                case 'key': entry.key = splitKeys(v); break;
                case 'keysecondary': entry.keysecondary = splitKeys(v); break;
                case 'selectiveLogic': case 'position': case 'role': entry[f] = Number(v); refreshCard(entry.uid); break;
                case 'depth': case 'order': case 'probability': case 'groupWeight': case 'delayUntilRecursion':
                    entry[f] = parseNum(v, false); if (f !== 'probability') refreshCard(entry.uid); break;
                case 'scanDepth': case 'sticky': case 'cooldown': case 'delay':
                    entry[f] = parseNum(v, true); break;
                case 'caseSensitive': case 'matchWholeWords': case 'useGroupScoring':
                    entry[f] = parseTri(v); break;
                case 'group': case 'outletName': case 'automationId': entry[f] = v; break;
                case 'cfNames': case 'cfTags': {
                    const cur = entry.characterFilter ?? (entry.characterFilter = { isExclude: false, names: [], tags: [] });
                    if (f === 'cfNames') { cur.names = splitKeys(v); entry.characterFilterNames = cur.names; }
                    else { cur.tags = splitKeys(v); entry.characterFilterTags = cur.tags; }
                    break;
                }
                case 'cfExclude': {
                    const cur = entry.characterFilter ?? (entry.characterFilter = { isExclude: false, names: [], tags: [] });
                    cur.isExclude = v; entry.characterFilterExclude = v;
                    break;
                }
                default: entry[f] = v; // 其余都是布尔勾选
            }
            scheduleSave();
        };
        body.addEventListener('input', onField);
        body.addEventListener('change', onField);

        // 生成触发器勾选：只增删这一项，保留 triggers 里不认识的旧值，别整表覆盖丢数据
        body.querySelectorAll('.acwi-trg').forEach(cb => cb.addEventListener('change', () => {
            const next = new Set(Array.isArray(entry.triggers) ? entry.triggers : []);
            if (cb.checked) next.add(cb.value); else next.delete(cb.value);
            entry.triggers = [...next];
            scheduleSave();
        }));

        // 触发方式分段钮
        body.querySelector('.acwi-seg').addEventListener('click', (e) => {
            const btn = e.target.closest('button[data-state]');
            if (!btn) return;
            setState(entry, btn.dataset.state);
            body.querySelectorAll('.acwi-seg button').forEach(b => b.classList.toggle('is-active', b.dataset.state === btn.dataset.state));
            refreshCard(entry.uid);
            scheduleSave();
        });

        // 折叠开关（纯本地显隐）
        const fold = body.querySelector('.acwi-fold');
        fold.querySelector('.acwi-fold-head').addEventListener('click', () => {
            fold.classList.toggle('is-open');
        });

        // 复制 / 删除（两步确认）
        body.querySelector('.acwi-dup').addEventListener('click', () => void duplicateEntry(entry.uid));
        const delBtn = body.querySelector('.acwi-del');
        delBtn.addEventListener('click', () => {
            if (delBtn.dataset.armed) { void deleteEntry(entry.uid); return; }
            delBtn.dataset.armed = '1';
            delBtn.textContent = '再点一次确认删除';
            delBtn.classList.add('is-armed');
            setTimeout(() => { delete delBtn.dataset.armed; delBtn.textContent = '删除条目'; delBtn.classList.remove('is-armed'); }, 2500);
        });

        // 正文编辑器：挂我们自己的 CodeMirror（macro 高亮），写回走句柄取值
        const textarea = body.querySelector('.acwi-content');
        mountEditor(textarea, {
            language: 'macro',
            sync: 'silent',
            onChange: () => {
                if (cm) entry.content = cm.getValue();
                const count = body.querySelector('.acwi-count');
                if (count) count.textContent = `${String(entry.content || '').length} 字符 · UID #${entry.uid}`;
                scheduleSave();
            },
        }).then((handle) => {
            if (destroyed || expandedUid !== entry.uid) { handle?.destroy?.(); return; }
            cm = handle;
        }).catch(() => { /* CM 挂不上就用原生 textarea，input 事件照样回写 */ });
        textarea.addEventListener('input', () => { entry.content = textarea.value; scheduleSave(); });
    }

    function setState(entry, state) {
        entry.constant = state === 'constant';
        entry.vectorized = state === 'vectorized';
    }

    // ---------- 展开 / 收起 ----------

    async function collapse() {
        if (expandedUid == null) return;
        const entry = entryByUid(expandedUid);
        if (cm && entry) {
            try { entry.content = cm.getValue(); } catch { /* 已销毁就用 textarea 的值 */ }
        }
        if (cm) { try { cm.destroy(); } catch { /* ignore */ } cm = null; }
        expandedUid = null;
        await saveNow();
        renderList();
    }

    async function expand(uid) {
        if (expandedUid === uid) { await collapse(); return; }
        await collapse();
        expandedUid = uid;
        renderList();
        const card = container.querySelector(`.acwi-card[data-uid="${uid}"]`);
        const entry = entryByUid(uid);
        if (card && entry) {
            buildEditor(card, entry);
            card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
    }

    // ---------- 增删改 ----------

    async function createEntry() {
        // 懒加载后，刚打开面板、书还在取回来的路上时也可能点到新建：等书回来再建
        if (!bookData) {
            if (!bookName) return;
            await loadBook(bookName);
            if (!bookData) return;
        }
        const uids = Object.keys(bookData.entries ?? {}).map(Number).filter(Number.isFinite);
        const uid = uids.length ? Math.max(...uids) + 1 : 0;
        const entry = defaultEntry(uid);
        entry.comment = '新条目';
        (bookData.entries ??= {})[String(uid)] = entry;
        await saveNow();
        expandedUid = uid;
        renderList();
        const card = container.querySelector(`.acwi-card[data-uid="${uid}"]`);
        if (card) buildEditor(card, entry);
    }

    async function duplicateEntry(uid) {
        const src = entryByUid(uid);
        if (!src || !bookData) return;
        const uids = Object.keys(bookData.entries).map(Number).filter(Number.isFinite);
        const newUid = uids.length ? Math.max(...uids) + 1 : 0;
        const copy = structuredClone(src);
        copy.uid = newUid;
        bookData.entries[String(newUid)] = copy;
        await saveNow();
        expandedUid = newUid;
        renderList();
        const card = container.querySelector(`.acwi-card[data-uid="${newUid}"]`);
        if (card) buildEditor(card, copy);
    }

    async function deleteEntry(uid) {
        if (!bookData?.entries) return;
        if (cm) { try { cm.destroy(); } catch { /* ignore */ } cm = null; }
        if (expandedUid === uid) expandedUid = null;
        delete bookData.entries[String(uid)];
        delete bookData.entries[uid];
        await saveNow();
        renderList();
    }

    // ---------- 事件 ----------

    function onContainerClick(e) {
        const card = e.target.closest('.acwi-card');
        if (!card) return;
        const uid = Number(card.dataset.uid);
        const entry = entryByUid(uid);
        if (!entry) return;
        if (e.target.closest('.acwi-switch')) {
            e.stopPropagation();
            entry.disable = !entry.disable;
            refreshCard(uid);
            scheduleSave();
            return;
        }
        if (e.target.closest('.acwi-pill')) {
            e.stopPropagation();
            const state = stateOf(entry);
            if (state === 'vectorized') { void expand(uid); return; } // 向量态不许胶囊偷偷改，去编辑器里选
            setState(entry, state === 'constant' ? 'normal' : 'constant');
            refreshCard(uid);
            scheduleSave();
            return;
        }
        // 点在编辑区里不触发收起；只有点头部/标题/预览才切换
        if (e.target.closest('.acwi-body')) return;
        if (e.target.closest('.acwi-head, .acwi-title, .acwi-preview')) void expand(uid);
    }

    function onBookSelectChange(e) {
        if (e.target?.id !== 'world_editor_select') return;
        // 关着时原生 select 被外部改了：只标脏，等打开时再按 selectedBook() 核对切书
        if (!isPopupOpen()) { dirty = true; return; }
        // 原生框被我们的 CSS 藏起来了，用户点不到它；这里的 change 只能是 ST
        // 内部重建选项触发的，不能当成用户换书。只有还没选书时才采纳。
        const name = selectedBook();
        if (name && !bookName) void switchBook(name);
    }

    async function switchBook(name) {
        await saveNow(); // 先把旧书的未存改动落盘（bookData 还是旧书的）
        if (cm) { try { cm.destroy(); } catch { /* ignore */ } cm = null; }
        expandedUid = null;
        bookName = name;
        bookData = null;
        renderPanel();
        renderList();
        if (name) await loadBook(name);
    }

    function onWorldInfoUpdated() {
        if (Date.now() - selfSaveAt < 2000) return; // 自己存的，别回头重渲染
        if (expandedUid != null) return; // 正在编辑，别把编辑器冲掉
        // 面板关着：只标脏，等打开时再重载（书名变化也在打开时通过
        // selectedBook() 重新核对，旧书的未存改动仍按旧书名落盘，不会串书）
        if (!isPopupOpen()) { dirty = true; return; }
        // 只在还没选书时采纳原生框；有书之后原生值是陈旧的，只重载我们的书，
        // 不然 switchBook 里的 saveNow 一存盘就会触发 WORLDINFO_UPDATED，
        // 再把刚选的书弹回原生框那本。
        const name = selectedBook();
        if (name && !bookName) { void switchBook(name); return; }
        if (bookName) void loadBook(bookName);
    }

    // ---------- 挂载 ----------

    function ensureMounted() {
        if (destroyed || !isEnabled()) return false;
        const popup = document.querySelector('#world_popup');
        const list = document.querySelector('#world_popup_entries_list');
        if (!popup || !list) return false;
        popup.classList.add('applecore-wi2-on');
        document.querySelector('#WorldInfo')?.classList.add('applecore-wi2-on');
        if (!container || !container.isConnected) {
            container = document.createElement('div');
            container.className = 'acwi';
            container.addEventListener('click', onContainerClick);
            list.after(container);
            renderShell(); // renderShell 末尾已 renderPanel，别重复画一遍
            // 只记书名不取书：面板关着时不建卡片列表，等打开再加载
            // （maybeRenderOnOpen）；开着就地按需渲染。
            // 只在还没选书时采纳原生框：容器重建时 bookName 还在，不能让
            // 原生框的陈旧值把它盖掉（同 adoptNativeBook）。
            const name = selectedBook();
            if (name && !bookName) bookName = name;
        }
        maybeRenderOnOpen();
        return true;
    }

    // 200ms 防抖：聊天渲染会连发大量 DOM 变动，之前是无防抖的每批都跑一次
    // ensureMounted；再加 class 属性监听——抽屉开合只翻 #WorldInfo 的
    // openDrawer 类，不增删节点，不监听属性就永远收不到“打开了”的信号。
    const scheduleMount = () => {
        if (mountTimer) return;
        mountTimer = setTimeout(() => { mountTimer = null; ensureMounted(); }, 200);
    };
    const observer = new MutationObserver(scheduleMount);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    ensureMounted();
    document.addEventListener('change', onBookSelectChange, true);
    if (ctx0?.eventSource && ctx0?.eventTypes?.WORLDINFO_UPDATED) {
        ctx0.eventSource.on(ctx0.eventTypes.WORLDINFO_UPDATED, onWorldInfoUpdated);
    }
    // 慢轮询兜底：书被改名/删除等没有 change 事件的切换，3 秒内跟上
    pollTimer = setInterval(() => {
        if (destroyed || !isEnabled() || !container?.isConnected) return;
        const name = selectedBook();
        // 只在还没选书时采纳原生框；有书之后原生值是陈旧的（见 adoptNativeBook），
        // 不能反过来把我们的选择弹回去。
        if (name && !bookName && expandedUid == null) {
            // 关着只标脏，等打开时再按 selectedBook() 切书
            if (isPopupOpen()) { void switchBook(name); }
            else dirty = true;
            return;
        }
        if (panelSignature() !== lastPanelSig) renderPanel();
        maybeRenderOnOpen();
    }, 3000);

    return function destroy() {
        destroyed = true;
        observer.disconnect();
        if (pollTimer) clearInterval(pollTimer);
        if (mountTimer) clearTimeout(mountTimer);
        if (saveTimer) clearTimeout(saveTimer);
        document.removeEventListener('change', onBookSelectChange, true);
        if (ctx0?.eventSource && ctx0?.eventTypes?.WORLDINFO_UPDATED) {
            ctx0.eventSource.removeListener?.(ctx0.eventTypes.WORLDINFO_UPDATED, onWorldInfoUpdated);
        }
        if (cm) { try { cm.destroy(); } catch { /* ignore */ } cm = null; }
        container?.remove();
        container = null;
        document.querySelector('#world_popup')?.classList.remove('applecore-wi2-on');
        document.querySelector('#WorldInfo')?.classList.remove('applecore-wi2-on');
    };
}
