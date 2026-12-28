# 九层天 · 唯一舰赏金验收

**结果**　MCP 从旧版中追到 93 条相关语法与注册证据，能定位七舰编成和 250,000 星币付款。原工程 29 项测试以及本轮新增的 7 项断言均通过。这里的“通过”表示所述行为能在模拟环境中复现。没有新建玩家生涯、载入玩家存档或验证磁盘存读档。

## 任务经过

以下文件与行号来自本机旧赏金工程，来源 key 为 nine。入口类为 src/empyrean/EmpyreanModPlugin.java。下文的任务类和进度类分别为同目录 campaign 下的 EmpyreanBounty.java 和 BountyProgress.java。

| 环节 | 查到的行为 | 主要出处 |
|---|---|---|
| 注册 | modPlugin 指向 EmpyreanModPlugin。加载生涯与新游戏经过初始时间后都会调用 install | mod_info.json 第 11 行，入口类第 16–21 行 |
| 防止重复 | 先查持久化对象，缺失时检查已有情报或建立新实例，登记情报、脚本和监听器 | 任务类第 37、49–74 行 |
| 唯一性 | 扫描玩家舰队、星区舰队、市场及子市场封存船。接取时再次核查 | 任务类第 76–102、117–124 行 |
| 接取 | “九层天：不速之客”通过情报按钮进入 acceptBounty。未找到可用星系时可重试 | 任务类第 104–138、218–220、243–249 行 |
| 生成 | 建立目标舰队，添加旗舰和护航，以成员 ID 追踪旗舰。舰队设置独立战役内存标记 | 任务类第 40–42、139–170 行 |
| 付款 | 检查正确目标、参战与阵营、玩家胜利、旗舰是否已离开目标编制以及进度标记。通过后发放一次 250,000 星币 | 任务类第 39、178–191 行，进度类第 15–21 行 |
| 回收 | 给旗舰的独立装配设可回收标签。回收通知按旗舰成员 ID 核对，同型号替代舰不算 | 任务类第 141–145、194–202 行 |
| 目标消失 | 接取后目标舰队已消失且没有在战斗中时，记录 unavailable，委托不重建 | 任务类第 204–216 行 |

**主要标识**　持久化键为 `empyrean_unique_bounty_v1`，按钮标识为 `empyrean_accept_bounty`，舰队内存键为 `$empyrean_unique_bounty`。三者分别对应跨加载对象、UI 操作和舰队标记。当前工程通过 Java 情报按钮接取，未发现专属 rules.csv。不能把这点判为缺少任务逻辑。

### 舰队

| 装配 | 数量 | 匹配来源 |
|---|---:|---|
| empyrean_sovereign_Standard | 1 | nine |
| eagle_Balanced | 2 | game |
| hammerhead_Balanced | 2 | game |
| wolf_Strike | 2 | game |

MCP 将第 147 行的循环变量回查至第 40 行的 ESCORTS 数组，保留了重复元素。装配记录均有唯一候选，已逐项展开证据。模拟测试另行确认目标编制共七艘，只有旗舰获得特殊回收标签。玩家需要通过正常战后回收操作获得舰船。模拟中获胜发钱并不会直接向玩家舰队添加一艘船。

## 两个容易忽略的边界

**A　先失去旗舰，后击败护航。** 模拟目标舰队在一场玩家未参与的战斗中失去旗舰。该回调不付款。随后在同一舰队仍存在的前提下，让玩家赢下与剩余护航舰的另一场战斗，模拟结果为支付 250,000，recovered 仍为 false。代码核查的是结算时编制中是否仍有该旗舰，没有记录旗舰离开发生在哪场战斗。若任务要求玩家亲自在本场击毁或瘫痪旗舰，建议后续评估增加本场证据。当前脚本含忽略其他舰队等标记，真实生涯能否触发这个前提仍待验证。

