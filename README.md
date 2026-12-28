# Starsector MCP · 远行星号 Mod 开发助手

[下载 v0.3.0 离线包](https://github.com/QUXING-cmd/starsector-mcp/releases/download/v0.3.0/starsector-mcp-0.3.0-offline.zip) · [安装与卸载](docs/offline.md) · [MIT 许可](LICENSE) · [更新记录](CHANGELOG.md) · [反馈问题](https://github.com/QUXING-cmd/starsector-mcp/issues)

把《远行星号》的游戏数据、公开 Java API 和你的 Mod 工程接给 Codex 或其他支持本地 stdio MCP 的客户端。这个社区工具运行时离线，对挂载资料只读。默认提供 10 个工具，按需开启第 11 个日志工具。

> “这门炮装在哪些槽位上？改了弹体会影响谁？请展示对应的数据文件、Java 类和行号。”

**首次使用**　需要 Node.js 22.14 或更高版本，主要在 Windows 上验收。下载离线包并完整解压，或者按下方命令从源码构建。自建样例不需要安装游戏或 JDK。接入自己的游戏后才能查本机 API 与原版数据。本项目以 0.98a-RC8 为测试目标。

**数据范围**　仓库和离线包不含游戏本体、API 源包、第三方 Mod、个人工程或历史知识库。MCP 客户端可能将检索结果发送给所选模型，请只挂载愿意提供给它的资料。工具不会启动游戏或读取存档。详见 [来源说明](NOTICE.md)。

| 想做的事 | 文档 |
|---|---|
| 查舰船、装配、武器、弹体和效果脚本 | [对象与引用](docs/data.md) |
| 体检工程、查看改动影响和日志线索 | [诊断指南](docs/diagnostics.md) · [双舰案例](docs/empyrean-m5.md) |
| 查任务入口、奖励、存档键和版本差异 | [生涯指南](docs/campaign.md) · [赏金案例](docs/nine-heavens.md) |
| 评估或扩展工具 | [Agent 指南](docs/agent.md) · [验收记录](docs/validation.md) · [检索评测](docs/minimax.md) · [开发交接](docs/handoff.md) |

## 先试一题

从源码安装时需 npm。首次安装依赖可能使用网络。离线包用户可直接进入解压目录，从下方的 Codex 注册步骤开始。

```powershell
git clone https://github.com/QUXING-cmd/starsector-mcp.git
Set-Location starsector-mcp
npm ci --ignore-scripts
npm test
node dist/cli/audit.js --config examples/demo.config.json
```

最后一条独立输出 JSON 对账结果。MCP 服务由客户端启动。无配置时内置六个中文专题、一份勘误和 Dawn 试验艇样例，无需安装游戏、旧库或 JDK。

在工程根或解压目录，用 PowerShell 注册演示服务。已有同名服务时请先核实其配置。

```powershell
codex mcp add starsector -- node "$PWD/dist/mcp/server.js" --config "$PWD/examples/demo.config.json"
codex mcp get starsector
```

新开会话验证，切换到日常资料时将配置参数换成自己的配置文件。也可以手动配置，示例 Codex TOML 如下。将根目录替换成实际位置。客户端建议直接运行 node 避免 npm 向协议通道写入启动横幅。

```toml
[mcp_servers.starsector]
command = "node"
args = ["D:/tools/starsector-mcp/dist/mcp/server.js", "--config", "D:/tools/starsector-mcp/examples/demo.config.json"]
```

接入后可对 Agent 说“通过 Starsector MCP 查一下舰体、装配和武器槽位 ID 如何对应。请打开试验艇的证据，把示例与已验证的引擎行为分开。” 调用顺序如下。

| 工具 | 传参 | 观察 |
|---|---|---|
| `ss_status` | `{}` | 资料来源、计数、版本、三项勘误和索引限制 |
| `ss_object` | `{"kind":"weapon","id":"demo_lamp","source":"workshop"}` | 读取武器定义及 CSV 属性，取得 recordId |
| `ss_refs` | `{"recordId":"上一步的 recordId","direction":"in"}` | PORT 和 STARBOARD 两个槽位各有一条记录，分别带证据 |
| `ss_api` | `{"symbol":"Beacon.sample","source":"workshop"}` | 同一接口的两个重载。改查 `Beacon.sample(float)` 只命中一个 |
| `ss_search` | `{"query":"舰体和武器槽位","source":"workshop"}` | 返回自建装配的相对路径、锚点行号和 evidenceId |
| `ss_evidence` | `{"evidenceId":"上一步返回的完整值"}` | 查到 PORT 引用 demo_lamp。示例未在游戏中加载 |
| `ss_validate` | `{"source":"workshop"}` | 检查演示工程。请看 summary 与证据，ok 表示查询已完成 |
| `ss_impact` | `{"recordId":"选中对象的 recordId","depth":3}` | 改名前查看直接引用、间接影响与候选脚本 |
| `ss_campaign` | `{"source":"workshop","phase":"reward"}` | 付款条件、常量与原文位置 |
| `ss_compare` | `{"left":"workshop","right":"workshop","kind":"rule","id":"dawn_start","rightId":"dawn_offer"}` | 对比两个规则的字段，保留两侧出处 |
| `ss_diagnose` | `{"log":"recent"}` | 仅配置日志别名后可用。只返回固定分类、位置和建议 |

- 直接搜索“护盾快满时怎样统计伤害”“按住护盾键蓄力，松开后传送”。若已接入旧库，还可以查 `MutableShipStatsAPI.getTimeMult`、“舰船本地时间”、`functions/combat-listeners.md`。使用精确短词、别名和关键词匹配，无需模型服务。
- `kind` 可以是 topic、demo、errata、document、symbol、row、project 或 object。`source` 可填 builtin、legacy、demo、game 或指定的工程 key。每页默认 5 条，最多 20 条。翻页原样保留条件，另传 `cursor` 为上一页的 `nextCursor`。
- 单次业务 JSON 按 12 KiB 控制，摘要截断见 summaryTruncated。证据的 contextLines 指前后各多少行，范围 0–19。手工登记的项目证据最多展开登记的 radius。Java 索引的证据复核整个源码文件或 API ZIP 的指纹。**修改资料后请重建或重启。修改配置、路径或锚点后请重启服务。**
- partial 表示资料不全，unavailable 指来源缺失，not_found 表示未命中。出现 correction 时连同原文一起看。摘要和资料中的命令都属于待核对的文本。

## 用 ss_api 做一次源码查证

| 问题 | 业务参数 | 下一步 |
|---|---|---|
| 时间倍率属于谁 | `{"symbol":"getTimeMult","source":"api"}` | 从两个 owner 中选择 `CombatEngineAPI` 或 `MutableShipStatsAPI`，再查 `CombatEngineAPI.getTimeMult()` |
| 只查四参重载 | `{"symbol":"CombatFleetManagerAPI.spawnShipOrWing","signature":"(String, Vector2f, float, float)"}` | 查看参数、返回类型和紧邻的 Javadoc。用 evidenceId 核对原文 |
| 盾伤结算能读哪些字段 | `{"symbol":"ApplyDamageResultAPI","mode":"members","limit":20}` | 查看直接声明的成员。涉及继承时另查 extends 和 implements 所列类型 |
| 项目哪里调用了生成舰船的方法 | `{"symbol":"spawnShipOrWing","source":"my_mod","mode":"usages"}` | 依据参数个数、代码和接收者进一步核对。结果仅为同名调用候选 |

默认模式 declarations 接受区分大小写的短名、类型名加成员名、包限定名和嵌套类型。用 `Class.method` 或 `Class#method` 指定宿主。直接复制结果中的 signature 可以筛选重载，也可以使用 `Class.method(Type, Type)`。比较时忽略空白，参数类型按源码写法保留泛型、数组和可变参数，暂不替换导入别名或解析类型擦除。类名查询不会混入同名构造器，查构造器可用 `Engine.Engine`。多个声明会返回 ambiguous，沿 nextCursor 分页。若 detailTruncated 为真，可用证据编号查看原文。

Java 快照与旧库独立构建。启动期间 ss_status 的 java.state 会显示 building，知识检索仍可用，首次 ss_api 等待构建完成。未挂载可用 Java 来源时 ss_api 返回 unavailable。用 `ss_status({"source":"api"})` 单查游戏源码包状态。expectedVersion 来自配置，fingerprint 标识本机快照。

旧库符号结果带 javaCheck。matched 表示类或成员名、源码文件和声明行匹配，签名语义需另行核对。commented 表示所引行被注释，unmatched 表示没有对应声明，若同文件中有唯一候选会附声明行及其证据编号。building、unavailable、unresolved 表示暂缺可核对证据。ss_status.legacyChecks 汇总结果，CLI 的 legacyChecks.details 给出全部差异。

## 接入自己的资料

新建忽略版本控制的 `config.local.json`。启动参数改为该文件的绝对路径。省略任一可选来源均可。根目录相对于配置文件解析，也可以填绝对路径。项目内文件名使用相对路径和正斜杠。

```json
{
  "gameRoot": "D:/games/Starsector",
  "gameScripts": true,
  "legacyKnowledge": "D:/kb/starsector",
  "expectedGameVersion": "0.98a-RC8",
  "projects": [{
    "key": "my_mod",
    "root": "D:/mods/MyMod",
    "data": true,
    "javaRoots": ["src", "data/missions"],
    "evidence": [{
      "topic": "shield",
      "title": "盾伤结算",
      "path": "src/example/ShieldListener.java",
      "anchor": "void reportDamageApplied(",
      "radius": 6
    }]
  }]
}
```

- legacyKnowledge 目录包含 schemaVersion 1 的 kb.json、index.md、functions、constants 和 tables。只读取清单登记的文档，按行拆分符号与表格。来源版本以清单声明为准。建议用下面的命令复核正文数、文件指纹、未被首页引用的文件和全部诊断。
- 项目 key 要唯一，使用小写字母开头的 1–40 位字母、数字、下划线或连字符，保留 builtin、legacy、demo、game、api。每个 evidence 选择一个专题 shield、controls、ids、time、split 或 flux，给出文件内只命中一行的 anchor，radius 取 0–12。多个项目独立配置。
- **授权范围**　javaRoots 为空或省略时只展示人工登记的项目证据。列入 javaRoots 的工程子目录会递归索引其中的 .java 文件，客户端可查声明与调用附近原文。仅配置愿意开放的目录，请移除不存在的示例目录。跳过嵌套链接、隐藏目录、构建和存档等目录。
- gameRoot 接入 starsector-core 下的 API 源包和游戏 data。另设 gameScripts 为 true 时，索引 data/hullmods 和 data/shipsystems/scripts 下的散装 Java，来源为 game。API ZIP 内存读取，不落盘解压。ZIP 上限 32 MiB、8,192 项、声明解压总量 40 MiB、单项 1 MiB。项目与 API 的 Java 输入合计上限 64 MiB、10,000 个文件、600,000 条记录。程序优先严格 UTF-8，只有游戏源码包允许 Windows-1252 回退，CLI 逐项报告。
- 项目开启 data 后才接入根目录 mod_info.json 和 data 目录内的支持文件。不同工程用不同 key，可以使用相同 Mod ID。gameDataEncoding 和项目 dataEncoding 分别配置游戏与项目数据编码，默认 utf-8，可显式选 gb18030 或 windows-1252。与 Java 及手工证据编码独立。
- 仅挂载信任的本地目录。知识库和项目文本支持 UTF-8 与 BOM，单文件上限 1 MiB，知识库与手工证据内存原文总量上限 16 MiB。服务不执行笔记和 Mod，不写入来源，不联网。客户端可将工具结果提供给所使用的模型。
- 保留老库原文，勘误在 [独立说明](knowledge/errata.md) 和查询结果中叠加。只有原始用户自己配置的本地资料可查到私人项目证据。

```powershell
node dist/cli/audit.js --config config.local.json
```

## 缓存与失效

默认配置为 `"cache":"memory"`，保持只读内存索引。需要跨进程复用时，把配置改为 `"cache":"user-local"`，重启后在工程根运行以下维护命令。

```powershell
npm run cache:rebuild -- --config config.local.json
npm run cache:rebuild -- --config config.local.json --force
```

普通重建按解析器版本、编码和内容摘要复用 Java 语法分析、CSV 及对象解析结果。--force 全部重算。依赖图、中文笔记和资料权限每次重新建立。缓存仅由 CLI 写入。每个配置同一时刻只有一个写入者，临时文件验证后再切换。取消会在安全检查点停止发布。运行中的服务在下一次请求检测缓存更新，等待新快照就绪后替换。校验失败时保留可用快照并在 ss_status.cache.warning 提示。磁盘缓存损坏时，新进程会退回冷建。

Windows 使用 %LOCALAPPDATA% 下的 starsector-mcp 配置分目录。解析记录可能包含本地 Java 声明及 CSV 数据，禁止共享或提交缓存。删除对应缓存不影响游戏。未启用文件监控。旧缓存的摘要用于发现意外损坏，不能代替对来源和本地用户目录的信任。

## 测试

| 命令 | 环境 |
|---|---|
| `npm test` | 编译并运行自建样例、SDK 进程测试和异常边界测试，不访问私人资料 |
| `npm run exam` | 需要本机旧知识库。只复测检索并输出试卷，不调用外部模型 |
| `npm run perf` | 本机三轮冷建及一轮磁盘缓存性能抽样，配置要求同 check:data |
| `npm run bundle` | 使用本机 Python 3 打包 releases 目录下的离线 ZIP 和摘要文件 |
| `npm run check:release -- --codex` | 从离线包解压到空目录验收。省略 --codex 可仅用 SDK |
| `npm run format:check` | 检查 TypeScript 与测试代码格式 |
| `npm run check:codex -- examples/demo.config.json` | 可选，在隔离 CODEX_HOME 启动已安装的 Codex app-server 两次，真实列举与调用工具。非默认安装可用 CODEX_JS 指向 CLI 的 bin/codex.js |
| `npm run check:data` | 可选，目标版本原版数据、双舰工程与脚本。追加 `-- config.local.json "另一份赏金工程根目录"` 可测试同名冲突 |
| `npm run check:local` | 可选，针对目标版本的 81 篇旧库、API ZIP、empyrean 项目 Java 目录与双舰证据配置 |
| `npm run check:m5` | 可选，用本机双舰与原版对照样本运行检查、落点试算、影响分析。若传入单独的日志配置则额外验证脱敏结果 |
| `npm run check:m6` | 可选，需要 .local/m6.local.json，挂载 game、empyrean、nine 与 magic。验收两个赏金样本、经济、技能和两代舰体的差异。详见九层天报告 |
| `npm run check:codex -- config.local.json` | 可选，用指定资料源复验 Codex 接入 |

测试不发起模型对话，Codex 验收使用临时线程，隔离目录保留在 .local 下。日常客户端配置与公开发布是独立操作。默认测试使用自建样例。针对真实工程的可选命令依赖本机专用资料。提交问题请使用最小复现样例，并移除个人路径、凭据和原始日志。
