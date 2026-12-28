import { z } from 'zod';
import { digest } from '../sources.js';
import {
  DataStore,
  csvField,
  kinds,
  primary,
  readData,
  type Item,
  type Part,
  type Page,
} from './store.js';
import type { Location } from './parse.js';

export const pageInput = {
  limit: z.number().int().min(1).max(20).default(5),
  cursor: z.string().max(128).optional(),
};
export const objectInput = {
  kind: z.enum(kinds),
  id: z.string().min(1).max(256),
  source: z.string().max(40).optional(),
  type: z.string().min(1).max(100).optional().describe('description 使用的类型，如 SHIP 或 WEAPON'),
  fields: z
    .array(z.string().min(1).max(360))
    .max(32)
    .optional()
    .describe('字段路径，支持 csv.name、csv.#2 及嵌套对象路径'),
  columns: z.boolean().default(false).describe('附带 CSV 原始列名顺序，含重复列和空列'),
  ...pageInput,
};
type ObjectQuery = z.output<z.ZodObject<typeof objectInput>>;
type PageRequest = { limit: number; cursor?: string };
export const fits = (v: unknown) => Buffer.byteLength(JSON.stringify(v)) <= 12288;
export const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…' : s);
export function paginate<T>(
  snapshot: string,
  q: PageRequest,
  rows: T[],
  render: (row: T) => Record<string, unknown>,
  status: string,
  warnings: string[] = [],
  extra: Record<string, unknown> = {},
) {
  const { limit, cursor, ...rest } = q;
  const key = digest(JSON.stringify([snapshot, limit, rest]));
  let start = 0;
  if (cursor !== undefined) {
    const [prefix, pos, ...tail] = cursor.split('.');
    if (prefix !== key || tail.length || !/^[1-9]\d{0,7}$/.test(pos) || +pos >= rows.length)
      return { status: 'stale', snapshot, reason: '游标与快照或查询条件不匹配' };
    start = +pos;
  }
  const items: Record<string, unknown>[] = [];
  const result = () => {
    const next = start + items.length;
    return {
      status,
      snapshot,
      items,
      total: rows.length,
      warnings,
      truncated: next < rows.length,
      nextCursor: next < rows.length ? key + '.' + next : null,
      ...extra,
    };
  };
  for (const row of rows.slice(start, start + limit)) {
    items.push(render(row));
    if (!fits(result())) {
      items.pop();
      if (!items.length)
        return {
          status: 'partial',
          snapshot,
          items: [],
          truncated: true,
          reason: '单条记录过大，请缩小 fields 或关闭 columns',
        };
      break;
    }
  }
  return result();
}
export function brief(x: Item) {
  return { source: x.source, kind: x.kind, id: x.id, type: x.type, recordId: x.recordId };
}
export function current(page: Page) {
  try {
    return readData(page.root, page.path, page.encoding).hash === page.hash;
  } catch {
    return false;
  }
}
export function at(page: Page, loc: Location, snapshot: string) {
  return {
    path: page.path,
    encoding: page.encoding,
    ...loc,
    evidenceId: ['data', snapshot, page.index, loc.line, loc.end].join(':'),
  };
}
function field(x: Item, requested: string) {
  const explicit = requested.startsWith('csv.');
  const spec = x.spec?.spec;
  const path = requested.replace(/^spec\./, '');
  const loc = spec?.locations.get(path);
  if (!explicit && spec && loc) {
    let v: unknown = spec.values;
    // Only follow indexed own keys. No expressions or prototypes are evaluated.
    for (const m of path.matchAll(/(?:^|\.)([^.[\]]+)|\[(\d+|"(?:\\.|[^"\\])*")\]/g)) {
      const key = m[1] ?? JSON.parse(m[2]);
      if (!v || typeof v !== 'object' || !Object.hasOwn(v, key)) return;
      v = (v as Record<string, unknown>)[key];
    }
    return { value: v, loc, part: x.spec!, columnName: undefined };
  }
  if (requested.startsWith('spec.')) return;
  const cell = csvField(x.csv, requested.replace(/^csv\./, ''));
  if (cell) return { ...cell, part: x.csv! };
}
const common = [
  'name',
  'hullId',
  'variantId',
  'displayName',
  'hullName',
  'baseHullId',
  'skinHullId',
  'type',
  'size',
  'version',
  'projectileSpecId',
  'everyFrameEffect',
  'onHitEffect',
  'statsScript',
  'aiScript',
  'script',
  'system id',
  'range',
  'ordnance points',
  'text1',
  'trigger',
  'conditions',
  'options',
  'plugin',
  'governingAptitude',
  'effect_skill_id',
  'base price',
  'upgrade',
  'downgrade',
  'upkeep',
  'income',
  'faction',
];

export class Objects {
  constructor(readonly store: DataStore) {}
  private details(x: Item, q: ObjectQuery) {
    const snapshot = this.store.snapshot;
    const parts = [x.spec, x.csv].filter((p): p is Part => !!p);
    const fields: Record<string, unknown> = Object.create(null);
    const origins: Record<string, unknown> = Object.create(null);
    const missing: string[] = [],
      omitted: string[] = [];
    const columns = x.csv?.csv?.columns;
    const spec = x.spec?.spec;
    const keys = Object.keys(spec?.values ?? {});
    const warnings = [...x.warnings, ...(spec?.warnings ?? [])];
    for (const key of q.fields ?? common) {
      const f = field(x, key);
      if (!f || f.value === undefined) {
        if (q.fields) missing.push(key);
        if (!f) continue;
      }
      origins[key] = { ...at(f.part.page, f.loc, snapshot), columnName: f.columnName };
      if (f.value === undefined) continue;
      if (
        f.part.csv &&
        f.columnName &&
        !key.includes('#') &&
        columns!.indexOf(f.columnName) !== columns!.lastIndexOf(f.columnName)
      )
        warnings.push('重名列 ' + f.columnName + ' 返回首列，按 csv.#序号 可单独读取');
      fields[key] = f.value;
      if (Buffer.byteLength(JSON.stringify(fields)) > 4500) {
        delete fields[key];
        omitted.push(key);
      }
    }
    const info = {
      ...brief(x),
      label: x.label,
      fields,
      origins,
      missing,
      omitted,
      fieldNames: keys.slice(0, 80),
      columnCount: columns?.length,
      columns: q.columns ? columns : undefined,
      comments: spec?.comments.slice(0, 6),
      commentCount: spec?.comments.length,
      warnings: warnings.slice(0, 5),
      detailTruncated: !!omitted.length || keys.length > 80 || warnings.length > 5,
      evidenceIds: parts.map((p) => at(p.page, p.loc, snapshot).evidenceId),
      files: parts.map((p) => ({
        path: p.page.path,
        hash: p.page.hash,
        line: p.loc.line,
        encoding: p.page.encoding,
      })),
    };
    return info;
  }
  async object(q: ObjectQuery) {
    await this.store.ready;
    const { snapshot } = this.store;
    const state = this.store.status(q.source).state;
    if (state === 'unavailable') return { status: 'unavailable', snapshot, items: [] };
    const rows = this.store
      .find(q.kind, q.id)
      .filter((x) => (!q.source || x.source === q.source) && (!q.type || x.type === q.type));
    if (rows.some((x) => [x.spec, x.csv].some((p) => p && !current(p.page))))
      return { status: 'stale', snapshot };
    const warnings =
      rows.length > 1
        ? ['存在多个来源或同源记录，请按 source、type 和 recordId 核对，未推断覆盖次序。']
        : [];
    const incomplete = this.store.reports.some(
      (s) => (!q.source || s.key === q.source) && (s.failed || s.issues.length),
    );
    const status =
      rows.length > 1 ? 'ambiguous' : rows.length ? 'ok' : incomplete ? 'partial' : 'not_found';
    if (!rows.length && state === 'partial')
      warnings.push('未查到记录，部分来源有诊断，请按来源检查。');
    return paginate(snapshot, q, rows, (x) => this.details(x, q), status, warnings);
  }
  async search(q: PageRequest & { query: string; source?: string; kind?: string }) {
    await this.store.ready;
    const { snapshot } = this.store;
    if (this.store.status(q.source).state === 'unavailable')
      return { status: 'unavailable', snapshot, items: [] };
    const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s/g, '');
    const needle = norm(q.query);
    const hits = this.store.items.filter(
      (x) =>
        (!q.source || x.source === q.source) &&
        (norm(x.label).includes(needle) ||
          norm(x.id).includes(needle) ||
          (x.kind === 'ship' && norm(x.label) + '级' === needle)),
    );
    const score = (x: Item) => (norm(x.id) === needle ? 3 : norm(x.label) === needle ? 2 : 1);
    hits.sort((x, y) => score(y) - score(x));
    return paginate(
      snapshot,
      q,
      hits,
      (x) => ({ ...brief(x), label: x.label, ...at(primary(x).page, primary(x).loc, snapshot) }),
      hits.length ? 'ok' : 'not_found',
    );
  }
  async evidence(id: string, context = 4) {
    await this.store.ready;
    const { snapshot, pages } = this.store;
    const [, key, index, a, b] = id.split(':');
    if (key !== snapshot) return { status: 'stale', snapshot };
    const page = pages[Number(index)];
    const line = Number(a),
      end = Number(b);
    if (
      !page ||
      !Number.isInteger(line) ||
      !Number.isInteger(end) ||
      line < 1 ||
      end < line ||
      end > page.lines.length ||
      !page.locations.has(line + ':' + end) ||
      id !== at(page, { line, end }, snapshot).evidenceId
    )
      return { status: 'not_found', snapshot };
    if (!current(page))
      return { status: 'stale', snapshot, reason: '数据文件已改变，请重启更新快照。' };
    for (let r = context; r >= 0; r--) {
      const first = Math.max(1, line - r),
        last = Math.min(page.lines.length, first + 39, end + r);
      const excerpt = page.lines.slice(first - 1, last).join('\n');
      const out = {
        status: 'ok',
        snapshot,
        source: page.source,
        encoding: page.encoding,
        path: page.path,
        line,
        end,
        first,
        last,
        excerpt,
        evidenceId: id,
        truncated: r < context || last < end,
      };
      if (fits(out)) return out;
    }
    return {
      status: 'partial',
      snapshot,
      source: page.source,
      path: page.path,
      line,
      end,
      excerpt: clip(page.lines[line - 1], 1200),
      evidenceId: id,
      truncated: true,
    };
  }
}
