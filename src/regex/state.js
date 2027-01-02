// 正则分组的数据层（单个 scope 一份）：加载 / 归一化 / 保存 + 组开关的遮罩语义。
// 结构与预设分组的 state.js 平行，差异只在遮罩落点：正则脚本的开关是 script.disabled
// （true = 禁用），关组 = 把成员 disabled 压成 true、各自原状态记在 scripts[id].ownDisabled
// 账本里，开组按账本恢复。脚本数组的读写走 st.js 的 scope adapter。
//
// 分段模型（与预设分组一致）：组 = 脚本数组里一段连续条目，视觉顺序 = 执行顺序
// （ST 的 regex engine 按数组顺序跑，已核实）。柏宝箱是显式映射模型（{groupId, order}
// 元数据），迁移时按它的 order 做一次性分段归一化收编。
//
// 存在性语义（与预设分组一致，防「删了又复活」）：adapter 说「我们的键存在」
// （哪怕是空状态）即权威；只有键不存在时才认领柏宝箱的数据，认领后清掉它的残留叶子。

const BAIBAI_SPECIAL = new Set(['__ungrouped', '__pending_assignment', 'ungrouped', 'pending']);

function isEmptyState(state) {
    return !state || (!state.groups?.length && !Object.keys(state.scripts ?? {}).length);
}

export class RegexGroupState {
    /** adapter: makeAdapters() 造出的某个 scope 的数据通道。 */
    constructor(adapter) {
        this.adapter = adapter;
        this.identity = null; // 当前已加载的 scope 身份（预设名/角色头像变了要重载）
        this.groups = [];     // [{id, name, order, collapsed, enabled, beforeKey}]
        this.scripts = {};    // scriptId -> {groupId, ownDisabled?}
        this.normalizedOnce = false;
    }

    /** 身份对不上就按当前 scope 重新加载并归一化。orderIds = 当前脚本数组顺序。 */
    load(orderIds) {
        this.identity = this.adapter.identity();
        const { ours, baibai } = this.adapter.readMeta();
        let raw = null;
        let migrated = false;
        if (ours !== undefined && ours !== null) {
            raw = ours;
        } else if (!isEmptyState(baibai)) {
            raw = convertBaibai(baibai);
            migrated = true;
        }
        this.groups = Array.isArray(raw?.groups) ? raw.groups : [];
        this.scripts = raw?.scripts && typeof raw.scripts === 'object' ? raw.scripts : {};
        this.normalize(orderIds);
        if (migrated) { this.save(); this.adapter.clearBaibai(); }
        return this;
    }

    /** 删掉已不存在的脚本/分组引用，分组 order 重排为连续整数。 */
    normalize(orderIds) {
        const validIds = new Set(orderIds);
        const seen = new Set();
        this.groups = this.groups
            .filter(g => g && typeof g === 'object' && g.id && !seen.has(g.id) && seen.add(g.id))
            .map((g, i) => ({
                id: String(g.id),
                name: String(g.name || '未命名分组'),
                order: Number.isFinite(Number(g.order)) ? Number(g.order) : i,
                collapsed: !!g.collapsed,
                enabled: g.enabled !== false,
                beforeKey: typeof g.beforeKey === 'string' ? g.beforeKey : null,
            }))
            .sort((a, b) => a.order - b.order)
            .map((g, i) => ({ ...g, order: i }));
        const groupIds = new Set(this.groups.map(g => g.id));
        // 空 id 列表 = 脚本数据还没就绪的瞬时状态，绝不能当成「脚本全删了」
        // 清光归属（与预设分组 2026-12-09 的事故同类，那边还因此丢过导入预设
        // 的整套分组）。id 列表为空时只清分组引用。
        for (const id of Object.keys(this.scripts)) {
            if (!groupIds.has(this.scripts[id]?.groupId)) delete this.scripts[id];
            else if (validIds.size && !validIds.has(id)) delete this.scripts[id];
        }
    }

    save() {
        // 身份已变（切预设/切角色）但 state 还没按新身份重载时绝不落盘：
        // adapter.saveMeta 按当前身份写，会把上一个预设/角色的分组写进
        // 新的里面（2026-12-23 Ziv 切预设后旧空组残留即此路）。
        if (this.identity !== this.adapter.identity()) return;
        this.adapter.saveMeta({ groups: this.groups, scripts: this.scripts });
    }

    groupById(id) { return this.groups.find(g => g.id === id) ?? null; }
    groupOf(scriptId) { return this.scripts[scriptId]?.groupId ?? null; }
    membersOf(groupId, orderIds) { return orderIds.filter(id => this.groupOf(id) === groupId); }

