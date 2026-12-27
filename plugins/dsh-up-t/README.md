# dsh-up-t

## 桌面对话兼容性

Harness 44.11.5 的桌面适配器 `dsh-llm-pi-ai` 在 `0.3.0-rc.4` 和 `0.3.0-rc.5` 上会加载
`lib/conversation-routes.js`。它只在当前进程内生效。重新启动 Harness 后加载新代码，
卸载插件时恢复原来的适配器。适配器升级后需重新验证内部接口，其他版本默认跳过。

- `jarves` 使用 `https://jarvisai.to/v1` 时应在模型设置中选择 `openai-responses`。
  如果旧配置仍选中了 Chat Completions，插件使用内置 Responses 编码器处理对话和自动标题。
- 在 `billion-context` 接管压缩时，`openai/gpt-6.2-sol` 的长对话可能把工具声明放进
  `input` 中类型为 `additional_tools` 的条目，同时把输出预算压至 16。插件仅在主对话满足这些条件时
  恢复模型和请求允许的输出预算，省略上限时沿用模型目录的默认值。显式的小预算、标题、审核和
  摘要请求不参与修正。输入窗口和历史记录保持原样。

从仓库根目录运行 `node test/run.mjs conversation-routes`。桌面测试使用本机安装包里的
适配器、合成消息和模拟响应，不读取真实凭据。未安装匹配版本时会跳过桌面测试。

`deepseek-up-T` 的第一个自建 DSH 插件，也是 `tracks/T4-webgui` 这条线的样板。

在 DSH 界面**左下角**放一个小胶囊：显示 Harness 版本 + 安装包是否被改造过，点开有细节。
右键点它可隐藏（位置与隐藏状态都存在 `localStorage`）。

打开右上方的悬浮按钮或按 `Alt+Shift+B` 可查看“额度与外观”。该面板提供 API 额度、开场预览、背景和正文样式。
当前 `lib/client.js` 只负责握手，旧版管理页和桌面鲸鱼挂件开关已移除。下文有关旧入口和开发过程的说明留作历史记录。

```
up-T · 44.0.0        ← 灰点：安装包与原版备份大小相同（很可能未被改造）
up-T · 44.0.0        ← 绿点：大小不同（已被改造）
up-T · ?             ← 黄点：没有原版备份可比 / 宿主没回应
```

## 它为什么值得存在

不是因为这个胶囊本身有用，而是因为它**证明了这条通道确实可用**：
插件住在 L1（`$DSH_HOME/profiles/<p>/node_modules/`），Harness 升级不会碰它，
而它却能把自有脚本注入到界面里、并能通过宿主自己的 HTTP 路由回传数据。
胶囊能出现，就说明整条链路通了 —— 以后要加的其它面板都走同一条路。

## 它做了什么

| 路由 | 作用 |
| --- | --- |
| `/dsh-up-t/client.js` | 客户端脚本。按 **mtime** 重读，所以改完**硬刷新页面即生效，不用重启 DSH** |
| `/dsh-up-t/status.json` | 状态事实（只做 stat 级读取，不算 121MB 的 sha256；含磁盘上的心跳与**暂存产物**的现状） |
| `/dsh-up-t/action` | 操作通道。`GET` 列出可用操作（只读、无需请求头），`POST` 才真的执行 |
| `/dsh-up-t/seen` | 握手通道。渲染层脚本跑起来后 `POST` 一句「我到了」；`GET` 只读，永不记录 |

`apply()` 的**第一条语句**就是 `writeHeartbeat()`，然后立刻注册 `webserver/index-inject` 的注入行；
其余逻辑在 `root.inject(['webServer'], …)` 里。

左下角那个胶囊的源码是 `assets/client.js`（经典脚本、无依赖、无构建），由 `/dsh-up-t/client.js` 提供。
它整段包在一个 `try { … } catch (e) { console.warn(…) }` 里 —— 这是刻意的（挂件坏掉绝不能影响主界面），
代价是**任何异常都表现为「界面上什么都没有」**：没有胶囊、没有报错、没有堆栈。
正是因为这个，它的行为用 `test/capsule.test.mjs` 在假 DOM 里真跑一遍（见下面「验证」）。

胶囊正面显示两件事，都是**要人动手**的：Harness 版本，以及「待落盘」（见下面第三格那节）。
后面那件必须写在**没点开**的胶囊上 —— 人不会没事去点开一个说「一切正常」的面板。

