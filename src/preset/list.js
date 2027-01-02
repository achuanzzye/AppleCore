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
//   空组没有成员可锚定：decorate 时已有分组头原地保留，列表被原生重建后则按 state 里
//   持久化的 beforeKey 锚点复位，否则空组永远被弹回列表末尾。条目拖到分组头上松手 =
//   移入该组段尾——原生 sortable 的占位符只在可拖条目之间定位，条目落不到末尾空组头
//   的下方，只能靠落点命中补这一手。
//   分组名一律行内编辑（不用 ST 弹窗，它的 INPUT 类型在 TT 上是坏的），删除用两步确认。

import { getOaiSettings, getPresetChangedEventName, getPresetPromptIds, getPromptManager, getPromptOrder, getPresetName, onStEvent, savePromptOrder } from './st.js';
import { copyName, escapeHtml, newEntryId } from '../core/util.js';

const LIST_ID = 'completion_prompt_manager_list';
const MENU_ID = 'applecore_group_menu';
const HEADER_CLASS = 'applecore-group-header';

const $list = () => document.getElementById(LIST_ID);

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
    // 重复 identifier 时按 id 对应会压掉一个条目，宁可不按 DOM 重排数据。
    if (ids.length === order.length && new Set(ids).size === ids.length && ids.every(id => byId.has(id))) {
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
    // 真正的用户改动调用——分组新建/改名/删除/开关/移动、条目菜单动作、拖拽结算。
    // 例外：展开/折叠、新建分组走 afterSilentChange，不保存（理由见那边）。
    // decorate()、MutationObserver 回调、切预设处理、加载归位都绝不许调它：
    // 否则切预设约 1 秒后会多出一次「保存→重渲染」，列表刷新两次（实测 bug）。
    const afterMutation = () => {
        syncApiOrder(state);
        state.save();
        decorate();
        autosave.schedule();
    };

    /**
     * 不触发自动保存的收尾：只写内存状态 + 重装饰。两种情况用它：
     *   - 展开/折叠分组：纯视图动作，看一眼不该惊动整个预设保存（ST 还会跟着
     *     弹「Preset updated」提示，用户实测觉得太激进）；
     *   - 新建分组：刚建的空组还没装东西，立刻存一次纯属多余；紧接着的行内
     *     改名提交时才存（改名走 afterMutation）。用户实测拍板：单单创建不存，
     *     创建+改名只存改名那一次。
     * 这些改动都已写进内存里的预设 extensions，会搭下一次真编辑的自动保存
     * （或用户手动保存）一起落盘。
     */
    const afterSilentChange = () => {
        state.save();
        decorate();
    };

    /**
     * 位置类改动的指纹：条目顺序 + 分组序/锚点 + 归属映射。拖拽开始时存一份，
     * 结算时比对——用户实测：按住拖了一下又放回原地（其实没拖动）也会触发
     * 自动保存、酒馆跟着弹「Preset updated」。指纹没变就走静默收尾，不保存。
     */
    const positionSignature = () => JSON.stringify({
        order: currentOrderIds(),
        groups: state.groups.map(g => [g.id, g.order, g.beforeKey ?? null]),
        prompts: state.prompts,
    });

    /** 位置变了（拖拽 / 整组移动 / 条目上下移）之后：先按 DOM 位置重算归属，再走常规收尾。
     *  给了拖拽前的指纹且结算后没变 → 只是摸了一下没真拖，走静默收尾不触发保存。 */
    const afterPositionChange = (preSignature = null) => {
        const list = $list();
        if (list) state.recomputeFromSegments(readSegments(list));
        if (preSignature !== null && positionSignature() === preSignature) afterSilentChange();
        else afterMutation();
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
        const ids = currentOrderIds();
        // 列表还停在上一个预设时（切预设后 render 没跟上），别把一次性归位
        // 消耗在旧条目上，等新列表进来后的下一遍装饰再做。判断：画面上的 id
        // 大多不在当前预设数据里 = 画面是旧的。内置条目每个预设都有，所以
        // 不能看「有没有交集」，要看占比（2026-12-12 实测：切回原预设分组
        // 也乱、重启才恢复，就是归位和清理都跑在了旧画面上）。
        const presetIds = getPresetPromptIds();
        if (presetIds && ids.length) {
            const hits = ids.filter(id => presetIds.has(id)).length;
            if (hits / ids.length < 0.5) return;
        }
        state.normalizedOnce = true;
        // 下标按对象身份走：重复 identifier 时按 id 重排会把两个同 id 条目
        // 压成同一个对象、丢掉另一个（正则分组小冰块预设同类问题）。
        const wanted = state.segmentNormalizedIndices(ids);
        if (!wanted) return;
        const order = getPromptOrder();
        const list = $list();
        // 下标是按带 identifier 的条目算的；对不齐时整轮跳过，别只搬 DOM
        if (order?.length && wanted.length !== order.length) return;
        if (order) {
            order.splice(0, order.length, ...wanted.map(i => order[i]));
            savePromptOrder();
        }
        if (list) {
            const rows = [...list.querySelectorAll('li[data-pm-identifier]')];
            if (rows.length === wanted.length) {
                for (const i of wanted) list.append(rows[i]);
            }
        }
    }

    // ---------- 装饰 ----------

    /** 把分组头的内容/状态刷到一个（新建或已有的）<li> 上。已有的头原地刷新时，
     *  删除两步确认的武装态、整组拖拽中的样式类要保住，不能被 className 重置冲掉。 */
    function fillHeader(li, group, count) {
        const keepArm = li.classList.contains('applecore-group-delete-arm');
        const keepDragging = li.classList.contains('applecore-group-header-dragging');
        li.className = HEADER_CLASS + (group.enabled ? '' : ' applecore-group-off')
            + (keepArm ? ' applecore-group-delete-arm' : '')
            + (keepDragging ? ' applecore-group-header-dragging' : '');
        li.dataset.groupId = group.id;
        // 一整行：[拖柄][折叠箭头][名字][条数][动作簇：重命名/整组开关/删除]
        // 动作顺序是特意和条目行对齐的：从右数第 1 格都是「行尾动作」（删除/分组），
        // 第 2 格都是开关，第 3 格都是铅笔——两类行并排时图标成列（见 style.css 的 34px 方格）。
        // 整组开关用图标（和酒馆助手的脚本分组一致），不用 checkbox——主题的卡片样式会把它挤变形。
        // 整组排序只靠拖柄拖拽：上下移箭头原本是拖拽之外的保底，拖拽修好后用户拍板去掉，头更清爽。
        li.innerHTML = `
            <span class="applecore-group-grip fa-solid fa-grip-vertical" title="拖动整组"></span>
            <span class="applecore-group-chevron fa-solid ${group.collapsed ? 'fa-chevron-right' : 'fa-chevron-down'}"></span>
            <span class="applecore-group-name" title="点击折叠/展开">${escapeHtml(group.name)}</span>
            <span class="applecore-group-count">${count}</span>
            <span class="applecore-group-actions">
                <span class="applecore-group-rename" title="重命名"><i class="fa-solid fa-pen"></i></span>
                <span class="applecore-group-toggle" title="整组开关"><i class="fa-solid ${group.enabled ? 'fa-toggle-on' : 'fa-toggle-off'}"></i></span>
                <span class="applecore-group-delete" title="${keepArm ? '再点一次删除分组' : '删除分组（条目保留）'}"><i class="fa-solid ${keepArm ? 'fa-check' : 'fa-trash-can'}"></i></span>
            </span>`;
        return li;
    }

    function buildHeader(group, count) {
        return fillHeader(document.createElement('li'), group, count);
    }

    // ---------- 分组名行内编辑（不用任何弹窗） ----------
    // ST 的通用弹窗在 TT 上拿不到正确的 POPUP_TYPE，输入框是坏的；
    // 改成直接在分组头里把名字换成输入框：回车/失焦提交，Esc 取消（新建组取消则保留默认名）。

    function startInlineEdit(headerEl) {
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

    // ---------- 整个条目列表的折叠（表头行右边的折叠钮） ----------
    // 「名称」那行表头本来就空着，右边挂一个折叠钮：点一下整个列表只剩表头一行，
    // 折叠后表头右边显示分组数量。纯视图状态，不进预设数据，用 localStorage 记。
    // 折叠类挂在 <ul> 本身——ST 重渲染只换 <ul> 的子元素，类不会被冲掉；
    // 表头行是 ST 每次渲染重建的，所以钮和计数由 decorate 每次检查补挂/刷新。
    let listCollapsed = false;
    try { listCollapsed = localStorage.getItem('applecore:promptListCollapsed') === '1'; } catch { /* 读不到就当展开 */ }

    function ensureListFold(list) {
        list.classList.toggle('applecore-list-collapsed', listCollapsed);
        const head = list.querySelector('.completion_prompt_manager_list_head');
        if (!head) return;
        let wrap = head.querySelector('.applecore-list-fold-wrap');
        if (!wrap) {
            wrap = document.createElement('span');
            wrap.className = 'applecore-list-fold-wrap';
            wrap.innerHTML = `<span class="applecore-list-fold-count"></span><span class="applecore-list-fold fa-solid" title="折叠/展开整个列表"></span>`;
            head.append(wrap);
        }
        wrap.querySelector('.applecore-list-fold-count').textContent = `${state.groups.length} 个分组`;
        const icon = wrap.querySelector('.applecore-list-fold');
        icon.classList.toggle('fa-chevron-down', listCollapsed);
        icon.classList.toggle('fa-chevron-up', !listCollapsed);
    }

    function toggleListFold() {
        listCollapsed = !listCollapsed;
        try { localStorage.setItem('applecore:promptListCollapsed', listCollapsed ? '1' : '0'); } catch { /* 存不下就算了，本次会话内有效 */ }
        const list = $list();
        if (list) ensureListFold(list);
    }

    /**
     * 「新建分组」只做一个图标，挂在酒馆原生 prompt 操作行（.completion_prompt_manager_footer，
     * 就是插入/删除/导入/导出/重置/新建 prompt 那一排）的末尾——单独占一行太难看，
     * 用户拍板改成这样。footer 和列表同属 PromptManager 渲染，切预设重渲染后会被
     * 一起重建，所以每次 decorate 都要检查补挂；footer 还没渲染出来就跳过，
     * observer 等它出现后会再触发。
     */
    function ensureNewGroupButton() {
        const footer = document.querySelector('.completion_prompt_manager_footer');
        if (!footer || footer.querySelector('.applecore-group-new')) return;
        const btn = document.createElement('a');
        btn.className = 'menu_button fa-solid fa-fw fa-folder-plus applecore-group-new';
        btn.title = '新建分组';
        footer.append(btn);
    }

    function decorate() {
        const list = $list();
        if (!list || decorating || destroyed) return;
        decorating = true;
        try {
            ensureLoaded();
            firstEnableNormalise();
            const ids = currentOrderIds();
            // 拿不到任何条目 id = 原生列表还在重建中（或接口没就绪）：这遍装饰
            // 直接放弃，等条目进来后的下一遍。硬跑下去会把分组头全插到列表
            // 末尾（锚点全落空），state.normalize 那边也已对空 ids 做了防护。
            if (!ids.length) return;
            state.normalize(ids);
            state.applyMask(getPromptOrder());

            // 分组头不再无条件删光重建：列表没被原生重渲染时，DOM 里的头原地保留、只刷新
            // 内容。非空组靠第一个成员锚定，删了重插没损失；但空组没有任何成员可锚，
            // 旧做法只能 append 到列表末尾——空组被拖到哪，下一次重装饰就把它弹回末尾，
            // 看起来就是「拖不动、越不过前面的组」（实测 bug）。只有已删除分组的头才真的移除。
            const headerEls = new Map();
            list.querySelectorAll(`.${HEADER_CLASS}`).forEach(el => {
                if (state.groupById(el.dataset.groupId)) headerEls.set(el.dataset.groupId, el);
                else el.remove();
            });
            ensureNewGroupButton();
            ensureListFold(list);

            const items = new Map([...list.querySelectorAll('li[data-pm-identifier]')].map(li => [li.dataset.pmIdentifier, li]));

            // 空组的持久化锚点解析：'p:<id>' → 该条目元素；'g:<id>' → 该组头元素；null → 末尾
            const resolveAnchor = (beforeKey) => {
                if (!beforeKey) return null;
                return beforeKey.startsWith('p:')
                    ? items.get(beforeKey.slice(2)) ?? null
                    : headerEls.get(beforeKey.slice(2)) ?? null;
            };

            // 倒序处理：相邻空组的 beforeKey 会指向「排在它后面的那个空组头」，
            // 先把后面的组放好，前面的组才有锚点可插，相对顺序才保得住。
            for (const group of [...state.groups].reverse()) {
                const members = state.membersOf(group.id, ids);
                let header = headerEls.get(group.id);
                if (header) {
                    // 行内改名进行中别刷内容，会把输入框冲掉
                    if (!header.querySelector('.applecore-group-name-edit')) fillHeader(header, group, members.length);
                } else {
                    header = buildHeader(group, members.length);
                }
                headerEls.set(group.id, header);
                if (members.length) {
                    // 非空组始终靠第一个成员锚定
                    const anchor = items.get(members[0]);
                    if (anchor && header.nextElementSibling !== anchor) anchor.before(header);
                } else if (header.parentElement !== list) {
                    // 空组且头不在列表里（列表被原生重建过）：按 beforeKey 复位，锚点找不到就末尾
                    const target = resolveAnchor(group.beforeKey);
                    if (target && target !== header) target.before(header);
                    else list.append(header);
                }
                // 空组且头已在列表里：原地不动——它现在的位置就是被记住的位置
            }
            const promptsById = new Map((getOaiSettings()?.prompts ?? []).map(pr => [pr?.identifier, pr]));
            for (const [id, li] of items) {
                const gid = state.groupOf(id);
                const group = gid ? state.groupById(gid) : null;
                li.classList.add('applecore-decorated');
                li.classList.toggle('applecore-member-collapsed', !!group?.collapsed);
                li.classList.toggle('applecore-member-group-off', !!group && !group.enabled);
                const controls = li.querySelector('.prompt_manager_prompt_controls') ?? li;
                if (!li.querySelector('.applecore-group-btn')) {
                    const btn = document.createElement('span');
                    btn.className = 'applecore-group-btn fa-solid fa-layer-group';
                    btn.title = '分组';
                    controls.append(btn);
                }
                // 复制副本：预设条目原生没有三点菜单（只有移除/编辑/开关），
                // 复制图标放进同一排控件、分组按钮之前。marker 条目（聊天记录/
                // 世界书等占位）复制出来是认不出的空占位，不给入口。
                const isMarker = promptsById.get(id)?.marker
                    ?? li.className.includes('prompt_manager_marker');
                if (!isMarker && !li.querySelector('.applecore-copy-prompt')) {
                    const copyBtn = document.createElement('span');
                    copyBtn.className = 'applecore-copy-prompt fa-solid fa-copy';
                    copyBtn.title = '复制副本';
                    controls.insertBefore(copyBtn, controls.querySelector('.applecore-group-btn'));
                }
                if (isMarker) li.querySelector('.applecore-copy-prompt')?.remove();
            }
            const hasSortable = !!window.jQuery?.(list).data('ui-sortable');
            list.classList.add('applecore-groups-on'); // 作用域标记：条目词符计数隐藏等模块样式只在启用时生效（见 style.css）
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
        // 菜单挂在 body 上，位于设置抽屉（.openDrawer）之外。ST 有个挂在 <html> 上的
        // touchstart/mousedown 处理（script.js 的抽屉 autoclose）：点到任何不在 openDrawer
        // 里的元素，就把所有未钉住的抽屉关掉。不拦的话，点任何菜单项都会先把预设所在的
        // 设置面板收回去（实测：点「以此条目创建分组」后面板当场关闭、被弹回主界面，行内
        // 改名的输入框还留着焦点和输入法，画面撕裂）。
        // 第一版只拦了 pointerdown/mousedown/click，实测仍关——漏的是 touchstart：iOS 上
        // 手指落下先发 touchstart，抽屉在 click 之前就已经被关掉了，mousedown 拦得再好也没用。
        // 所以菜单内的触摸/指针/点击事件一律在菜单这一层截停，自己处理，不冒泡到 <html>；
        // document 上的 onMenuClick 只剩下「点菜单外关菜单」一个职责。
        for (const type of ['touchstart', 'touchend', 'pointerdown', 'mousedown', 'click']) {
            menu.addEventListener(type, (e) => {
                e.stopPropagation();
                if (type === 'click') onMenuClick(e);
            });
        }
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
            afterSilentChange(); // 先重渲染，再在新分组头里就地改名；创建本身不存档，改名提交时才存
            const header = list?.querySelector(`.${HEADER_CLASS}[data-group-id="${CSS.escape(group.id)}"]`);
            if (header) startInlineEdit(header);
        } else if (action === 'up' || action === 'down') {
            if (!li) return;
            const sibling = action === 'up' ? li.previousElementSibling : li.nextElementSibling;
            if (sibling) {
                if (action === 'up') sibling.before(li); else sibling.after(li);
                afterPositionChange(); // 跨过分组头时归属随位置变，这是分段模型的应有之义
            }
        }
    }

    // ---------- 复制副本 ----------
    // 原生行处理函数是 renderPromptManagerListItems 里逐元素绑的（按 li 的
    // data-pm-identifier 找条目），克隆行不带处理函数。数据落盘后优先借
    // promptManager.render() 整表原生重渲染（拿得到本体时）；拿不到就保留
    // 克隆行，开关/移除/编辑走下面的委托兜底（编辑填原生表单、借原生保存
    // 按钮的处理函数落盘），等下一次原生重渲染自然换成原生行。

    function duplicatePrompt(li) {
        const list = $list();
        const oai = getOaiSettings();
        if (!list || !li || !Array.isArray(oai?.prompts)) return;
        const order = getPromptOrder()
            ?? oai.prompt_order?.find(e => String(e?.character_id) === '100000')?.order
            ?? null;
        if (!Array.isArray(order)) return;
        const rows = [...list.querySelectorAll('li[data-pm-identifier]')];
        const promptId = li.dataset.pmIdentifier;
        // 按行下标定位 order 条目（重复 identifier 时按 id 找只会找到第一条）
        let entryIndex = order.length === rows.length ? rows.indexOf(li) : -1;
        if (entryIndex < 0 || order[entryIndex]?.identifier !== promptId) {
            entryIndex = order.findIndex(e => e?.identifier === promptId);
        }
        const promptIndex = oai.prompts.findIndex(pr => pr?.identifier === promptId);
        if (entryIndex < 0 || promptIndex < 0) return;
        const source = oai.prompts[promptIndex];
        if (source.marker) return; // marker 占位复制出来认不出，入口已不给，这里再挡一道
        const copy = JSON.parse(JSON.stringify(source));
        copy.identifier = newEntryId();
        copy.name = copyName(source.name);
        // 系统条目（main 等）副本降为普通条目：内容照抄，但不再冒充系统位
        copy.system_prompt = false;
        copy.marker = false;
        copy.forbid_overrides = false;
        oai.prompts.splice(promptIndex + 1, 0, copy);
        order.splice(entryIndex + 1, 0, { identifier: copy.identifier, enabled: order[entryIndex].enabled !== false });
        const gid = state.groupOf(promptId);
        if (gid) {
            state.movePrompt(copy.identifier, gid);
            const own = state.prompts[promptId]?.ownEnabled;
            if (own !== undefined && state.prompts[copy.identifier]) {
                state.prompts[copy.identifier].ownEnabled = own;
                state.save();
            }
        }
        const clone = li.cloneNode(true);
        clone.dataset.pmIdentifier = copy.identifier;
        clone.dataset.applecoreClone = '1';
        clone.classList.remove('completion_prompt_manager_marker', 'completion_prompt_manager_important');
        clone.classList.toggle('completion_prompt_manager_prompt_disabled', order[entryIndex + 1].enabled === false);
        const nameWrap = clone.querySelector('.completion_prompt_manager_prompt_name');
        if (nameWrap) {
            nameWrap.dataset.pmName = copy.name;
            nameWrap.querySelectorAll('.fa-fw, .prompt-manager-overridden, .prompt-manager-injection-depth')
                .forEach(el => el.remove());
            const link = nameWrap.querySelector('.prompt-manager-inspect-action, span[title]');
            if (link) { link.textContent = copy.name; link.title = copy.name; }
            const icon = document.createElement('span');
            icon.className = 'fa-fw fa-solid fa-asterisk';
            icon.title = 'Preset Prompt';
            nameWrap.prepend(icon);
        }
        const tokens = clone.querySelector('.prompt_manager_prompt_tokens');
        if (tokens) { tokens.dataset.pmTokens = '-'; if (tokens.lastChild?.nodeType === 3) tokens.lastChild.textContent = '-'; }
        li.after(clone);
        try { getPromptManager()?.render?.(); } catch { /* 拿不到本体就留克隆行兜底 */ }
        afterMutation(); // syncApiOrder 对齐顺序 + 分组落盘 + 自动保存预设
    }

    /** 兜底克隆行的开关/移除/编辑（原生重渲染后克隆行被换掉，这段自然失效）。 */
    function onCloneRowClick(e, li) {
        const promptId = li.dataset.pmIdentifier;
        const order = getPromptOrder()
            ?? getOaiSettings()?.prompt_order?.find(en => String(en?.character_id) === '100000')?.order
            ?? null;
        if (!Array.isArray(order)) return false;
        const entry = order.find(en => en?.identifier === promptId);
        if (e.target.closest?.('.prompt-manager-toggle-action')) {
            e.preventDefault(); e.stopPropagation();
            if (!entry) return true;
            const gid = state.groupOf(promptId);
            const group = gid ? state.groupById(gid) : null;
            if (group && !group.enabled) {
                const meta = state.prompts[promptId] ??= { groupId: gid };
                meta.ownEnabled = !(meta.ownEnabled ?? (entry.enabled !== false));
                entry.enabled = false;
                state.save();
            } else {
                entry.enabled = entry.enabled === false;
            }
            li.classList.toggle('completion_prompt_manager_prompt_disabled', entry.enabled === false);
            const icon = li.querySelector('.prompt-manager-toggle-action');
            if (icon) {
                icon.classList.toggle('fa-toggle-on', entry.enabled !== false);
                icon.classList.toggle('fa-toggle-off', entry.enabled === false);
            }
            savePromptOrder();
            afterMutation();
            return true;
        }
        if (e.target.closest?.('.prompt-manager-detach-action')) {
            e.preventDefault(); e.stopPropagation();
            const idx = order.findIndex(en => en?.identifier === promptId);
            if (idx >= 0) order.splice(idx, 1); // 原生移除语义：只出列表，条目定义保留
            delete state.prompts[promptId];
            li.remove();
            savePromptOrder();
            afterMutation();
            return true;
        }
        if (e.target.closest?.('.prompt-manager-edit-action, .prompt-manager-inspect-action')) {
            e.preventDefault(); e.stopPropagation();
            // 填原生编辑表单借它的保存处理落盘；表单不在 DOM 里就放弃，等原生重渲染
            const prompt = getOaiSettings()?.prompts?.find(pr => pr?.identifier === promptId);
            const field = (suffix) => document.getElementById(`completion_prompt_manager_popup_entry_form_${suffix}`);
            const nameField = field('name');
            const saveBtn = field('save');
            if (!prompt || !nameField || !saveBtn) return true;
            nameField.value = prompt.name ?? '';
            const roleField = field('role');
            if (roleField) roleField.value = prompt.role ?? 'system';
            const promptField = field('prompt');
            if (promptField) { promptField.value = prompt.content ?? ''; promptField.disabled = false; }
            const posField = field('injection_position');
            if (posField) posField.value = String(prompt.injection_position ?? 0);
            const depthField = field('injection_depth');
            if (depthField) depthField.value = String(prompt.injection_depth ?? 4);
            const orderField = field('injection_order');
            if (orderField) orderField.value = String(prompt.injection_order ?? 100);
            const forbidField = field('forbid_overrides');
            if (forbidField) forbidField.checked = !!prompt.forbid_overrides;
            saveBtn.dataset.pmPrompt = promptId;
            const editArea = document.getElementById('completion_prompt_manager_popup_edit');
            if (editArea) editArea.style.display = 'flex';
            const popup = document.getElementById('completion_prompt_manager_popup');
            if (popup && window.jQuery) window.jQuery(popup).first().slideDown(200, 'swing').addClass('openDrawer');
            return true;
        }
        return false;
    }

    // ---------- 列表上的交互（事件委托） ----------

    function headerOf(e) { return e.target.closest?.(`.${HEADER_CLASS}`); }

    function onListClick(e) {
        const list = $list();
        // 表头行右边的整个列表折叠钮
        const foldBtn = e.target.closest?.('.applecore-list-fold');
        if (foldBtn && list?.contains(foldBtn)) {
            e.preventDefault(); e.stopPropagation();
            toggleListFold();
            return;
        }
        // 条目控件排里的复制副本
        if (e.target.closest?.('.applecore-copy-prompt') && list?.contains(e.target)) {
            const li = e.target.closest('li[data-pm-identifier]');
            if (li) {
                e.preventDefault(); e.stopPropagation();
                duplicatePrompt(li);
            }
            return;
        }
        // 兜底克隆行没有原生处理函数，开关/移除/编辑自己接
        const cloneLi = e.target.closest?.('li[data-pm-identifier][data-applecore-clone]');
        if (cloneLi && list?.contains(cloneLi) && onCloneRowClick(e, cloneLi)) return;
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
        } else if (e.target.closest('.applecore-group-chevron') || e.target.closest('.applecore-group-name')) {
            // 点名字 = 折叠/展开（和箭头一样）：名字是最宽的点按区，只用来改名太容易
            // 误触；改名有专门的铅笔图标，不缺入口。用户拍板。
            state.setCollapsed(group.id, !group.collapsed);
            afterSilentChange(); // 展开/折叠是看一眼的动作，不触发自动保存（见 afterSilentChange）
        } else if (e.target.closest('.applecore-group-rename')) {
            startInlineEdit(header);
        } else if (e.target.closest('.applecore-group-delete')) {
            handleDeleteClick(header, group);
        }
    }

    function onListChange(e) {
        // 切换预设：ST 自己会重渲染，我们随后重新装饰（不变量见文件头）。
        // 这里绝不能 schedule 自动保存：autosave 的捕获监听注册在先（preset-groups 里
        // initAutosave 先于 initList），已经在 ST 加载新预设之前 flush() 存过旧预设了；
        // 这里只负责 cancelPending() 把残留待保存清掉，保证切换后不会再冒出一次保存→重渲染。
        if (e.target.id === 'settings_preset_openai') {
            autosave.cancelPending();
            state.presetName = ''; // 强制 ensureLoaded 在下一次装饰时按新预设加载
            // 不再自己安排重装饰：ST 切换预设必然重渲染列表，DOM 变化会被
            // MutationObserver 捕捉并触发装饰——这正是我们的设计能不破坏原生切换的
            // 原因。以前在这里用 setTimeout 补跑 decorate（60/400ms 各一次，后改门控），
            // 有分组时那次额外的整批重刷就是用户看到的「多刷新一次」；没分组无头可刷
            // 才不明显。切换路径从此只做状态复位，刷新完全交给原生 + observer。
        }
    }

    function onToolbarClick(e) {
        if (!e.target.closest?.('.applecore-group-new')) return;
        const group = state.createGroup('未命名分组');
        afterSilentChange(); // 先重渲染，再在新分组头里就地改名；创建本身不存档，改名提交时才存
        const header = $list()?.querySelector(`.${HEADER_CLASS}[data-group-id="${CSS.escape(group.id)}"]`);
        if (header) startInlineEdit(header);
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

    // 条目拖拽的落点追踪：sortstart 记下在拖哪一条，拖动期间记最后指针坐标，
    // sortstop 时判断是不是落在了分组头上（见 bindSortable 里的说明）。
    let itemDragId = null;
    let itemDragPoint = null;
    let itemDragSignature = null; // sortstart 时的位置指纹，sortstop 比对用（没真拖动就不保存）

    function onItemDragPointerMove(e) {
        if (itemDragId) itemDragPoint = { x: e.clientX, y: e.clientY };
    }

    /** 坐标命中的分组头：先 elementFromPoint；拖拽时指针上盖着 sortable 的 helper 克隆，
     *  它会把命中挡成条目本身，所以再用各分组头的矩形兜底扫一遍。 */
    function headerAtPoint(x, y, list) {
        const hit = document.elementFromPoint(x, y)?.closest?.(`.${HEADER_CLASS}`);
        if (hit && list.contains(hit)) return hit;
        for (const h of list.querySelectorAll(`.${HEADER_CLASS}`)) {
            const r = h.getBoundingClientRect();
            if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return h;
        }
        return null;
    }

    function bindSortable() {
        if (!window.jQuery) return;
        const $ = window.jQuery;
        document.addEventListener('pointermove', onItemDragPointerMove);
        $(document).on('sortstart.applecore', `#${LIST_ID}`, (event, ui) => {
            itemDragId = ui.item?.attr('data-pm-identifier') ?? ui.item?.[0]?.dataset.pmIdentifier ?? null;
            itemDragPoint = null;
            itemDragSignature = positionSignature();
        });
        // 条目拖拽的收尾：分组头已被 cancel 选项排除，不会再有 sortable 拖分组头这回事
        $(document).on('sortstop.applecore', `#${LIST_ID}`, () => {
            const promptId = itemDragId;
            const point = itemDragPoint;
            const preSignature = itemDragSignature;
            itemDragId = null;
            itemDragPoint = null;
            itemDragSignature = null;
            // 拖到分组头上松手 = 移入该组（追加到段尾）。为什么需要这一手：原生 sortable
            // 的 items 只含条目，占位符只在条目之间定位，条目永远落不到「列表末尾一个
            // 非条目元素（空组头）」的下方，空组在末尾时就是死区，条目怎么拖都进不去。
            // 注意时序：ST 自己的 update 在 sortstop 之前已按当时 DOM 顺序写过 prompt_order，
            // 我们在这里再搬一次节点后走 afterMutation，里面的 syncApiOrder 会把顺序纠正回来。
            if (promptId && point) {
                const list = $list();
                const header = list ? headerAtPoint(point.x, point.y, list) : null;
                if (header?.dataset.groupId) {
                    // 落回自己组的原位（本来就是段尾）= 没真移动：比对 DOM 段序与归属，没变就静默
                    const segSig = (el) => readSegments(el).map(s => (s.type === 'header' ? `g:${s.groupId}` : `p:${s.promptId}`)).join('|');
                    const segBefore = segSig(list);
                    const groupBefore = state.groupOf(promptId);
                    moveItemNode(promptId, header.dataset.groupId); // 先按旧归属搬节点，再改归属映射，两边对齐
                    state.movePrompt(promptId, header.dataset.groupId);
                    if (segSig(list) === segBefore && state.groupOf(promptId) === groupBefore) afterSilentChange();
                    else afterMutation();
                    return;
                }
            }
            afterPositionChange(preSignature);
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

    const isVisibleEl = el => !!el && (el.offsetHeight > 0 || el.getClientRects().length > 0);

    /**
     * 指示线要画的边界元素：不能直接用块的首/尾元素——折叠块的成员是 display:none，
     * 线画在它们身上根本看不见（实测：拖过柏宝箱迁移来的折叠组时没有落点线，展开的组却有）。
     * 所以从该方向的边界往回找最后一个「看得见」的元素；折叠块自然落到分组头本身，
     * 线画在头下沿，位置语义不变。注意这只决定线画在哪，松手搬段仍按块的真实首尾元素走。
     */
    function visibleBoundary(block, after) {
        const els = after ? [...block.els].reverse() : block.els;
        return els.find(isVisibleEl) ?? (after ? block.last : block.first);
    }

    function setDropTarget(drag, target) {
        const prev = drag.target;
        if (prev?.block === target?.block && prev?.after === target?.after) return;
        clearDropIndicator(drag);
        drag.target = target;
        if (target) {
            const el = visibleBoundary(target.block, target.after);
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
        groupDrag = { pointerId: e.pointerId, grip, header, segment: segmentNodesOf(header), startY: e.clientY, dragging: false, blocks: null, target: null, markedEl: null, preSignature: positionSignature() };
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
        // 分组头用 transform 跟随指针位移：拖动中不搬节点，用户至少要明确看到「在拖的是哪一组、
        // 拖到了哪」。transform 只是视觉位移，不影响布局；块快照在拖动开始时（还没 transform）已算好，
        // 这里之后也不重算快照，所以坐标不会被自己的位移污染。松手时清掉。
        drag.header.style.transform = `translateY(${e.clientY - drag.startY}px)`;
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
        drag.header.style.transform = ''; // 清掉跟随指针的视觉位移，再搬节点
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
        afterPositionChange(drag.preSignature);
    }

    // ---------- 重装饰观察 ----------

    const needsDecorate = () => {
        const list = $list();
        if (!list || destroyed) return false;
        const footer = document.querySelector('.completion_prompt_manager_footer');
        if (footer && !footer.querySelector('.applecore-group-new')) return true; // 原生操作行已渲染但我们的新建按钮还没挂上
        const head = list.querySelector('.completion_prompt_manager_list_head');
        if (head && !head.querySelector('.applecore-list-fold-wrap')) return true; // 表头已渲染但折叠钮还没挂上
        if (state.groups.length && !list.querySelector(`.${HEADER_CLASS}`)) return true;
        // 原生重渲染出来的新条目没有装饰标记——见到就说明该重新装饰了
        return !!list.querySelector('li[data-pm-identifier]:not(.applecore-decorated)');
    };

    let observerTimer = null;
    const observer = new MutationObserver(() => {
        if (decorating || destroyed) return;
        // 原版酒馆点条目开关会整表重渲染（TT 不会）。重渲染后的原生列表要是
        // 先画出来再等防抖补装饰，整块就会闪一下生的（实测录屏：分组头消失、
        // 词符计数露出、列表变高再缩回）。观察回调是微任务、卡在绘制之前，
        // 所以需要装饰时立刻同步补上；只有渲染中途（数据里有条目但 DOM 还没
        // 进来）才跳过，交给 60ms 的收尾那遍。词符计数陆续更新也会不断触发
        // 观察回调，但装饰齐了 needsDecorate 就是 false，不会反复白跑。
        if (needsDecorate()) {
            // 渲染中途的判定看 DOM 不看接口：列表里还没有条目行、但我们手上有
            // 分组数据（或接口能给出顺序）时，说明原生正在清空重建，先别装饰
            const list = $list();
            const order = getPromptOrder();
            const midRender = !list?.querySelector('li[data-pm-identifier]')
                && (state.groups.length > 0 || Object.keys(state.prompts).length > 0 || (Array.isArray(order) && order.length > 0));
            if (!midRender) {
                decorate();
                return;
            }
        }
        clearTimeout(observerTimer);
        observerTimer = setTimeout(() => { if (needsDecorate()) decorate(); }, 60);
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
    const offEvent = onStEvent(getPresetChangedEventName(), () => { state.presetName = ''; autosave.cancelPending(); }); // 重装饰同样交给 observer，见 onListChange 注释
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
        document.removeEventListener('pointermove', onItemDragPointerMove);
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
            groupDrag.header.style.transform = '';
            $list()?.classList.remove('applecore-group-dragging');
            groupDrag = null;
        }
        window.jQuery?.(document).off('.applecore');
        closeMenu();
        document.querySelector('.applecore-group-new')?.remove();
        const list = $list();
        list?.classList.remove('applecore-groups-on', 'applecore-list-collapsed');
        list?.querySelector('.applecore-list-fold-wrap')?.remove();
        list?.querySelectorAll(`.${HEADER_CLASS}`).forEach(el => el.remove());
        list?.querySelectorAll('li[data-pm-identifier]').forEach(li => {
            li.classList.remove('applecore-member-collapsed', 'applecore-member-group-off', 'applecore-decorated');
            li.querySelector('.applecore-group-btn')?.remove();
            li.querySelector('.applecore-copy-prompt')?.remove();
        });
    };
}
