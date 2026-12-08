// 预设列表的分组装饰层。
//
// 不变量（最重要）：我们只「装饰」原生列表，绝不接管它——
//   不补丁 promptManager 的任何 render 方法、不替换 #completion_prompt_manager_list 元素本身、
//   不阻止原生重渲染。切换预设时 ST 会自己重渲染条目，我们要做的只是等它渲染完，
//   再按新预设的分组数据重新装饰一遍。这正是柏宝箱分组会弄坏预设切换刷新的地方，我们绕开。
//
// 手法：分组头是插进同一个 <ul> 的 <li>；成员归属是「位置式」的（分段模型）——
//   头之后、下一个头之前的条目属于该头。条目拖拽用原生 jQuery UI sortable，拖完按 DOM
//   位置重算归属；整组拖拽走拖柄上的指针事件，但拖动全程不搬节点，只画一条落点
//   指示线，松手才一次性搬整段（实时搬节点会和原生 sortable、我们自己的重装饰打架，
//   实测表现为分组先跳到末尾、只能一条条挪）。另外把分组头写进 sortable 的 cancel
//   选项、并在列表捕获阶段拦下拖柄的 pointerdown/touchstart，不让原生 sortable
//   把分组头也当成可拖条目抢走手势。
//   分组名一律行内编辑（不用 ST 弹窗，它的 INPUT 类型在 TT 上是坏的），删除用两步确认。

import { getPresetChangedEventName, getPromptOrder, getPresetName, onStEvent, savePromptOrder } from './st.js';

const LIST_ID = 'completion_prompt_manager_list';
const TOOLBAR_ID = 'applecore_group_toolbar';
const MENU_ID = 'applecore_group_menu';
const HEADER_CLASS = 'applecore-group-header';

const $list = () => document.getElementById(LIST_ID);

function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** 当前条目顺序：优先 promptManager 的活数组，拿不到时读 DOM。 */
function currentOrderIds() {
    const order = getPromptOrder();
    if (order?.length) return order.map(e => e.identifier).filter(Boolean);
    return [...($list()?.querySelectorAll('li[data-pm-identifier]') ?? [])].map(li => li.dataset.pmIdentifier);
}

function readSegments(list) {
    const segments = [];
    for (const el of list.children) {
        if (el.classList.contains(HEADER_CLASS)) segments.push({ type: 'header', groupId: el.dataset.groupId, el });
        else if (el.dataset.pmIdentifier) segments.push({ type: 'prompt', promptId: el.dataset.pmIdentifier, el });
    }
    return segments;
}

/** 让 promptManager 的顺序与 DOM 顺序一致（拖拽/移动后调用），并重新落遮罩。 */
function syncApiOrder(state) {
    const list = $list();
    const order = getPromptOrder();
    if (!list || !order) return;
    const ids = readSegments(list).filter(s => s.type === 'prompt').map(s => s.promptId);
    const byId = new Map(order.map(e => [e.identifier, e]));
    if (ids.length === order.length && ids.every(id => byId.has(id))) {
        order.splice(0, order.length, ...ids.map(id => byId.get(id)));
        savePromptOrder();
    }
    state.applyMask(order);
}

