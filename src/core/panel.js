// 设置面板：扩展页里的「AppleCore」抽屉，顶部导航栏按分类切换，每个功能一行开关 + 若干选项
import { installCompanionScript } from '../script/install.js';

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function fieldHtml(module, field, value) {
    const name = `${module.id}.${field.key}`;
    const label = `<span>${escapeHtml(field.label)}</span>`;
    if (field.type === 'text') {
        const placeholder = field.placeholder ? ` placeholder="${escapeHtml(field.placeholder)}"` : '';
        return `<label class="applecore_text_field">${label}<input class="text_pole" type="text" name="${name}" value="${escapeHtml(value)}"${placeholder}></label>`;
    }
    if (field.type === 'select') {
        const opts = (field.options ?? []).map((o) => `<option value="${escapeHtml(o.value)}"${String(value) === String(o.value) ? ' selected' : ''}>${escapeHtml(o.label)}</option>`).join('');
        return `<label class="applecore_text_field">${label}<select class="text_pole" name="${name}">${opts}</select></label>`;
    }
    return `<label class="checkbox_label applecore_check_field"><input type="checkbox" name="${name}"${value ? ' checked' : ''}>${label}</label>`;
}

function moduleHtml(module, settings) {
    const on = !!settings.enabled[module.id];
    const options = settings.options[module.id] ?? {};
    const fields = module.fields ?? [];
    return `
        <div class="applecore_module${on ? '' : ' applecore_module_off'}" data-module="${module.id}">
            <label class="applecore_module_head">
                <input type="checkbox" class="applecore_module_toggle"${on ? ' checked' : ''}>
                <span class="applecore_module_text"><b>${escapeHtml(module.title)}</b><small>${escapeHtml(module.desc)}</small></span>
            </label>
            ${fields.length ? `<div class="applecore_fields">${fields.map((f) => fieldHtml(module, f, options[f.key] ?? f.default)).join('')}</div>` : ''}
        </div>`;
}

