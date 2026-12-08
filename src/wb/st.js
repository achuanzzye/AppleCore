// 世界书管理：ST 访问层。条目读写走 getContext 的 loadWorldInfo/saveWorldInfo
// （酒馆原生，不依赖酒馆助手）；全局书名单优先问酒馆助手（原脚本同款通道）。
// 数据键尽量沿用原脚本「世界书管理」（桃mini）的约定，保证老数据无缝接续：
//   本聊天覆盖 → chat_metadata.__tao_worldbook_manager_chat_v6__（同键同形）
//   全局参与标记 → 原存 localStorage tao_worldbook_manager_v6_global_participants::<书名>，一次性收编
//   角色参与标记 → 原存它的脚本变量里，脚本已删无法收编；插件存自己的设置，键形照原样复刻

export const CHAT_META_KEY = '__tao_worldbook_manager_chat_v6__';
const GLOBAL_LS_PREFIX = 'tao_worldbook_manager_v6_global_participants::';

export function getCtx() {
    try {
        return window.SillyTavern?.getContext?.() ?? null;
    } catch {
        return null;
    }
}

export function toast(type, message) {
    if (window.toastr?.[type]) window.toastr[type](message);
}

/** FNV-1a 哈希，与原脚本 profileKey 完全一致（角色名::哈希(主开场白)）。 */
export function profileKeyOf(characterName, firstMes) {
    const text = String(firstMes ?? '');
    let result = 2166136261;
    for (let i = 0; i < text.length; i++) result = Math.imul(result ^ text.charCodeAt(i), 16777619);
    return `${String(characterName ?? '')}::${text.length}-${(result >>> 0).toString(36)}`;
}

/** 当前单人角色（群聊返回 null，原脚本同样不处理群聊）。 */
export function getCharacter() {
    const ctx = getCtx();
    if (!ctx || ctx.characterId == null || ctx.groupId != null) return null;
    const character = ctx.characters?.[ctx.characterId];
    if (!character) return null;
    return {
        name: character.name ?? character.data?.name ?? '',
        avatar: character.avatar ?? '',
        firstMes: character.first_mes ?? character.data?.first_mes ?? '',
        bookName: character.data?.extensions?.world ?? null,
    };
}

export function getChatId() {
    const ctx = getCtx();
    try {
        return String(ctx?.getCurrentChatId?.() ?? '');
    } catch {
        return '';
    }
}

/** 上下文令牌：角色/群/聊天任一变化都算上下文切换（原脚本同款思路，不含开场白）。 */
export function contextToken() {
    const ctx = getCtx();
    if (!ctx) return '';
    return JSON.stringify([ctx.characterId ?? null, ctx.groupId ?? null, getChatId()]);
}

/** 读一本世界书，条目整理成数组（按 order、uid 排序，与原生编辑器展示同序）。 */
export async function loadBook(name) {
    const ctx = getCtx();
    if (!ctx || !name || typeof ctx.loadWorldInfo !== 'function') return null;
    const data = await ctx.loadWorldInfo(name);
    if (!data?.entries) return null;
    const entries = Object.values(data.entries)
        .map(entry => ({
            uid: Number(entry.uid),
            name: entry.comment || entry.key?.[0] || `条目 ${entry.uid}`,
            keys: Array.isArray(entry.key) ? entry.key.map(String) : [],
            enabled: entry.disable !== true,
        }))
        .sort((a, b) => (a.uid - b.uid));
    return { name, data, entries };
}

/** 把若干条目的开关写回世界书（data 是 loadBook 返回的原始对象，就地改 disable）。 */
export async function writeEntryStates(book, changes) {
    const ctx = getCtx();
    if (!ctx || typeof ctx.saveWorldInfo !== 'function' || !changes.length) return false;
    for (const change of changes) {
        const entry = book.data.entries[String(change.uid)] ?? book.data.entries[change.uid];
        if (entry) entry.disable = !change.enabled;
    }
    await ctx.saveWorldInfo(book.name, book.data, true);
    if (typeof ctx.reloadWorldInfoEditor === 'function') {
        try { ctx.reloadWorldInfoEditor(book.name); } catch { /* 编辑器没开着也无妨 */ }
    }
    return true;
}

/** 全局启用的世界书名单：酒馆助手接口优先（TT 里有），原生全局兜底。 */
export function getGlobalBookNames() {
    const getter = window.TavernHelper?.getGlobalWorldbookNames ?? window.getGlobalWorldbookNames;
    if (typeof getter === 'function') {
        try {
            return [...new Set((getter() ?? []).map(String).filter(Boolean))];
        } catch { /* 落到空名单 */ }
    }
    return [];
}

/** 本聊天覆盖：沿用原脚本的 chat_metadata 键与形状 {version:6, overrides:{}}。 */
export function loadChatOverrides() {
    const ctx = getCtx();
    const stored = ctx?.chatMetadata?.[CHAT_META_KEY];
    const overrides = stored?.overrides;
    return overrides && typeof overrides === 'object' && !Array.isArray(overrides) ? { ...overrides } : {};
}

export async function saveChatOverrides(overrides) {
    const ctx = getCtx();
    if (!ctx) return false;
    try {
        if (typeof ctx.updateChatMetadata === 'function') {
            ctx.updateChatMetadata({ [CHAT_META_KEY]: { version: 6, overrides: { ...overrides } } }, false);
        } else if (ctx.chatMetadata) {
            ctx.chatMetadata[CHAT_META_KEY] = { version: 6, overrides: { ...overrides } };
        }
        await ctx.saveMetadata?.();
        return true;
    } catch {
        return false;
    }
}

/** 全局条目的覆盖键，与原脚本一致：global::<编码书名>::<uid>。 */
export const globalOverrideKey = (bookName, uid) => `global::${encodeURIComponent(bookName)}::${Number(uid)}`;

/** 插件自己的存储（参与标记）：extension_settings.AppleCore.worldbookManager。 */
export function readStore() {
    const ctx = getCtx();
    const root = ctx?.extensionSettings?.AppleCore;
    if (!root) return null;
    if (!root.worldbookManager || typeof root.worldbookManager !== 'object') {
        root.worldbookManager = { profiles: {}, globalParticipants: {}, adoptedGlobals: false };
    }
    const store = root.worldbookManager;
    if (!store.profiles || typeof store.profiles !== 'object') store.profiles = {};
    if (!store.globalParticipants || typeof store.globalParticipants !== 'object') store.globalParticipants = {};
    return store;
}

export function saveStore() {
    const ctx = getCtx();
    ctx?.saveSettingsDebounced?.();
}

/** 一次性收编原脚本留在 localStorage 的全局参与标记（脚本删了，localStorage 还在）。 */
export function adoptLegacyGlobals(store) {
    if (!store || store.adoptedGlobals) return;
    store.adoptedGlobals = true;
    try {
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (!key?.startsWith(GLOBAL_LS_PREFIX)) continue;
            const bookName = key.slice(GLOBAL_LS_PREFIX.length);
            if (store.globalParticipants[bookName]) continue;
            const parsed = JSON.parse(localStorage.getItem(key) ?? 'null');
            if (parsed?.participants && typeof parsed.participants === 'object') {
                store.globalParticipants[bookName] = { ...parsed.participants };
            }
        }
    } catch { /* localStorage 不可用就跳过收编 */ }
}
