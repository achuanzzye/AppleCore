// 角色卡详情页的数据层：当前编辑角色的定位、绑定世界书读写、
// 角色属性合并保存（merge-attributes）、预设快照的存储与应用引擎。

import { getContext as presetCtx, getPresetName, getOaiSettings, getPromptManager, getPromptOrder, savePromptOrder, isGenerating } from '../preset/st.js';

export function getContext() {
    try {
        return window.SillyTavern?.getContext?.() ?? null;
    } catch {
        return null;
    }
}

export function toast(msg, type = 'info') {
    try {
        const t = window.toastr;
        if (t && typeof t[type] === 'function') { t[type](msg); return; }
        if (t && typeof t.info === 'function') t.info(msg);
    } catch { /* 通知失败不影响功能 */ }
}

function $(sel) { return document.querySelector(sel); }

/** 角色编辑表单当前对应的头像文件名（表单隐藏字段是最可靠的身份）。 */
export function editedAvatar() {
    return String($('#avatar_url_pole')?.value || '').trim();
}

export function editedChar() {
    const avatar = editedAvatar();
    if (!avatar) return null;
    const chars = getContext()?.characters;
    if (!Array.isArray(chars)) return null;
    return chars.find(c => c && c.avatar === avatar) || null;
}

/** 当前聊天角色的头像文件名（不是编辑中的那个）。 */
export function currentChatAvatar() {
    const ctx = getContext();
    const id = ctx?.characterId;
    if (id === undefined || id === null) return '';
    return String(ctx?.characters?.[id]?.avatar || '');
}

/** 头像图地址：优先用原生预览图的 src（它永远和当前角色同步）。 */
export function editedAvatarSrc() {
    const img = $('#avatar_load_preview');
    return img?.getAttribute('src') || '';
}

