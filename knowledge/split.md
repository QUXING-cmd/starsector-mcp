# 拦截致命伤害、生成细胞与回收
入口　HullDamageAboutToBeTakenListener.notifyAboutToTakeHullDamage 返回 true 可否决本次船体伤害。扎克用 splitUsed 限制每场一次，分裂期间单独保护本体。
生成　CombatFleetManagerAPI.spawnShipOrWing 有三、四、五参重载。案例用四参生成四块细胞，传入装配 ID、位置、朝向和初始推进时长 0。仅凭实参个数不能解析所有 Java 重载。
恢复　零块回收触发死亡处理。成功回收一至四块分别恢复 20%、30%、40%、50% 的结构与装甲。ArmorGridAPI.getMaxArmorInCell 取单格上限，乘恢复比例后用 setArmorValue 逐格写入并同步。
待实测　被摧毁的细胞不计回收。核对碰撞恢复、战斗提前结束、再次致命受击与零回收路径。公式测试无法证明复活流程在游戏里全部通过。
