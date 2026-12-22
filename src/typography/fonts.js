// 字体加载：内置字体走 CDN URL，导入字体文件存 IndexedDB，统一 FontFace API 注册。
// 已注册的 family 不重复注册；加载失败静默（回退主题字体），面板里给状态提示。
import { BUILTIN_FONTS } from './core.js';

const DB_NAME = 'applecore-typography';
const STORE = 'font-files';
const loaded = new Map(); // fontId -> family
const loading = new Map(); // fontId -> Promise<family|''>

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

export function familyOf(fontId) {
    if (!fontId) return '';
    const builtin = BUILTIN_FONTS.find((f) => f.id === fontId);
    if (builtin) return builtin.family;
    if (fontId.startsWith('imported:')) return importedFamily(fontId);
    return '';
}

async function register(family, source) {
    const face = new FontFace(family, source);
    await face.load();
    document.fonts.add(face);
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
                    const family = await register(builtin.family, `url("${url}") format("woff2")`);
                    loaded.set(fontId, family);
                    return family;
                } catch { /* 换下一个地址（main 没有就 dev） */ }
            }
            return '';
        }
        if (fontId.startsWith('imported:')) {
            try {
                const blob = await idb('get', fontId);
                if (!blob) return '';
                const buf = await blob.arrayBuffer();
                const family = await register(importedFamily(fontId), buf);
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

export async function saveImportedFont(fontId, file) {
    await idb('put', fontId, file);
}

export async function deleteImportedFont(fontId) {
    loaded.delete(fontId);
    try { await idb('delete', fontId); } catch { /* ignore */ }
}