    createGroup(name, { withScriptId = null } = {}) {
        const group = {
            id: `acg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
            name: name || '未命名分组',
            order: this.groups.length,
            collapsed: false,
            enabled: true,
            beforeKey: null,
        };
        this.groups.push(group);
        if (withScriptId) this.scripts[withScriptId] = { groupId: group.id };
        this.save();
        return group;
    }

    renameGroup(id, name) {
        const group = this.groupById(id);
        if (group && name) { group.name = name; this.save(); }
    }

    /** 删组不删脚本：成员回到未分组，遮罩账本一并清掉。 */
    deleteGroup(id) {
        this.groups = this.groups.filter(g => g.id !== id)
            .map((g, i) => ({ ...g, order: i }));
        for (const [sid, meta] of Object.entries(this.scripts)) {
            if (meta.groupId === id) delete this.scripts[sid];
        }
        this.save();
    }

    setCollapsed(id, collapsed) {
        const group = this.groupById(id);
        if (group) { group.collapsed = collapsed; this.save(); }
    }

    moveScript(scriptId, groupId) {
        if (groupId) this.scripts[scriptId] = { ...(this.scripts[scriptId] ?? {}), groupId };
        else delete this.scripts[scriptId];
        this.save();
    }

    /**
     * 按一段新的扁平顺序重算归属（拖拽结束后调用）。与预设分组同名方法同逻辑：
     * 头之后、下一个头之前的条目归该头；空组按 beforeKey 记锚点（'s:<脚本id>' /
     * 'g:<组id>' / null=末尾），供列表被原生重建后复位。
     */
    recomputeFromSegments(segments, { reassignMembership = true } = {}) {
        // 整组拖拽只换组的位置，成员归属是权威、不能按落点位置重算：
        // 组与组之间夹着未分组条目（或成员散落）时，按位置重算会把组外
        // 条目卷进组里、把散落成员划给邻组（2027-01-02 实测条目乱）。
        if (reassignMembership) {
            let current = null;
            for (const seg of segments) {
                if (seg.type === 'header') current = seg.groupId;
                else if (current) this.scripts[seg.scriptId] = { ...(this.scripts[seg.scriptId] ?? {}), groupId: current };
                else delete this.scripts[seg.scriptId];
            }
        }
        const headerOrder = segments.filter(s => s.type === 'header').map(s => s.groupId);
        this.groups.sort((a, b) => headerOrder.indexOf(a.id) - headerOrder.indexOf(b.id))
            .forEach((g, i) => { g.order = i; });
        const memberCount = new Map();
        for (const meta of Object.values(this.scripts)) {
            if (meta.groupId) memberCount.set(meta.groupId, (memberCount.get(meta.groupId) ?? 0) + 1);
        }
        segments.forEach((seg, i) => {
            if (seg.type !== 'header') return;
            const group = this.groupById(seg.groupId);
            if (!group) return;
            if (memberCount.get(seg.groupId)) { group.beforeKey = null; return; }
            const next = segments[i + 1];
            group.beforeKey = !next ? null
                : next.type === 'script' ? `s:${next.scriptId}` : `g:${next.groupId}`;
        });
        this.save();
    }

    // ---- 组开关遮罩（落在脚本数组的 disabled 上）----

    /** 把遮罩应用到脚本数组；有改动返回 true（落盘由调用方负责）。 */
    applyMask(scripts) {
        if (!Array.isArray(scripts)) return false;
        let changed = false;
        for (const script of scripts) {
            const meta = this.scripts[script.id];
            const group = meta?.groupId ? this.groupById(meta.groupId) : null;
            if (group && !group.enabled) {
                if (meta.ownDisabled === undefined) { meta.ownDisabled = !!script.disabled; changed = true; }
                if (script.disabled !== true) { script.disabled = true; changed = true; }
            } else if (meta && meta.ownDisabled !== undefined) {
                script.disabled = meta.ownDisabled;
                delete meta.ownDisabled;
                changed = true;
            }
        }
        if (changed) this.save();
        return changed;
    }

    setGroupEnabled(id, enabled, scripts) {
        const group = this.groupById(id);
        if (!group) return;
        group.enabled = enabled;
        this.save();
        this.applyMask(scripts);
    }

    /**
     * 成员在自己组被关掉时被单独点了开关：ST 原生处理已经把 script.disabled 翻成了
     * 用户想要的「自己的状态」——把它记进账本（ownDisabled），再把 disabled 压回 true
     * （遮罩还在），等组重新打开时按新账恢复。落盘由调用方负责。
     */
    noteMemberToggledWhileDisabled(scriptId, scripts) {
        const meta = this.scripts[scriptId];
        const group = meta?.groupId ? this.groupById(meta.groupId) : null;
        if (!group || group.enabled) return;
        const script = scripts?.find(s => s.id === scriptId);
        if (!script) return;
        meta.ownDisabled = !!script.disabled;
        script.disabled = true;
        this.save();
    }

    // ---- 分组标签（常驻脚本对象，导出自带、导入重建）----
    // ST 原生导出把脚本对象整个打包、原生导入整包收下（只换新 id），多出的字段
    // 不会被剥掉（源码核实）。所以把组名写进每条脚本的 applecore_group 字段，
    // 原生单条/批量导出就自带分组；导入回来时 adoptLabels 按组名重建。
    // 组被关掉时另带 applecore_group_off + 每条自己的 applecore_own_disabled，
    // 遮罩账本也能原样恢复。空组没有成员可贴标签，导出带不走（可接受）。

    /** 把标签同步进脚本数组（分组状态是权威，标签只是它的影子）。有改动返回 true。 */
    syncLabels(scripts) {
        if (!Array.isArray(scripts)) return false;
        let changed = false;
        for (const script of scripts) {
            const meta = this.scripts[script.id];
            const group = meta?.groupId ? this.groupById(meta.groupId) : null;
            const want = group ? group.name : undefined;
            if (script.applecore_group !== want) {
                if (want === undefined) delete script.applecore_group;
                else script.applecore_group = want;
                changed = true;
            }
            const wantOff = group && !group.enabled ? true : undefined;
            if (script.applecore_group_off !== wantOff) {
                if (wantOff === undefined) delete script.applecore_group_off;
                else script.applecore_group_off = true;
                changed = true;
            }
            const wantOwn = meta?.ownDisabled !== undefined ? !!meta.ownDisabled : undefined;
            if (script.applecore_own_disabled !== wantOwn) {
                if (wantOwn === undefined) delete script.applecore_own_disabled;
                else script.applecore_own_disabled = wantOwn;
                changed = true;
            }
        }
        return changed;
    }

    /**
     * 认领带标签但还没归属的脚本（导入进来的，或分组数据丢失后剩下的）：
     * 按组名找现有组、没有就新建，成员归进去；带 off 标签的组恢复关闭状态与账本。
     * 已有归属的脚本不动（状态权威，标签随后由 syncLabels 刷正，所以用户主动
     * 移出分组后标签已被清掉，不会复活）。有认领返回 true。
     */
    adoptLabels(scripts) {
        if (!Array.isArray(scripts)) return false;
        let changed = false;
        for (const script of scripts) {
            const name = typeof script.applecore_group === 'string' ? script.applecore_group.trim() : '';
            if (!name || this.groupOf(script.id)) continue;
            let group = this.groups.find(g => g.name === name);
            if (!group) {
                group = {
                    id: `acg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
                    name,
                    order: this.groups.length,
                    collapsed: false,
                    enabled: true,
                    beforeKey: null,
                };
                this.groups.push(group);
            }
            const meta = { groupId: group.id };
            if (script.applecore_group_off) {
                group.enabled = false;
                if (typeof script.applecore_own_disabled === 'boolean') meta.ownDisabled = script.applecore_own_disabled;
            }
            this.scripts[script.id] = meta;
            changed = true;
        }
        if (changed) this.save();
        return changed;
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

/** 柏宝箱映射模型 → 我们的形状：特殊桶（未分组/待分配）的归属直接丢弃，组内顺序靠 order 在归一化时体现。 */
function convertBaibai(raw) {
    const groups = (Array.isArray(raw?.groups) ? raw.groups : [])
        .filter(g => g && g.id && !BAIBAI_SPECIAL.has(g.id))
        .map((g, i) => ({
            id: String(g.id),
            name: String(g.name || '未命名分组'),
            order: Number.isFinite(Number(g.order)) ? Number(g.order) : i,
            collapsed: !!g.collapsed,
            enabled: g.enabled !== false,
            beforeKey: null,
        }));
    const valid = new Set(groups.map(g => g.id));
    const scripts = {};
    for (const [sid, meta] of Object.entries(raw?.scripts ?? {})) {
        const gid = meta?.groupId;
        if (gid && valid.has(gid)) scripts[sid] = { groupId: gid };
    }
    return { groups, scripts };
}
