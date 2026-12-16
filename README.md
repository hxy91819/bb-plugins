# BB plugins

BB 插件集合：团队身份、会话书签、ACP 图标，以及从个人 BB fork 迁出的侧栏和 ACP 定制。每个插件有独立的安装目录、插件 ID、配置与存储；共享一个源码仓库和验证入口。

| 安装名              | 插件 ID              | 用途                                              |
| ------------------- | -------------------- | ------------------------------------------------- |
| `team`              | `team`               | 团队身份、线程归属与有界活动查询                  |
| `thread-search` | `thread-search` | 会话全文查找、匹配计数、原消息定位与快捷键 |
| `bookmarks`         | `bookmarks`          | 会话文字书签与原消息定位                          |
| `acp-profile-icons` | `acp-profile-icons`  | ACP provider 的本地图标                           |
| `thread-list`       | `thread-list-extras` | 日期分组、项目标签、父会话独立未读提示及完整侧栏      |
| `acp`               | `acp-extensions`     | 自定义 ACP agent、能力探测、历史 fork 与 DSH 原生 Auto review |
| `acp-compat`        | `acp-compat`         | 插件托管的 ACP 协议适配与原生 steer，复用现有 provider |
| `machine-gateway`   | `machine-gateway`    | 自托管 HTTPS 机器入口、独立凭据与撤销            |
| `composer-tools`    | `composer-tools`     | 移动端逐段删除引用与当前草稿清空                  |
| `file-download`     | `file-download`      | 将 HTML 等本地文件原始字节下载到浏览器设备；入口与限制见[插件说明](plugins/file-download/README.md) |
| `todo`              | `todo`               | 宏观待办、关联会话与会话胶囊；分级自治的 Agent 建议卡片见[插件说明](plugins/todo/README.md) |
| `remote-bridge`     | `remote-bridge`      | **（可选）** 面向远端 Agent 的鉴权 HTTP/文件/SSE/轮询/Webhook 桥接，附零依赖通用 CLI 与 Skill，见[插件说明](plugins/remote-bridge/README.md) |

## 安装

需要包含配套公共扩展的 BB fork。集合验证 runtime 固定为 `fork-v0.47.0-20261029.1`，source `1e9a1a3fb9c025922d144e04e110b668064ea07e`；相同 SDK 版本号不代表上游 npm 包包含这些接口。

`file-download` 与 `todo` 使用同 release 的 SDK 0.6.75；其他插件保留各自已锁定的 SDK。标准集合 CI/runner 包含新插件，已完成全成员真实冷安装、检查、构建与隔离迁移验证；目标实例安装和真实浏览器下载尚未验收。

```sh
bb plugin install git:https://github.com/hxy91819/bb-plugins.git@main --plugin bookmarks
bb plugin install git:https://github.com/hxy91819/bb-plugins.git@main --plugin team
bb plugin install git:https://github.com/hxy91819/bb-plugins.git@main --plugin acp-profile-icons
```

`thread-list` 与 `acp` 使用独立 ID，不能与同职能内置插件同时作为生效提供者。迁移步骤与已验证状态见 [迁移说明](docs/migration.md)。请勿通过卸载有数据的插件来试探安装路径。

## 开发与验证

各插件使用自己的 package-lock.json，既能单独开发，也能在根目录串行验证，不依赖 BB monorepo workspace 包。

```sh
export BB_PLUGINS_RUNTIME_DIR=/path/to/bb-fork-v0.47.0-20261029.1
node scripts/verify.mjs ci
node scripts/runtime-toolchain.mjs npm run typecheck
node scripts/runtime-toolchain.mjs npm test
node scripts/runtime-toolchain.mjs npm run build
```

重型检查遵循运行宿主的资源隔离约定。各插件的 SDK 固定为配套 BB Release 的公开 tarball URL，各 lockfile 记录实际 integrity；团队插件保留原有 .3 供应记录，集合联合构建使用根 bb-runtime.json 的兼容性基线。标准 runner 先核对 runtime 的 tag/source，再明确使用其中的 bin/node 和 node_modules/npm/bin/npm-cli.js；临时 PATH 入口也把子脚本的 npm/npx 固定到同一份工具链，完成后清理。runtime 不完整时直接报错，不回退宿主 npm。构建使用匹配 BB runtime 的 CLI；不把生成的 dist、凭据、诊断日志或本机存储提交到仓库。

