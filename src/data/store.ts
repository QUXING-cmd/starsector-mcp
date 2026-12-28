import { readdirSync, realpathSync } from 'node:fs';
import type { Cache } from '../cache.js';
import iconv from 'iconv-lite';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { digest, readBytes, safePath, type Config } from '../sources.js';
import { parseSpec, parseCsv, type Location, type Spec, type CsvRow } from './parse.js';

export const kinds = [
  'ship',
  'variant',
  'weapon',
  'projectile',
  'system',
  'skin',
  'hullmod',
  'description',
  'mod',
  'rule',
  'mission',
  'barEvent',
  'commodity',
  'industry',
  'condition',
  'submarket',
  'specialItem',
  'ability',
  'skill',
  'aptitude',
  'faction',
] as const;
export type Kind = (typeof kinds)[number];
const formats = new Map<string, [Kind, string]>([
  ['ship', ['ship', 'hullId']],
  ['variant', ['variant', 'variantId']],
  ['wpn', ['weapon', 'id']],
  ['proj', ['projectile', 'id']],
  ['system', ['system', 'id']],
  ['skin', ['skin', 'skinHullId']],
  ['skill', ['skill', 'id']],
  ['faction', ['faction', 'id']],
  ['json', ['mod', 'id']],
]);
const tables = new Map<string, Kind>([
  ['data/hulls/ship_data.csv', 'ship'],
  ['data/weapons/weapon_data.csv', 'weapon'],
  ['data/hullmods/hull_mods.csv', 'hullmod'],
  ['data/shipsystems/ship_systems.csv', 'system'],
  ['data/strings/descriptions.csv', 'description'],
  ['data/campaign/rules.csv', 'rule'],
  ['data/campaign/person_missions.csv', 'mission'],
  ['data/campaign/bar_events.csv', 'barEvent'],
  ['data/campaign/commodities.csv', 'commodity'],
  ['data/campaign/industries.csv', 'industry'],
  ['data/campaign/market_conditions.csv', 'condition'],
  ['data/campaign/submarkets.csv', 'submarket'],
  ['data/campaign/special_items.csv', 'specialItem'],
  ['data/campaign/abilities.csv', 'ability'],
  ['data/characters/skills/skill_data.csv', 'skill'],
  ['data/characters/skills/aptitude_data.csv', 'aptitude'],
]);
export type Page = {
  source: string;
  path: string;
  root: string;
  hash: string;
  encoding: string;
  lines: string[];
  index: number;
  locations: Set<string>;
};
export type Part = { page: Page; loc: Location; spec?: Spec; csv?: { columns: string[]; row: CsvRow } };
export type Item = {
  source: string;
  kind: Kind;
  id: string;
  type?: string;
  recordId: string;
  spec?: Part;
  csv?: Part;
  label: string;
  warnings: string[];
};
export type Stats = { discovered: number; parsed: number; failed: number; partial: number };
type Report = Stats & {
  key: string;
  state: string;
  objects: number;
  issues: string[];
  warnings: string[];
  formats: Record<string, Stats>;
  mod?: { id: string; version: unknown };
  skippedRows: number;
};
const stats = (): Stats => ({ discovered: 0, parsed: 0, failed: 0, partial: 0 });
const maxSize = 4 * 1024 * 1024;
export function readData(root: string, path: string, encoding = 'utf-8') {
  const bytes = readBytes(
    safePath(root, path),
    path === 'data/campaign/rules.csv' ? 12 * 1024 * 1024 : maxSize,
  );
  const text =
    encoding === 'windows-1252'
      ? iconv.decode(bytes, encoding)
      : new TextDecoder(encoding, { fatal: true }).decode(bytes);
  if (text.includes('\0')) throw Error('NUL');
  return { hash: digest(bytes), text, bytes: bytes.length };
}
export function csvField(part: Part | undefined, name: string) {
  const csv = part?.csv;
  if (!csv) return;
  const index = /^#\d+$/.test(name) ? Number(name.slice(1)) - 1 : csv.columns.indexOf(name);
  if (index < 0 || index >= Math.max(csv.columns.length, csv.row.cells.length)) return;
  const value = csv.row.cells[index];
  return {
    value,
    loc: csv.row.locations[index] ?? { ...part!.loc, column: index + 1 },
    columnName: csv.columns[index],
  };
}

