# 用 Starsector MCP 查生涯任务与版本差异

本地离线包附有自建 Dawn 示例。用 examples/demo.config.json 启动即可跟着下面的步骤查询。所有源码与表格读取都在已登记范围内，工具不会运行战役、执行规则或打开玩家存档。

## 1　定位入口

先调用 ss_status 检查来源。工程配置需打开 data 才能看到注册表和 mod_info.json。用 javaRoots 指定可读取的相对源码目录。只有 JAR 的 Mod 不会产生 Java 源码证据。game 是本机游戏数据，api 是公开 Java 声明源。

| 目标 | ss_campaign 业务参数 |
|---|---|
| 自建任务概览 | `{"source":"workshop","limit":16}` |
| 从触发器找规则 | `{"source":"workshop","query":"DawnOffer","phase":"rules"}` |
| 查写入存档的键 | `{"source":"workshop","phase":"persistent","query":"dawn.delivery","mode":"match"}` |
| 查看付款表达式与条件 | `{"source":"workshop","phase":"reward"}` |
| 从常量或循环查舰队装配 | `{"source":"workshop","phase":"fleet"}` |
| 查询游戏人物任务 | `{"source":"game","query":"gaData","phase":"entry"}` |

先用默认 trace 从标题、宿主类、方法、规则 ID、操作名或键找到相关记录。直接命中标为 direct，同一宿主标为 same_owner，简单类名推断的邻接关系标为 related_candidate。只查字面命中使用 match。未指定 phase 时先展示各阶段的代表项，summary.phases 统计检索范围中的证据条数。顺序便于阅读，不代表运行先后。每页默认 5 条，上限 20 条，沿用其他参数并传 nextCursor 翻页。

支持的阶段有入口 entry、规则 rules、情报 intel、接取 accept、舰队 fleet、战斗 battle、奖励 reward、回收 recovery、跨读档数据 persistent、内存 memory、条件 condition、状态 state、经济 economy 和技能 skill。阶段基于语法节点、宿主与常见调用名匹配。无法从任意自定义封装中自动推断完整任务。

## 2　把证据串起来

- 按 evidence.evidenceId 用 ss_evidence 打开原文。binding 指向同一类型内可辨认的 final 常量。values 是字面值或简单引用，数组重复项保留，valueCount 计的是静态值。variants 列出与数据对象的候选关联。变量、函数返回值或配置给出的动态奖励要继续查来源。
- guard 是附近的 if 条件线索。还需看提前返回、else 分支、方法内其他判断和战斗回调顺序。API 声明和回调出现过，均无法证明实际触发过。
- 规则按 id、trigger、conditions、script、options 查询。对常见 FireAll、FireBest、AddBarEvent 和命令类提供链接候选；memoryKeys 提取可能的 $ 键。选择项与规则 ID 同名只作线索。规则指令不按普通 Java 类全名处理。规则存在于其他文件、动态拼接或由插件注册时，需结合脚本核查。
- rules 为 none_in_scope 时还可以有纯 Java 任务。getPersistentData 和 MemoryAPI 分开列出。仅凭使用了内存键无法判定其保存期限。
- 游戏注册表的 plugin 和技能效果类可继续用 ss_refs 与 ss_api 查证。项目源码中的实现细节使用 ss_campaign。公开 API 包里的类声明仍用 ss_api 查。

## 3　比较两个来源

`ss_compare({"left":"workshop","right":"workshop","kind":"rule","id":"dawn_start","rightId":"dawn_offer"})` 比较同一来源内两个规则。比较两个版本时将它们分别挂为不同 key，left 取基准 key，right 取目标 key，省略 rightId 即比较相同 ID。支持 ss_object 的数据类型，可按 type 消除描述表歧义，按 prefix 过滤 csv. 或 spec. 字段。

结果区分 changed、left_only 和 right_only。每侧给出 present、值及实际来源。字符串过长会裁剪并保留摘要。数组按位置比较；CSV 按唯一列名或重复列的物理序号比较。空字符串、缺列、显式 null 和数值零分开处理。字段顺序和注释变更可由文件摘要识别。脚本全文、二进制、游戏内存及玩家存档不在对象差异范围内。

resolution 固定为 unknown。单侧有多个匹配记录时返回 ambiguous；未挂载来源返回 unavailable。两个已挂载来源都查无对象时返回 not_found。结果不代表引擎的覆盖赢家。重建或重启后重新取游标和证据编号。

## 4　可查的新增数据

| kind | 文件及键 |
|---|---|
| rule | campaign/rules.csv 的 id |
| mission、barEvent | campaign/person_missions.csv 的 mission id、bar_events.csv 的 bar event id |
| commodity、industry、condition | campaign 下 commodities、industries、market_conditions 三张 CSV 的 id |
| submarket、specialItem、ability | campaign 下 submarkets、special_items、abilities 三张 CSV 的 id |
| skill、aptitude | .skill、characters/skills/skill_data.csv、aptitude_data.csv 的 id |
| faction | .faction 的 id |

只考虑已挂载的同一工程、本机游戏，以及 mod_info.dependencies 声明的直接依赖。来自依赖的静态对应标为 dependency_candidate。只因文件同名、Mod ID 相同或目录相邻不会建立依赖。多个版本同时声明能提供同一个对象时，保留歧义。未推断传递依赖、CSV 合并结果、脚本注入、运行时优先级或存档迁移能力。
