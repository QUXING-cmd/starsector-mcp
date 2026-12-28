# 0.98a-RC8 旧库勘误
皮肤页原引 data/hulls/afflictor.skin 在核查样本中不存在。请参考 data/hulls/skins/afflictor_d_pirates.skin 的 baseHullId、skinHullId。
弹体页原引 data/weapons/proj/harpoon 在核查样本中不存在。请分别参考同目录的 harpoon_mrm.proj（导弹）和 amblaster_shot.proj（一般弹体）。
船体页笼统写 id。请区分 .ship 的 hullId、weaponSlots[].id 及 .variant 的 variantId 和 hullId。
以上为一次本机样本核对，其他版本需复核。旧库原文只读保留。
