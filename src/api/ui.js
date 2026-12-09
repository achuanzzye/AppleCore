// API 工作台界面：在原生 API 抽屉（#rm_api_block）里自绘，藏起原生聊天补全块
// （#openai_api），其余 API 类型块不动。排版照用户给的 st-mate 图：
// 当前连接条（可折叠列表）→ 摘要卡（连接/配置/默认/复制/删除）→ 当前模型区。
// 数据层见 src/api/st.js。

import {
    SOURCES, SOURCE_IDS, metaOf, readStore, saveStore, newStationId, normalizeStation,
    readSecretsMap, secretMeta, activeSecretMeta, secretTail, writeSecret,
    findProxyPassword, upsertProxySlot, applyStation, fetchStationModels,
    adoptInitialStations, hostOnlineState, getCtx,
} from './st.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hostOf = (url) => { try { return new URL(url).host; } catch { return url || ''; } };

export function initApiStudio({ isEnabled }) {
    let container = null;
    let observer = null;
    let pollTimer = null;
    let store = null;
    let secretsMap = {};
    let configOpen = false;
    let searchText = '';
    let modelCache = { stationId: '', models: [], message: '' };
    let lastOkStationId = '';
    let modelsOpen = true;
    let busy = false;

    const focused = () => store?.stations.find(s => s.id === store.activeId) ?? store?.stations[0] ?? null;

    async function refreshSecrets() {
        secretsMap = await readSecretsMap();
    }

    // ---------- 渲染 ----------

    function statusHtml() {
        const st = hostOnlineState();
        const ready = st.ready || (!!focused() && lastOkStationId === focused().id);
        return `<span class="acapi-dot ${ready ? 'is-ready' : ''}"></span><span class="acapi-status-text">${ready ? '已就绪' : '未连接'}</span>`;
    }

    function render() {
        if (!container || !store) return;
        const st = focused();
        if (!st) {
            container.innerHTML = `<div class="acapi-empty">还没有连接，点右上角新建一个，或重新开关一次本模块让它接管当前连接。</div>
            <div class="acapi-head"><button type="button" class="acapi-new">＋ 新建</button></div>`;
            container.querySelector('.acapi-new').addEventListener('click', () => void createStation());
            return;
        }
        const meta = metaOf(st);
        const secMeta = st.secretId ? secretMeta(secretsMap, meta.secretKey, st.secretId) : activeSecretMeta(secretsMap, meta.secretKey);
        const tail = secretTail(secMeta);
        const listOpen = store.listOpen !== false;

        container.innerHTML = `
        <div class="acapi-head">
            <button type="button" class="acapi-current">
                <span class="acapi-current-name">${esc(st.name)}</span>
                ${st.isDefault ? '<span class="acapi-tag">默认</span>' : ''}
                <span class="acapi-status">${statusHtml()}</span>
                <span class="acapi-chev ${listOpen ? 'is-open' : ''}"><i class="fa-solid fa-chevron-down"></i></span>
            </button>
            <button type="button" class="acapi-new">＋ 新建</button>
        </div>
        ${listOpen ? `<div class="acapi-list">${store.stations.map(s => `
            <button type="button" class="acapi-row ${s.id === st.id ? 'is-active' : ''}" data-id="${esc(s.id)}">
                <span class="acapi-row-check">${s.id === st.id ? '✓' : ''}</span>
                <span class="acapi-row-name">${esc(s.name)}</span>
                ${s.isDefault ? '<span class="acapi-tag">默认</span>' : ''}
                <span class="acapi-row-model">${esc(s.model || '')}</span>
            </button>`).join('')}</div>` : ''}
        <div class="acapi-card">
            <div class="acapi-summary">${esc(meta.shortLabel)}${st.url ? ` · ${esc(hostOf(st.url))}` : ''} · 密钥 ${tail ? `*******${esc(tail)}` : (st.secretId ? '已绑定' : '未设置')}</div>
            <div class="acapi-ops">
                <div class="acapi-ops-left">
                    <button type="button" class="acapi-op acapi-connect">${busy ? '连接中…' : '连接'}</button>
                    <button type="button" class="acapi-op acapi-config-toggle">${configOpen ? '收起配置 ▴' : '配置连接 ▾'}</button>
                </div>
                <div class="acapi-ops-right">
                    ${st.isDefault ? '' : '<button type="button" class="acapi-op-ghost acapi-default">设为默认</button>'}
                    <button type="button" class="acapi-op-ghost acapi-dup">复制</button>
                    <button type="button" class="acapi-op-ghost acapi-del">删除</button>
                </div>
            </div>
            ${configOpen ? configHtml(st, meta) : ''}
        </div>
        <div class="acapi-model-sec">
            <div class="acapi-model-head">
                <span class="acapi-sec-title">当前模型</span>
                <button type="button" class="acapi-op acapi-fetch">${busy ? '拉取中…' : '⟳ 拉取模型'}</button>
            </div>
            <div class="acapi-caps">
                ${st.model ? `<span class="acapi-cap is-current">${esc(st.model)}</span>` : ''}
                ${st.favoriteModels.filter(m => m !== st.model).map(m => `
                    <span class="acapi-cap" data-model="${esc(m)}">${esc(m)}<button type="button" class="acapi-cap-x" data-model="${esc(m)}" aria-label="取消收藏">×</button></span>`).join('')}
            </div>
            <input type="search" class="text_pole acapi-model-search" placeholder="搜索模型，或输入模型名后回车" value="${esc(searchText)}">
            ${modelCache.message && modelCache.stationId === st.id ? `<div class="acapi-model-msg">${esc(modelCache.message)}</div>` : ''}
            ${modelsBlockHtml(st)}
        </div>`;

        bind(st, meta);
    }

    function modelsBlockHtml(st) {
        if (modelCache.stationId !== st.id || !modelCache.models.length) return '';
        const q = searchText.trim().toLowerCase();
        const filtered = modelCache.models.filter(m => !q || m.toLowerCase().includes(q));
        const list = filtered.slice(0, 60);
        return `<div class="acapi-models-block">
            <button type="button" class="acapi-models-fold">
                <span>${q ? `匹配 ${filtered.length} 个模型` : `全部 ${modelCache.models.length} 个模型`}</span>
                <span class="acapi-chev ${modelsOpen ? 'is-open' : ''}"><i class="fa-solid fa-chevron-down"></i></span>
            </button>
            ${modelsOpen ? (list.length
                ? `<div class="acapi-results">${list.map(m => `
                    <button type="button" class="acapi-result ${m === st.model ? 'is-current' : ''}" data-model="${esc(m)}">${esc(m)}</button>`).join('')}</div>`
                : '<div class="acapi-model-msg">没有匹配的模型</div>') : ''}
        </div>`;
    }

    function configHtml(st, meta) {
        const ppOptions = postProcessingOptions(st.postProcessing);
        return `
        <div class="acapi-config">
            <label class="acapi-field"><span>连接名称</span>
                <input type="text" class="text_pole acapi-cfg-name" value="${esc(st.name)}"></label>
            <label class="acapi-field"><span>来源</span>
                <select class="text_pole acapi-cfg-source">
                    ${SOURCE_IDS.map(id => `<option value="${id}" ${id === st.source ? 'selected' : ''}>${esc(SOURCES[id].label)}</option>`).join('')}
                </select></label>
            <div class="acapi-hint">${esc(meta.hint)}</div>
            ${meta.urlMode !== 'none' ? `
            <label class="acapi-field"><span>${esc(meta.urlLabel)}</span>
                <input type="text" class="text_pole acapi-cfg-url" value="${esc(st.url)}" placeholder="${esc(meta.urlPlaceholder)}"></label>` : ''}
            ${meta.urlMode === 'reverse_proxy' ? `
            <label class="acapi-field"><span>反代密码（官方直连不用填）</span>
                <input type="password" class="text_pole acapi-cfg-proxy" placeholder="留空不改" autocomplete="off"></label>` : ''}
            <label class="acapi-field"><span>密钥（API Key）</span>
                <input type="password" class="text_pole acapi-cfg-key" placeholder="${st.secretId ? '已绑定，留空不改' : '粘贴密钥'}" autocomplete="off"></label>
            ${st.source === 'vertexai' ? `
            <label class="acapi-field"><span>认证模式</span>
                <select class="text_pole acapi-cfg-vauth">
                    <option value="express" ${st.vertexAuthMode === 'express' ? 'selected' : ''}>Express API Key</option>
                    <option value="service_account" ${st.vertexAuthMode === 'service_account' ? 'selected' : ''}>服务账号 JSON</option>
                </select></label>
            <label class="acapi-field"><span>区域</span>
                <input type="text" class="text_pole acapi-cfg-vregion" value="${esc(st.vertexRegion)}" placeholder="global"></label>
            <label class="acapi-field"><span>项目 ID（Express）</span>
                <input type="text" class="text_pole acapi-cfg-vproject" value="${esc(st.vertexProjectId)}"></label>` : ''}
            <label class="acapi-field"><span>提示词后处理</span>
                <select class="text_pole acapi-cfg-pp">
                    ${ppOptions.map(o => `<option value="${esc(o.value)}" ${o.value === st.postProcessing ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
                </select></label>
            <div class="acapi-config-ops">
                <button type="button" class="acapi-op acapi-cfg-save">保存并应用</button>
            </div>
        </div>`;
    }

    function postProcessingOptions(current) {
        const sel = document.querySelector('#custom_prompt_post_processing');
        const opts = sel ? [...sel.options].map(o => ({ value: o.value, label: o.textContent.trim() })) : [];
        const list = opts.length ? opts : [
            { value: '', label: '不处理' }, { value: 'claude', label: 'Claude' },
            { value: 'grok', label: 'Grok' }, { value: 'deepseek', label: 'DeepSeek' },
        ];
        if (current && !list.some(o => o.value === current)) list.push({ value: current, label: current });
        return list;
    }

    // ---------- 事件 ----------

    function bind(st, meta) {
        container.querySelector('.acapi-current').addEventListener('click', () => {
            store.listOpen = store.listOpen === false;
            saveStore();
            render();
        });
        container.querySelector('.acapi-new').addEventListener('click', () => void createStation());
        container.querySelectorAll('.acapi-row').forEach(row => {
            row.addEventListener('click', () => void switchStation(row.dataset.id));
        });
        container.querySelector('.acapi-connect').addEventListener('click', () => void connect(st));
        container.querySelector('.acapi-config-toggle').addEventListener('click', () => {
            configOpen = !configOpen;
            render();
        });
        container.querySelector('.acapi-default')?.addEventListener('click', () => {
            store.stations.forEach(s => { s.isDefault = s.id === st.id; });
            saveStore();
            render();
        });
        container.querySelector('.acapi-dup').addEventListener('click', () => {
            const copy = normalizeStation({ ...st, id: newStationId(), name: `${st.name} 副本`, isDefault: false });
            store.stations.push(copy);
            store.activeId = copy.id;
            configOpen = true;
            saveStore();
            render();
        });
        const delBtn = container.querySelector('.acapi-del');
        delBtn.addEventListener('click', () => {
            if (!delBtn.dataset.armed) {
                delBtn.dataset.armed = '1';
                delBtn.textContent = '确认删除';
                delBtn.classList.add('is-armed');
                setTimeout(() => { delete delBtn.dataset.armed; delBtn.textContent = '删除'; delBtn.classList.remove('is-armed'); }, 2500);
                return;
            }
            store.stations = store.stations.filter(s => s.id !== st.id);
            if (store.activeId === st.id) store.activeId = store.stations[0]?.id || '';
            configOpen = false;
            modelCache = { stationId: '', models: [], message: '' };
            saveStore();
            render();
        });

        if (configOpen) bindConfig(st, meta);

        const search = container.querySelector('.acapi-model-search');
        search.addEventListener('input', () => {
            searchText = search.value;
            const old = container.querySelector('.acapi-models-block');
            if (old) { old.outerHTML = modelsBlockHtml(st); bindResults(st); }
        });
        search.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                const v = search.value.trim();
                if (v) void setModel(st, v);
            }
        });
        container.querySelector('.acapi-fetch').addEventListener('click', () => void fetchModels(st));
        container.querySelectorAll('.acapi-cap[data-model]').forEach(cap => {
            cap.addEventListener('click', (e) => {
                if (e.target.closest('.acapi-cap-x')) return;
                void setModel(st, cap.dataset.model);
            });
        });
        container.querySelectorAll('.acapi-cap-x').forEach(x => {
            x.addEventListener('click', () => {
                st.favoriteModels = st.favoriteModels.filter(m => m !== x.dataset.model);
                saveStore();
                render();
            });
        });
        bindResults(st);
    }

    function bindResults(st) {
        container.querySelectorAll('.acapi-result').forEach(btn => {
            btn.addEventListener('click', () => void setModel(st, btn.dataset.model));
        });
        container.querySelector('.acapi-models-fold')?.addEventListener('click', () => {
            modelsOpen = !modelsOpen;
            const old = container.querySelector('.acapi-models-block');
            if (old) { old.outerHTML = modelsBlockHtml(st); bindResults(st); }
        });
    }

    function bindConfig(st, meta) {
        const q = (sel) => container.querySelector(sel);
        q('.acapi-cfg-source').addEventListener('change', (e) => {
            // 换来源先把已填的字段收下来再重渲染表单（密钥绑定按来源走，换源即解绑）
            collectConfig(st, { keepKey: false });
            st.source = e.target.value;
            st.secretId = '';
            st.secretLabel = '';
            saveStore();
            render();
        });
        q('.acapi-cfg-save').addEventListener('click', () => void saveConfig(st));
    }

    function collectConfig(st, { keepKey = true } = {}) {
        const q = (sel) => container.querySelector(sel);
        const name = q('.acapi-cfg-name')?.value?.trim();
        if (name) st.name = name.slice(0, 60);
        const url = q('.acapi-cfg-url');
        if (url) st.url = url.value.trim();
        const pp = q('.acapi-cfg-pp');
        if (pp) st.postProcessing = pp.value;
        if (st.source === 'vertexai') {
            st.vertexAuthMode = q('.acapi-cfg-vauth')?.value || 'express';
            st.vertexRegion = q('.acapi-cfg-vregion')?.value?.trim() || 'global';
            st.vertexProjectId = q('.acapi-cfg-vproject')?.value?.trim() || '';
        }
        return keepKey ? (q('.acapi-cfg-key')?.value?.trim() || '') : '';
    }

    async function saveConfig(st) {
        const meta = metaOf(st);
        const keyValue = collectConfig(st);
        const proxyPwd = container.querySelector('.acapi-cfg-proxy')?.value?.trim() || '';
        busy = true;
        render();
        try {
            if (keyValue) {
                const written = await writeSecret(meta.secretKey, keyValue, st.name);
                if (written) { st.secretId = written.id; st.secretLabel = written.label; }
            }
            if (proxyPwd && meta.urlMode === 'reverse_proxy' && st.url) {
                const oai = getCtx()?.chatCompletionSettings;
                if (oai) upsertProxySlot(oai, st.name, st.url, proxyPwd);
            }
            saveStore();
            applyStation(st);
            await refreshSecrets();
            configOpen = false;
        } finally {
            busy = false;
            render();
        }
    }

    // ---------- 动作 ----------

    async function createStation() {
        const names = new Set(store.stations.map(s => s.name));
        let name = '新连接';
        for (let i = 2; names.has(name); i++) name = `新连接 ${i}`;
        const st = normalizeStation({ id: newStationId(), name, source: 'custom' });
        store.stations.push(st);
        store.activeId = st.id;
        store.listOpen = true;
        configOpen = true;
        saveStore();
        render();
    }

    async function switchStation(id) {
        if (!id || id === store.activeId) { render(); return; }
        store.activeId = id;
        configOpen = false;
        searchText = '';
        saveStore();
        const st = focused();
        if (st) applyStation(st);
        await refreshSecrets();
        render();
    }

    async function connect(st) {
        if (busy) return;
        busy = true;
        render();
        applyStation(st);
        const oai = getCtx()?.chatCompletionSettings;
        const res = await fetchStationModels(st, oai);
        modelCache = { stationId: st.id, models: res.models, message: res.ok ? `连接就绪 · ${res.message}` : res.message };
        if (res.ok) lastOkStationId = st.id;
        if (res.models.length) modelsOpen = true;
        busy = false;
        render();
    }

    async function fetchModels(st) {
        if (busy) return;
        busy = true;
        render();
        const oai = getCtx()?.chatCompletionSettings;
        const res = await fetchStationModels(st, oai);
        modelCache = { stationId: st.id, models: res.models, message: res.message };
        if (res.ok) lastOkStationId = st.id;
        if (res.models.length) modelsOpen = true;
        busy = false;
        render();
    }

    async function setModel(st, model) {
        st.model = model;
        if (!st.favoriteModels.includes(model)) {
            // 选过的模型自动进收藏尾部，方便下次点
            st.favoriteModels = [...st.favoriteModels, model].slice(0, 30);
        }
        saveStore();
        if (st.id === store.activeId) applyStation(st);
        render();
    }

    // ---------- 挂载 ----------

    function ensureMounted() {
        if (!isEnabled()) return;
        const block = document.getElementById('rm_api_block');
        if (!block) return;
        block.classList.add('applecore-api-on');
        if (container?.isConnected) return;
        const anchor = document.getElementById('main-API-selector-block');
        container = document.createElement('div');
        container.className = 'acapi';
        if (anchor?.parentElement) anchor.after(container);
        else block.prepend(container);
        store = readStore();
        void (async () => {
            await adoptInitialStations(store);
            store = readStore();
            await refreshSecrets();
            render();
        })();
    }

    function destroy() {
        observer?.disconnect();
        observer = null;
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
        container?.remove();
        container = null;
        document.getElementById('rm_api_block')?.classList.remove('applecore-api-on');
    }

    store = null;
    ensureMounted();
    observer = new MutationObserver(() => {
        if (!isEnabled()) { destroy(); return; }
        ensureMounted();
        // 状态点跟随原生状态文本变化（不整页重渲染，只换状态区）
        if (container?.isConnected) {
            const el = container.querySelector('.acapi-status');
            if (el && el.dataset.v !== hostOnlineState().text) {
                el.dataset.v = hostOnlineState().text;
                el.innerHTML = statusHtml();
            }
        }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    pollTimer = setInterval(() => { if (isEnabled()) ensureMounted(); }, 3000);

    return destroy;
}