验收记录：[五包检查及迁移回退](https://github.com/hxy91819/bb-plugins/actions/runs/39007931964)、[迁出后核心的源码 UI 与公开 Git 集合冷安装](https://github.com/hxy91819/bb-plugins/actions/runs/39009007741)。源码 UI 使用独立实例和合成线程，覆盖侧栏导航、标签与日期分组、普通 `/side` 消息及移动端长按 Queue 的实际队列结果。

AGY 的独立启动辅助文件见 [tools/agy-launch](tools/agy-launch/README.md)，其依赖与入口由集合管理，ACP 适配器实现继续使用锁定的个人 fork。

## 维护

集合清单以 [.bb/plugins.json](.bb/plugins.json) 为准。插件的用途、命令与操作限制留在各自目录；新增或升级插件时分别运行它的检查，再运行受影响的联合流程。既有插件保持 `team`、`bookmarks`、`acp-profile-icons` 的 ID 和追加式迁移，保证存储身份连续。

导入来源及精确 commit 见 [migration-origins.json](migration-origins.json)。迁出的 BB 源码与 UI 组件使用上游 MIT License；第三方素材许可保留在对应插件目录。

### BB 0.52 浏览器基准

在 Linux、Node 24、仓库根目录运行。先按上面的集合基线安装依赖，确保 `thread-list` 和 `composer-tools` 已完成安装，再安装对应的浏览器。传入解压后的 0.52 runtime 目录，仅用于本次隔离测量。按宿主约定通过资源隔离 runner 执行。

```sh
plugins/composer-tools/node_modules/.bin/playwright install chromium webkit
npm run --silent benchmark:browser -- "$BB_052_DIR" both 3 > browser.json
```

针对 [#28](https://github.com/hxy91819/bb/issues/28) 和 [#33](https://github.com/hxy91819/bb/issues/33) 的侧栏共存检查使用相同的安装和隔离环境，只需 Chromium。提交侧栏或宿主相关改动前，从插件仓库根目录执行以下命令，`BB_052_DIR` 指向实际待验运行时。回放时检出报告中 `collection` 指定的版本，并核对 `runtime.source` 和内置插件的 `builtinAppSha256`。

```sh
npm run --silent check:sidebar -- "$BB_052_DIR" > sidebar.json
```

检查在增强列表选中、分页开启时依次停用内置列表、启用、将内置排序改为创建时间、再次停用，最后让增强列表也按创建时间排序，作为主动请求全量数据的正对照。每次用新页面检查首屏、切换会话并切回、实时改名后的标题与翻页按钮。共存时额外检查移动菜单，并放大视口核对完整行 ID，模拟下一页失败后重试。JSON 分阶段记录 `sidebar-bootstrap` 的 compact 和未带 view 的 full。验收失败返回非零退出码。未修复的 0.52.0 包会因共存时多发 full 而失败。

CI 的 `npm test` 始终检查报告器能否拒绝旧行为和不完整样本。在 CI 的 Run workflow 中填入 `sidebar_runtime` 可直接检查指定的 0.52 Linux x64 fork Release。用包含修复的发布 tag 设置仓库变量 `BB_SIDEBAR_RUNTIME_TAG` 后，push 和 PR 也会运行 Chromium 检查。未指定 tag 时只运行报告器用例，集合构建仍使用 `bb-runtime.json`。

引擎可选 `chromium`、`webkit` 或 `both`，默认两者各一轮。脚本在临时 HOME 和数据目录中启动回环地址的 BB 服务与 host，复制当前两个插件并安装，停用内置旧版 `thread-list` 并启用侧栏分页，写入 112 个合成会话，其中两个各有 160 轮回复。无需模型或现有账号。页面 fetch 限于该实例以跳过本机 daemon 探测，退出时回收临时实例。数据生成依赖 0.52 的 SQLite 事件结构，升级时需复核。

每轮用全新浏览器上下文访问一次（cold），关闭页面后在同一上下文开新页访问（warm），保留浏览器缓存。分组描述每组开始时的浏览器状态，服务端及操作系统缓存跨轮共享。每组依次执行以下场景。

- 首次加载和四次交替轻点切换。等待目标 URL、合成消息和侧栏行可见，再等两帧。
- 静置阅读 6.5 秒，随后模拟滚轮意图并逐帧往返各滚动 30 次，每次 120 CSS 像素。
- 三次轻点编辑器并把视口高度从 834 缩到 514，再恢复，分别等待 300 毫秒。
- 模拟页面隐藏 6.5 秒，再触发可见和焦点事件，观察恢复 1.5 秒。暖组最后实际点击一次“查看更多”，核对返回非空下一页。每轮 navigation 必须记录 compact 请求、零全量请求和一次翻页。

JSON 按 `browsers[].rounds[].samples[]` 保存原始样本。固定宿主、引擎版本、数据规模，按 group、scenario 和同组出现次序跨轮比较中位数。elapsedMs 包括自动化等待，load 从导航开始，切换另记触摸到路由变化与内容就绪的时间。同步记录帧间隔、长任务、DOM、焦点、请求数、侧栏请求类型、HTTP 与页面错误，Chromium 另有 CDP 脚本、布局、样式耗时和堆大小。缺失指标为 null，整轮均不可用的指标见 unavailable。计时不作 CI 门槛。两种引擎均为触屏模拟，平台和触点数模拟宽屏 iPad；视口变化与可见性事件无法验证真机软键盘、Safari 页面平移或系统后台冻结。

常规 `npm test` 中的 `thread-list` 测试同时挂载侧栏与常驻移动菜单，检查启用的 SDK 订阅和翻页结果。已有选中切换、侧聊轮询和 `composer-tools` 焦点用例继续单独运行。

### 每周发布包趋势

在上述 Linux x64 环境中用 Node 24.15+、已登录的 GitHub CLI、git、tar 和 sha256sum。在干净的集合检出中运行，先给上个版本 A，再给当前版本 B。入口复用本仓的 0.52 fixture、Playwright 和外置插件，下载两个 fork Release，核对归档文件名、SHA-256、release.json 的 tag 和 GitHub commit。只在独立周期任务或手动复测中运行，不接入提交、CI 或打包门槛。

```sh
runner="$HOME/code/bb/scripts/run-resource-isolated"
"$runner" -- npm run --silent benchmark:trend -- fork-v0.52.0-20261215.3 fork-v0.52.0-20261215.4
"$runner" -- npm run --silent benchmark:trend -- "$A" "$B" --baseline "$report"
```

每次启动独立 BB 服务、数据库、宿主、Chromium 和空白上下文。内置列表与增强列表共存，选中增强列表，开启分页。视口 1400×890、DPR 2。先做三对 A/A（C1、C2 均用 A），再串行运行 AB、BA、AB。每次先打开 0 → 1 → 0 预热；进程内的重复动作只算一个样本。脚本采集以下指标。

- 静置 10 秒期间不运行采样帧循环，读取渲染主线程 BeginMainThreadFrame 数与 CDP RecalcStyleCount 差值，区间前用一次主动帧验证观察器。
- 三次往返 1 → 0。T0 为可信点击，T3 为目标最后一条回复中心命中，T4 为聚焦后编辑器收到可信 x 输入并核对实际文本。每次启动各取六次耗时均值。每次回到 0 后强制 V8 完整 GC，取三次 JS 堆已用字节的最小值。
- 用真实 POST 创建定时发送的合成会话，测到对应新行标题可见且中心命中。临时实例销毁前不会派发模型任务，此路径不包括模型响应。长任务从首次热切换到新行出现后 3 秒，blockingMs 累加每项超过 50 ms 的部分。网络覆盖从首屏开始的全流程，按阶段保留侧栏和侧聊请求及解压正文大小。
- 每个指标保留三样本中位数、范围和配对差。只有毫秒指标中位数增加同时超过 15%、20 ms 和同指标 A/A 三对绝对差最大值才报「趋势告警」。基线为零时百分比为 null。同 tag 对照只记录差异。缺失指标、样本不足、页面动作未完成、下载或校验失败等标「基础设施失败」并非零退出。趋势本身不阻断发布。

结果追加到 `~/.local/state/bb-perf-trend/<UTC 时间>-<B>.json`。原始数据在 `samples`，当次配对在 `comparison`，跨次比较在 `history`。宿主、Node、Chromium、测量版本、fixture 和两个插件的 Git 对象相同时，自动读取最早成功的长期参考和上次 A 的成功结果（缺少时取最近成功结果）。可用 `--baseline` 指向特定文件替代上次结果。在同一文件系统写完再以硬链接发布，不覆盖旧文件。自动选择时跳过损坏报告并记录在 `skippedHistory`；显式指定损坏文件会失败。告警或失败不会自动晋升为参考。

BB 脚本型 automation 以集合根目录为工作目录，每周日 Asia/Taipei 04:15 运行，超时 15 分钟。下列命令通过用户级 systemd 启动隔离入口，适用于 BB 服务继承了较低调度优先级的宿主。需在 PATH 中提供 Node 24 和 gh。`--weekly` 自动选择最新两版正式 fork 发布，仅在告警时向 [#33](https://github.com/hxy91819/bb/issues/33) 发送固定摘要。基础设施失败由 automation 记录和重试。

```sh
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
exec systemd-run --user --quiet --wait --pipe --collect --working-directory="$PWD" --setenv=PATH="$PATH" "$HOME/code/bb/scripts/run-resource-isolated" -- node scripts/browser-trend.mjs --weekly
```
