// API 工作台的数据层：连接（连接配置）的存储、密钥保险箱对接、应用引擎、
// 模型拉取、首次接管。设计参考 st-mate 的 api-backend，但只做常用 5 个来源、
// 不做副通道；密钥绝不明文落盘——只存 ST 保险箱的 secretId，反代密码只走
// ST 原生 oai.proxies 槽位（按 URL 匹配），与 st-mate 同策略。

import { getCtx } from '../wb/st.js';

export { getCtx };

export const SOURCES = {
    custom: {
        id: 'custom', label: '兼容 OpenAI（中转站 / 通用）', shortLabel: '通用接口',
        hint: '各类 API 连接 / 中转 / 兼容 OpenAI 接口',
        modelField: 'custom_model', modelSelectSelector: '#model_custom_select', modelInputSelector: '#custom_model_id',
        urlMode: 'custom_url', urlSelector: '#custom_api_url_text', urlLabel: '接口地址', urlPlaceholder: 'https://接口或连接地址/v1',
        secretKey: 'api_key_custom',
    },
    claude: {
        id: 'claude', label: 'Claude 直连 / 反代', shortLabel: 'Claude',
        hint: 'Anthropic 官方密钥或 Claude 原生格式反代（OpenAI 兼容反代请选「通用接口」）',
        modelField: 'claude_model', modelSelectSelector: '#model_claude_select',
        urlMode: 'reverse_proxy', urlSelector: '#openai_reverse_proxy', urlLabel: '反代地址（官方直连留空）', urlPlaceholder: 'https://…',
        secretKey: 'api_key_claude',
    },
    openrouter: {
        id: 'openrouter', label: 'OpenRouter', shortLabel: 'OpenRouter',
        hint: 'OpenRouter 官方聚合平台',
        modelField: 'openrouter_model', modelSelectSelector: '#model_openrouter_select',
        urlMode: 'none',
        secretKey: 'api_key_openrouter',
    },
    makersuite: {
        id: 'makersuite', label: 'Google AI Studio', shortLabel: 'AI Studio',
        hint: 'Gemini 官方 AI Studio 密钥直连或原生格式反代',
        modelField: 'google_model', modelSelectSelector: '#model_google_select',
        urlMode: 'reverse_proxy', urlSelector: '#openai_reverse_proxy', urlLabel: '反代地址（官方直连留空）', urlPlaceholder: 'https://…',
        secretKey: 'api_key_makersuite',
    },
    vertexai: {
        id: 'vertexai', label: 'Google Vertex AI', shortLabel: 'Vertex AI',
        hint: 'Express API Key 模式；区域与项目在配置里填',
        modelField: 'vertexai_model', modelSelectSelector: '#model_vertexai_select',
        urlMode: 'reverse_proxy', urlSelector: '#openai_reverse_proxy', urlLabel: '反代地址（官方直连留空）', urlPlaceholder: 'https://…',
        secretKey: 'api_key_vertexai',
    },
};
export const SOURCE_IDS = Object.keys(SOURCES);
export const metaOf = (station) => SOURCES[station?.source] ?? SOURCES.custom;

// ---------- 存储：extension_settings.AppleCore.apiStudio ----------

export function readStore() {
    const ctx = getCtx();
    const root = ctx?.extensionSettings?.AppleCore;
    if (!root) return null;
    if (!root.apiStudio || typeof root.apiStudio !== 'object') {
        root.apiStudio = { stations: [], activeId: '', listOpen: true, adopted: false };
    }
    const store = root.apiStudio;
    if (!Array.isArray(store.stations)) store.stations = [];
    return store;
}

export function saveStore() {
    getCtx()?.saveSettingsDebounced?.();
}

let idCounter = 0;
export function newStationId() {
    idCounter += 1;
    return `ac_${Date.now().toString(36)}${idCounter.toString(36)}`;
}

