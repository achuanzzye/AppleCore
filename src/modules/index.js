// 功能模块注册表：新增功能时在这里加一行
// 模块约定：
//   id / title / desc / category  —— 面板展示用，category 同时决定它在哪个导航标签下
//   section  —— 可选。同一标签下的小节标题
//   defaultEnabled —— 可选。false 表示默认关（不写默认开）
//   fields   —— 可配置项，类型 checkbox / text / select，值为模块自己的选项（面板里读写）
//   css      —— 可选。(options) => 样式文本；模块启用时才会注入，纯样式的小功能用它就够
//   init     —— 可选。init(ctx) 在模块启用时调用（面板建好后、或开关从关到开时）。
//               可以返回一个清理函数；不返回时关闭模块会调用 destroy()。
//   destroy  —— 可选。模块被关掉时调用，必须把 init 做过的事全部撤销
//               （删 DOM、解绑监听、停观察器），但不要删用户数据。
//
// ctx = {
//   settings,          // 本模块的选项对象（面板改动原地更新，动作时读即为最新值）
//   extensionSettings, // 整个 AppleCore 的扩展设置对象（活引用）
//   enabled,           // getter：本模块当前是否启用
//   root,              // getter：设置面板根元素 #applecore_settings
//   saveSettings,      // () => 保存整个扩展设置（已防抖）
// }
import presetGroups from './preset-groups.js';
import regexGroups from './regex-groups.js';
import codeEditor from './code-editor.js';
import floorManager from './floor-manager.js';
import worldbookManager from './worldbook-manager.js';
import worldbookUi from './worldbook-ui.js';
import apiStudio from './api-studio.js';
import charDetail from './char-detail.js';
import generationNotify from './generation-notify.js';
import keepAlive from './keep-alive.js';
import typography from './typography.js';

export const MODULES = [
    presetGroups,
    regexGroups,
    codeEditor,
    floorManager,
    worldbookManager,
    worldbookUi,
    apiStudio,
    charDetail,
    generationNotify,
    keepAlive,
    typography,
];