## ★ 心跳：回答「重启到底有没有把我装进去」

这个插件的失败路径**全都是静默的** —— 没重启就什么都没发生；`apply()` 抛错宿主照常跑；
客户端脚本 404 只是少一页（注入行刻意吞掉 `onerror`，为了不拖垮启动）。
所以「加载成功了吗」以前只能靠**肉眼看界面**。

`apply()` 每次执行都会写 `plugins/dsh-up-t/.runtime/heartbeat.json`：

```json
{ "plugin": "dsh-up-t", "version": "0.1.0", "stage": "ready", "at": "…",
  "loadedAt": "…", "trail": [{ "stage": "apply", "at": "…" }, { "stage": "ready", "at": "…" }],
  "pid": 12345, "execPath": "…", "electron": "44.0.0", "node": "24.x", "installDir": "…",
  "clientPath": "/dsh-up-t/client.js", "statusPath": "/dsh-up-t/status.json",
  "actionPath": "/dsh-up-t/action", "routes": ["/dsh-up-t/client.js", "…"],
  "server": { "host": "127.0.0.1", "port": 54639, "protocol": "http:",
              "origin": "http://127.0.0.1:54639" } }
```

**两枚心跳，不是一个。**「加载了」和「能用」是两件事，而最安静的坏法正好落在两者之间：
插件被加载、注入行也进了表，然后**卡在等 `webServer` 上** —— 路由没注册，界面里既没有胶囊也
没有设置页，而且没有任何一条报错。所以心跳分两步写：

| `stage` | 什么时候 | 结论 |
| --- | --- | --- |
| `apply` | `apply()` 的第一件事（不依赖任何服务） | 插件确实被加载并执行了 |
| `ready` | `webServer` 就绪、四条路由都注册完之后 | **能用**：界面里该出现的东西确实有地方可取 |

- `trail` 是这两步的路径（出问题时最想知道的就是「它停在哪一步」），`loadedAt` 钉在第一步。
  同一个进程里插件被重新加载时，`trail` 从新的 `apply` 重新开始 —— 旧的那条属于上一次生命周期。
- **绝不抛异常**：写失败只记进 `lastHeartbeatResult`，并通过 `status.json` 的 `heartbeatWriteError` 暴露。
- **返回值被忽略** —— 磁盘上的文件才是证据。
- `dsht doctor` 读它并给几种结论：**没有文件 → INFO**（还没重启，预期）、
  **不是合法 JSON → WARN**、**`stage: "apply"` 且进程活着 → WARN**（加载了但依赖没就绪，
  即上面那种静默失败，提示里直接说「界面里既不会有胶囊也不会有设置页」）、
  **`stage: "ready"` → OK 并报出路由条数**、**`stage: "ready"` 但还没有渲染层握手 → WARN**
  （见下一节：宿主能跑了，但浏览器里那段脚本没跑起来）；`pid` 已经不在了 → WARN（来自上一个进程）。
  心跳**没有** `stage` 字段时按「未知」处理并明说是旧版本写的 —— 把「我手里没有这条信息」
  说成「你坏了」是最糟的一种诊断错误。
- 设置页的「心跳」一行显示同一件事（`服务已就绪（路由 4 条）` / `只走到 apply()`），
  并跟上握手状态（`· 渲染层已握手（bundle+capsule）` / `· 还没有渲染层握手`）。
  设置页恰恰是「什么都没出现」时人会来看的地方，让它自己说出卡在哪一步，比让人去猜「是不是没重启」有用。
- 所以它写在**包自己的 `.runtime/`**，不写项目的 `state/`：插件若以非 junction 方式安装，
  它写的就不是我们这份副本的目录 —— 而 `doctor` 看不到它，**这正是正确的结论**。

`.runtime/` 已在 `.gitignore` 里（它含本机 pid 与绝对路径，是「这一刻」的证据，不是源码）。

### `server`：宿主这次到底在哪听（2026-11-03）

`ready` 心跳里多一个 `server`，记 `webServer` 的 `host` / `port` / `protocol` / `origin`。

**为什么需要**：`webServer` 的 `port` 允许配成 `0` ⇒ 由 OS 分配，所以**端口每次启动都可能不同**。
`dsht accept` 原先只有一个写死的默认端口（`19387`），端口一变它就报「连不上」——
而「连不上」和「插件没加载」在输出里长得一模一样，排查方向整个错。
2026-11-03 真机上就踩过：默认 19387，实际在 54639 听，同一次验收换个 `--url` 就从 FAIL 变 OK。