export async function initPanel({ modules, settings, apply, onModuleToggle }) {
    const template = await fetch(new URL('../../settings.html', import.meta.url)).then((r) => r.text());
    const root = document.createElement('div');
    root.id = 'applecore_settings';
    root.innerHTML = template;
    document.getElementById('extensions_settings2')?.append(root);

    const TAB_ORDER = ['分组', '工具', '界面', '字体', '优化'];
    const SECTION_ORDER = { 界面: ['页面', '编辑器'] };
    const SECTION_DEFAULT_CLOSED = new Set(['界面:编辑器']);
    const categories = [...new Set(modules.map((m) => m.category))]
        .sort((a, b) => (TAB_ORDER.indexOf(a) + 99) % 99 - (TAB_ORDER.indexOf(b) + 99) % 99);
    let sectionState = {};
    try { sectionState = JSON.parse(localStorage.getItem('applecore:panelSections') || '{}'); } catch { sectionState = {}; }
    const sectionOpen = (category, section) => {
        const key = `${category}:${section}`;
        return key in sectionState ? !!sectionState[key] : !SECTION_DEFAULT_CLOSED.has(key);
    };
    const pageHtml = (category) => {
        const mods = modules.filter((m) => m.category === category);
        const plain = mods.filter((m) => !m.section).map((m) => moduleHtml(m, settings)).join('');
        const names = [...new Set(mods.map((m) => m.section).filter(Boolean))]
            .sort((a, b) => ((SECTION_ORDER[category] ?? []).indexOf(a) + 99) % 99 - ((SECTION_ORDER[category] ?? []).indexOf(b) + 99) % 99);
        const sections = names.map((name) => {
            const open = sectionOpen(category, name);
            return `<div class="applecore_section${open ? '' : ' applecore_section_closed'}" data-section="${escapeHtml(name)}">
                <button type="button" class="applecore_section_head"><i class="fa-solid fa-chevron-right"></i><span>${escapeHtml(name)}</span></button>
                <div class="applecore_section_body"${open ? '' : ' hidden'}>${mods.filter((m) => m.section === name).map((m) => moduleHtml(m, settings)).join('')}</div>
            </div>`;
        }).join('');
        return plain + sections;
    };
    const tabs = root.querySelector('#applecore_tabs');
    const pages = root.querySelector('#applecore_pages');
    tabs.innerHTML = categories.map((c) => `<button type="button" class="applecore_tab" data-category="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join('');
    pages.innerHTML = categories.map((c) => `<div class="applecore_page" data-category="${escapeHtml(c)}">${pageHtml(c)}</div>`).join('');
    pages.addEventListener('click', (e) => {
        const head = e.target.closest('.applecore_section_head');
        if (!head) return;
        const wrap = head.closest('.applecore_section');
        const page = head.closest('.applecore_page');
        const body = wrap?.querySelector('.applecore_section_body');
        if (!wrap || !body) return;
        const open = body.hidden;
        body.hidden = !open;
        wrap.classList.toggle('applecore_section_closed', !open);
        sectionState[`${page.dataset.category}:${wrap.dataset.section}`] = open;
        try { localStorage.setItem('applecore:panelSections', JSON.stringify(sectionState)); } catch { /* ignore */ }
    });

    const show = (category) => {
        tabs.querySelectorAll('.applecore_tab').forEach((t) => t.classList.toggle('applecore_tab_active', t.dataset.category === category));
        pages.querySelectorAll('.applecore_page').forEach((p) => (p.hidden = p.dataset.category !== category));
    };
    tabs.addEventListener('click', (e) => show(e.target.closest('.applecore_tab')?.dataset.category));
    show(categories[0]);

    // 「刷新界面」：TT/iOS 没有刷新页面的入口，更新完扩展只能重启 App——这里直接
    // location.reload() 重载整个酒馆页面，新代码即刻生效。两步确认防误触：
    // 生成中误点刷新会打断流式输出，先武装（文案变「再点一次确认刷新」），
    // 2.5 秒内再点才真刷新，超时自动解除。
    // 「安装配套脚本」：把插件自带的 TA 脚本写进酒馆助手的全局脚本库。
    // 结果写在按钮上（短文案），完整说明走 toastr；装完/更新完要刷新才生效。
    const installBtn = root.querySelector('#applecore_install_script');
    if (installBtn) {
        const label = installBtn.querySelector('span');
        let revertTimer = null;
        const showResult = (text, ms = 3000) => {
            if (label) label.textContent = text;
            if (revertTimer) clearTimeout(revertTimer);
            revertTimer = setTimeout(() => { if (label) label.textContent = '安装配套脚本'; }, ms);
        };
        installBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const r = installCompanionScript();
            try {
                if (r.ok) window.toastr?.success?.(r.message);
                else window.toastr?.warning?.(r.message);
            } catch { /* ignore */ }
            if (r.status === 'installed') showResult('已安装，去刷新界面', 6000);
            else if (r.status === 'updated') showResult('已更新，去刷新界面', 6000);
            else if (r.status === 'latest') showResult('已是最新版');
            else showResult('未检测到酒馆助手', 4000);
        });
    }

    const refreshBtn = root.querySelector('#applecore_refresh_ui');
    if (refreshBtn) {
        const label = refreshBtn.querySelector('span');
        let armTimer = null;
        const disarm = () => {
            refreshBtn.classList.remove('applecore_refresh_armed');
            if (label) label.textContent = '刷新界面';
            if (armTimer) { clearTimeout(armTimer); armTimer = null; }
        };
        refreshBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (refreshBtn.classList.contains('applecore_refresh_armed')) {
                location.reload();
                return;
            }
            refreshBtn.classList.add('applecore_refresh_armed');
            if (label) label.textContent = '再点一次确认刷新';
            armTimer = setTimeout(disarm, 2500);
        });
    }

    // 开关只影响模块是否生效；选项改动即时生效并保存
    root.addEventListener('change', (e) => {
        const input = e.target;
        const wrap = input.closest('.applecore_module');
        const module = modules.find((m) => m.id === wrap?.dataset.module);
        if (!module) return;
        if (input.classList.contains('applecore_module_toggle')) {
            settings.enabled[module.id] = input.checked;
            wrap.classList.toggle('applecore_module_off', !input.checked);
            // 生命周期：关掉 → destroy()，打开 → init(ctx)。css 注入仍由 apply() 负责
            onModuleToggle?.(module, input.checked);
        } else {
            const key = input.name.slice(module.id.length + 1);
            settings.options[module.id] ??= {};
            settings.options[module.id][key] = input.type === 'checkbox' ? input.checked : input.value;
        }
        apply();
    });
}
