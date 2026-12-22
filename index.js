// AppleCore 扩展入口：加载设置 → 生成设置面板 → 按模块开关注入样式 + 启停模块生命周期
import { extension_settings } from '../../../extensions.js';
import { saveSettingsDebounced } from '../../../../script.js';
import { MODULES } from './src/modules/index.js';
import { initPanel } from './src/core/panel.js';

const NAME = 'AppleCore';

// 已启动的模块运行时：id -> { ctx, teardown }
const running = new Map();
let panelRoot = null;

function makeCtx(module) {
    const ctx = {
        // 模块自己的选项对象（面板改动会原地更新这个对象，模块在动作发生时读即可拿到最新值）
        settings: null,
        // 整个 AppleCore 的扩展设置对象（extension_settings.AppleCore，活引用，可往上挂模块自己的持久数据）
        extensionSettings: extension_settings[NAME],
        // 当前模块是否启用（getter，读到的是实时值）
        get enabled() { return !!extension_settings[NAME]?.enabled?.[module.id]; },
        // 设置面板根元素（#applecore_settings），面板建好后才有值
        get root() { return panelRoot; },
        saveSettings: () => saveSettingsDebounced(),
    };
    ctx.settings = extension_settings[NAME].options[module.id];
    return ctx;
}

async function startModule(module) {
    if (running.has(module.id) || typeof module.init !== 'function') return;
    const ctx = makeCtx(module);
    try {
        const returned = await module.init(ctx);
        // init 可以返回一个清理函数；没返回时用模块自己的 destroy()
        const teardown = typeof returned === 'function'
            ? returned
            : (typeof module.destroy === 'function' ? () => module.destroy() : null);
        running.set(module.id, { ctx, teardown });
    } catch (err) {
        console.error(`[AppleCore] 模块 ${module.id} 启动失败`, err);
    }
}

async function stopModule(module) {
    const entry = running.get(module.id);
    if (!entry) return;
    running.delete(module.id);
    try {
        await entry.teardown?.();
    } catch (err) {
        console.error(`[AppleCore] 模块 ${module.id} 停止失败`, err);
    }
}

export async function init() {
    const settings = extension_settings[NAME] ??= { enabled: {}, options: {} };
    for (const module of MODULES) {
        settings.enabled[module.id] ??= module.defaultEnabled !== false;
        settings.options[module.id] ??= {};
        for (const field of module.fields ?? []) settings.options[module.id][field.key] ??= field.default;
    }

    // 所有启用模块的样式合并进一个 <style>，开关切换时整体重写
    const style = document.createElement('style');
    style.id = 'applecore_style';
    document.head.append(style);
    const apply = () => {
        style.textContent = MODULES
            .filter((m) => settings.enabled[m.id] && m.css)
            .map((m) => m.css(settings.options[m.id]))
            .join('\n');
        saveSettingsDebounced();
    };

    await initPanel({
        modules: MODULES,
        settings,
        apply,
        onModuleToggle: (module, enabled) => { enabled ? startModule(module) : stopModule(module); },
    });
    panelRoot = document.getElementById('applecore_settings');
    apply();

    // 面板建好后启动所有已启用且带生命周期的模块
    for (const module of MODULES) {
        if (settings.enabled[module.id]) await startModule(module);
    }
}
