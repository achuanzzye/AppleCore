// 编辑器挂载点：决定哪些 textarea 在什么时候升级为编辑器、怎么同步。
// 三种生命周期：
//   常驻（描述/人设/自定义 CSS）——聚焦时挂载、之后常驻；酒馆从外部改值
//     （切角色等）靠定时对账 syncFromSource 拉齐；失焦补发 change（原生框行为）。
//   动态（世界书内容/预设弹窗/正则弹窗）——DOM 观察 + 点击扫描发现新框，
//     只挂「可见」的（隐藏时高度为 0，挂了也是坏的）；元素被移除就销毁。
//   聚焦（快速回复）——照 TT：聚焦挂载，失焦写回并销毁。
// 每个挂载点带 key，对应面板里的分项开关，关掉的分项不挂、已挂的会被摘掉。
import { mountEditor, getHandle, allHandles, openEditorFullscreen } from './mount.js';

const JSON_FORMAT = {
    label: '格式化 JSON',
    run(text) {
        try {
            return JSON.stringify(JSON.parse(text), null, 4);
        } catch {
            return text;
        }
    },
};

const PERSISTENT = [
    { selector: '#description_textarea', key: 'description', language: 'macro', sync: 'input', inputDelay: 400 },
    { selector: '#persona_description', key: 'persona', language: 'macro', sync: 'input', inputDelay: 400 },
    { selector: '#customCSS', key: 'customCss', language: 'css', sync: 'input', inputDelay: 300 },
];

const DYNAMIC = [
    { selector: '.world_entry_edit textarea[name="content"]', key: 'worldBook', language: 'macro', sync: 'input', inputDelay: 400 },
    { selector: 'textarea[id$="prompt_manager_popup_entry_form_prompt"]', key: 'preset', language: 'macro', sync: 'silent' },
    { selector: 'textarea[id$="prompt_manager_popup_entry_form_fields"]', key: 'preset', language: 'json', sync: 'input', inputDelay: 400, format: JSON_FORMAT },
    { selector: '.regex_replace_string', key: 'regex', language: 'replace', sync: 'input', inputDelay: 250 },
    { selector: '.regex_trim_strings', key: 'regex', language: 'macro', sync: 'input', inputDelay: 250 },
    // 酒馆助手脚本编辑：内容框（展开编辑的三行框 + 放大弹窗的全高框）都是普通
    // textarea，靠 placeholder 里的 JavaScript 认（作者备注框没有，不挂）。
    // 它是 Vue v-model，只认 input 事件更新数据，所以 sync 必须发 input 且
    // 延迟要短，失焦再补发一次（见 onFocusOut），免得点确认时丢最后几个字。
    // 三行框太矮，minHeight 撑高；放大框本身全高，不受影响。
    { selector: '.TH-popup textarea[placeholder*="JavaScript"]', key: 'taScript', language: 'javascript', sync: 'input', inputDelay: 100, minHeight: '38vh' },
];

const FOCUS = [
    { selector: '.qr--set-itemMessage', key: 'quickReply', language: 'macro', sync: 'input', inputDelay: 200 },
];

const ALL_KEYS = ['worldBook', 'preset', 'regex', 'quickReply', 'description', 'persona', 'customCss', 'taScript'];

/**
 * @param {{ siteEnabled: (key: string) => boolean }} options
 * @returns {() => void} destroy
 */
