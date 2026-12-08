// 楼层管理器：酒馆访问层。一切 getContext 访问收在这里，全部特性检测，
// 拿不到就返回 null / false，上层据此禁用对应动作而不是白屏（沿用 preset/st.js 的风格）。

export function getCtx() {
    try {
        return window.SillyTavern?.getContext?.() ?? null;
    } catch {
        return null;
    }
}

/** @returns {Array|null} chat 数组活引用；不在聊天里时为空数组或 null */
export function getChat() {
    const ctx = getCtx();
    return Array.isArray(ctx?.chat) ? ctx.chat : null;
}

export function getChatId() {
    try {
        return getCtx()?.getCurrentChatId?.() ?? null;
    } catch {
        return null;
    }
}

/** 生成中判断：getContext 没有可靠暴露，用停止按钮可见性兜底（与 preset/autosave 同法） */
export function isGenerating() {
    const stop = document.querySelector('#mes_stop');
    if (stop) {
        const style = getComputedStyle(stop);
        if (style.display !== 'none' && style.visibility !== 'hidden') return true;
    }
    return false;
}

export function toast(type, message) {
    const t = window.toastr?.[type];
    if (typeof t === 'function') t.call(window.toastr, message);
}

export async function execSlash(command) {
    const ctx = getCtx();
    if (typeof ctx?.executeSlashCommandsWithOptions !== 'function') return false;
    try {
        await ctx.executeSlashCommandsWithOptions(command, { handleExecutionErrors: true, source: 'AppleCore 楼层管理器' });
        return true;
    } catch {
        return false;
    }
}

export function hasSlash() {
    return typeof getCtx()?.executeSlashCommandsWithOptions === 'function';
}

/** 把原文渲染成展示用 HTML（列表展开预览）；拿不到格式化函数时退回转义纯文本 */
export function formatMessage(text, message, index) {
    const ctx = getCtx();
    if (typeof ctx?.messageFormatting === 'function') {
        try {
            return ctx.messageFormatting(text, message.name ?? '', !!message.is_system, !!message.is_user, index);
        } catch { /* 落到纯文本兜底 */ }
    }
    const div = document.createElement('div');
    div.textContent = text ?? '';
    return div.innerHTML.replace(/\n/g, '<br>');
}

function eventType(ctx, key, fallback) {
    return ctx?.eventTypes?.[key] ?? fallback;
}

async function emit(ctx, key, fallback, ...args) {
    try {
        await ctx?.eventSource?.emit?.(eventType(ctx, key, fallback), ...args);
    } catch { /* 事件失败不挡主流程 */ }
}

/**
 * 整层文本保存协议（柏宝砚/旧版楼层目录共识）：
 * 并发校验（聊天没切、原文没被别人改）→ 写 mes 并同步 swipes → tainted →
 * MESSAGE_EDITED → updateMessageBlock → MESSAGE_UPDATED → saveChat；失败回滚。
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
export async function saveFloorText(index, newText, originalText, chatIdAtOpen) {
    const ctx = getCtx();
    const chat = getChat();
    if (!ctx || !chat) return { ok: false, reason: '拿不到当前聊天' };
    if (getChatId() !== chatIdAtOpen) return { ok: false, reason: '当前聊天已经切换，请重新打开' };
    const message = chat[index];
    if (!message) return { ok: false, reason: '这一层已经不存在了' };
    if (message.mes !== originalText) return { ok: false, reason: '这一层的内容已经变化，请重新打开' };

    const hadSwipes = Array.isArray(message.swipes) && message.swipes.length > 0;
    const swipeId = message.swipe_id ?? 0;
    const oldSwipe = hadSwipes ? message.swipes[swipeId] : undefined;
    try {
        message.mes = newText;
        if (hadSwipes) message.swipes[swipeId] = newText;
        if (ctx.chatMetadata) ctx.chatMetadata.tainted = true;
        await emit(ctx, 'MESSAGE_EDITED', 'message_edited', index);
        if (typeof ctx.updateMessageBlock === 'function') {
            try { ctx.updateMessageBlock(index, message); } catch { /* 不在 DOM 里也无妨 */ }
        }
        await emit(ctx, 'MESSAGE_UPDATED', 'message_updated', index);
        await ctx.saveChat?.();
        return { ok: true };
    } catch {
        message.mes = originalText;
        if (hadSwipes) message.swipes[swipeId] = oldSwipe;
        return { ok: false, reason: '保存失败，已回滚' };
    }
}

/**
 * 只删一层。首选酒馆自己的 /cut（它会把未渲染的楼层先加载进 DOM 再走
 * deleteMessage，索引重排、事件、保存都由酒馆兜底；ctx.deleteMessage 对
 * 未渲染楼层会静默不删，不能直接用）。斜杠通道不可用时退回手动拼接：
 * splice → tainted → MESSAGE_DELETED → printMessages 重渲染 → saveChat。
 */
export async function deleteSingleFloor(index) {
    const ctx = getCtx();
    const chat = getChat();
    if (!ctx || !chat || !chat[index]) return false;
    if (await execSlash(`/cut ${index}`)) {
        // /cut 失败时（如酒馆弹了警告）chat 不会变；用长度校验结果
        return true;
    }
    try {
        chat.splice(index, 1);
        if (ctx.chatMetadata) ctx.chatMetadata.tainted = true;
        await emit(ctx, 'MESSAGE_DELETED', 'message_deleted', chat.length);
        if (typeof ctx.printMessages === 'function') await ctx.printMessages();
        await ctx.saveChat?.();
        return true;
    } catch {
        return false;
    }
}

/**
 * 隐藏/显示一层：不用 /hide、/unhide 斜杠命令——那会触发酒馆自己的通知，
 * 频繁切换时一直弹，用户嫌烦。改走数据层（与 ST 内部 hideChatMessageRange
 * 同姿势）：翻 is_system → 同步在屏 DOM 的 is_system 属性 → updateMessageBlock
 * → saveChat，全程无通知。
 */
export async function setFloorHidden(index, hidden) {
    const ctx = getCtx();
    const chat = getChat();
    if (!ctx || !chat || !chat[index]) return false;
    const message = chat[index];
    message.is_system = hidden;
    if (ctx.chatMetadata) ctx.chatMetadata.tainted = true;
    const node = document.querySelector(`#chat .mes[mesid="${index}"]`);
    if (node) node.setAttribute('is_system', String(hidden));
    if (typeof ctx.updateMessageBlock === 'function') {
        try { ctx.updateMessageBlock(index, message); } catch { /* 不在 DOM 里也无妨 */ }
    }
    try {
        await ctx.saveChat?.();
        return true;
    } catch {
        return false;
    }
}
