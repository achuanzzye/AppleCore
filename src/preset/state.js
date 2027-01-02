// 预设分组的数据层：加载 / 归一化 / 保存分组状态，以及组开关的遮罩语义。
//
// 存储位置（首选）：当前预设自身的 extensions 字段，随预设导出/导入/重命名走：
//   oai_settings.extensions.applecore.presetPromptGroups
//   = { groups: [{id, name, order, collapsed, enabled, beforeKey}], prompts: { promptId: {groupId, ownEnabled?} } }
// beforeKey 是空分组的位置锚点（'p:<promptId>' / 'g:<groupId>' / null=末尾）：空组没有成员
// 可锚定，列表被原生重建后只能靠它复位；非空组靠第一个成员锚定，不用它。
// 拿不到预设设置对象时降级：存 extension_settings.AppleCore.presetGroupsFallback[预设名]，并打一条警告。
// 迁移：我们自己的位置「键不存在」、但柏宝箱的位置（extensions.baibaiToolkit.presetPromptGroups）有数据时，
// 采纳一次，采纳后把柏宝箱的那个叶子删掉（防复活 + 清残留）。键存在但内容为空 = 用户删光了，是权威状态，绝不回头采纳。
//
// 分段模型：组 = prompt_order 里一段连续条目，视觉顺序 = 发送顺序。
// 组开关是遮罩：关组时把成员在 prompt_order 里的 enabled 压成 false，同时把成员自己的开关
// 记在 prompts[id].ownEnabled 里；开组时按 ownEnabled 原样恢复。ST 只认 prompt_order，
// 所以遮罩必须落到这一层才真的有效——这是 v1 选定的实现，ownEnabled 就是为此存在的账本。

import { getOaiSettings, getPresetPromptIds, getPresetName, savePromptOrder } from './st.js';

const OUR_PATH = ['applecore', 'presetPromptGroups'];
const BAIBAI_PATH = ['baibaiToolkit', 'presetPromptGroups'];

let fallbackStore = null; // 由模块 init 时注入：extension_settings.AppleCore（可变对象）
let warnedFallback = false;

export function setFallbackStore(store) { fallbackStore = store; }

function getPath(obj, path) {
    let cur = obj;
    for (const key of path) {
        if (!cur || typeof cur !== 'object') return undefined;
        cur = cur[key];
    }
    return cur;
}

function setPath(obj, path, value) {
    let cur = obj;
    for (const key of path.slice(0, -1)) {
        if (!cur[key] || typeof cur[key] !== 'object') cur[key] = {};
        cur = cur[key];
    }
    cur[path[path.length - 1]] = value;
}

function isEmptyState(state) {
    return !state || (!state.groups?.length && !Object.keys(state.prompts ?? {}).length);
}

/** 数据丰富度：有名字的组 + 有归属的条目。退化状态（只剩无名空组/全空）= 0。 */
function richness(state) {
    if (!state || typeof state !== 'object') return 0;
    const named = (Array.isArray(state.groups) ? state.groups : [])
        .filter(g => g && String(g.name || g.title || g.label || '').trim() && String(g.name || g.title || g.label).trim() !== '未命名分组').length;
    const members = state.prompts && typeof state.prompts === 'object' ? Object.keys(state.prompts).length : 0;
    return named * 1000 + members;
}

function backupState() {
    const name = getPresetName();
    return name ? fallbackStore?.presetGroupsBackup?.[name] : undefined;
}

function clone(state) {
    return state ? JSON.parse(JSON.stringify(state)) : null;
}

/** 读当前预设的原始分组状态（未归一化），带来源标记。 */
function readRawState() {
    const oai = getOaiSettings();
    if (oai) {
        oai.extensions ??= {};
        const ours = getPath(oai.extensions, OUR_PATH);
        // 「键存在」即权威，哪怕内容是空的：用户把分组全删光时我们存的就是空状态，
        // 若按「空 = 没写过」处理，就会掉下去把柏宝箱的旧数据再采纳一遍——删掉的组
        // 全数复活（实测踩过）。只有键根本不存在时，才轮到迁移采纳。
        const baibai = getPath(oai.extensions, BAIBAI_PATH);
        if (ours !== undefined && ours !== null) {
            // 止血（2027-01-02 分组丢失）：我们的键只剩退化状态（无名空组）时，
            // 若柏宝箱/备份里还有更完整的数据，优先采纳完整的，绝不拿退化状态
            // 当权威再保存回去覆盖。正常删光分组时备份同步更新（见 save），
            // 不会把删掉的组复活。
            if (richness(ours) === 0) {
                const richer = [baibai, backupState()].filter(s => richness(s) > 0)
                    .sort((a, b) => richness(b) - richness(a))[0];
                if (richer) return { state: clone(richer), source: richer === baibai ? 'baibai' : 'preset' };
            }
            return { state: clone(ours), source: 'preset' };
        }
        if (!isEmptyState(baibai)) return { state: clone(baibai), source: 'baibai' };
        const backup = backupState();
        if (richness(backup) > 0) return { state: clone(backup), source: 'preset' };
        return { state: null, source: 'preset' };
    }
    if (!warnedFallback) {
        warnedFallback = true;
        console.warn('[AppleCore] 拿不到当前预设的设置对象，分组数据改存扩展设置（按预设名索引），导出预设时不会带走。');
    }
    const name = getPresetName();
    const stored = fallbackStore?.presetGroupsFallback?.[name];
    if (stored !== undefined && stored !== null) return { state: clone(stored), source: 'fallback' };
    const storedBaibai = fallbackStore?.presetGroupsFallbackBaibai?.[name];
    if (!isEmptyState(storedBaibai)) return { state: clone(storedBaibai), source: 'baibai' };
    return { state: null, source: 'fallback' };
}

