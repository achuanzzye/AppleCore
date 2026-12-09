// 角色卡详情页：自绘舞台（大图/名字/元信息/四个动作/世界书卡/预设快照卡）
// + 高级定义弹窗只留作者注释 + 预设快照自动应用引擎。
// 原生收藏条、描述/开场白/作者注释的原生编辑与我们的 CM 编辑器都不动。

import {
    getContext, editedAvatar, editedChar, currentChatAvatar, editedAvatarSrc,
    editedCreateDateText, allBookNames, readCharBooks, writeCharBooks,
    snapshotStore, captureCurrentStates, allPresetNames, maybeApplySnapshot,
    resetSnapshotApplyKey, toast, getPresetName,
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

    let presetMsg = '';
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
            ${presetMsg ? `<div class="accd-hint accd-msg">${esc(presetMsg)}</div>` : ''}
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

    /* ---------- 藏掉原生/TT 页眉那一坨（名字行/词符数/图标） ---------- */
    function markHidden(el) {
        if (el && !hiddenNodes.includes(el)) { hiddenNodes.push(el); el.classList.add('applecore-char-hidden'); }
    }
    let lastHuntKey = '';
    let lastHuntAt = 0;
    function hideNativeChrome() {
        if (!container) return;
        markHidden(document.getElementById('avatar-and-name-block'));
        markHidden(document.getElementById('spoiler_free_desc'));
        // 全文遍历很贵：只在面板可见时、换角色时、或距上次超过 5 秒才做
        const block = $('#rm_ch_create_block');
        if (!block || block.offsetParent === null) return;
        const key = editedAvatar();
        const now = Date.now();
        if (key === lastHuntKey && now - lastHuntAt < 5000) return;
        lastHuntKey = key;
        lastHuntAt = now;
        // 搜索根：从抽屉往上爬，但绝不爬进含聊天楼层的祖先（那里也有这些词）
        let root = block;
        for (let i = 0; i < 8 && root.parentElement && root.parentElement !== document.body; i++) {
            const up = root.parentElement;
            if (up.querySelector('#chat')) break;
            root = up;
        }
        const hideRowOf = el => {
            let row = el;
            for (let i = 0; i < 4 && row.parentElement && root.contains(row.parentElement); i++) {
                const p = row.parentElement;
                if (p.querySelector('#description_textarea, #firstmessage_textarea') || p.closest('.accd')) break;
                if ((p.textContent || '').trim().length > 110) break;
                row = p;
            }
            markHidden(row);
        };
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
            acceptNode: n => (/词符数|恒定的/.test(n.nodeValue || '') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
        });
        let seen = 0;
        let node;
        while ((node = walker.nextNode()) && seen < 5) {
            seen++;
            const el = node.parentElement;
            if (!el || el.closest('.accd')) continue;
            hideRowOf(el);
        }
        // 名字若是单独一行（与词符数分行画），按全等文本再逮一次
        const nm = (editedChar()?.name || '').trim();
        if (nm) {
            const w2 = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
                acceptNode: n => ((n.nodeValue || '').trim() === nm ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
            });
            let n2;
            let c2 = 0;
            while ((n2 = w2.nextNode()) && c2 < 3) {
                c2++;
                const el = n2.parentElement;
                if (!el || el.closest('.accd')) continue;
                hideRowOf(el);
            }
        }
    }

    /* ---------- 描述/开场白：自绘标题头（跟我们的 UI 一致，可折叠） ---------- */
    let descFold = false;
    let fmFold = false;

    function secHeadHtml(title) {
        return `<span>${title}</span><span class="accd-sec-meta"></span>`;
    }
    function setSecMeta(head, n, folded) {
        const meta = head?.querySelector('.accd-sec-meta');
        if (meta) meta.innerHTML = `共 ${n} 字 <i class="fa-solid fa-chevron-down ${folded ? 'is-fold' : ''}"></i>`;
    }
    function applyDescFold(wrap) {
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
    }
    function ensureSections() {
        const wrap = document.getElementById('descriptionWrapper');
        const dHead = document.getElementById('description_div');
        if (wrap && dHead) {
            let head = wrap.querySelector(':scope > .accd-sec-head');
            if (!head) {
                head = document.createElement('div');
                head.className = 'accd-sec-head';
                head.innerHTML = secHeadHtml('角色设定描述');
                head.addEventListener('click', () => { descFold = !descFold; applyDescFold(wrap); setSecMeta(head, document.getElementById('description_textarea')?.value.length || 0, descFold); });
                wrap.insertBefore(head, wrap.firstChild);
            }
            markHidden(dHead);
            const counter = wrap.querySelector('[data-token-counter="description_textarea"]')?.closest('div');
            if (counter && counter !== wrap) markHidden(counter);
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
                head.className = 'accd-sec-head';
                head.innerHTML = secHeadHtml('开场白');
                head.addEventListener('click', () => { fmFold = !fmFold; applyFmFold(); setSecMeta(head, fmTa.value.length || 0, fmFold); });
                parent.insertBefore(head, fmHead);
            }
            markHidden(fmHead);
            const counter = document.querySelector('[data-token-counter="firstmessage_textarea"]')?.closest('div');
            if (counter) markHidden(counter);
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
        ensureSections();
        // 面板刚打开的那一刻：若表单里还是上一个角色，跟随当前聊天角色
        const visible = block.offsetParent !== null;
        if (visible && !wasPanelVisible) { lastHuntKey = ''; reconcileChatChar(); }
        wasPanelVisible = visible;
        const av = editedAvatar();
        if (av !== lastAvatarSeen) { lastAvatarSeen = av; lastAvatarChangeAt = Date.now(); }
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

    let ensureTimer = null;
    const observer = new MutationObserver(() => {
        hideAdvancedFieldsSoon();
        if (ensureTimer) return;
        ensureTimer = setTimeout(() => { ensureTimer = null; ensure(); }, 300);
    });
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
        document.querySelectorAll('.accd-sec-head').forEach(h => h.remove());
        document.querySelectorAll('.accd-fold-hidden').forEach(h => h.classList.remove('accd-fold-hidden'));
        unhideAdvancedFields();
        $('#rm_ch_create_block')?.classList.remove('applecore-char-on');
    };
}
