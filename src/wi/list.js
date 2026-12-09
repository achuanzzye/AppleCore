// 世界书列表 UI 重构（模块 worldbook-ui）：装饰层
//
// 只做三件事，绝不 patch 原生渲染、不替换列表元素、不搬原生节点：
//   1. 给 #world_popup 加作用域类 applecore-wi-on（排版样式全在 style.css 该作用域下：
//      参数组换行降到第二行、数字框收窄、卡片留白——治横滚和拥挤）；
//   2. 给每条条目头贴一颗状态胶囊（圆点 + 人话标签，学 st-mate 的按钮化写法），
//      原生状态 select 视觉隐藏（CSS），胶囊点击 = 程序化改 select 的值 + 触发
//      原生 input 事件，走 ST 自己的保存链（handleEntryStateSelectorHelper）；
//   3. 胶囊点击只在蓝（常驻）↔绿（关键词）之间循环；向量态不进循环（st-mate
//      点胶囊会把向量条目静默改成蓝灯，这个坑不抄）——向量条目点胶囊开一个
//      三态小菜单，用户明确选了才改。
//
// 装饰是无状态的：原生整表重渲染后胶囊随之消失，观察者重新贴即可，不需要
// 跨渲染追踪条目 uid，也没有任何会在渲染空窗被清掉的数据。

const PILL_CLASS = 'applecore-wi-pill';
const MENU_ID = 'applecore_wi_state_menu';
const STATES = {
    constant: { label: '一直生效', dot: 'is-constant' },
    normal: { label: '提到词触发', dot: 'is-keyword' },
    vectorized: { label: '向量触发', dot: 'is-vector' },
};
const CYCLE = { constant: 'normal', normal: 'constant' }; // 向量不进循环

export function initWorldbookUi({ isEnabled }) {
    let destroyed = false;
    let decorating = false;

    const $popup = () => document.querySelector('#world_popup');
    const $list = () => document.querySelector('#world_popup_entries_list');
    const stateOf = (select) => (STATES[select?.value] ? select.value : 'normal');

    // ---------- 胶囊 ----------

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

    function syncEntryPill(entry) {
        const select = entry?.querySelector('select[name="entryStateSelector"]');
        const pill = entry?.querySelector(`.${PILL_CLASS}`);
        if (select && pill) syncPill(pill, select);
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
            syncPill(pill, select);
            closeMenu();
        });
        document.body.append(menu);
        const r = pill.getBoundingClientRect();
        menu.style.top = `${Math.min(r.bottom + 4, window.innerHeight - 150)}px`;
        menu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 170))}px`;
    }

    // ---------- 装饰 ----------

    function decorate() {
        if (decorating || destroyed || !isEnabled()) return;
        const popup = $popup();
        if (!popup) return;
        decorating = true;
        try {
            popup.classList.add('applecore-wi-on');
            popup.querySelectorAll('#world_popup_entries_list > .world_entry').forEach(entry => {
                const select = entry.querySelector('select[name="entryStateSelector"]');
                if (!select) return;
                const pill = entry.querySelector(`.${PILL_CLASS}`) ?? buildPill(select);
                syncPill(pill, select);
            });
        } finally {
            decorating = false;
        }
    }

    const needsDecorate = () => {
        const popup = $popup();
        if (!popup || destroyed) return false;
        if (!popup.classList.contains('applecore-wi-on')) return !!$list();
        return !!popup.querySelector('#world_popup_entries_list > .world_entry select[name="entryStateSelector"]')
            && ![...popup.querySelectorAll('#world_popup_entries_list > .world_entry')].every(e => e.querySelector(`.${PILL_CLASS}`));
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

    // ---------- 事件 ----------

    // 胶囊点击挂捕获阶段：条目头本身是抽屉开关，冒泡上去会把条目折叠/展开，
    // 必须在事件到达条目头之前拦下（原生 select 自己也是 stopPropagation 的）
    function onPillClick(event) {
        const pill = event.target.closest?.(`.${PILL_CLASS}`);
        if (!pill) {
            if (!event.target.closest?.(`#${MENU_ID}`)) closeMenu();
            return;
        }
        event.stopPropagation();
        event.preventDefault();
        const entry = pill.closest('.world_entry');
        const select = entry?.querySelector('select[name="entryStateSelector"]');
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

    // 原生侧改了 select（比如 ST 自己同步状态）时，胶囊跟着变
    function onSelectSync(event) {
        const select = event.target;
        if (!select.matches?.('select[name="entryStateSelector"]')) return;
        syncEntryPill(select.closest('.world_entry'));
    }

    document.addEventListener('click', onPillClick, true);
    document.addEventListener('change', onSelectSync, true);
    document.addEventListener('input', onSelectSync, true);
    observer.observe(document.body, { childList: true, subtree: true });
    decorate();

    return function destroy() {
        destroyed = true;
        observer.disconnect();
        clearTimeout(observerTimer);
        document.removeEventListener('click', onPillClick, true);
        document.removeEventListener('change', onSelectSync, true);
        document.removeEventListener('input', onSelectSync, true);
        closeMenu();
        $popup()?.classList.remove('applecore-wi-on');
        document.querySelectorAll(`.${PILL_CLASS}`).forEach(el => el.remove());
    };
}
