// 正则编辑弹窗的键盘避让：iOS 键盘弹出时 layout viewport 不缩，浏览器靠
// 滚动 visualViewport 露出焦点输入框；正则编辑窗是近全高的原生 dialog，
// 顶部先被整体顶出屏外，随后 dvh 重算又把窗变矮——两件事打架，标题抽动
// 甚至重影。修法：弹窗内有焦点期间把 dialog 钉在 visualViewport 里逐帧
// 跟随（top 跟 offsetTop、height 跟 vv 高度，保留打开时的上下边距），
// 顶部不动、只是变矮；键盘收起（vv 恢复）或弹窗关闭后还原原生样式。
// 只认含 .regex_replace_string 的 dialog.popup，不碰其他弹窗。

const MARKER = '.regex_replace_string, .regex_trim_strings';

export function initRegexPopupViewport() {
    const vv = window.visualViewport;
    if (!vv) return () => {};

    let pinned = null; // { dialog, saved: {top,height,maxHeight,marginTop,marginBottom,bottom}, gapTop, gapBottom, fullHeight, raf, releaseAt }

    function update() {
        if (!pinned) return;
        const { dialog } = pinned;
        if (!dialog.isConnected || !dialog.open) { unpin(); return; }
        const height = Math.max(120, vv.height - pinned.gapTop - pinned.gapBottom);
        const top = vv.offsetTop + pinned.gapTop;
        // 只在变化时写样式，避免逐帧触发布局
        if (Math.abs(height - pinned.lastHeight) > 0.5) {
            dialog.style.height = `${height}px`;
            dialog.style.maxHeight = `${height}px`;
            pinned.lastHeight = height;
        }
        if (Math.abs(top - pinned.lastTop) > 0.5) {
            dialog.style.top = `${top}px`;
            pinned.lastTop = top;
        }
        if (pinned.releaseAt && (vv.height >= pinned.fullHeight - 2 || Date.now() > pinned.releaseAt)) {
            unpin();
            return;
        }
        pinned.raf = requestAnimationFrame(update);
    }

    function pin(dialog) {
        if (pinned?.dialog === dialog) { pinned.releaseAt = 0; return; }
        unpin();
        const rect = dialog.getBoundingClientRect();
        const gapTop = Math.max(0, rect.top - vv.offsetTop);
        const gapBottom = Math.max(0, (vv.offsetTop + vv.height) - rect.bottom);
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
            fullHeight: vv.height,
            lastHeight: -1,
            lastTop: -1,
            raf: 0,
            releaseAt: 0,
        };
        dialog.classList.add('applecore-regex-popup-pinned');
        dialog.style.marginTop = '0px';
        dialog.style.marginBottom = '0px';
        dialog.style.bottom = 'auto';
        vv.addEventListener('resize', update);
        vv.addEventListener('scroll', update);
        update();
    }

    function unpin() {
        if (!pinned) return;
        const { dialog, saved } = pinned;
        cancelAnimationFrame(pinned.raf);
        vv.removeEventListener('resize', update);
        vv.removeEventListener('scroll', update);
        pinned = null;
        dialog.classList.remove('applecore-regex-popup-pinned');
        Object.assign(dialog.style, saved);
    }

    function onFocusIn(e) {
        const dialog = e.target?.closest?.('dialog.popup');
        if (dialog && dialog.querySelector(MARKER)) pin(dialog);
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

    return () => {
        document.removeEventListener('focusin', onFocusIn, true);
        document.removeEventListener('focusout', onFocusOut, true);
        unpin();
    };
}
