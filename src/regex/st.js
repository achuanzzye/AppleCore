// 正则分组的酒馆 API 访问层：三个作用域（全局 / 预设 / 角色）各自的数据通道都收在这里。
//
// 已核实（ST 源码 public/scripts/extensions/regex/engine.js + st-context.js）：
//   - 执行顺序 = 脚本数组顺序；getScriptsByType / saveScriptsByType 是官方分发入口。
//   - 全局脚本存 extension_settings.regex；预设脚本存预设的 extensions.regex_scripts
//     （PresetManager.read/writePresetExtensionField）；角色脚本存角色卡
//     data.extensions.regex_scripts（writeExtensionField 写回）。
//   - getContext() 暴露 extensionSettings（全量）、saveSettingsDebounced、
//     getPresetManager、writeExtensionField、characters、characterId。
// 全部特性检测、失败返回空/不落盘，绝不抛错——TT 内部结构可能有出入，宁可降级不要白屏。
// 降级含义：某 scope 的数组写不回去时，上层退化为「只改 DOM」，原生 sortable 的
// stop 会按 DOM 顺序重建数组并保存，我们的改动会搭那一次保存一起落盘（原生行为核实过）。

export function getContext() {
    try {
        return window.SillyTavern?.getContext?.() ?? null;
    } catch {
        return null;
    }
}

function saveSettings() {
    try { getContext()?.saveSettingsDebounced?.(); } catch { /* ignore */ }
}

/** 当前预设身份（预设 scope 的分组数据跟着它走）。 */
export function getPresetIdentity() {
    const ctx = getContext();
    const api = typeof ctx?.mainApi === 'string' && ctx.mainApi ? ctx.mainApi : 'openai';
    let name = '';
    try {
        const pm = ctx?.getPresetManager?.();
        if (typeof pm?.getSelectedPresetName === 'function') name = pm.getSelectedPresetName() || '';
    } catch { /* ignore */ }
    if (!name) {
        const select = document.getElementById('settings_preset_openai');
        name = select?.selectedOptions?.[0]?.textContent?.trim() || select?.value || '';
    }
    return { api, name, key: `preset:${api}:${name}` };
}

/** 当前角色身份（角色 scope 的分组键 + 脚本读写都要它）。 */
export function getCharacterIdentity() {
    const ctx = getContext();
    const chid = ctx?.characterId ?? ctx?.this_chid;
    const character = (typeof chid === 'number' && chid >= 0) ? ctx?.characters?.[chid] : null;
    const avatar = character?.avatar || '';
    return { chid: typeof chid === 'number' ? chid : -1, avatar, key: `scoped:${avatar || 'none'}` };
}

function getPresetManager() {
    try {
        return getContext()?.getPresetManager?.() ?? null;
    } catch {
        return null;
    }
}

function readPresetField(path) {
    try {
        const pm = getPresetManager();
        if (typeof pm?.readPresetExtensionField === 'function') {
            return pm.readPresetExtensionField({ path });
        }
    } catch { /* ignore */ }
    return undefined;
}

function writePresetField(path, value) {
    try {
        const pm = getPresetManager();
        if (typeof pm?.writePresetExtensionField === 'function') {
            pm.writePresetExtensionField({ path, value });
            return true;
        }
    } catch { /* ignore */ }
    return false;
}

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

/**
 * 预设切换瞬态检测（2026-12-23 Ziv 实测：切到小冰块后上一个预设的空组
 * 残留在列表底部）。ST 的时序是：下拉框先变成新预设名（identity 立刻是
 * 新的），但 live settings.extensions 还是旧预设的，要等预设应用的异步
 * 流程跑完才换成新预设的 extensions。readPresetExtensionField 读的是
 * settings（旧数据），writePresetExtensionField 却按下拉框的新名字写进
 * 新预设对象——瞬态里加载会把旧分组绑到新身份上，保存更会把旧分组
 * 直接写进新预设。判定方法：settings 里的正则/分组数据与「按名字取的
 * 预设对象」里的不一致 = 还没应用完。拿不到预设对象（TT 内部结构不同）
 * 时返回 true 不拦截，靠 list.js 的重叠守卫兜底。
 */