export function normalizeStation(raw, index = 0) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const source = SOURCE_IDS.includes(src.source) ? src.source : 'custom';
    return {
        id: typeof src.id === 'string' && src.id ? src.id : newStationId(),
        name: typeof src.name === 'string' && src.name.trim() ? src.name.trim().slice(0, 60) : `连接 ${index + 1}`,
        source,
        url: typeof src.url === 'string' ? src.url.trim() : '',
        secretId: typeof src.secretId === 'string' ? src.secretId : '',
        secretLabel: typeof src.secretLabel === 'string' ? src.secretLabel : '',
        model: typeof src.model === 'string' ? src.model.trim() : '',
        favoriteModels: Array.isArray(src.favoriteModels) ? [...new Set(src.favoriteModels.filter(m => typeof m === 'string' && m.trim()).map(m => m.trim()))].slice(0, 30) : [],
        postProcessing: typeof src.postProcessing === 'string' ? src.postProcessing : '',
        vertexAuthMode: src.vertexAuthMode === 'service_account' ? 'service_account' : 'express',
        vertexRegion: typeof src.vertexRegion === 'string' && src.vertexRegion ? src.vertexRegion : 'global',
        vertexProjectId: typeof src.vertexProjectId === 'string' ? src.vertexProjectId : '',
        isDefault: !!src.isDefault,
    };
}

// ---------- 密钥保险箱（/api/secrets/*） ----------

function headers(json = true) {
    const ctx = getCtx();
    if (typeof ctx?.getRequestHeaders === 'function') {
        return json ? ctx.getRequestHeaders() : ctx.getRequestHeaders({ omitContentType: true });
    }
    return json ? { 'Content-Type': 'application/json' } : {};
}

/** 返回 {keyType: [{id,label,value,active}]}（旧版可能为 {keyType:true}）。 */
export async function readSecretsMap() {
    try {
        const res = await fetch('/api/secrets/read', { method: 'POST', headers: headers(false) });
        if (!res.ok) return {};
        const data = await res.json();
        return data && typeof data === 'object' ? data : {};
    } catch { return {}; }
}

export function secretEntries(secretsMap, keyType) {
    const raw = secretsMap?.[keyType];
    return Array.isArray(raw) ? raw : [];
}

export function secretMeta(secretsMap, keyType, secretId) {
    return secretEntries(secretsMap, keyType).find(e => e && e.id === secretId) ?? null;
}

export function activeSecretMeta(secretsMap, keyType) {
    return secretEntries(secretsMap, keyType).find(e => e && e.active) ?? null;
}

/** 写入新密钥，返回 {id,label}；失败返回 null。 */
export async function writeSecret(keyType, value, label) {
    const clean = String(value || '').trim();
    if (!keyType || !clean) return null;
    const res = await fetch('/api/secrets/write', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ key: keyType, value: clean, label: String(label || 'AppleCore 连接').slice(0, 80) }),
    });
    if (!res.ok) throw new Error(`密钥保存失败 (HTTP ${res.status})`);
    const payload = await res.json().catch(() => null);
    const id = typeof payload?.id === 'string' ? payload.id : '';
    return { id, label: String(label || 'AppleCore 连接').slice(0, 80) };
}

export async function rotateSecret(keyType, id) {
    if (!keyType || !id) return false;
    try {
        const res = await fetch('/api/secrets/rotate', {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify({ key: keyType, id }),
        });
        return res.ok;
    } catch { return false; }
}

/** 密钥脱敏尾巴：优先用保险箱给的预览值尾 4 位。 */
export function secretTail(meta) {
    const v = typeof meta?.value === 'string' ? meta.value : '';
    return v ? v.slice(-4) : '';
}

// ---------- 反代密码槽（oai.proxies，按 URL 匹配，不进我们的存储） ----------

export function findProxyPassword(oai, url) {
    if (!url || !Array.isArray(oai?.proxies)) return null;
    const hit = oai.proxies.find(p => p && typeof p.url === 'string' && p.url.replace(/\/+$/, '') === url.replace(/\/+$/, ''));
    return hit && typeof hit.password === 'string' ? hit.password : null;
}

export function upsertProxySlot(oai, name, url, password) {
    if (!oai || !url) return;
    if (!Array.isArray(oai.proxies)) oai.proxies = [];
    const hit = oai.proxies.find(p => p && typeof p.url === 'string' && p.url.replace(/\/+$/, '') === url.replace(/\/+$/, ''));
    if (hit) { hit.password = password; hit.name = name || hit.name; }
    else oai.proxies.push({ name: name || 'AppleCore', url, password });
}

// ---------- 应用引擎 ----------

function fireChange(el) {
    if (!el) return;
    const $ = window.jQuery || window.$;
    if ($) $(el).trigger('change');
    else el.dispatchEvent(new Event('change', { bubbles: true }));
}

