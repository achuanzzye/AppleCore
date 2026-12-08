// 世界书管理：魔法棒入口 + 抽屉窗口（形态与样式复用楼层管理器的 acf 体系）
// + 自动应用引擎。功能沿原脚本「世界书管理」（桃mini）的三块：
// ① 参与控制（哪些条目交给管理）② 本聊天覆盖（三态，只存当前聊天）
// ③ 全局世界书（参与标记 + 本聊天覆盖）。原脚本的「默认开场白配置」用户不用，不做。
import {
    adoptLegacyGlobals,
    contextToken,
    getCharacter,
    getChatId,
    getCtx,
    getGlobalBookNames,
    globalOverrideKey,
    loadBook,
    loadChatOverrides,
    profileKeyOf,
    readStore,
    saveChatOverrides,
    saveStore,
    toast,
    writeEntryStates,
} from './st.js';

const WAND_ID = 'applecore_worldbook_wand';
const SECTION_DEFS = [
    { id: 'participants', title: '① 参与控制' },
    { id: 'chat', title: '② 本聊天覆盖' },
    { id: 'globals', title: '③ 全局世界书' },
];

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

export function initWorldbookManager({ isEnabled }) {
    let win = null;
    let bodyEl = null;
    let searchInput = null;
    let countLabel = null;
    let wandTimer = 0;
    let pollTimer = 0;
    let lastToken = '';
    let applying = Promise.resolve();
    let destroyed = false;

    // 当前数据快照（开窗时与每次改动后刷新）
    let character = null;
    let charBook = null; // loadBook 结果 {name, data, entries}
    let globalBooks = []; // [{name, book}]
    let overrides = {};
    let query = '';
    const folded = new Set(); // 折叠的区/书 id

    const store = () => readStore();

    function profile() {
        const s = store();
        if (!s || !character) return null;
        const key = profileKeyOf(character.name, character.firstMes);
        if (!s.profiles[key]) {
            s.profiles[key] = { characterName: character.name, avatar: character.avatar, worldbookName: character.bookName, participants: {} };
        }
        const p = s.profiles[key];
        if (character.bookName) p.worldbookName = character.bookName;
        return p;
    }

    const charParticipants = () => profile()?.participants ?? {};
    const globalParticipants = (bookName) => store()?.globalParticipants?.[bookName] ?? {};

    const overrideOf = (key) => {
        const value = overrides[key];
        return value === 'on' || value === 'off' ? value : 'inherit';
    };

    function setOverride(key, state) {
        if (state === 'inherit') delete overrides[key];
        else overrides[key] = state;
    }

    /* ---------- 引擎：把生效的覆盖写回条目 ---------- */

    async function applyNow() {
        const s = store();
        if (!s) return;
        const currentOverrides = loadChatOverrides();
        const jobs = [];
        const char = getCharacter();
        if (char?.bookName) {
            const key = profileKeyOf(char.name, char.firstMes);
            jobs.push({ bookName: char.bookName, participants: s.profiles[key]?.participants ?? {}, keyOf: (uid) => String(uid) });
        }
        for (const bookName of getGlobalBookNames()) {
            if (bookName === char?.bookName) continue;
            jobs.push({ bookName, participants: s.globalParticipants[bookName] ?? {}, keyOf: (uid) => globalOverrideKey(bookName, uid) });
        }
        for (const job of jobs) {
            const book = await loadBook(job.bookName);
            if (!book) continue;
            const changes = [];
            for (const entry of book.entries) {
                if (job.participants[String(entry.uid)] !== true) continue;
                const state = currentOverrides[job.keyOf(entry.uid)];
                if (state !== 'on' && state !== 'off') continue;
                const target = state === 'on';
                if (entry.enabled !== target) changes.push({ uid: entry.uid, enabled: target });
            }
            if (changes.length) await writeEntryStates(book, changes);
        }
    }

    function applyOverrides() {
        const task = applying.catch(() => {}).then(() => (destroyed ? undefined : applyNow()));
        applying = task;
        return task;
    }

    /* ---------- 数据加载 ---------- */

    async function refreshData() {
        character = getCharacter();
        overrides = loadChatOverrides();
        charBook = character?.bookName ? await loadBook(character.bookName) : null;
        const names = getGlobalBookNames().filter(name => name !== character?.bookName);
        globalBooks = [];
        for (const name of names) {
            const book = await loadBook(name);
            if (book) globalBooks.push({ name, book });
        }
    }

    /* ---------- 渲染 ---------- */

    const matches = (entry) => {
        if (!query) return true;
        const hay = `${entry.name} ${entry.keys.join(' ')}`.toLowerCase();
        return hay.includes(query);
    };

    function switchBtn(on, onClick) {
        const btn = el('button', 'acw-switch');
        btn.type = 'button';
        btn.dataset.on = on ? 'true' : 'false';
        btn.setAttribute('role', 'switch');
        btn.setAttribute('aria-checked', String(on));
        btn.title = on ? '已参与管理' : '未参与管理';
        btn.append(el('span', 'acw-knob'));
        btn.addEventListener('click', (event) => { event.stopPropagation(); onClick(!on); });
        return btn;
    }

    function segControl(current, onPick) {
        const seg = el('div', 'acw-seg');
        for (const [value, label] of [['inherit', '跟随'], ['on', '开'], ['off', '关']]) {
            const btn = el('button', value === current ? 'acw-seg-btn acw-seg-on' : 'acw-seg-btn', label);
            btn.type = 'button';
            btn.addEventListener('click', (event) => { event.stopPropagation(); onPick(value); });
            seg.append(btn);
        }
        return seg;
    }

    function entryMain(entry) {
        const main = el('div', 'acw-row-main');
        main.append(el('div', 'acw-row-name', entry.name));
        if (entry.keys.length) main.append(el('div', 'acw-row-keys', entry.keys.join(' · ')));
        return main;
    }

    function sectionShell(def, countText) {
        const section = el('section', 'acw-section');
        const head = el('div', 'acw-sec-head');
        const chevron = el('span', 'acw-fold fa-solid ' + (folded.has(def.id) ? 'fa-chevron-right' : 'fa-chevron-down'));
        head.append(el('span', 'acw-sec-title', def.title), el('span', 'acw-count', countText), chevron);
        head.addEventListener('click', () => {
            if (folded.has(def.id)) folded.delete(def.id); else folded.add(def.id);
            render();
        });
        section.append(head);
        const body = el('div', 'acw-sec-body');
        if (folded.has(def.id)) body.hidden = true;
        section.append(body);
        return { section, body };
    }

    function renderParticipants(body) {
        if (!character) { body.append(el('div', 'acw-hint', '打开一个角色的聊天后可用（群聊暂不支持）。')); return; }
        if (!charBook) { body.append(el('div', 'acw-hint', '当前角色没有绑定的主世界书。')); return; }
        const toolbar = el('div', 'acw-toolbar');
        const allBtn = el('button', 'acf-btn', '全部参与');
        allBtn.type = 'button';
        allBtn.addEventListener('click', () => setAllParticipants(true));
        const noneBtn = el('button', 'acf-btn', '全部不参与');
        noneBtn.type = 'button';
        noneBtn.addEventListener('click', () => setAllParticipants(false));
        toolbar.append(allBtn, noneBtn);
        body.append(toolbar);
        const participants = charParticipants();
        let shown = 0;
        for (const entry of charBook.entries) {
            if (!matches(entry)) continue;
            shown++;
            const row = el('div', 'acw-row');
            row.append(entryMain(entry), switchBtn(participants[String(entry.uid)] === true, (on) => {
                profile().participants[String(entry.uid)] = on;
                saveStore();
                void applyOverrides();
                render();
            }));
            body.append(row);
        }
        if (!shown) body.append(el('div', 'acw-hint', query ? '没有匹配的条目。' : '这本书还没有条目。'));
    }

    function renderChat(body) {
        if (!character) { body.append(el('div', 'acw-hint', '打开一个角色的聊天后可用（群聊暂不支持）。')); return; }
        if (!charBook) { body.append(el('div', 'acw-hint', '当前角色没有绑定的主世界书。')); return; }
        const toolbar = el('div', 'acw-toolbar');
        const clearBtn = el('button', 'acf-btn', '清除全部覆盖');
        clearBtn.type = 'button';
        let armed = false;
        let armTimer = 0;
        clearBtn.addEventListener('click', async () => {
            if (!armed) {
                armed = true;
                clearBtn.textContent = '再点一次确认清除';
                clearBtn.classList.add('acw-armed');
                armTimer = setTimeout(() => { armed = false; clearBtn.textContent = '清除全部覆盖'; clearBtn.classList.remove('acw-armed'); }, 2500);
                return;
            }
            clearTimeout(armTimer);
            overrides = {};
            await saveChatOverrides(overrides);
            void applyOverrides();
            render();
        });
        toolbar.append(clearBtn);
        body.append(toolbar);
        const participants = charParticipants();
        let shown = 0;
        for (const entry of charBook.entries) {
            if (participants[String(entry.uid)] !== true || !matches(entry)) continue;
            shown++;
            const row = el('div', 'acw-row');
            row.append(entryMain(entry), segControl(overrideOf(String(entry.uid)), async (value) => {
                setOverride(String(entry.uid), value);
                await saveChatOverrides(overrides);
                void applyOverrides();
                render();
            }));
            body.append(row);
        }
        if (!shown) body.append(el('div', 'acw-hint', '还没有参与管理的条目，先到 ① 里勾选。'));
    }

    function renderGlobals(body) {
        if (!globalBooks.length) { body.append(el('div', 'acw-hint', '没有全局启用的世界书。')); return; }
        for (const { name, book } of globalBooks) {
            const block = el('div', 'acw-book');
            const head = el('div', 'acw-book-head');
            const participants = globalParticipants(name);
            const managedCount = book.entries.filter(e => participants[String(e.uid)] === true).length;
            head.append(el('span', 'acw-book-name', name), el('span', 'acw-count', `${managedCount}/${book.entries.length}`));
            const actions = el('span', 'acw-book-actions');
            for (const [label, state] of [['全部开', 'on'], ['全部关', 'off']]) {
                const btn = el('button', 'acf-btn acw-mini', label);
                btn.type = 'button';
                btn.addEventListener('click', async (event) => {
                    event.stopPropagation();
                    for (const entry of book.entries) {
                        if (participants[String(entry.uid)] === true) setOverride(globalOverrideKey(name, entry.uid), state);
                    }
                    await saveChatOverrides(overrides);
                    void applyOverrides();
                    render();
                });
                actions.append(btn);
            }
            const foldId = `book:${name}`;
            const chevron = el('span', 'acw-fold fa-solid ' + (folded.has(foldId) ? 'fa-chevron-right' : 'fa-chevron-down'));
            head.append(actions, chevron);
            head.addEventListener('click', () => {
                if (folded.has(foldId)) folded.delete(foldId); else folded.add(foldId);
                render();
            });
            block.append(head);
            if (!folded.has(foldId)) {
                let shown = 0;
                for (const entry of book.entries) {
                    if (!matches(entry)) continue;
                    shown++;
                    const isParticipant = participants[String(entry.uid)] === true;
                    const row = el('div', 'acw-row acw-row-col');
                    const top = el('div', 'acw-row-top');
                    top.append(entryMain(entry), switchBtn(isParticipant, (on) => {
                        const s = store();
                        if (!s.globalParticipants[name]) s.globalParticipants[name] = {};
                        s.globalParticipants[name][String(entry.uid)] = on;
                        saveStore();
                        void applyOverrides();
                        render();
                    }));
                    row.append(top);
                    if (isParticipant) {
                        const segLine = el('div', 'acw-seg-line');
                        segLine.append(el('span', 'acw-seg-label', '本聊天'), segControl(overrideOf(globalOverrideKey(name, entry.uid)), async (value) => {
                            setOverride(globalOverrideKey(name, entry.uid), value);
                            await saveChatOverrides(overrides);
                            void applyOverrides();
                            render();
                        }));
                        row.append(segLine);
                    }
                    block.append(row);
                }
                if (!shown) block.append(el('div', 'acw-hint', '没有匹配的条目。'));
            }
            body.append(block);
        }
    }

    function render() {
        if (!bodyEl) return;
        bodyEl.innerHTML = '';
        if (countLabel) {
            countLabel.textContent = character?.bookName ? ` · ${character.bookName}` : '';
        }
        const info = el('div', 'acw-info');
        info.textContent = character
            ? `角色：${character.name || '未知'} · 主世界书：${character.bookName || '未绑定'} · 聊天：${getChatId() || '未命名'}`
            : '当前不在角色聊天中，全局世界书部分仍可管理。';
        bodyEl.append(info);
        for (const def of SECTION_DEFS) {
            let countText = '';
            if (def.id === 'participants' && charBook) {
                const p = charParticipants();
                countText = `${charBook.entries.filter(e => p[String(e.uid)] === true).length}/${charBook.entries.length}`;
            } else if (def.id === 'chat') {
                countText = String(Object.keys(overrides).length);
            } else if (def.id === 'globals') {
                countText = String(globalBooks.length);
            }
            const { section, body } = sectionShell(def, countText);
            if (def.id === 'participants') renderParticipants(body);
            else if (def.id === 'chat') renderChat(body);
            else renderGlobals(body);
            bodyEl.append(section);
        }
    }

    function setAllParticipants(on) {
        const p = profile();
        if (!p || !charBook) return;
        for (const entry of charBook.entries) p.participants[String(entry.uid)] = on;
        saveStore();
        void applyOverrides();
        render();
    }

    /* ---------- 窗口 ---------- */

    function buildWindow() {
        win = el('div', 'applecore-floor-window applecore-wb-window');
        win.hidden = true;
        for (const type of ['touchstart', 'touchend', 'pointerdown', 'mousedown', 'click']) {
            win.addEventListener(type, (event) => event.stopPropagation());
        }
        win.addEventListener('click', (event) => { if (event.target === win) closeWindow(); });

        const panel = el('div', 'acf-panel');
        const head = el('div', 'acf-head');
        const title = el('div', 'acf-title', '世界书管理');
        countLabel = el('span', 'acf-count');
        title.append(countLabel);
        const closeBtn = el('button', 'acf-btn acf-close', '✕');
        closeBtn.type = 'button';
        closeBtn.addEventListener('click', closeWindow);
        head.append(title, closeBtn);

        const tools = el('div', 'acf-tools');
        searchInput = el('input', 'acf-search text_pole');
        searchInput.type = 'text';
        searchInput.placeholder = '搜索条目名或关键词';
        searchInput.addEventListener('input', () => { query = searchInput.value.trim().toLowerCase(); render(); });
        searchInput.addEventListener('keydown', (event) => event.stopPropagation());
        tools.append(searchInput);

        bodyEl = el('div', 'acw-body');
        panel.append(head, tools, bodyEl);
        win.append(panel);
        document.body.append(win);
    }

    async function openWindow() {
        if (!win) buildWindow();
        win.hidden = false;
        if (bodyEl) bodyEl.innerHTML = '';
        bodyEl?.append(el('div', 'acw-hint', '加载中…'));
        await refreshData();
        if (win.hidden) return;
        render();
        void applyOverrides();
    }

    function closeWindow() {
        if (win) win.hidden = true;
    }

    /* ---------- 魔法棒入口（与楼层管理器同款注入） ---------- */

    function ensureWandItem() {
        const menu = document.querySelector('#extensionsMenu');
        if (!menu || menu.querySelector(`#${WAND_ID}`)) return !!menu;
        const container = el('div', 'extension_container');
        container.id = WAND_ID;
        const item = el('div', 'list-group-item flex-container flexGap5');
        const icon = el('i', 'fa-solid fa-book-atlas');
        item.append(icon, document.createTextNode('世界书管理'));
        item.addEventListener('click', () => { if (isEnabled()) void openWindow(); });
        container.append(item);
        menu.append(container);
        return true;
    }

    let tries = 0;
    wandTimer = setInterval(() => {
        tries++;
        if (ensureWandItem() || tries >= 40) {
            clearInterval(wandTimer);
            wandTimer = 0;
        }
    }, 500);

    /* ---------- 上下文监控：切角色/切聊天后自动应用（原脚本轮询的轻量版） ---------- */

    const s0 = store();
    if (s0) { adoptLegacyGlobals(s0); saveStore(); }
    lastToken = contextToken();
    void applyOverrides();
    pollTimer = setInterval(() => {
        if (!isEnabled()) return;
        const token = contextToken();
        if (token && token !== lastToken) {
            lastToken = token;
            void applyOverrides();
            if (win && !win.hidden) void openWindow();
        }
    }, 2500);
    const ctx = getCtx();
    const onChatChanged = () => {
        lastToken = contextToken();
        void applyOverrides();
    };
    try { ctx?.eventSource?.on?.(ctx.eventTypes?.CHAT_CHANGED ?? 'chat_changed', onChatChanged); } catch { /* 事件挂不上靠轮询兜底 */ }

    return () => {
        destroyed = true;
        if (wandTimer) clearInterval(wandTimer);
        if (pollTimer) clearInterval(pollTimer);
        try { ctx?.eventSource?.removeListener?.(ctx.eventTypes?.CHAT_CHANGED ?? 'chat_changed', onChatChanged); } catch { /* 已尽力 */ }
        win?.remove();
        document.querySelector(`#${WAND_ID}`)?.remove();
        win = null;
    };
}
