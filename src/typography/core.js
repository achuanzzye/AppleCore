// 字体排版：纯逻辑层（方案默认值 / 方案解析 / CSS 生成 / 内置字体表）。
// 不碰 DOM，node 可直接测（tools/typography-test/test.mjs）。
// 功能取舍照用户 2026-12-20 定稿：不要字号、不要收藏、不要文字渐变、
// 引用装饰只管引号文字（不管 markdown > 引用块）。
// 方案是一套（2026-12-22 用户定稿）：字体/排版/装饰等共享字段在方案顶层，
// 日间/夜间只各存一套颜色（正文色/引用色/装饰色/引用底色），别的都不影响。

export const DECORATIONS = [
    { id: 'none', label: '无' },
    { id: 'dashed', label: '细虚线' },
    { id: 'annotation', label: '复古书页批注' },
    { id: 'tape', label: '撕纸胶带' },
    { id: 'pencil', label: '铅笔划线' },
    { id: 'watercolor', label: '水彩笔刷' },
    { id: 'inkfade', label: '渐淡墨带' },
    { id: 'highlighter', label: '半高荧光笔' },
    { id: 'doublefade', label: '两端渐隐线' },
];

// 内置字体走本仓库 fonts/ 的 woff2（jsDelivr CDN，CORS 友好）。
// 无尽夏 / 3号0807 已在 dev 分支 fonts/（2026-12-22 核对）；
// Y式筆書CL / 水木明体 原仓库只有 release 资产（无 CORS 头，浏览器加载不了），
// 已转 woff2 待上传到同一文件夹。main 优先、dev 兜底（dev 测试期 main 还没有）。
const cdn = (file) => [
    `https://cdn.jsdelivr.net/gh/achuanzzye/AppleCore@dev/fonts/${file}`,
    `https://cdn.jsdelivr.net/gh/achuanzzye/AppleCore@main/fonts/${file}`,
];
export const BUILTIN_FONTS = [
    { id: 'builtin:wujinxia', name: '无尽夏', family: 'AppleCore Wujinxia', urls: cdn('wujinxia.woff2') },
    { id: 'builtin:chuan3', name: '3号0807', family: 'AppleCore Chuan3', urls: cdn('chuan3.woff2') },
    { id: 'builtin:yshipen', name: 'Y式筆書', family: 'AppleCore YshiPen', urls: cdn('yshipen-cl.woff2') },
    { id: 'builtin:mizuki', name: '水木明体', family: 'AppleCore MizukiMing', urls: cdn('mizuki-ming.woff2') },
];

