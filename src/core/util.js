// 全插件共用小工具。
export const escapeHtml = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** 新条目 id：优先 crypto.randomUUID，老 WebView 兜底时间+随机。 */
export function newEntryId() {
    try { return crypto.randomUUID(); } catch { /* fall through */ }
    return `ac-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 副本名：加「 副本」后缀，已是副本再复制不叠。 */
export function copyName(name) {
    const base = String(name ?? '').trim() || '未命名';
    return base.endsWith('副本') ? base : `${base} 副本`;
}
