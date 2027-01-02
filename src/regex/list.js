// 正则列表的分组装饰层：全局 / 预设 / 角色三个列表共用一套机器，按 scope 分别跑。
//
// 不变量（与预设分组相同）：只「装饰」原生列表，绝不接管——不替换三个列表容器、
// 不补丁 ST 的 loadRegexScripts / renderScript、不阻止原生重渲染。ST 每次保存脚本、
// 切预设、切角色都会整体重渲染这三个列表，我们等它渲染完再按分组数据重新装饰。
//
// 为什么原生拖拽可以共存（已核实 ST 源码）：原生 sortable 的 stop 按 DOM 子元素顺序
// 重建脚本数组、按 id 匹配脚本，我们的分组头没有脚本 id，会被直接跳过；且执行顺序
// 就是数组顺序，所以「分段模型」在这里成立——视觉顺序 = 执行顺序，只有一套顺序。
// 条目拖到分组头上松手 = 进组：ST 的 stop 会先于我们的 sortstop 处理跑完并重渲染，
// 所以这一步先在数据层挪数组、再在（可能已重建的）DOM 里挪节点，两边都做过才稳。
// 分组头拖拽、行内改名、两步删除、菜单防抽屉误关——全部沿用预设分组实测过的手法，
// 见 src/preset/list.js 的对应注释，这里不重复展开。

import { RegexGroupState } from './state.js';
import { copyName, escapeHtml, newEntryId } from '../core/util.js';

const HEADER_CLASS = 'applecore-group-header';
const MENU_ID = 'applecore_regex_group_menu';

const SCOPE_DEFS = [
    { key: 'global', listId: 'saved_regex_scripts', blockId: 'global_scripts_block' },
    { key: 'preset', listId: 'saved_preset_scripts', blockId: 'preset_scripts_block' },
    { key: 'scoped', listId: 'saved_scoped_scripts', blockId: 'scoped_scripts_block' },
];

