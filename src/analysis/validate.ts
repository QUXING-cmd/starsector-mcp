import { lstatSync } from 'node:fs';
import { z } from 'zod';
import type { Workspace } from '../workspace.js';
import { safePath, digest } from '../sources.js';
import { at, current, clip, pageInput, paginate } from '../data/access.js';
import { csvField, primary, type Item, type Part } from '../data/store.js';
import type { Location } from '../data/parse.js';

const levels = ['error', 'warning', 'review'] as const;
type Level = (typeof levels)[number];
export const validateInput = {
  source: z.string().min(1).max(40).describe('单个已挂载数据来源，如 workshop、game 或项目 key'),
  severity: z.enum(levels).optional(),
  rule: z.string().min(1).max(64).optional(),
  rangeProbe: z
    .object({
      hull: z.string().min(1).max(256),
      target: z.string().min(1).max(256),
      targetSource: z.string().min(1).max(40).optional(),
      radius: z.number().nonnegative().max(100000),
      clearance: z.number().nonnegative().max(100000).default(0),
    })
    .optional()
    .describe('可选几何假设。按碰撞半径之和加安全间隔检查中心距能否落入技能半径。数值由调用者提供。'),
  ...pageInput,
};
type Request = z.output<z.ZodObject<typeof validateInput>>;
interface Finding {
  rule: string;
  severity: Level;
  message: string;
  action: string;
  source: string;
  evidence: Record<string, unknown>;
  recordId?: string;
  id?: string;
  details?: unknown;
}
interface Slot {
  id: string;
  size?: string;
  type?: string;
}
const sizes = ['SMALL', 'MEDIUM', 'LARGE'];
const compatible: Record<string, string[]> = {
  BALLISTIC: ['BALLISTIC'],
  ENERGY: ['ENERGY'],
  MISSILE: ['MISSILE'],
  HYBRID: ['ENERGY', 'BALLISTIC'],
  COMPOSITE: ['MISSILE', 'BALLISTIC'],
  SYNERGY: ['ENERGY', 'MISSILE'],
};
function asset(root: string, relative: string) {
  try {
    return lstatSync(safePath(root, relative)).isFile();
  } catch {
    return false;
  }
}
function slotsOf(x: Item) {
  const list = x.spec?.spec?.values.weaponSlots;
  return Array.isArray(list)
    ? list.filter((v): v is Slot => !!v && typeof v.id === 'string')
    : undefined;
}
function specLoc(part: Part, field: string): Location {
  return part.spec?.locations.get(field) ?? part.loc;
}

