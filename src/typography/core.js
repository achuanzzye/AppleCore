// 字体排版：纯逻辑层（方案默认值 / 方案解析 / CSS 生成 / 内置字体表）。
// 不碰 DOM，node 可直接测（tools/typography-test/test.mjs）。
// 功能取舍照用户 2026-12-20 定稿：不要字号、不要收藏、不要文字渐变、
// 引用装饰只管引号文字（不管 markdown > 引用块）、方案跟随主题不跟随角色。

export const DECORATIONS = [
    { id: 'none', label: '无' },
    { id: 'dashed', label: '细虚线' },
    { id: 'annotation', label: '复古书页批注' },
    { id: 'tape', label: '撕纸胶带' },
    { id: 'pencil', label: '铅笔划线' },
    { id: 'watercolor', label: '水彩笔刷' },
    { id: 'inkfade', label: '渐淡墨带' },
    { id: 'highlighter', label: '半高荧光笔' },
    { id: 'doublefade', label: '两段渐隐线' },
];

// 内置字体走本仓库 fonts/ 的 woff2（jsDelivr CDN，CORS 友好）。
// 无尽夏 / 3号0807 已在 dev 分支 fonts/（2026-12-22 核对）；
// Y式筆書CL / 水木明体 原仓库只有 release 资产（无 CORS 头，浏览器加载不了），
// 已转 woff2 待上传到同一文件夹。main 优先、dev 兜底（dev 测试期 main 还没有）。
const cdn = (file) => [
    `https://cdn.jsdelivr.net/gh/achuanzzye/AppleCore@main/fonts/${file}`,
    `https://cdn.jsdelivr.net/gh/achuanzzye/AppleCore@dev/fonts/${file}`,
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

export function defaultScheme(name = '默认方案') {
    return {
        id: newId('scheme'),
        name,
        fontId: '',            // '' = 跟随主题字体；builtin:* / imported:*
        quoteFontId: '',       // '' = 与正文相同
        lineHeight: 1.7,
        paraSpacing: 0.6,      // em
        indent: 2,             // em，首行缩进（原配套脚本的 2em 归这里管）
        letterSpacing: 0,      // em
        colorMode: 'theme',    // theme | custom
        color: '#8a6d3b',
        quoteColorMode: 'theme',
        quoteColor: '#b3543f',
        decoration: 'none',
    };
}

export function defaultSettings() {
    const day = defaultScheme('日间方案');
    const night = defaultScheme('夜间方案');
    return {
        schemes: [day, night],
        currentSchemeId: day.id,
        daySchemeId: day.id,
        nightSchemeId: night.id,
        dayNightMode: 'system', // system | day | night
        followTheme: true,
        themeBindings: {},      // 主题名 -> schemeId
        importedFonts: [],      // [{id, name}] 元数据；文件本体在 IndexedDB
    };
}

/** 补齐缺失字段（旧数据/导入备份都过一遍），不删未知字段。 */
export function normalizeSettings(raw) {
    const base = defaultSettings();
    if (!raw || typeof raw !== 'object') return base;
    const s = { ...base, ...raw };
    if (!Array.isArray(s.schemes) || !s.schemes.length) s.schemes = base.schemes;
    s.schemes = s.schemes.map((sc) => ({ ...defaultScheme(sc?.name || '方案'), ...sc, id: sc?.id || newId('scheme') }));
    const ids = new Set(s.schemes.map((sc) => sc.id));
    if (!ids.has(s.currentSchemeId)) s.currentSchemeId = s.schemes[0].id;
    if (!ids.has(s.daySchemeId)) s.daySchemeId = s.schemes[0].id;
    if (!ids.has(s.nightSchemeId)) s.nightSchemeId = s.schemes[s.schemes.length - 1].id;
    if (!['system', 'day', 'night'].includes(s.dayNightMode)) s.dayNightMode = 'system';
    s.followTheme = s.followTheme !== false;
    if (!s.themeBindings || typeof s.themeBindings !== 'object') s.themeBindings = {};
    for (const [theme, id] of Object.entries(s.themeBindings)) if (!ids.has(id)) delete s.themeBindings[theme];
    if (!Array.isArray(s.importedFonts)) s.importedFonts = [];
    return s;
}

export function schemeById(settings, id) {
    return settings.schemes.find((sc) => sc.id === id) ?? settings.schemes[0];
}

/**
 * 当前生效方案。优先级：主题绑定（followTheme 开且当前主题有绑定）
 * > 日夜（手动日/夜，或跟随系统深浅）> 当前方案。
 */
export function resolveScheme(settings, { themeName = '', systemDark = false } = {}) {
    if (settings.followTheme && themeName && settings.themeBindings[themeName]) {
        return schemeById(settings, settings.themeBindings[themeName]);
    }
    const mode = settings.dayNightMode;
    if (mode === 'day') return schemeById(settings, settings.daySchemeId);
    if (mode === 'night') return schemeById(settings, settings.nightSchemeId);
    if (mode === 'system') return schemeById(settings, systemDark ? settings.nightSchemeId : settings.daySchemeId);
    return schemeById(settings, settings.currentSchemeId);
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

/** 装饰 CSS（作用于 .applecore-quote）。样式照 PuppyType 的引用装饰视觉重做：
 * 细虚线=text-decoration dashed；复古书页批注=左侧双线+内阴影+渐淡底；
 * 撕纸胶带/铅笔划线/水彩笔刷=SVG 撕边/手绘线；渐淡墨带=底部渐淡带；
 * 半高荧光笔=下半截色带；两段渐隐线=两端渐隐的底线。
 * lineHex 为装饰色（引用自定义色或默认灰绿），不透明度照原版 32%。 */
export function decorationCss(id, lineHex) {
    const body = decorationBody(id, lineHex);
    if (!body) return '';
    // 照 PuppyType decorate()：先重置 background/border/shadow/text-decoration，
    // 再逐条 !important，主题给 q/.quote 的样式才漏不进来。
    const reset = 'background-color: transparent; background-image: none; text-decoration-line: none; border: 0; box-shadow: none; box-decoration-break: clone; -webkit-box-decoration-break: clone;';
    return `${reset} ${body}`.split(';').map((d) => d.trim()).filter(Boolean)
        .map((d) => `${d.replace(/\s*!important$/, '')} !important;`).join(' ');
}

function decorationBody(id, lineHex) {
    const hex = /^#[0-9a-fA-F]{6}$/.test(String(lineHex ?? '')) ? lineHex : '#748c80';
    const ink = `color-mix(in srgb, ${hex} 32%, transparent)`;
    const soft = (pct) => `color-mix(in srgb, ${hex} ${pct}%, transparent)`;
    const svg = (w, h, body) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><g fill="none" stroke="${hex}" opacity="0.32" stroke-width="1" stroke-linecap="round">${body}</g></svg>`)}")`;
    const ribbon = (h, body, w = 80) => `border-image-source: ${svg(w, h + 1, `<g transform="translate(0 1)">${body}</g>`)}; border-image-slice: 0 0 ${h} 0; border-image-width: 0 0 ${h}px 0; border-image-outset: 0 0 0 0; border-image-repeat: round; border-bottom: ${h}px solid transparent;`;
    switch (id) {
        case 'dashed':
            return `text-decoration-line: underline; text-decoration-style: dashed; text-decoration-color: ${ink}; text-decoration-thickness: 1px; text-underline-offset: 0.18em; text-decoration-skip-ink: auto;`;
        case 'annotation':
            return `border-inline-start: 1px double ${ink}; padding-inline: 0.38em; box-shadow: inset 0 -1px ${soft(15)}, inset 0 1px ${soft(15)}, inset 4px 0 ${soft(15)}; background: linear-gradient(90deg, ${soft(15)}, transparent) left bottom / 100% 100% no-repeat; box-decoration-break: clone; -webkit-box-decoration-break: clone;`;
        case 'tape':
            return `background: ${svg(180, 32, `<path fill="${hex}" opacity="0.48" stroke="none" d="M1 3L180 0L176 6L180 11L176 16L180 23L177 27L180 30L0 32L3 27L0 23L4 19L1 14L3 9Z"/><path opacity="0.4" stroke-dasharray="3 3" d="M6 28L173 26"/>`)} left bottom / 100% 100% no-repeat; padding-inline: 0.25em; box-decoration-break: clone; -webkit-box-decoration-break: clone;`;
        case 'pencil':
            return ribbon(7, '<path d="M0 4L22 3L41 4L60 2.7L80 4"/><path opacity=".5" stroke-width=".7" d="M7 5L32 4M36 3L62 1M55 5L75 4"/>');
        case 'watercolor':
            return `background: ${svg(240, 24, `<path fill="${hex}" opacity="0.36" stroke="none" d="M1 8Q24 2 62 6T161 5L235 3L230 8L240 10L232 19Q190 15 132 21L5 20L12 17L0 14Z"/><path opacity="0.44" d="M9 15Q81 8 231 12M28 19Q130 15 212 17"/>`)} left bottom / 100% calc(0.64em + 1px) no-repeat; box-decoration-break: clone; -webkit-box-decoration-break: clone;`;
        case 'inkfade':
            return `background: linear-gradient(0deg, ${ink}, transparent 95%) left bottom / 100% calc(0.45em + 1px) no-repeat; box-decoration-break: clone; -webkit-box-decoration-break: clone;`;
        case 'highlighter':
            return `background: linear-gradient(${soft(18)}, ${soft(18)}) left bottom / 100% calc(0.22em + 1px) no-repeat; box-decoration-break: clone; -webkit-box-decoration-break: clone;`;
        case 'doublefade':
            return `border-image-source: linear-gradient(90deg, transparent, ${ink} 24% 76%, transparent); border-image-slice: 0 0 1 0; border-image-width: 0 0 1px 0; border-bottom: 1px solid transparent;`;
        default:
            return '';
    }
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
    const stack = font ? `"${font}", ${FALLBACK}` : '';
    const quoteStack = quoteFont ? `"${quoteFont}", ${stack || FALLBACK}` : '';
    const rules = [];
    const add = (selector, body) => { if (body) rules.push(`${selector} { ${body} }`); };

    if (font) {
        // 走 CSS 变量的主题（ST 本体 --mainFontFamily 等）跟着换
        const vars = ['--mainFontFamily', '--font-main', '--font-code', '--font-number', '--font-label']
            .map((key) => `${key}: ${stack} !important;`).join(' ');
        add(':root', vars);
        // 全局：:root 所有后代（图标除外）。低特异性子元素规则也会盖掉继承字体，
        // 所以必须逐元素设，不能只设容器——这正是 PuppyType 的做法。
        add(`:root ${RANK}${TEXT}`, `font-family: ${stack} !important;`);
        // 聊天正文/思维链再罩一层：容器 + 后代（主题皮肤常把字体写在行/p/span 上）
        const body = `#chat .mes ${MESSAGE_BOX}`;
        add(`${body}${RANK}${TEXT}, ${body} ${RANK}${TEXT}`, `font-family: ${stack} !important;`);
    }

    // 排版（readingRules）：行高罩容器与 p；段距用 p+p 相邻边距；字距罩容器与 p
    const scope = `:is(.mes_text,.mes_reasoning_content,.reasoning-content,[data-role="reasoning-content"])`;
    add(`:where(${scope}, ${scope} p)${RANK}`, `line-height: ${lineHeight} !important;`);
    add(`:where(${scope} p:has(+ p))${RANK}`, 'margin-block-end: 0 !important;');
    add(`:where(${scope} p + p)${RANK}`, `margin-block-start: ${para}em !important;`);
    if (spacing) add(`:where(${scope})${RANK}, :where(${scope} p)${RANK}`, `letter-spacing: ${spacing}em !important;`);
    // 首行缩进（extraCss indent）：罩 p，豁免引用块/列表/代码内段落与状态类块
    add(`:where(${scope} p)${RANK}:not(:where(blockquote *, li *, pre *))`,
        `text-indent: ${indent}em !important;`);
    add('#chat .mes_text [class*="ytg"], #chat .mes_text [class*="status"]', 'text-indent: 0 !important;');

    // 正文色（inkRules body）：跳过嵌套引用/斜体/粗体，带 text-fill 压主题渐变字
    if (bodyColor) {
        const nested = ':is(q,blockquote,.quote,.applecore-quote,em,i,.italic,.italics,b,strong,[style*="font-style" i])';
        const anchor = ':where(.mes_text)';
        add(`${anchor}${RANK}${TEXT}, ${anchor} ${RANK}${TEXT}:not(:where(${nested}, ${nested} *))`,
            `color: ${bodyColor} !important; -webkit-text-fill-color: currentColor !important;`);
    }

    // 引用（quoteRules + decorate）：q 与 .applecore-quote，字体/颜色/装饰
    // blockquote 不在内（用户定稿：装饰不管 markdown 引用块）
    const quoteSel = `:where(${MESSAGE_BOX} :is(q, .applecore-quote))${RANK}`;
    if (quoteStack) {
        add(`${quoteSel}${TEXT}, ${quoteSel} ${TEXT}`, `font-family: ${quoteStack} !important;`);
    }
    add(`${quoteSel}${TEXT}, ${quoteSel} ${TEXT}`,
        `color: ${quoteColor} !important; -webkit-text-fill-color: currentColor !important; --ac-quote-ink: ${quoteColor};`);
    const decor = decorationCss(scheme.decoration, scheme.quoteColorMode === 'custom' ? scheme.quoteColor : '');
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
        version: 1,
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