于是 `accept` 的探针地址改成按优先级兜底：`--url` > `$DSH_WEB_URL` > 心跳的 `server.origin` >
写死的默认值；并且把**地址的出处**一起写进输出与 `--json`（`urlSource`）——
同一个 FAIL，地址是猜来的还是宿主自己报的，修法完全不同，所以不能只报地址。

两条边界：

- **`getOrigin()` 会抛**（端口绑定之前，或监听没有 URL 形式时）—— 这是宿主 `dsh-host-webserver`
  README 里写明的契约。所以 `readServerFacts()` 逐项防御：抛了就记 `null`，**绝不让心跳整枚写不出来**
  （丢了心跳，`accept` 连 `stage` 都读不到，比没有这个功能更糟）。
- **`accept` 不信任心跳里的 origin 的形状**：它是磁盘上的 JSON，什么都可能被写进去。
  只接受 `http://` / `https://` 开头的字符串，其余（`42`、`{}`、`file:///…`、`javascript:…`）
  一律回落默认值。尾斜杠会削掉，否则会拼出 `//dsh-up-t/status.json`。

心跳可能是**上一个已退出进程**留下的，那 `origin` 也是过期的 —— 这不比猜默认端口更糟，
而且 `accept` 在这种情况下会直接说「八成是心跳过期了，去看 `doctor` 的 pid」。

## ★ 握手：让渲染层自己说「我跑起来了」

心跳的 `ready` 只说**宿主侧**把路由注册上了。它答不了最后一个问题：浏览器里那段脚本到底跑了没有？
注入行可能没被收集、`lib/client.js` 可能在渲染层加载失败 —— **两种都不报错**，界面里就是什么都没有，
和「插件根本没加载」长得一模一样。这一段只有渲染层自己说得出来，所以 `/dsh-up-t/seen` 收一条
「我到了」的 `POST`：

| `via` | 谁发的 | 它证明了什么 |
| --- | --- | --- |
| `capsule` | `assets/client.js`（注入行那条通道） | 注入行被收集了，且脚本在渲染层真的执行了 |
| `bundle` | `lib/client.js`（ModuleLoader 那条通道） | 设置页那个 bundle 被加载了 |

两条通道**分开记**（`client.sources`）：「胶囊在、设置页不在」和反过来是两种不同的故障，
合成一个布尔值就再也分不开了。`client.count` 是握手次数、`client.at` 是最近一次。

- **握手是证据，不是功能**：两处都包在 `try/catch` 里、失败静默。旧宿主上没有这条路由（404）时
  界面照旧 —— 这条通道的价值全在诊断上，绝不能成为新的失败原因。
- 记进**同一份心跳文件**（`client` 字段），所以 `doctor` / `status.json` / 设置页三处都看得到它。
- 需要 `x-dsh-up-t: 1` 头才记录；`GET` **只读、永不记录**（不能靠 GET 凭空造出一次握手）。
- 时间语义：**刚启动的头几秒、以及无界面（headless）形态下，没有握手是正常的** ——
  诊断文案里明说了这一句，免得把正常状态说成故障。

## ★ 操作通道：把 `dsht` 最常跑的命令挂成按钮

设置页面上那一排按钮（体检 / 升级检测 / 重打到暂存包 / 重启后验收 / 组合预检 / 快照列表 / 留一份快照）走的是
`/dsh-up-t/action`。它有四条约束，每一条都是为了让「点了没反应」不可能发生：

1. **白名单，不接受任意命令。** 每个操作在宿主侧的 `ACTIONS` 表里写死 argv 形态；
   用户能填的只有「快照备注」这一个占位（`cleanLabel()` 折成单行、去首尾、封顶 120 字符）。
   执行用 `spawn(exe, [cli, ...argv])` **数组形式，永不经过 shell** ⇒ 没有拼接注入面。
2. **客户端不复制这份清单。** 按钮来自 `GET /dsh-up-t/action` 返回的 `specs`。
   硬编码一份在界面里的清单不会因为宿主加了操作而变红 —— 它只会静静少一个按钮。
3. **只允许本机界面触发。** 必须带 `x-dsh-up-t: 1` 这个**自定义头**且必须是 `POST`：
   跨源的 `<form>` / `fetch` 不经预检带不上自定义头，而我们从不下发 CORS 允许头。
   缺头一律 **403**，非 POST 一律 **405**，body 不是 JSON 一律 **400**，名字不在白名单一律 **400**。
