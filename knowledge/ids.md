# 舰体、装配和武器槽位 ID 如何对应
游戏样例　.ship 顶层 hullId 对应 ship_data.csv 的 id。weaponSlots 内的 id 标识该舰体的武器槽。显示名与文件名不能替代标识符。
装配　.variant 顶层 variantId 标识这套装配，hullId 引向舰体。weaponGroups 内的 weapons 以槽位名为键，武器 ID 为值。
核对　两个槽位可以使用同一个武器 ID。反向追踪时分别保留槽位名。继续检查 .wpn 中的 projectileSpecId 和效果类。
限制　以上是静态数据关系。遇到皮肤继承、多来源覆盖或脚本动态修改时，还需核查实际加载来源。用 ss_object 核对来源，用 ss_refs 按使用处反查。