export function initRegexLists({ adapters }) {
    let destroyed = false;
    const scopes = SCOPE_DEFS.map(def => ({
        ...def,
        adapter: adapters[def.key],
        state: new RegexGroupState(adapters[def.key]),
        sortableCancelOriginal: undefined,
        gripListEl: null,
    }));
    const scopeByListId = new Map(scopes.map(s => [s.listId, s]));
    const scopeByKey = new Map(scopes.map(s => [s.key, s]));

    const $list = (scope) => document.getElementById(scope.listId);
    const scopeOfEl = (el) => {
        const container = el?.closest?.(`#${SCOPE_DEFS.map(d => d.listId).join(', #')}`);
        return container ? scopeByListId.get(container.id) : null;
    };

    /** 当前脚本顺序：优先数据数组，拿不到/为空时读 DOM。 */
    function currentOrderIds(scope) {
        const scripts = scope.adapter.getScripts();
        if (scripts.length) return scripts.map(s => s.id).filter(Boolean);
        const list = $list(scope);
        return [...(list?.querySelectorAll('.regex-script-label[id]') ?? [])].map(el => el.id);
    }

    function readSegments(list) {
        const segments = [];
        for (const el of list.children) {
            if (el.classList.contains(HEADER_CLASS)) segments.push({ type: 'header', groupId: el.dataset.groupId, el });
            else if (el.classList.contains('regex-script-label') && el.id) segments.push({ type: 'script', scriptId: el.id, el });
        }
        return segments;
    }

    /** 让数据数组顺序与 DOM 顺序一致（拖拽/移动后调用），并重新落遮罩。 */
    function syncApiOrder(scope) {
        const list = $list(scope);
        if (!list) return;
        const scripts = scope.adapter.getScripts();
        const ids = readSegments(list).filter(s => s.type === 'script').map(s => s.scriptId);
        const byId = new Map(scripts.map(s => [s.id, s]));
        let arr = scripts;
        // 重复 id 时按 id 对应会把两个同 id 脚本压成同一个对象、丢掉另一个，
        // 宁可不按 DOM 重排数据（拖拽位置对重复 id 本来就分不清谁是谁）。
        if (ids.length === scripts.length && new Set(ids).size === ids.length && ids.every(id => byId.has(id))) {
            arr = ids.map(id => byId.get(id));
        }
        const maskChanged = scope.state.applyMask(arr);
        if (arr !== scripts || maskChanged) scope.adapter.saveScripts(arr);
    }

    // 收尾三件套（语义同预设分组）：真改动 / 纯视图改动 / 位置改动。
    // 标签必须在 decorate 的认领之前先同步：删组/移出后成员身上还挂着旧标签，
    // 若先认领再同步，刚删掉的组会被标签当场复活（实测删不掉）。
    const syncLabelsNow = (scope) => {
        if (scope.state.syncLabels(scope.adapter.getScripts())) {
            scope.adapter.saveScripts(scope.adapter.getScripts());
        }
    };
    // 身份已变但 state 还没重载（切预设/切角色瞬态）时，收尾三件套一律
    // 不落盘、不改脚本（遮罩/标签都是旧身份的），只交给 decorate 去
    // 推迟或重载——否则旧分组会被写进新预设（Ziv 旧空组残留，2026-12-23）。
    const identityStale = (scope) => scope.state.identity !== scope.adapter.identity();
    const afterMutation = (scope) => {
        if (identityStale(scope)) { decorate(scope); return; }
        syncApiOrder(scope); scope.state.save(); syncLabelsNow(scope); decorate(scope);
    };
    const afterSilentChange = (scope) => {
        if (identityStale(scope)) { decorate(scope); return; }
        scope.state.save(); syncLabelsNow(scope); decorate(scope);
    };
    const afterPositionChange = (scope) => {
        if (identityStale(scope)) { decorate(scope); return; }
        const list = $list(scope);
        if (list) scope.state.recomputeFromSegments(readSegments(list));
        afterMutation(scope);
    };
    // 整组拖拽结算：只更新组序/空组锚点，成员归属不动（见 state 注释）。
    // 数据顺序按拖拽开始时捕获的行下标同步，重复 id 也不会压掉条目。
    const afterGroupDrag = (scope, rowIndex) => {
        if (identityStale(scope)) { decorate(scope); return; }
        const list = $list(scope);
        if (list) {
            scope.state.recomputeFromSegments(readSegments(list), { reassignMembership: false });
            const scripts = scope.adapter.getScripts();
            const rows = [...list.querySelectorAll('.regex-script-label[id]')];
            if (rowIndex && rows.length === scripts.length) {
                const wanted = rows.map(el => rowIndex.get(el));
                if (wanted.every(i => Number.isInteger(i))) {
                    scope.adapter.saveScripts(wanted.map(i => scripts[i]));
                }
            }
        }
        afterMutation(scope);
    };

    // ---------- 加载与归位 ----------

    /**
     * 身份变了就按新身份重载。预设 scope 的切换瞬态（下拉框已是新名、
     * settings 数据还是旧预设的）由 decorate 的 settled 门控挡在加载
     * 之前：瞬态里加载会把旧分组绑到新身份上，之后身份不再变化、
     * 永远不会重载，旧组就以空组残留在新预设列表底部。
     */
    function ensureLoaded(scope) {
        if (!identityStale(scope)) return;
        scope.state.load(currentOrderIds(scope));
        scope.state.normalizedOnce = false;
        scope.labelSig = null;
    }

    /**
     * 重叠守卫（预设分组 firstEnableNormalise 同款判断）：state 里的成员
     * id 与当前脚本几乎对不上、却挂着分组 = 这份 state 是上一个预设的
     * （瞬态里被绑错身份，或 settled 判定在 TT 上没生效）。按当前身份
     * 重载一次纠正；重载后还是对不上说明当前预设存的真就是这份数据
     * （成员被外部删光的合法空组等），签名记住不再重复重载，交给
     * normalize 清理失效归属、空组保留。
     */
    function reloadIfForeignState(scope) {
        const keys = Object.keys(scope.state.scripts);
        if (!scope.state.groups.length || !keys.length) return;
        const ids = currentOrderIds(scope);
        if (!ids.length) return;
        const idSet = new Set(ids);
        const hits = keys.filter(id => idSet.has(id)).length;
        if (hits / keys.length >= 0.5) return;
        const sig = `${scope.state.identity}|${ids.join(',')}`;
        if (scope.mismatchSig === sig) return;
        scope.mismatchSig = sig;
        scope.state.load(ids);
        scope.state.normalizedOnce = false;
        scope.labelSig = null;
    }

    /** 移除不属于当前 state 的分组头（切预设后旧头残留），返回现存头映射。 */
    function pruneStaleHeaders(scope, list) {
        const headerEls = new Map();
        list.querySelectorAll(`.${HEADER_CLASS}`).forEach(el => {
            if (scope.state.groupById(el.dataset.groupId)) headerEls.set(el.dataset.groupId, el);
            else el.remove();
        });
        return headerEls;
    }

    /**
     * 把数据数组与 DOM 行一起重排成 wanted 下标顺序（分段归位用）。
     * 下标按对象身份走：重复 id 的脚本各占一个下标，不会像按 id 重排那样
     * 排不齐（旧实现直接跳过，成员与未分组交错的组就永远聚不成段，
     * 折叠后组头底下还摊着未分组行，看着像没收进去——小冰块预设实测）。
     * DOM 行与数据数组同序对应（ST 按数组顺序渲染），按下标搬行即可；
     * 行数对不上（原生重渲染中间态）时只落数据，行等下一次原生渲染对齐。
     */
    function applyOrder(scope, wanted) {
        const scripts = scope.adapter.getScripts();
        // 下标是按带 id 的脚本算的；有脚本没 id 时下标与数组对不齐，整轮跳过
        if (scripts.length && wanted.length !== scripts.length) return;
        if (scripts.length) {
            scope.adapter.saveScripts(wanted.map(i => scripts[i]));
        }
        const list = $list(scope);
        if (list) {
            const rows = [...list.querySelectorAll('.regex-script-label[id]')];
            if (rows.length === wanted.length) {
                for (const i of wanted) list.append(rows[i]);
            }
        }
    }

    /** 首次为某 scope 启用分组时把同组成员聚拢成段（会话内只做一次）。 */
    function firstEnableNormalise(scope) {
        if (scope.state.normalizedOnce) return;
        scope.state.normalizedOnce = true;
        const wanted = scope.state.segmentNormalizedIndices(currentOrderIds(scope));
        if (wanted) applyOrder(scope, wanted);
    }

    /**
     * 顺序修复：ST 的 sortable stop 会重渲染列表，个别时序下 DOM 顺序会和数据数组
     * 脱节（比如落到分组头那次移动只落进了数据层）。装饰时若发现行顺序 ≠ 数据顺序
     * 且当前没在拖拽，就按数据顺序把行节点重排一遍——这是唯一的真理来源对齐。
     */
    function repairDomOrder(scope) {
        if (itemDrag || groupDrag) return;
        const list = $list(scope);
        if (!list) return;
        const dataIds = scope.adapter.getScripts().map(s => s.id).filter(Boolean);
        if (!dataIds.length) return;
        // 重复 id 时顺序永远对不齐，强行 append 会和观察者互相触发卡死页面
        // （2026-12-19 朋友预设正则：折叠组漏出一截成员、刷新后酒馆打不开）。
        if (new Set(dataIds).size !== dataIds.length) return;
        const rows = [...list.querySelectorAll('.regex-script-label[id]')];
        if (rows.length !== dataIds.length) return;
        if (rows.every((el, i) => el.id === dataIds[i])) return;
        const nodes = new Map(rows.map(el => [el.id, el]));
        if (!dataIds.every(id => nodes.has(id))) return;
        for (const id of dataIds) list.append(nodes.get(id));
    }

    // ---------- 分组头 ----------

    function fillHeader(el, group, count) {
        const keepArm = el.classList.contains('applecore-group-delete-arm');
        const keepDragging = el.classList.contains('applecore-group-header-dragging');
        // 内容没变就别重写 innerHTML：整表重装饰时每个头都重写一遍会白白增加
        // 一帧的布局/重绘开销（展开分组那一瞬间的画面撕裂就和这种同帧大改动有关）。
        const sig = [group.name, count, group.enabled, group.collapsed, keepArm, keepDragging].join('|');
        if (el.dataset.sig === sig && el.querySelector('.applecore-group-name')) return el;
        el.dataset.sig = sig;
        el.className = HEADER_CLASS + (group.enabled ? '' : ' applecore-group-off')
            + (keepArm ? ' applecore-group-delete-arm' : '')
            + (keepDragging ? ' applecore-group-header-dragging' : '');
        el.dataset.groupId = group.id;
        el.innerHTML = `
            <span class="applecore-group-grip fa-solid fa-grip-vertical" title="拖动整组"></span>
            <span class="applecore-group-chevron fa-solid ${group.collapsed ? 'fa-chevron-right' : 'fa-chevron-down'}"></span>
            <span class="applecore-group-name" title="点击折叠/展开">${escapeHtml(group.name)}</span>
            <span class="applecore-group-count">${count}</span>
            <span class="applecore-group-actions">
                <span class="applecore-group-export" title="导出整组"><i class="fa-solid fa-file-export"></i></span>
                <span class="applecore-group-rename" title="重命名"><i class="fa-solid fa-pen"></i></span>
                <span class="applecore-group-toggle" title="整组开关"><i class="fa-solid ${group.enabled ? 'fa-toggle-on' : 'fa-toggle-off'}"></i></span>
                <span class="applecore-group-delete" title="${keepArm ? '再点一次删除分组' : '删除分组（脚本保留）'}"><i class="fa-solid ${keepArm ? 'fa-check' : 'fa-trash-can'}"></i></span>
            </span>`;
        return el;
    }

    function buildHeader(group, count) {
        return fillHeader(document.createElement('div'), group, count);
    }

    // ---------- 分组名行内编辑（不用任何弹窗，理由同预设分组） ----------

    function startInlineEdit(scope, headerEl) {
        const group = scope.state.groupById(headerEl?.dataset.groupId);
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
                scope.state.renameGroup(group.id, value);
                nameEl.textContent = value;
                afterMutation(scope);
            } else {
                nameEl.textContent = oldName;
            }
        };
        input.addEventListener('keydown', (ev) => {
            ev.stopPropagation();
            if (ev.key === 'Enter') { ev.preventDefault(); finish(true); input.blur(); }
            else if (ev.key === 'Escape') { ev.preventDefault(); finish(false); input.blur(); }
        });
        input.addEventListener('blur', () => finish(true));
        for (const type of ['click', 'pointerdown', 'mousedown']) {
            input.addEventListener(type, ev => ev.stopPropagation());
        }
    }

    /**
     * 折叠/展开只做定点 DOM 更新（箭头图标 + 本段成员的隐藏类），不跑整表 decorate：
     * 展开的一瞬间会有多行同时出现、页面高度跳变，同一帧里再叠加整表重装饰的
     * innerHTML 重写和行重排，iOS 的重绘容易撕出一帧花屏（用户录屏实测）。
     * 状态本身仍由 state.setCollapsed 落盘，这里只负责把画面改到位。
     */
    function applyCollapseDom(scope, header, group) {
        const chevron = header.querySelector('.applecore-group-chevron');
        if (chevron) {
            chevron.classList.toggle('fa-chevron-right', group.collapsed);
            chevron.classList.toggle('fa-chevron-down', !group.collapsed);
        }
        header.dataset.sig = ''; // 强制下一次 decorate 正常刷新这个头（签名缓存）
        // 只动本组成员：成员与未分组行交错时（归位前的数据），把头到下一个头
        // 之间的行全藏会误藏未分组行，下一轮 decorate 又放出来，画面闪一下。
        const list = header.parentElement;
        if (!list) return;
        for (const row of list.querySelectorAll('.regex-script-label[id]')) {
            if (scope.state.groupOf(row.id) === group.id) {
                row.classList.toggle('applecore-member-collapsed', group.collapsed);
            }
        }
    }

    // ---------- 删除分组：两步确认 ----------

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
            del.title = '删除分组（脚本保留）';
        }
    }

    function handleDeleteClick(scope, header, group) {
        if (header.classList.contains('applecore-group-delete-arm')) {
            disarmDelete(header);
            if (!group.enabled) {
                scope.state.setGroupEnabled(group.id, true, scope.adapter.getScripts());
                scope.adapter.saveScripts(scope.adapter.getScripts());
            }
            scope.state.deleteGroup(group.id);
            afterMutation(scope);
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

    // ---------- 新建分组按钮：挂在每个列表的分区标题行末尾 ----------

    function ensureNewGroupButton(scope) {
        const block = document.getElementById(scope.blockId);
        if (!block) return;
        const headRow = block.querySelector('strong')?.closest('div');
        if (!headRow) return;
        headRow.classList.add('applecore-regex-block-head');
        if (headRow.querySelector('.applecore-group-new')) return;
        const btn = document.createElement('a');
        btn.className = 'menu_button fa-solid fa-fw fa-folder-plus applecore-group-new';
        btn.title = '新建分组';
        btn.dataset.scope = scope.key;
        headRow.append(btn);
    }

    // ---------- 装饰 ----------

    function decorate(scope) {
        const list = $list(scope);
        if (!list || destroyed || scope.decorating) return;
        scope.decorating = true;
        try {
            // 切换瞬态（身份已新、settings 还是旧数据）整轮推迟：不加载、
            // 不认领标签、不落遮罩，免得旧 state 动到旧脚本的标签字段。
            // 3 秒还没 settled 就放行（判定与 TT 内部不符时不至于永久不装饰），
            // 写入仍被 adapter 守卫挡着，重叠守卫负责事后纠正。
            if (scope.adapter.settled && !scope.adapter.settled()) {
                const now = Date.now();
                if (!scope.settleDeadline) scope.settleDeadline = now + 3000;
                if (now < scope.settleDeadline) {
                    if (!scope.settleTimer) {
                        scope.settleTimer = setTimeout(() => {
                            scope.settleTimer = null;
                            decorate(scope);
                        }, 120);
                    }
                    return;
                }
            } else {
                scope.settleDeadline = 0;
            }
            ensureLoaded(scope);
            reloadIfForeignState(scope);
            // 旧分组头先清掉再说：哪怕下面因原生重渲染中间态提前返回，
            // 上一个预设的头也不会残留在列表底部。
            const headerEls = pruneStaleHeaders(scope, list);
            // ST 正在重渲染这个列表的中间态（loadRegexScripts 先同步清空、await 模板、
            // 再贴行）：数据里有脚本但 DOM 一行都没有时先别装饰——把分组头插进空列表，
            // 等原生行落地后会被顶成乱序。行一落地观察者会立刻再跑一轮，那时再装饰。
            if (!list.querySelector('.regex-script-label[id]') && scope.adapter.getScripts().length) return;
            // 分组标签：先认领导入带进来的（按组名重建分组并聚拢成段），
            // 再把当前分组状态同步回脚本对象的标签字段，原生导出即自带分组。
            // 签名守卫：同一份期望状态只落盘一次。预设 scope 的 saveScripts 走
            // writePresetExtensionField（连带全量 saveSettings + savePreset），
            // 若宿主那次写入没真正落到 getScripts 读的那份数据上，syncLabels
            // 会每轮都报「有改动」，保存→重渲染→观察者→再保存形成风暴把页面
            // 卡死（2026-12-19 朋友 TT 预设正则分组后刷新打不开，疑似此路）。
            const labelSig = JSON.stringify([
                scope.state.identity,
                scope.state.groups.map(g => [g.id, g.name, g.enabled]),
                scope.state.scripts,
                scope.adapter.getScripts().map(s => s.id),
            ]);
            if (scope.labelSig !== labelSig) {
                scope.labelSig = labelSig;
                if (scope.state.adoptLabels(scope.adapter.getScripts())) {
                    const wanted = scope.state.segmentNormalizedIndices(currentOrderIds(scope));
                    if (wanted) applyOrder(scope, wanted);
                    // 认领改了归属，签名随之更新，避免下一轮重复走
                    scope.labelSig = JSON.stringify([
                        scope.state.identity,
                        scope.state.groups.map(g => [g.id, g.name, g.enabled]),
                        scope.state.scripts,
                        scope.adapter.getScripts().map(s => s.id),
                    ]);
                }
                if (scope.state.syncLabels(scope.adapter.getScripts())) {
                    scope.adapter.saveScripts(scope.adapter.getScripts());
                }
            }
            firstEnableNormalise(scope);
            repairDomOrder(scope);
            const ids = currentOrderIds(scope);
            scope.state.normalize(ids);
            if (scope.state.applyMask(scope.adapter.getScripts())) {
                scope.adapter.saveScripts(scope.adapter.getScripts());
            }
            ensureNewGroupButton(scope);

            const items = new Map([...list.querySelectorAll('.regex-script-label[id]')].map(el => [el.id, el]));
            const resolveAnchor = (beforeKey) => {
                if (!beforeKey) return null;
                return beforeKey.startsWith('s:')
                    ? items.get(beforeKey.slice(2)) ?? null
                    : headerEls.get(beforeKey.slice(2)) ?? null;
            };
            // 倒序处理空组锚点链，理由同预设分组
            for (const group of [...scope.state.groups].reverse()) {
                const members = scope.state.membersOf(group.id, ids);
                let header = headerEls.get(group.id);
                if (header) {
                    if (!header.querySelector('.applecore-group-name-edit')) fillHeader(header, group, members.length);
                } else {
                    header = buildHeader(group, members.length);
                }
                headerEls.set(group.id, header);
                if (members.length) {
                    const anchor = items.get(members[0]);
                    if (anchor && header.nextElementSibling !== anchor) anchor.before(header);
                } else if (header.parentElement !== list) {
                    const target = resolveAnchor(group.beforeKey);
                    if (target && target !== header) target.before(header);
                    else list.append(header);
                }
            }
            const byId = new Map(scope.adapter.getScripts().map(s => [s.id, s]));
            const bulkOn = !!document.getElementById('regex_bulk_edit')?.checked;
            // 遍历所有行而不是 items Map：重复 id 的行在 Map 里只剩最后一行，
            // 其余行永远没装饰类 → needsDecorate 恒真、折叠也藏不住它们。
            for (const row of list.querySelectorAll('.regex-script-label[id]')) {
                const id = row.id;
                const gid = scope.state.groupOf(id);
                const group = gid ? scope.state.groupById(gid) : null;
                row.classList.add('applecore-decorated');
                row.classList.toggle('applecore-member-collapsed', !!group?.collapsed);
                row.classList.toggle('applecore-member-group-off', !!group && !group.enabled);
                // 行内开关 UI 与数据对齐（遮罩改了 disabled 时，ST 不会自己重画这一行）
                const script = byId.get(id);
                const checkbox = row.querySelector('.disable_regex');
                if (script && checkbox && checkbox.checked !== !!script.disabled) {
                    checkbox.checked = !!script.disabled;
                }
                if (!bulkOn && !row.querySelector('.applecore-group-btn')) {
                    const btn = document.createElement('span');
                    btn.className = 'applecore-group-btn fa-solid fa-layer-group';
                    btn.title = '分组';
                    (row.querySelector('.disable_regex')?.closest('div') ?? row).append(btn);
                }
                if (bulkOn) row.querySelector('.applecore-group-btn')?.remove();
                if (bulkOn) row.querySelector('.applecore-copy-regex')?.remove();
                // 复制副本：放进原生三点（…）展开区，和移动/导出并排，点开三点才看得见
                if (!bulkOn && !row.querySelector('.applecore-copy-regex')) {
                    const copyBtn = document.createElement('div');
                    copyBtn.className = 'applecore-copy-regex menu_button';
                    copyBtn.title = '复制副本';
                    copyBtn.innerHTML = '<i class="fa-solid fa-copy"></i>';
                    (row.querySelector('.regex_script_buttons')
                        ?? row.querySelector('.disable_regex')?.closest('div')
                        ?? row).append(copyBtn);
                }
            }
            const hasSortable = !!window.jQuery?.(list).data('ui-sortable');
            list.classList.toggle('applecore-no-sortable', !hasSortable);
            list.classList.add('applecore-groups-on', 'applecore-regex-list');
            if (hasSortable) excludeHeadersFromSortable(scope, list);
            ensureGripCapture(scope);
        } finally {
            scope.decorating = false;
        }
    }

    // ---------- 条目菜单 ----------

    function closeMenu() { document.getElementById(MENU_ID)?.remove(); }

    function openMenu(anchor, scope, scriptId) {
        closeMenu();
        const menu = document.createElement('div');
        menu.id = MENU_ID;
        menu.dataset.scope = scope.key;
        menu.dataset.scriptId = scriptId;
        const current = scope.state.groupOf(scriptId);
        const rows = scope.state.groups.map(g =>
            `<div class="applecore-menu-item" data-action="move" data-group-id="${g.id}">${g.id === current ? '✓ ' : ''}移动到「${escapeHtml(g.name)}」</div>`).join('');
        menu.innerHTML = `
            ${rows}
            ${current ? '<div class="applecore-menu-item" data-action="out">移出分组</div>' : ''}
            <div class="applecore-menu-item" data-action="create">以此脚本创建分组</div>
            <div class="applecore-menu-item" data-action="up">上移</div>
            <div class="applecore-menu-item" data-action="down">下移</div>`;
        // 挂 body 的菜单必须截停 touchstart 等事件，防 ST 的抽屉 autoclose（教训见预设分组）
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

    /** 把某个脚本节点移到目标组的段尾（或原组段尾之外 = 移出）。 */
    function moveItemNode(scope, scriptId, targetGroupId) {
        const list = $list(scope);
        const row = list?.querySelector(`.regex-script-label[id="${CSS.escape(scriptId)}"]`);
        if (!list || !row) return;
        const segments = readSegments(list);
        if (targetGroupId) {
            const members = segments.filter(s => s.type === 'script' && scope.state.groupOf(s.scriptId) === targetGroupId && s.scriptId !== scriptId);
            const header = segments.find(s => s.type === 'header' && s.groupId === targetGroupId);
            const anchor = members[members.length - 1]?.el ?? header?.el;
            anchor?.after(row);
        } else {
            const oldGroup = scope.state.groupOf(scriptId);
            const members = segments.filter(s => s.type === 'script' && scope.state.groupOf(s.scriptId) === oldGroup && s.scriptId !== scriptId);
            const last = members[members.length - 1]?.el;
            if (last && last !== row) last.after(row);
        }
    }

    /** 数据层移动：把脚本挪到目标组在数组里的段尾（组为空时挪到下一个有成员的组之前，再没有就末尾）。 */
    function moveScriptInData(scope, scriptId, targetGroupId) {
        const scripts = scope.adapter.getScripts();
        const moving = scripts.find(s => s.id === scriptId);
        if (!moving) return;
        const rest = scripts.filter(s => s.id !== scriptId);
        const restIds = rest.map(s => s.id);
        let insertAt = -1;
        restIds.forEach((id, i) => { if (scope.state.groupOf(id) === targetGroupId) insertAt = i + 1; });
        if (insertAt < 0) {
            const order = scope.state.groups.map(g => g.id);
            for (let k = order.indexOf(targetGroupId) + 1; k < order.length; k++) {
                const first = restIds.findIndex(id => scope.state.groupOf(id) === order[k]);
                if (first >= 0) { insertAt = first; break; }
            }
        }
        if (insertAt < 0) insertAt = rest.length;
        rest.splice(insertAt, 0, moving);
        scope.adapter.saveScripts(rest);
    }

    function onMenuClick(e) {
        const item = e.target.closest?.('.applecore-menu-item');
        if (!item) { if (!e.target.closest?.(`#${MENU_ID}`)) closeMenu(); return; }
        const menu = document.getElementById(MENU_ID);
        const scope = scopeByKey.get(menu?.dataset.scope ?? '');
        const scriptId = menu?.dataset.scriptId;
        const action = item.dataset.action;
        closeMenu();
        if (!scope || !scriptId) return;
        const list = $list(scope);
        const row = list?.querySelector(`.regex-script-label[id="${CSS.escape(scriptId)}"]`);
        if (action === 'move') {
            moveItemNode(scope, scriptId, item.dataset.groupId);
            scope.state.moveScript(scriptId, item.dataset.groupId);
            afterMutation(scope);
        } else if (action === 'out') {
            moveItemNode(scope, scriptId, null);
            scope.state.moveScript(scriptId, null);
            afterMutation(scope);
        } else if (action === 'create') {
            const group = scope.state.createGroup('未命名分组', { withScriptId: scriptId });
            afterSilentChange(scope);
            const header = list?.querySelector(`.${HEADER_CLASS}[data-group-id="${CSS.escape(group.id)}"]`);
            if (header) startInlineEdit(scope, header);
        } else if (action === 'up' || action === 'down') {
            if (!row) return;
            const sibling = action === 'up' ? row.previousElementSibling : row.nextElementSibling;
            if (sibling) {
                if (action === 'up') sibling.before(row); else sibling.after(row);
                afterPositionChange(scope);
            }
        }
    }

    // ---------- 复制副本 ----------
    // 原生行处理函数是 renderScript 里逐元素绑的闭包（认原脚本对象），克隆行
    // 不带处理函数、jQuery clone(true) 又会串到原条目，所以克隆只作占位：
    // 数据落盘后借原生 sortable 的 stop 处理收尾——它按 DOM 顺序重建数组、
    // 重载聊天、loadRegexScripts 整表原生重渲染，新行拿到原生处理函数。
    // 重复 id 时 stop 的按 id 查找会把同 id 条目压成一个，绝不能借；
    // 那种情况（或拿不到 stop）保留克隆行，开关/删除/导出走下面的委托兜底，
    // 编辑/移动按钮摘掉免得点了没反应，等下一次原生重渲染自然恢复。

    async function duplicateRegex(scope, row) {
        const list = $list(scope);
        if (!list || !row || identityStale(scope)) return;
        const rows = [...list.querySelectorAll('.regex-script-label[id]')];
        const scripts = scope.adapter.getScripts();
        // 按行下标定位（重复 id 时按 id 找只会找到第一条）；行数与数据对不上才退回按 id
        let index = rows.length === scripts.length ? rows.indexOf(row) : -1;
        if (index < 0 || scripts[index]?.id !== row.id) index = scripts.findIndex(s => s.id === row.id);
        if (index < 0) return;
        const source = scripts[index];
        const copy = JSON.parse(JSON.stringify(source));
        copy.id = newEntryId();
        copy.scriptName = copyName(source.scriptName);
        const arr = [...scripts];
        arr.splice(index + 1, 0, copy);
        if (!scope.adapter.saveScripts(arr)) return; // 预设切换瞬态被守卫挡下就不复制
        const gid = scope.state.groupOf(source.id);
        if (gid) {
            scope.state.moveScript(copy.id, gid);
            const own = scope.state.scripts[source.id]?.ownDisabled;
            if (own !== undefined && scope.state.scripts[copy.id]) {
                scope.state.scripts[copy.id].ownDisabled = own;
                scope.state.save();
            }
        }
        const clone = row.cloneNode(true);
        clone.id = copy.id;
        clone.dataset.applecoreClone = '1';
        const nameEl = clone.querySelector('.regex_script_name');
        if (nameEl) { nameEl.textContent = copy.scriptName; nameEl.title = copy.scriptName; }
        const checkbox = clone.querySelector('.disable_regex');
        if (checkbox) checkbox.checked = !!copy.disabled;
        const bulk = clone.querySelector('.regex_bulk_checkbox');
        if (bulk) bulk.checked = false;
        const expand = clone.querySelector('input[name="regex_expand"]');
        if (expand) expand.checked = false;
        row.after(clone);

        const hasDupIds = new Set(arr.map(s => s.id)).size !== arr.length;
        let stop = null;
        try {
            const $ = window.jQuery;
            if ($ && $(list).data('ui-sortable')) stop = $(list).sortable('option', 'stop');
        } catch { /* 走兜底克隆行 */ }
        if (!hasDupIds && typeof stop === 'function') {
            try { await stop.call(list); } catch { /* 原生重渲染失败就留克隆行兜底 */ }
        }
        if (clone.isConnected) {
            // 没被原生重渲染换掉 = 兜底克隆行：摘掉没有处理函数的编辑/移动按钮
            clone.querySelectorAll('.edit_existing_regex, .move_to_global, .move_to_preset, .move_to_scoped')
                .forEach(el => el.remove());
        }
        scope.state.save();
        syncLabelsNow(scope);
        decorate(scope);
    }

    /** 兜底克隆行的开关/删除/导出（原生重渲染后克隆行被换掉，这段自然失效）。 */
    function onCloneRowClick(e, scope, row) {
        const scripts = scope.adapter.getScripts();
        const script = scripts.find(s => s.id === row.id);
        if (!script) return false;
        const toggleOn = e.target.closest?.('.regex-toggle-on');
        const toggleOff = e.target.closest?.('.regex-toggle-off');
        const checkbox = e.target.closest?.('.disable_regex');
        if (toggleOn || toggleOff || checkbox) {
            e.preventDefault(); e.stopPropagation();
            const desired = toggleOn ? true : toggleOff ? false : !!row.querySelector('.disable_regex')?.checked;
            const gid = scope.state.groupOf(script.id);
            const group = gid ? scope.state.groupById(gid) : null;
            if (group && !group.enabled) {
                const meta = scope.state.scripts[script.id] ??= { groupId: gid };
                meta.ownDisabled = desired;
                script.disabled = true;
                scope.state.save();
            } else {
                script.disabled = desired;
            }
            const box = row.querySelector('.disable_regex');
            if (box) box.checked = !!script.disabled;
            scope.adapter.saveScripts(scripts);
            decorate(scope);
            return true;
        }
        const del = e.target.closest?.('.delete_regex');
        if (del) {
            e.preventDefault(); e.stopPropagation();
            if (!del.classList.contains('applecore-copy-delete-arm')) {
                del.classList.add('applecore-copy-delete-arm');
                del.innerHTML = '<i class="fa-solid fa-check"></i>';
                del.title = '再点一次删除副本';
                setTimeout(() => {
                    del.classList.remove('applecore-copy-delete-arm');
                    del.innerHTML = '<i class="fa-solid fa-trash"></i>';
                    del.title = 'Delete script';
                }, 2500);
                return true;
            }
            const arr = scripts.filter(s => s.id !== script.id);
            if (scope.adapter.saveScripts(arr)) {
                delete scope.state.scripts[script.id];
                scope.state.save();
                row.remove();
                decorate(scope);
            }
            return true;
        }
        if (e.target.closest?.('.export_regex')) {
            e.preventDefault(); e.stopPropagation();
            const blob = new Blob([JSON.stringify(script, null, 4)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `regex-${String(script.scriptName || 'script').replace(/[\/:*?"<>|]/g, '_')}.json`;
            document.body.append(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 4000);
            return true;
        }
        return false;
    }

    // ---------- 列表上的交互（事件委托，按 scope 路由） ----------

    function headerOf(e) { return e.target.closest?.(`.${HEADER_CLASS}`); }

    function onListClick(e) {
        const header = headerOf(e);
        const scope = header ? scopeOfEl(header) : null;
        const row = e.target.closest?.('.regex-script-label[id]');
        const rowScope = row ? scopeOfEl(row) : null;

        // 三点展开区里的复制副本
        if (e.target.closest?.('.applecore-copy-regex') && rowScope && row) {
            e.preventDefault(); e.stopPropagation();
            void duplicateRegex(rowScope, row);
            return;
        }
        // 兜底克隆行没有原生处理函数，开关/删除/导出自己接
        if (row?.dataset.applecoreClone && rowScope && onCloneRowClick(e, rowScope, row)) return;
        // 条目上的分组按钮
        const btn = e.target.closest?.('.applecore-group-btn');
        if (btn && rowScope && row) {
            e.preventDefault(); e.stopPropagation();
            openMenu(btn, rowScope, row.id);
            return;
        }
        // 组被关时成员开关被点：ST 原生处理先翻 disabled，我们随后把它记进账本再压回去
        const memberToggle = e.target.closest?.('.regex-toggle-on, .regex-toggle-off, .disable_regex');
        if (memberToggle && rowScope && row) {
            const scriptId = row.id;
            const gid = rowScope.state.groupOf(scriptId);
            const group = gid ? rowScope.state.groupById(gid) : null;
            if (group && !group.enabled) {
                setTimeout(() => {
                    const scripts = rowScope.adapter.getScripts();
                    rowScope.state.noteMemberToggledWhileDisabled(scriptId, scripts);
                    rowScope.adapter.saveScripts(scripts);
                    decorate(rowScope);
                }, 0);
            }
            return;
        }
        if (e.target.closest?.('.applecore-group-name-edit')) return;
        if (!header || !scope) return;
        const group = scope.state.groupById(header.dataset.groupId);
        // 点到别处时解除已武装的删除确认
        for (const s of scopes) {
            $list(s)?.querySelectorAll(`.${HEADER_CLASS}.applecore-group-delete-arm`).forEach(h => {
                if (h !== header || !e.target.closest?.('.applecore-group-delete')) disarmDelete(h);
            });
        }
        if (!group) return;
        if (e.target.closest('.applecore-group-grip')) return;
        e.preventDefault(); e.stopPropagation();
        if (e.target.closest('.applecore-group-export')) {
            // 整组导出：成员脚本按当前顺序打包成原生导入认的数组 JSON，
            // 标签字段本来就常驻在对象上，导入回来自动重建这一组。
            scope.state.syncLabels(scope.adapter.getScripts());
            const members = scope.adapter.getScripts()
                .filter(s => scope.state.groupOf(s.id) === group.id);
            if (!members.length) return;
            const blob = new Blob([JSON.stringify(members, null, 4)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `regex-${group.name.replace(/[\\/:*?"<>|]/g, '_')}.json`;
            document.body.append(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 4000);
        } else if (e.target.closest('.applecore-group-toggle')) {
            const scripts = scope.adapter.getScripts();
            scope.state.setGroupEnabled(group.id, !group.enabled, scripts);
            scope.adapter.saveScripts(scripts);
            afterMutation(scope);
        } else if (e.target.closest('.applecore-group-chevron') || e.target.closest('.applecore-group-name')) {
            scope.state.setCollapsed(group.id, !group.collapsed);
            applyCollapseDom(scope, header, scope.state.groupById(group.id)); // 定点更新，不整表重装饰（见该函数注释）
        } else if (e.target.closest('.applecore-group-rename')) {
            startInlineEdit(scope, header);
        } else if (e.target.closest('.applecore-group-delete')) {
            handleDeleteClick(scope, header, group);
        }
    }

    function onNewGroupClick(e) {
        const btn = e.target.closest?.('.applecore-group-new');
        if (!btn) return;
        const scope = scopeByKey.get(btn.dataset.scope ?? '');
        if (!scope) return;
        e.preventDefault(); e.stopPropagation();
        const group = scope.state.createGroup('未命名分组');
        afterSilentChange(scope);
        const header = $list(scope)?.querySelector(`.${HEADER_CLASS}[data-group-id="${CSS.escape(group.id)}"]`);
        if (header) startInlineEdit(scope, header);
    }

    function onListMouseDown(e) {
        if (e.target.closest?.('.applecore-group-btn, .applecore-group-actions, .applecore-group-name, .applecore-group-grip')) {
            e.stopPropagation();
        }
    }

    // ---------- 原生 jQuery UI sortable：排除分组头 + 条目拖拽收尾 ----------

    function excludeHeadersFromSortable(scope, list) {
        try {
            const $ = window.jQuery;
            if (!$) return;
            const $l = $(list);
            if (!$l.data('ui-sortable')) return;
            const current = $l.sortable('option', 'cancel');
            if (scope.sortableCancelOriginal === undefined) scope.sortableCancelOriginal = current ?? '';
            if (!String(current ?? '').includes(HEADER_CLASS)) {
                $l.sortable('option', 'cancel', (current ? `${current}, ` : '') + `.${HEADER_CLASS}`);
            }
        } catch { /* 还有捕获阶段拦截兜底 */ }
    }

    let itemDrag = null; // { scope, scriptId, point }

    function onItemDragPointerMove(e) {
        if (itemDrag) itemDrag.point = { x: e.clientX, y: e.clientY };
    }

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
        const selector = SCOPE_DEFS.map(d => `#${d.listId}`).join(', ');
        document.addEventListener('pointermove', onItemDragPointerMove);
        $(document).on('sortstart.applecore-regex', selector, function (event, ui) {
            const scope = scopeByListId.get(this.id);
            if (scope) itemDrag = { scope, scriptId: ui.item?.attr('id') ?? ui.item?.[0]?.id ?? null, point: null };
        });
        $(document).on('sortstop.applecore-regex', selector, function () {
            const scope = scopeByListId.get(this.id);
            const drag = itemDrag;
            itemDrag = null;
            if (!scope) return;
            if (drag?.scope === scope && drag.scriptId && drag.point) {
                const list = $list(scope);
                const header = list ? headerAtPoint(drag.point.x, drag.point.y, list) : null;
                if (header?.dataset.groupId) {
                    // ST 自己的 stop 处理可能已重渲染：先数据层、再 DOM 层，两边都挪
                    moveScriptInData(scope, drag.scriptId, header.dataset.groupId);
                    moveItemNode(scope, drag.scriptId, header.dataset.groupId);
                    scope.state.moveScript(drag.scriptId, header.dataset.groupId);
                    afterMutation(scope);
                    return;
                }
            }
            afterPositionChange(scope);
        });
    }

    // ---------- 分组头拖拽（指针事件 + 落点指示线，手法同预设分组） ----------

    let groupDrag = null; // { scope, pointerId, grip, header, segment, startY, dragging, blocks, target, markedEl }

    // 整组段 = 组头 + 真正属于该组的成员行（按归属，不按位置）：
    // 按位置切段会把组后夹着的未分组条目一起搬走、把散落成员落下，
    // 结算再按位置重算归属，条目就乱了（2027-01-02 实测）。
    function segmentNodesOf(scope, header) {
        const list = $list(scope);
        const gid = header.dataset.groupId;
        const members = list
            ? [...list.querySelectorAll('.regex-script-label[id]')].filter(el => scope.state.groupOf(el.id) === gid)
            : [];
        return [header, ...members];
    }

    function snapshotBlocks(scope, list, segmentSet) {
        const blocks = [];
        const blockByGroup = new Map();
        for (const el of list.children) {
            if (segmentSet.has(el) || !el.classList.contains(HEADER_CLASS)) continue;
            const block = { els: [el], first: el, last: el };
            blocks.push(block);
            blockByGroup.set(el.dataset.groupId, block);
        }
        for (const el of list.children) {
            if (segmentSet.has(el) || el.classList.contains(HEADER_CLASS)) continue;
            if (!el.classList.contains('regex-script-label') || !el.id) continue;
            const block = blockByGroup.get(scope.state.groupOf(el.id));
            if (block) { block.els.push(el); block.last = el; }
            else blocks.push({ els: [el], first: el, last: el });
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
        // 成员散落时块的中点未必按 DOM 顺序单调，落点搜索按中点排序走
        return blocks.sort((a, b) => a.midDocY - b.midDocY);
    }

    function clearDropIndicator(drag) {
        if (drag?.markedEl) {
            drag.markedEl.classList.remove('applecore-drop-before', 'applecore-drop-after');
            drag.markedEl = null;
        }
    }

    const isVisibleEl = el => !!el && (el.offsetHeight > 0 || el.getClientRects().length > 0);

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
        const scope = header ? scopeOfEl(header) : null;
        const list = scope ? $list(scope) : null;
        if (!header || !scope || !list?.contains(header)) return;
        e.preventDefault(); e.stopPropagation();
        // 行下标在拖拽开始时捕获：DOM 行与数据数组同序对应，结算按下标
        // 同步数据顺序，重复 id 时也不会把两个同 id 脚本压成一个。
        const rows = [...list.querySelectorAll('.regex-script-label[id]')];
        const rowIndex = rows.length === scope.adapter.getScripts().length
            ? new Map(rows.map((el, i) => [el, i])) : null;
        groupDrag = { scope, pointerId: e.pointerId, grip, header, segment: segmentNodesOf(scope, header), rowIndex, startY: e.clientY, dragging: false, blocks: null, target: null, markedEl: null };
        try { grip.setPointerCapture(e.pointerId); } catch { /* document 监听兜底 */ }
    }

    function onGripTouchStart(e) {
        if (e.target.closest?.('.applecore-group-grip')) e.stopPropagation();
    }

    function ensureGripCapture(scope) {
        const list = $list(scope);
        if (!list || list === scope.gripListEl) return;
        if (scope.gripListEl) {
            scope.gripListEl.removeEventListener('pointerdown', onGripPointerDown, true);
            scope.gripListEl.removeEventListener('touchstart', onGripTouchStart, true);
        }
        list.addEventListener('pointerdown', onGripPointerDown, true);
        list.addEventListener('touchstart', onGripTouchStart, true);
        scope.gripListEl = list;
    }

    function onGripPointerMove(e) {
        const drag = groupDrag;
        if (!drag || e.pointerId !== drag.pointerId) return;
        if (!drag.dragging) {
            if (Math.abs(e.clientY - drag.startY) <= 6) return;
            drag.dragging = true;
            drag.header.classList.add('applecore-group-header-dragging');
            const list = $list(drag.scope);
            list?.classList.add('applecore-group-dragging');
            drag.blocks = list ? snapshotBlocks(drag.scope, list, new Set(drag.segment)) : [];
        }
        e.preventDefault();
        drag.header.style.transform = `translateY(${e.clientY - drag.startY}px)`;
        if (e.clientY < 48) window.scrollBy(0, -12);
        else if (e.clientY > window.innerHeight - 48) window.scrollBy(0, 12);
        if (!drag.blocks?.length) { setDropTarget(drag, null); return; }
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
        if (!drag.dragging) return;
        drag.header.classList.remove('applecore-group-header-dragging');
        drag.header.style.transform = '';
        $list(drag.scope)?.classList.remove('applecore-group-dragging');
        clearDropIndicator(drag);
        const target = drag.target;
        if (!target) return;
        const seg = drag.segment;
        const changes = target.after
            ? seg[0].previousElementSibling !== target.block.last
            : seg[seg.length - 1].nextElementSibling !== target.block.first;
        if (!changes) return;
        if (target.after) target.block.last.after(...seg);
        else target.block.first.before(...seg);
        afterGroupDrag(drag.scope, drag.rowIndex);
    }

    // ---------- 重装饰观察 ----------

    function needsDecorate(scope) {
        const list = $list(scope);
        if (!list || destroyed) return false;
        const block = document.getElementById(scope.blockId);
        if (block && !block.querySelector('.applecore-group-new')) return true;
        if (scope.state.identity !== scope.adapter.identity()) return true;
        // 残留的旧分组头（不属于当前 state）也要触发装饰清理，哪怕行都已装饰过
        for (const el of list.querySelectorAll(`.${HEADER_CLASS}`)) {
            if (!scope.state.groupById(el.dataset.groupId)) return true;
        }
        if (scope.state.groups.length && !list.querySelector(`.${HEADER_CLASS}`)) return true;
        return !!list.querySelector('.regex-script-label[id]:not(.applecore-decorated)');
    }

    let observerTimer = null;
    const observer = new MutationObserver(() => {
        if (destroyed) return;
        // 立刻装饰，不用防抖等 150ms：ST 每次保存脚本（比如拖拽松手）都会
        // loadRegexScripts 整体重渲染，裸列表（无分组头、无分组按钮、折叠组成员
        // 全摊开）只要画出来一帧，用户肉眼就能看见一闪（实测截图）。观察者回调
        // 是微任务，赶在下一帧绘制前把装饰补回去，这一帧就不会被看见；
        // 再留一个 60ms 的尾随回合，兜住分多步落地的原生渲染。
        for (const scope of scopes) if (needsDecorate(scope)) decorate(scope);
        clearTimeout(observerTimer);
        observerTimer = setTimeout(() => {
            for (const scope of scopes) if (needsDecorate(scope)) decorate(scope);
        }, 60);
    });

    // ---------- 启动 / 销毁 ----------

    document.addEventListener('click', onListClick, true);
    document.addEventListener('click', onMenuClick);
    document.addEventListener('click', onNewGroupClick);
    document.addEventListener('mousedown', onListMouseDown, true);
    document.addEventListener('pointermove', onGripPointerMove);
    document.addEventListener('pointerup', onGripPointerUp);
    document.addEventListener('pointercancel', onGripPointerUp);
    bindSortable();
    observer.observe(document.body, { childList: true, subtree: true });
    for (const scope of scopes) { ensureGripCapture(scope); decorate(scope); }

    return function destroy() {
        destroyed = true;
        observer.disconnect();
        clearTimeout(observerTimer);
        document.removeEventListener('click', onListClick, true);
        document.removeEventListener('click', onMenuClick);
        document.removeEventListener('click', onNewGroupClick);
        document.removeEventListener('mousedown', onListMouseDown, true);
        document.removeEventListener('pointermove', onGripPointerMove);
        document.removeEventListener('pointermove', onItemDragPointerMove);
        document.removeEventListener('pointerup', onGripPointerUp);
        document.removeEventListener('pointercancel', onGripPointerUp);
        window.jQuery?.(document).off('.applecore-regex');
        closeMenu();
        if (groupDrag) {
            clearDropIndicator(groupDrag);
            groupDrag.header.classList.remove('applecore-group-header-dragging');
            groupDrag.header.style.transform = '';
            groupDrag = null;
        }
        for (const scope of scopes) {
            if (scope.settleTimer) { clearTimeout(scope.settleTimer); scope.settleTimer = null; }
            if (scope.gripListEl) {
                scope.gripListEl.removeEventListener('pointerdown', onGripPointerDown, true);
                scope.gripListEl.removeEventListener('touchstart', onGripTouchStart, true);
                scope.gripListEl = null;
            }
            try {
                const list = $list(scope);
                if (list && scope.sortableCancelOriginal !== undefined && window.jQuery?.(list).data('ui-sortable')) {
                    window.jQuery(list).sortable('option', 'cancel', scope.sortableCancelOriginal);
                }
            } catch { /* ignore */ }
            document.querySelectorAll(`.applecore-group-new[data-scope="${scope.key}"]`).forEach(el => el.remove());
            document.getElementById(scope.blockId)?.querySelector('.applecore-regex-block-head')
                ?.classList.remove('applecore-regex-block-head');
            const list = $list(scope);
            list?.classList.remove('applecore-groups-on', 'applecore-regex-list', 'applecore-group-dragging');
            list?.querySelectorAll(`.${HEADER_CLASS}`).forEach(el => el.remove());
            list?.querySelectorAll('.regex-script-label').forEach(row => {
                row.classList.remove('applecore-member-collapsed', 'applecore-member-group-off', 'applecore-decorated');
                row.querySelector('.applecore-group-btn')?.remove();
                row.querySelector('.applecore-copy-regex')?.remove();
            });
        }
    };
}
