// 模块：预设分组 —— 给 Chat Completion 预设的条目列表加分组（分段模型）。
// 数据存进预设自身 extensions.applecore.presetPromptGroups，随预设导出走；
// 实现拆在 src/preset/ 下：st.js（酒馆 API 访问）、state.js（分组数据+遮罩）、
// list.js（原生列表装饰+拖拽）、autosave.js（编辑后自动保存预设）。
import { GroupState, setFallbackStore } from '../preset/state.js';
import { initList } from '../preset/list.js';
import { initAutosave } from '../preset/autosave.js';

export default {
    id: 'preset-groups',
    title: '预设分组',
    desc: '给预设条目分组：拖拽排序、整组开关、折叠；数据存在预设里',
    category: '预设',
    fields: [
        { key: 'autoSave', label: '编辑预设后自动保存', type: 'checkbox', default: true },
    ],
    init(ctx) {
        // 兜底存储就挂在扩展设置上（拿不到预设对象时才用，见 state.js）
        setFallbackStore(ctx.extensionSettings);

        const state = new GroupState();
        const autosave = initAutosave({ isEnabled: () => ctx.enabled && ctx.settings.autoSave !== false });
        const destroyList = initList({ state, autosave });

        return () => {
            destroyList();
            autosave.destroy();
        };
    },
};