function setValueAndFire(el, value) {
    if (!el || el.value === value) return;
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
}

function ensureOption(select, value) {
    if (!select || !value) return;
    if (![...select.options].some(o => o.value === value)) {
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = value;
        select.appendChild(opt);
    }
    if (select.value !== value) {
        select.value = value;
        fireChange(select);
    }
}

/** 把连接写进宿主聊天补全设置并同步原生控件；返回是否成功。 */
export function applyStation(station) {
    const ctx = getCtx();
    const oai = ctx?.chatCompletionSettings;
    if (!station || !oai) return false;
    const meta = metaOf(station);
    const url = station.url || '';
    const model = (station.model || '').trim();

    const mainApi = document.getElementById('main_api');
    if (mainApi && mainApi.value !== 'openai') {
        mainApi.value = 'openai';
        fireChange(mainApi);
    }

    if (meta.urlMode === 'custom_url') oai.custom_url = url;
    if (meta.urlMode === 'reverse_proxy') {
        oai.reverse_proxy = url;
        if (url) {
            const pwd = findProxyPassword(oai, url);
            if (pwd !== null) oai.proxy_password = pwd;
        }
    }
    if (station.source === 'vertexai') {
        oai.vertexai_auth_mode = station.vertexAuthMode || 'express';
        oai.vertexai_region = station.vertexRegion || 'global';
        oai.vertexai_express_project_id = station.vertexProjectId || '';
    }
    oai.custom_prompt_post_processing = station.postProcessing || '';
    oai[meta.modelField] = model;

    if (meta.urlSelector) setValueAndFire(document.querySelector(meta.urlSelector), url);
    if (meta.urlMode === 'reverse_proxy' && url) {
        const pwd = findProxyPassword(oai, url);
        if (pwd !== null) setValueAndFire(document.getElementById('openai_proxy_access_key'), pwd);
    }

    // 来源切换放后面：原生 change 处理会重建模型下拉，先写字段再切来源，最后补模型
    oai.chat_completion_source = station.source;
    const sourceSelect = document.getElementById('chat_completion_source');
    if (sourceSelect && sourceSelect.value !== station.source) {
        sourceSelect.value = station.source;
        fireChange(sourceSelect);
    }
    if (meta.modelSelectSelector && model) ensureOption(document.querySelector(meta.modelSelectSelector), model);
    if (meta.modelInputSelector) setValueAndFire(document.querySelector(meta.modelInputSelector), model);

    if (station.secretId) void rotateSecret(meta.secretKey, station.secretId);
    ctx.saveSettingsDebounced?.();
    return true;
}

// ---------- 模型拉取 / 测活（/api/backends/chat-completions/status） ----------

export async function fetchStationModels(station, oai) {
    if (!station) return { ok: false, models: [], message: '未选择连接' };
    const meta = metaOf(station);
    if (station.source === 'custom' && !station.url) {
        return { ok: false, models: [], message: '先填接口地址' };
    }
    const body = {
        chat_completion_source: station.source,
        reverse_proxy: meta.urlMode === 'reverse_proxy' ? station.url || '' : '',
        proxy_password: (meta.urlMode === 'reverse_proxy' && station.url) ? (findProxyPassword(oai, station.url) ?? '') : '',
    };
    if (station.secretId) body.secret_id = station.secretId;
    if (station.source === 'custom') {
        body.custom_url = station.url || '';
        body.custom_include_headers = oai?.custom_include_headers || '';
    }
    try {
        const res = await fetch('/api/backends/chat-completions/status', {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify(body),
        });
        if (!res.ok) return { ok: false, models: [], message: `接口返回 HTTP ${res.status}` };
        const data = await res.json().catch(() => null);
        const rawList = Array.isArray(data?.data) ? data.data : (Array.isArray(data) ? data : []);
        const models = rawList.map(m => (typeof m === 'string' ? m : (m?.id || m?.name || ''))).filter(Boolean);
        return { ok: true, models, message: models.length ? `已拉取 ${models.length} 个模型` : '连接通了，但没返回模型列表（可手输）' };
    } catch {
        return { ok: false, models: [], message: '连接失败，检查地址与网络' };
    }
}

// ---------- 首次接管 ----------

