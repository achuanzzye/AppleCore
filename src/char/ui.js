// 角色卡详情页：自绘舞台（大图/名字/元信息/四个动作/世界书卡/预设快照卡）
// + 高级定义弹窗只留作者注释 + 预设快照自动应用引擎。
// 原生收藏条、描述/开场白/作者注释的原生编辑与我们的 CM 编辑器都不动。

import {
    getContext, editedAvatar, editedChar, currentChatAvatar, editedAvatarSrc,
    editedCreateDateText, allBookNames, readCharBooks, writeCharBooks,
    snapshotStore, captureCurrentStates, allPresetNames, maybeApplySnapshot,
    resetSnapshotApplyKey, toast,
} from './st.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = sel => document.querySelector(sel);

const HIDDEN_ADVANCED = [
    'system_prompt_textarea', 'post_history_instructions_textarea',
    'personality_textarea', 'scenario_textarea', 'mes_example_textarea',
    'depth_prompt_prompt',
];

export function initCharDetail({ isEnabled, pluginCtx }) {
    let container = null;
    let pollTimer = null;
    let stageToken = '';
    let worldOpen = false;
    let presetOpen = false;
    let busy = false;
    let hiddenNodes = [];

    function store() { return snapshotStore(pluginCtx); }
    function saveStore() { try { pluginCtx.saveSettings(); } catch { /* ignore */ } }

    /* ---------- 高级定义弹窗：藏掉不要的字段 ---------- */
    function hideAdvancedFields() {
        const popup = $('#character_popup');
        if (!popup) return;
        popup.classList.add('applecore-char-on');
        for (const id of HIDDEN_ADVANCED) {
            const ta = document.getElementById(id);
            if (!ta) continue;
            let w = ta;
            for (let i = 0; i < 4 && w.parentElement; i++) {
                w = w.parentElement;
                if (w.id && w.id.endsWith('_div')) break;
                if (w.querySelector(':scope > h4')) break;
                if (w.parentElement?.id === 'character_popup_text') break;
            }
            if (w && w !== popup && !hiddenNodes.includes(w)) {
                hiddenNodes.push(w);
                w.classList.add('applecore-char-hidden');
            }
        }
    }
    function unhideAdvancedFields() {
        for (const n of hiddenNodes) n.classList.remove('applecore-char-hidden');
        hiddenNodes = [];
        $('#character_popup')?.classList.remove('applecore-char-on');
    }

    /* ---------- 原生动作代理 ---------- */
    function clickNative(sel) { const el = $(sel); if (el) el.click(); }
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
        <img class="accd-avatar" src="${esc(editedAvatarSrc())}" alt="">
        <div class="accd-name">${esc(name)}</div>
        <div class="accd-meta">${esc(meta)}</div>
        <div class="accd-actions">
            <button type="button" data-act="export">导出</button>
            <button type="button" data-act="replace">更新</button>
            <button type="button" data-act="rename">改名</button>
            <button type="button" data-act="avatar">换图</button>
        </div>
        <div class="accd-cards">
            <div class="accd-card">
                <div class="accd-card-head"><span><i class="fa-solid fa-globe"></i> 角色世界书</span>
                <button type="button" class="accd-view" data-card="world">${worldOpen ? '收起' : '查看'} <i class="fa-solid fa-chevron-${worldOpen ? 'up' : 'down'}"></i></button></div>
                <div class="accd-card-value">${esc(bookText)}</div>
            </div>
            <div class="accd-card">
                <div class="accd-card-head"><span><i class="fa-solid fa-sliders"></i> 预设快照</span>
                <button type="button" class="accd-view" data-card="preset">${presetOpen ? '收起' : '查看'} <i class="fa-solid fa-chevron-${presetOpen ? 'up' : 'down'}"></i></button></div>
                <div class="accd-card-value">${esc(snapText)}</div>
            </div>
        </div>
        ${worldOpen ? worldEditorHtml(char, books, isCurrent) : ''}
        ${presetOpen ? presetEditorHtml(char, snap) : ''}
        <button type="button" class="accd-adv">高级定义（作者注释）<i class="fa-solid fa-chevron-right"></i></button>`;
        bind(char);
    }

    function worldEditorHtml(char, books, isCurrent) {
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

    function presetEditorHtml(char, snap) {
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
            <div class="accd-editor-actions">
                <button type="button" class="accd-save accd-capture" ${busy ? 'disabled' : ''}>拍快照（用该预设当前开关）</button>
                ${snap ? '<button type="button" class="accd-clear">清除快照</button>' : ''}
            </div>
        </div>`;
    }

    function bind(char) {
        container.querySelector('.accd-adv').addEventListener('click', () => { clickNative('#advanced_div'); setTimeout(hideAdvancedFields, 350); });
        const acts = { export: () => clickNative('#export_button'), replace: () => dropdownAction('replace_update'), rename: () => dropdownAction('renameCharButton'), avatar: () => clickNative('#add_avatar_button') };
        container.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', () => acts[b.dataset.act]?.()));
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
            const presetName = container.querySelector('.accd-snap-preset').value;
            if (!presetName) return;
            busy = true; render();
            try {
                const { getPresetName } = await import('../preset/st.js');
                if (getPresetName() !== presetName) {
                    const sel = $('#settings_preset_openai');
                    const opt = [...sel.options].find(o => (o.textContent || '').trim() === presetName || o.value === presetName);
                    if (opt) {
                        sel.value = opt.value;
                        if (window.jQuery) window.jQuery(sel).trigger('change'); else sel.dispatchEvent(new Event('change', { bubbles: true }));
                        for (let i = 0; i < 16 && getPresetName() !== presetName; i++) await new Promise(r => setTimeout(r, 150));
                    }
                }
                const states = captureCurrentStates();
                if (!states) { toast('没读到预设条目，稍后再试', 'error'); return; }
                const s = store(); if (!s) return;
                s.snapshots[editedAvatar()] = { presetName, states, updatedAt: new Date().toISOString() };
                saveStore();
                resetSnapshotApplyKey();
                toast('快照已保存', 'success');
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

    /* ---------- 藏掉原生/TT 页眉那一坨（名字行/词符数/图标） ---------- */
    function hideNativeChrome() {
        if (!container) return;
        const mark = el => {
            if (el && !hiddenNodes.includes(el)) { hiddenNodes.push(el); el.classList.add('applecore-char-hidden'); }
        };
        mark(document.getElementById('avatar-and-name-block'));
        mark(document.getElementById('spoiler_free_desc'));
        // 从舞台往上爬几层作为搜索根（TT 的页眉可能在 #rm_ch_create_block 之外）
        let root = container;
        for (let i = 0; i < 6 && root.parentElement; i++) root = root.parentElement;
        const stageTop = container.getBoundingClientRect().top;
        if (!stageTop) return;
        const above = el => {
            const r = el.getBoundingClientRect();
            return r.height > 0 && r.bottom <= stageTop + 6;
        };
        root.querySelectorAll('div, span, small').forEach(el => {
            if (el.closest('.accd')) return;
            const t = (el.textContent || '').trim();
            if (!/词符数/.test(t) || t.length > 40 || el.children.length > 3) return;
            if (!above(el)) return;
            // 向上找到「名字+词符数」所在的行：文本还短、且不含表单字段的那一层
            let row = el;
            for (let i = 0; i < 4 && row.parentElement && root.contains(row.parentElement); i++) {
                const p = row.parentElement;
                if (p.querySelector('#description_textarea, #firstmessage_textarea, .accd')) break;
                if ((p.textContent || '').trim().length > 110) break;
                row = p;
            }
            mark(row);
        });
    }

    /* ---------- 装配 ---------- */
    function token() {
        const char = editedChar();
        if (!char) return '';
        return [editedAvatar(), char.name || '', String(char.description ?? char.data?.description ?? '').length,
            char.fav ? '1' : '0', $('#character_world')?.value || '', editedCreateDateText()].join('|');
    }

    function ensure() {
        if (!isEnabled()) return;
        const form = $('#form_create');
        const block = $('#rm_ch_create_block');
        if (!form || !block) return;
        const hasChar = !!editedAvatar();
        block.classList.toggle('applecore-char-on', hasChar);
        if (!hasChar) { if (container) container.style.display = 'none'; return; }
        if (!container) {
            container = document.createElement('div');
            container.className = 'accd';
            form.insertBefore(container, form.firstChild);
        }
        container.style.display = '';
        hideNativeChrome();
        if (worldOpen || presetOpen) return; // 编辑卡打开时不整页重绘，防打断
        const t = token();
        if (t !== stageToken) { stageToken = t; render(); }
    }

    function startEngine() {
        const ctx = getContext();
        const on = (name, fn) => { try { ctx?.eventSource?.on?.(ctx.eventTypes?.[name] || name, fn); } catch { /* ignore */ } };
        on('CHARACTER_SELECTED', () => void maybeApplySnapshot(pluginCtx));
        on('CHAT_CHANGED', () => void maybeApplySnapshot(pluginCtx));
    }

    const observer = new MutationObserver(() => { ensure(); hideAdvancedFieldsSoon(); });
    let advTimer = null;
    function hideAdvancedFieldsSoon() {
        if (!isEnabled() || !$('#character_popup')) return;
        clearTimeout(advTimer);
        advTimer = setTimeout(hideAdvancedFields, 250);
    }
    observer.observe(document.body, { childList: true, subtree: true });
    pollTimer = setInterval(() => { ensure(); void maybeApplySnapshot(pluginCtx); }, 2500);
    ensure();
    startEngine();

    return function destroy() {
        observer.disconnect();
        clearInterval(pollTimer);
        clearTimeout(advTimer);
        container?.remove();
        container = null;
        unhideAdvancedFields();
        $('#rm_ch_create_block')?.classList.remove('applecore-char-on');
    };
}
