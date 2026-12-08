// 世界书管理：把第三方脚本「世界书管理」（桃mini）的核心功能合并进插件——
// 参与控制 / 本聊天覆盖 / 全局世界书（原脚本的开场白配置用户不用，不做）。
// 魔法棒菜单打开抽屉窗口（与楼层管理器同形态）；引擎在切角色/切聊天时
// 自动把本聊天覆盖写回条目开关。实现见 src/wb/。
import { initWorldbookManager } from '../wb/list.js';

export default {
    id: 'worldbook-manager',
    title: '世界书管理',
    desc: '魔法棒菜单打开：参与控制、本聊天覆盖、全局世界书条目开关管理',
    category: '世界书',
    fields: [],
    init(ctx) {
        return initWorldbookManager({ isEnabled: () => ctx.enabled });
    },
};
