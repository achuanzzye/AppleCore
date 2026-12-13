// 模块：代码编辑器 —— 把酒馆各处的长文本框升级为带语法高亮的编辑器。
// 编辑器本体是自带的 CodeMirror 6（lib/cm-editor.js，懒加载），工具条、查找
// 替换、主题配色照 TauriTavern 的实现，另加 TT 没有的语法高亮（CSS/JSON 语言
// 包 + {{宏}}/HTML 标签/$替换记号标记）。挂载契约照 TT：隐藏原 textarea、
// 内容写回原框，酒馆保存逻辑无感。实现拆在 src/editor/ 下：mount.js（挂载层）、
// sites.js（挂载点与生命周期）。
// 注意：需先在 TT 设置里关闭 TT 自带编辑器；某处已有 TT 编辑器时我们会跳过。
import { initSites } from '../editor/sites.js';

export default {
    id: 'code-editor',
    title: '代码编辑器',
    desc: '长文本框换成带语法高亮的编辑器（需先关掉 TT 自带编辑器）',
    category: '界面',
    section: '编辑器',
    fields: [
        { key: 'worldBook', label: '世界书内容', type: 'checkbox', default: true },
        { key: 'preset', label: '预设条目编辑', type: 'checkbox', default: true },
        { key: 'regex', label: '正则替换 / 修剪', type: 'checkbox', default: true },
        { key: 'quickReply', label: '快速回复', type: 'checkbox', default: true },
        { key: 'description', label: '角色描述', type: 'checkbox', default: true },
        { key: 'persona', label: '人设描述', type: 'checkbox', default: true },
        { key: 'customCss', label: '自定义 CSS', type: 'checkbox', default: true },
        { key: 'taScript', label: '酒馆助手脚本', type: 'checkbox', default: true },
    ],
    init(ctx) {
        return initSites({ siteEnabled: key => ctx.settings[key] !== false });
    },
};
