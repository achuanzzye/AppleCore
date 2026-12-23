// 引号文字包裹：把 .mes_text 里成对引号包成 span.applecore-quote，
// 供引用字体/颜色/装饰 CSS 命中。markdown > 引用块（blockquote）不碰。
//
// 性能约束（TT 聊天 DOM 虚拟化下）：
// - 只观察 #chat 子树，回调里只收集「脏的 .mes_text」进 Set，300ms 防抖后处理；
// - 每次最多处理 40 个楼层正文，多的留到下一轮；
// - 自己改 DOM 会再触发观察器：用 applying 标记吞掉自触发的那一轮；
// - 流式输出时同一楼层反复变脏：处理前先拆掉旧包裹再重包，幂等。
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
    let timer = null;
    let applying = false;
    let enabled = false;
    const dirty = new Set();

    const schedule = () => {
        if (timer) return;
        timer = setTimeout(flush, 300);
    };

    function flush() {
        timer = null;
        if (!enabled) { dirty.clear(); return; }
        const batch = [...dirty].slice(0, 40);
        batch.forEach((el) => dirty.delete(el));
        applying = true;
        try {
            for (const el of batch) {
                if (el.isConnected) processMesText(el);
            }
        } finally {
            // 自触发的 mutation 在微任务后才送达，下一帧再解除标记
            setTimeout(() => { applying = false; }, 0);
        }
        if (dirty.size) schedule();
    }

    const markAll = () => {
        document.querySelectorAll('#chat .mes_text').forEach((el) => dirty.add(el));
        schedule();
    };

    return {
        start() {
            if (observer) return;
            enabled = true;
            const chat = document.getElementById('chat');
            if (!chat) return;
            observer = new MutationObserver((mutations) => {
                if (applying || !enabled) return;
                for (const m of mutations) {
                    const el = (m.target.nodeType === 1 ? m.target : m.target.parentElement)?.closest?.('.mes_text');
                    if (el && chat.contains(el)) dirty.add(el);
                    m.addedNodes?.forEach((n) => {
                        if (n.nodeType !== 1) return;
                        if (n.classList?.contains('mes_text')) dirty.add(n);
                        n.querySelectorAll?.('.mes_text').forEach((x) => dirty.add(x));
                    });
                }
                if (dirty.size) schedule();
            });
            observer.observe(chat, { childList: true, subtree: true, characterData: true });
            markAll();
        },
        refresh: markAll,
        stop() {
            enabled = false;
            observer?.disconnect();
            observer = null;
            if (timer) { clearTimeout(timer); timer = null; }
            dirty.clear();
            document.querySelectorAll('#chat .mes_text').forEach(unwrap);
        },
    };
}