/** 导入日期文案（MM-DD）。 */
export function editedCreateDateText() {
    const raw = String($('#create_date_pole')?.value || '').trim();
    if (!raw) return '';
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return '';
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${mm}-${dd}`;
}

/** 全部世界书名（编辑器下拉 option 的 TEXT 才是书名，value 是下标）。 */
export function allBookNames() {
    const sel = $('#world_editor_select');
    if (!sel) return [];
    return [...sel.options].map(o => (o.textContent || '').trim()).filter(t => t && !t.startsWith('---'));
}

/** 读任意角色绑定的世界书（TavernHelper 按名字读；失败退回卡内主书）。 */
export function readCharBooks(char) {
    const primary = String(char?.data?.extensions?.world || '').trim();
    let additional = [];
    try {
        const th = window.TavernHelper;
        if (th?.getCharWorldbookNames && char?.name) {
            const res = th.getCharWorldbookNames(char.name);
            if (res) {
                return {
                    primary: String(res.primary || primary || '').trim(),
                    additional: Array.isArray(res.additional) ? res.additional.map(String) : [],
                };
            }
        }
    } catch { /* 退回主书 */ }
    return { primary, additional };
}

/** 写绑定：当前聊天角色走 TavernHelper rebind（主+附加）；其他角色只写主书（merge-attributes）。 */
export async function writeCharBooks(char, { primary, additional }) {
    if (!char) throw new Error('找不到角色数据');
    if (char.avatar && char.avatar === currentChatAvatar()) {
        const th = window.TavernHelper;
        if (th?.rebindCharWorldbooks) {
            await th.rebindCharWorldbooks('current', { primary: primary || null, additional: additional || [] });
            return { full: true };
        }
    }
    await mergeCharacter(char, { world: primary || '' });
    return { full: false };
}

/**
 * POST /api/characters/merge-attributes 部分更新角色。
 * payload 形状对齐酒馆前端约定：顶层 V1 字段 + data.* V2 字段；
 * data.extensions 由服务端深合并，只精准更新 world，其余扩展键保留。
 */
export async function mergeCharacter(char, patch) {
    if (!char || char.shallow === true) throw new Error('角色数据还没加载完整');
    const ctx = getContext();
    const data = (char.data && typeof char.data === 'object') ? char.data : {};
    const str = v => (v === undefined || v === null ? '' : String(v));
    const payload = {
        avatar: char.avatar,
        name: str(char.name || data.name),
        description: str(char.description ?? data.description),
        personality: str(char.personality ?? data.personality),
        scenario: str(char.scenario ?? data.scenario),
        first_mes: str(char.first_mes ?? data.first_mes),
        mes_example: str(char.mes_example ?? data.mes_example),
        creatorcomment: str(data.creator_notes ?? char.creatorcomment),
        data: {
            name: str(data.name || char.name),
            description: str(data.description ?? char.description),
            personality: str(data.personality ?? char.personality),
            scenario: str(data.scenario ?? char.scenario),
            first_mes: str(data.first_mes ?? char.first_mes),
            mes_example: str(data.mes_example ?? char.mes_example),
            creator_notes: str(data.creator_notes ?? char.creatorcomment),
            system_prompt: str(data.system_prompt),
            post_history_instructions: str(data.post_history_instructions),
            alternate_greetings: Array.isArray(data.alternate_greetings) ? data.alternate_greetings : [],
            extensions: { world: patch.world !== undefined ? String(patch.world || '') : str(data.extensions?.world) },
        },
    };
    const headers = typeof ctx?.getRequestHeaders === 'function'
        ? ctx.getRequestHeaders()
        : { 'Content-Type': 'application/json' };
    const res = await fetch('/api/characters/merge-attributes', {
        method: 'POST', headers, body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`保存失败 (HTTP ${res.status})`);
    // 同步内存与表单隐藏字段
    if (patch.world !== undefined) {
        if (!char.data) char.data = {};
        if (!char.data.extensions) char.data.extensions = {};
        char.data.extensions.world = payload.data.extensions.world;
        const pole = $('#character_world');
        if (pole) pole.value = payload.data.extensions.world;
    }
    return true;
}

/**
 * 直接调导出接口下载角色卡（不再代理原生导出按钮）。
 * TT 里代码点原生 #export_button 打不开 PNG/JSON 选择框（原生手点可以），
 * 两种围栏点击都试过仍没反应，原因不明；直接走接口最稳：选格式 → POST
 * /api/characters/export → 拿回文件字节 → 锚点下载，和酒馆自己的 download() 一样。
 */
export async function exportCharacterCard(format) {
    const avatar = editedAvatar();
    if (!avatar) throw new Error('没有可导出的角色');
    const ctx = getContext();
    const headers = typeof ctx?.getRequestHeaders === 'function'
        ? ctx.getRequestHeaders()
        : { 'Content-Type': 'application/json' };
    const res = await fetch('/api/characters/export', {
        method: 'POST', headers,
        body: JSON.stringify({ avatar_url: avatar, format }),
    });
    if (!res.ok) throw new Error(`导出失败 (HTTP ${res.status})`);
    const buf = await res.arrayBuffer();
    if (!buf.byteLength) throw new Error('导出失败：服务器返回了空文件');
    const cd = res.headers.get('Content-Disposition') || '';
    let fileName = '';
    try {
        const m = /filename="?([^";]+)"?/.exec(cd);
        if (m?.[1]) fileName = decodeURIComponent(m[1]);
    } catch { /* 掉回默认名 */ }
    if (!fileName) fileName = `${avatar.replace(/\.png$/i, '')}.${format}`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([buf], { type: format === 'png' ? 'image/png' : 'application/json' }));
    a.download = fileName;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    return fileName;
}

/* ---------------- 预设快照 ---------------- */

export function snapshotStore() {
    // 注意：必须走 SillyTavern 上下文的 extensionSettings（插件模块 ctx 的同名字段不是这个对象）
    const root = getContext()?.extensionSettings?.AppleCore;
    if (!root) return null;
    if (!root.charDetail || typeof root.charDetail !== 'object') root.charDetail = { snapshots: {} };
    if (!root.charDetail.snapshots || typeof root.charDetail.snapshots !== 'object') root.charDetail.snapshots = {};
    return root.charDetail;
}

export function saveSnapshotStore() {
    try { getContext()?.saveSettingsDebounced?.(); } catch { /* ignore */ }
}

/** promptManager 拿不到时的兜底：直接读 oai_settings.prompt_order（默认条目 character_id=100000）。 */
export function oaiPromptOrder() {
    const list = getOaiSettings()?.prompt_order;
    if (!Array.isArray(list) || !list.length) return null;
    const entry = list.find(e => e && e.character_id === 100000) || list[0];
    return Array.isArray(entry?.order) ? entry.order : null;
}

/** 当前预设的条目开关表 {identifier: enabled}。 */
export function captureCurrentStates() {
    const order = getPromptOrder() ?? oaiPromptOrder();
    if (!Array.isArray(order) || !order.length) return null;
    const states = {};
    for (const e of order) {
        if (e && e.identifier) states[e.identifier] = e.enabled !== false;
    }
    return Object.keys(states).length ? states : null;
}

/** 全部预设名（聊天补全预设下拉的 option 文本）。 */
export function allPresetNames() {
    const sel = $('#settings_preset_openai');
    if (!sel) return [];
    return [...sel.options].map(o => (o.textContent || '').trim()).filter(Boolean);
}

function switchPresetByName(name) {
    const sel = $('#settings_preset_openai');
    if (!sel) return false;
    const opt = [...sel.options].find(o => (o.textContent || '').trim() === name || o.value === name);
    if (!opt) return false;
    sel.value = opt.value;
    try {
        if (window.jQuery) window.jQuery(sel).trigger('change');
        else sel.dispatchEvent(new Event('change', { bubbles: true }));
    } catch { /* 忽略 */ }
    return true;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

let applying = false;
let lastAppliedKey = '';

/**
 * 若当前聊天角色绑了快照：切到绑定预设 + 按快照恢复条目开关。
 * key 防重复：同一聊天 + 同一份快照只应用一次。
 */
export async function maybeApplySnapshot() {
    if (applying || isGenerating()) return;
    const avatar = currentChatAvatar();
    if (!avatar) return;
    const store = snapshotStore();
    const snap = store?.snapshots?.[avatar];
    if (!snap || !snap.presetName || !snap.states) return;
    const chatId = String(getContext()?.chatId ?? '');
    const key = `${avatar}|${chatId}|${snap.updatedAt || ''}`;
    if (key === lastAppliedKey) return;
    applying = true;
    try {
        if (getPresetName() !== snap.presetName) {
            if (!switchPresetByName(snap.presetName)) return;
            for (let i = 0; i < 16 && getPresetName() !== snap.presetName; i++) await sleep(150);
            if (getPresetName() !== snap.presetName) return;
            await sleep(150);
        }
        const order = getPromptOrder() ?? oaiPromptOrder();
        if (!Array.isArray(order)) return;
        let changed = false;
        for (const e of order) {
            const want = snap.states[e.identifier];
            if (typeof want === 'boolean' && (e.enabled !== false) !== want) {
                e.enabled = want;
                changed = true;
            }
        }
        if (changed) {
            // 与预设分组的开关台账同步，避免分组遮罩把快照顶回去
            try {
                const groups = getOaiSettings()?.extensions?.applecore?.presetPromptGroups;
                if (groups?.prompts) {
                    for (const [id, want] of Object.entries(snap.states)) {
                        const rec = groups.prompts[id];
                        if (rec && 'ownEnabled' in rec) rec.ownEnabled = want;
                    }
                }
            } catch { /* 没有分组数据就跳过 */ }
            savePromptOrder();
            try { getPromptManager()?.render?.(); } catch { /* 渲染失败不影响数据 */ }
            const saveBtn = $('#update_oai_preset');
            if (saveBtn) saveBtn.click();
        }
        lastAppliedKey = key;
    } finally {
        applying = false;
    }
}

export function resetSnapshotApplyKey() { lastAppliedKey = ''; }

export { presetCtx, getPresetName };
