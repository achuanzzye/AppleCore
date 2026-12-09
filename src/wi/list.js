// 世界书列表 UI 重构（模块 worldbook-ui）：装饰层
//
// 路线：只装饰，不接管。绝不 patch 原生渲染、不替换列表元素、不搬原生节点。
// 观感目标（排版学 st-mate、配色贴原生）：
//   1. #world_popup / #WorldInfo 加作用域类 applecore-wi-on，整页样式在
//      style.css 该作用域下：全页控件统一 34px 高、卡片化、参数组在展开时
//      才出现（收起态靠 CSS :has(箭头.down) 把参数组藏掉，不动 DOM）；
//   2. 每条条目头贴三件装饰（都跟着原生元素走，原生重渲染后重贴）：
//      - 状态胶囊：圆点 + 人话标签，替代 🔵🟢🔗 下拉（原生 select 视觉隐藏，
//        保存链还走它）；点胶囊蓝↔绿循环，向量态开三态菜单（不抄 st-mate
//        点胶囊把向量条目静默改蓝灯的坑）；
//      - 位置徽章：@D0 SYS 这类短标签，读 position/depth 现算；
//      - 正文预览：收起时在标题下显示正文第一行（数据走 loadWorldInfo，
//        按条目 uid 对位；拿不到就不显示）。
//
// 装饰无状态、幂等：原生整表重渲染后装饰随之消失，观察者重新贴即可；
// 预览数据只是缓存，渲染空窗不会清掉任何用户数据。

import { getCtx } from '../wb/st.js';

const PILL_CLASS = 'applecore-wi-pill';
const BADGE_CLASS = 'applecore-wi-badge';
const PREVIEW_CLASS = 'applecore-wi-preview';
const MENU_ID = 'applecore_wi_state_menu';
const STATES = {
    constant: { label: '一直生效', dot: 'is-constant' },
    normal: { label: '提到词触发', dot: 'is-keyword' },
    vectorized: { label: '向量触发', dot: 'is-vector' },
};
const CYCLE = { constant: 'normal', normal: 'constant' }; // 向量不进循环
const POSITION_SHORT = { 0: '↑Char', 1: '↓Char', 5: '↑EM', 6: '↓EM', 2: '↑AN', 3: '↓AN', 7: 'Outlet' };
const ROLE_SHORT = { 0: 'SYS', 1: 'USR', 2: 'AI' };

