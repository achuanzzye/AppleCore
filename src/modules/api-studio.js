// API 工作台：在原生 API 抽屉里自绘连接（连接配置）管理 + 主对话模型选择，
// 排版照 st-mate「API 与模型工作台」（用户图），只做常用 5 个来源、不做副通道。
// 密钥只存 ST 保险箱的 secretId，绝不明文落盘。实现见 src/api/。
import { initApiStudio } from '../api/ui.js';

export default {
    id: 'api-studio',
    title: 'API 工作台',
    desc: 'API 抽屉里换成连接快切 + 模型选择（通用接口 / Claude / OpenRouter / AI Studio / Vertex）',
    category: '界面',
    section: '页面',
    fields: [],
    init(ctx) {
        return initApiStudio({ isEnabled: () => ctx.enabled });
    },
};
