// 字体排版面板 UI：模块启用时注入到面板里自己的模块块下方（字段区同理，关掉即隐藏）。
// 粗粒度、手机可操作：预览块在最上面，改什么立刻在预览和聊天里看到。
import { BUILTIN_FONTS, COLOR_KEYS, DECORATIONS, decorSpacingMode, decorationCss, exportBackup, fontNameFromUrl, isHttpUrl, newId, parseBackup, schemeById } from './core.js';
import { deleteImportedFont, ensureFont, familyOf, saveImportedFont, setUrlFonts } from './fonts.js';
import { escapeHtml as esc } from '../core/util.js';


export function mountTypographyUi(container, { settings, save, apply, effectiveScheme }) {
    let editId = settings.currentSchemeId;
    let editVariant = 'day'; // 正在编辑日间还是夜间颜色（日夜只影响颜色，其余共享）
    let deleteFontArmed = null;
    const foldOpen = { layout: false, color: false, library: false };
    const fold = (key, title, body) => `<details class="applecore_typo_fold" data-fold="${key}"${foldOpen[key] ? ' open' : ''}><summary>${title}</summary>${body}</details>`;
    const editScheme = () => schemeById(settings, editId);
    // 编辑视图 = 共享字段 + 所选日夜颜色集；写入时颜色键落 day/night，其余落方案顶层
    const editVar = () => ({ ...editScheme(), ...editScheme()[editVariant] });
    const targetOf = (key) => (COLOR_KEYS.includes(key) ? editScheme()[editVariant] : editScheme());

    const fontOptions = (value, emptyLabel) => [
        `<option value=""${!value ? ' selected' : ''}>${emptyLabel}</option>`,
        ...BUILTIN_FONTS.map((f) => `<option value="${f.id}"${value === f.id ? ' selected' : ''}>${esc(f.name)}</option>`),
        ...settings.importedFonts.map((f) => `<option value="${f.id}"${value === f.id ? ' selected' : ''}>${esc(f.name)}${f.url ? '（链接）' : ''}</option>`),
    ].join('');

    const row = (label, control) => `<label class="applecore_typo_row"><span>${label}</span>${control}</label>`;
    const num = (key, min, max, unit) => {
        const v = editVar()[key];
        return `<span class="applecore_typo_num"><input type="number" class="text_pole" data-key="${key}" min="${min}" max="${max}" step="any" value="${v}" inputmode="decimal"><b>${unit}</b></span>`;
    };

    container.addEventListener('toggle', (e) => {
        const key = e.target?.dataset?.fold;
        if (key) foldOpen[key] = e.target.open;
    }, true);

    function render() {
        const sc = editVar();
        const eff = effectiveScheme();
        container.innerHTML = `
        <div class="applecore_typo">
            <div class="applecore_typo_preview mes_text">
                <p>雨の日、コーヒー、そしてお酒。<span class="applecore-quote">“Rainy day.”</span></p>
                <p><u>圍繞 - 0-6-1-3-Caleb ---☆</u></p>
                <p><s><em>Un po'di auto-paralisi,dose di sonno.lo stato di registrazione,25％</em></s></p>
                <div class="applecore_typo_regex_sample">状态栏 · 攻略进度 42</div>
            </div>
            <div class="applecore_typo_note">当前生效：${esc(eff.name)} · ${eff.variant === 'night' ? '夜间' : '日间'}</div>
            ${row('编辑方案', `<select class="text_pole" data-act="edit-scheme">${settings.schemes.map((s) => `<option value="${s.id}"${s.id === editId ? ' selected' : ''}>${esc(s.name)}</option>`).join('')}</select>`)}
            <div class="applecore_typo_btns">
                <button type="button" class="menu_button" data-act="new-scheme">新建方案</button>
                <button type="button" class="menu_button" data-act="rename-scheme">改名</button>
                <button type="button" class="menu_button" data-act="delete-scheme">删除方案</button>
            </div>
            ${row('界面字体', `<select class="text_pole" data-key="uiFontId">${fontOptions(sc.uiFontId, '跟随主题')}</select>`)}
            ${row('正文字体', `<select class="text_pole" data-key="fontId">${fontOptions(sc.fontId, '跟随界面')}</select>`)}
            ${row('引用字体', `<select class="text_pole" data-key="quoteFontId">${fontOptions(sc.quoteFontId, '与正文相同')}</select>`)}
            ${row('正则字体', `<select class="text_pole" data-key="regexFontId">${fontOptions(sc.regexFontId, '与正文相同')}</select>`)}
            ${fold('layout', '排版', `
            ${row('行高', num('lineHeight', 1.2, 2.4, ''))}
            ${row('段距', num('paraSpacing', 0, 1.6, 'em'))}
            ${row('首行缩进', num('indent', 0, 3, 'em'))}
            ${row('字距', num('letterSpacing', 0, 0.2, 'em'))}
            `)}
            ${fold('color', '配色与日夜', `
            <div class="applecore_typo_row"><span>编辑</span><span class="applecore_typo_btns applecore_typo_vartoggle">
                <button type="button" class="menu_button" data-act="edit-day" aria-pressed="${editVariant === 'day'}">日间</button>
                <button type="button" class="menu_button" data-act="edit-night" aria-pressed="${editVariant === 'night'}">夜间</button>
            </span></div>
            <div class="applecore_typo_note">日间/夜间只影响颜色（正文、引用、装饰、底色），字体排版共用一套。</div>
            ${row('正文颜色', `<span class="applecore_typo_color"><select class="text_pole" data-key="colorMode">
                <option value="theme"${sc.colorMode === 'theme' ? ' selected' : ''}>跟随主题</option>
                <option value="custom"${sc.colorMode === 'custom' ? ' selected' : ''}>自定义</option></select>
                <input type="color" data-key="color" value="${esc(sc.color)}" style="background-color:${esc(sc.color)}"></span>`)}
            ${row('引用颜色', `<span class="applecore_typo_color"><select class="text_pole" data-key="quoteColorMode">
                <option value="theme"${sc.quoteColorMode === 'theme' ? ' selected' : ''}>跟随主题</option>
                <option value="custom"${sc.quoteColorMode === 'custom' ? ' selected' : ''}>自定义</option></select>
                <input type="color" data-key="quoteColor" value="${esc(sc.quoteColor)}" style="background-color:${esc(sc.quoteColor)}"></span>`)}
            ${row('引用装饰', `<select class="text_pole" data-key="decoration">${DECORATIONS.map((d) => `<option value="${d.id}"${sc.decoration === d.id ? ' selected' : ''}>${d.label}</option>`).join('')}</select>`)}
            ${sc.decoration === 'none' ? `
            <div class="applecore_typo_row applecore_typo_decorcolors"><span>引用底色</span><input type="color" data-key="decorFill" value="${esc(sc.decorFill)}" style="background-color:${esc(sc.decorFill)}"></div>
            ${row('底色不透明度', num('decorTint', 0, 100, '%'))}` : `
            <div class="applecore_typo_row applecore_typo_decorcolors"><span>装饰颜色</span><input type="color" data-key="decorLine" value="${esc(sc.decorLine)}" style="background-color:${esc(sc.decorLine)}"><span>引用底色</span><input type="color" data-key="decorFill" value="${esc(sc.decorFill)}" style="background-color:${esc(sc.decorFill)}"></div>
            ${sc.decoration === 'tape' ? '' : row('装饰粗细', num('decorThickness', 0.5, 4, 'px'))}
            ${decorSpacingMode(sc.decoration) === 'frame' ? `
            ${row('上下留白', num('decorPadY', 0, 10, 'px'))}
            ${row('左右留白', num('decorPadX', 0, 12, 'px'))}` : `
            ${row(decorSpacingMode(sc.decoration) === 'wash' ? '底纹下移' : '线条距文字', num('decorGap', 0, 8, 'px'))}`}
            ${row('装饰不透明度', num('decorAlpha', 0, 100, '%'))}
            ${row('底色不透明度', num('decorTint', 0, 100, '%'))}`}
            ${row('日夜模式', `<select class="text_pole" data-act="daynight">
                <option value="system"${settings.dayNightMode === 'system' ? ' selected' : ''}>跟随系统</option>
                <option value="day"${settings.dayNightMode === 'day' ? ' selected' : ''}>日间</option>
                <option value="night"${settings.dayNightMode === 'night' ? ' selected' : ''}>夜间</option></select>`)}
            `)}
            ${fold('library', '字库与备份', `
            ${settings.importedFonts.length
                ? settings.importedFonts.map((f) => `<div class="applecore_typo_fontrow"><span>${esc(f.name)}${f.url ? '（链接）' : ''}</span><button type="button" class="menu_button" data-act="delete-font" data-id="${f.id}">${deleteFontArmed === f.id ? '确认删除' : '删除'}</button></div>`).join('')
                : '<div class="applecore_typo_note">还没有导入或链接的字体，添加后在这里管理删除。</div>'}
            <div class="applecore_typo_urlrow">
                <input type="url" class="text_pole" data-url-font placeholder="字体链接 https://…/font.woff2" inputmode="url">
                <button type="button" class="menu_button" data-act="add-url-font">添加链接字体</button>
            </div>
            <div class="applecore_typo_btns applecore_typo_btnrow">
                <button type="button" class="menu_button" data-act="import-font">导入字体文件</button>
                <button type="button" class="menu_button" data-act="export">导出备份</button>
                <button type="button" class="menu_button" data-act="import-backup">导入备份</button>
            </div>
            <div class="applecore_typo_note">备份含方案、设置和链接字体地址，不含导入的字体文件本体，换设备后导入字体要重新导入。</div>`)}
            <input type="file" data-file="font" accept=".ttf,.otf,.woff,.woff2" hidden>
            <input type="file" data-file="backup" accept=".json,application/json" hidden>
        </div>`;
        // 预览按编辑中的方案走（不一定是生效方案），字体先确保加载
        ensureFont(sc.uiFontId).then(() => paintPreview());
        ensureFont(sc.fontId).then(() => paintPreview());
        ensureFont(sc.quoteFontId).then(() => paintPreview());
        ensureFont(sc.regexFontId).then(() => paintPreview());
        paintPreview();
    }

    function paintPreview() {
        const sc = editVar();
        const box = container.querySelector('.applecore_typo_preview');
        if (!box) return;
        const font = familyOf(sc.fontId);
        const quoteFont = familyOf(sc.quoteFontId) || font;
        const regexFont = familyOf(sc.regexFontId) || font;
        box.style.fontFamily = font ? `"${font}", serif` : '';
        box.style.lineHeight = sc.lineHeight;
        box.style.lineBreak = 'strict'; box.style.hyphens = 'auto'; box.style.webkitHyphens = 'auto';
        box.style.letterSpacing = sc.letterSpacing ? `${sc.letterSpacing}em` : '';
        box.style.color = sc.colorMode === 'custom' ? sc.color : '';
        box.querySelectorAll('p').forEach((p) => {
            p.style.marginBottom = `${sc.paraSpacing}em`;
            p.style.textIndent = `${sc.indent}em`;
        });
        const sample = box.querySelector('.applecore_typo_regex_sample');
        if (sample) sample.style.fontFamily = regexFont ? `"${regexFont}", serif` : '';
        const q = box.querySelector('.applecore-quote');
        if (q) {
            q.style.cssText = '';
            q.style.fontFamily = quoteFont ? `"${quoteFont}", serif` : '';
            q.style.color = sc.quoteColorMode === 'custom' ? sc.quoteColor : 'var(--SmartThemeQuoteColor, inherit)';
            q.style.setProperty('--ac-quote-ink', q.style.color);
            q.style.cssText += decorationCss(sc.decoration, sc);
        }
    }

    const changed = () => { save(); apply(); paintPreview(); };

    container.addEventListener('input', (e) => {
        const el = e.target;
        const key = el.dataset?.key;
        if (!key) return;
        const sc = targetOf(key);
        if (el.type === 'number') {
            if (el.value === '' || Number.isNaN(Number(el.value))) return;
            sc[key] = Number(el.value);
            changed();
        } else if (el.type === 'color') {
            sc[key] = el.value;
            el.style.backgroundColor = el.value;
            changed();
        }
    });

    container.addEventListener('change', async (e) => {
        const el = e.target;
        if (el.dataset?.key && el.type === 'checkbox') {
            targetOf(el.dataset.key)[el.dataset.key] = el.checked;
            changed();
            return;
        }
        if (el.dataset?.key && el.tagName === 'SELECT') {
            targetOf(el.dataset.key)[el.dataset.key] = el.value;
            if (['uiFontId', 'fontId', 'quoteFontId', 'regexFontId'].includes(el.dataset.key)) await ensureFont(el.value);
            if (el.dataset.key === 'decoration') { save(); apply(); render(); return; }
            changed();
            return;
        }
        const act = el.dataset?.act;
        if (act === 'edit-scheme') { editId = el.value; settings.currentSchemeId = editId; save(); apply(); render(); }
        if (act === 'daynight') { settings.dayNightMode = el.value; save(); apply(); render(); }
        if (el.dataset?.file === 'font' && el.files?.[0]) {
            const file = el.files[0];
            const id = `imported:${newId('font')}`;
            const name = file.name.replace(/\.(ttf|otf|woff2?)$/i, '');
            await saveImportedFont(id, file);
            settings.importedFonts.push({ id, name });
            const family = await ensureFont(id);
            if (!family) window.toastr?.warning?.('这个字体文件加载不了，换个文件试试');
            save(); render();
        }
        if (el.dataset?.file === 'backup' && el.files?.[0]) {
            const parsed = parseBackup(await el.files[0].text());
            if (!parsed) { window.toastr?.warning?.('备份文件不对，导入失败'); return; }
            Object.assign(settings, parsed);
            setUrlFonts(settings.importedFonts);
            editId = settings.currentSchemeId;
            save(); apply(); render();
            window.toastr?.success?.('字体排版备份已导入');
        }
        if (el.dataset?.file) el.value = '';
    });

    container.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target.type === 'number') {
            e.preventDefault();
            e.target.blur();
        }
        if (e.key === 'Enter' && e.target.matches?.('[data-url-font]')) {
            e.preventDefault();
            container.querySelector('[data-act="add-url-font"]')?.click();
        }
    });

    let deleteArmed = null;
    container.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-act]');
        if (!btn || btn.tagName !== 'BUTTON') return;
        const act = btn.dataset.act;
        if (act === 'new-scheme') {
            const sc = JSON.parse(JSON.stringify(editScheme()));
            sc.id = newId('scheme'); sc.name = `${editScheme().name} 副本`;
            settings.schemes.push(sc);
            editId = sc.id; settings.currentSchemeId = sc.id;
            save(); apply(); render();
        }
        if (act === 'rename-scheme') {
            const name = window.prompt?.('方案名字', editScheme().name);
            if (name?.trim()) { editScheme().name = name.trim(); save(); render(); }
        }
        if (act === 'delete-scheme') {
            if (settings.schemes.length <= 1) { window.toastr?.warning?.('至少留一个方案'); return; }
            if (deleteArmed !== editId) {
                deleteArmed = editId;
                btn.textContent = '再点一次确认删除';
                setTimeout(() => { deleteArmed = null; render(); }, 2500);
                return;
            }
            deleteArmed = null;
            settings.schemes = settings.schemes.filter((s) => s.id !== editId);
            editId = settings.schemes[0].id;
            settings.currentSchemeId = editId;
            save(); apply(); render();
        }
        if (act === 'edit-day' || act === 'edit-night') { editVariant = act === 'edit-day' ? 'day' : 'night'; render(); }
        if (act === 'delete-font') {
            const id = btn.dataset.id;
            if (deleteFontArmed !== id) { deleteFontArmed = id; render(); setTimeout(() => { if (deleteFontArmed === id) { deleteFontArmed = null; render(); } }, 2500); return; }
            deleteFontArmed = null;
            settings.importedFonts = settings.importedFonts.filter((f) => f.id !== id);
            settings.schemes.forEach((s) => {
                if (s.uiFontId === id) s.uiFontId = '';
                if (s.fontId === id) s.fontId = '';
                if (s.quoteFontId === id) s.quoteFontId = '';
                if (s.regexFontId === id) s.regexFontId = '';
            });
            await deleteImportedFont(id);
            setUrlFonts(settings.importedFonts);
            save(); apply(); render();
        }
        if (act === 'add-url-font') {
            const input = container.querySelector('[data-url-font]');
            const url = input?.value.trim() ?? '';
            if (!isHttpUrl(url)) { window.toastr?.warning?.('填一个 http(s) 开头的字体链接'); return; }
            if (settings.importedFonts.some((f) => f.url === url)) { window.toastr?.warning?.('这个链接已经添加过了'); return; }
            const id = `url:${newId('font')}`;
            settings.importedFonts.push({ id, name: fontNameFromUrl(url), url });
            setUrlFonts(settings.importedFonts);
            const family = await ensureFont(id);
            if (!family) window.toastr?.warning?.('这个链接字体加载不了（可能对方没开跨域），已添加，换个链接试试');
            save(); render();
        }
        if (act === 'import-font') container.querySelector('[data-file="font"]')?.click();
        if (act === 'import-backup') container.querySelector('[data-file="backup"]')?.click();
        if (act === 'export') {
            const blob = new Blob([JSON.stringify(exportBackup(settings), null, 2)], { type: 'application/json' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = 'applecore-typography-backup.json';
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        }
    });

    render();
    return { refresh: render };
}
