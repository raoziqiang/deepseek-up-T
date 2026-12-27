# deepseek-up-T

**DSH 改造控制台。** 把散落的一次性改造动作，收敛成「有基线、有快照、有体检、可回滚、可复现」的工程。

- 项目位置：`D:\Z1848\harness-ds\deepseek-up-T\`
- 改造目标：本机 **DeepSeek Harness**（安装于 `D:\Program Files (x86)\deepseekharness`）
- 目标 profile：`desktop`（`DSH_HOME = C:\Users\Z1848\.dsh`）

---

## 为什么需要它

DSH 不是一个「装好就固定」的应用，它有四层可改造面，而且**四层的代价、生效方式、升级后是否幸存完全不同**：

| 层 | 改造面 | 生效方式 | 代价 | 升级后 |
| --- | --- | --- | --- | --- |
| **L0 配置层** | `$DSH_HOME/profiles/<p>/cordis.patch.yml` | **只能重启**（无 watcher，实测确认） | 极低 | ✅ 幸存 |
| **L1 插件层** | 第三方插件包 + 自建插件（`dsh.bundle.patch` / `dsh.client`） | 热重载或重启 | 中 | ✅ 幸存 |
| **L2 宿主层** | `$DSH_HOME/profiles/node_modules/@deepseek-ai/*` 下的核心包 | 重启 | 中高 | ⚠️ 被覆盖 |
| **L3 安装包层** | `resources/app.asar` 内的 `lib/`、`renderer/` | 必须重启 Harness | 高 | ❌ 被覆盖 |

现实中的问题不是「改不动」，而是：**改动散落在四层、没有基线、改坏了不知道、DSH 一升级就全丢，而且没人记得当初为什么这么改。**

deepseek-up-T 就是解决这个：先量化现场，再动手；每次动手前后自动留快照；任何时候一条命令回到已知good状态。

---

## 任务评估

独立插件 [dsh-evaluator](plugins/dsh-evaluator/README.md) 支持 Decisions、Chat Completions 和 Responses。
挂载后可从「设置 → 任务评估」或「设置 → 模型」页底部进入。默认关闭，设置与主模型分开保存。
选择 OpenRouter 时，点击「加载模型」会同时查询文本和决策目录，可搜索 `raven-1`。

## Harness 44.11.5 隔离验证

在仓库根目录运行 `npm run test:isolated`。需要 Windows 版 Harness、已初始化的 desktop profile、
Node.js 20+ 和 npm。安装目录由 `DSH_UP_T_INSTALL_DIR` 指定，用户数据目录由 `DSH_HOME` 指定。

命令在临时工作区复制安装包与配置，为自建插件和技能建立临时链接。它从 npm 安装测试用的
`dshmarket@1.89.1` 和 `dsh-better-sidebar@0.36.0`（原 profile 登记了对应插件时），
关闭依赖安装脚本。其它本地插件沿用现有依赖目录。随后运行配置预检、构建、安装与回滚演练、
体检和全套测试，结束后清理临时工作区。

- Agent Teams 使用 `@deepseek-ai/dsh-agent-team`，任务上限为 256。Ralph 需要在
  `dsh.profile.bundles` 登记 `@deepseek-ai/dsh-experimental-ralph-bundle`。
- 安装包补丁从当前原版归档提取输入文件。欢迎页保留宿主的脚本和 CSP。
- `npm test` 直接检查当前环境，依赖已安装的插件、技能链接、基线及原版备份。隔离测试的通过状态仅适用于副本。

## 桌面验收

桌面端 `0.3.0-rc.5` 自带的 Node 位于安装目录的 `resources/runtime/primary-runtime`。
本项目优先使用该版本，旧安装仍可使用用户目录中的运行时。

1. 启动前运行 `node src/cli.mjs precheck`。核对插件是否能加载，包名不匹配或补丁目标缺失都会使预检失败。
2. 启动 Harness，等待主窗口的额度面板完成第一次读取，再运行 `node src/cli.mjs accept --scope desktop`。
3. 在“额度与外观”中检查刷新与开场预览，在“插件”中检查市场、Better Sidebar、billion-context 和 Ralph 的开关。

桌面验收只用匿名 GET 检查本机服务的访问限制，并核对本次进程的就绪记录、两条渲染层握手、适配器和压缩状态、所有者额度请求。
该命令不会读取账户密钥，也不会提交模型请求。未带范围的 `accept` 另行检查旧版安装包回放、桌面挂件和可直接访问的 HTTP 路由。
使用桌面插件开场时，欢迎页与原始安装包均可保持不变。

## 快速开始

```powershell
cd D:\Z1848\harness-ds\deepseek-up-T

node src/cli.mjs env        # 打印本机全部环境事实与路径
node src/cli.mjs doctor     # 体检：组合层不变量 / 插件可解析 / 安装包完整性 / 进程占用
node src/cli.mjs snapshot create -m "改之前"   # 留快照
node src/cli.mjs snapshot list                 # 列出快照
node src/cli.mjs snapshot restore <id>         # 只预演：列将被覆盖的文件，什么都不写
node src/cli.mjs snapshot restore <id> --yes   # 真回滚（回滚前会自动再留一份）
node src/cli.mjs snapshot prune                # 快照保留策略（默认只预演，--yes 才真删）
node src/cli.mjs precheck                      # 改完 cordis.patch.yml 后、重启前，预检组合
node src/cli.mjs baseline write                # 把当前事实固化为基线
node src/cli.mjs upgrade                       # Harness 升级后：哪些 L3 改动要重打、素材过期没
node src/cli.mjs upgrade --stage               # 顺手把重打构建做掉（只写 state/staged/，不落盘）
node src/cli.mjs memory lint                   # 项目笔记按 up-t-memory 契约检查（疑似凭据 = error）
```

`doctor` 退出码：`0` = 无错误（警告不算），`1` = 存在 error 级问题。可直接接进任何 CI / 钩子。
`precheck` 退出码：`0` = 组合可用，`1` = 有问题，`2` = 预检自身跑不起来。
`upgrade` 退出码：`0` = 安装包没变且没有漂移，`1` = 有要重打或要修的东西。
`upgrade --stage` 只把**构建**自动化：它读安装目录、写 `state/staged/app.asar`，Harness 开着也能跑；
落盘（`vendor/whale/install.mjs --yes`）仍然必须由人在 Harness 完全退出后挑时间做。

---

## 目录结构

```
deepseek-up-T/
├── README.md               ← 你在这里
├── package.json            npm scripts 快捷入口
├── src/                    控制台代码（纯 Node，零依赖）
│   ├── paths.mjs           路径与环境事实解析（只读）
│   ├── cordis.mjs          cordis.patch.yml 结构扫描
│   ├── asar.mjs            安装包只读读取（条目定位 / 读取 / 内容检索）
│   ├── precheck.mjs        权威组合预检（隔离探针家 + Electron-as-Node）
│   ├── patchdecl.mjs       patches/*.yml 声明解析（src 与 vendor 共用同一份）
│   ├── upgrade.mjs         升级检测：L3 重打 / L0 漂移 / 素材过期
│   ├── modules.mjs         模块宿主：up-t.config.yml + 热加载
│   ├── memory.mjs          项目笔记只读浏览 + 契约检查（memory ls|show|lint）
│   ├── doctor.mjs          体检
│   ├── snapshot.mjs        快照 / 回滚
│   └── cli.mjs             命令入口
├── up-t.config.yml         模块启用清单（短配置）
├── modules/                热加载模块（入口 modules/<name>/module.mjs）
├── memory/project/topics/  项目笔记（对齐 Grok Build；见 up-t-memory skill）
├── docs/                   工程文档
│   ├── 01-environment.md   环境基线与实测事实
│   ├── 02-architecture.md  四层改造面与组合顺序
│   ├── 03-workflow.md      标准改造工作流
│   ├── 04-roadmap.md       五条工作线路线图
│   ├── 05-conventions.md   约定与红线
│   ├── 06-precheck.md      权威组合预检：为什么 CLI 做不到、怎么绕、边界在哪
│   └── 07-modules.md       模块宿主契约与热加载
├── patches/                L0/L3 改动的声明式副本（可审计、可重放）
├── plugins/                自建 DSH 插件（L1 层，升级幸存）
│   └── dsh-up-t/           T4 样板：界面左下角显示改造状态的小胶囊
├── test/                   回归测试（`npm test`）
├── tracks/                 五条工作线的落地目录
│   ├── T1-appearance/      外观与体验
│   ├── T2-capability/      能力扩展
│   ├── T3-efficiency/      使用效率
│   ├── T4-webgui/          Web GUI 扩展
│   └── T5-engineering/     工程化
├── vendor/                 会写安装包的工具链（asar 三件套 + whale 构建/落盘 + 声明解析）
└── state/                  运行时状态（快照载荷、探针家、暂存包均已 gitignore）
```

---

## 安全红线

1. **永远先快照再改。** `snapshot create` 是任何改动的第 0 步。
2. **能改 L0 就不动 L1，能改 L1 就不动 L2/L3。** 越靠上越安全、越容易在升级后幸存。
3. **不手改 `cordis.yml`。** 它必须保持顶层空数组 `[]`；所有意图写进 `cordis.patch.yml`。
4. **不删 `app.asar.whale-backup`。** 那是本机唯一的原版安装包副本。
5. **改 asar 前必须先退出 Harness（含托盘）。** Windows 不允许替换被内存映射的文件。

---

## 状态

当前为 **M4：五条工作线持续验收；升级重打链路已补齐跨版本来源与备份轮换**。

- **M0 已完成**：`env` / `doctor` / `snapshot` / `baseline` 四个命令，基线固化，git 初始化。
- **M1 已完成**：`dsht precheck`（权威组合预检）、`dsht asar ls|cat|grep`（只读读安装包里**真正在跑的那份代码**）、
  T3 第一件落地：**开启会话全文搜索**（`session-query-sqlite` 改 `path` + `openAt: first-search`）。
- **M2 已完成**：
  - ✅ `vendor/` 工具链：asar 三件套（list/verify/write）+ `whale/build.mjs`（按声明构建暂存包）
    + `whale/install.mjs`（三道保险落盘）；`../tools/` 的 23 个脚本**已全部归拢**（另有
    `vendor/visual/` 6 个视觉验证、`vendor/route/` 9 个 Provider 探针）。
  - ✅ `patches/T1-whale-splash.yml`：13 条目声明驱动构建、演练、实际落盘与重启验收通过；
    最新 replay 加固版的安装包 SHA256 与构建记录一致，启动动画已在桌面端观察到。
  - ✅ 旧 `app.asar.tmp` 已确认是**坏构建**并删除（重复 import 会让主进程起不来）。
- **M3 已完成**：
  - ✅ `dsht upgrade` —— 升级检测：区分「被升级覆盖」与「从未落盘」，报素材过期与 L0 漂移。
  - ✅ `dsht upgrade --stage` —— **半自动重打**：把构建做掉（只写 `state/staged/`，Harness 开着也能跑），
    落盘仍留给人挑时间；素材过期时**先不构建**，因为拿旧素材打补丁会静默丢掉新版本代码。
  - ✅ `precheck --profile-json <文件>` —— 用**候选** profile 清单预检，改动前就能知道会不会炸。
  - ✅ T3 缓存经济学结案：命中率 98.3%、17 次折叠净 **+92.35M tok** ⇒ 缓存层没有问题可修。
  - ✅ T4 插件 `plugins/dsh-up-t` 已落盘；重启后 `dsht accept` 已证实操作通道、宿主心跳与
    渲染层 bundle/capsule 握手；设置页在真实桌面端可见，`app.asar` 大小与改造判定正确。
  - ✅ 落盘链路可**离线演练**：`install.mjs --to <临时目标>`（或双击 `install-whale.cmd /dry`）在不退出
    Harness、不动在用安装包的前提下跑同一段声明核对；`test/install.test.mjs` 60 条断言守着它。
  - ✅ **唯一一条回头路也能先演练**：`install-whale.cmd /rollback /dry`（不动在用安装包）→
    确认备份好使之后再 `install-whale.cmd /rollback`（过同一个 Harness 守卫）。同一套测试把
    `.cmd` 的两条演练路径**真的执行**一遍，Harness 在跑时再断言两条真路径被守卫拦下，并断言它全文只有 ASCII。
  - ✅ **`vendor/asar/` 三件套自己也有回归测试**：`test/asar-tools.test.mjs`（15 条，不碰安装目录）。
    此前 `write.mjs` 连一个自动调用者都没有，它「写哪儿」的守卫从没被跑到过；这一轮补上测试的同时
    堵掉两条真隐患 —— 省略 `--out` 时会在安装目录里造出 `doctor` 专门报的 `app.asar.tmp` 残留
    （那份曾经是一块坏构建，主进程一加载就 SyntaxError），以及 `--out` 指向原版备份等于烧掉
    唯一一条回头路。两种写法现在都在打开归档之前被拒绝。
  - ✅ **只读读归档的那条路也有回归测试**：`test/asar-cli.test.mjs`（19 条）。`src/asar.mjs` 与
    `dsht asar ls|cat|grep` 是读「真正在跑的那份代码」的唯一方式，此前一条测试都没有、且已经
    出过一次静默错答（`listAsarPaths()` 带前导斜杠 ⇒ 按声明查归档的 10 个条目全部报「找不到」）。
    这一轮补测试的同时修掉四个真问题：`grep` 的路径带前导斜杠（**粘不进 `asar cat`**）、
    `listAsarPaths` 的输出顺序随 DFS 变（`--limit` 截出来的是哪 N 条不稳定）、`walkAsar`/`asarStats`
    拿到 `readAsarHeader()` 的整个返回值时**静默吐 0 个条目**、带 `g` 标志的正则在 `grep` 里因
    `lastIndex` 变成「第一次命中、第二次不命中」。前两项现在两端一致，后两项从静默改成响亮报错。
  - ✅ **预检的判据与基线也有回归测试**：`test/precheck.test.mjs`（27 条，**不 boot Electron**）。
    `dsht precheck` 是落盘之前唯一那道门，而它的判据此前是内联的，于是三个洞谁也问不出来：
    ① **什么都没 dump 出来也算通过** —— stdout 空、退出码 0、stderr 干净时它会打印
    「结论：组合可用。」（一个条目都没有的绿灯是最坏的假答案）；② **一次失败的预检把上一条
    好基线冲成空文件**，下一次拿空基线比对，报出「201 个条目全部新增」；③ diff 按集合算行差异，
    而真实 dump 的 201 个条目里有 7 个内部本来就有重复行（`preset-standard` 有三行 `config:`），
    于是「三行变两行」报成「改了这条，一行都列不出来」；条目顺序变化则完全不算 diff
    （两个插件对调＝「完全一致」）。现在判据要求**三个条件同时成立**，跑失败时基线一字未动、
    原始输出另存 `.failed`，行差异按出现次数算，顺序变化单独报。

> ⚠️ `cordis.patch.yml` 与 profile `package.json` 的改动**不会热重载**，必须重启 DSH 才生效；
> `app.asar` 的改动必须**连托盘一起退出 Harness** 才能落盘。重启后请按
> [tracks/T3-efficiency/README.md](tracks/T3-efficiency/README.md) 的验收项确认搜索真的能用了，
> 并看一眼左下角有没有出现 `up-T` 胶囊。

五条工作线的具体改造见 [docs/04-roadmap.md](docs/04-roadmap.md)，预检机制见 [docs/06-precheck.md](docs/06-precheck.md)。
