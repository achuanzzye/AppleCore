// 字体加载：内置字体走 CDN URL，导入字体文件存 IndexedDB，链接字体走用户填的 URL，统一 FontFace API 注册。
// 已注册的 family 不重复注册；加载失败静默（回退主题字体），面板里给状态提示。
import { BUILTIN_FONTS } from './core.js';

const DB_NAME = 'applecore-typography';
const STORE = 'font-files';
const loaded = new Map(); // fontId -> family
const loading = new Map(); // fontId -> Promise<family|''>
const faces = new Map(); // fontId -> FontFace[]（照 PuppyType 的 faces 集，删除/换字体时能摘干净）

function openDb() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

async function idb(op, arg, value) {
    const db = await openDb();
    try {
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, op === 'get' ? 'readonly' : 'readwrite');
            const store = tx.objectStore(STORE);
            const req = op === 'get' ? store.get(arg) : op === 'put' ? store.put(value, arg) : store.delete(arg);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    } finally {
        db.close();
    }
}

export const importedFamily = (id) => `AppleCore Imported ${id.replace(/^imported:/, '')}`;
export const urlFamily = (id) => `AppleCore Url ${id.replace(/^url:/, '')}`;

// 链接字体注册表：id -> url。URL 存在 settings.importedFonts 里，
// ensureFont/fontFaceCss 只拿到 id，靠这里查地址（模块 init 与面板增删时同步）。
const urlFonts = new Map();
export function setUrlFonts(importedFonts) {
    urlFonts.clear();
    for (const f of importedFonts ?? []) {
        if (f?.id?.startsWith('url:') && typeof f.url === 'string' && f.url) urlFonts.set(f.id, f.url);
    }
}

/** 按扩展名猜 format()，猜不到不写（浏览器自己嗅）。 */
function formatOf(url) {
    const ext = String(url).split(/[?#]/)[0].split('.').pop()?.toLowerCase();
    return { woff2: 'woff2', woff: 'woff', ttf: 'truetype', otf: 'opentype' }[ext] ?? '';
}
const urlSource = (url) => {
    const fmt = formatOf(url);
    return `url("${url}")${fmt ? ` format("${fmt}")` : ''}`;
};

export function familyOf(fontId) {
    if (!fontId) return '';
    const builtin = BUILTIN_FONTS.find((f) => f.id === fontId);
    if (builtin) return builtin.family;
    if (fontId.startsWith('imported:')) return importedFamily(fontId);
    if (fontId.startsWith('url:')) return urlFamily(fontId);
    return '';
}

// 照 PuppyType 的注册方式：display:'swap'，先 add 进 document.fonts 再 load，
// CSS 引用 family 时浏览器自己会等/换；URL 直载失败时 fetch 成 blob 再试
// （他们的 makeRepair 修复路径，CDN 跳转/缓存抽风时救得回来）。
async function register(fontId, family, source, url) {
    const face = new FontFace(family, source, { display: 'swap' });
    document.fonts.add(face);
    faces.set(fontId, [face]);
    try {
        await face.load();
    } catch (err) {
        if (!url) throw err;
        const buf = await (await fetch(url)).arrayBuffer();
        const fixed = new FontFace(family, buf, { display: 'swap' });
        document.fonts.delete(face);
        document.fonts.add(fixed);
        faces.set(fontId, [fixed]);
        await fixed.load();
    }
    return family;
}

/** 确保字体已加载；返回 family 名，失败返回 ''。 */
export function ensureFont(fontId) {
    if (!fontId) return Promise.resolve('');
    if (loaded.has(fontId)) return Promise.resolve(loaded.get(fontId));
    if (loading.has(fontId)) return loading.get(fontId);
    const task = (async () => {
        const builtin = BUILTIN_FONTS.find((f) => f.id === fontId);
        if (builtin) {
            for (const url of builtin.urls) {
                try {
                    const family = await register(fontId, builtin.family, `url("${url}") format("woff2")`, url);
                    loaded.set(fontId, family);
                    return family;
                } catch { /* 换下一个地址（dev 没有就 main） */ }
            }
            return '';
        }
        if (fontId.startsWith('imported:')) {
            try {
                const blob = await idb('get', fontId);
                if (!blob) return '';
                const buf = await blob.arrayBuffer();
                const family = await register(fontId, importedFamily(fontId), buf);
                loaded.set(fontId, family);
                return family;
            } catch {
                return '';
            }
        }
        if (fontId.startsWith('url:')) {
            const url = urlFonts.get(fontId);
            if (!url) return '';
            try {
                // register 失败会 fetch 成 blob 重试；对方没开 CORS 就静默失败回退主题字体
                const family = await register(fontId, urlFamily(fontId), urlSource(url), url);
                loaded.set(fontId, family);
                return family;
            } catch {
                return '';
            }
        }
        return '';
    })();
    loading.set(fontId, task);
    task.finally(() => loading.delete(fontId));
    return task;
}

const objectUrls = new Map(); // imported fontId -> blob URL（父文档创建，同源 iframe 可用）

/**
 * 生成 @font-face CSS 文本，供注入 iframe（父文档 FontFace 不跨 iframe）。
 * 内置字体 dev/main 两个 src 都写，浏览器自己选能加载的；
 * 导入字体读 IndexedDB blob 转 object URL（缓存复用）。
 */
export async function fontFaceCss(fontId) {
    const family = familyOf(fontId);
    if (!family) return '';
    const builtin = BUILTIN_FONTS.find((f) => f.id === fontId);
    if (builtin) {
        const src = builtin.urls.map((u) => `url("${u}") format("woff2")`).join(', ');
        return `@font-face { font-family: "${family}"; src: ${src}; font-display: swap; }`;
    }
    if (fontId.startsWith('url:')) {
        const url = urlFonts.get(fontId);
        if (!url) return '';
        return `@font-face { font-family: "${family}"; src: ${urlSource(url)}; font-display: swap; }`;
    }
    if (fontId.startsWith('imported:')) {
        try {
            if (!objectUrls.has(fontId)) {
                const blob = await idb('get', fontId);
                if (!blob) return '';
                objectUrls.set(fontId, URL.createObjectURL(blob));
            }
            return `@font-face { font-family: "${family}"; src: url("${objectUrls.get(fontId)}"); font-display: swap; }`;
        } catch {
            return '';
        }
    }
    return '';
}

export async function saveImportedFont(fontId, file) {
    await idb('put', fontId, file);
}

export async function deleteImportedFont(fontId) {
    loaded.delete(fontId);
    urlFonts.delete(fontId);
    if (objectUrls.has(fontId)) {
        URL.revokeObjectURL(objectUrls.get(fontId));
        objectUrls.delete(fontId);
    }
    for (const face of faces.get(fontId) ?? []) document.fonts.delete(face);
    faces.delete(fontId);
    if (!fontId.startsWith('url:')) {
        try { await idb('delete', fontId); } catch { /* ignore */ }
    }
}