function presetDataSettled() {
    try {
        const pm = getPresetManager();
        const name = getPresetIdentity().name;
        if (!pm || !name || typeof pm.getCompletionPresetByName !== 'function') return true;
        const byName = pm.getCompletionPresetByName(name);
        if (!byName) return true;
        const settingsExt = readPresetField('');
        if (!settingsExt || typeof settingsExt !== 'object') return true;
        const fingerprint = (ext) => JSON.stringify([
            (Array.isArray(ext?.regex_scripts) ? ext.regex_scripts : []).map(s => s?.id ?? null),
            ext?.applecore?.regexGroups ?? null,
            ext?.baibaiToolkit?.regexGroups ?? null,
        ]);
        return fingerprint(settingsExt) === fingerprint(byName.extensions ?? {});
    } catch {
        return true;
    }
}

// 写入守卫带时间窗：瞬态应用通常远小于 3 秒，窗内拒绝写入防污染；
// 超过 3 秒还不一致更可能是两边数据合法分叉（如柏宝箱只写了 settings
// 一侧），不能永久堵死分组保存，放行并靠 list.js 重叠守卫兜底。
let unsettledSince = 0;
function presetWriteSettled() {
    if (presetDataSettled()) { unsettledSince = 0; return true; }
    const now = Date.now();
    if (!unsettledSince) unsettledSince = now;
    return now - unsettledSince >= 3000;
}

/**
 * 每个 scope 一个 adapter：
 *   getScripts()    → 当前脚本数组（活引用优先；拿不到返回 []）
 *   saveScripts(a)  → 把数组按给定顺序落盘（走 ST 自己的通道）
 *   readMeta()      → { ours, baibai } 原始分组数据（未归一化），ours===undefined 表示「键不存在」
 *   saveMeta(meta)  → 写我们的分组数据
 *   clearBaibai()   → 迁移采纳后清掉柏宝箱的残留（只清分组叶子）
 * ourStore = extension_settings.AppleCore（模块 init 注入的活对象）。
 */
