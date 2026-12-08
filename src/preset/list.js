// 预设列表的分组装饰层。
//
// 不变量（最重要）：我们只「装饰」原生列表，绝不接管它——
//   不补丁 promptManager 的任何 render 方法、不替换 #completion_prompt_manager_list 元素本身、
//   不阻止原生重渲染。切换预设时 ST 会自己重渲染条目，我们要做的只是等它渲染完，
//   再按新预设的分组数据重新装饰一遍。这正是柏宝箱分组会弄坏预设切换刷新的地方，我们绕开。
//
// 手法：分组头是插进同一个 <ul> 的 <li>；成员归属是「位置式」的（分段模型）——
//   头之后、下一个头之前的条目属于该头。所以原生 jQuery UI sortable 拖完条目后，
//   按 DOM 位置重算归属即可，不需要自制拖拽。拖分组头时把整段成员跟着搬。

import { askConfirm, askText, getPresetChangedEventName, getPromptOrder, getPresetName, onStEvent, savePromptOrder } from './st.js';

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
    let headerDrag = null; // { groupId, members: [li] }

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

    /** 首次为某个预设启用分组时，把同组成员聚拢成段（只做一次，会话内）。 */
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
        li.className = HEADER_CLASS;
        li.dataset.groupId = group.id;
        li.innerHTML = `
            <span class="applecore-group-grip fa-solid fa-grip-vertical" title="拖动整组"></span>
            <span class="applecore-group-chevron fa-solid ${group.collapsed ? 'fa-chevron-right' : 'fa-chevron-down'}"></span>
            <span class="applecore-group-name" title="点击重命名">${escapeHtml(group.name)}</span>
            <span class="applecore-group-count">${count}</span>
            <span class="applecore-group-actions">
                <span class="applecore-group-move" data-dir="-1" title="整组上移"><i class="fa-solid fa-arrow-up"></i></span>
                <span class="applecore-group-move" data-dir="1" title="整组下移"><i class="fa-solid fa-arrow-down"></i></span>
                <span class="applecore-group-rename" title="重命名"><i class="fa-solid fa-pen"></i></span>
                <span class="applecore-group-delete" title="删除分组（条目保留）"><i class="fa-solid fa-trash-can"></i></span>
            </span>
            <input type="checkbox" class="applecore-group-toggle" ${group.enabled ? 'checked' : ''} title="整组开关">`;
        return li;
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

    async function onMenuClick(e) {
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
            const name = await askText('新建分组名称', '');
            if (name === null) return;
            state.createGroup(name.trim() || '未命名分组', { withPromptId: promptId });
            afterMutation();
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

    async function onListClick(e) {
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
        const header = headerOf(e);
        if (!header || !list?.contains(header)) return;
        const group = state.groupById(header.dataset.groupId);
        if (!group) return;
        if (e.target.closest('.applecore-group-toggle')) return; // 开关走 change
        e.preventDefault(); e.stopPropagation();
        if (e.target.closest('.applecore-group-chevron') || e.target.closest('.applecore-group-grip')) {
            // 折叠只认箭头（拖柄留给拖拽）
            if (e.target.closest('.applecore-group-chevron')) {
                state.setCollapsed(group.id, !group.collapsed);
                afterMutation();
            }
        } else if (e.target.closest('.applecore-group-name') || e.target.closest('.applecore-group-rename')) {
            const name = await askText('重命名分组', group.name);
            if (name !== null && name.trim()) { state.renameGroup(group.id, name.trim()); afterMutation(); }
        } else if (e.target.closest('.applecore-group-delete')) {
            if (await askConfirm(`删除分组「${group.name}」？组内条目会保留并回到未分组。`)) {
                if (!group.enabled) state.setGroupEnabled(group.id, true, getPromptOrder()); // 先恢复成员自身开关再删组
                state.deleteGroup(group.id);
                afterMutation();
            }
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
        const header = headerOf(e);
        if (header && e.target.classList?.contains('applecore-group-toggle')) {
            const group = state.groupById(header.dataset.groupId);
            if (group) { state.setGroupEnabled(group.id, e.target.checked, getPromptOrder()); afterMutation(); }
            return;
        }
        // 切换预设：ST 自己会重渲染，我们随后重新装饰（不变量见文件头）
        if (e.target.id === 'settings_preset_openai') {
            state.presetName = ''; // 强制 ensureLoaded 重新按新预设加载
            setTimeout(decorate, 60);
            setTimeout(decorate, 400);
        }
    }

    function onToolbarClick(e) {
        if (!e.target.closest?.('.applecore-group-new')) return;
        (async () => {
            const name = await askText('新建分组名称', '');
            if (name === null) return;
            state.createGroup(name.trim() || '未命名分组');
            afterMutation();
        })();
    }

    // 原生 sortable 存在时，拖拽里的按钮点击别被拖拽吞掉
    function onListMouseDown(e) {
        if (e.target.closest?.('.applecore-group-btn, .applecore-group-toggle, .applecore-group-actions, .applecore-group-name')) {
            e.stopPropagation();
        }
    }

    // ---------- 原生 jQuery UI sortable 的拖拽收尾 ----------

    function bindSortable() {
        if (!window.jQuery) return;
        const $ = window.jQuery;
        $(document).on('sortstart.applecore', `#${LIST_ID}`, (e, ui) => {
            if (ui?.item?.hasClass(HEADER_CLASS)) {
                // 记住被拖的分组头和它的整段成员，松手后把成员搬到头的新位置后面
                const list = $list();
                const segments = list ? readSegments(list) : [];
                const idx = segments.findIndex(s => s.el === ui.item[0]);
                const members = [];
                for (let i = idx + 1; i < segments.length && segments[i].type === 'prompt'; i++) members.push(segments[i].el);
                headerDrag = { headerEl: ui.item[0], members };
            }
        });
        $(document).on('sortstop.applecore', `#${LIST_ID}`, () => {
            if (headerDrag) {
                let prev = headerDrag.headerEl;
                for (const m of headerDrag.members) { prev.after(m); prev = m; }
                headerDrag = null;
            }
            afterPositionChange();
        });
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
    bindSortable();
    observer.observe(document.body, { childList: true, subtree: true });
    const offEvent = onStEvent(getPresetChangedEventName(), () => { state.presetName = ''; setTimeout(decorate, 60); });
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