export function initSites({ siteEnabled }) {
    let destroyed = false;
    /** 动态/常驻挂载的来源标记：source -> site 定义（用于分项关闭时摘除） */
    const handleSites = new Map();
    /** 点了酒馆助手脚本内容旁的放大图标后，等内容框挂上就直接进全屏的截止
     *  时间（不经酒馆助手的放大弹窗）；关掉全屏回到编辑脚本弹窗。 */
    let pendingTaFullscreenUntil = 0;

    const visible = el => el.offsetParent !== null || el.offsetHeight > 0;

    async function mount(source, site) {
        if (destroyed || !siteEnabled(site.key) || getHandle(source)) return;
        const handle = await mountEditor(source, site);
        if (handle) handleSites.set(source, site);
        if (destroyed && handle) { handle.destroy(); handleSites.delete(source); return; }
        if (handle && site.key === 'taScript' && Date.now() < pendingTaFullscreenUntil) {
            pendingTaFullscreenUntil = 0;
            openEditorFullscreen(source);
        }
    }

    function scanDynamic() {
        if (destroyed) return;
        autoExpandTaScript();
        // 常驻三处也走扫描：抽屉一打开（点击/切换角色都会触发扫描）就挂上，
        // 和 TT 的「界面建好即挂载」一致，不等用户点进框里。不可见时不挂
        // （隐藏状态量到的高度是 0）。已挂的靠对账保持同步。
        for (const site of PERSISTENT) {
            if (!siteEnabled(site.key)) continue;
            const el = document.querySelector(site.selector);
            if (el instanceof HTMLTextAreaElement && !getHandle(el) && visible(el)) void mount(el, site);
        }
        for (const site of DYNAMIC) {
            if (!siteEnabled(site.key)) continue;
            document.querySelectorAll(site.selector).forEach(el => {
                if (el instanceof HTMLTextAreaElement && !getHandle(el) && visible(el)) void mount(el, site);
            });
        }
        // 弹窗类挂载点会被酒馆复用同一个 textarea：编辑下一条时源框的值已被换掉，
        // 编辑器还停在上一条的内容上（2026-12-12 实测：预设条目连着编辑，
        // 第二条显示的还是第一条）。扫描由点击/弹窗出现触发，此时把可见且
        // 未聚焦的编辑器与源框对齐；常驻三处同理（切角色后画面先到、值后到）。
        for (const handle of allHandles()) {
            const site = handleSites.get(handle.source);
            if (!site || FOCUS.some(s => s.key === site.key)) continue;
            // 源框挂载后是 display:none，可见性看编辑器外壳
            if (visible(handle.wrapper) && !handle.hasFocus()) handle.syncFromSource();
        }
        // 清理：元素已不在 DOM 的动态挂载
        for (const handle of allHandles()) {
            if (!handle.source.isConnected) { handle.destroy(); handleSites.delete(handle.source); }
        }
        // 分项被关掉的，摘掉已挂的编辑器
        for (const [source, site] of [...handleSites]) {
            if (!siteEnabled(site.key)) { getHandle(source)?.destroy(); handleSites.delete(source); }
        }
    }

    // ---- 观察：弹窗/世界书条目等 DOM 出现时扫描（防抖）；弹窗显示时立刻对齐 ----
    // 弹窗显示就是改祖先节点的 style/class/open，观察者回调是微任务，
    // 在浏览器绘制下一帧之前跑——内容在露面之前就与源框对齐，
    // 不会先闪上一条、几百毫秒后再刷新（2026-12-12 实测能明显看到刷新）。
    function syncOnPopupShow(records) {
        for (const handle of allHandles()) {
            const site = handleSites.get(handle.source);
            if (!site || FOCUS.some(s => s.key === site.key)) continue;
            if (handle.hasFocus()) continue;
            if (records.some(r => r.target instanceof Node && r.target.contains(handle.wrapper))) {
                handle.syncFromSource();
            }
        }
    }
    // 酒馆助手脚本编辑：长脚本默认是只读预览，要点「展开编辑」才出内容框。
    // 用户要求默认就展开——替她点掉。观察者回调里立刻点（微任务，赶在
    // 绘制前），预览基本不露面；扫描里再兜底一次。按钮打标记防重复点，
    // 那是个 toggle，点两次又收回去了。
    function autoExpandTaScript() {
        if (destroyed || !siteEnabled('taScript')) return false;
        const btn = document.querySelector('.TH-popup .TH-script-editor-container .fa-angles-down')
            ?.closest('button');
        if (!btn || btn.dataset.applecoreExpanded) return false;
        btn.dataset.applecoreExpanded = '1';
        btn.click();
        return true;
    }
    let scanTimer = 0;
    const scheduleScan = (delay = 200) => { clearTimeout(scanTimer); scanTimer = setTimeout(scanDynamic, delay); };
    const observer = new MutationObserver(records => {
        syncOnPopupShow(records);
        // 刚替她展开：内容框马上出现，尽快扫描挂编辑器，少露原生框
        scheduleScan(autoExpandTaScript() ? 60 : 200);
    });
    observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'class', 'open', 'hidden'],
    });

    // ---- 点击扫描：抽屉展开不产生 DOM 增删，靠点击后的扫描补挂（如世界书条目展开） ----
    let clickTimer = 0;
    function onClickCapture(event) {
        clearTimeout(clickTimer);
        // 酒馆助手脚本内容旁的放大图标：不让它开放大弹窗（用户不想要那一层），
        // 直接全屏我们的编辑器——预览态先替她点「展开编辑」把内容框弄出来，
        // 挂上就进全屏（见 mount）；关掉全屏回到编辑脚本弹窗，改动已同步进
        // Vue 数据，外层取消仍可整体放弃。只认内容那个容器（里面有
        // JavaScript 内容框或展开编辑预览），作者备注/变量的放大图标不算。
        const maximizeIcon = event.target instanceof Element
            ? event.target.closest('.TH-popup .TH-script-editor-container .fa-maximize')
            : null;
        const container = maximizeIcon?.closest('.TH-script-editor-container');
        const isContentContainer = !!container && (
            container.querySelector('textarea[placeholder*="JavaScript"]')
            || container.querySelector('.fa-angles-down')
        );
        if (isContentContainer && siteEnabled('taScript')) {
            const inline = container.querySelector('textarea[placeholder*="JavaScript"]');
            const expandBtn = container.querySelector('.fa-angles-down')?.closest('button');
            if (inline || expandBtn) {
                event.preventDefault();
                event.stopPropagation();
                if (inline && getHandle(inline)) {
                    openEditorFullscreen(inline);
                } else {
                    pendingTaFullscreenUntil = Date.now() + 3000;
                    expandBtn?.click();
                    clickTimer = setTimeout(scanDynamic, 80);
                }
                return;
            }
            // 兜底：认不出结构就放行原生弹窗，挂上后照样进全屏
            pendingTaFullscreenUntil = Date.now() + 3000;
            clickTimer = setTimeout(scanDynamic, 80);
            return;
        }
        clickTimer = setTimeout(scanDynamic, 350);
    }
    document.addEventListener('click', onClickCapture, true);

    // ---- 聚焦挂载：常驻三处 + 快速回复；动态挂载点也兜底（扫描没赶上时，
    // 用户点进框里也能立刻挂上，能被聚焦说明它此刻可见） ----
    function onFocusIn(event) {
        const target = event.target;
        // 焦点进入已挂载的编辑器前先与源框对齐：弹窗复用时源框值已换成下一条，
        // 扫描的几百毫秒窗口内用户就点进来打字的话，不对齐会把上一条的内容
        // 写进这一条。值相同（正常编辑中途点出又点回）时是对齐的空操作。
        if (target instanceof Node) {
            for (const handle of allHandles()) {
                const site = handleSites.get(handle.source);
                if (!site || FOCUS.some(s => s.key === site.key)) continue;
                if (handle.wrapper.contains(target)) { handle.syncFromSource(); break; }
            }
        }
        if (!(target instanceof HTMLTextAreaElement) || getHandle(target)) return;
        for (const site of [...PERSISTENT, ...FOCUS, ...DYNAMIC]) {
            if (target.matches(site.selector)) {
                if (siteEnabled(site.key)) void mount(target, site);
                return;
            }
        }
    }
    document.addEventListener('focusin', onFocusIn, true);

    // ---- 失焦处理：快速回复写回销毁；常驻三处补发 change ----
    // 焦点在同一编辑器内部移动（正文↔工具条↔查找面板）不算失焦。
    function onFocusOut(event) {
        const related = event.relatedTarget;
        for (const handle of allHandles()) {
            const fromThis = event.target instanceof Node
                && (handle.wrapper === event.target || handle.wrapper.contains(event.target) || handle.source === event.target);
            if (!fromThis) continue;
            const toThis = related instanceof Node
                && (handle.wrapper === related || handle.wrapper.contains(related));
            if (toThis) continue;
            const site = handleSites.get(handle.source)
                ?? [...PERSISTENT, ...FOCUS].find(s => handle.source.matches(s.selector));
            if (!site) continue;
            if (FOCUS.some(s => s.key === site.key)) {
                handle.flush({ input: true });
                handle.destroy();
                handleSites.delete(handle.source);
            } else if (PERSISTENT.some(s => s.key === site.key)) {
                handle.flush({ change: true });
            } else if (site.sync === 'input') {
                // 动态挂载点里靠 input 事件同步的（酒馆助手 Vue v-model）：
                // 失焦补发一次，点确认/保存时数据已是最新，不丢最后几个字
                handle.flush({ input: true });
            }
        }
    }
    document.addEventListener('focusout', onFocusOut, true);

    // ---- 对账：常驻三处，酒馆外部改值时把编辑器拉齐（编辑中不动） ----
    const reconcile = setInterval(() => {
        if (destroyed) return;
        for (const site of PERSISTENT) {
            const el = document.querySelector(site.selector);
            const handle = el && getHandle(el);
            if (handle && !handle.hasFocus()) handle.syncFromSource();
        }
    }, 2000);

    // ---- 酒馆原生「放大编辑」按钮：目标已升级为我们的编辑器时，打开我们的全屏 ----
    function onMaximizeClick(event) {
        const btn = event.target instanceof Element ? event.target.closest('.editor_maximize') : null;
        const id = btn?.dataset?.for;
        if (!id) return;
        const source = document.getElementById(id);
        if (source instanceof HTMLTextAreaElement && getHandle(source)) {
            event.preventDefault();
            event.stopImmediatePropagation();
            openEditorFullscreen(source);
        }
    }
    document.addEventListener('click', onMaximizeClick, true);

    scanDynamic();

    return function destroy() {
        destroyed = true;
        observer.disconnect();
        clearTimeout(scanTimer);
        clearTimeout(clickTimer);
        clearInterval(reconcile);
        document.removeEventListener('click', onClickCapture, true);
        document.removeEventListener('focusin', onFocusIn, true);
        document.removeEventListener('focusout', onFocusOut, true);
        document.removeEventListener('click', onMaximizeClick, true);
        for (const handle of allHandles()) handle.destroy();
        handleSites.clear();
    };
}

export { ALL_KEYS };