4. **一次只跑一个。** 所有调用串在一条 promise 链上：`precheck` 会拉起一个 Electron-as-Node
   进程去跑 `--dump-config`，两个并发既慢又容易互相踩探针家目录。

**`writes` 决定要不要二次确认**，而它划的正是「有没有动磁盘」：
`体检` / `升级检测` / `重启后验收` / `快照列表` 是 `false`，`组合预检`（写探针家）、`留一份快照`（写快照）、
`重打到暂存包`（写 `state/staged/`）是 `true`。这张表被断言钉住 —— 少标一个就等于少一次确认。
「重启后验收」跑的是 `dsht accept`（不给 `--json`：这条命令的价值就是那份人能读的报告）；
验收本身**只读**，所以它不该弹确认框 —— 「确认要验收吗」这种问题会教人习惯性点掉确认框，
而那个习惯迟早会点掉一个真的写操作。
它问的东西分五类：L3/L0 声明（改完到底落盘了没有）、运行中的宿主（路由活着没有）、
渲染层握手（界面里真的出现了没有）、**磁盘上那份客户端 bundle 是不是新版**
（挂件开关那一行在不在 —— 这条查的是 `lib/client.js` 文件本身，不是任何路由：
`/dsh-up-t/client.js` 送的是左下角胶囊，设置页那一页走 ModuleLoader），以及
**这次验收的是不是最新构建**（`state/staged/app.asar` 比在用安装包新 ⇒ 这一项 **FAIL**：
上面那些声明项判的是「声明有没有落」，判不了「落的是不是最新的一份」）。
观感类项（动画好不好看、胶囊拖不拖得动、挂件开关打开后桌面上出不出小鲸鱼）标成 MANUAL 单列一段，
**不计入退出码**。

> 因此**「重启后验收」在这份暂存包落盘之前是红的**，而且那正是它该有的表现 ——
> 没落盘时它验的不是你最后构建的那一份。落盘会把暂存包移走（`install.mjs` 用 rename），
> 所以落完盘、重启、再点一次，这一项就不再是红的。同一个事实在 `doctor` / `upgrade` 里
> 只是 info（那里问的是「环境现在是什么样」，未落盘是常态），三个命令三个取向是刻意的。
「重打到暂存包」跑的是 `upgrade --stage --json --no-hash`：它**只写 `state/staged/`，不碰安装目录**，
所以可以随便点；真正落盘（`vendor/whale/install.mjs --yes`）永远由人在 Harness 退出后做。

怎么跑起来的：宿主是 Electron，操作通道用 `src/paths.mjs` 定位 DSH 自带的独立 Node，
再由它运行 `src/cli.mjs`（`src/` 零依赖，只用了内置模块）。不能用
`process.execPath` + `ELECTRON_RUN_AS_NODE=1` 代替：那条路仍会受 Electron 的 ASAR 虚拟文件系统影响，
把实体 `app.asar` 误报为 0 字节，继而把目录和补丁都误报为缺失。
项目根由 `findProjectRoot()` 从插件目录往上找（≤5 层，要求有 `src/cli.mjs` 且包名对得上）；
`PACKAGE_ROOT` 走 `fs.realpathSync.native()` —— 插件是以 **junction** 装进 profile 的，
不解析真实路径就会去改 junction 那一侧的目录，而且**不报任何错**。

**优雅降级**：操作通道是宿主半侧新增的，**必须重启 Harness 才会出现**。
在那之前 `GET` 打不通，界面显示「操作通道由宿主半侧提供…重启后回到本页即可」，
而不是一直转圈。客户端半侧改完仍然只需硬刷新。

## ★ 桌面鲸鱼挂件开关：接上一条没有出口的通道

出货的 Harness **已经**有整套挂件机制：主进程建一个 128px 的无框透明窗口、加载
`renderer/pendant.html`（配 `lib/preload-charm.cjs`，它暴露 `window.dshPendant` 负责拖动与菜单），
主应用侧 preload 还暴露了 `window.dshWhaleCharm = { state(), set(bool), onChange(fn) }`，
状态存在 `userData/whale-charm.json`，启动时 `if (readCharmState().enabled) showCharm()`。

**但整个安装包里没有任何代码调用那座桥。** 全归档 + `app.asar.unpacked` 里搜 `dshWhaleCharm` /
`charm-state`，命中的只有 preload 的暴露处。于是：

