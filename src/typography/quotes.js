// 引号文字包裹：把 .mes_text 里成对引号包成 span.applecore-quote，
// 供引用字体/颜色/装饰 CSS 命中。markdown > 引用块（blockquote）不碰。
//
// 性能约束（TT 聊天 DOM 虚拟化下）：
// - 只观察 #chat 子树，回调里只收集「脏的 .mes_text」，尾随去抖后处理；
// - 每次最多处理 40 个楼层正文，多的留到下一轮；
// - 自己改 DOM 会再触发观察器：用 applying 标记吞掉自触发的那一轮；
// - 处理前先拆掉旧包裹再重包，幂等。
//
// 流式不跳（2027-01-02 用户实测《》在正文/引用字体间横跳后定稿）：
// ST 流式时逐 token 重渲染 .mes_text，我们包的 span 每轮被冲掉，观察器
// 重包后下一个 token 又冲掉，字体就反复横跳。解法是流式期间干脆不包
// 正在生成的那一楼（《》先跟正文字体），生成结束再包——只变一次，不跳：
// - 生成事件（GENERATION_STARTED/ENDED/STOPPED，与 generation-notify 同通道）
//   期间，最后一楼的包裹押后到生成结束；
// - 尾随去抖兜底：楼层持续变动时每次变动重置计时，静默 250ms 才包，
//   事件万一没接上，流式中也不会逐 token 重包。
// 复制/编辑不受影响：span 只包文字节点，textContent 不变，编辑读的是 chat 数据。

const PAIRS = [
    ['「', '」'], ['『', '』'], ['“', '”'], ['‘', '’'], ['《', '》'],
];
const MAX_QUOTE_LEN = 600;
const SKIP_SELECTOR = 'code, pre, blockquote, textarea, script, style, q, .applecore-quote';

function findQuotes(text) {
    const ranges = [];
    let i = 0;
    while (i < text.length) {
        let matched = false;
        for (const [open, close] of PAIRS) {
            if (text[i] !== open) continue;
            const end = text.indexOf(close, i + 1);
            if (end > i + 1 && end - i <= MAX_QUOTE_LEN && !text.slice(i, end).includes('\n\n')) {
                ranges.push([i, end + 1]);
                i = end + 1;
                matched = true;
            }
            break;
        }
        if (!matched) i += 1;
    }
    return ranges;
}

function unwrap(root) {
    root.querySelectorAll('.applecore-quote').forEach((span) => {
        span.replaceWith(document.createTextNode(span.textContent));
    });
    root.normalize();
}

function wrapTextNode(node) {
    const ranges = findQuotes(node.nodeValue);
    if (!ranges.length) return;
    const frag = document.createDocumentFragment();
    let pos = 0;
    for (const [start, end] of ranges) {
        if (start > pos) frag.append(document.createTextNode(node.nodeValue.slice(pos, start)));
        const span = document.createElement('span');
        span.className = 'applecore-quote';
        span.textContent = node.nodeValue.slice(start, end);
        frag.append(span);
        pos = end;
    }
    if (pos < node.nodeValue.length) frag.append(document.createTextNode(node.nodeValue.slice(pos)));
    node.replaceWith(frag);
}

function processMesText(el) {
    unwrap(el);
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            if (!node.nodeValue || !/[「『“‘《]/.test(node.nodeValue)) return NodeFilter.FILTER_REJECT;
            if (node.parentElement?.closest(SKIP_SELECTOR)) return NodeFilter.FILTER_REJECT;
            return NodeFilter.FILTER_ACCEPT;
        },
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach(wrapTextNode);
}