let seq = 0;
export function newId(prefix) {
    seq += 1;
    return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}`;
}

/** 链接字体 URL 校验：只收 http(s)。 */
export function isHttpUrl(text) {
    try {
        const u = new URL(String(text ?? '').trim());
        return u.protocol === 'http:' || u.protocol === 'https:';
    } catch { return false; }
}

/** 从字体链接猜名字：取文件名去扩展名，猜不到回退「链接字体」。 */
export function fontNameFromUrl(text) {
    try {
        const file = new URL(String(text ?? '').trim()).pathname.split('/').filter(Boolean).pop() ?? '';
        const name = decodeURIComponent(file).replace(/\.(ttf|otf|woff2?)$/i, '').trim();
        return name || '链接字体';
    } catch { return '链接字体'; }
}

/** 日夜各自保存的颜色字段（其余字段日夜共享）。 */
export const COLOR_KEYS = ['colorMode', 'color', 'quoteColorMode', 'quoteColor', 'decorLine', 'decorFill'];

export function defaultColors() {
    return {
        colorMode: 'theme',    // theme | custom
        color: '#8a6d3b',
        quoteColorMode: 'theme',
        quoteColor: '#b3543f',
        decorLine: '#748c80',
        decorFill: '#849e90',
    };
}

/** 日夜共享字段：字体/排版/装饰形状与调整（装饰颜色在 COLOR_KEYS 里）。 */
export function defaultShared() {
    return {
        uiFontId: '',          // 界面字体，'' = 跟随主题
        fontId: '',            // 正文字体，'' = 跟随界面；builtin:* / imported:* / url:*
        quoteFontId: '',       // 引用字体，'' = 与正文相同
        regexFontFirst: false, // 开：正则自带字体（内联 font-family）不被全局字体盖掉
        lineHeight: 1.6,
        paraSpacing: 0.7,      // em
        indent: 2,             // em，首行缩进（原配套脚本的 2em 归这里管）
        letterSpacing: 0.04,   // em
        decoration: 'none',
        // 引用装饰调整（照 PuppyType initialDecor）：粗细/不透明度/底色不透明度/间距留白
        decorThickness: 1,     // px，0.5-4
        decorAlpha: 32,        // %，0-100
        decorTint: 0,          // %，0-100
        decorGap: 0,           // px，0-8（线条距文字/底纹下移）
        decorPadY: 0,          // px，0-10（上下留白，frame 类装饰）
        decorPadX: 0,          // px，0-12（左右留白，frame 类装饰）
    };
}

/** 一套方案 = 共享字段 + 日间颜色 + 夜间颜色，一起保存。 */
export function defaultScheme(name = '默认方案') {
    return { id: newId('scheme'), name, ...defaultShared(), day: defaultColors(), night: defaultColors() };
}

export function defaultSettings() {
    const scheme = defaultScheme();
    return {
        schemes: [scheme],
        currentSchemeId: scheme.id,
        dayNightMode: 'system', // system | day | night
        importedFonts: [],      // [{id, name}] 文件本体在 IndexedDB；链接字体 [{id:'url:*', name, url}] 只存地址
    };
}

const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj && k in obj).map((k) => [k, obj[k]]));
const SHARED_KEYS = Object.keys(defaultShared());

function normalizeShared(raw) {
    const v = { ...defaultShared(), ...pick(raw, SHARED_KEYS) };
    v.regexFontFirst = v.regexFontFirst === true;
    for (const k of ['uiFontId', 'fontId', 'quoteFontId']) if (typeof v[k] !== 'string') v[k] = '';
    v.decorThickness = clampNum(v.decorThickness, 0.5, 4, 1);
    v.decorAlpha = clampNum(v.decorAlpha, 0, 100, 32);
    v.decorTint = clampNum(v.decorTint, 0, 100, 0);
    v.decorGap = clampNum(v.decorGap, 0, 8, 0);
    v.decorPadY = clampNum(v.decorPadY, 0, 10, 0);
    v.decorPadX = clampNum(v.decorPadX, 0, 12, 0);
    return v;
}

function normalizeColors(raw) {
    const v = { ...defaultColors(), ...pick(raw, COLOR_KEYS) };
    if (!/^#[0-9a-fA-F]{6}$/.test(String(v.decorLine ?? ''))) v.decorLine = '#748c80';
    if (!/^#[0-9a-fA-F]{6}$/.test(String(v.decorFill ?? ''))) v.decorFill = '#849e90';
    return v;
}

const isSet = (sc) => sc && typeof sc === 'object'
    && ((sc.day && typeof sc.day === 'object') || (sc.night && typeof sc.night === 'object'));

/** 归一化一套方案，兼容两种旧形状：
 * 新形状：共享字段在顶层、day/night 只有颜色；
 * variant 形状（短暂存在过）：day/night 各是全字段 variant、顶层无共享字段
 *   -> 共享字段取 day 的，颜色各取各的。 */
function normalizeScheme(sc) {
    const day = (sc.day && typeof sc.day === 'object') ? sc.day : sc.night;
    const night = (sc.night && typeof sc.night === 'object') ? sc.night : sc.day;
    const sharedRaw = { ...pick(day, SHARED_KEYS), ...pick(sc, SHARED_KEYS) };
    return {
        id: sc.id || newId('scheme'),
        name: sc.name || '方案',
        ...normalizeShared(sharedRaw),
        day: normalizeColors(day),
        night: normalizeColors(night),
    };
}

/** 旧扁平方案（全字段）拆成共享 + 颜色。 */
const splitFlat = (raw) => ({
    shared: normalizeShared(raw),
    colors: normalizeColors(raw),
});

/**
 * 补齐缺失字段（旧数据/导入备份都过一遍）。
 * 迁移：(a) variant 形状见 normalizeScheme；
 * (b) 更旧的扁平形状：日间/夜间各存一个方案（daySchemeId/nightSchemeId），
 * 两者不同且都存在 -> 合并成一套（共享取日间方案、颜色各取各的），
 * current 指向合并套；其余扁平方案各自成套（日夜颜色相同）。
 */
export function normalizeSettings(raw) {
    const base = defaultSettings();
    if (!raw || typeof raw !== 'object') return base;
    const s = { ...base, ...raw };
    delete s.daySchemeId; delete s.nightSchemeId;
    delete s.followTheme; delete s.themeBindings;
    if (!Array.isArray(s.schemes) || !s.schemes.length) s.schemes = base.schemes;

    const sets = s.schemes.filter(isSet).map(normalizeScheme);
    const flat = s.schemes.filter((sc) => !isSet(sc)).map((sc) => ({
        id: sc?.id || newId('scheme'), name: sc?.name || '方案', ...splitFlat(sc),
    }));
    const migrated = [];
    if (flat.length) {
        const dayOld = flat.find((f) => f.id === raw.daySchemeId);
        const nightOld = flat.find((f) => f.id === raw.nightSchemeId);
        if (dayOld && nightOld && dayOld.id !== nightOld.id) {
            const name = (dayOld.name === '日间方案' && nightOld.name === '夜间方案')
                ? '默认方案' : dayOld.name;
            migrated.push({ id: dayOld.id, name, ...dayOld.shared, day: dayOld.colors, night: nightOld.colors });
            for (const f of flat) {
                if (f.id === dayOld.id || f.id === nightOld.id) continue;
                migrated.push({ id: f.id, name: f.name, ...f.shared, day: f.colors, night: { ...f.colors } });
            }
            s.currentSchemeId = dayOld.id;
        } else {
            for (const f of flat) {
                migrated.push({ id: f.id, name: f.name, ...f.shared, day: f.colors, night: { ...f.colors } });
            }
        }
    }
    s.schemes = [...migrated, ...sets];
    if (!s.schemes.length) s.schemes = base.schemes;
    const ids = new Set(s.schemes.map((sc) => sc.id));
    if (!ids.has(s.currentSchemeId)) s.currentSchemeId = s.schemes[0].id;
    if (!['system', 'day', 'night'].includes(s.dayNightMode)) s.dayNightMode = 'system';
    if (!Array.isArray(s.importedFonts)) s.importedFonts = [];
    // 导入字体元数据归一化：只留 id/name，链接字体额外留合法 http(s) url
    s.importedFonts = s.importedFonts
        .filter((f) => f && typeof f === 'object' && typeof f.id === 'string' && f.id)
        .map((f) => {
            const entry = { id: f.id, name: typeof f.name === 'string' && f.name ? f.name : '字体' };
            if (typeof f.url === 'string' && isHttpUrl(f.url)) entry.url = f.url.trim();
            return entry;
        })
        .filter((f) => !f.id.startsWith('url:') || f.url);
    return s;
}

export function schemeById(settings, id) {
    return settings.schemes.find((sc) => sc.id === id) ?? settings.schemes[0];
}

/**
 * 当前生效方案：共享字段 + 当前日夜的颜色集，摊平成一个对象供 CSS/预览/面板直接用。
 * 附带套的 id/name 与 variant:'day'|'night'。
 */
export function resolveScheme(settings, { systemDark = false } = {}) {
    const { day, night, ...shared } = schemeById(settings, settings.currentSchemeId);
    const which = settings.dayNightMode === 'day' ? 'day'
        : settings.dayNightMode === 'night' ? 'night'
        : (systemDark ? 'night' : 'day');
    return { ...shared, ...(which === 'day' ? day : night), variant: which };
}

/** 引用是否需要单独包裹样式（装饰/引用字体/引用色任一与正文不同）。 */
export function quoteNeedsWrap(scheme) {
    return scheme.decoration !== 'none'
        || !!scheme.quoteFontId
        || scheme.quoteColorMode === 'custom';
}

const clampNum = (v, min, max, fallback) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const safeColor = (v, fallback) => (/^#[0-9a-fA-F]{3,8}$/.test(String(v ?? '')) ? String(v) : fallback);

/** 装饰间距模式（照 PuppyType spacingMode）：决定显示哪组调整滑杆。
 * frame=上下/左右留白（tape/annotation）；wash=底纹下移（watercolor/inkfade/highlighter）；
 * line=线条距文字（dashed/pencil/doublefade）；none=无。 */
export function decorSpacingMode(id) {
    if (['tape', 'annotation'].includes(id)) return 'frame';
    if (id === 'none') return 'none';
    if (['highlighter', 'inkfade', 'watercolor'].includes(id)) return 'wash';
    return 'line';
}

/** 装饰 CSS（作用于 .applecore-quote）。视觉与调整语义照 PuppyType decorate()/fineDecor()：
 * opts = scheme 的 decor* 字段（装饰色/底色/粗细/不透明度/底色不透明度/间距留白）。 */
export function decorationCss(id, opts = {}) {
    const body = decorationBody(id, opts);
    if (!body) return '';
    // 照 PuppyType decorate()：先重置 background/border/shadow/text-decoration，
    // 再逐条 !important，主题给 q/.quote 的样式才漏不进来。
    const reset = 'background-color: transparent; background-image: none; text-decoration-line: none; border: 0; box-shadow: none; box-decoration-break: clone; -webkit-box-decoration-break: clone;';
    return `${reset} ${body}`.split(';').map((d) => d.trim()).filter(Boolean)
        .map((d) => `${d.replace(/\s*!important$/, '')} !important;`).join(' ');
}

function decorationBody(id, opts) {
    const hex = /^#[0-9a-fA-F]{6}$/.test(String(opts.decorLine ?? '')) ? opts.decorLine : '#748c80';
    const fill = /^#[0-9a-fA-F]{6}$/.test(String(opts.decorFill ?? '')) ? opts.decorFill : '#849e90';
    const rawThickness = clampNum(opts.decorThickness, 0.5, 4, 1);
    // 粗细变化放大：1 以下照旧，1 以上每档 ×3，不然拉满也看不出差别
    const thickness = rawThickness <= 1 ? rawThickness : 1 + (rawThickness - 1) * 3;
    const alpha = clampNum(opts.decorAlpha, 0, 100, 32);
    const tintPct = clampNum(opts.decorTint, 0, 100, 0);
    const gap = clampNum(opts.decorGap, 0, 8, 0);
    const padY = clampNum(opts.decorPadY, 0, 10, 0);
    const padX = clampNum(opts.decorPadX, 0, 12, 0);
    const t = `${thickness}px`;
    const rgba = (h, pct) => `rgba(${[1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)).join(',')},${pct / 100})`;
    const ink = rgba(hex, alpha);
    const softInk = rgba(hex, alpha * 0.48);
    const tint = rgba(fill, tintPct);
    const layers = [];
    const strip = (image, height) => layers.push(`${image} left bottom / 100% ${height} no-repeat`);
    const svg = (w, h, body) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><g fill="none" stroke="${hex}" opacity="${alpha / 100}" stroke-width="${thickness}" stroke-linecap="round">${body}</g></svg>`)}")`;
    const props = [];
    let paddingInline = '';
    switch (id) {
        case 'dashed':
            props.push('text-decoration-line: underline', 'text-decoration-style: dashed',
                `text-decoration-color: ${ink}`, `text-decoration-thickness: ${t}`,
                `text-underline-offset: ${gap ? `calc(.18em + ${gap}px)` : '.18em'}`,
                'text-decoration-skip-ink: auto');
            break;
        case 'annotation':
            props.push(`border-inline-start: ${t} double ${ink}`,
                `box-shadow: inset 0 -1px ${softInk}, inset 0 1px ${softInk}, inset 4px 0 ${softInk}`);
            paddingInline = '.38em';
            strip(`linear-gradient(90deg, ${softInk}, transparent)`, '100%');
            break;
        case 'tape':
            strip(svg(180, 32, `<path fill="${hex}" opacity=".48" stroke="none" d="M1 3L180 0L176 6L180 11L176 16L180 23L177 27L180 30L0 32L3 27L0 23L4 19L1 14L3 9Z"/><path opacity=".4" stroke-dasharray="3 3" d="M6 28L173 26"/>`), '100%');
            paddingInline = '.25em';
            break;
        case 'pencil': {
            const h = 7;
            props.push(`border-image-source: ${svg(80, h + 1, '<g transform="translate(0 1)"><path d="M0 4L22 3L41 4L60 2.7L80 4"/><path opacity=".5" stroke-width=".7" d="M7 5L32 4M36 3L62 1M55 5L75 4"/></g>')}`,
                `border-image-slice: 0 0 ${h} 0`, `border-image-width: 0 0 ${h}px 0`,
                `border-image-outset: 0 0 ${gap}px 0`, 'border-image-repeat: round',
                `border-bottom: ${h}px solid transparent`);
            break;
        }
        case 'watercolor':
            strip(svg(240, 24, `<path fill="${hex}" opacity=".36" stroke="none" d="M1 8Q24 2 62 6T161 5L235 3L230 8L240 10L232 19Q190 15 132 21L5 20L12 17L0 14Z"/><path opacity=".44" d="M9 15Q81 8 231 12M28 19Q130 15 212 17"/>`), `calc(.64em + ${t})`);
            break;
        case 'inkfade':
            strip(`linear-gradient(0deg, ${ink}, transparent 95%)`, `calc(.2em + ${thickness * 5}px)`);
            break;
        case 'highlighter':
            strip(`linear-gradient(${rgba(hex, alpha * 0.55)}, ${rgba(hex, alpha * 0.55)})`, `calc(.1em + ${thickness * 4}px)`);
            break;
        case 'doublefade':
            props.push(`border-image-source: linear-gradient(90deg, transparent, ${ink} 24% 76%, transparent)`,
                `border-image-slice: 0 0 ${thickness} 0`, `border-image-width: 0 0 ${t} 0`,
                `border-image-outset: 0 0 ${gap}px 0`, `border-bottom: ${t} solid transparent`);
            break;
        default:
            return '';
    }
    // 间距/留白（照 decorate() 尾部 spacingMode 处理）
    const mode = decorSpacingMode(id);
    if (mode === 'frame') {
        if (padX) paddingInline = `calc(${paddingInline || '0em'} + ${padX}px)`;
        if (padY) props.push(`padding-block: ${padY}px`, `line-height: calc(1lh + ${padY * 2}px)`);
    } else if (gap && mode === 'wash') {
        props.push(`padding-bottom: ${gap}px`);
    }
    if (tintPct > 0) {
        // 底色圆角：box-decoration-break: clone 已在 reset 里，换行每段各自圆角
        props.push('border-radius: .35em');
        if (!paddingInline) paddingInline = '.15em';
    }
    if (paddingInline) props.push(`padding-inline: ${paddingInline}`);
    // 底色层：有图层时垫在最下面，没有图层时作 background-color（照 decorate()）
    if (layers.length) props.push(`background: ${layers.join(', ')}, ${tint}`);
    else props.push(`background-color: ${tint}`);
    return props.join('; ') + ';';
}

