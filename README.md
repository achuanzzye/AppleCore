# AppleCore

SillyTavern / TauriTavern 扩展：把预设分组、世界书界面、楼层管理等功能做成可按模块开关的插件。

## 安装

在酒馆的「扩展」页 →「安装扩展」里填入本仓库地址：

```
https://github.com/achuanzzye/AppleCore
```

安装后在扩展页底部的「AppleCore」抽屉里按模块开关功能。

## 结构

```
index.js              入口：加载设置、生成面板、注入样式、启停模块生命周期
settings.html         设置面板骨架
style.css             设置面板样式 + 预设分组样式
src/core/panel.js     面板渲染：顶部导航栏按分类切换，每个模块一行开关 + 选项
src/modules/index.js  模块注册表
src/modules/*.js      各功能模块（薄壳：声明 + init/destroy）
src/preset/*.js       预设分组的实现（API 访问 / 数据 / 列表装饰 / 自动保存）
script/AppleCore.json 早期的酒馆助手脚本版（未迁移的功能仍在这里，与插件功能不重复）
```

## 模块契约

新增模块：在 `src/modules/` 下新建文件并导出一个对象，然后到 `src/modules/index.js` 注册。

```js
export default {
    id: 'my-module',            // 唯一标识，同时用作设置存储的键
    title: '模块名',
    desc: '一句话说明',
    category: '界面',            // 导航标签名，相同分类的模块会排在一起
    fields: [                   // 可选项，类型为 checkbox 或 text
        { key: 'opt', label: '选项名', type: 'checkbox', default: true },
    ],
    css: (options) => '…',      // 可选：返回样式文本，模块启用时才注入。纯样式小功能用它就够
    init(ctx) {                 // 可选：需要动 DOM / 绑事件的功能实现它
        // ……启动逻辑……
        return () => { /* 清理函数（也可以不返回，改用下面的 destroy） */ };
    },
    destroy() { /* 可选：模块被关掉时调用，须撤销 init 的全部痕迹（不删用户数据） */ },
};
```

`init(ctx)` 的 ctx：

| 字段 | 说明 |
|---|---|
| `ctx.settings` | 本模块的选项对象。面板改动会原地更新它，动作发生时读即为最新值 |
| `ctx.extensionSettings` | 整个 AppleCore 的扩展设置对象（活引用），可往上挂模块自己的持久数据 |
| `ctx.enabled` | getter，本模块当前是否启用 |
| `ctx.root` | getter，设置面板根元素 `#applecore_settings` |
| `ctx.saveSettings()` | 保存整个扩展设置（已防抖） |

生命周期：面板建好后，已启用模块的 `init` 被调用；面板里关掉开关 → 清理函数/`destroy()`；重新打开 → 再次 `init`。`css()` 的注入与生命周期无关，仍由入口统一按开关合并。

## 预设分组

给 Chat Completion（OpenAI）预设的条目列表加分组。面板里开「预设分组」即生效，选项里可关「编辑预设后自动保存」。

**数据存哪**：分组数据写进当前预设自身——`oai_settings.extensions.applecore.presetPromptGroups`，结构 `{ groups: [{id, name, order, collapsed, enabled}], prompts: { 条目id: {groupId} } }`。所以分组随预设的导出/导入/重命名一起走，每个预设一份。若发现柏宝箱的旧数据（`extensions.baibaiToolkit.presetPromptGroups`）而我们的为空，会自动采纳一次。若实在拿不到预设的设置对象（个别 TT 版本），降级存到扩展设置 `presetGroupsFallback[预设名]` 并在控制台打警告——这种情况下导出预设不会带走分组。

**分段模型**：一个组 = 条目顺序里的一段连续条目，列表里看到的顺序就是实际发送顺序。条目入组 = 真的挪到那一段里。首次对某个预设启用时，会做一次稳定归位把同组成员聚拢（不改成员之间的相对顺序）。

**组开关是遮罩**：关组不会改成员自己的开关。实现上，关组时把成员在 `prompt_order` 里的 `enabled` 压为 `false`（ST 只认这一层），同时把成员原本的开关记在 `prompts[条目id].ownEnabled` 里；重新开组时按账本原样恢复。组关着的时候单独点某个成员的开关，翻转的是它的账本值，条目本身保持关闭，组打开后生效。

**怎么用**：列表上方有「新建分组」；每个条目右侧多一个分组按钮，菜单里有「移动到分组 / 移出分组 / 以此条目创建分组 / 上移 / 下移」；分组头上有折叠箭头、点名字重命名、删除（条目保留、回未分组）、整组开关和拖柄。

**拖拽**：不自制拖拽、不引第三方库。用酒馆原生就挂在列表上的 jQuery UI sortable：条目随便拖，松手后按 DOM 位置重算归属（位置式）；拖分组头会把整段成员一起搬。保险起见，分组头上的整组上下移箭头常驻（原生 sortable 若不认分组头，拖头拖不动时用箭头），条目菜单里也有上下移；若某个版本里列表上连原生 sortable 都没有，分组照样能用。这是刻意绕开柏宝箱那套手写指针拖拽（它那套预设拖动是坏的）做的选择。

**切换预设不坏**：我们只装饰原生列表——不补丁 `promptManager` 的渲染方法、不替换列表元素、不拦原生重渲染。切预设时 ST 自己刷新条目，我们随后按新预设的分组重新装饰。柏宝箱的分组会把切预设后的列表刷新弄坏，就是因为它全接管了列表渲染，我们不走那条路。

**自动保存**：ST 本身不会自动保存预设（改完条目或参数，切走就丢）。开启后（默认开），这些动作后会防抖 1 秒替你点一次「更新预设」按钮：条目编辑弹窗保存、条目开关、拖拽排序、预设参数区的任何改动、以及分组自身的改动。生成中会跳过并在 3 秒后重试一次。注意：如果 ST 对「更新预设」弹覆盖确认框，那是 ST 的原生行为，需要你点一下确认；我们不补丁弹窗去压它。

**已知限制**：尚未在真实 ST / TT 里实测（开发环境没有酒馆本体）。`promptManager` 没有稳定的全局入口，拿不到时顺序层降级为纯 DOM 模式（顺序读 DOM、开关读条目的 disabled 类），分组功能仍可用，但遮罩的账本恢复依赖 `prompt_order` 活数组，降级模式下组开关只做视觉压暗、不改发送行为——实测后按结果再收紧。批量移动 v1 不做。

## 参考项目

以下项目只用于参考交互和界面设计，不复制代码：

- [ST-BaiBai-Tools](https://github.com/baibai-git/ST-BaiBai-Tools)：分组、世界书、楼层管理器的界面
- [st-mate](https://github.com/ayan-atelier/st-mate)：接口页、角色详情页、世界书页的界面
