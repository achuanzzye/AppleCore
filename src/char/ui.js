// 角色卡详情页：自绘舞台（大图/名字/元信息/五个动作/世界书卡/预设快照卡）
// + 高级定义弹窗只留作者注释 + 预设快照自动应用引擎。
// 原生收藏条、描述/开场白/作者注释的原生编辑与我们的 CM 编辑器都不动。

import {
    getContext, editedAvatar, editedChar, currentChatAvatar, editedAvatarSrc,
    editedCreateDateText, allBookNames, readCharBooks, writeCharBooks,
    snapshotStore, saveSnapshotStore, captureCurrentStates, allPresetNames, maybeApplySnapshot,
    resetSnapshotApplyKey, toast, getPresetName, exportCharacterCard,
} from './st.js';
import { escapeHtml as esc } from '../core/util.js';

const $ = sel => document.querySelector(sel);

export function initCharDetail({ isEnabled }) {
    let container = null;
    let pollTimer = null;
    let stageToken = '';
    let worldOpen = false;
    let presetOpen = false;
    let busy = false;

    function store() { return snapshotStore(); }
    function saveStore() { saveSnapshotStore(); }


    /* ---------- 原生动作代理 ---------- */
    function clickNative(sel) { const el = $(sel); if (el) el.click(); }
    // 带“围栏”的原生点击：删除会弹原生确认框，普通的 el.click() 冒泡到
    // document 时可能被当成“点到了弹窗外面”把刚打开的框立刻关掉。在表单层
    // 拦住这次冒泡：按钮自己的处理照样跑，框打开后不再有点击事件漏出去。
    function clickNativeContained(sel) {
        const el = $(sel);
        if (!el) return;
        const form = $('#form_create');
        if (!form || !form.contains(el)) { el.click(); return; }
        const stop = e => e.stopPropagation();
        form.addEventListener('click', stop);
        try { el.click(); } finally { form.removeEventListener('click', stop); }
    }

    /* ---------- 导出：自绘 PNG/JSON 选择菜单 + 直接调接口 ---------- */
    const EXPORT_MENU_ID = 'applecore_export_menu';
    function closeExportMenu() { document.getElementById(EXPORT_MENU_ID)?.remove(); }
    function openExportMenu(anchor) {
        closeExportMenu();
        const menu = document.createElement('div');
        menu.id = EXPORT_MENU_ID;
        menu.innerHTML = `
            <div class="applecore-menu-item" data-format="png">导出 PNG（卡片图）</div>
            <div class="applecore-menu-item" data-format="json">导出 JSON（数据）</div>`;
        // 菜单挂在 body 上：和预设分组菜单一样的拦冒泡，免得 ST 的抽屉 autoclose
        // 把角色编辑面板收回去；点菜单外关菜单。
        for (const type of ['touchstart', 'touchend', 'pointerdown', 'mousedown', 'click']) {
            menu.addEventListener(type, (e) => {
                e.stopPropagation();
                if (type !== 'click') return;
                const item = e.target.closest?.('.applecore-menu-item');
                if (!item) return;
                closeExportMenu();
                void doExport(item.dataset.format);
            });
        }
        document.body.append(menu);
        const rect = anchor.getBoundingClientRect();
        menu.style.top = `${Math.min(rect.bottom + 4, window.innerHeight - menu.offsetHeight - 8)}px`;
        menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - menu.offsetWidth - 8))}px`;
        // 这次打开菜单的点击还在冒泡，下一轮再挂“点外面关菜单”，免得当场关掉
        const onDocClick = () => { closeExportMenu(); document.removeEventListener('click', onDocClick); };
        setTimeout(() => document.addEventListener('click', onDocClick), 0);
    }
    async function doExport(format) {
        try {
            const name = await exportCharacterCard(format);
            toast(`已导出 ${name}`, 'success');
        } catch (e) { toast(e?.message || '导出失败', 'error'); }
    }
    function dropdownAction(optionId) {
        const sel = $('#char-management-dropdown');
        const opt = sel?.querySelector(`option#${optionId}`) || (sel ? [...sel.options].find(o => o.id === optionId) : null);
        if (!sel || !opt) return;
        sel.selectedIndex = opt.index;
        try {
            if (window.jQuery) window.jQuery(sel).trigger('change');
            else sel.dispatchEvent(new Event('change', { bubbles: true }));
        } catch { /* ignore */ }
    }

    /* ---------- 舞台渲染 ---------- */
    function currentSnapshot() {
        const avatar = editedAvatar();
        return avatar ? store()?.snapshots?.[avatar] || null : null;
    }

    function render() {
        if (!container) return;
        delete container.dataset.mode; // 舞台和新建顶栏共用一个容器，切回来时要重画
        const char = editedChar();
        if (!char) { container.innerHTML = ''; return; }
        const name = String(char.name || char.data?.name || '');
        const descLen = String(char.description ?? char.data?.description ?? '').length;
        const meta = [`设定 ${descLen} 字`, editedCreateDateText() ? `${editedCreateDateText()} 导入` : ''].filter(Boolean).join(' · ');
        const books = readCharBooks(char);
        const bookText = books.primary
            ? (books.additional.length ? `${books.primary} +${books.additional.length}` : books.primary)
            : '未绑定';
        const snap = currentSnapshot();
        const snapText = snap ? `${snap.presetName} · ${Object.keys(snap.states || {}).length} 条` : '跟随默认';
        const isCurrent = char.avatar === currentChatAvatar();

        container.innerHTML = `
        <div class="accd-avatar-wrap">
            <img class="accd-avatar-bg" src="${esc(editedAvatarSrc())}" alt="">
            <img class="accd-avatar-fg" src="${esc(editedAvatarSrc())}" alt="">
        </div>
        <div class="accd-name">${esc(name)}</div>
        <div class="accd-meta">${esc(meta)}</div>
        <div class="accd-actions">
            <button type="button" data-act="export">导出</button>
            <button type="button" data-act="replace">更新</button>
            <button type="button" data-act="rename">改名</button>
            <button type="button" data-act="avatar">换图</button>
            <button type="button" data-act="delete" class="is-danger">删除</button>
        </div>
        <div class="accd-cards">
            <div class="accd-card">
                <div class="accd-card-head"><span><i class="fa-solid fa-globe"></i> 角色世界书</span>
                <button type="button" class="accd-view" data-card="world" aria-label="展开"><i class="fa-solid fa-chevron-right ${worldOpen ? 'is-open' : ''}"></i></button></div>
                <div class="accd-card-value">${esc(bookText)}</div>
            </div>
            <div class="accd-card">
                <div class="accd-card-head"><span><i class="fa-solid fa-sliders"></i> 预设快照</span>
                <button type="button" class="accd-view" data-card="preset" aria-label="展开"><i class="fa-solid fa-chevron-right ${presetOpen ? 'is-open' : ''}"></i></button></div>
                <div class="accd-card-value">${esc(snapText)}</div>
            </div>
        </div>
        ${worldOpen ? worldEditorHtml(books, isCurrent) : ''}
        ${presetOpen ? presetEditorHtml(snap) : ''}
        <div class="accd-foot">
            <button type="button" class="accd-back"><i class="fa-solid fa-chevron-left"></i> 返回列表</button>
            <button type="button" class="accd-adv">高级定义（作者注释）<i class="fa-solid fa-chevron-right"></i></button>
        </div>`;
        bind();
    }

    function worldEditorHtml(books, isCurrent) {
        const names = allBookNames();
        const primaryOpts = ['', ...names];
        return `<div class="accd-editor">
            <label class="accd-field"><span>主世界书</span>
                <select class="text_pole accd-primary">
                    ${primaryOpts.map(n => `<option value="${esc(n)}" ${n === books.primary ? 'selected' : ''}>${n ? esc(n) : '（无）'}</option>`).join('')}
                </select></label>
            <div class="accd-field"><span>附加世界书</span>
                <div class="accd-chips">
                    ${names.filter(n => n !== books.primary).map(n => `
                        <button type="button" class="accd-chip ${books.additional.includes(n) ? 'is-on' : ''}" data-book="${esc(n)}">${esc(n)}</button>`).join('') || '<span class="accd-hint">暂无其他世界书</span>'}
                </div></div>
            ${isCurrent ? '' : '<div class="accd-hint">这个角色不是当前聊天角色：只能改主世界书，附加书请在打开它的聊天后修改。</div>'}
            <button type="button" class="accd-save accd-save-world" ${busy ? 'disabled' : ''}>保存绑定</button>
        </div>`;
    }

    let presetMsg = '';
    function presetEditorHtml(snap) {
        const presets = allPresetNames();
        const selected = snap?.presetName || (presets.includes($('#settings_preset_openai')?.selectedOptions?.[0]?.textContent?.trim() || '') ? $('#settings_preset_openai').selectedOptions[0].textContent.trim() : presets[0] || '');
        return `<div class="accd-editor">
            <label class="accd-field"><span>绑定的预设</span>
                <select class="text_pole accd-snap-preset">
                    ${presets.map(n => `<option value="${esc(n)}" ${n === selected ? 'selected' : ''}>${esc(n)}</option>`).join('')}
                </select></label>
            <div class="accd-hint">${snap
                ? `已存快照：${esc(snap.presetName)} 的 ${Object.keys(snap.states || {}).length} 条开关${snap.updatedAt ? ` · ${esc(String(snap.updatedAt).slice(0, 10))}` : ''}。打开这个角色的聊天时会自动切预设并恢复。`
                : '跟随默认：打开这个角色时不动预设。拍快照 = 记住所选预设现在的条目开关。'}</div>
            ${presetMsg ? `<div class="accd-hint accd-msg">${esc(presetMsg)}</div>` : ''}
            <div class="accd-editor-actions">
                <button type="button" class="accd-save accd-capture" ${busy ? 'disabled' : ''}>拍快照（用该预设当前开关）</button>
                ${snap ? '<button type="button" class="accd-clear">清除快照</button>' : ''}
            </div>
        </div>`;
    }

    function bind() {
        container.querySelector('.accd-adv').addEventListener('click', () => clickNative('#advanced_div'));
        // 返回列表：代理原生的 ← 按钮（被插件藏起来了，但点它照样生效）；没有就点 ☰
        container.querySelector('.accd-back').addEventListener('click', () => {
            if (document.querySelector('#rm_button_back')) clickNative('#rm_button_back');
            else clickNative('#rm_button_characters');
        });
        const acts = { export: (btn) => openExportMenu(btn), replace: () => dropdownAction('replace_update'), rename: () => dropdownAction('renameCharButton'), avatar: () => clickNative('#add_avatar_button'), delete: () => {
            // 删除是全站最危险的操作：先在我们这儿两步确认，再点原生删除
            // （原生那边自己也有确认弹窗的话就是再确认一次，宁可多点一下）。
            const b = container.querySelector('[data-act="delete"]');
            if (!b) return;
            if (!b.dataset.armed) {
                b.dataset.armed = '1';
                b.textContent = '确认';
                b.classList.add('is-armed');
                setTimeout(() => { delete b.dataset.armed; b.textContent = '删除'; b.classList.remove('is-armed'); }, 2500);
                return;
            }
            clickNativeContained('#delete_button');
        } };
        container.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', () => acts[b.dataset.act]?.(b)));
        container.querySelectorAll('[data-card]').forEach(b => b.addEventListener('click', () => {
            if (b.dataset.card === 'world') worldOpen = !worldOpen; else presetOpen = !presetOpen;
            render();
        }));

        const saveWorld = container.querySelector('.accd-save-world');
        if (saveWorld) saveWorld.addEventListener('click', async () => {
            const primary = container.querySelector('.accd-primary').value;
            const additional = [...container.querySelectorAll('.accd-chip.is-on')].map(c => c.dataset.book);
            busy = true; render();
            try {
                const res = await writeCharBooks(editedChar(), { primary, additional });
                toast(res.full ? '世界书绑定已保存' : '主世界书已保存', 'success');
            } catch (e) { toast(e?.message || '保存失败', 'error'); }
            busy = false; stageToken = ''; render();
        });
        container.querySelectorAll('.accd-chip').forEach(chip => chip.addEventListener('click', () => chip.classList.toggle('is-on')));

        const capture = container.querySelector('.accd-capture');
        if (capture) capture.addEventListener('click', async () => {
            const presetName = container.querySelector('.accd-snap-preset')?.value;
            if (!presetName || busy) return;
            busy = true;
            presetMsg = '正在拍快照…';
            render();
            try {
                if (getPresetName() !== presetName) {
                    const sel = $('#settings_preset_openai');
                    const opt = sel ? [...sel.options].find(o => (o.textContent || '').trim() === presetName || o.value === presetName) : null;
                    if (opt) {
                        sel.value = opt.value;
                        if (window.jQuery) window.jQuery(sel).trigger('change'); else sel.dispatchEvent(new Event('change', { bubbles: true }));
                        for (let i = 0; i < 16 && getPresetName() !== presetName; i++) await new Promise(r => setTimeout(r, 150));
                    }
                }
                const states = captureCurrentStates();
                if (!states) { presetMsg = '没读到这个预设的条目开关（预设管理器和设置里都没读到），先去预设页打开一次这个预设再回来拍。'; return; }
                const s = store();
                if (!s) { presetMsg = '存不了：插件设置不可用。'; return; }
                s.snapshots[editedAvatar()] = { presetName, states, updatedAt: new Date().toISOString() };
                saveStore();
                resetSnapshotApplyKey();
                presetMsg = `已保存：${presetName} 的 ${Object.keys(states).length} 条开关。`;
            } catch (e) {
                presetMsg = `拍快照失败：${e?.message || e}`;
            } finally { busy = false; render(); }
        });
        const clear = container.querySelector('.accd-clear');
        if (clear) clear.addEventListener('click', () => {
            const s = store(); if (!s) return;
            delete s.snapshots[editedAvatar()];
            saveStore();
            render();
        });
    }

    /* ---------- 描述/开场白：自绘标题头（跟我们的 UI 一致，可折叠） ---------- */
    let descFold = false;
    let fmFold = false;

    function secHeadHtml(title) {
        return `<span>${title}</span><span class="accd-sec-meta"></span>`;
    }
    function setSecMeta(head, n, folded) {
        const meta = head?.querySelector('.accd-sec-meta');
        if (meta) meta.innerHTML = `共 ${n} 字 <i class="inline-drawer-icon fa-solid fa-circle-chevron-down ${folded ? 'is-fold' : ''}"></i>`;
    }
    function applyDescFold(wrap) {
        wrap.classList.toggle('accd-desc-folded', descFold);
        [...wrap.children].forEach(ch => {
            if (ch.classList.contains('accd-sec-head') || ch.id === 'description_div') return;
            ch.classList.toggle('accd-fold-hidden', descFold);
        });
    }
    function applyFmFold() {
        const ta = document.getElementById('firstmessage_textarea');
        if (!ta) return;
        const cm = ta.parentElement?.querySelector(':scope > .applecore-cm-editor');
        [ta, cm].forEach(el => el?.classList.toggle('accd-fold-hidden', fmFold));
        document.getElementById('first_message_div')?.parentElement?.classList.toggle('accd-fm-folded', fmFold);
    }
    function ensureSections() {
        const wrap = document.getElementById('descriptionWrapper');
        const dHead = document.getElementById('description_div');
        if (wrap && dHead) {
            let head = wrap.querySelector(':scope > .accd-sec-head');
            if (!head) {
                head = document.createElement('div');
                head.className = 'accd-sec-head inline-drawer-toggle inline-drawer-header';
                head.innerHTML = secHeadHtml('角色设定描述');
                head.addEventListener('click', () => { descFold = !descFold; applyDescFold(wrap); setSecMeta(head, document.getElementById('description_textarea')?.value.length || 0, descFold); });
                wrap.insertBefore(head, wrap.firstChild);
            }
            setSecMeta(head, document.getElementById('description_textarea')?.value.length || 0, descFold);
            applyDescFold(wrap);
        }
        const fmTa = document.getElementById('firstmessage_textarea');
        const fmHead = document.getElementById('first_message_div');
        if (fmTa && fmHead?.parentElement) {
            const parent = fmHead.parentElement;
            let head = parent.querySelector(':scope > .accd-sec-head');
            if (!head) {
                head = document.createElement('div');
                head.className = 'accd-sec-head inline-drawer-toggle inline-drawer-header';
                head.innerHTML = secHeadHtml('开场白') + '<button type="button" class="accd-alt-greet">其他开场</button>';
                head.addEventListener('click', () => { fmFold = !fmFold; applyFmFold(); setSecMeta(head, fmTa.value.length || 0, fmFold); });
                head.querySelector('.accd-alt-greet').addEventListener('click', (e) => {
                    e.stopPropagation();
                    // 原生「其他开场」按钮在被藏的 #first_message_div 里，转发点击开原生弹窗
                    const native = fmHead.querySelector('[id*="alternate"], [class*="alternate"]')
                        || [...fmHead.querySelectorAll('button, input[type="button"], .menu_button')]
                            .find(el => /其他|alternate|greeting/i.test(el.textContent || el.value || ''));
                    native?.click();
                });
                parent.insertBefore(head, fmHead);
            }
            setSecMeta(head, fmTa.value.length || 0, fmFold);
            applyFmFold();
        }
    }

    /* ---------- 面板打开时跟随当前聊天角色（原生行为：点开是谁就是谁） ---------- */
    let lastAvatarSeen = '';
    let lastAvatarChangeAt = 0;
    let wasPanelVisible = false;
    function reconcileChatChar() {
        const chatAvatar = currentChatAvatar();
        if (!chatAvatar || chatAvatar === editedAvatar()) return;
        if (Date.now() - lastAvatarChangeAt < 3000) return; // 刚从列表点选的角色优先
        const ctx = getContext();
        const item = document.querySelector(`.character_select[data-chid="${ctx?.characterId}"]`);
        if (item) item.click();
    }

    /* ---------- 装配 ---------- */
    function token() {
        const char = editedChar();
        if (!char) return '';
        return [editedAvatar(), char.name || '', String(char.description ?? char.data?.description ?? '').length,
            char.fav ? '1' : '0', $('#character_world')?.value || '', editedCreateDateText()].join('|');
    }

    /* ---------- 新建角色时的顶栏：一个明明白白的创建按钮 ---------- */
    function renderCreateBar() {
        const form = $('#form_create');
        if (!form) return;
        if (!container) {
            container = document.createElement('div');
            container.className = 'accd';
            form.insertBefore(container, form.firstChild);
        }
        container.style.display = '';
        if (container.dataset.mode === 'create') return;
        container.dataset.mode = 'create';
        container.innerHTML = `
        <div class="accd-create-bar">
            <button type="button" class="accd-create-btn">✓ 创建角色卡</button>
            <div class="accd-create-hint">正在新建：填好名字和设定，点上面保存</div>
        </div>`;
        container.querySelector('.accd-create-btn').addEventListener('click', () => clickNative('#create_button'));
    }

    function ensure() {
        if (!isEnabled()) return;
        const form = $('#form_create');
        const block = $('#rm_ch_create_block');
        if (!form || !block) return;
        // 新建角色（menuType === 'create'）时，不管头像字段里还留着上一个角色
        // 的值，都按“没有角色”处理：不然舞台会把上一个角色当成正在编辑的，藏
        // 起原生头像区（新建保存按钮也在里面），名字还显示成上一个角色的。
        const isCreating = getContext()?.menuType === 'create';
        const hasChar = !isCreating && !!editedAvatar();
        block.classList.toggle('applecore-char-on', hasChar);
        // 页眉行 #rm_PinAndTabs 是表单的兄弟节点，只能靠 body 标记 + CSS 按 id 藏
        document.body.classList.toggle('applecore-char-stage-on', hasChar);
        if (!hasChar) {
            if (isCreating) renderCreateBar();
            else if (container) container.style.display = 'none';
            return;
        }
        if (!container) {
            container = document.createElement('div');
            container.className = 'accd';
            form.insertBefore(container, form.firstChild);
        }
        container.style.display = '';
        ensureSections();
        // 面板刚打开的那一刻：若表单里还是上一个角色，跟随当前聊天角色
        const visible = block.offsetParent !== null;
        if (visible && !wasPanelVisible) reconcileChatChar();
        wasPanelVisible = visible;
        const av = editedAvatar();
        if (av !== lastAvatarSeen) { lastAvatarSeen = av; lastAvatarChangeAt = Date.now(); }
        if (worldOpen || presetOpen) return; // 编辑卡打开时不整页重绘，防打断
        const t = token();
        if (t !== stageToken) { stageToken = t; render(); }
    }

    // 事件绑定留引用，destroy 时逐个解绑；不解的话模块关了监听还在，
    // 每次切角色/聊天都会再叠一层、重复跑快照应用。
    let engineBindings = [];
    function startEngine() {
        const ctx = getContext();
        const source = ctx?.eventSource;
        if (!source?.on) return;
        const fn = () => void maybeApplySnapshot();
        for (const name of ['CHARACTER_SELECTED', 'CHAT_CHANGED']) {
            const event = ctx.eventTypes?.[name] || name;
            try {
                source.on(event, fn);
                engineBindings.push({ source, event, fn });
            } catch { /* ignore */ }
        }
    }

    let ensureTimer = null;
    const observer = new MutationObserver(() => {
        if (ensureTimer) return;
        ensureTimer = setTimeout(() => { ensureTimer = null; ensure(); }, 300);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    pollTimer = setInterval(() => { ensure(); void maybeApplySnapshot(); }, 2500);
    ensure();
    startEngine();

    return function destroy() {
        for (const { source, event, fn } of engineBindings) {
            try { source.removeListener?.(event, fn); } catch { /* 已尽力 */ }
        }
        engineBindings = [];
        observer.disconnect();
        clearInterval(pollTimer);
        container?.remove();
        container = null;
        document.querySelectorAll('.accd-sec-head').forEach(h => h.remove());
        document.querySelectorAll('.accd-fold-hidden').forEach(h => h.classList.remove('accd-fold-hidden'));
        $('#rm_ch_create_block')?.classList.remove('applecore-char-on');
        document.body.classList.remove('applecore-char-stage-on');
    };
}
