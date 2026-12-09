// 世界书列表 UI 重构（模块 worldbook-ui）：装饰层
//
// 路线：只装饰，不接管渲染。绝不 patch 原生渲染、不替换列表元素；唯一的
// DOM 搬运是把条目自己的参数块挪进条目自己的「其他设置」折叠（同子树内
// 移动，原生按 name 在条目内查询/绑事件，搬完仍找得到）。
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
const FOLD_CLASS = 'applecore-wi-fold';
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
            // uid 三路兜底：条目元素的 uid 属性（ST 建条目时 attr 设置）、
            // 条目元素的 jQuery data（ST 自己的代码读这个）、标题框的 jQuery data
            const uid = entry.getAttribute('uid')
                ?? window.jQuery?.(entry).data('uid')
                ?? window.jQuery?.(entry.querySelector('textarea[name="comment"]')).data('uid')
                ?? window.jQuery?.(select).data('uid');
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

    // ---------- 「其他设置」折叠（展开态只露关键词 + 正文，其余全收进来） ----------
    // 搬运原则：只在条目自己的子树内移动，原生按 name 在条目内查询/绑事件，
    // 搬完仍找得到；原生整表重渲染后折叠随之消失，装饰时重建。

    const MODE_CLASS = 'applecore-wi-mode';
    const TITLE_CLASS = 'applecore-wi-title';

    /** 表单里的标题字段（照效果图）：与条目头的标题框双向同步，改动走标题框的原生事件保存。 */
    function buildTitleField(entry, root) {
        const comment = entry.querySelector('textarea[name="comment"]');
        if (!comment) return;
        let wrap = root.querySelector(`:scope > .${TITLE_CLASS}`);
        if (!wrap) {
            wrap = document.createElement('div');
            wrap.className = TITLE_CLASS;
            wrap.innerHTML = '<small>条目标题 / 备注</small>';
            const input = document.createElement('input');
            input.type = 'text';
            input.className = 'text_pole';
            input.placeholder = '条目标题 / 备注';
            input.addEventListener('input', () => {
                comment.value = input.value;
                comment.dispatchEvent(new Event('input', { bubbles: true }));
                comment.dispatchEvent(new Event('change', { bubbles: true }));
            });
            // 条目头本身是抽屉开关，表单里的输入不能冒泡惊动它（虽然不在头里，保险起见）
            input.addEventListener('click', (e) => e.stopPropagation());
            wrap.append(input);
            root.prepend(wrap);
        }
        const input = wrap.querySelector('input');
        if (input && document.activeElement !== input) input.value = comment.value;
    }

    function syncModeSeg(entry) {
        const seg = entry.querySelector(`.${MODE_CLASS}`);
        const select = entrySelect(entry);
        if (!seg || !select) return;
        const cur = stateOf(select);
        seg.querySelectorAll('button[data-value]').forEach(b => b.classList.toggle('is-active', b.dataset.value === cur));
    }

    /** 触发方式分段钮（照效果图：表单顶部三段，点选走原生保存链，与胶囊同步）。 */
    function buildModeSeg(entry, root) {
        const select = entrySelect(entry);
        if (!select) return;
        let seg = root.querySelector(`:scope > .${MODE_CLASS}`);
        if (!seg) {
            seg = document.createElement('div');
            seg.className = MODE_CLASS;
            seg.innerHTML = '<small>触发方式</small><div class="applecore-wi-seg">'
                + Object.entries(STATES).map(([v, s]) => `<button type="button" data-value="${v}"><span class="applecore-wi-dot ${s.dot}"></span>${s.label}</button>`).join('')
                + '</div>';
            seg.addEventListener('click', (e) => {
                const btn = e.target.closest('button[data-value]');
                if (!btn) return;
                e.stopPropagation();
                setState(select, btn.dataset.value);
                syncModeSeg(entry);
                const pill = entry.querySelector(`.${PILL_CLASS}`);
                if (pill) syncPill(pill, select);
            });
            // 排在标题字段下面、关键词上面（效果图的顺序）
            const titleWrap = root.querySelector(`:scope > .${TITLE_CLASS}`);
            if (titleWrap) titleWrap.after(seg);
            else root.prepend(seg);
        }
        syncModeSeg(entry);
    }

    function buildFold(entry) {
        const form = entry.querySelector('.world_entry_edit');
        if (!form) return; // 编辑表单是点开条目才懒创建的，没建出来就先不折
        const root = form.querySelector(':scope > .flex-container') ?? form;
        buildTitleField(entry, root);
        buildModeSeg(entry, root);
        let fold = root.querySelector(`:scope > .${FOLD_CLASS}`);
        if (!fold) {
            fold = document.createElement('div');
            fold.className = FOLD_CLASS;
            fold.innerHTML = '<button type="button" class="applecore-wi-fold-head"><span>其他设置</span><span class="applecore-wi-fold-chevron">⌄</span></button><div class="applecore-wi-fold-body"></div>';
            root.append(fold);
        } else if (fold !== root.lastElementChild) {
            root.append(fold); // 永远钉在表单最底下
        }
        const body = fold.querySelector('.applecore-wi-fold-body');
        const move = (el) => { if (el && el.parentElement !== body) body.append(el); };

        move(entry.querySelector('.WIEnteryHeaderControls')); // 位置/深度/顺序/概率（在条目头里）
        move(root.querySelector('[name="perEntryOverridesBlock"]')); // 扫描深度等覆盖项
        const recursion = entry.querySelector('[name="contentAndCharFilterBlock"] .justifySpaceBetween > .flex-container');
        if (recursion && recursion.parentElement !== body) {
            recursion.classList.add('applecore-wi-recursion');
            move(recursion); // 递归四项从正文标题行里抠出来
        }
        // 组行 / 角色过滤行 / 底部控件：把锚点所在的最顶层块整块搬
        const topBlock = (anchor) => {
            let el = anchor;
            while (el && el.parentElement !== root) el = el.parentElement;
            return el;
        };
        for (const sel of ['input[name="group"]', 'select[name="characterFilter"]', '[name="WIEntryBottomControls"]']) {
            const anchor = root.querySelector(sel);
            if (anchor && !anchor.closest(`.${FOLD_CLASS}`)) move(topBlock(anchor));
        }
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

        buildFold(entry);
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
        const foldTargets = ['input[name="group"]', 'select[name="characterFilter"]', '[name="WIEntryBottomControls"]', '[name="perEntryOverridesBlock"]'];
        return [...popup.querySelectorAll('#world_popup_entries_list > .world_entry')].some(e =>
            !e.querySelector(`.${PILL_CLASS}`)
            // 表单已建出来但折叠还没建/位置组还没搬，也要补装饰
            || (e.querySelector('.world_entry_edit') && (!e.querySelector(`.${FOLD_CLASS}`) || !!e.querySelector('.inline-drawer-header .WIEnteryHeaderControls')))
            // 表单是分段异步建完的：晚到的块落在折叠外面的，要补搬
            || foldTargets.some(sel => {
                const el = e.querySelector(sel);
                return el && !el.closest(`.${FOLD_CLASS}`);
            }));
    };

    // 表单是点开条目后异步懒建的：观察者之外，点开/收起后再补几次扫，
    // 专门把「表单已出现但折叠还没建/块晚到」的条目补上（buildFold 幂等）
    function sweepForms() {
        if (destroyed || !isEnabled()) return;
        document.querySelectorAll('#world_popup_entries_list > .world_entry').forEach(entry => {
            if (entry.querySelector('.world_entry_edit')) buildFold(entry);
        });
        fillPreviews();
    }

    function onToggleSweep(event) {
        if (!event.target.closest?.('.world_entry .inline-drawer-toggle')) return;
        setTimeout(sweepForms, 350);
        setTimeout(sweepForms, 900);
        setTimeout(sweepForms, 1600);
        setTimeout(sweepForms, 2500);
    }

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
        syncModeSeg(entry);
        // 表单里的标题字段跟条目头标题保持一致（在表单里改的除外，那个正聚焦着）
        const titleInput = entry.querySelector(`.${TITLE_CLASS} input`);
        const comment = entry.querySelector('textarea[name="comment"]');
        if (titleInput && comment && document.activeElement !== titleInput) titleInput.value = comment.value;
    }

    // 折叠头点击：只切换折叠自身，不惊动条目抽屉
    function onFoldClick(event) {
        const head = event.target.closest?.('.applecore-wi-fold-head');
        if (!head) return;
        event.stopPropagation();
        head.closest(`.${FOLD_CLASS}`)?.classList.toggle('is-open');
    }

    document.addEventListener('click', onPillClick, true);
    document.addEventListener('click', onFoldClick);
    document.addEventListener('click', onToggleSweep);
    document.addEventListener('change', onEntrySync, true);
    document.addEventListener('input', onEntrySync, true);
    observer.observe(document.body, { childList: true, subtree: true });
    decorate();

    return function destroy() {
        destroyed = true;
        observer.disconnect();
        clearTimeout(observerTimer);
        document.removeEventListener('click', onPillClick, true);
        document.removeEventListener('click', onFoldClick);
        document.removeEventListener('click', onToggleSweep);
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
        // 折叠不拆：模块关掉后原生重渲染会自然恢复原布局，折叠里的控件仍在条目内可用
    };
}