- `whale-charm.json` 永远是默认的 `enabled: false`；
- `showCharm()` 永远不被调用；
- 挂件窗口永远不出现，**而且不报任何错** —— 这是「设计意图实现了、出口忘了接」的典型形态。

设计意图的残留物现在收在仓库里（`vendor/whale/materials/client/whale-charm-settings.js`，
一个 ESM 形态的 Cordis 客户端插件），但它不在这 11 条声明里，所以从来没被打进安装包。

**我们把这行开关加在已有的 L1 插件里**，而不是新增一条 asar 声明、也不是新开一个插件包。
理由就是四层改造面的判据：能用 L0/L1 表达的绝不去动 L3。好处很直接 ——
dsh-up-t 已经装好了，它的客户端 bundle 由宿主**按 mtime 重读**，所以这一行**硬刷新就出现，
连落盘都不需要**。

注册形状照抄同槽位真实注册者（`dsh-client-ui-theme/lib/client.js:1603`）：
`{ name: "settings.general.item", id: "whale-charm", order: 60 }` —— 通用页的条目不自带 `label`
（行自己渲染标题），所以第二项没有 `label` 是**有意**的，被断言钉住。

这一行的失败路径比它自己重要，全部有断言：

| 情况 | 行为 |
| --- | --- |
| 桥不在（Web 形态 / 普通浏览器里打开） | 禁用开关 + 说「只有 Harness 桌面版才有」，**不给一个点上去没反应的开关** |
| 桥在但调用被拒（非 Windows 没有那两个 IPC handler） | 同样按「用不了」处理，并把拒绝原因原样带上 —— 不然人会去查一个根本不存在的东西 |
| 切换失败 | 开关回到原来的位置（**不许悄悄翻过去**），界面说「切换失败，请看控制台」，`console.warn` 里留下可查的那一条 |
| 正在切换 | 标 `busy`、按钮禁用，免得连点 |
| 卸载 | 调 `onChange` 返回的 disposer，不把监听留在桥里 |

还有一条**不是状态的状态**：`charm-changed` 这条通道同时用来送挂件菜单的请求（字符串 `"replay"`）。
把 `"replay"` 当成状态，会让开关在挂件其实开着的时候显示成关 —— 这种错不报错，只是骗人。
所以 `onChange` 回调**只认布尔值**，这条也有断言。

语言按 `ctx.get('locale')` 切（所以 `inject` 从 `["slots"]` 变成 `["slots", "locale"]`），
文案中英两套都在 `__charmCopy()` 里。

### 「Replay animation」曾经是空的（已修）

挂件窗口右键菜单里那三项，`reset` 与 `close` 都由主进程处理；`toggle-splash` 原本把
`"replay"` 发给**主窗口**，而鲸鱼启动画面只存在于**欢迎窗口**（`welcome.html`
与 `renderer/whale-splash.js`）。主进程里 `welcomeWindow` 与 `installCharmHandlers` 不在同一个
函数作用域内，所以那条消息没有收件人 —— 点它什么也不会发生。

**现在的做法**：由主进程**新开一个短命窗口**加载 `renderer/replay.html`（`replay.js` 自己播完
并 `window.close()`），动画时长只写在 `replay.js` 里，主进程只留一枚 20 秒的安全网定时器。
理由：复用现成的 `showWelcome()` 要拿到深层闭包里的绑定，属于给安装包打一个更脆的补丁；
专用页面则是一枚能被离线单测钉住的普通页面。

这一条属于 L3（改的是安装包里的 `lib/main.js`），**要落盘 + 重启才生效**。
页面本身在 `test/splash.test.mjs` 里有离线行为断言（含「画不出来时也必须自己收场」）。

## ★ 第三条状态：「我改的东西还没落盘」

界面上的三格里，前两格回答的是「装的是什么」（Harness 版本、安装包被改造过没有）。
第三格回答的是**流程走到哪一步**：`state/staged/app.asar` 与在用安装包比，谁更新。

为什么必须有这一格：项目的工作流是「改 → 构建到暂存包 → 落盘 → 重启」，而**落盘要等人把
Harness 完全退出**（托盘 → Quit），人可以拖很久。于是「暂存包比在用安装包新」是常态，
而界面上原来一个字都不说 —— 打开面板看到全是正常，就会以为改动已经生效了。
真实代价：一份含重播修复的暂存包在磁盘上等了一整天，而唯一提示它存在的地方是我在终端里
打出来的一句话。

