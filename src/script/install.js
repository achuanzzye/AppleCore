// 「安装配套脚本」：把插件自带的 Tavern Assistant 脚本写进酒馆助手的全局脚本库，
// 让用户不用再手动导入 script/AppleCore.json。
//
// 酒馆助手的脚本存在 extension_settings.tavern_helper.script.scripts（数组，
// 每条是 {type:'script', enabled, name, id, content, info, button, data, export_with}）。
// 注意：这里只改这个数组，不动 tavern_helper 的其他数据；写完立刻 saveSettingsDebounced。
// 酒馆助手自己的 store 是启动时从 extensionSettings 读的，所以装完必须刷新页面
// （面板的「刷新界面」）它才会加载新脚本——这也是按钮文案提醒刷新的原因。
import { SCRIPT_CONTENT, SCRIPT_ID, SCRIPT_INFO, SCRIPT_NAME } from './content.js';

const CONTENT_MARKER = '// 界面整理 · by Zzye';

function getContext() {
    try {
        return window.SillyTavern?.getContext?.() ?? null;
    } catch {
        return null;
    }
}

function findExisting(scripts) {
    return scripts.find((s) => s && (
        s.id === SCRIPT_ID
        || s.name === SCRIPT_NAME
        || (typeof s.content === 'string' && s.content.includes(CONTENT_MARKER))
    )) ?? null;
}

function newScriptEntry() {
    // 字段按酒馆助手的 Script schema 配齐，缺字段会让它整份设置解析失败，别省。
    return {
        type: 'script',
        enabled: true,
        name: SCRIPT_NAME,
        id: SCRIPT_ID,
        content: SCRIPT_CONTENT,
        info: SCRIPT_INFO,
        button: { enabled: true, buttons: [] },
        data: {},
        export_with: { data: true, button: true },
    };
}

/**
 * @returns {{ok: boolean, status: 'installed'|'updated'|'latest'|'no-ta'|'error', message: string}}
 */
export function installCompanionScript() {
    const ctx = getContext();
    const scripts = ctx?.extensionSettings?.tavern_helper?.script?.scripts;
    if (!Array.isArray(scripts)) {
        return { ok: false, status: 'no-ta', message: '没检测到酒馆助手，请先安装并启用酒馆助手（Tavern Assistant），再点安装' };
    }
    try {
        const existing = findExisting(scripts);
        if (existing) {
            if (existing.content === SCRIPT_CONTENT) {
                return { ok: true, status: 'latest', message: '配套脚本已是最新版，不用重复安装' };
            }
            existing.content = SCRIPT_CONTENT;
            existing.info = SCRIPT_INFO;
            ctx.saveSettingsDebounced?.();
            return { ok: true, status: 'updated', message: '配套脚本已更新到最新版，点「刷新界面」后生效' };
        }
        scripts.push(newScriptEntry());
        ctx.saveSettingsDebounced?.();
        return { ok: true, status: 'installed', message: '配套脚本已安装，点「刷新界面」后生效' };
    } catch {
        return { ok: false, status: 'error', message: '安装失败，请刷新页面后重试' };
    }
}
