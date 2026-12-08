// 设置面板：扩展页里的「AppleCore」抽屉，顶部导航栏按分类切换，每个功能一行开关 + 若干选项
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function fieldHtml(module, field, value) {
    const name = `${module.id}.${field.key}`;
    const label = `<span>${escapeHtml(field.label)}</span>`;
    if (field.type === 'text') {
        const placeholder = field.placeholder ? ` placeholder="${escapeHtml(field.placeholder)}"` : '';
        return `<label class="applecore_text_field">${label}<input class="text_pole" type="text" name="${name}" value="${escapeHtml(value)}"${placeholder}></label>`;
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

    const categories = [...new Set(modules.map((m) => m.category))];
    const tabs = root.querySelector('#applecore_tabs');
    const pages = root.querySelector('#applecore_pages');
    tabs.innerHTML = categories.map((c) => `<button type="button" class="applecore_tab" data-category="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join('');
    pages.innerHTML = categories.map((c) => `<div class="applecore_page" data-category="${escapeHtml(c)}">${modules.filter((m) => m.category === c).map((m) => moduleHtml(m, settings)).join('')}</div>`).join('');

    const show = (category) => {
        tabs.querySelectorAll('.applecore_tab').forEach((t) => t.classList.toggle('applecore_tab_active', t.dataset.category === category));
        pages.querySelectorAll('.applecore_page').forEach((p) => (p.hidden = p.dataset.category !== category));
    };
    tabs.addEventListener('click', (e) => show(e.target.closest('.applecore_tab')?.dataset.category));
    show(categories[0]);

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