/**
 * 生成注入 CSS。familyOf(fontId) -> font-family 名或 ''（跟随主题/未加载）。
 * 引擎照 PuppyType createTypography/css() 扒过来（面板与功能取舍仍是我们的）：
 * - 特异性 hack：选择器尾巴挂 :not(#ac1#ac2#ac3#ac4#ac5#ac6#ac7)，七个 ID 的分量，
 *   主题写在 p/span 上的 font-family !important 也压得过（之前只罩容器、
 *   特异性输给主题，是「只有预览生效、聊天不生效」的原因）；
 * - 全局字体走 :root 后代（图标字体除外）+ :root 上 --mainFontFamily 等变量，
 *   走变量的主题也跟着换；聊天正文再单独罩一层容器+后代；
 * - 作用域含思维链 .mes_reasoning*；引用罩 q（酒馆原生把引号转成 q）
 *   和我们包的 .applecore-quote（「」『』《》酒馆不转，靠 quotes.js 包）；
 * - 颜色照 inkRules：正文色跳过嵌套引用/斜体/粗体，带 -webkit-text-fill-color；
 * - 排版照 readingRules/extraCss：行高罩容器+p，段距 p+p，缩进罩 p 且豁免引用块/列表/代码。
 * 不设字号（用户定稿不要），不管 markdown blockquote 的装饰。
 */