export function createQuoteWrapper() {
    let observer = null;
    let flushTimer = null;
    let applying = false;
    let enabled = false;
    let generating = false;
    let unsubEvents = null;
    let holdCheckTimer = null;
    const ready = new Set();   // 已静默、等 flush 包的楼层
    const timers = new Map();  // el -> 尾随去抖 timer
    const held = new Set();    // 生成期间押后的流式楼层

    const scheduleFlush = () => {
        if (flushTimer) return;
        flushTimer = setTimeout(flush, 50);
    };

    // 观察器报脏走这里：尾随去抖，楼层还在变就一直往后推
    const markDirty = (el) => {
        clearTimeout(timers.get(el));
        timers.set(el, setTimeout(() => {
            timers.delete(el);
            ready.add(el);
            scheduleFlush();
        }, 250));
    };

    // 主动刷新（开聊天/改方案）不等去抖，立刻排队
    const markReady = (el) => {
        clearTimeout(timers.get(el));
        timers.delete(el);
        ready.add(el);
        scheduleFlush();
    };

    const streamingEl = () => {
        const all = document.querySelectorAll('#chat .mes_text');
        return all[all.length - 1] ?? null;
    };

    // 生成结束事件万一漏了，押后的楼层不能永远不包：定期问一次 isGenerating
    const armHoldCheck = () => {
        if (holdCheckTimer) return;
        holdCheckTimer = setTimeout(() => {
            holdCheckTimer = null;
            if (!held.size) return;
            let still = true;
            try {
                const fn = window.SillyTavern?.getContext?.()?.isGenerating;
                if (typeof fn === 'function') still = !!fn();
            } catch { /* 问不到就信事件，继续等 */ }
            if (!still) releaseHeld();
            else armHoldCheck();
        }, 2000);
    };

    function releaseHeld() {
        generating = false;
        held.forEach((el) => ready.add(el));
        held.clear();
        if (ready.size) scheduleFlush();
    }

    function flush() {
        flushTimer = null;
        if (!enabled) { ready.clear(); return; }
        const stream = generating ? streamingEl() : null;
        const batch = [];
        for (const el of ready) {
            if (batch.length >= 40) break;
            ready.delete(el);
            if (el === stream) { held.add(el); continue; }
            batch.push(el);
        }
        if (held.size) armHoldCheck();
        applying = true;
        try {
            for (const el of batch) {
                if (el.isConnected) processMesText(el);
            }
        } finally {
            // 自触发的 mutation 在微任务后才送达，下一帧再解除标记
            setTimeout(() => { applying = false; }, 0);
        }
        if (ready.size) scheduleFlush();
    }

    const markAll = () => {
        document.querySelectorAll('#chat .mes_text').forEach(markReady);
    };

    const subscribeEvents = () => {
        if (unsubEvents) return;
        try {
            const st = window.SillyTavern?.getContext?.();
            const types = st?.eventTypes ?? {};
            const on = (name, fn) => { try { st?.eventSource?.on?.(name, fn); } catch { /* ignore */ } };
            const off = (name, fn) => { try { st?.eventSource?.removeListener?.(name, fn); } catch { /* ignore */ } };
            const started = (_type, _options, dryRun) => { if (!dryRun) generating = true; };
            const ended = () => releaseHeld();
            const pairs = [
                [types.GENERATION_STARTED || 'generation_started', started],
                [types.GENERATION_ENDED || 'generation_ended', ended],
                [types.GENERATION_STOPPED || 'generation_stopped', ended],
                [types.CHAT_CHANGED || 'chat_changed', ended],
            ];
            pairs.forEach(([name, fn]) => on(name, fn));
            unsubEvents = () => pairs.forEach(([name, fn]) => off(name, fn));
            // 模块在生成中途被打开时，STARTED 已经错过了，补问一次
            if (typeof st?.isGenerating === 'function' && st.isGenerating()) generating = true;
        } catch { /* 事件接不上就只靠尾随去抖兜底 */ }
    };

    return {
        start() {
            if (observer) { enabled = true; return; }
            enabled = true;
            const chat = document.getElementById('chat');
            if (!chat) return;
            subscribeEvents();
            observer = new MutationObserver((mutations) => {
                if (applying || !enabled) return;
                for (const m of mutations) {
                    const el = (m.target.nodeType === 1 ? m.target : m.target.parentElement)?.closest?.('.mes_text');
                    if (el && chat.contains(el)) markDirty(el);
                    m.addedNodes?.forEach((n) => {
                        if (n.nodeType !== 1) return;
                        if (n.classList?.contains('mes_text')) markDirty(n);
                        n.querySelectorAll?.('.mes_text').forEach(markDirty);
                    });
                }
            });
            observer.observe(chat, { childList: true, subtree: true, characterData: true });
            markAll();
        },
        refresh: markAll,
        stop() {
            enabled = false;
            generating = false;
            observer?.disconnect();
            observer = null;
            unsubEvents?.();
            unsubEvents = null;
            if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
            if (holdCheckTimer) { clearTimeout(holdCheckTimer); holdCheckTimer = null; }
            timers.forEach((t) => clearTimeout(t));
            timers.clear();
            ready.clear();
            held.clear();
            document.querySelectorAll('#chat .mes_text').forEach(unwrap);
        },
    };
}
