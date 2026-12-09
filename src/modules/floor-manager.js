// 模块：楼层管理器 —— 魔法棒菜单入口，body 级窗口管理聊天楼层：
// 列表（搜索/筛选/分页/展开预览）+ 整层编辑（CodeMirror + 查找替换）
// + 隐藏/显示 + 只删一层。本体不存数据，是 chat 数组的实时视图。
// 实现拆在 src/floor/ 下：st.js（酒馆 API 访问）、list.js（窗口+列表）、
// editor.js（整层编辑页）。与脚本的段落编辑器（/bjq）分工：那边是段落
// 粒度，这边是整层粒度，不重复。
import { initFloorManager } from '../floor/list.js';

export default {
    id: 'floor-manager',
    title: '楼层管理器',
    desc: '魔法棒菜单打开：楼层列表、整层编辑、查找替换、隐藏、单层删除',
    category: '工具',
    fields: [],
    init(ctx) {
        return initFloorManager({ isEnabled: () => ctx.enabled });
    },
};