export async function validate(w: Workspace, q: Request, signal?: AbortSignal) {
  const graph = await w.refs.graph();
  const { source } = q;
  const store = w.data;
  const r = store.reports.find((x) => x.key === source);
  const snapshot = graph.snapshot;
  if (!r) return { status: 'unavailable', snapshot, items: [], reason: '未挂载数据来源。' };
  const records = store.items.filter((x) => x.source === source);
  const byRecord = new Map(store.items.map((x) => [x.recordId, x]));
  const pages = new Set(store.pages.filter((p) => p.source === source));
  const findings: Finding[] = [];
  const push = (
    rule: string,
    severity: Level,
    message: string,
    action: string,
    evidence: Record<string, unknown>,
    item?: Item,
    details?: unknown,
  ) => {
    if (findings.length < 3000)
      findings.push({
        rule,
        severity,
        message,
        action,
        source,
        evidence,
        id: item?.id,
        recordId: item?.recordId,
        details,
      });
  };
  function position(part: Part, field: string, loc = specLoc(part, field)) {
    pages.add(part.page);
    return { field, source: part.page.source, ...at(part.page, loc, store.snapshot) };
  }
  const game = store.reports.find((t) => t.key === 'game');
  const gameRoot = store.pages.find((p) => p.source === 'game')?.root;
  const metadata = records.find((x) => x.kind === 'mod');
  const deps = metadata?.spec?.spec?.values.dependencies;
  const openWorld =
    !!(Array.isArray(deps) && deps.length) ||
    !game ||
    game.state === 'unavailable' ||
    !!r.formats.json?.failed ||
    [r, game].some((s) => s.issues.length > s.failed);
  // A malformed weapon file cannot hide a projectile definition. Scope uncertainty to the target format.
  const relevant: Record<string, string[]> = {
    ship: ['ship', 'skin', 'ship_data.csv'],
    weapon: ['wpn', 'weapon_data.csv'],
    variant: ['variant'],
    projectile: ['proj'],
    hullmod: ['hull_mods.csv'],
    system: ['system', 'ship_systems.csv'],
    description: ['descriptions.csv'],
  };
  const incompleteKind = (kind: string) =>
    [r, game].some((s) => (relevant[kind] ?? []).some((k) => s?.formats[k]?.failed));
  for (const issue of r.issues) {
    const [path, reason] = issue.split(' · ');
    const line = Number(reason?.match(/^L(\d+)/)?.[1]) || undefined;
    const parse = !!reason && /^(L\d+ |CSV |ID |NUL)/.test(reason);
    push(
      parse ? 'DATA_PARSE' : 'DATA_READ',
      parse ? 'error' : 'review',
      clip(issue, 350),
      '检查路径、编码和字段格式，修正后重建索引。',
      { path: clip(path, 250), line },
    );
  }
  for (const warning of r.warnings) {
    if (warning.startsWith('同源重复 ID')) continue;
    const path = warning.split(/ L\d+| · /)[0];
    push('DATA_WARNING', 'warning', clip(warning, 350), '对照原表头、单元格和重复键检查加载结果。', {
      path: clip(path, 250),
      line: Number(warning.match(/\bL(\d+)/)?.[1]) || undefined,
    });
  }
  const javaReport = w.java.reports.find((t) => t.key === source);
  for (const issue of javaReport?.issues ?? []) {
    push(
      'JAVA_PARSE',
      'review',
      clip(issue, 300),
      '请检查 Java 声明和目录，部分脚本可能没有建立索引。',
      { source, diagnostic: clip(issue, 300) },
    );
  }
  if (Array.isArray(deps))
    for (const dep of deps) {
      const id = typeof dep === 'string' ? dep : dep?.id;
      if (typeof id !== 'string' || store.reports.some((s) => s.key !== source && s.mod?.id === id))
        continue;
      push(
        'DEPENDENCY_NOT_INDEXED',
        'review',
        '声明依赖未在本次挂载中找到 · ' + clip(id, 160),
        '核对依赖 Mod 的安装与启用状态，未挂载不等于未安装。',
        position(metadata!.spec!, 'dependencies'),
        metadata,
      );
    }
  let checkedEdges = 0,
    assets = 0;
  for (const item of records) {
    signal?.throwIfAborted();
    const { spec, csv } = item,
      v = spec?.spec?.values ?? {};
    const links = graph.forward(item.recordId);
    checkedEdges += links.length;
    if (spec) {
      const requireId = (key: string, required: boolean) => {
        const value = v[key];
        if ((value === undefined && !required) || (typeof value === 'string' && !!value.trim())) return;
        push(
          'FIELD_ID',
          'error',
          key + ' 应为非空标识。',
          '核对定义文件，避免将显示名、数字或空值作为引用。',
          position(spec, key),
          item,
        );
      };
      if (item.kind === 'variant') requireId('hullId', true);
      if (item.kind === 'skin') requireId('baseHullId', true);
      if (item.kind === 'weapon') requireId('projectileSpecId', false);
      for (const field of [
        'weaponGroups',
        'weaponSlots',
        'builtInMods',
        'hullMods',
        'sMods',
        'permaMods',
      ]) {
        if (v[field] !== undefined && !Array.isArray(v[field])) {
          push(
            'FIELD_LIST',
            'warning',
            field + ' 的结构不是列表，相关引用可能被跳过。',
            '请和同类原版文件对照，确认该格式是否支持。',
            position(spec, field),
            item,
          );
        }
      }
      if (Array.isArray(v.weaponGroups))
        for (const [i, group] of v.weaponGroups.entries()) {
          const defs = group?.weapons;
          if (
            !defs ||
            typeof defs !== 'object' ||
            Array.isArray(defs) ||
            Object.entries(defs).some(
              ([key, val]) => !key.trim() || typeof val !== 'string' || !val.trim(),
            )
          )
            push(
              'FIELD_WEAPONS',
              'warning',
              '武器组缺少有效的槽位到武器 ID 映射。',
              '核对该组是否故意留空。',
              position(spec, 'weaponGroups[' + i + ']'),
              item,
            );
        }
    }
    if (item.warnings.length)
      push(
        'ID_AMBIGUOUS',
        'warning',
        '同一来源内存在同类同 ID 的多个候选。',
        '对照物理文件与覆盖方式，保留合法皮肤和不同描述类型。',
        position(primary(item), 'id'),
        item,
      );
    for (const link of links) {
      for (const target of link.targets)
        for (const page of graph.pages(target.recordId)) pages.add(page);
      if (link.state === 'resolved' || link.state === 'class_candidate') continue;
      if (
        link.state === 'dependency_candidate' ||
        (link.relation === 'dependency' && !link.targets.length)
      )
        continue;
      const evidence = {
        source: link.page.source,
        field: link.field,
        ...at(link.page, link.loc, store.snapshot),
      };
      const target = clip(link.kind + ' / ' + link.id, 200);
      if (link.state === 'ambiguous')
        push(
          'REF_AMBIGUOUS',
          'warning',
          '存在多个目标 · ' + target,
          '按来源与文件逐一核实，不推断覆盖优先级。',
          evidence,
          item,
        );
      else if (link.kind === 'java')
        push(
          'JAVA_UNVERIFIED',
          'review',
          '未定位实现类 · ' + target,
          '检查 Java 根目录、声明全名和编译后的 JAR。仅打包字节码的实现可能合法。',
          evidence,
          item,
        );
      else if (link.state === 'dynamic_unknown')
        push(
          'REF_DYNAMIC',
          'review',
          '动态引用待确认 · ' + target,
          '检查脚本构造的实际标识。',
          evidence,
          item,
        );
      else if (openWorld || incompleteKind(link.kind) || link.state === 'dependency_unknown')
        push(
          'REF_DEPENDENCY',
          'review',
          '未在已挂载范围内定位 · ' + target,
          '补齐游戏或依赖数据，先排除来源不全。',
          evidence,
          item,
        );
      else
        push(
          'REF_MISSING',
          'error',
          '静态引用在本项目和游戏中无目标 · ' + target,
          '核对实际 ID 和大小写。若依赖运行时生成或其他 Mod，还需单独确认。',
          evidence,
          item,
        );
    }
    if (item.kind === 'ship' && spec) {
      const seen = new Map<string, string>();
      for (const [i, slot] of (Array.isArray(v.weaponSlots) ? v.weaponSlots : []).entries()) {
        if (
          slot?.id &&
          seen.has(slot.id) &&
          [slot.type, seen.get(slot.id)].some((t) => ['SYSTEM', 'DECORATIVE'].includes(t))
        ) {
          push(
            'SLOT_SPECIAL',
            'review',
            '特殊槽与另一槽共用标识。',
            '区分系统、装饰和可装配槽，先核实实际用途。',
            position(spec, 'weaponSlots[' + i + '].id'),
            item,
          );
        } else if (!slot || typeof slot.id !== 'string' || !slot.id.trim() || seen.has(slot.id)) {
          push(
            slot?.id ? 'SLOT_DUPLICATE' : 'SLOT_ID',
            'error',
            '武器槽标识为空或重复。',
            '修正槽位 ID 并同步装配和内置武器映射。',
            position(spec, 'weaponSlots[' + i + '].id'),
            item,
          );
        }
        if (slot?.id && (!seen.has(slot.id) || !['SYSTEM', 'DECORATIVE'].includes(slot.type)))
          seen.set(slot.id, slot.type);
      }
      const bounds = v.bounds,
        radius = v.collisionRadius;
      if (
        Array.isArray(bounds) &&
        bounds.length &&
        typeof radius === 'number' &&
        bounds.every(Number.isFinite)
      ) {
        let far = 0,
          vertex = 0;
        for (let i = 0; i + 1 < bounds.length; i += 2) {
          const dist = Math.hypot(bounds[i], bounds[i + 1]);
          if (dist > far) {
            far = dist;
            vertex = i;
          }
        }
        if (far > radius + 1e-6)
          push(
            'BOUNDS_RADIUS',
            'warning',
            '轮廓顶点距原点 ' + far.toFixed(3) + '，超过声明碰撞半径 ' + radius + '。',
            '核实运行时碰撞半径和精确边界，调整前先复测擦边接触。',
            position(spec, 'bounds[' + vertex + ']'),
            item,
            {
              point: bounds.slice(vertex, vertex + 2),
              radius,
              minimumIntegerRadius: Math.ceil(far),
              radiusEvidence: position(spec, 'collisionRadius'),
            },
          );
      }
    }
    if (spec && (item.kind === 'ship' || item.kind === 'variant')) {
      const hullTarget = links.find((e) => e.relation === 'hull');
      const hull =
        item.kind === 'ship'
          ? item
          : hullTarget?.targets.length === 1
            ? byRecord.get(hullTarget.targets[0].recordId)
            : undefined;
      // Skin inheritance and modules need separate resolution. Never substitute base slots.
      const slots = hull?.kind === 'ship' ? slotsOf(hull) : undefined;
      const used = new Set<string>();
      for (const link of links.filter(
        (l) => l.relation === 'weapon' || l.relation === 'builtInWeapon',
      )) {
        if (!link.slot) continue;
        const evidence = position(spec, link.field, link.loc);
        if (used.has(link.slot))
          push(
            'SLOT_REPEAT',
            'error',
            '同一装配多次指定槽位 ' + link.slot,
            '移除多余的组内分配。不同槽位可共用同一武器。',
            evidence,
            item,
          );
        used.add(link.slot);
        if (!slots) continue;
        const slot = slots.find((s) => s.id === link.slot);
        if (!slot) {
          push(
            'SLOT_UNKNOWN',
            'error',
            '舰体中未找到武器槽 ' + link.slot,
            '核对目标舰体和槽位名。',
            evidence,
            item,
          );
          continue;
        }
        const weapon = link.targets.length === 1 ? byRecord.get(link.targets[0].recordId) : undefined;
        const specValues = weapon?.spec?.spec?.values;
        if (
          !specValues ||
          link.relation === 'builtInWeapon' ||
          !slot.type ||
          ['BUILT_IN', 'DECORATIVE', 'SYSTEM', 'STATION_MODULE'].includes(slot.type)
        )
          continue;
        const size = String(specValues.size),
          type = String(specValues.type);
        if (slot.size && sizes.includes(slot.size) && sizes.indexOf(size) > sizes.indexOf(slot.size))
          push(
            'SLOT_SIZE',
            'warning',
            '武器 ' + size + ' 大于槽位 ' + slot.size,
            '确认有无改槽船插或特殊装配规则。',
            evidence,
            item,
          );
        const allowed = compatible[slot.type];
        if (
          Array.isArray(allowed) &&
          ['ENERGY', 'MISSILE', 'BALLISTIC'].includes(type) &&
          !allowed.includes(type)
        )
          push(
            'SLOT_TYPE',
            'warning',
            '武器类型 ' + type + ' 与基础槽位 ' + slot.type + ' 不匹配。',
            '核对改槽效果与舰体原始定义。',
            evidence,
            item,
          );
      }
    }
    if (item.kind === 'hullmod' && csv) {
      for (const field of ['desc', 'sModDesc']) {
        const cell = csvField(csv, field);
        if (cell?.value && /%/.test(cell.value.replace(/%%|%(?:\d+\$)?s/g, '')))
          push(
            'FORMAT_PERCENT',
            'warning',
            '描述包含未识别的半角百分号。',
            '核对格式化路径与参数。可用 {%s} 配合返回百分数的参数，避免直接拼接。',
            position(csv, 'csv.' + field, cell.loc),
            item,
          );
      }
      for (const col of ['cost_frigate', 'cost_dest', 'cost_cruiser', 'cost_capital']) {
        if (csvField(csv, col)?.value?.trim()) continue;
        push(
          'HULLMOD_COST',
          'review',
          '船插缺少装配费用值 · ' + col,
          '若为完整注册表，核对各级费用列。内置项通常显式填 0，覆盖行需核实。',
          position(csv, 'csv.' + col),
          item,
        );
      }
    }
    function checkFile(part: Part, field: string, value: unknown, loc?: Location) {
      if (typeof value !== 'string' || !value.trim()) return;
      const jar = field.startsWith('jars[');
      if (!jar && !value.startsWith('graphics/') && !/\.(?:png|jpg|jpeg|tga|dds)$/i.test(value)) return;
      assets++;
      if (asset(part.page.root, value) || (!jar && gameRoot && asset(gameRoot, value))) return;
      const unknown = !jar && openWorld;
      push(
        unknown ? 'ASSET_DEPENDENCY' : 'ASSET_MISSING',
        unknown ? 'review' : 'error',
        '未找到登记资源 · ' + clip(value, 200),
        '核对资源路径、包内文件与依赖来源。',
        position(part, field, loc),
        item,
      );
    }
    if (spec) {
      for (const [key, value] of Object.entries(v))
        if (key === 'spriteName' || key.endsWith('Sprite')) checkFile(spec, key, value);
      if (item.kind === 'mod' && Array.isArray(v.jars))
        v.jars.forEach((value, i) => checkFile(spec, 'jars[' + i + ']', value));
    }
    if (csv)
      for (const key of ['sprite', 'icon']) {
        const cell = csvField(csv, key);
        if (cell) checkFile(csv, 'csv.' + key, cell.value, cell.loc);
      }
  }
  const probe = q.rangeProbe;
  if (probe) {
    const a = store.find('ship', probe.hull).filter((x) => x.source === source);
    const b = store
      .find('ship', probe.target)
      .filter((x) => x.source === (probe.targetSource ?? source));
    const left = a[0]?.spec,
      right = b[0]?.spec;
    const p = left?.spec?.values.collisionRadius,
      t = right?.spec?.values.collisionRadius;
    if (
      a.length !== 1 ||
      b.length !== 1 ||
      !left ||
      !right ||
      typeof p !== 'number' ||
      typeof t !== 'number'
    )
      return {
        status: a.length > 1 || b.length > 1 ? 'ambiguous' : 'unavailable',
        snapshot,
        reason: '几何试算需要两艘有唯一半径的舰体。',
      };
    const minimum = p + t + probe.clearance;
    push(
      minimum > probe.radius ? 'RANGE_GAP' : 'RANGE_OVERLAP',
      minimum > probe.radius ? 'warning' : 'review',
      '假定中心距至少 ' + minimum + '，命中上限 ' + probe.radius + '。',
      '由调用者提供技能范围和间隔。核对实际落点、半径、回退分支和时间点。',
      position(left, 'collisionRadius'),
      a[0],
      {
        ...probe,
        casterRadius: p,
        targetRadius: t,
        minimum,
        margin: probe.radius - minimum,
        targetEvidence: position(right, 'collisionRadius'),
      },
    );
  }
  for (const page of pages)
    if (!current(page)) return { status: 'stale', snapshot, reason: '来源文件发生变化，需重建。' };
  const summary = {
    objects: records.length,
    edges: checkedEdges,
    assets,
    error: 0,
    warning: 0,
    review: 0,
  };
  for (const f of findings) summary[f.severity]++;
  findings.sort((a, b) => levels.indexOf(a.severity) - levels.indexOf(b.severity));
  const filtered = findings.filter(
    (f) => (!q.rule || q.rule === f.rule) && (!q.severity || q.severity === f.severity),
  );
  const incomplete = r.failed || r.issues.length || findings.length >= 3000;
  const key = digest(snapshot + JSON.stringify(findings));
  return paginate(
    key,
    q,
    filtered,
    (x) => ({ ...x }),
    incomplete ? 'partial' : 'ok',
    incomplete ? ['存在未读文件或达到 3000 条上限，不能据此认定工程无误。'] : [],
    { summary },
  );
}
