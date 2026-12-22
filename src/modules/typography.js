// 字体排版：全局字体 / 字库导入 / 排版 / 引用装饰 / 方案（一套含日间+夜间）/ 日夜。
// 默认关。设置存 extension_settings.AppleCore.typography，导入字体文件存 IndexedDB。
// 实现见 src/typography/。首行缩进原来在配套脚本里，现归这里管（脚本里已删）。
import { buildCss, normalizeSettings, quoteNeedsWrap, resolveScheme } from '../typography/core.js';
import { ensureFont, familyOf } from '../typography/fonts.js';
import { createQuoteWrapper } from '../typography/quotes.js';
import { mountTypographyUi } from '../typography/ui.js';

export default {
    id: 'typography',
    title: '字体排版',
    desc: '聊天字体、排版与引用装饰，方案一套含日间夜间配色，可跟随系统日夜切换',
    category: '字体',
    defaultEnabled: false,
    fields: [],
    init(ctx) {
        const settings = normalizeSettings(ctx.extensionSettings.typography);
        ctx.extensionSettings.typography = settings;
        const style = document.createElement('style');
        style.id = 'applecore_typography_style';
        document.head.append(style);
        const quotes = createQuoteWrapper();
        const media = window.matchMedia?.('(prefers-color-scheme: dark)');
        let ui = null;

        const effectiveScheme = () => resolveScheme(settings, { systemDark: !!media?.matches });

        const apply = () => {
            const scheme = effectiveScheme();
            // 照 PuppyType draw()：每次都把 style 挪到 head 末尾，
            // 主题后注入的样式表在同特异性下也压不过我们
            document.head.append(style);
            style.textContent = buildCss(scheme, familyOf);
            Promise.all([ensureFont(scheme.fontId), ensureFont(scheme.quoteFontId)]).then(() => {
                document.head.append(style);
                style.textContent = buildCss(effectiveScheme(), familyOf);
            });
            if (quoteNeedsWrap(scheme)) quotes.start(), quotes.refresh();
            else quotes.stop();
        };

        // 面板 UI 注入自己模块块（面板已建好；开关打开时 init 也能找到）
        const block = ctx.root?.querySelector('[data-module="typography"]');
        let mountEl = null;
        if (block) {
            mountEl = document.createElement('div');
            mountEl.className = 'applecore_fields applecore_typo_mount';
            block.append(mountEl);
            ui = mountTypographyUi(mountEl, {
                settings,
                save: () => ctx.saveSettings(),
                apply,
                effectiveScheme,
            });
        }

        const onMedia = () => { apply(); ui?.refresh(); };
        media?.addEventListener?.('change', onMedia);

        apply();
        ctx.saveSettings();

        return () => {
            media?.removeEventListener?.('change', onMedia);
            quotes.stop();
            style.remove();
            mountEl?.remove();
        };
    },
};