判定与 `install` 同源（**拿不到 ≠ 反面结论**），五个状态：

| 状态 | 什么时候 | 界面怎么说 |
| --- | --- | --- |
| `pending` | 大小不同，且暂存包的 mtime 更新 | **待落盘** —— 胶囊自己变橙并写「待落盘」，面板给出落盘命令 |
| `behind` | 大小不同，但暂存包的 mtime 更旧 | 「别拿它落盘，先重新构建」（这里说反了会把人引去落一个错的包） |
| `same-size` | 大小相同 | 「与在用安装包大小相同」——**不**说逐字节相同（121 MB 的 sha256 是 `dsht upgrade` 的活） |
| `differs` | 大小不同，但没有可比的时间戳 | 「判不出谁更新」——方向只能由 mtime 决定，没有就承认没有 |
| `unavailable` | 0 字节 / 读不到 / 项目根找不到 / 没拿到在用包大小 | 说清是哪一种，**绝不**升级成 `pending` |

判定表被刻意拆成纯函数 `stagedVerdict({bytes, mtimeMs, installedBytes, installedMtimeMs})`：
五个状态直接喂数字就能钉住，不需要为了造「0 字节的暂存包」去动真文件 ——
那种测试中途一死，就会留下一个被改过的 121 MB 产物。

## ★ 三条不能违反的约束（都是别人踩过的坑）

1. **不能用对象级 `inject: ['webServer', …]`。**
   桌面端（Electron）的注入表是宿主**启动时一次性收集**的，没有刷新路径。
   对象级 inject 会把整个 `apply()` 推迟到服务就绪之后，行就赶不上那次收集 ——
   结果是「插件装好了但什么都不出现」，而且**不报任何错**。

2. **注入行必须是内联 `script` 类型，绝不能是 `script-src`。**
   渲染层对 `script` 行只做 `createElement + textContent + append`（没有 await，不可能失败）；
   对 `script-src` 行却是 `await loadScript(src)` —— 一旦 404 就 reject 掉 `__DSH_BOOT_READY__`，
   **整个应用起不来**。而一次性收集意味着插件被关掉后表里那行还在、路由已注销，
   404 是必然会发生的。所以推内联行，由它自己建 `<script src=…>` 并吞掉 `onerror`：
   最坏结果只是胶囊不出现。

3. **桌面端 `tapIndex` 不生效，别指望它。**
   桌面壳的 `index.html` 是从安装包静态 dist 直出（`dsh-app://app/`），不经过宿主的 `renderIndex()`。
   `tapIndex` 只为 Web 形态保留（本插件仍然注册了它，作为兼容）。

这三条连同 `apply()` 的行为，全部被 `test/plugin.test.mjs` 的断言钉住 ——
因为「行没赶上收集」这类失败是静默的，在真机上很难复现，只能在离线把行为钉死。
（`test/plugin.test.mjs` 验的是**形状**：槽位注册签名、`inject` 声明、条目 id/order。
设置页那一页与开关那一行**真的渲染一遍**由 `test/settings.test.mjs` 负责 ——
显示层用外壳真实提供的 React 渲染成 HTML，行为层用迷你 hook 主机跑 `useEffect` 里的数据流。）

## ★ 客户端半侧（`lib/client.js`）与它的第四条约束

**宿主提供的是已构建的客户端 bundle，它自己不会替你构建。** 每个声明了 `dsh.client` 的包，
启动前必须已经有 `lib/client.js`；缺了会**明确导致激活失败**（`@deepseek-ai/dsh-client-modules`
的 README 就是这么写的）。而 `profiles/desktop/package.json` **没有 `scripts` 字段** ——
profile 里根本不存在 `pnpm run build` 这条链，所以「让宿主替我构建」这条路不存在。
⇒ **`lib/client.js` 是手写并提交进仓库的产物，不是构建结果。**

第 4 条约束：**客户端 bundle 必须是 ModuleLoader 的惰性 CJS factory**，不能是 ESM 模块
（CSP 不允许 ESM）。形态照抄真实上线的 `dsh-better-sidebar/lib/client.js`：

