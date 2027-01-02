// 正则编辑弹窗的键盘避让：iOS 键盘弹出时 layout viewport 不缩，浏览器靠
// 滚动 visualViewport 露出焦点输入框；正则编辑窗是近全高的原生 dialog，
// 顶部先被整体顶出屏外，随后 dvh 重算又把窗变矮——两件事打架，标题抽动
// 甚至重影。修法：弹窗内有焦点期间把 dialog 钉在 visualViewport 里逐帧
// 跟随，顶部不动、只是变矮；键盘收起或弹窗关闭后还原原生样式。
// 只认含 .regex_replace_string 的 dialog.popup，不碰其他弹窗。
//
// 2027-01-02 实测修正：TT 的 WKWebView 里 position:fixed 的 dialog 按屏幕
// 坐标渲染，top 里再加 vv.offsetTop 等于把键盘滚动量算两遍——弹窗被推到
// 屏幕下半截、输入框被键盘盖住。所以 top 只写打开时的顶部边距，高度跟
// vv.height 走，offsetTop 一概不参与。另外键盘收起（vv 恢复全高）就立刻
// 释放，哪怕焦点还在输入框里（下滑收键盘不触发 focusout，旧版钉子会留
// 着把弹窗压成半截）；再点输入框靠 pointerdown 重新钉。

const MARKER = '.regex_replace_string, .regex_trim_strings';
const FALLBACK_GAP = 12;

export function initRegexPopupViewport() {
    const vv = window.visualViewport;
    if (!vv) return () => {};

    let pinned = null; // { dialog, saved, gapTop, gapBottom, fullHeight, sawKeyboard, raf, releaseAt }

    function update() {
        if (!pinned) return;
        const { dialog } = pinned;
        if (!dialog.isConnected || !dialog.open) { unpin(); return; }
        // 键盘收完（vv 回到全高）就释放，不等 focusout：下滑收键盘时焦点
        // 还在，钉着不放会把弹窗留在半截高度。
        if (pinned.sawKeyboard && vv.height >= pinned.fullHeight - 2) { unpin(); return; }
        if (pinned.releaseAt && Date.now() > pinned.releaseAt) { unpin(); return; }
        if (vv.height < pinned.fullHeight - 2) pinned.sawKeyboard = true;
        const height = Math.max(120, vv.height - pinned.gapTop - pinned.gapBottom);
        if (Math.abs(height - pinned.lastHeight) > 0.5) {
            dialog.style.height = `${height}px`;
            dialog.style.maxHeight = `${height}px`;
            pinned.lastHeight = height;
        }
        pinned.raf = requestAnimationFrame(update);
    }

    function pin(dialog) {
        if (pinned?.dialog === dialog) { pinned.releaseAt = 0; return; }
        unpin();
        // 边距只在键盘还没起来时量：键盘已起时 rect 是被滚动过的，量出来
        // 是错的（旧版 gapTop 能量到半屏）。键盘已起就用小边距兜底。
        const keyboardUp = vv.height < window.innerHeight * 0.85;
        const rect = dialog.getBoundingClientRect();
        const gapTop = keyboardUp ? FALLBACK_GAP : Math.min(Math.max(rect.top, 0), 80);
        const gapBottom = keyboardUp ? FALLBACK_GAP
            : Math.min(Math.max(window.innerHeight - rect.bottom, 0), 80);
        pinned = {
            dialog,
            saved: {
                top: dialog.style.top,
                height: dialog.style.height,
                maxHeight: dialog.style.maxHeight,
                marginTop: dialog.style.marginTop,
                marginBottom: dialog.style.marginBottom,
                bottom: dialog.style.bottom,
            },
            gapTop,
            gapBottom,
            // 全高以钉住时 vv 的实际高度为准（innerHeight 可能含浏览器栏差值，
            // 拿它当全高会让键盘收起后永远判定不到恢复）。
            fullHeight: keyboardUp ? window.innerHeight : vv.height,
            sawKeyboard: keyboardUp,
            lastHeight: -1,
            raf: 0,
            releaseAt: 0,
        };
        dialog.classList.add('applecore-regex-popup-pinned');
        dialog.style.marginTop = '0px';
        dialog.style.marginBottom = '0px';
        dialog.style.bottom = 'auto';
        dialog.style.top = `${gapTop}px`;
        vv.addEventListener('resize', update);
        update();
    }

    function unpin() {
        if (!pinned) return;
        const { dialog, saved } = pinned;
        cancelAnimationFrame(pinned.raf);
        vv.removeEventListener('resize', update);
        pinned = null;
        dialog.classList.remove('applecore-regex-popup-pinned');
        Object.assign(dialog.style, saved);
    }

    function dialogOf(e) {
        const dialog = e.target?.closest?.('dialog.popup');
        return dialog && dialog.querySelector(MARKER) ? dialog : null;
    }

    function onFocusIn(e) {
        const dialog = dialogOf(e);
        if (dialog) pin(dialog);
    }

    // 下滑收键盘后焦点还在、不会再有 focusin，再点输入框靠 pointerdown 重钉。
    function onPointerDown(e) {
        if (pinned) return;
        const dialog = dialogOf(e);
        if (dialog && dialog.contains(document.activeElement)) pin(dialog);
    }

    function onFocusOut(e) {
        if (!pinned) return;
        // 焦点还在弹窗内（切字段）就继续钉；离开弹窗等键盘收完再还原，
        // 免得收键盘动画中途切回原生布局又抽一下。超时兜底防 vv 不恢复。
        if (e.relatedTarget && pinned.dialog.contains(e.relatedTarget)) return;
        pinned.releaseAt = Date.now() + 800;
    }

    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    document.addEventListener('pointerdown', onPointerDown, true);

    return () => {
        document.removeEventListener('focusin', onFocusIn, true);
        document.removeEventListener('focusout', onFocusOut, true);
        document.removeEventListener('pointerdown', onPointerDown, true);
        unpin();
    };
}