export function initList({ state, autosave }) {
    let decorating = false;
    let destroyed = false;
    let groupDrag = null; // 拖柄指针拖拽：{ pointerId, grip, header, segment: [el], startY, dragging, blocks, target, markedEl }
    let sortableCancelOriginal; // undefined = 还没接管过原生 sortable 的 cancel 选项；destroy 时原样还回去
    let gripListEl = null; // 已经挂上捕获阶段拖柄监听的列表元素（destroy 时摘掉）

    // 自动保存审计：schedule() 只许从这里（afterMutation）出去，而 afterMutation 只被
    // 真正的用户改动调用——分组新建/改名/删除/开关/折叠/移动、条目菜单动作、拖拽结算。
    // decorate()、MutationObserver 回调、切预设处理、加载归位都绝不许调它：
    // 否则切预设约 1 秒后会多出一次「保存→重渲染」，列表刷新两次（实测 bug）。
    const afterMutation = () => {
        syncApiOrder(state);
        state.save();
        decorate();
        autosave.schedule();
    };

    /** 位置变了（拖拽 / 整组移动 / 条目上下移）之后：先按 DOM 位置重算归属，再走常规收尾。 */
    const afterPositionChange = () => {
        const list = $list();
        if (list) state.recomputeFromSegments(readSegments(list));
        afterMutation();
    };

    // ---------- 加载与归位 ----------

    function ensureLoaded() {
        if (state.presetName !== getPresetName()) {
            state.load(currentOrderIds());
            state.normalizedOnce = false;
        }
    }

    /**
     * 首次为某个预设启用分组时，把同组成员聚拢成段（只做一次，会话内）。
     * 注意：这里改了条目顺序也绝不调 autosave.schedule()。它不只在「用户刚打开模块」时跑，
     * 切预设后的重装饰也会走到——在那种路径上 schedule 就会变成切换后 1 秒的一次假保存。
     * 归位的结果先靠 state.save() 写进预设的内存 extensions，下一次真正的编辑触发
     * 自动保存时自然会一起落盘。
     */
    function firstEnableNormalise() {
        if (state.normalizedOnce) return;
        state.normalizedOnce = true;
        const ids = currentOrderIds();
        const wanted = state.segmentNormalizedOrder(ids);
        if (!wanted) return;
        const order = getPromptOrder();
        const list = $list();
        if (order) {
            const byId = new Map(order.map(e => [e.identifier, e]));
            order.splice(0, order.length, ...wanted.map(id => byId.get(id)));
            savePromptOrder();
        }
        if (list) {
            const nodes = new Map([...list.querySelectorAll('li[data-pm-identifier]')].map(li => [li.dataset.pmIdentifier, li]));
            for (const id of wanted) { const li = nodes.get(id); if (li) list.append(li); }
        }
    }

    // ---------- 装饰 ----------

    function buildHeader(group, count) {
        const li = document.createElement('li');
        li.className = HEADER_CLASS + (group.enabled ? '' : ' applecore-group-off');
        li.dataset.groupId = group.id;
        // 一整行：[拖柄][折叠箭头][名字][条数][动作簇：上移/下移/整组开关/重命名/删除]
        // 整组开关用图标（和酒馆助手的脚本分组一致），不用 checkbox——主题的卡片样式会把它挤变形。
        li.innerHTML = `
            <span class="applecore-group-grip fa-solid fa-grip-vertical" title="拖动整组"></span>
            <span class="applecore-group-chevron fa-solid ${group.collapsed ? 'fa-chevron-right' : 'fa-chevron-down'}"></span>
            <span class="applecore-group-name" title="点击重命名">${escapeHtml(group.name)}</span>
            <span class="applecore-group-count">${count}</span>
            <span class="applecore-group-actions">
                <span class="applecore-group-move" data-dir="-1" title="整组上移"><i class="fa-solid fa-arrow-up"></i></span>
                <span class="applecore-group-move" data-dir="1" title="整组下移"><i class="fa-solid fa-arrow-down"></i></span>
                <span class="applecore-group-toggle" title="整组开关"><i class="fa-solid ${group.enabled ? 'fa-toggle-on' : 'fa-toggle-off'}"></i></span>
                <span class="applecore-group-rename" title="重命名"><i class="fa-solid fa-pen"></i></span>
                <span class="applecore-group-delete" title="删除分组（条目保留）"><i class="fa-solid fa-trash-can"></i></span>
            </span>`;
        return li;
    }

    // ---------- 分组名行内编辑（不用任何弹窗） ----------
    // ST 的通用弹窗在 TT 上拿不到正确的 POPUP_TYPE，输入框是坏的；
    // 改成直接在分组头里把名字换成输入框：回车/失焦提交，Esc 取消（新建组取消则保留默认名）。

    function startInlineEdit(headerEl, { isNew = false } = {}) {
        const group = state.groupById(headerEl?.dataset.groupId);
        const nameEl = headerEl?.querySelector('.applecore-group-name');
        if (!group || !nameEl || nameEl.querySelector('input')) return;
        const oldName = group.name;
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'text_pole applecore-group-name-edit';
        input.value = oldName;
        nameEl.textContent = '';
        nameEl.append(input);
        input.focus();
        input.select();
        let done = false;
        const finish = (commit) => {
            if (done) return;
            done = true;
            const value = input.value.trim();
            if (commit && value && value !== oldName) {
                state.renameGroup(group.id, value);
                nameEl.textContent = value;
                afterMutation();
            } else {
                // 取消（含新建组按 Esc）：恢复原名，新建组即保留默认名「未命名分组」
                nameEl.textContent = oldName;
            }
        };
        input.addEventListener('keydown', (ev) => {
            ev.stopPropagation(); // 别让 ST 的全局热键 / sortable 掺和
            if (ev.key === 'Enter') { ev.preventDefault(); finish(true); input.blur(); }
            else if (ev.key === 'Escape') { ev.preventDefault(); finish(false); input.blur(); }
        });
        input.addEventListener('blur', () => finish(true));
        // 输入框上的指针/点击只属于输入本身，不许冒泡成拖拽或折叠
        for (const type of ['click', 'pointerdown', 'mousedown']) {
            input.addEventListener(type, ev => ev.stopPropagation());
        }
    }

    // ---------- 删除分组：两步确认（不用弹窗） ----------

    function disarmDelete(header) {
        if (!header) return;
        if (header.dataset.deleteArmTimer) {
            clearTimeout(Number(header.dataset.deleteArmTimer));
            delete header.dataset.deleteArmTimer;
        }
        header.classList.remove('applecore-group-delete-arm');
        const del = header.querySelector('.applecore-group-delete');
        if (del) {
            del.innerHTML = '<i class="fa-solid fa-trash-can"></i>';
            del.title = '删除分组（条目保留）';
        }
    }

    function handleDeleteClick(header, group) {
        if (header.classList.contains('applecore-group-delete-arm')) {
            disarmDelete(header);
            if (!group.enabled) state.setGroupEnabled(group.id, true, getPromptOrder()); // 先恢复成员自身开关再删组
            state.deleteGroup(group.id);
            afterMutation();
            return;
        }
        header.classList.add('applecore-group-delete-arm');
        const del = header.querySelector('.applecore-group-delete');
        if (del) {
            del.innerHTML = '<i class="fa-solid fa-check"></i>';
            del.title = '再点一次删除分组';
        }
        header.dataset.deleteArmTimer = String(setTimeout(() => disarmDelete(header), 2500));
    }

    function ensureToolbar(list) {
        let bar = document.getElementById(TOOLBAR_ID);
        if (!bar) {
            bar = document.createElement('div');
            bar.id = TOOLBAR_ID;
            bar.innerHTML = `<button type="button" class="menu_button applecore-group-new"><i class="fa-solid fa-folder-plus"></i> 新建分组</button>`;
            list.parentElement?.insertBefore(bar, list);
        }
    }

    function decorate() {
        const list = $list();
        if (!list || decorating || destroyed) return;
        decorating = true;
        try {
            ensureLoaded();
            firstEnableNormalise();
            const ids = currentOrderIds();
            state.normalize(ids);
            state.applyMask(getPromptOrder());

            list.querySelectorAll(`.${HEADER_CLASS}`).forEach(el => el.remove());
            ensureToolbar(list);

            const items = new Map([...list.querySelectorAll('li[data-pm-identifier]')].map(li => [li.dataset.pmIdentifier, li]));
            for (const group of state.groups) {
                const members = state.membersOf(group.id, ids);
                const header = buildHeader(group, members.length);
                const anchor = members.length ? items.get(members[0]) : null;
                if (anchor) anchor.before(header);
                else list.append(header); // 空组先挂在列表末尾，有条目进来后按位置走
            }
            for (const [id, li] of items) {
                const gid = state.groupOf(id);
                const group = gid ? state.groupById(gid) : null;
                li.classList.add('applecore-decorated');
                li.classList.toggle('applecore-group-member', !!group);
                li.classList.toggle('applecore-member-collapsed', !!group?.collapsed);
                li.classList.toggle('applecore-member-group-off', !!group && !group.enabled);
                if (group) li.dataset.groupId = gid; else delete li.dataset.groupId;
                if (!li.querySelector('.applecore-group-btn')) {
                    const btn = document.createElement('span');
                    btn.className = 'applecore-group-btn fa-solid fa-layer-group';
                    btn.title = '分组';
                    (li.querySelector('.prompt_manager_prompt_controls') ?? li).append(btn);
                }
            }
            // 没有原生 sortable 时显示上下移按钮兜底（CSS 控制显隐）
            const hasSortable = !!window.jQuery?.(list).data('ui-sortable');
            list.classList.toggle('applecore-no-sortable', !hasSortable);
            if (hasSortable) excludeHeadersFromSortable(list);
            ensureGripCapture();
        } finally {
            decorating = false;
        }
    }

    // ---------- 条目菜单 ----------

    function closeMenu() { document.getElementById(MENU_ID)?.remove(); }

    function openMenu(anchor, promptId) {
        closeMenu();
        const menu = document.createElement('div');
        menu.id = MENU_ID;
        menu.dataset.promptId = promptId;
        const current = state.groupOf(promptId);
        const rows = state.groups.map(g =>
            `<div class="applecore-menu-item" data-action="move" data-group-id="${g.id}">${g.id === current ? '✓ ' : ''}移动到「${escapeHtml(g.name)}」</div>`).join('');
        menu.innerHTML = `
            ${rows}
            ${current ? '<div class="applecore-menu-item" data-action="out">移出分组</div>' : ''}
            <div class="applecore-menu-item" data-action="create">以此条目创建分组</div>
            <div class="applecore-menu-item" data-action="up">上移</div>
            <div class="applecore-menu-item" data-action="down">下移</div>`;
        document.body.append(menu);
        const rect = anchor.getBoundingClientRect();
        menu.style.top = `${Math.min(rect.bottom + 4, window.innerHeight - menu.offsetHeight - 8)}px`;
        menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - menu.offsetWidth - 8))}px`;
    }

    /** 把某个条目节点移到目标组的段尾（或原组段尾之外 = 移出）。位置式归属靠这一步对齐。 */
    function moveItemNode(promptId, targetGroupId) {
        const list = $list();
        const li = list?.querySelector(`li[data-pm-identifier="${CSS.escape(promptId)}"]`);
        if (!list || !li) return;
        const segments = readSegments(list);
        if (targetGroupId) {
            const members = segments.filter(s => s.type === 'prompt' && state.groupOf(s.promptId) === targetGroupId && s.promptId !== promptId);
            const header = segments.find(s => s.type === 'header' && s.groupId === targetGroupId);
            const anchor = members[members.length - 1]?.el ?? header?.el;
            anchor?.after(li);
        } else {
            const oldGroup = state.groupOf(promptId);
            const members = segments.filter(s => s.type === 'prompt' && state.groupOf(s.promptId) === oldGroup && s.promptId !== promptId);
            const last = members[members.length - 1]?.el;
            if (last && last !== li) last.after(li);
        }
    }

    function onMenuClick(e) {
        const item = e.target.closest?.('.applecore-menu-item');
        if (!item) { if (!e.target.closest?.(`#${MENU_ID}`)) closeMenu(); return; }
        const promptId = document.getElementById(MENU_ID)?.dataset.promptId;
        const action = item.dataset.action;
        closeMenu();
        if (!promptId) return;
        const list = $list();
        const li = list?.querySelector(`li[data-pm-identifier="${CSS.escape(promptId)}"]`);
        if (action === 'move') {
            moveItemNode(promptId, item.dataset.groupId); // 先按旧状态搬节点，再更新归属映射，两边对齐
            state.movePrompt(promptId, item.dataset.groupId);
            afterMutation();
        } else if (action === 'out') {
            moveItemNode(promptId, null);
            state.movePrompt(promptId, null);
            afterMutation();
        } else if (action === 'create') {
            const group = state.createGroup('未命名分组', { withPromptId: promptId });
            afterMutation(); // 先重渲染，再在新分组头里就地改名
            const header = list?.querySelector(`.${HEADER_CLASS}[data-group-id="${CSS.escape(group.id)}"]`);
            if (header) startInlineEdit(header, { isNew: true });
        } else if (action === 'up' || action === 'down') {
            if (!li) return;
            const sibling = action === 'up' ? li.previousElementSibling : li.nextElementSibling;
            if (sibling) {
                if (action === 'up') sibling.before(li); else sibling.after(li);
                afterPositionChange(); // 跨过分组头时归属随位置变，这是分段模型的应有之义
            }
        }
    }

    // ---------- 列表上的交互（事件委托） ----------

    function headerOf(e) { return e.target.closest?.(`.${HEADER_CLASS}`); }

    function onListClick(e) {
        const list = $list();
        // 条目上的分组按钮
        const btn = e.target.closest?.('.applecore-group-btn');
        if (btn && list?.contains(btn)) {
            e.preventDefault(); e.stopPropagation();
            const li = btn.closest('li[data-pm-identifier]');
            if (li) openMenu(btn, li.dataset.pmIdentifier);
            return;
        }
        // 组被关时成员开关被点：记账（遮罩语义），不让它真的亮起来
        const toggle = e.target.closest?.('.prompt-manager-toggle-action');
        if (toggle && list?.contains(toggle)) {
            const li = toggle.closest('li[data-pm-identifier]');
            if (li) setTimeout(() => { state.noteMemberToggledWhileDisabled(li.dataset.pmIdentifier, getPromptOrder()); decorate(); }, 0);
            return;
        }
        // 点在行内改名的输入框里：只属于输入本身，什么都不做
        if (e.target.closest?.('.applecore-group-name-edit')) return;
        const header = headerOf(e);
        // 点到别处时，解除已武装的删除确认
        list?.querySelectorAll(`.${HEADER_CLASS}.applecore-group-delete-arm`).forEach(h => {
            if (h !== header || !e.target.closest?.('.applecore-group-delete')) disarmDelete(h);
        });
        if (!header || !list?.contains(header)) return;
        const group = state.groupById(header.dataset.groupId);
        if (!group) return;
        // 拖柄只管拖拽，单击不触发任何动作（折叠只认箭头）
        if (e.target.closest('.applecore-group-grip')) return;
        e.preventDefault(); e.stopPropagation();
        if (e.target.closest('.applecore-group-toggle')) {
            state.setGroupEnabled(group.id, !group.enabled, getPromptOrder());
            afterMutation();
        } else if (e.target.closest('.applecore-group-chevron')) {
            state.setCollapsed(group.id, !group.collapsed);
            afterMutation();
        } else if (e.target.closest('.applecore-group-name') || e.target.closest('.applecore-group-rename')) {
            startInlineEdit(header);
        } else if (e.target.closest('.applecore-group-delete')) {
            handleDeleteClick(header, group);
        } else if (e.target.closest('.applecore-group-move')) {
            moveGroupSegment(group.id, Number(e.target.closest('.applecore-group-move').dataset.dir));
        }
    }

    function moveGroupSegment(groupId, dir) {
        const list = $list();
        if (!list) return;
        const segments = readSegments(list);
        const blocks = [];
        for (const seg of segments) {
            if (seg.type === 'header') blocks.push({ header: seg, items: [] });
            else if (blocks.length && blocks[blocks.length - 1].header) blocks[blocks.length - 1].items.push(seg);
            else blocks.push({ header: null, items: [seg] });
        }
        const idx = blocks.findIndex(b => b.header?.groupId === groupId);
        const swap = idx + dir;
        if (idx < 0 || swap < 0 || swap >= blocks.length) return;
        const nodes = b => [...(b.header ? [b.header.el] : []), ...b.items.map(s => s.el)];
        const mine = nodes(blocks[idx]);
        const other = nodes(blocks[swap]);
        if (dir < 0) other[0].before(...mine); else other[other.length - 1].after(...mine);
        afterPositionChange();
    }

    function onListChange(e) {
        // 切换预设：ST 自己会重渲染，我们随后重新装饰（不变量见文件头）。
        // 这里绝不能 schedule 自动保存：autosave 的捕获监听注册在先（preset-groups 里
        // initAutosave 先于 initList），已经在 ST 加载新预设之前 flush() 存过旧预设了；
        // 这里只负责 cancelPending() 把残留待保存清掉，保证切换后不会再冒出一次保存→重渲染。
        if (e.target.id === 'settings_preset_openai') {
            autosave.cancelPending();
            state.presetName = ''; // 强制 ensureLoaded 重新按新预设加载
            setTimeout(decorate, 60);
            setTimeout(decorate, 400);
        }
    }

    function onToolbarClick(e) {
        if (!e.target.closest?.('.applecore-group-new')) return;
        const group = state.createGroup('未命名分组');
        afterMutation(); // 先重渲染，再在新分组头里就地改名
        const header = $list()?.querySelector(`.${HEADER_CLASS}[data-group-id="${CSS.escape(group.id)}"]`);
        if (header) startInlineEdit(header, { isNew: true });
    }

    // 原生 sortable 存在时，拖拽里的按钮点击别被拖拽吞掉
    function onListMouseDown(e) {
        if (e.target.closest?.('.applecore-group-btn, .applecore-group-actions, .applecore-group-name, .applecore-group-grip')) {
            e.stopPropagation();
        }
    }

    // ---------- 原生 jQuery UI sortable：条目拖拽收尾 + 把分组头排除在外 ----------

    /**
     * 把分组头写进原生 sortable 的 cancel 选项：sortable 对 mousedown/touchstart 都会
     * 先查 cancel，命中就不起拖——这是拦住它抢分组头手势最彻底的一道（另一道是下面
     * 列表捕获阶段的 pointerdown/touchstart 拦截）。原始值记下来，destroy 时原样还原。
     */
    function excludeHeadersFromSortable(list) {
        try {
            const $ = window.jQuery;
            if (!$) return;
            const $list = $(list);
            if (!$list.data('ui-sortable')) return;
            const current = $list.sortable('option', 'cancel');
            if (sortableCancelOriginal === undefined) sortableCancelOriginal = current ?? '';
            if (!String(current ?? '').includes(HEADER_CLASS)) {
                $list.sortable('option', 'cancel', (current ? `${current}, ` : '') + `.${HEADER_CLASS}`);
            }
        } catch { /* 选项读不到就算了，还有捕获阶段拦截兜底 */ }
    }

    function bindSortable() {
        if (!window.jQuery) return;
        const $ = window.jQuery;
        // 只剩条目拖拽的收尾：分组头已被 cancel 选项排除，不会再有 sortable 拖分组头这回事
        $(document).on('sortstop.applecore', `#${LIST_ID}`, () => {
            afterPositionChange();
        });
    }

    // ---------- 分组头拖拽（指针事件，只认拖柄；落点指示线模型） ----------
    // 原生 sortable 只认原生条目，分组头拖不动，所以整组拖拽自己做。但 v1.1 的
    // 「拖动中实时搬整段节点」在 TT 上实测三连坏：分组先跳到列表末尾、之后只能一条条
    // 往上挪、最后一个组拖不动。原因是三方打架——原生 sortable 也会把分组头当可拖条目
    // 抢手势（它走 mousedown/touchstart，我们拦的 pointerdown 拦不住）、实时搬节点又会
    // 触发我们自己的 MutationObserver 重装饰、且每次 pointermove 最多搬过一个块。
    // 现在改成：
    //   1. sortable 的 cancel 选项排除分组头（见 excludeHeadersFromSortable）；
    //   2. 拖柄的 pointerdown/touchstart 在「列表元素捕获阶段」拦下 stopPropagation，
    //      原生 sortable 挂在同一个列表上的是冒泡阶段处理，根本看不到这个手势；
    //   3. 拖动全程不搬任何节点：按下超过阈值后快照其余块的位置（文档坐标，
    //      边缘自动滚动后不用重算），pointermove 只更新一条落点指示线，
    //      松手才把整段一次性搬到指示的位置并结算。

    function segmentNodesOf(header) {
        const nodes = [header];
        let el = header.nextElementSibling;
        while (el && !el.classList.contains(HEADER_CLASS)) { nodes.push(el); el = el.nextElementSibling; }
        return nodes;
    }

    /**
     * 其余块的快照（不含被拖段）：一个分组头+它的成员是一个块；未分组条目各自成块
     * （落点要能落在任意两个未分组条目之间）。纵坐标存文档坐标（视口坐标 + scrollY），
     * 拖动中页面滚动后依然成立，不需要反复重测。折叠隐藏的成员 rect 为 0，算块的
     * 上下界时只看有高度的元素。
     */
    function snapshotBlocks(list, segmentSet) {
        const blocks = [];
        let groupBlock = null;
        for (const el of list.children) {
            if (segmentSet.has(el)) continue;
            if (el.classList.contains(HEADER_CLASS)) {
                groupBlock = { els: [el], first: el, last: el };
                blocks.push(groupBlock);
            } else if (el.dataset.pmIdentifier) {
                if (groupBlock) { groupBlock.els.push(el); groupBlock.last = el; }
                else blocks.push({ els: [el], first: el, last: el });
            } else {
                groupBlock = null;
            }
        }
        const scrollY = window.scrollY;
        for (const b of blocks) {
            let top = Infinity;
            let bottom = -Infinity;
            for (const el of b.els) {
                const r = el.getBoundingClientRect();
                if (r.height > 0) { top = Math.min(top, r.top); bottom = Math.max(bottom, r.bottom); }
            }
            if (bottom === -Infinity) { const r = b.first.getBoundingClientRect(); top = r.top; bottom = r.bottom; }
            b.midDocY = (top + bottom) / 2 + scrollY;
        }
        return blocks;
    }

    function clearDropIndicator(drag) {
        if (drag?.markedEl) {
            drag.markedEl.classList.remove('applecore-drop-before', 'applecore-drop-after');
            drag.markedEl = null;
        }
    }

    function setDropTarget(drag, target) {
        const prev = drag.target;
        if (prev?.block === target?.block && prev?.after === target?.after) return;
        clearDropIndicator(drag);
        drag.target = target;
        if (target) {
            const el = target.after ? target.block.last : target.block.first;
            el.classList.add(target.after ? 'applecore-drop-after' : 'applecore-drop-before');
            drag.markedEl = el;
        }
    }

    function onGripPointerDown(e) {
        if (e.isPrimary === false || (typeof e.button === 'number' && e.button > 0)) return;
        const grip = e.target.closest?.('.applecore-group-grip');
        if (!grip) return;
        const header = grip.closest(`.${HEADER_CLASS}`);
        const list = $list();
        if (!header || !list?.contains(header)) return;
        e.preventDefault(); e.stopPropagation(); // 捕获阶段拦下：不让原生 sortable / 点击逻辑掺和
        groupDrag = { pointerId: e.pointerId, grip, header, segment: segmentNodesOf(header), startY: e.clientY, dragging: false, blocks: null, target: null, markedEl: null };
        try { grip.setPointerCapture(e.pointerId); } catch { /* 不支持捕获时靠 document 监听兜底 */ }
    }

    function onGripTouchStart(e) {
        // jQuery UI sortable 在触摸端走 touchstart，pointerdown 拦不住它；同样在列表捕获阶段拦下
        if (e.target.closest?.('.applecore-group-grip')) e.stopPropagation();
    }

    /** 把拖柄的捕获阶段监听挂到列表元素上（列表出现/被换过时补挂），destroy 时摘掉。 */
    function ensureGripCapture() {
        const list = $list();
        if (!list || list === gripListEl) return;
        if (gripListEl) {
            gripListEl.removeEventListener('pointerdown', onGripPointerDown, true);
            gripListEl.removeEventListener('touchstart', onGripTouchStart, true);
        }
        list.addEventListener('pointerdown', onGripPointerDown, true);
        list.addEventListener('touchstart', onGripTouchStart, true);
        gripListEl = list;
    }

    function onGripPointerMove(e) {
        const drag = groupDrag;
        if (!drag || e.pointerId !== drag.pointerId) return;
        if (!drag.dragging) {
            if (Math.abs(e.clientY - drag.startY) <= 6) return; // 只是点一下，不算拖
            drag.dragging = true;
            drag.header.classList.add('applecore-group-header-dragging');
            $list()?.classList.add('applecore-group-dragging');
            const list = $list();
            drag.blocks = list ? snapshotBlocks(list, new Set(drag.segment)) : [];
        }
        e.preventDefault();
        // 靠近视口上下边缘时滚一点，长列表也能拖到底；块坐标是文档坐标，滚动后依然有效
        if (e.clientY < 48) window.scrollBy(0, -12);
        else if (e.clientY > window.innerHeight - 48) window.scrollBy(0, 12);
        if (!drag.blocks?.length) { setDropTarget(drag, null); return; }
        // 落点 = 最后一个中点在指针之上的块之后；一个都没有就落在第一个块之前。
        // 拖最后一个组、以及拖到列表最末尾，都由这条规则自然覆盖（末块之后 = 列表末尾）。
        const docY = e.clientY + window.scrollY;
        let target = { block: drag.blocks[0], after: false };
        for (const block of drag.blocks) {
            if (block.midDocY < docY) target = { block, after: true };
            else break;
        }
        setDropTarget(drag, target);
    }

    function onGripPointerUp(e) {
        const drag = groupDrag;
        if (!drag || e.pointerId !== drag.pointerId) return;
        groupDrag = null;
        try { drag.grip.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
        if (!drag.dragging) return; // 没拖动 = 单击拖柄，什么都不做（折叠只认箭头）
        drag.header.classList.remove('applecore-group-header-dragging');
        $list()?.classList.remove('applecore-group-dragging');
        clearDropIndicator(drag);
        const target = drag.target;
        if (!target) return;
        const seg = drag.segment;
        // 落点就是原地（紧邻的块没变）时别白跑一遍结算，也别触发自动保存
        const changes = target.after
            ? seg[0].previousElementSibling !== target.block.last
            : seg[seg.length - 1].nextElementSibling !== target.block.first;
        if (!changes) return;
        if (target.after) target.block.last.after(...seg);
        else target.block.first.before(...seg);
        afterPositionChange();
    }

    // ---------- 重装饰观察 ----------

    const needsDecorate = () => {
        const list = $list();
        if (!list || destroyed) return false;
        if (!document.getElementById(TOOLBAR_ID)) return true;
        if (state.groups.length && !list.querySelector(`.${HEADER_CLASS}`)) return true;
        // 原生重渲染出来的新条目没有装饰标记——见到就说明该重新装饰了
        return !!list.querySelector('li[data-pm-identifier]:not(.applecore-decorated)');
    };

    let observerTimer = null;
    const observer = new MutationObserver(() => {
        if (decorating || destroyed) return;
        clearTimeout(observerTimer);
        observerTimer = setTimeout(() => { if (needsDecorate()) decorate(); }, 150);
    });

    // ---------- 启动 / 销毁 ----------

    document.addEventListener('click', onListClick, true);
    document.addEventListener('click', onMenuClick);
    document.addEventListener('click', onToolbarClick);
    document.addEventListener('change', onListChange, true);
    document.addEventListener('mousedown', onListMouseDown, true);
    // 拖柄的 pointerdown/touchstart 不挂 document，而是挂到列表元素的捕获阶段（见 ensureGripCapture）
    document.addEventListener('pointermove', onGripPointerMove);
    document.addEventListener('pointerup', onGripPointerUp);
    document.addEventListener('pointercancel', onGripPointerUp);
    bindSortable();
    observer.observe(document.body, { childList: true, subtree: true });
    const offEvent = onStEvent(getPresetChangedEventName(), () => { state.presetName = ''; autosave.cancelPending(); setTimeout(decorate, 60); });
    ensureGripCapture();
    decorate();

    return function destroy() {
        destroyed = true;
        observer.disconnect();
        clearTimeout(observerTimer);
        offEvent?.();
        document.removeEventListener('click', onListClick, true);
        document.removeEventListener('click', onMenuClick);
        document.removeEventListener('click', onToolbarClick);
        document.removeEventListener('change', onListChange, true);
        document.removeEventListener('mousedown', onListMouseDown, true);
        document.removeEventListener('pointermove', onGripPointerMove);
        document.removeEventListener('pointerup', onGripPointerUp);
        document.removeEventListener('pointercancel', onGripPointerUp);
        if (gripListEl) {
            gripListEl.removeEventListener('pointerdown', onGripPointerDown, true);
            gripListEl.removeEventListener('touchstart', onGripTouchStart, true);
            gripListEl = null;
        }
        // 原生 sortable 的 cancel 选项原样还回去
        try {
            const list = $list();
            if (list && sortableCancelOriginal !== undefined && window.jQuery?.(list).data('ui-sortable')) {
                window.jQuery(list).sortable('option', 'cancel', sortableCancelOriginal);
            }
        } catch { /* ignore */ }
        if (groupDrag) {
            clearDropIndicator(groupDrag);
            groupDrag.header.classList.remove('applecore-group-header-dragging');
            $list()?.classList.remove('applecore-group-dragging');
            groupDrag = null;
        }
        window.jQuery?.(document).off('.applecore');
        closeMenu();
        document.getElementById(TOOLBAR_ID)?.remove();
        const list = $list();
        list?.querySelectorAll(`.${HEADER_CLASS}`).forEach(el => el.remove());
        list?.querySelectorAll('li[data-pm-identifier]').forEach(li => {
            li.classList.remove('applecore-group-member', 'applecore-member-collapsed', 'applecore-member-group-off', 'applecore-decorated');
            delete li.dataset.groupId;
            li.querySelector('.applecore-group-btn')?.remove();
        });
    };
}
