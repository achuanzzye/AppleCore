import { initWorldbookUi } from '../wi/list.js';

// 世界书界面（重写版）：原生条目列表藏起来，换自绘卡片 + 编辑器
// （排版照 st-mate），数据走 loadWorldInfo/saveWorldInfo。
// 与「世界书管理」分工：那个管跨书的条目开关治理（魔法棒抽屉），
// 这个管单本书里的条目浏览与编辑。
export default {
    id: 'worldbook-ui',
    title: '世界书界面',
    desc: '世界书条目列表与编辑重构：卡片式列表（开关/状态胶囊/位置标/标题/正文预览），展开编辑标题、触发方式、关键字与正文（CodeMirror 高亮），其余参数收进「其他设置」折叠；改动自动保存。',
    category: '界面',
    section: '页面',
    fields: [],
    init(ctx) {
        return initWorldbookUi({ isEnabled: () => ctx.enabled });
    },
};