/**
 * 迁移采纳完成后，把柏宝箱留在预设里的 presetPromptGroups 叶子删掉。
 * 不删的话它永远躺在预设文件里：既是用户说的「残留数据」，也是复活的源头。
 * 只删这一个叶子，baibaiToolkit 的其他键（正则分组等）原样不动。
 * 这里只改活对象，落盘随下一次预设保存（自动保存或用户手动保存）一起走，
 * 不为了清理而单独触发保存——decorate/load 路径不许 schedule 自动保存（不变量）。
 */
function clearBaibaiLeaf() {
    const oai = getOaiSettings();
    const toolkit = oai?.extensions?.baibaiToolkit;
    if (toolkit && typeof toolkit === 'object' && 'presetPromptGroups' in toolkit) {
        delete toolkit.presetPromptGroups;
    }
    const name = getPresetName();
    const fb = fallbackStore?.presetGroupsFallbackBaibai;
    if (fb && name in fb) delete fb[name];
}

export class GroupState {
    constructor() {
        this.presetName = '';
        this.groups = [];   // [{id, name, order, collapsed, enabled}]
        this.prompts = {};  // promptId -> {groupId, ownEnabled?}
        this.source = 'preset';
        this.normalizedOnce = false; // 本会话内是否已对这个预设做过分段归位
    }

    /** 按当前预设重新加载并归一化。orderIds = 当前 prompt_order 的 identifier 顺序。 */
    load(orderIds) {
        this.presetName = getPresetName();
        const { state, source } = readRawState();
        this.source = source;
        this.groups = Array.isArray(state?.groups) ? state.groups : [];
        this.prompts = state?.prompts && typeof state.prompts === 'object' ? state.prompts : {};
        this.normalize(orderIds);
        if (richness({ groups: this.groups, prompts: this.prompts }) > 0 && fallbackStore && this.presetName) {
            fallbackStore.presetGroupsBackup ??= {};
            fallbackStore.presetGroupsBackup[this.presetName] = clone({ groups: this.groups, prompts: this.prompts });
        }
        if (source === 'baibai') { this.save(); clearBaibaiLeaf(); } // 迁移：采纳后写到我们自己的位置，并清掉柏宝箱的残留叶子，防复活
        return this;
    }

    /** 删掉已不存在的条目/分组引用，分组 order 重排为连续整数。 */
    normalize(orderIds) {
        const stateGroupsRaw = this.groups;
        const seen = new Set();
        this.groups = this.groups
            .filter(g => g && typeof g === 'object' && g.id && !seen.has(g.id) && seen.add(g.id))
            .map((g, i) => ({
                id: String(g.id),
                name: String(g.name || g.title || g.label || '未命名分组'),
                order: Number.isFinite(Number(g.order)) ? Number(g.order) : i,
                collapsed: !!g.collapsed,
                enabled: g.enabled !== false,
                beforeKey: typeof g.beforeKey === 'string' ? g.beforeKey : null, // 柏宝箱迁移来的组没有这个字段，默认末尾
            }))
            .sort((a, b) => a.order - b.order)
            .map((g, i) => ({ ...g, order: i }));
        // 异构数据兜底：成员写在组对象 members 数组里、或 prompts 值是组 id 字符串时，先折成标准形
        for (const g of this.groups) {
            const raw = (Array.isArray(stateGroupsRaw) ? stateGroupsRaw : []).find(x => String(x?.id) === g.id);
            for (const pid of (Array.isArray(raw?.members) ? raw.members : [])) {
                if (pid && !this.prompts[pid]) this.prompts[pid] = { groupId: g.id };
            }
        }
        for (const [pid, meta] of Object.entries(this.prompts)) {
            if (typeof meta === 'string') this.prompts[pid] = { groupId: meta };
        }
        const groupIds = new Set(this.groups.map(g => g.id));
        // 归属清理的 id 依据只能用预设数据（见 st.js getPresetPromptIds），传入的
        // DOM 顺序只作并集兜底（防预设数据不全时误删）；拿不到预设数据就只清
        // 分组引用、不清归属——宁可留几个死条目的归属，也不能把活成员删光。
        // 空 id 列表同理：渲染中途的瞬时状态，绝不能当成「条目全删了」
        // （2026-12-09 实测事故：装饰在列表被原生清空重建的瞬间跑了一遍，
        // 映射被清，随后自动保存把空映射存进了预设，全部分组变空组）。
        const presetIds = getPresetPromptIds();
        const validIds = presetIds ? new Set([...presetIds, ...(orderIds ?? [])]) : null;
        for (const id of Object.keys(this.prompts)) {
            if (!groupIds.has(this.prompts[id]?.groupId)) delete this.prompts[id];
            else if (validIds && !validIds.has(id)) delete this.prompts[id];
        }
    }

