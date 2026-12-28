# M3 · 从数据对象追踪到 Java 声明

### 不安装游戏也能试

按 [README](../README.md) 用 examples/demo.config.json 启动服务。示例只涉及虚构的试验艇、信标灯和 Beacon 接口，用于核对静态关系，不用于游戏内加载。

1. 用 `ss_search({"kind":"object","query":"信标灯"})` 按显示名或 ID 片段查找。未限定 kind 时，若同时命中知识条目，最多三条对象预览位于 objects。浏览完整对象结果时指定 kind 为 object。
2. 用 `ss_object({"kind":"weapon","id":"demo_lamp","source":"workshop","fields":["projectileSpecId","everyFrameEffect","csv.range"]})` 对照武器文件和 CSV。取 items 中目标对象的 recordId。
3. 将 recordId 传给 ss_refs，direction 设为 in 时能找到 PORT、STARBOARD 两个槽位。设为 out 时能看到弹体和效果类。按 relation 过滤，depth 选择 1 或 2。翻页时保留原有参数并传入上页的 nextCursor。
4. 将引用的 evidence.evidenceId 传给 ss_evidence 核实数据。对脚本引用，target.evidenceId 对应 Java 类声明。沿 target.recordId 用 in 反查相关数据，或将 target.id 与 target.source 交给 ss_api 查成员。
5. 用 `ss_object({"kind":"variant","id":"demo_dawn_standard","fields":["weaponGroups[0].weapons.PORT"]})` 精确读取单个槽位。含空格的键可写为 `weaponGroups[0].weapons["WS 016"]`。传输时按客户端的 JSON 规则转义引号。

### 对象与字段

| kind | 文件与身份字段 | 补充数据 |
|---|---|---|
| ship | .ship 的 hullId | hulls/ship_data.csv 的 id |
| skin | .skin 的 skinHullId | baseHullId 指向基础舰体 |
| variant | .variant 的 variantId | hullId 可引用舰体或皮肤 |
| weapon | .wpn 的 id | weapons/weapon_data.csv 的 id |
| projectile | .proj 的 id | 从武器的 projectileSpecId 查找 |
| system | .system 的 id | shipsystems/ship_systems.csv 的 id |
| hullmod | hullmods/hull_mods.csv 的 id | script 指向 Java 类 |
| description | strings/descriptions.csv 的 id 与 type | 可另传 type，例如 SHIP、WEAPON 或 SHIP_SYSTEM |
| mod | 工程根目录 mod_info.json 的 id | 可读版本、名称、声明的依赖和入口类 |

默认返回常用字段、对象键名、原始文件及内容指纹。fields 指定字段时优先读对象文件，没有同名属性再查表。可显式用 spec. 与 csv. 区分。origins 保留行号、CSV 的一基列号和证据编号。columns=true 附上原始 CSV 列名顺序，csv.#1 代表第一列，重复列可以逐列读取。列名重名时按名读取首列并提示。CSV 值按字符串保留，空字符串、缺列和字符串 "0" 分别表示，missing 收录缺失字段。对象文件中显式 null 保持 null。超出展示预算的值列在 omitted，可按子字段或证据继续核查。

### 引用关系

| relation | 方向为 out 时的含义 |
|---|---|
| hull、baseHull | 装配或皮肤指向舰体 |
| weapon、builtInWeapon | 武器组或舰体内置槽位指向武器，slot 与 field 记录具体使用处 |
| module、codexVariant、drone | 模块、图鉴或无人机装配 |
| system、defense、hullmod | 舰体或装配指向系统、特殊防御系统或船插 |
| projectile、payload、systemWeapon | 弹体、载荷武器或系统生成的武器 |
| description | 同 ID 与对应类型的描述，或明确提供的 descriptionId |
| script | 完整类名与 Java 类型声明的对应关系，保留 Java 来源与行号 |

关系筛选对每一跳都生效。想跨越不同关系时先取消筛选或逐跳查询。每次最多遍历 500 条边，环路不会重复访问。分页或遍历截断由 truncated、nextCursor 与 edgeLimitReached 标记。重复使用同一目标的槽位各自保留。

- **来源隔离**　game 表示本机游戏安装目录，可能含汉化。项目用独立 key 标识。每个项目关联自身、game 和显式声明的已挂载直接依赖，Java 另可关联 api。直接依赖标为 dependency_candidate。反查 game 或 api 共用目标可能看到多个来源，每条引用保留来源。
- **歧义**　同源只有一份对应对象时才附入 CSV 行。多份同 ID 规格会保留各自记录和独立表格候选。跨源或同源冲突返回 ambiguous，引用保留候选数量和前六项，停止向歧义目标扩展。不能据此判断游戏加载顺序。
- **证据**　resolved 表示字段对应唯一已索引的数据记录。class_candidate 表示完整类名匹配，并不验证接口兼容性和运行时加载。class_unverified、dependency_unknown、unresolved 分别表示未找到对应 Java 声明、缺少基础游戏来源、已接入来源中没有匹配数据。dynamic_unknown 标记看似变量的未解析引用。脚本运行时拼接、外部依赖和未收录字段可能产生更多关系。
- **时效**　服务使用内存快照，启动期间可用 ss_status 查看 data 和 java 的进度。对象查询复核已找到的文件，引用查询复核相关数据文件，源码原文由 ss_evidence 单独复核。增删文件、切换来源或修改工程后请重启重建。跨快照游标和记录号不能混用。

### 读取范围和限制

只读所配置来源中的 data 目录及根 mod_info.json。八类对象递归发现，十六张 CSV 按标准相对路径读取。生涯与经济类型详见同目录 campaign.md。跳过链接、隐藏目录、构建目录等。默认严格 UTF-8，支持 BOM。非 UTF-8 数据请显式指定来源编码。rules.csv 上限 12 MiB，其他单文件 4 MiB，累计 64 MiB，最多 12,000 份数据文件，单次 JSON 预算 12 KiB。

对象解析器支持注释、尾逗号、裸枚举、分号分隔、小数和 f 后缀，记录注释行段。普通重复键给出警告并选后值，重复身份键拒绝入库。CSV 处理多行引号、成对双引号、空列和表头顺序。首格以 # 开始的行、空行和仅 number 有值的占位行不会成为对象。未知语法、链接或解码失败保留文件诊断。CLI 对账按来源和文件类型列出统计与异常，读取失败时返回非零退出码。重复 ID 等建模警告单列为 partial。
