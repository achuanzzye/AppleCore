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

import { getOaiSettings, getPromptOrder, getPresetName, savePromptOrder } from './st.js';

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

/**
 * 当前预设数据里真实存在的条目 id（prompts 定义 + prompt_order），拿不到返回 null。
 * 这是归属清理唯一可信的依据：切预设时 oai_settings 整体换新（名字/extensions/
 * prompts 同步更新），但 DOM 列表可能还停在上一个预设（render 被 park 住或还没跑）。
 * 拿 DOM 的 id 去清理新预设的分组数据，会把成员全删光——导入带柏宝箱分组的预设
 * 时实测：组全变空组沉底，只剩 main 等每个预设都有的内置条目还挂着，且迁移路径
 * 当场 save + 清柏宝箱叶子，删得不可恢复。
 */
function presetPromptIds() {
    const oai = getOaiSettings();
    if (!oai) return null;
    const ids = new Set();
    if (Array.isArray(oai.prompts)) {
        for (const p of oai.prompts) if (p?.identifier) ids.add(p.identifier);
    }
    if (Array.isArray(oai.prompt_order)) {
        for (const entry of oai.prompt_order) {
            for (const e of entry?.order ?? []) if (e?.identifier) ids.add(e.identifier);
        }
    }
    return ids.size ? ids : null;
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
        if (ours !== undefined && ours !== null) return { state: clone(ours), source: 'preset' };
        const baibai = getPath(oai.extensions, BAIBAI_PATH);
        if (!isEmptyState(baibai)) return { state: clone(baibai), source: 'baibai' };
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
        if (source === 'baibai') { this.save(); clearBaibaiLeaf(); } // 迁移：采纳后写到我们自己的位置，并清掉柏宝箱的残留叶子，防复活
        return this;
    }

    /** 删掉已不存在的条目/分组引用，分组 order 重排为连续整数。 */
    normalize(orderIds) {
        const seen = new Set();
        this.groups = this.groups
            .filter(g => g && typeof g === 'object' && g.id && !seen.has(g.id) && seen.add(g.id))
            .map((g, i) => ({
                id: String(g.id),
                name: String(g.name || '未命名分组'),
                order: Number.isFinite(Number(g.order)) ? Number(g.order) : i,
                collapsed: !!g.collapsed,
                enabled: g.enabled !== false,
                beforeKey: typeof g.beforeKey === 'string' ? g.beforeKey : null, // 柏宝箱迁移来的组没有这个字段，默认末尾
            }))
            .sort((a, b) => a.order - b.order)
            .map((g, i) => ({ ...g, order: i }));
        const groupIds = new Set(this.groups.map(g => g.id));
        // 归属清理的 id 依据只能用预设数据（见 presetPromptIds），传入的 DOM 顺序
        // 只作并集兜底（防预设数据不全时误删）；拿不到预设数据就只清分组引用、
        // 不清归属——宁可留几个死条目的归属，也不能把活成员删光。空 id 列表同理：
        // 渲染中途的瞬时状态，绝不能当成「条目全删了」（2026-12-09 实测事故：
        // 装饰在列表被原生清空重建的瞬间跑了一遍，映射被清，随后自动保存把空
        // 映射存进了预设，全部分组变空组）。
        const presetIds = presetPromptIds();
        const validIds = presetIds ? new Set([...presetIds, ...(orderIds ?? [])]) : null;
        for (const id of Object.keys(this.prompts)) {
            if (!groupIds.has(this.prompts[id]?.groupId)) delete this.prompts[id];
            else if (validIds && !validIds.has(id)) delete this.prompts[id];
        }
    }

    save() {
        const payload = { groups: this.groups, prompts: this.prompts };
        const oai = getOaiSettings();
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
        this.save();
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
    recomputeFromSegments(segments) {
        let current = null;
        for (const seg of segments) {
            if (seg.type === 'header') current = seg.groupId;
            else if (current) this.prompts[seg.promptId] = { ...(this.prompts[seg.promptId] ?? {}), groupId: current };
            else delete this.prompts[seg.promptId];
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
     * 分段归位：返回一个新顺序（identifier 数组），让每组成员连续，
     * 组的位置 = 它最早成员的位置，成员相对顺序不变，未分组条目原地。
     * 顺序无需改动时返回 null。
     */
    segmentNormalizedOrder(orderIds) {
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
            if (!gid) { result.push(id); return; }
            if (emitted.has(gid)) return; // 已随组首一起发出
            if (firstIndex.get(gid) !== i) return; // 还没到组首位置，等组首时整组发出
            emitted.add(gid);
            result.push(...orderIds.filter(x => this.groupOf(x) === gid));
        });
        const same = result.length === orderIds.length && result.every((v, i) => v === orderIds[i]);
        return same ? null : result;
    }
}