    save() {
        const payload = { groups: this.groups, prompts: this.prompts };
        const oai = getOaiSettings();
        // 止血：退化状态（无名空组/全空）不许覆盖预设里更完整的分组数据。
        // 用户真删光分组走 deleteGroup，它带 allowDegenerateSave 标记，不受此拦，备份随之同步为空。
        if (oai && richness(payload) === 0) {
            const existing = getPath(oai.extensions ?? {}, OUR_PATH);
            if (richness(existing) > 0 && !this.allowDegenerateSave) {
                console.warn('[AppleCore] 预设分组处于退化状态，已拒绝覆盖预设里的完整分组数据。');
                return;
            }
        }
        // 备份同步：每次保存把当前状态镜像到扩展设置，预设文件被覆盖时还能找回。
        // 删光分组时这里存的也是空状态，加载采纳不会复活。
        if (fallbackStore && (this.presetName || getPresetName())) {
            fallbackStore.presetGroupsBackup ??= {};
            fallbackStore.presetGroupsBackup[this.presetName || getPresetName()] = clone(payload);
        }
        if (oai && this.source !== 'fallback') {
            oai.extensions ??= {};
            setPath(oai.extensions, OUR_PATH, clone(payload));
            return;
        }
        if (fallbackStore) {
            fallbackStore.presetGroupsFallback ??= {};
            fallbackStore.presetGroupsFallback[this.presetName || getPresetName()] = clone(payload);
        }
    }

    groupById(id) { return this.groups.find(g => g.id === id) ?? null; }
    groupOf(promptId) { return this.prompts[promptId]?.groupId ?? null; }
    membersOf(groupId, orderIds) { return orderIds.filter(id => this.groupOf(id) === groupId); }

