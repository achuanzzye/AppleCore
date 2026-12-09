import { initWorldbookUi } from '../wi/list.js';

// 世界书界面：重排 ST 原生世界书编辑器的条目列表（只装饰，不接管渲染）。
// 与「世界书管理」分工：那个管跨书的条目开关治理（魔法棒抽屉），
// 这个只管原生编辑器里列表的观感——排版舒展化 + 状态胶囊。
export default {
    id: 'worldbook-ui',
    title: '世界书界面',
    desc: '原生世界书条目列表排版重构：参数不再挤成一行、不再横滚；🔵🟢🔗 状态下拉换成圆点标签胶囊，点按切换常驻/关键词，向量态走菜单选。',
    category: '世界书',
    fields: [],
    init(ctx) {
        return initWorldbookUi({ isEnabled: () => ctx.enabled });
    },
};
