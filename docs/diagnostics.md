# M5 · 工程检查、影响分析与日志诊断

M5 引入的三个诊断入口在 M6 继续可用。仅在配置文件明确登记日志时才出现 ss_diagnose。所有检查均为本地静态分析。建议先运行 ss_status，确认来源和版本，再按以下顺序排查。

## 第一步　看工程检查报告

`ss_validate({"source":"workshop"})` 检查自建样例。替换为自己的工程 key，或用 game 单独检查本机游戏数据。source 必须已启用数据索引。status 为 ok 只说明查询完成，请看 summary.error、summary.warning 和 summary.review。severity 与 rule 可单独过滤，summary 始终是过滤前的统计。limit 默认 5，最多 20。按原参数带 cursor 继续翻页。

| 规则 | 检查与处理 |
|---|---|
| DATA_PARSE、DATA_READ、DATA_WARNING、JAVA_PARSE | 文件语法、编码、重复列、缺列与源码诊断。失败文件可能只有路径和行号，没有可展开的对象 |
| FIELD_ID、FIELD_LIST、FIELD_WEAPONS | 关键引用类型或结构不符合已建模的数据格式 |
| ID_AMBIGUOUS、REF_AMBIGUOUS | 同名候选或来源冲突。保留每个位置，不裁决加载优先级 |
| REF_MISSING | 可检查的本项目和游戏中都没找到目标。属于当前静态范围内的错误，运行时生成仍需核对 |
| DEPENDENCY_NOT_INDEXED、REF_DEPENDENCY、REF_DYNAMIC | 依赖、资料覆盖或动态构造尚未确认。缺挂载不等于玩家没安装 |
| JAVA_UNVERIFIED | 类名没有匹配当前 Java 声明。检查源码根、JAR 和依赖，只有字节码的实现可能合法 |
| SLOT_ID、SLOT_DUPLICATE、SLOT_UNKNOWN、SLOT_REPEAT | 槽位缺名、重名、装配引用不存在的槽、多个组重复使用同一槽。不同槽可使用同一武器 |
| SLOT_SPECIAL、SLOT_SIZE、SLOT_TYPE | 特殊槽、尺寸和基础类型。兼容混合、复合、协同槽以及小武器装大槽。皮肤继承与改槽效果需要人工复核 |
| HULLMOD_COST、FORMAT_PERCENT | 船插费用列与未识别的半角百分号。仅做风险提示，不执行 Java 格式化 |
| ASSET_MISSING、ASSET_DEPENDENCY | 检查登记 JAR、常用贴图与图标的文件存在性。无来源时保留不确定性。不会执行 JAR 或推断类加载结果 |
| BOUNDS_RADIUS | 以碰撞多边形原点为基准，比较最远顶点距离和 collisionRadius。原版也有超界样例，需实测 |
| RANGE_GAP、RANGE_OVERLAP | 仅在传入 rangeProbe 时计算两舰中心距余量。负值说明给定两个条件没有交集，非负不保证命中 |

示例仅为假设，技能半径和额外间隔须从设计或代码核对后填入。

```json
{
  "source": "my_mod",
  "rangeProbe": {
    "hull": "my_ship",
    "target": "onslaught",
    "targetSource": "game",
    "radius": 500,
    "clearance": 5
  }
}
```

按“施法舰半径 + 目标半径 + 间隔”计算允许的最小中心距。实际表达式若使用最近边界、相位、退回原点或非圆形检测，这个试算不能直接套用。每个可定位字段附 evidence，传 evidence.evidenceId 给 ss_evidence 查看原文。超过 3,000 条问题时返回 partial。

## 第二步　改动前反查

先运行 `ss_object({"source":"workshop","kind":"weapon","id":"demo_lamp"})`，再用返回的 recordId 调用 ss_impact。depth 默认 3，范围 1–6。返回按使用位置计数的直接引用、间接引用、候选代码和回查动作。via 为从起点到该处的中间记录编号，起点与最终引用者另列。按最短路径展开，保留独立槽位。若关系有歧义，在该处停止扩展。

- reference 表示数据字段或关联键形成的边。间接影响用于回归检查，无需逐个替换字符串。
- string_candidate 是同一项目 Java 语法树的精确字符串，pattern_candidate 是两段常量包围一个简单变量的拼接。两类都可能误命中，打开证据复核调用语境和变量范围。设 includeStrings=false 可关闭。未挂载源码、反射、其他拼接与跨 Mod 动态关系可能遗漏。
- 限 500 条引用和 100 条 Java 候选。report.summary.capped 标明触顶。摘要反映代码位置和字段数量，不能等同于舰船数量。资料变更后按使用说明重建。

## 第三步　按需开启日志分类

仅在本地配置中添加以下内容并重启。source 只允许 game 或已登记的工程 key，path 为该根目录下的相对路径，文件名限 .log 或 .log.数字。使用日志别名查询，工具没有任意路径读取参数。

```json
{
  "gameRoot": "D:/games/Starsector",
  "logs": [
    {"key":"recent","source":"game","path":"starsector-core/starsector.log"}
  ]
}
```

`ss_diagnose({"log":"recent","maxBytes":524288})` 只读末尾窗口，默认 512 KiB，最多 1 MiB。截断时从下一完整行开始，window.offset 是该行的字节位置，证据行号相对窗口。最多保留 500 条事件，每行分析前 8,192 个字符。未发现结果只代表此窗口未命中已知模式。

按异常类别归并 Caused by，覆盖格式化、类加载、版本、解析、资源、脚本编译、空对象、内存和音频。只返回固定类别、建议、别名、窗口统计与相对行号，不回传日志原句、堆栈、自由文本或路径。需要在本机核对栈帧和本次加载时间，不能据此把一次异常归到某个 Mod。移除 logs 并重启即关闭这一入口。