function stationFromCurrent(oai, secretsMap) {
    const source = SOURCE_IDS.includes(oai?.chat_completion_source) ? oai.chat_completion_source : 'custom';
    const meta = SOURCES[source];
    const url = meta.urlMode === 'custom_url' ? (oai.custom_url || '') : (meta.urlMode === 'reverse_proxy' ? (oai.reverse_proxy || '') : '');
    const active = activeSecretMeta(secretsMap, meta.secretKey);
    return normalizeStation({
        id: 'ac_current',
        name: '当前连接',
        source,
        url,
        secretId: active?.id || '',
        secretLabel: active?.label || '',
        model: oai[meta.modelField] || '',
        favoriteModels: oai[meta.modelField] ? [oai[meta.modelField]] : [],
        postProcessing: oai.custom_prompt_post_processing || '',
        vertexAuthMode: oai.vertexai_auth_mode,
        vertexRegion: oai.vertexai_region,
        vertexProjectId: oai.vertexai_express_project_id,
        isDefault: true,
    });
}

function stationsFromConnectionManager(ctx, secretsMap) {
    const profiles = ctx?.extensionSettings?.connectionManager?.profiles;
    if (!Array.isArray(profiles)) return [];
    const oai = ctx?.chatCompletionSettings;
    const out = [];
    profiles.forEach((p, i) => {
        if (!p || typeof p !== 'object') return;
        if (p.mode && p.mode !== 'cc') return;
        const api = typeof p.api === 'string' ? p.api : '';
        const source = api === 'openai' || api === 'custom' ? 'custom'
            : SOURCE_IDS.includes(api) ? api : null;
        if (!source) return;
        let url = typeof p['api-url'] === 'string' ? p['api-url'].trim() : '';
        if (!url && typeof p.proxy === 'string' && Array.isArray(oai?.proxies)) {
            const hit = oai.proxies.find(pr => pr && pr.name === p.proxy);
            if (hit?.url) url = String(hit.url).trim();
        }
        const secretId = typeof p['secret-id'] === 'string' ? p['secret-id'] : '';
        let secretLabel = '';
        if (secretId) {
            for (const keyType of Object.keys(secretsMap || {})) {
                const hit = secretMeta(secretsMap, keyType, secretId);
                if (hit) { secretLabel = hit.label || ''; break; }
            }
        }
        out.push(normalizeStation({
            id: `cm_${String(p.id || i + 1).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48)}`,
            name: typeof p.name === 'string' && p.name.trim() ? p.name : `导入配置 ${i + 1}`,
            source,
            url,
            secretId,
            secretLabel,
            model: typeof p.model === 'string' ? p.model : '',
            favoriteModels: p.model ? [p.model] : [],
            postProcessing: typeof p['prompt-post-processing'] === 'string' ? p['prompt-post-processing'] : '',
        }, i));
    });
    return out;
}

/** 首次启用：接管当前连接 + 导入 Connection Manager 配置（只跑一次）。 */
export async function adoptInitialStations(store) {
    if (!store || store.adopted) return;
    const ctx = getCtx();
    const oai = ctx?.chatCompletionSettings;
    const secretsMap = await readSecretsMap();
    const stations = [];
    if (oai) stations.push(stationFromCurrent(oai, secretsMap));
    const seen = new Set(stations.map(s => `${s.source}|${s.url.replace(/\/+$/, '').toLowerCase()}|${s.secretId}`));
    for (const st of stationsFromConnectionManager(ctx, secretsMap)) {
        const fp = `${st.source}|${st.url.replace(/\/+$/, '').toLowerCase()}|${st.secretId}`;
        if (seen.has(fp)) continue;
        seen.add(fp);
        stations.push(st);
    }
    store.stations = stations;
    store.activeId = stations[0]?.id || '';
    store.adopted = true;
    saveStore();
}

/** 宿主当前连接状态：优先 getContext().onlineStatus（权威值），再退回原生状态文本。 */
export function hostOnlineState() {
    try {
        const s = window.SillyTavern?.getContext?.()?.onlineStatus;
        if (typeof s === 'string' && s) {
            return { ready: s !== 'no_connection', text: s };
        }
    } catch { /* 退回文本 */ }
    const text = document.querySelector('#openai_api .online_status_text')?.textContent?.trim() || '';
    if (!text) return { ready: false, text: '' };
    const ready = !/not connected|no connection|未连接|无连接/i.test(text);
    return { ready, text };
}
