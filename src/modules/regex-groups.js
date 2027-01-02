// 模块：正则分组 —— 给酒馆正则的三个列表（全局 / 预设 / 角色）加分组（分段模型）。
// 视觉顺序 = 执行顺序；分组数据按 scope 存（全局/角色存扩展设置，预设存预设自身），
// 可自动迁移柏宝箱的正则分组。实现拆在 src/regex/ 下：st.js（三个 scope 的数据
// 通道）、state.js（分组数据+整组开关遮罩）、list.js（三列表的装饰+拖拽）。
import { makeAdapters } from '../regex/st.js';
import { initRegexLists } from '../regex/list.js';
import { initRegexPopupViewport } from '../regex/popup-viewport.js';

export default {
    id: 'regex-groups',
    title: '正则分组',
    desc: '给正则脚本分组：拖拽排序、整组开关、折叠；全局 / 预设 / 角色三个列表各自一份，导出自带分组标签、导入自动重建',
    category: '分组',
    fields: [],
    init(ctx) {
        const adapters = makeAdapters(ctx.extensionSettings);
        const destroyLists = initRegexLists({ adapters });
        const destroyPopupViewport = initRegexPopupViewport();
        return () => { destroyLists(); destroyPopupViewport(); };
    },
};
