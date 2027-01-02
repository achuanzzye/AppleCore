// 字体排版：全局字体 / 字库导入 / 排版 / 引用装饰 / 方案（一套含日间+夜间）/ 日夜。
// 默认关。设置存 extension_settings.AppleCore.typography，导入字体文件存 IndexedDB。
// 实现见 src/typography/。首行缩进原来在配套脚本里，现归这里管（脚本里已删）。
import { buildCss, normalizeSettings, quoteNeedsWrap, resolveScheme } from '../typography/core.js';
import { ensureFont, familyOf, fontFaceCss, setUrlFonts } from '../typography/fonts.js';
import { createQuoteWrapper } from '../typography/quotes.js';
import { mountTypographyUi } from '../typography/ui.js';

const FALLBACK = '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", system-ui, sans-serif';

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
        setUrlFonts(settings.importedFonts); // 链接字体 id->url 注册表，ensureFont/iframe 注入靠它查地址
        const style = document.createElement('style');
        style.id = 'applecore_typography_style';
        document.head.append(style);
        const quotes = createQuoteWrapper();
        const media = window.matchMedia?.('(prefers-color-scheme: dark)');
        let ui = null;

        const effectiveScheme = () => resolveScheme(settings, { systemDark: !!media?.matches });

        // ---- iframe 正则块字体注入 ----
        // 父文档 FontFace/CSS 不跨 iframe：正则 HTML 块没规定字体时吃不到全局字体。
        // 往 #chat 里同源 iframe 的 head 注入 @font-face + 低特异性 body{font-family}，
        // iframe 自己的字体规则（类/内联）特异性更高照样赢 —— 即正则字体优先的语义，
        // 没规定字体才落到我们的。fontId 为空则摘掉注入。
        let iframeCss = '';       // 当前应注入的 CSS 文本（'' = 不注入）
        let iframeSig = '';       // fontId 签名，iframe dataset 标记防重复注入
        let scanTimer = null;

        const injectIframe = (frame) => {
            try {
                const doc = frame.contentDocument;
                if (!doc?.head) return;
                const existing = doc.getElementById('applecore-typo-iframe');
                if (!iframeCss) {
                    existing?.remove();
                    delete frame.dataset.applecoreTypoSig;
                    return;
                }
                if (existing && frame.dataset.applecoreTypoSig === iframeSig) return;
                const el = existing ?? doc.createElement('style');
                el.id = 'applecore-typo-iframe';
                el.textContent = iframeCss;
                if (!existing) doc.head.append(el);
                frame.dataset.applecoreTypoSig = iframeSig;
            } catch { /* 跨源 iframe 读不了，跳过 */ }
        };

        const scanIframes = () => {
            scanTimer = null;
            document.querySelectorAll('#chat iframe').forEach((frame) => {
                if (!frame.dataset.applecoreTypoBound) {
                    frame.dataset.applecoreTypoBound = '1';
                    // srcdoc iframe 扫描时可能还没就绪，load 后再补注入
                    frame.addEventListener('load', () => injectIframe(frame));
                }
                injectIframe(frame);
            });
        };
        const scheduleScan = () => {
            if (scanTimer) return;
            scanTimer = setTimeout(scanIframes, 300);
        };
        // 回调只排队（O(1)），300ms 去抖后才扫 iframe；虚拟化滚动/流式渲染不逐帧扫
        const iframeObserver = new MutationObserver(scheduleScan);
        const chatEl = document.querySelector('#chat');
        if (chatEl) iframeObserver.observe(chatEl, { childList: true, subtree: true });

        const refreshIframeCss = async (scheme) => {
            // iframe 里全是正则 HTML 块，优先吃正则字体，没设才落正文/界面
            const bodyFontId = scheme.regexFontId || scheme.fontId || scheme.uiFontId;
            const sig = `${bodyFontId}|${scheme.quoteFontId}|${scheme.regexFontId ? 1 : 0}`;
            if (!bodyFontId) {
                iframeCss = '';
                iframeSig = sig;
                scheduleScan();
                return;
            }
            const parts = [await fontFaceCss(bodyFontId)];
            if (scheme.quoteFontId && scheme.quoteFontId !== bodyFontId) {
                parts.push(await fontFaceCss(scheme.quoteFontId));
            }
            // 异步期间方案可能已变，签名对不上就丢弃这次结果
            const eff = effectiveScheme();
            if (sig !== `${eff.regexFontId || eff.fontId || eff.uiFontId}|${eff.quoteFontId}|${eff.regexFontId ? 1 : 0}`) return;
            // 设了正则字体就是要统一：逐元素强压；没设只垫低特异性 body，
            // iframe 自带字体规则赢，没规定的才落到正文/界面字体
            parts.push(scheme.regexFontId
                ? `body, body *:not(svg):not(svg *) { font-family: "${familyOf(bodyFontId)}", ${FALLBACK} !important; }`
                : `body { font-family: "${familyOf(bodyFontId)}", ${FALLBACK}; }`);
            iframeCss = parts.filter(Boolean).join('\n');
            iframeSig = sig;
            scheduleScan();
        };

        const apply = () => {
            const scheme = effectiveScheme();
            // 照 PuppyType draw()：每次都把 style 挪到 head 末尾，
            // 主题后注入的样式表在同特异性下也压不过我们
            document.head.append(style);
            style.textContent = buildCss(scheme, familyOf);
            Promise.all([ensureFont(scheme.uiFontId), ensureFont(scheme.fontId), ensureFont(scheme.quoteFontId), ensureFont(scheme.regexFontId)]).then(() => {
                document.head.append(style);
                style.textContent = buildCss(effectiveScheme(), familyOf);
                refreshIframeCss(effectiveScheme());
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
            iframeObserver.disconnect();
            if (scanTimer) clearTimeout(scanTimer);
            iframeCss = '';
            document.querySelectorAll('#chat iframe').forEach(injectIframe);
            quotes.stop();
            style.remove();
            mountEl?.remove();
        };
    },
};