**B　先回收，后收到胜利回调。** 先投递指定旗舰的回收通知，recovered 成为 true，余额仍为 0。之后投递合格胜利通知，余额成为 250,000，回收状态保留。两条回调相互独立。测试人为改变了通知次序，没有推断引擎必然使用这个顺序。

两组额外断言只在独立测试目录中生成的夹具副本里执行。原始项目、测试、安装目录和玩家存档均未写入。

## 和当前双舰版对照

两边 ID 都是 empyrean，版本标识同为 1.1.0。ss_compare 确认 Mod 元数据有四项差异，涉及名称、描述、JAR 列表首项和 modPlugin。只有旧版声明了上述生涯入口。

| 同一舰体的字段 | 旧赏金版 nine | 当前双舰版 empyrean |
|---|---:|---:|
| CSV 舰名 | 至高天 | 荣耀 |
| 舰体文件 hullName | 至高天 | 荣耀 |
| 装甲 | 2,500 | 3,000 |
| 幅能上限 | 30,000 | 50,000 |
| 最高航速 | 39 | 45 |
| 装配点 | 369 | 400 |
| 峰值时间 | 999 | 1,000 |
| supplies/rec | 40 | 70 |

每个存在的对比值都可回到相应文件。相同 ID 和版本号不能证明存档兼容。本次只做并排查询。仍建议让旧赏金存档配套运行旧工程，未来迁移需单独验证。

## 独立复验 · MagicLib

第二个真实工程使用本机 MagicLib 1.5.6，其 mod_info 声明游戏版本为 0.98a-RC7。未启用或启动该 Mod。按该工程自己的文件核对了以下路径。

| 检查 | 源码位置 |
|---|---|
| 酒吧入口与选项 | data/campaign/rules.csv 第 3–4 行。ShouldShowMagicBountyBoard 和 ShowMagicBountyBoardCmd 均找到对应 Java 命令类 |
| 载入赏金管理器 | Magic_modPlugin.java 第 142 行 |
| 保存活动赏金 | MagicBountyCoordinator.java 第 124、152、156 行，使用战役内存键 $MagicBounties_active_bounties |
| 生成舰队 | MagicBountyCoordinator.java 第 422 行开始使用构建器，旗舰与护航来自配置表达式 |
| 情报和付款 | ActiveBounty.java 第 197、231 行。奖励来自 getRewardCredits()，未推断成固定金额 |

额外挂载 LazyLib 后，MagicLib 的 dependencies[0].id 可追到 lw_lazylib，返回 dependency_candidate。之前的未挂载提示消失。剩余一项 ML_skinSwap 的实现类未在 Java 索引中定位。人工核对到 src/org/magiclib/paintjobs/MagicPaintjobHullMod.kt 第 15 行的 Kotlin 声明，不能据此判定类缺失。

## 复现

本机专用配置为 .local/m6.local.json，日常配置保持不变。项目 key 分别为 nine、empyrean 和 magic，游戏为 game。日常版与旧工程均打开 data，Java 根目录为各自的 src，MagicLib 使用 src/org/magiclib。运行 `npm run check:m6`，产生本机原始报告 .local/m6-audit.json。另一个可选配置 .local/m6-cache.local.json 增加了 lazy，只用于对照。

```json
{"source":"nine","query":"九层天","phase":"fleet","limit":12}
```

将 phase 改为 persistent、condition、reward、recovery 查看相应证据。第二个样本用 magic 查询 magiclib_bountyboard_selected，筛选 rules 阶段。查询两代工程的舰体差异时使用 ss_compare。

```json
{"left":"nine","right":"empyrean","kind":"ship","id":"empyrean_sovereign","limit":12}
```

测试脚本 test/bounty-fixture.ps1 只供显式本机验收。需传入受信任的旧工程、游戏和 JDK 根目录。它在 .local 新目录里编译并运行该工程的测试，不会由 MCP 自动执行，也不随试用包分发。
