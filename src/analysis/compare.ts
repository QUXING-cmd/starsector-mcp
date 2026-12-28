import { z } from 'zod';
import { digest } from '../sources.js';
import { kinds, type Item, type Part } from '../data/store.js';
import { pageInput, paginate, at, current, clip, brief } from '../data/access.js';
import { childPath, type Location } from '../data/parse.js';
import type { Workspace } from '../workspace.js';

const source = z.string().min(1).max(40);
export const compareInput = {
  left: source.describe('已挂载的基准来源 key'),
  right: source.describe('已挂载的对照来源 key'),
  kind: z.enum(kinds),
  id: z.string().min(1).max(256),
  rightId: z.string().min(1).max(256).optional(),
  type: z.string().min(1).max(100).optional().describe('description 的类型'),
  prefix: z.string().min(1).max(256).optional().describe('筛选字段，如 csv. 或 spec.weaponGroups'),
  ...pageInput,
};
type Query = z.output<z.ZodObject<typeof compareInput>>;
type Cell = { value: unknown; part: Part; loc: Location };
function fields(item?: Item) {
  const cells = new Map<string, Cell>();
  if (!item) return cells;
  const { spec, csv } = item;
  if (spec?.spec) {
    const data = spec.spec;
    function visit(v: unknown, path: string) {
      if (v && typeof v === 'object' && Object.keys(v).length) {
        if (Array.isArray(v)) v.forEach((child, i) => visit(child, path + '[' + i + ']'));
        else for (const [key, child] of Object.entries(v)) visit(child, childPath(path, key));
      } else
        cells.set('spec.' + path, {
          value: v,
          part: spec!,
          loc: data.locations.get(path) ?? spec!.loc,
        });
    }
    visit(data.values, '');
  }
  if (csv?.csv) {
    const { columns, row } = csv.csv;
    row.cells.forEach((value, i) => {
      const col = columns[i];
      const key =
        col && columns.indexOf(col) === columns.lastIndexOf(col) && !/^#\d+$/.test(col)
          ? col
          : '#' + (i + 1);
      cells.set('csv.' + key, { value, part: csv, loc: row.locations[i] });
    });
  }
  return cells;
}
export async function compare(w: Workspace, q: Query) {
  await w.data.ready;
  const db = w.data,
    snapshot = db.snapshot;
  function candidates(source: string, id: string) {
    return db.find(q.kind, id).filter((i) => i.source === source && (!q.type || i.type === q.type));
  }
  const a = candidates(q.left, q.id),
    b = candidates(q.right, q.rightId ?? q.id);
  if ([q.left, q.right].some((k) => db.status(k).state === 'unavailable'))
    return { status: 'unavailable', snapshot, reason: '两端都需要挂载数据来源。' };
  if (a.length > 1 || b.length > 1)
    return {
      status: 'ambiguous',
      snapshot,
      reason: '单侧有多个定义，请用 ss_object 核对来源或补充 type。',
      counts: [a.length, b.length],
    };
  if (!a.length && !b.length) return { status: 'not_found', snapshot };
  for (const x of [...a, ...b])
    for (const part of [x.spec, x.csv])
      if (part && !current(part.page)) return { status: 'stale', snapshot };
  const side = (x?: Item) =>
    x
      ? {
          ...brief(x),
          manifest: db.status(x.source).sources[0]?.mod,
          files: [x.spec, x.csv].flatMap((p) =>
            p
              ? [
                  {
                    path: p.page.path,
                    hash: p.page.hash,
                    evidenceId: at(p.page, p.loc, snapshot).evidenceId,
                  },
                ]
              : [],
          ),
        }
      : null;
  const x = fields(a[0]),
    y = fields(b[0]);
  const changes: { field: string; change: 'left_only' | 'right_only' | 'changed' }[] = [];
  for (const field of [...new Set([...x.keys(), ...y.keys()])].sort()) {
    if (q.prefix && !field.startsWith(q.prefix)) continue;
    if (JSON.stringify(x.get(field)?.value) === JSON.stringify(y.get(field)?.value)) continue;
    changes.push({
      field,
      change: !x.has(field) ? 'right_only' : !y.has(field) ? 'left_only' : 'changed',
    });
  }
  function show(c?: Cell) {
    if (!c) return { present: false };
    const value = c.value;
    const long = typeof value === 'string' && value.length > 560;
    return {
      present: true,
      value: long ? clip(value as string, 560) : value,
      truncated: long,
      valueHash: long ? digest(value as string) : undefined,
      evidence: at(c.part.page, c.loc, snapshot),
    };
  }
  const incomplete = db.reports.some(
    (r) => [q.left, q.right].includes(r.key) && (r.failed || r.issues.length),
  );
  const warnings = ['并列显示两个静态来源，不推断最终覆盖顺序。缺项仅代表未在该端索引到。'];
  if (q.kind === 'mod' && changes.some((c) => c.field === 'spec.modPlugin'))
    warnings.push('生涯入口发生变化。检查旧存档中的脚本、监听与持久化对象，禁止凭版本号推断读档兼容。');
  if ([q.left, q.right].some((source) => db.reports.find((r) => r.key === source)?.partial))
    warnings.push('来源中存在数据警告，必要时按来源核对原文。');
  if (incomplete) warnings.push('来源含读取或解析缺口，请先核对 ss_status。');
  return paginate(
    snapshot,
    q,
    changes,
    (r) => ({ ...r, left: show(x.get(r.field)), right: show(y.get(r.field)) }),
    incomplete ? 'partial' : 'ok',
    warnings,
    { left: side(a[0]), right: side(b[0]), resolution: 'unknown' },
  );
}
