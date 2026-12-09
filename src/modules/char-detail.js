// 角色卡详情页：编辑抽屉顶部换成自绘舞台（大图/名字/动作/世界书卡/预设快照卡），
// 高级定义弹窗只留作者注释；打开绑了快照的角色时自动切预设并恢复条目开关。
import { initCharDetail } from '../char/ui.js';

export default {
    id: 'char-detail',
    title: '角色卡详情页',
    desc: '角色编辑页顶部大图舞台 + 角色世界书绑定 + 预设快照（打开角色自动切预设、恢复条目开关）；高级定义只留作者注释',
    category: '界面',
    section: '页面',
    fields: [],
    init(ctx) {
        return initCharDetail({ isEnabled: () => ctx.enabled, pluginCtx: ctx });
    },
};