export function initWorldbookUi({ isEnabled }) {
    let destroyed = false;
    let decorating = false;

    const $popup = () => document.querySelector('#world_popup');
    const $drawer = () => document.querySelector('#WorldInfo');
    const stateOf = (select) => (STATES[select?.value] ? select.value : 'normal');
    const entrySelect = (entry) => entry?.querySelector('select[name="entryStateSelector"]');

    // ---------- 状态胶囊 ----------

    function buildPill(select) {
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = PILL_CLASS;
        pill.innerHTML = '<span class="applecore-wi-dot"></span><span class="applecore-wi-pill-label"></span>';
        select.after(pill);
        syncPill(pill, select);
        return pill;
    }

    function syncPill(pill, select) {
        const state = stateOf(select);
        pill.dataset.state = state;
        const dot = pill.querySelector('.applecore-wi-dot');
        if (dot) dot.className = `applecore-wi-dot ${STATES[state].dot}`;
        const label = pill.querySelector('.applecore-wi-pill-label');
        if (label) label.textContent = STATES[state].label;
        pill.title = state === 'vectorized'
            ? '向量触发（点击选择触发方式）'
            : '点击切换触发方式（常驻 / 关键词）';
    }

    /** 走原生保存链改状态：改 select 的值并触发它的 input 处理器。 */
    function setState(select, value) {
        const $ = window.jQuery;
        if ($) $(select).val(value).trigger('input');
        else {
            select.value = value;
            select.dispatchEvent(new Event('input', { bubbles: true }));
            select.dispatchEvent(new Event('change', { bubbles: true }));
        }
    }

    // ---------- 位置徽章 ----------

    function badgeText(entry) {
        const posSel = entry.querySelector('select[name="position"]');
        if (!posSel) return '';
        if (posSel.value === '4') {
            const opt = posSel.options[posSel.selectedIndex];
            const role = ROLE_SHORT[opt?.dataset.role ?? '0'] ?? 'SYS';
            const depth = entry.querySelector('input[name="depth"]')?.value ?? '0';
            return `@D${depth} ${role}`;
        }
        return POSITION_SHORT[posSel.value] ?? '';
    }

    function syncBadge(entry) {
        const badge = entry.querySelector(`.${BADGE_CLASS}`);
        if (!badge) return;
        const text = badgeText(entry);
        badge.textContent = text;
        badge.style.display = text ? '' : 'none';
    }

    // ---------- 正文预览（loadWorldInfo 数据，按 uid 对位） ----------

    let bookCache = { name: null, entries: null, promise: null };

    function currentBookName() {
        return document.querySelector('#world_editor_select')?.value || '';
    }

    async function ensureBookData() {
        const name = currentBookName();
        if (!name) return null;
        if (bookCache.name === name && bookCache.entries) return bookCache.entries;
        if (bookCache.name === name && bookCache.promise) return bookCache.promise;
        const ctx = getCtx();
        if (typeof ctx?.loadWorldInfo !== 'function') return null;
        const promise = Promise.resolve(ctx.loadWorldInfo(name))
            .then(data => {
                if (bookCache.name !== name || destroyed) return null;
                bookCache.entries = data?.entries ?? null;
                bookCache.promise = null;
                return bookCache.entries;
            })
            .catch(() => null);
        bookCache = { name, entries: null, promise };
        return promise;
    }

    function fillPreviews() {
        const entries = bookCache.entries;
        if (!entries || destroyed) return;
        document.querySelectorAll('#world_popup_entries_list > .world_entry').forEach(entry => {
            const preview = entry.querySelector(`.${PREVIEW_CLASS}`);
            const select = entrySelect(entry);
            if (!preview || !select) return;
            // uid 的权威载体是条目元素本身（ST 自己的排序代码就读它），select 上的只是备选
            const uid = window.jQuery?.(entry).data('uid') ?? window.jQuery?.(select).data('uid');
            const content = uid != null ? entries[uid]?.content : null;
            const line = typeof content === 'string'
                ? content.split('\n').map(s => s.trim()).find(s => s.length > 0) ?? ''
                : '';
            preview.textContent = line;
            preview.style.display = line ? '' : 'none';
        });
    }

    function refreshPreviews() {
        if (bookCache.entries) fillPreviews();
        else ensureBookData().then(() => fillPreviews());
    }

    // ---------- 三态菜单（只给向量条目改状态用） ----------

    function closeMenu() {
        document.getElementById(MENU_ID)?.remove();
    }

    function openMenu(pill, select) {
        closeMenu();
        const menu = document.createElement('div');
        menu.id = MENU_ID;
        const current = stateOf(select);
        menu.innerHTML = Object.entries(STATES).map(([value, s]) =>
            `<div class="applecore-wi-menu-item" data-value="${value}">
                <span class="applecore-wi-dot ${s.dot}"></span><span>${s.label}</span>
                ${value === current ? '<span class="applecore-wi-menu-check">✓</span>' : ''}
            </div>`).join('');
        // ST 抽屉自动关闭：菜单挂 body，必须把整套指针事件都拦在菜单内
        for (const type of ['touchstart', 'touchend', 'pointerdown', 'mousedown', 'click']) {
            menu.addEventListener(type, (e) => e.stopPropagation());
        }
        menu.addEventListener('click', (e) => {
            const item = e.target.closest('.applecore-wi-menu-item');
            if (!item) return;
            setState(select, item.dataset.value);
            const entry = pill.closest('.world_entry');
            const p = entry?.querySelector(`.${PILL_CLASS}`);
            if (p) syncPill(p, select);
            closeMenu();
        });
        document.body.append(menu);
        const r = pill.getBoundingClientRect();
        menu.style.top = `${Math.min(r.bottom + 4, window.innerHeight - 150)}px`;
        menu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 170))}px`;
    }

    // ---------- 装饰 ----------

    function decorateEntry(entry) {
        const select = entrySelect(entry);
        if (!select) return;
        if (!entry.querySelector(`.${PILL_CLASS}`)) buildPill(select);
        else syncPill(entry.querySelector(`.${PILL_CLASS}`), select);

        const titleBox = entry.querySelector('.WIEntryTitleAndStatus');
        if (titleBox && !entry.querySelector(`.${BADGE_CLASS}`)) {
            const badge = document.createElement('span');
            badge.className = BADGE_CLASS;
            titleBox.append(badge);
        }
        syncBadge(entry);

        const header = entry.querySelector('.inline-drawer-header');
        const thin = entry.querySelector('.world_entry_thin_controls');
        if (header && thin && !entry.querySelector(`.${PREVIEW_CLASS}`)) {
            const preview = document.createElement('div');
            preview.className = PREVIEW_CLASS;
            preview.style.display = 'none';
            thin.after(preview);
        }
    }

    function decorate() {
        if (decorating || destroyed || !isEnabled()) return;
        const popup = $popup();
        if (!popup) return;
        decorating = true;
        try {
            popup.classList.add('applecore-wi-on');
            $drawer()?.classList.add('applecore-wi-on');
            popup.querySelectorAll('#world_popup_entries_list > .world_entry').forEach(decorateEntry);
            refreshPreviews();
        } finally {
            decorating = false;
        }
    }

    const needsDecorate = () => {
        const popup = $popup();
        if (!popup || destroyed) return false;
        if (!popup.classList.contains('applecore-wi-on')) return !!popup.querySelector('#world_popup_entries_list');
        return [...popup.querySelectorAll('#world_popup_entries_list > .world_entry')].some(e => !e.querySelector(`.${PILL_CLASS}`));
    };

    let observerTimer = null;
    const observer = new MutationObserver(() => {
        if (decorating || destroyed) return;
        // 装饰无状态、幂等，原生重渲染后在绘制前同步补上，不等防抖（预设闪烁的教训）
        if (needsDecorate()) {
            decorate();
            return;
        }
        clearTimeout(observerTimer);
        observerTimer = setTimeout(() => { if (needsDecorate()) decorate(); }, 60);
    });

    // 世界书被保存后预览数据过期，清缓存重拉
    const ctx = getCtx();
    const onWorldInfoUpdated = () => {
        bookCache = { name: currentBookName(), entries: null, promise: null };
        refreshPreviews();
    };
    try {
        if (ctx?.eventSource && ctx.eventTypes?.WORLDINFO_UPDATED) {
            ctx.eventSource.on(ctx.eventTypes.WORLDINFO_UPDATED, onWorldInfoUpdated);
        }
    } catch { /* 事件拿不到就算了，预览靠换书/重渲染刷新 */ }

    // ---------- 事件 ----------

    // 胶囊点击挂捕获阶段：条目头本身是抽屉开关，必须在事件到达条目头之前拦下
    // （原生 select 自己也是 stopPropagation 的）
    function onPillClick(event) {
        const pill = event.target.closest?.(`.${PILL_CLASS}`);
        if (!pill) {
            if (!event.target.closest?.(`#${MENU_ID}`)) closeMenu();
            return;
        }
        event.stopPropagation();
        event.preventDefault();
        const entry = pill.closest('.world_entry');
        const select = entrySelect(entry);
        if (!select) return;
        const state = stateOf(select);
        if (state === 'vectorized') {
            openMenu(pill, select);
            return;
        }
        closeMenu();
        setState(select, CYCLE[state]);
        syncPill(pill, select);
    }

    // 原生侧改了条目里的任何控件（状态/位置/深度），胶囊与徽章跟着变
    function onEntrySync(event) {
        const el = event.target;
        if (!el.closest?.('.world_entry')) return;
        const entry = el.closest('.world_entry');
        const select = entrySelect(entry);
        const pill = entry.querySelector(`.${PILL_CLASS}`);
        if (select && pill) syncPill(pill, select);
        syncBadge(entry);
    }

    document.addEventListener('click', onPillClick, true);
    document.addEventListener('change', onEntrySync, true);
    document.addEventListener('input', onEntrySync, true);
    observer.observe(document.body, { childList: true, subtree: true });
    decorate();

    return function destroy() {
        destroyed = true;
        observer.disconnect();
        clearTimeout(observerTimer);
        document.removeEventListener('click', onPillClick, true);
        document.removeEventListener('change', onEntrySync, true);
        document.removeEventListener('input', onEntrySync, true);
        try {
            if (ctx?.eventSource && ctx.eventTypes?.WORLDINFO_UPDATED) {
                ctx.eventSource.removeListener?.(ctx.eventTypes.WORLDINFO_UPDATED, onWorldInfoUpdated);
            }
        } catch { /* ignore */ }
        closeMenu();
        $popup()?.classList.remove('applecore-wi-on');
        $drawer()?.classList.remove('applecore-wi-on');
        document.querySelectorAll(`.${PILL_CLASS}, .${BADGE_CLASS}, .${PREVIEW_CLASS}`).forEach(el => el.remove());
    };
}
