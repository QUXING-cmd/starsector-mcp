# 接手 Starsector MCP

> 这里的版本号与本地提交编号记录了首次公开发布前的开发过程。当前公开版从 v0.3.0 开始，使用 [MIT 许可](../LICENSE)。历史阶段的发布状态仅指当时。

先看 [README](../README.md)、[对象与引用指南](data.md)、[生涯与版本对比](campaign.md) 和 [验收记录](validation.md)。M6 已完成本地验收。主线入口如下。

| 文件 | 作用 |
|---|---|
| [src/sources.ts](../src/sources.ts) | 配置解析、根目录、UTF-8、文件大小与路径检查 |
| [src/catalog.ts](../src/catalog.ts) | 内置资料、旧库清单与登记片段，逐行建立条目、来源统计和证据标识 |
| [src/query.ts](../src/query.ts) | 搜索排序、分页、勘误、重新读盘复核与展示预算 |
| [src/java/inputs.ts](../src/java/inputs.ts) | ZIP 目录预检、限量解压、CRC、项目目录范围与源码指纹 |
| [src/java/parser.ts](../src/java/parser.ts) | Web Tree-sitter + Java WASM，提取具名成员、Javadoc、直接继承与调用候选 |
| [src/java/index.ts](../src/java/index.ts) | 异步快照、按名索引、状态与分页、源码证据 |
| [src/java/legacy.ts](../src/java/legacy.ts) | 按来源与声明位置对比老库，保留勘误和证据 |
| [src/data/parse.ts](../src/data/parse.ts) | 宽松对象、带物理位置的 CSV |
| [src/data/store.ts](../src/data/store.ts) | 数据源、快照、同源合并和覆盖报告 |
| [src/data/access.ts](../src/data/access.ts) | 对象查询、中文名称、字段投影、分页和证据 |
| [src/data/refs.ts](../src/data/refs.ts) | 双向关系、候选、歧义和遍历上限 |
| [src/mcp/server.ts](../src/mcp/server.ts) | SDK 传输、工具描述与响应 |
| [src/analysis/validate.ts](../src/analysis/validate.ts) | 资源、数据、装配、证据分级与几何试算 |
| [src/analysis/impact.ts](../src/analysis/impact.ts) | 反向影响、逐处引用与 Java 候选 |
| [src/analysis/diagnose.ts](../src/analysis/diagnose.ts) | 日志别名、脱敏分类与窗口位置 |
| [src/java/campaign.ts](../src/java/campaign.ts) | 项目 Java 语法树、事件、常量与简单循环 |
| [src/analysis/campaign.ts](../src/analysis/campaign.ts) | 任务主题、规则、证据和阶段筛选 |
| [src/analysis/compare.ts](../src/analysis/compare.ts) | 静态对象字段比较，缺失、重复和两端来源 |
| [src/cli/audit.ts](../src/cli/audit.ts) | 输出完整只读对账 JSON |
| [test](../test) | SDK、Codex、本地资料与演示工程验收 |

### M4 交接 · 0.1.0-rc.1

- [缓存](../src/cache.ts) 和 [工作区切换](../src/workspace.ts) 使用内容摘要与独立命名空间。变更解析器语义时请同步更新缓存键版本，保持 memory 为默认值。
- [盲测报告](minimax.md)、[题库](../eval/questions.json)、[专题模板](../knowledge-template.md) 和 [离线打包工具](../tools/bundle.py) 已归档。题库已参与调优，后续回归要另准备未见问法。
- 开发基线依次运行 npm ci --ignore-scripts、npm test、npm run format:check。真实资料就绪时再跑 check:local、check:data、check:codex、exam 和 perf。交付物用 bundle 及 check:release 验收。保留 .local 与 config.local.json 的忽略规则。
- 本轮使用本机 MiniMax Code 的 12 次新会话进行分组答题，另一次实操通过只读桥接器完成。复测默认不会发送外部请求。公开发布与日常 MCP 注册均未执行。

### M5 交接 · 0.2.0-rc.1

从 44e1933 开始。真实双舰验收使用 npm run check:m5，详见 [现场报告](empyrean-m5.md)。该脚本以当前项目为回归样本，改数据后需要复核断言。config.local.json 默认未登记日志。验收中的日志配置另存于本机 .local，不能发布。Java 索引标签为 java-3。候选包保留 0.1.0-rc.1 与 0.2.0-rc.1。

### M6 交接 · 0.3.0-rc.1

开发基线为 23d92ef。执行 npm run check:m6 需要独立的 .local/m6.local.json。本机取证输出在 .local/m6-audit.json 和 .local/m6-coverage.json。旧工程的额外测试脚本、参数和解释见 [九层天报告](nine-heavens.md)。候选版沿用自建示例，不包含旧工程、第三方素材或用户配置。

Java 解析标签已升至 java-4，数据快照为 data-2。升级触发 Java 解析缓存重算。关注规则表诊断、主动声明的直接依赖、无源码或 Kotlin 实现，以及奖励条件的场景证据。M0 至 M6 的本地计划到此完成。真实生涯存读档、正式发布许可和游戏内自动化仍未验证或批准。