export function makeAdapters(ourStore) {
    const ctxExt = () => getContext()?.extensionSettings ?? null;

    const settingsMeta = {
        // 全局/角色的分组数据存我们自己的扩展设置里，按 scope 键分开
        read(scopeKey) {
            const all = ourStore?.regexGroups;
            return all && typeof all === 'object' ? clone(all[scopeKey]) : undefined;
        },
        write(scopeKey, meta) {
            if (!ourStore) return;
            ourStore.regexGroups ??= {};
            ourStore.regexGroups[scopeKey] = clone(meta);
            saveSettings();
        },
    };

    function baibaiScopeState(scopeKey) {
        const scopes = ctxExt()?.baiBaiToolkit?.regexListGroups?.scopes;
        const raw = scopes && typeof scopes === 'object' ? scopes[scopeKey] : undefined;
        return raw && typeof raw === 'object' ? clone(raw) : undefined;
    }

    return {
        global: {
            identity: () => 'global',
            getScripts() {
                const arr = ctxExt()?.regex;
                return Array.isArray(arr) ? arr : [];
            },
            saveScripts(arr) {
                const ext = ctxExt();
                if (!ext) return false;
                ext.regex = arr;
                saveSettings();
                return true;
            },
            readMeta() {
                return { ours: settingsMeta.read('global'), baibai: baibaiScopeState('global') };
            },
            saveMeta(meta) { settingsMeta.write('global', meta); },
            clearBaibai() { /* settings 里的 scopes 是柏宝箱自家设置，不删别人的数据；认领状态靠我们自己的键存在与否判定 */ },
        },

        preset: {
            identity: () => getPresetIdentity().key,
            // 切换瞬态（身份已是新预设、settings 还是旧数据）时为 false，
            // 上层据此推迟加载/装饰；本层写入也一律拒绝，绝不把旧预设的
            // 分组/标签/遮罩写进新预设（见 presetDataSettled 注释）。
            settled: presetDataSettled,
            getScripts() {
                const arr = readPresetField('regex_scripts');
                return Array.isArray(arr) ? arr : [];
            },
            saveScripts(arr) {
                if (!presetWriteSettled()) return false;
                return writePresetField('regex_scripts', arr);
            },
            readMeta() {
                const ours = readPresetField('applecore.regexGroups');
                if (ours !== undefined && ours !== null) return { ours: clone(ours), baibai: undefined };
                // 预设管理器写不进去时 saveMeta 退到扩展设置按预设身份存，这里要能读回来
                const fromSettings = settingsMeta.read(getPresetIdentity().key);
                if (fromSettings !== undefined && fromSettings !== null) return { ours: fromSettings, baibai: undefined };
                // 预设里没有我们的键：先看预设里的柏宝箱副本，再看柏宝箱 settings 里按预设名存的那份
                const inPreset = readPresetField('baibaiToolkit.regexGroups');
                if (inPreset && typeof inPreset === 'object') return { ours: undefined, baibai: clone(inPreset) };
                return { ours: undefined, baibai: baibaiScopeState(getPresetIdentity().key) };
            },
            saveMeta(meta) {
                if (!presetWriteSettled()) return; // 瞬态拒绝写入，也不退 settings 兜底（那会按新身份存旧数据）
                if (!writePresetField('applecore.regexGroups', clone(meta))) {
                    // 预设管理器够不到：退到扩展设置按预设身份存（不随预设导出，但功能不中断）
                    settingsMeta.write(getPresetIdentity().key, meta);
                }
            },
            clearBaibai() {
                if (!presetWriteSettled()) return; // 瞬态里 getSelectedPreset 还是旧预设，别误删它的柏宝箱数据
                // 只删预设里 baibaiToolkit.regexGroups 这一个叶子，其他键不动；
                // writePresetExtensionField 只能写不能删，删除靠直接改预设活对象——拿不到就跳过，
                // 反正我们的键一旦写下，readMeta 永远先认我们的，残留不会再被采纳。
                try {
                    const pm = getPresetManager();
                    const preset = pm?.getSelectedPreset?.() ?? pm?.preset ?? null;
                    const toolkit = preset?.extensions?.baibaiToolkit;
                    if (toolkit && typeof toolkit === 'object' && 'regexGroups' in toolkit) delete toolkit.regexGroups;
                } catch { /* ignore */ }
            },
        },

        scoped: {
            identity: () => getCharacterIdentity().key,
            getScripts() {
                const { chid } = getCharacterIdentity();
                const arr = getContext()?.characters?.[chid]?.data?.extensions?.regex_scripts;
                return Array.isArray(arr) ? arr : [];
            },
            saveScripts(arr) {
                const { chid } = getCharacterIdentity();
                if (chid < 0) return false;
                try {
                    const fn = getContext()?.writeExtensionField;
                    if (typeof fn === 'function') { fn(chid, 'regex_scripts', arr); return true; }
                } catch { /* ignore */ }
                return false;
            },
            readMeta() {
                const { avatar } = getCharacterIdentity();
                const scoped = ourStore?.regexGroups?.scoped;
                return {
                    ours: avatar && scoped && typeof scoped === 'object' ? clone(scoped[avatar]) : undefined,
                    baibai: avatar ? baibaiScopeState(`scoped:${avatar}`) : undefined,
                };
            },
            saveMeta(meta) {
                const { avatar } = getCharacterIdentity();
                if (!ourStore || !avatar) return;
                ourStore.regexGroups ??= {};
                ourStore.regexGroups.scoped ??= {};
                ourStore.regexGroups.scoped[avatar] = clone(meta);
                saveSettings();
            },
            clearBaibai() { /* 同 global：不删柏宝箱 settings */ },
        },
    };
}
