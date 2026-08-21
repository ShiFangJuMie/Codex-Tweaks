<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="Codex Tweaks：在不修改 Codex 的前提下，为 Codex Desktop 补上可配置的体验增强">
</p>

<p align="center">
  <strong>在不侵入 Codex 的前提下，为它补上更多好用的体验。</strong><br>
  独立运行 · 只连接本机 · 优先复用 Codex 原生能力
</p>

## 关于 Codex Tweaks

Codex Tweaks 是一个面向 **Codex Desktop** 的非侵入式体验增强项目。

它以独立宿主进程运行，通过 Chrome DevTools Protocol（CDP）连接本机 Codex，在**不修改应用安装包、不替换原生状态、不读取对话内容**的前提下，为 Codex 补充可配置的模型轮换、轮次导航和增强设置等体验。

当前版本首先解决键盘工作流中的高频摩擦，但项目的定位不是某一块专用键盘，也不只是快捷键工具。它关注的是：哪些体验可以在边界清楚、失败安全、易于撤除的前提下，作为 Codex 的额外增强层存在。

项目最初源于 [KB-W908](https://github.com/ShiFangJuMie/KB-W908)——一块辅助使用 Codex 的实体键盘。硬件负责形成肌肉记忆，Codex Tweaks 负责补齐软件体验；两者没有绑定关系，普通键盘、宏键盘、Stream Deck 或其他能发送标准组合键的设备都可以使用。

## 适合谁

Codex Tweaks 适合：

- 经常在多个模型之间切换，或需要在长对话中快速跳转的 Codex Desktop 用户；
- 希望用普通键盘、宏键盘或 Stream Deck 固化高频操作的人；
- 不愿修改 Codex 安装包，也不希望第三方工具自行维护一套 Codex 状态的人；
- 希望通过普通 macOS 应用安装，不想准备 Node.js 或使用终端的人。

如果你需要系统级全局快捷键、完全基于公开扩展 API 的稳定性，或开箱即用的跨平台安装包，当前版本还不适合你。Codex Desktop 更新后，内部兼容接口仍可能需要重新适配。

## 当前功能

| 功能 | 默认操作 | 用户得到什么 |
| --- | --- | --- |
| 模型轮换 | `Ctrl` + `Alt` + `M` | 在自己启用的模型范围内顺序切换，原生模型菜单不会显示在屏幕上 |
| 上一轮对话 | `Ctrl` + `Alt` + `↑` | 跳到上一条用户消息，快速回看长对话 |
| 下一轮对话 | `Ctrl` + `Alt` + `↓` | 跳到下一条用户消息，继续沿对话推进 |
| 增强设置面板 | Codex 账户菜单 → **设置增强插件** | 重新录制快捷键、筛选轮换模型、开关切换提示 |
| macOS 菜单栏应用 | GitHub DMG | 自带运行环境、自动启动宿主、管理登录项并提供图形化连接状态 |
| macOS 后台服务 | `install.command` | 面向源码用户的兼容安装方式；作为当前用户的 LaunchAgent 运行 |
| 连接诊断 | `doctor` / `status` | 区分 CDP 可用、注入完成和宿主在线等状态 |
| 安全复用与端口避让 | 自动 | 验证进程、监听端口和页面目标；需要启动应用时避开已占用端口 |
| 自动恢复与单实例保护 | 自动 | 页面重载或窗口重建后重新注入，并阻止 Codex Tweaks 重复控制同一目标 |

快捷键按实体键位的 `KeyboardEvent.code` 保存。因此 macOS 上 `Option+M` 即使产生 `µ`，仍会稳定识别为 `Alt+M`。

## 界面预览

增强设置面板直接出现在 Codex 账户菜单中，用于录制快捷键、选择参与轮换的模型，以及查看宿主连接状态。配置保存在用户目录，不写入 Codex 安装包。

<p align="center">
  <img src="./assets/readme/settings-panel.png" width="820" alt="Codex Tweaks 深色增强设置面板，包含快捷键映射、模型轮换选择、宿主状态与保存操作">
</p>

<p align="center"><sub>截图展示的是一组自定义快捷键配置；默认键位以“当前功能”表为准。</sub></p>

## 快速开始

### macOS 推荐：下载 DMG

普通用户只需要 macOS `13.5` 或更高版本和 Codex Desktop，不需要安装 Node.js、npm、Homebrew 或 Xcode。

1. 从 [GitHub Releases](https://github.com/ShiFangJuMie/Codex-Tweaks/releases) 下载与 Mac 架构对应的 DMG；
2. 打开 DMG，把 **Codex Tweaks** 拖到“应用程序”；
3. 首次打开控制面板后等待自动连接；如果 Codex 已经在运行但没有启用增强连接，点击一次“重新打开 Codex”；
4. 连接成功后应用驻留菜单栏，后续登录时自动运行。

DMG 内已经包含固定版本的 Node.js 和全部宿主文件，它们只供 Codex Tweaks 自己使用，不安装到系统、也不读取用户的 Node 环境。

> [!IMPORTANT]
> 项目目前没有 Apple Developer ID 证书。GitHub DMG 使用不需要证书的 ad-hoc 签名，但没有经过 Apple 公证。首次打开时，请在“应用程序”中按住 Control 点击 **Codex Tweaks**，选择“打开”，再确认一次。只应从项目官方 Releases 下载，并核对发布页提供的 SHA-256。

应用首次运行会尝试注册为当前用户的登录项。macOS 如果显示“需要批准”，控制面板会提供按钮直接打开“登录项与扩展”；这项系统授权不能被应用绕过。

卸载时，先在菜单栏应用的“设置”中关闭“登录后自动运行”，退出 Codex Tweaks，再把应用移到废纸篓。用户快捷键配置和日志默认保留，便于以后恢复或排查问题。

> [!IMPORTANT]
> 如果以前运行过 `install.command`，请先用旧版本的 `uninstall.command` 移除 LaunchAgent，再启动菜单栏应用，避免两个后台管理器竞争同一个宿主锁。用户配置和日志会保留。

### 源码安装与命令行兼容方式

开发者仍可使用原有 LaunchAgent 和命令行流程。这种方式需要 Node.js `22.18.0` 或更高版本：

1. 在 Finder 中双击 `install.command`；
2. 等待 Codex 自动启动并显示连接成功；
3. 安装窗口可以关闭，宿主继续在后台运行。

后台服务会复用已经开启增强连接的 Codex；如果 Codex 尚未运行，则自动选择可用端口并启动。如果 Codex 已经运行但没有启用增强连接，服务不会擅自终止正在使用的应用；请完全退出 Codex 后重新运行 `start.command`。

项目根目录提供以下可双击脚本：

| 脚本 | 用途 |
| --- | --- |
| `install.command` | 安装或覆盖更新后台服务，等待 Codex 启动并完成连接 |
| `start.command` | 启动已经安装的服务；需要时自动启动 Codex |
| `stop.command` | 停止服务，但保留安装文件和配置 |
| `status.command` | 查看 LaunchAgent 与配置桥状态 |
| `uninstall.command` | 删除 LaunchAgent 和运行副本；保留配置与日志 |

重新下载或更新源码后，再双击一次 `install.command` 即可原子替换独立运行副本。如果之前通过 `npm start` 在终端运行宿主，请先在那个窗口按 `Ctrl+C`，再安装后台服务，避免两个宿主竞争同一把端口锁。

<details>
<summary><strong>查看后台服务安装位置</strong></summary>

| 内容 | 路径 |
| --- | --- |
| LaunchAgent | `~/Library/LaunchAgents/io.github.codex-tweaks.host.plist` |
| 独立运行副本 | `~/Library/Application Support/CodexTweaks/runtime` |
| 标准日志 | `~/Library/Logs/CodexTweaks/host.log` |
| 错误日志 | `~/Library/Logs/CodexTweaks/host.error.log` |
| 用户配置 | `~/.config/codex-tweaks/config.json` |

安装器只复制运行必需的 `src`、`package.json`、`README.md` 和 `LICENSE`，不会复制 `ref/`、`node_modules/`、解包源码或开发测试文件。卸载会移除 LaunchAgent 与独立运行副本，但保留用户配置和日志。

</details>

### 命令行运行：开发或临时使用

安装开发依赖：

```bash
npm install
```

项目没有生产依赖。TypeScript 只用于开发期静态检查，宿主源码由 Node.js 原生 type stripping 运行。

如果 Codex 尚未运行：

```bash
npm run launch
```

`launch` 会检查 Codex/ChatGPT 主进程。应用未运行时，它从 `9222` 开始寻找可用端口，再启动 Codex；应用已经带 CDP 运行时，则从经过验证的进程启动参数和监听端口发现并复用连接。无论哪条路径，都要验证端口监听者、CDP 协议和 Codex 页面目标后才会注入。

如果 `9222` 已被 Chrome、Playwright 或其他服务占用，自动启动最多向后检查 100 个端口。显式传入 `--port` 时只使用指定端口，不会自动切换：

```bash
node src/host/main.ts launch --port 9333
```

如果 Codex 已由其他工具带 CDP 启动，可以只连接现有实例：

```bash
npm start
```

> [!IMPORTANT]
> 如果 Codex 已经运行但没有启用 CDP，请先完全退出应用，再执行 `npm run launch`。Codex Tweaks 不会擅自终止或重启正在运行的进程。

命令行模式需要保持终端进程运行。连接成功后，在 Codex 中完成设置：

1. 打开 Codex 左下角账户菜单；
2. 选择 **设置增强插件**；
3. 录制快捷键、选择参与轮换的模型；
4. 保存设置并开始使用。

保存时，面板会等待宿主完成写入并返回最终配置。宿主离线时会标明状态并禁用保存；快捷键重复或写入失败时，面板不会提前关闭，也不会显示误导性的成功状态。

## 常用命令

macOS 后台服务：

| 命令 | 用途 |
| --- | --- |
| `npm run service:install` | 安装或原子更新后台服务，等待 Codex 启动并完成连接 |
| `npm run service:start` | 启动已经安装的后台服务；需要时自动启动 Codex |
| `npm run service:stop` | 停止服务，保留安装文件和配置 |
| `npm run service:restart` | 重启后台服务 |
| `npm run service:status` | 查看 LaunchAgent 状态 |
| `npm run service:uninstall` | 移除 LaunchAgent 和运行副本，保留配置与日志 |

连接、启动与诊断：

| 命令 | 用途 |
| --- | --- |
| `npm run launch` | 复用现有 CDP，或在 macOS 上选择可用端口启动 Codex |
| `npm start` | 连接已经启用 CDP 的 Codex |
| `npm run doctor` | 只读检查 Node.js、CDP 目标、注入状态与宿主握手 |
| `npm run status -- --port 9222` | 输出机器可读的 JSON 连接状态 |
| `node src/host/main.ts launch --port 9333` | 只使用指定端口，不自动切换到其他端口 |

`doctor` 不会启动、停止或修改 Codex。`status` 成功时 `host` 为 `ready`；CDP 不可用、宿主未注入或未响应时返回非零退出码。状态格式的 `schemaVersion` 为 `2`，`requestedPort` 区分自动发现和精确端口，`port` 表示最终验证的实际端口。

## 配置

默认配置文件位置：

- macOS/Linux：`~/.config/codex-tweaks/config.json`
- Windows：`%APPDATA%\codex-tweaks\config.json`

可以为任意命令指定独立配置：

```bash
node src/host/main.ts start --config ./config.local.json
```

<details>
<summary><strong>查看完整配置示例</strong></summary>

```json
{
  "version": 1,
  "hotkeys": {
    "cycleModel": "Ctrl+Alt+M",
    "previousTurn": "Ctrl+Alt+ArrowUp",
    "nextTurn": "Ctrl+Alt+ArrowDown"
  },
  "enabledModels": ["gpt-5.6-sol", "gpt-5.6-terra"],
  "showModelToast": true
}
```

`enabledModels` 为空表示跟随 Codex 当前提供的全部模型。设置面板显示友好名称，但保存的是 app-server 返回的稳定模型 ID。旧配置中的显示名称仍可匹配，重新保存后会自然迁移。

</details>

## 工作原理与信任边界

这里的“不侵入”不是说 Codex Tweaks 不与 Codex 交互，而是指它不会改写 Codex 自身，并把控制范围限制在可验证、可撤除的边界内。

| 边界 | Codex Tweaks 的做法 |
| --- | --- |
| 应用文件 | 不修改 Codex 安装包、源码或资源文件 |
| 后台安装 | DMG 应用通过当前用户的登录项运行；源码兼容方式使用当前用户的 LaunchAgent；都不请求管理员权限 |
| 产品状态 | 模型目录读取自 Codex app-server；模型操作交回原生命令，对话导航定位 Codex 自带的用户消息锚点 |
| 进程控制 | 菜单栏应用只在用户点击“重新打开 Codex”后请求正常退出并重开；命令行和后台服务不会终止正在使用的 Codex |
| 网络范围 | 只接受 `127.0.0.1`、`localhost` 或 IPv6 回环地址的 CDP WebSocket；自动启动显式绑定 `127.0.0.1` |
| 目标验证 | 同时验证监听端口归属、CDP 协议与 Codex 页面目标，不连接相似服务 |
| 进程发现 | 只读取进程 ID、父子关系、已知程序路径、调试端口参数和 TCP 监听元数据，不记录或输出完整命令行 |
| 数据范围 | 不读取对话正文，不上传本地文件、日志或配置 |
| 失败策略 | 找不到完整能力或结构指纹时停止，不点击“看起来相似”的元素 |

```text
键盘事件
   │
   ▼
Codex Tweaks 注入适配层
isolated world + Shadow DOM
   │
   ├─ 原生命令：composer.openModelPicker
   ├─ 用户锚点：data-local-conversation-user-anchor
   ├─ 兼容回退：原生导航轨道 / App Action
   └─ 受限 binding：配置、模型目录、宿主探活
                         │
                         ▼
                Codex Tweaks 宿主
         菜单栏应用 / 终端 / LaunchAgent · 本机回环 CDP
```

### 模型轮换

模型列表来自 Codex 自带 app-server 的 `model/list`。切换时，宿主优先打开 Codex 内置模型选择器；注入端只在模型浮层与当前导航项仍然存在时发送方向键和 `Enter`，不发送鼠标坐标。浮层被其他工具关闭时，提交键会被拦截，避免落回编辑器。

### 轮次导航

导航首先使用正文中的用户消息锚点，因为它与“上一轮／下一轮用户对话”的语义直接对应。原生 `windows.timeline.scroll_to_turn` 面向更宽泛的内容 turn，可能只越过一个内部内容块，因此仅作为末级兼容路径；正文锚点不可用时会先尝试原生用户消息导航轨道。用户滚轮、触摸或点击会立即取消输出期间的对齐。

### 设置与宿主

设置面板位于独立 Shadow DOM，通过 `Runtime.addBinding` 把受限请求交给宿主。配置使用原子写入；页面重载或窗口重建后，宿主会等待新目标并重新注入。启动器先用全局短期锁协调不同 `--config` 参数的进程选端口，再为最终配置目录和端口建立宿主锁，阻止 Codex Tweaks 自身重复控制。

macOS 菜单栏应用通过 `SMAppService` 注册当前用户的登录项，并监督包内宿主进程；日志继续写入专属目录。源码兼容方式使用当前用户的 LaunchAgent，运行副本通过 staging 目录和原子重命名完成更新。两种方式共享配置、探活和宿主锁，不能同时作为后台管理器运行。

> [!WARNING]
> CDP 对目标应用具有很高控制权限。请只运行你已经审查和信任的工具，不要把远程调试端口暴露到局域网或公网。

## 与其他 CDP 工具共存

Codex Tweaks 不依赖 Dream Skin 或其他注入工具：

- 只复用能够验证为 Codex/ChatGPT 进程所有、且包含 Codex 页面目标的 CDP；
- 不调用其他工具的进程、配置、脚本或 DOM；
- 使用 `codex-tweaks` 专属 isolated world、DOM 属性、配置路径和宿主锁；
- 模型目录通过本项目独立启动的本地 app-server 会话读取，不调用其他工具的进程或接口；
- 模型操作带有单实例事务锁，避免本项目内部的连续按键互相竞争；
- 不扫描任意本机端口；macOS 只检查已验证应用进程持有的监听端口，自动启动时只对候选端口执行本地绑定测试。

多个工具仍可能同时操作 Codex 的官方模型浮层。Codex Tweaks 会尽量缩短模型事务并在超时后清理状态，但无法要求第三方工具共享同一把事务锁。请为不同工具设置不同快捷键，避免同时触发模型选择。

## 兼容性与限制

当前实现针对 Codex/ChatGPT Desktop `26.810.52044` 中观察到的内部契约开发。Codex 更新可能改变这些契约；适配失败时，对应增强会停止，而不会尝试近似操作。

- macOS 以外的平台暂未提供自动查找和启动 Codex 的命令，也不支持一键后台服务；
- macOS 菜单栏应用和后台服务可以在 Codex 尚未运行时带增强连接启动它；已经普通启动的 Codex 仍需先退出，菜单栏应用会在用户确认后完成这一步；
- 账户菜单的原生“设置”条目没有稳定的专用 `data-*` 标记，只能使用设置快捷键和本地化文本组成结构指纹；
- 模型提交仍依赖官方 `/model` 浮层的 DOM 与键盘导航契约；Codex 大版本更新若改变结构，读取列表仍可工作，切换会尝试兼容回退，也可能需要更新适配器；
- App Actions 是客户端内部兼容接口，不属于公开扩展 API；它只在用户消息锚点和导航轨道都不可用时启用，版本变化仍可能需要更新适配器；
- 快捷键只在 Codex 窗口获得焦点时生效，不注册系统级全局热键。

## 开发

```bash
# 增量编译并运行直接读取工作区源码的 SwiftUI 开发版
npm run app:dev

# 类型检查、注入脚本语法检查和全部测试
npm run check

# 再检查 macOS 构建脚本和 SwiftUI 应用
npm run check:macos

# 构建包含固定 Node.js 运行时的无证书 DMG
npm run app:build

# 只运行测试
npm test

# 只连接已经启用 CDP 的 Codex
npm start
```

`app:dev` 不制作 DMG、不要求应用位于“应用程序”，也不会注册或修改登录项。它在 `.build-cache/macos-dev-app` 组装一个极薄的 Debug `.app`，使用本机 Node.js 直接运行工作区的 `src/`；TypeScript 或注入脚本保存后，开发版会自动重启自己持有的宿主。SwiftUI 源码修改需要结束当前进程并重新运行 `app:dev`，或者在 Xcode 中重新 Build & Run，Swift 的增量编译会复用 `.build-cache/swift-dev`。

启动开发版前，请先退出已经安装的 Codex Tweaks，并停止旧 LaunchAgent。开发版、DMG 应用和旧 LaunchAgent 不应同时管理同一个 Codex 调试连接。

Node 宿主保持零 npm 生产依赖；DMG 构建会把 `macos/NODE_VERSION` 指定的官方 Node.js 二进制和对应许可证放入应用。构建机需要 macOS、Swift 工具链和该固定 Node 版本，不需要 Apple 开发者账号或证书。

维护者推送 `v*` 标签后，GitHub Actions 会分别在 Apple Silicon 与 Intel runner 上执行完整检查，生成两个无证书 DMG，并把合并后的 `SHA256SUMS.txt` 一起发布到对应 GitHub Release。工作流不读取 Apple 签名证书，也不执行公证。

目录结构：

```text
src/
├── host/                  # CDP、目标发现、配置与生命周期
├── injected/index.js     # Codex DOM 适配与 Shadow DOM 界面
└── shared/contracts.ts   # 宿主与注入端共享的数据契约
test/                     # 接口级行为测试
macos/                    # SwiftUI 菜单栏应用、登录项与 Swift 测试
scripts/build-macos-app.sh # 自包含 .app、ad-hoc 签名与 DMG 构建
```

### 适配原则

1. 数据读取优先使用 Codex app-server；只有语义完全匹配时才调用内置命令或 App Actions，否则使用具有明确产品含义的稳定 `data-*` 契约；
2. 不依赖 React Fiber、`__reactProps$` 或压缩后的私有函数名；
3. 找不到完整结构指纹时停止操作，不使用相似元素替代；
4. 所有 Codex DOM 变化集中在注入适配层，不扩散到宿主模块；
5. 新增中文界面文字不得小于 `14px`。

## TODO

- [ ] 修正 Codex 的中文翻译；
- [ ] 增加不依赖签名证书的可验证更新提示；
- [ ] 根据 Codex 的工作状态改变键盘 RGB 灯效；
- [ ] 持续策划更多效率优化功能，欢迎通过 [Issue](https://github.com/ShiFangJuMie/Codex-Tweaks/issues) 提交想法。

## 参与贡献

欢迎提交 Issue 或 Pull Request，尤其是：

- 新版 Codex 的 DOM 兼容信息；
- Windows/Linux 的安全启动适配器；
- 不依赖私有 React 状态的稳定模型标识方案；
- 键盘布局、辅助功能和本地化改进。

提交前请运行 `npm run check`，并说明测试所用的 Codex 版本与操作系统。请勿提交 Codex 安装包、反编译产物、用户配置、对话内容或调试端口抓取数据。

## 项目声明

Codex Tweaks 是非官方社区项目，与 OpenAI 没有隶属、授权或背书关系。Codex、ChatGPT 及相关名称归各自权利人所有。

## License

[MIT](./LICENSE)