```js
window.__ModuleLoader__.load({
  id: "dsh-up-t",
  factory: function (require) {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    var React = require("react");        // React 在外壳冻结的平台模块表里，无需声明
    // …组件定义…
    var inject = ["slots", "locale"];    // Cordis **服务名**数组（不是槽位名）；locale 只用来选文案
    function apply(ctx) {
      ctx.effect(function () {
        return ctx.slots.inject("settings.section", function () {
          return ctx.slots.register({
            name: "settings.section",    // 槽位键
            id: "dsh-up-t",              // 条目 id
            order: 90,
            label: function () { return "deepseek-up-T"; },
            inject: function () { return {}; },   // business share
          }, UpTSection);
        });
      }, "dsh-up-t: settings.section");
      // 第二个槽位：设置 →「通用」里的那一行开关（list 槽位，同样不遮蔽自带 UI）
      ctx.effect(function () {
        return ctx.slots.inject("settings.general.item", function () {
          return ctx.slots.register(
            { name: "settings.general.item", id: "whale-charm", order: 60 },
            makeCharmRow(ctx),
          );
        });
      }, "dsh-up-t: settings.general.item");
    }
    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  },
});
```

`package.json` 侧要配两处：`exports["./client"]` 指向该文件，`dsh.client.platform = "web"`。

**槽位规则（`@deepseek-ai/dsh-client-ui-slots`）**：`settings.section` 是 `list` 槽位，
一个条目就是设置里的一整页；`SlotCore` 构造时预置 `'root'`。注册**未声明**的 slot、
重复声明子项、缺 `select` 的 chain 都会在**加载时抛错** —— 也就是说挂错座位不会静默，会直接报错。

## ★ 状态页的判定：拿不到的事实不许说成反面结论

设置页上有一行「判定」，它要回答的是「安装包被动过没有」。这条结论**很容易说错**，错法还很毒：
拿不到证据时给出一个反面结论，人就会照着一个不存在的故障去查。

真实的踩坑记录：运行中的旧版实例报 `install.asarBytes: 0`，而磁盘上那份 `app.asar` 是
**121,348,951 B** —— 于是三态判定 `asarBytes === backupBytes` 得出 `false`，页面显示
**「已被改造（大小不同）」**。那是一句纯粹的冤枉：0 不是「大小不同」，0 只是「这份事实没拿到」。

现在的规则（两条，都被断言钉住）：

1. **0 字节与读不到一律算「拿不到」**，不是反面证据。`sameSizeAsBackup` 只在两侧都拿到正数时才是
   `true`/`false`，否则是 `null`；`judgedBy` 同步从 `size` 降级成 `unavailable`，界面于是说
   **「无法判断（宿主这次没拿到可比的大小）」**，而不会声称「依据：大小比较」。
2. **候选路径被否掉时，理由一起带出去**。`findInstall()` 会依次试
   `path.dirname(process.resourcesPath)` 与 `path.dirname(process.execPath)` 两个根，
   `不存在` / `stat 失败` / `0 字节` 三种候选都不作数，继续试下一个；全都不作数时
   `status.json` 里的 `installRejected` 会带上 `{ dir, asar, why }`，页面显示成
   **「读不到安装目录信息 —— 试过并否掉的路径：…（0 字节）」**。
   （两个根在 Electron 下常常是同一个，所以候选要去重，否则同一条会被否掉两次。）

同一节里顺手修掉了心跳那一行的第三种误报：**能拿到 `status.json` 却读不到心跳字段**，
说明的是「这一版宿主还没有心跳功能」，不是「插件没被加载」—— 后者只有连 status.json 都拿不到时
才成立。旧文案把前者也说成「插件没被加载」，而当时的运行实例正是这个状态。

## 安装（本地开发形态）

```powershell
# 1) 建 junction，让 DSH 能按包名解析到本目录
New-Item -ItemType Junction `
  -Path "$env:DSH_HOME\profiles\desktop\node_modules\dsh-up-t" `
  -Target "D:\Z1848\harness-ds\deepseek-up-T\plugins\dsh-up-t"

# 2) 把 "dsh-up-t" 加进 profile package.json 的 dsh.profile.bundles
```

第 2 步**不要直接改**。先留快照，再用候选清单预检：

```powershell
cd D:\Z1848\harness-ds\deepseek-up-T
node src\cli.mjs snapshot create -m "装插件前"
# 生成候选 package.json（bundles 末尾多一个 dsh-up-t），然后：
node src\cli.mjs precheck --profile-json state\candidate\package.json
```

`precheck` 用隔离的探针家跑 asar 内那份 `bin.js --dump-config`，退出码 0 且没有
`skipping profile bundle` 就说明组合可用。确认后再改真实 profile。

## 卸载

1. 把 `dsh-up-t` 从 `dsh.profile.bundles` 去掉（profile package.json 是组合层文件，改前先快照）。
2. 删掉那个 junction。