    createGroup(name, { withPromptId = null } = {}) {
        const group = {
            id: `acg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
            name: name || '未命名分组',
            order: this.groups.length,
            collapsed: false,
            enabled: true,
            beforeKey: null, // 新组先落列表末尾；被拖动/结算后由 recomputeFromSegments 刷新锚点
        };
        this.groups.push(group);
        if (withPromptId) this.prompts[withPromptId] = { groupId: group.id };
        this.save();
        return group;
    }

    renameGroup(id, name) {
        const group = this.groupById(id);
        if (group && name) { group.name = name; this.save(); }
    }

    /** 删组不删条目：成员回到未分组，它们的遮罩账本一并清掉。 */
    deleteGroup(id) {
        this.groups = this.groups.filter(g => g.id !== id)
            .map((g, i) => ({ ...g, order: i }));
        for (const meta of Object.values(this.prompts)) {
            if (meta.groupId === id) meta.groupId = null;
        }
        for (const [pid, meta] of Object.entries(this.prompts)) {
            if (!meta.groupId) delete this.prompts[pid];
        }
        this.allowDegenerateSave = true; // 用户真删组，退化结果是权威
        this.save();
        this.allowDegenerateSave = false;
    }

    setCollapsed(id, collapsed) {
        const group = this.groupById(id);
        if (group) { group.collapsed = collapsed; this.save(); }
    }

    movePrompt(promptId, groupId) {
        if (groupId) this.prompts[promptId] = { ...(this.prompts[promptId] ?? {}), groupId };
        else delete this.prompts[promptId];
        this.save();
    }

    /**
     * 按一段新的扁平顺序重算归属（拖拽结束后调用）。
     * segments = [{type:'header', groupId} | {type:'prompt', promptId}]，按 DOM 顺序。
     * 头之后、下一个头之前的条目归该头；第一个头之前的条目未分组。
     */
    recomputeFromSegments(segments, { reassignMembership = true } = {}) {
        // 整组拖拽只换组的位置，成员归属是权威、不能按落点位置重算：
        // 组与组之间夹着未分组条目（或成员散落）时，按位置重算会把组外
        // 条目卷进组里、把散落成员划给邻组（与正则分组同病，2027-01-02）。
        if (reassignMembership) {
            let current = null;
            for (const seg of segments) {
                if (seg.type === 'header') current = seg.groupId;
                else if (current) this.prompts[seg.promptId] = { ...(this.prompts[seg.promptId] ?? {}), groupId: current };
                else delete this.prompts[seg.promptId];
            }
        }
        // 分组 order 按头在扁平顺序里出现的先后重排
        const headerOrder = segments.filter(s => s.type === 'header').map(s => s.groupId);
        this.groups.sort((a, b) => headerOrder.indexOf(a.id) - headerOrder.indexOf(b.id))
            .forEach((g, i) => { g.order = i; });
        // 空组的位置锚点按当前位置刷新：记下它后面紧跟的 segment（条目→'p:id'，分组头→'g:id'，
        // 后面什么都没有→null=末尾）。列表被原生重建、分组头不在 DOM 里时，decorate 靠这个复位；
        // 不刷新的话空组永远只记得「末尾」，拖到哪都会被下一次重装饰弹回去。
        // 非空组靠成员锚定，顺手清掉免得过期锚点误导。
        const memberCount = new Map();
        for (const meta of Object.values(this.prompts)) {
            if (meta.groupId) memberCount.set(meta.groupId, (memberCount.get(meta.groupId) ?? 0) + 1);
        }
        segments.forEach((seg, i) => {
            if (seg.type !== 'header') return;
            const group = this.groupById(seg.groupId);
            if (!group) return;
            if (memberCount.get(seg.groupId)) { group.beforeKey = null; return; }
            const next = segments[i + 1];
            group.beforeKey = !next ? null
                : next.type === 'prompt' ? `p:${next.promptId}` : `g:${next.groupId}`;
        });
        this.save();
    }

    // ---- 组开关遮罩（落在 prompt_order 上，见文件头说明）----

    /** 把遮罩应用到 prompt_order 活数组；有改动返回 true。 */
    applyMask(order) {
        if (!order) return false;
        let changed = false;
        for (const entry of order) {
            const meta = this.prompts[entry.identifier];
            const group = meta?.groupId ? this.groupById(meta.groupId) : null;
            if (group && !group.enabled) {
                if (meta.ownEnabled === undefined) { meta.ownEnabled = entry.enabled !== false; changed = true; }
                if (entry.enabled !== false) { entry.enabled = false; changed = true; }
            } else if (meta && meta.ownEnabled !== undefined) {
                entry.enabled = meta.ownEnabled;
                delete meta.ownEnabled;
                changed = true;
            }
        }
        if (changed) { this.save(); savePromptOrder(); }
        return changed;
    }

    /** 切换整组开关。 */
    setGroupEnabled(id, enabled, order) {
        const group = this.groupById(id);
        if (!group) return;
        group.enabled = enabled;
        this.save();
        this.applyMask(order);
    }

    /**
     * 成员在自己组被关掉时被单独点了一次开关：翻转它记账的 ownEnabled，
     * 条目本身继续保持关闭（遮罩还在），等组重新打开时按新账恢复。
     */
    noteMemberToggledWhileDisabled(promptId, order) {
        const meta = this.prompts[promptId];
        const group = meta?.groupId ? this.groupById(meta.groupId) : null;
        if (!group || group.enabled) return;
        const entry = order?.find(e => e.identifier === promptId);
        meta.ownEnabled = !(meta.ownEnabled ?? (entry ? entry.enabled !== false : true));
        if (entry) entry.enabled = false;
        this.save();
        savePromptOrder();
    }

    /**
     * 分段归位：返回新顺序的下标数组，让每组成员连续，组的位置 = 它最早成员的
     * 位置，成员相对顺序不变，未分组条目原地。顺序无需改动时返回 null。
     * 用下标而不用 id：重复 id（预设作者复制条目时常见）下按 id 重排会把两个
     * 同 id 条目压成同一个对象、丢掉另一个，下标按对象身份走则天然安全。
     */
    segmentNormalizedIndices(orderIds) {
        const firstIndex = new Map();
        orderIds.forEach((id, i) => {
            const gid = this.groupOf(id);
            if (gid && !firstIndex.has(gid)) firstIndex.set(gid, i);
        });
        if (!firstIndex.size) return null;
        const emitted = new Set();
        const result = [];
        orderIds.forEach((id, i) => {
            const gid = this.groupOf(id);
            if (!gid) { result.push(i); return; }
            if (emitted.has(gid)) return;
            if (firstIndex.get(gid) !== i) return;
            emitted.add(gid);
            orderIds.forEach((x, j) => { if (this.groupOf(x) === gid) result.push(j); });
        });
        const same = result.every((v, i) => v === i);
        return same ? null : result;
    }
}
