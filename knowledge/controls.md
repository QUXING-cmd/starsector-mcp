# 按住护盾键蓄力，松开释放
查证路径　从 EveryFrameCombatPlugin.processInputPreCoreControls 查看核心输入处理前的事件，区分按下与抬起。
项目用法　InputEventAPI.isControlDownEvent 和 isControlUpEvent 配合 SHIP_SHIELDS，在确认由玩家驾驶且输入可用后处理事件。consume 只用于已经接管的输入。控制名称是案例中的取值。
状态设计　按下时验证能否蓄力，松开或超时只释放一次。切换控制、死亡与离场时显式处理未结束的蓄力。
待实测　暂停、指挥界面或切换自动驾驶期间松键，记录是否收到抬起事件和是否错误触发第二次释放。方法声明不保证引擎事件顺序。