const RANK = ':not(#ac1#ac2#ac3#ac4#ac5#ac6#ac7)';
const ICONS = ':is(.fa,.fas,.far,.fal,.fab,.fad,.fat,.fass,[class^="fa-"],[class*=" fa-"],[class*="material-icons"],[class*="material-symbols"],[class*="material-symbol"],.bi,.glyphicon,.iconfont,svg,svg *,math,math *)';
const TEXT = `:not(${ICONS})`;
const MESSAGE_BOX = ':is(.mes_text,.mes_reasoning,.mes_reasoning_content,.reasoning-content,[data-role="reasoning-content"])';
const FALLBACK = '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", system-ui, sans-serif';

export function buildCss(scheme, familyOf) {
    const uiFont = familyOf(scheme.uiFontId);
    const font = familyOf(scheme.fontId);
    const quoteFont = familyOf(scheme.quoteFontId);
    const lineHeight = clampNum(scheme.lineHeight, 1.1, 2.6, 1.7);
    const para = clampNum(scheme.paraSpacing, 0, 2, 0.6);
    const indent = clampNum(scheme.indent, 0, 4, 2);
    const spacing = clampNum(scheme.letterSpacing, -0.05, 0.3, 0);
    const bodyColor = scheme.colorMode === 'custom' ? safeColor(scheme.color, '') : '';
    const quoteColor = scheme.quoteColorMode === 'custom'
        ? safeColor(scheme.quoteColor, '')
        : 'var(--SmartThemeQuoteColor, inherit)';
    const uiStack = uiFont ? `"${uiFont}", ${FALLBACK}` : '';
    const stack = font ? `"${font}", ${FALLBACK}` : '';
    const quoteStack = quoteFont ? `"${quoteFont}", ${stack || uiStack || FALLBACK}` : '';
    const rules = [];
    const add = (selector, body) => { if (body) rules.push(`${selector} { ${body} }`); };

    // 正则字体优先：带内联 font-family 的元素（正则 HTML 块自带字体）及其后代
    // 不被全局/聊天字体盖掉。只能识别内联样式，<style> 类规则识别不了。
    const ownFont = scheme.regexFontFirst
        ? ':not([style*="font-family" i]):not([style*="font-family" i] *)' : '';
    // CSS 变量跟界面字体，没设界面就跟正文（旧行为）
    const varStack = uiStack || stack;
    if (varStack) {
        const vars = ['--mainFontFamily', '--font-main', '--font-code', '--font-number', '--font-label']
            .map((key) => `${key}: ${varStack} !important;`).join(' ');
        add(':root', vars);
    }
    if (uiFont) {
        // 界面字体：:root 后代逐元素（图标除外），只排除正文/思维链与面板预览——
        // 聊天正文归正文字体，预览是正文样式，改界面字体不影响它。
        add(`:root ${RANK}${TEXT}${ownFont}:not(.mes_text):not(.mes_text *):not(.mes_reasoning):not(.mes_reasoning *):not(.mes_reasoning_content):not(.mes_reasoning_content *):not(.applecore_typo_preview):not(.applecore_typo_preview *)`, `font-family: ${uiStack} !important;`);
    }
    if (font) {
        // 正文字体：聊天正文/思维链容器 + 后代（主题皮肤常把字体写在行/p/span 上）
        const body = `#chat .mes ${MESSAGE_BOX}`;
        // 照 PuppyType：设了引用字体时正文规则排除 q/.applecore-quote，引用规则才赢得了
        const skipQuote = quoteFont ? ':not(:where(q, q *, .applecore-quote, .applecore-quote *))' : '';
        add(`${body}${RANK}${TEXT}${ownFont}, ${body} ${RANK}${TEXT}${ownFont}${skipQuote}`, `font-family: ${stack} !important;`);
    }

    // 排版（readingRules）：行高罩容器与 p；段距用 p+p 相邻边距；字距罩容器与 p
    const scope = `:is(.mes_text,.mes_reasoning_content,.reasoning-content,[data-role="reasoning-content"])`;
    add(`:where(${scope}, ${scope} p)${RANK}`, `line-height: ${lineHeight} !important;`);
    add(`:where(${scope} p:has(+ p))${RANK}`, 'margin-block-end: 0 !important;');
    add(`:where(${scope} p + p)${RANK}`, `margin-block-start: ${para}em !important;`);
    if (spacing) add(`:where(${scope})${RANK}, :where(${scope} p)${RANK}`, `letter-spacing: ${spacing}em !important;`);
    // 首行缩进：照原配套脚本语义，只罩 .mes_text 的 p 与无类无 id 的直属 div，
    // 豁免表照脚本（pre/code/blockquote/table/表单/summary/状态类块）且连内部段落一起豁免
    add(`:where(#chat .mes_text p, #chat .mes_text > div:not([class]):not([id]))${RANK}`,
        `text-indent: ${indent}em !important;`);
    const noIndent = 'pre, code, blockquote, table, button, input, textarea, summary, details, [class*="ytg"], [class*="status"]';
    add(`:where(#chat .mes_text :is(${noIndent}), #chat .mes_text :is(${noIndent}) *)${RANK}`,
        'text-indent: 0 !important;');
    // 换行：中文标点严格避头尾（line-break: strict），英文单词断行加连字符（hyphens: auto）
    add(`:where(#chat .mes_text)${RANK}`,
        'line-break: strict !important; hyphens: auto !important; -webkit-hyphens: auto !important; overflow-wrap: break-word !important;');

    // 正文色（inkRules body）：跳过嵌套引用/斜体/粗体，带 text-fill 压主题渐变字
    if (bodyColor) {
        const nested = ':is(q,blockquote,.quote,.applecore-quote,em,i,.italic,.italics,b,strong,[style*="font-style" i])';
        const anchor = ':where(.mes_text)';
        add(`${anchor}${RANK}${TEXT}, ${anchor} ${RANK}${TEXT}:not(:where(${nested}, ${nested} *))`,
            `color: ${bodyColor} !important; -webkit-text-fill-color: currentColor !important;`);
    }

    // 引用（quoteRules + decorate）：q 与 .applecore-quote，字体/颜色/装饰
    // blockquote 不在内（用户定稿：装饰不管 markdown 引用块）
    const quoteSel = `#chat .mes :where(${MESSAGE_BOX} :is(q, .applecore-quote))${RANK}`;
    if (quoteStack) {
        add(`${quoteSel}${TEXT}${ownFont}, ${quoteSel} ${TEXT}${ownFont}`, `font-family: ${quoteStack} !important;`);
    }
    add(`${quoteSel}${TEXT}, ${quoteSel} ${TEXT}`,
        `color: ${quoteColor} !important; -webkit-text-fill-color: currentColor !important; --ac-quote-ink: ${quoteColor};`);
    const decor = decorationCss(scheme.decoration, scheme);
    if (decor) add(quoteSel, decor);

    // 面板预览块（预览走内联样式为主，这里补引用装饰与段落）
    add('.applecore_typo_preview p', `margin-bottom: ${para}em; text-indent: ${indent}em;`);
    add('.applecore_typo_preview blockquote', 'text-indent: 0;');
    if (decor) add('.applecore_typo_preview .applecore-quote', decor);

    return rules.join('\n');
}

/** 备份导出对象（不含导入字体文件本体）。 */
export function exportBackup(settings) {
    return {
        app: 'AppleCore',
        kind: 'typography-backup',
        version: 3, // v3: 日夜只存颜色、其余共享；v1/v2 旧备份导入时自动迁移
        exportedAt: new Date().toISOString(),
        typography: JSON.parse(JSON.stringify(settings)),
    };
}

/** 解析备份文本 -> settings 或 null。 */
export function parseBackup(text) {
    try {
        const data = JSON.parse(text);
        const raw = data?.kind === 'typography-backup' ? data.typography : data;
        if (!raw || typeof raw !== 'object' || !Array.isArray(raw.schemes)) return null;
        return normalizeSettings(raw);
    } catch {
        return null;
    }
}