const validId = (id: unknown): id is string =>
  typeof id === 'string' && id.trim().length > 0 && id.length <= 256 && !/[\x00-\x1f]/.test(id);
const primary = (x: Item) => x.spec ?? x.csv!;
export { primary };
export class DataStore {
  readonly reports: Report[] = [];
  readonly items: Item[] = [];
  readonly pages: Page[] = [];
  readonly lookup = new Map<string, Item[]>();
  private direct = new Map<string, Set<string>>();
  providers(source: string) {
    return this.direct.get(source) ?? new Set<string>();
  }
  readonly ready: Promise<void>;
  snapshot = 'building';
  private bytes = 0;
  private count = 0;
  constructor(
    cfg: Config,
    private cache?: Cache,
  ) {
    this.ready = this.load(cfg);
  }
  find(kind: Kind, id: string) {
    return this.lookup.get(kind + '\0' + id) ?? [];
  }
  private async load(cfg: Config) {
    const roots = cfg.projects.filter((p) => p.data).map((p) => [p.key, p.root]);
    if (cfg.gameRoot) roots.unshift(['game', cfg.gameRoot]);
    for (const [key] of roots) {
      const report: Report = {
        key,
        state: 'building',
        objects: 0,
        issues: [],
        warnings: [],
        formats: {},
        skippedRows: 0,
        ...stats(),
      };
      this.reports.push(report);
    }
    for (const [n, [key, root]] of roots.entries()) {
      const report = this.reports[n];
      const encoding =
        key === 'game' ? cfg.gameDataEncoding : cfg.projects.find((p) => p.key === key)!.dataEncoding;
      await yieldTurn();
      try {
        const base = realpathSync.native(root);
        const dataRoot = key === 'game' ? safePath(base, 'starsector-core') : base;
        const paths = this.discover(dataRoot, report);
        for (const [i, path] of paths.entries()) {
          if (i % 24 === 0) await yieldTurn();
          const ext = path.split('.').at(-1)!;
          const kind = ext === 'csv' ? path.split('/').at(-1)! : ext;
          const format = (report.formats[kind] ??= stats());
          format.discovered++;
          report.discovered++;
          const warnings = report.warnings.length;
          try {
            if (this.bytes >= 64 * 1024 * 1024 || this.pages.length >= 12000) throw Error('budget');
            const file = readData(dataRoot, path, encoding);
            this.bytes += file.bytes;
            if (this.bytes > 64 * 1024 * 1024 || this.pages.length >= 12000) throw Error('budget');
            const page = {
              path,
              source: key,
              root: dataRoot,
              hash: file.hash,
              encoding,
              lines: file.text.split(/\r\n?|\n/),
              index: this.pages.length,
              locations: new Set<string>(),
            };
            this.pages.push(page);
            if (ext === 'csv') this.table(page, file.text, report);
            else this.object(page, file.text, report);
            const state = warnings === report.warnings.length ? 'parsed' : 'partial';
            format[state]++;
            report[state]++;
          } catch (err) {
            const why = err instanceof Error ? err.message : '';
            format.failed++;
            report.failed++;
            report.issues.push(
              path +
                ' · ' +
                (/^(L\d+ |CSV |ID |budget|NUL)/.test(why) ? why : '文件读取、编码或解析失败'),
            );
          }
        }
      } catch {
        report.issues.push('数据目录不可访问或超过扫描上限');
      }
      if (!report.discovered) report.issues.push('未发现支持的数据文件');
      report.state =
        report.objects === 0
          ? 'unavailable'
          : report.issues.length || report.partial
            ? 'partial'
            : 'ready';
    }
    // Only direct manifest declarations create edges between project roots.
    // Same Mod ID in another checkout does not imply a dependency.
    for (const item of this.items) {
      if (item.kind !== 'mod') continue;
      const deps = item.spec?.spec?.values.dependencies;
      if (!Array.isArray(deps)) continue;
      const providers = new Set<string>();
      for (const dep of deps) {
        const id = typeof dep === 'string' ? dep : dep?.id;
        if (typeof id !== 'string' || id === item.id) continue;
        for (const target of this.find('mod', id))
          if (target.source !== item.source) providers.add(target.source);
      }
      this.direct.set(item.source, providers);
    }
    for (const x of this.items) {
      for (const part of [x.csv, x.spec]) {
        if (!part) continue;
        const remember = (loc: Location) => part.page.locations.add(loc.line + ':' + loc.end);
        remember(part.loc);
        if (part.spec) for (const loc of part.spec.locations.values()) remember(loc);
        if (part.csv) part.csv.row.locations.forEach(remember);
      }
      const label =
        csvField(x.csv, 'name')?.value ||
        x.spec?.spec?.values.displayName ||
        x.spec?.spec?.values.hullName ||
        x.spec?.spec?.values.name;
      x.label = typeof label === 'string' ? label.slice(0, 180) : x.id;
    }
    this.snapshot = digest(
      JSON.stringify([
        'data-2',
        this.reports,
        this.pages.map((d) => [d.source, d.path, d.hash, d.encoding]),
      ]),
    );
    for (const [i, x] of this.items.entries()) x.recordId = 'obj:' + this.snapshot + ':' + i;
  }
  private discover(root: string, r: Report) {
    const paths: string[] = [];
    let visited = 0;
    function walk(relative: string, depth: number) {
      if (depth > 25 || visited > 30000) throw Error('limit');
      const path = relative ? safePath(root, relative) : root;
      const entries = readdirSync(path, { withFileTypes: true });
      for (const e of entries) {
        const p = relative ? relative + '/' + e.name : e.name;
        if (!relative && p !== 'data' && p !== 'mod_info.json') continue;
        if (++visited > 30000) throw Error('limit');
        if (e.isSymbolicLink()) {
          r.issues.push('跳过链接 · ' + p);
          continue;
        }
        if (e.isDirectory()) {
          if (
            !e.name.startsWith('.') &&
            !/^(logs|saves|build|node_modules|dist|target|out)$/i.test(e.name)
          )
            walk(p, depth + 1);
        } else if (
          e.isFile() &&
          (p === 'mod_info.json' ||
            tables.has(p) ||
            /\.(ship|variant|skin|wpn|proj|system|skill|faction)$/.test(p))
        )
          paths.push(p);
      }
    }
    walk('', 0);
    // Register object files before matching CSV rows. Paths are stable across directory enumeration orders.
    return paths.sort(
      (a, b) => Number(a.endsWith('.csv')) - Number(b.endsWith('.csv')) || (a < b ? -1 : a > b ? 1 : 0),
    );
  }
  private insert(r: Report, kind: Kind, id: string, part: Part, type?: string) {
    if (++this.count > 80000) throw Error('budget');
    const key = kind + '\0' + id;
    const matches = this.lookup.get(key) ?? [];
    if (matches.length >= 128) throw Error('ID 重复超限');
    const same = matches.filter((x) => x.source === r.key && x.type === type);
    if (part.csv && same.length === 1 && !same[0].csv) {
      same[0].csv = part;
      return;
    }
    const x: Item = {
      source: r.key,
      kind,
      id,
      type,
      label: id,
      recordId: '',
      warnings: [],
      spec: part.spec ? part : undefined,
      csv: part.csv ? part : undefined,
    };
    if (same.length) {
      const note = '同源重复 ID · ' + kind + ' / ' + id;
      r.warnings.push(note);
      for (const prev of same) if (!prev.warnings.includes(note)) prev.warnings.push(note);
      x.warnings.push(note);
    }
    matches.push(x);
    this.lookup.set(key, matches);
    this.items.push(x);
    r.objects++;
  }
  private object(page: Page, raw: string, r: Report) {
    const [kind, field] = formats.get(page.path.split('.').at(-1)!)!;
    const read = () => {
      const { locations, ...rest } = parseSpec(raw);
      return { ...rest, locations: [...locations] };
    };
    const packed = this.cache?.get('spec-1:' + page.encoding, page.hash, read) ?? read();
    const spec = { ...packed, locations: new Map(packed.locations) };
    const id = spec.values[field];
    if (!validId(id)) throw Error('ID 缺失或无效 · ' + field);
    if (spec.warnings.some((w) => w.includes('重复键 ' + field + '，')))
      throw Error('ID 重复 · ' + field);
    r.warnings.push(...spec.warnings.map((w) => page.path + ' · ' + w));
    this.insert(r, kind, id, { page, spec, loc: spec.locations.get(field)! });
    if (kind === 'mod') r.mod = { id, version: spec.values.version };
  }
  private table(page: Page, raw: string, r: Report) {
    const kind = tables.get(page.path)!;
    const [header, ...rows] =
      this.cache?.get('csv-1:' + page.encoding, page.hash, () => parseCsv(raw)) ?? parseCsv(raw);
    const columns = header?.cells ?? [];
    function unique(name: string) {
      const at = columns.indexOf(name);
      if (at < 0 || at !== columns.lastIndexOf(name)) throw Error('CSV 缺少唯一列 ' + name);
      return at;
    }
    const idColumn = unique(
        kind === 'mission' ? 'mission id' : kind === 'barEvent' ? 'bar event id' : 'id',
      ),
      typeColumn = kind === 'description' ? unique('type') : -1;
    if (columns.some((c, i) => c && columns.indexOf(c) !== i))
      r.warnings.push(page.path + ' · 存在重名列，请按列序号查询');
    for (const row of rows) {
      if (
        !row.cells.some((v, i) => v.trim() && columns[i] !== 'number') ||
        row.cells[0].trimStart().startsWith('#')
      ) {
        r.skippedRows++;
        continue;
      }
      const id = row.cells[idColumn],
        type = row.cells[typeColumn];
      if (!validId(id) || (kind === 'description' && !validId(type))) {
        r.warnings.push(page.path + ' L' + row.line + ' · 跳过缺失 ID 或类型的行');
        r.skippedRows++;
        continue;
      }
      if (row.cells.length !== columns.length)
        r.warnings.push(page.path + ' L' + row.line + ' · 列数不同，缺列与空字符串分开保留');
      this.insert(
        r,
        kind,
        id,
        { page, loc: { line: row.line, end: row.end }, csv: { row, columns } },
        type,
      );
    }
  }
  status(key?: string) {
    const sources = this.reports
      .filter((r) => !key || r.key === key)
      .map(({ issues, warnings, formats, mod, ...s }) => ({
        ...s,
        mod: mod
          ? {
              id: mod.id,
              version:
                typeof mod.version === 'string'
                  ? mod.version.slice(0, 120)
                  : JSON.stringify(mod.version)?.slice(0, 120),
            }
          : undefined,
        issueCount: issues.length,
        warningCount: warnings.length,
        issues: [...issues, ...warnings].slice(0, 2).map((i) => i.slice(0, 150)),
      }));
    const state = !sources.length
      ? 'unavailable'
      : this.snapshot === 'building'
        ? 'building'
        : sources.every((s) => s.state === 'unavailable')
          ? 'unavailable'
          : sources.some((s) => s.state !== 'ready')
            ? 'partial'
            : 'ready';
    return { state, snapshot: this.snapshot, sources };
  }
}