备份文件 `package.json.up-t-backup` 是本次落盘时留下的原样副本，确认无误后可删。

## 验证

```powershell
cd D:\Z1848\harness-ds\deepseek-up-T
node test\plugin.test.mjs    # 57 条断言：心跳（apply + ready 两枚、trail、route 清单）、注入行、四条路由、操作守卫与真 spawn、specs 的 writes 标记、握手通道（GET 只读 / 缺头 403 / 两条通道分开记 / bundle 恰好握一次）、客户端 bundle 形态与两个槽位的注册、设置页的按钮与心跳行、**挂件开关的九种情形**（中英文案、桥不在、可用、失败可重试、busy 不可连点、挂载读状态、`"replay"` 不当状态、桥的返回值说了算、切换失败要留告警）、判定的三态与「拿不到 ≠ 不同」（含 `findInstall` 跳过 0 字节候选的回归测试）、**暂存产物那五态**（`stagedVerdict` 纯函数喂数字 + `stagedFacts` 在真机上解析项目根 + status.json 里 `staged` 必须在且「拿不到」不许变成「待落盘」）、清理
node test\capsule.test.mjs   # 18 条断言：在假 DOM + 假 fetch 里把 assets/client.js 真跑一遍 —— 挂载（complete / loading / 无 body / 重试）、幂等、握手、状态渲染与数字、点击展开与拖动、右键隐藏与持久化、四种降级文案、**待落盘时胶囊自己变橙并给出落盘命令 / 其余状态不许冒充待落盘**、存储被禁时依然可用，以及「全程一次都没有 `client failed`」
node src\cli.mjs doctor      # bundles 全部可解析
node src\cli.mjs precheck    # 组合可用
```

**胶囊与设置页真的出现**只能在重启 DSH 之后看到 —— 组合层文件没有热重载。
（客户端脚本本身按 mtime 重读，所以**改客户端代码之后硬刷新页面即生效**，不用再重启。
但**操作通道是宿主半侧的新路由，必须重启**。）

`test/capsule.test.mjs` 不是在检查「语法对不对」，而是把脚本连同它的失败模式一起钉住：
给最小假 DOM（`createElement` / `appendChild` / `style` / `textContent` / 事件派发 / `getBoundingClientRect`）、
假 `localStorage`、假 `fetch`（回一份**真实形状**的 `status.json`），然后断言胶囊真的挂上了、
面板里的数字真的是人话、拖动与隐藏真的改到了该改的状态。
它抓到过一个真 bug：`localStorage.getItem(HIDDEN_KEY)` 那一句以前没包 `try`，而存储被禁时它抛出的异常
会被最外层 catch 吞掉 —— 那时事件监听与定时刷新**都还没注册**，表现是「胶囊在，但点不动、状态永不刷新」，
且没有任何报错。现在这句话有 `try`，而「存储整个被禁时胶囊仍然可用」是其中一条断言。



## 额度与外观

桌面悬浮窗使用 `/dsh-up-t/quotas.json`。该接口只接受所有者的 GET 请求，凭据始终留在宿主中。

- DeepSeek API 读取官方余额，多币种时优先显示 CNY。余额偏低显示琥珀色，接口报告不可用时显示红色“余额不足”。默认提醒阈值为 10 CNY 或 1.5 USD，可用 `DSH_UP_T_BALANCE_LOW` 调整。
- OpenRouter 优先显示密钥剩余额度，未设限时尝试读取账户余额。指定了受支持的官方密钥引用时按该引用查询，否则优先使用对应路由保存的 API 密钥。读取失败或遇到不支持的授权类型时不会改查其他账户。
- 同一服务使用不同密钥时分别显示，相同密钥只查一次。自定义地址、无可用额度接口或未配置的服务会列在“其他接口”下。
- 可见窗口约每分钟刷新。面板使用实际读数时间，网络失败时标出上次读数。手动刷新最短间隔为 10 秒。
- 点击卡片可固定账户。拖动按钮或面板标题可移动，右键隐藏按钮，按 `Alt+Shift+B` 找回。默认位置会避开插件页工具栏。外观偏好与处理后的背景图只保存在本机。

旧接口 `/dsh-up-t/balance.json` 保留供兼容使用。执行 `node test/run.mjs balance conversation-routes` 做离线回归，启动后执行 `node src/cli.mjs accept --scope desktop` 检查本次进程的状态。
