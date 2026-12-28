import { setImmediate as yieldTurn } from 'node:timers/promises';
import { z } from 'zod';
import type { Fact } from './campaign.js';
import type { Cache } from '../cache.js';
import iconv from 'iconv-lite';
import { digest, type Config } from '../sources.js';
import { apiZip, projectFiles, type Batch } from './inputs.js';
import { newParser, parseJava, type Declaration, type Call } from './parser.js';

export const apiInput = {
  symbol: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .describe('区分大小写的类、成员或方法，如 ShipAPI、Fleet.spawn 或完整限定名'),
  source: z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,39}$/)
    .optional(),
  signature: z
    .string()
    .trim()
    .min(1)
    .max(768)
    .optional()
    .describe('按声明文本匹配方法，如 spawn(String, float) 或 (String, float)'),
  mode: z.enum(['declarations', 'members', 'usages']).default('declarations'),
  limit: z.number().int().min(1).max(20).default(5),
  cursor: z.string().max(128).optional(),
};
type Query = z.output<z.ZodObject<typeof apiInput>>;
interface File {
  source: string;
  path: string;
  current: () => boolean;
  lines: string[];
  encoding: string;
  hash: string;
  packageName: string;
  partial: boolean;
}
interface Report {
  key: string;
  state: 'building' | 'ready' | 'partial' | 'unavailable';
  fingerprint?: string;
  expectedVersion?: string;
  discovered: number;
  parsed: number;
  partial: number;
  failed: number;
  declarations: number;
  calls: number;
  issues: string[];
  fallback: string[];
}
type Row = { file: File; value: Declaration | Call };
const fits = (v: unknown) => Buffer.byteLength(JSON.stringify(v)) <= 12288;
const compact = (s: string) => s.replace(/\s+/g, '');
const matches = (qualified: string, sym: string) => qualified === sym || qualified.endsWith('.' + sym);
const lowerLimit = (s: string, limit: number) => (s.length > limit ? s.slice(0, limit) + '…' : s);
const utf8 = new TextDecoder('utf8', { fatal: true });

export class JavaIndex {
  readonly reports: Report[] = [];
  readonly ready: Promise<void>;
  private rows: Row[] = [];
  private names = new Map<string, number[]>();
  private members = new Map<string, number[]>();
  private calls = new Map<string, number[]>();
  private strings = new Map<string, number[]>();
  private campaignRows: { file: File; value: Fact }[] = [];
  private literalRows: { file: File; value: { line: number; pattern?: boolean } }[] = [];
  private patterns: { head: string; tail: string; index: number }[] = [];
  private index(map: Map<string, number[]>, name: string, index: number) {
    const list = map.get(name);
    if (list) list.push(index);
    else map.set(name, [index]);
  }
  private files: File[] = [];
  private apiFiles = new Map<string, File>();
  private snapshot = 'building';
  private building = true;
  constructor(
    cfg: Config,
    private cache?: Cache,
  ) {
    const inputs: { report: Report; load: () => Batch | Promise<Batch> }[] = [];
    const register = (key: string, load: () => Batch | Promise<Batch>) => {
      const report: Report = {
        key,
        state: 'building',
        discovered: 0,
        parsed: 0,
        partial: 0,
        failed: 0,
        declarations: 0,
        calls: 0,
        issues: [],
        fallback: [],
      };
      if (key === 'api') report.expectedVersion = cfg.expectedGameVersion;
      this.reports.push(report);
      inputs.push({ report, load });
    };
    for (const p of cfg.projects)
      if (p.javaRoots.length) register(p.key, () => projectFiles(p.root, p.javaRoots));
    if (cfg.gameRoot) {
      register('api', () => apiZip(cfg.gameRoot!));
      if (cfg.gameScripts)
        register('game', () =>
          projectFiles(cfg.gameRoot!, [
            'starsector-core/data/hullmods',
            'starsector-core/data/shipsystems/scripts',
          ]),
        );
    }
    this.ready = this.build(inputs)
      .catch(() => {
        for (const r of this.reports)
          if (r.state === 'building') {
            r.issues.push('Java 解析器初始化或构建失败');
            r.state = 'unavailable';
          }
      })
      .finally(() => {
        this.snapshot = digest(
          JSON.stringify(['java-4', this.reports, this.files.map((f) => [f.source, f.path, f.hash])]),
        );
        this.building = false;
      });
  }
  private async build(inputs: { report: Report; load: () => Batch | Promise<Batch> }[]) {
    if (!inputs.length) return;
    await yieldTurn();
    const parser = await newParser();
    let bytes = 0;
    try {
      for (const { report: r, load } of inputs) {
        let batch: Batch;
        try {
          batch = await load();
        } catch (err) {
          const msg = err instanceof Error ? err.message : '';
          r.issues.push(msg.startsWith('ZIP ') ? msg : '来源不可用，请检查路径、ZIP 格式和读取上限');
          r.state = 'unavailable';
          continue;
        }
        r.discovered = batch.files.length;
        r.fingerprint = batch.fingerprint;
        r.issues.push(...batch.issues);
        for (const input of batch.files) {
          if ((r.parsed + r.partial + r.failed) % 12 === 0) await yieldTurn();
          try {
            const raw = input.bytes();
            if (bytes + raw.length > 64 * 1024 * 1024 || this.files.length >= 10000)
              throw Error('budget');
            bytes += raw.length;
            let text: string,
              encoding = 'UTF-8';
            try {
              text = utf8.decode(raw);
            } catch {
              if (r.key !== 'api') throw Error('encoding');
              encoding = 'windows-1252 (fallback)';
              text = iconv.decode(raw, 'windows-1252');
              r.fallback.push(input.path);
            }
            if (text.includes('\0')) throw Error('encoding');
            const hash = digest(raw);
            const project = r.key !== 'api' && r.key !== 'game';
            const parse = () => parseJava(parser, text, project);
            const parsed =
              this.cache?.get('java-4:' + project + ':' + encoding, hash, parse) ?? parse();
            if (
              this.rows.length +
                this.campaignRows.length +
                parsed.campaign.length +
                this.literalRows.length +
                parsed.literals.length +
                parsed.declarations.length +
                parsed.calls.length >
              600000
            )
              throw Error('budget');
            const file: File = {
              source: r.key,
              path: input.path,
              current: input.current,
              encoding,
              lines: text.split(/\r\n?|\n/),
              hash,
              packageName: parsed.packageName,
              partial: parsed.partial,
            };
            this.files.push(file);
            for (const value of parsed.campaign) this.campaignRows.push({ file, value });
            for (const { id, line, tail } of parsed.literals) {
              const index = this.literalRows.push({ file, value: { line, pattern: !!tail } }) - 1;
              if (tail) this.patterns.push({ head: id, tail, index });
              else this.index(this.strings, id, index);
            }
            if (file.source === 'api') this.apiFiles.set(file.path, file);
            for (const value of parsed.declarations) {
              const index = this.rows.push({ file, value }) - 1;
              this.index(this.names, value.name, index);
              this.index(this.members, value.owner.split('.').at(-1)!, index);
            }
            for (const value of parsed.calls)
              this.index(this.calls, value.name, this.rows.push({ file, value }) - 1);
            r.declarations += parsed.declarations.length;
            r.calls += parsed.calls.length;
            if (parsed.partial) {
              r.partial++;
              r.issues.push(
                '语法恢复 · ' +
                  file.path +
                  (parsed.errors.length ? ' · 行 ' + parsed.errors.join(',') : ''),
              );
            } else r.parsed++;
          } catch (err) {
            r.failed++;
            const reason = err instanceof Error ? err.message : '';
            r.issues.push(
              (reason === 'budget'
                ? '索引预算超限'
                : reason === 'encoding'
                  ? '无法解码'
                  : '读取、校验或解析失败') +
                ' · ' +
                input.path,
            );
          }
        }
        if (!r.discovered) r.issues.push('未发现 Java 源文件');
        r.state = !(r.parsed + r.partial) ? 'unavailable' : r.issues.length ? 'partial' : 'ready';
      }
    } finally {
      parser.delete();
    }
  }
  status(source?: string) {
    const reports = this.reports.filter((r) => !source || r.key === source);
    const state = !reports.length
      ? 'unavailable'
      : this.building
        ? 'building'
        : reports.every((r) => r.state === 'unavailable')
          ? 'unavailable'
          : reports.some((r) => r.state !== 'ready')
            ? 'partial'
            : 'ready';
    return {
      snapshot: this.snapshot,
      state,
      sources: reports.map(({ issues, fallback, ...r }) => ({
        ...r,
        issueCount: issues.length,
        issues: issues.slice(0, 1).map((x) => x.slice(0, 120)),
        fallbackFiles: fallback.length,
      })),
    };
  }
  private response(status: string, extra: Record<string, unknown> = {}) {
    return { status, snapshot: this.snapshot, ...extra };
  }
  private id(index: number) {
    return 'java:' + this.snapshot + ':' + index;
  }
  /** Explicit class names from data files. Never infer a binding from a short name. */
  classes(symbol: string, source: string, shortCommand = false, providers?: ReadonlySet<string>) {
    const name = symbol.replaceAll('$', '.');
    const hits = [];
    for (const i of this.names.get(name.split('.').at(-1)!) ?? []) {
      const { value: v, file: f } = this.rows[i];
      if (
        !('qualifiedName' in v) ||
        (shortCommand
          ? !(
              v.kind === 'class' &&
              (/\.rulecmd\./.test(v.qualifiedName) ||
                v.extends?.some((x) => x.endsWith('CommandPlugin')))
            )
          : v.qualifiedName !== name) ||
        !['class', 'interface', 'enum', 'record', 'annotation_type'].includes(v.kind)
      )
        continue;
      if (f.source !== source && f.source !== 'api' && f.source !== 'game' && !providers?.has(f.source))
        continue;
      hits.push({
        qualifiedName: v.qualifiedName,
        source: f.source,
        path: f.path,
        line: v.line,
        evidenceId: this.id(i),
        partial: f.partial,
      });
    }
    return hits;
  }
  // A matching name in a comment or use site is not a declaration.
  locate(symbol: string, path: string, line: number) {
    const file = this.apiFiles.get(path);
    if (!file) return { state: 'unresolved', note: '当前源码快照缺少这一文件。' };
    const name = symbol.replace(/\(\)$/, '');
    const candidates = (this.names.get(name.split('.').at(-1)!) ?? []).filter((i) => {
      const row = this.rows[i];
      return (
        row.file === file && 'qualifiedName' in row.value && matches(row.value.qualifiedName, name)
      );
    });
    const found = candidates.find((i) => this.rows[i].value.line === line);
    if (found !== undefined) return { state: 'matched', evidenceId: this.id(found) };
    const actual = candidates.length === 1 ? candidates[0] : undefined;
    const comment = file.lines[line - 1]?.trim().startsWith('//');
    return {
      state: comment ? 'commented' : 'unmatched',
      note: comment ? '旧库所引行是注释，不能据此调用。' : '旧库所引行未匹配该声明，需重新查证。',
      declarationLine: actual === undefined ? undefined : this.rows[actual].value.line,
      evidenceId: actual === undefined ? undefined : this.id(actual),
    };
  }
  private describe(i: number) {
    const { file: f, value: v } = this.rows[i];
    const info = {
      source: f.source,
      path: f.path,
      line: v.line,
      encoding: f.encoding,
      evidenceId: this.id(i),
      packageName: f.packageName,
      partial: f.partial,
    };
    if ('arity' in v)
      return { ...info, ...v, kind: 'candidate', snippet: lowerLimit(f.lines[v.line - 1].trim(), 320) };
    return {
      ...info,
      ...v,
      comment: v.comment && lowerLimit(v.comment, 600),
      commentTruncated: (v.comment?.length ?? 0) > 600,
    };
  }

  async query(q: Query) {
    await this.ready;
    const { source, mode, limit, cursor } = q;
    const reports = this.reports.filter((s) => !source || s.key === source);
    if (!reports.some((r) => r.state !== 'unavailable'))
      return this.response('unavailable', {
        items: [],
        reason: '未接入可用的 Java 来源，请检查 gameRoot 或项目 javaRoots',
      });
    const symbol = q.symbol.replace('#', '.');
    const open = symbol.indexOf('(');
    const name = open === -1 ? symbol : symbol.slice(0, open).trim();
    const inline = open === -1 ? undefined : symbol.slice(open);
    if (!name || ((inline || q.signature) && mode !== 'declarations') || (inline && q.signature))
      return this.response('invalid', { reason: '签名仅用于声明查询，内联和 signature 二选一。' });
    const sig = q.signature ?? inline;
    const method = name.split('.').at(-1)!;
    const expected = sig ? compact(sig.startsWith('(') ? method + sig : sig) : undefined;
    const key = digest(JSON.stringify([this.snapshot, source, mode, name, expected, limit]));
    let offset = 0;
    if (cursor !== undefined) {
      const parts = cursor.split('.');
      if (parts.length !== 2 || parts[0] !== key || !/^[1-9]\d{0,6}$/.test(parts[1]))
        return this.response('stale');
      offset = Number(parts[1]);
    }
    const hits: number[] = [],
      owners = new Set<string>();
    const lookup =
      mode === 'declarations' ? this.names : mode === 'members' ? this.members : this.calls;
    for (const i of lookup.get(method) ?? []) {
      const { file, value: v } = this.rows[i];
      if (source && file.source !== source) continue;
      if (mode === 'usages') {
        if ('arity' in v && v.name === method) hits.push(i);
      } else if ('qualifiedName' in v) {
        if (mode === 'members') {
          if (!matches(v.owner, name)) continue;
          owners.add(file.source + '!' + file.path + ':' + v.owner);
        } else if (
          !matches(v.qualifiedName, name) ||
          (!expected &&
            !name.includes('.') &&
            (v.kind === 'constructor' || v.kind === 'compact_constructor')) ||
          (expected && (!v.signature || compact(v.signature) !== expected))
        )
          continue;
        hits.push(i);
      }
    }
    if (cursor !== undefined && offset >= hits.length) return this.response('stale');
    const ambiguous = mode === 'declarations' ? hits.length > 1 : owners.size > 1;
    const warnings: string[] = [];
    if (mode === 'usages')
      warnings.push('仅按方法名匹配调用表达式，忽略限定宿主。没有判定接收者类型或具体重载。');
    const partial = reports.some((r) => r.state !== 'ready');
    if (partial) warnings.push('部分来源存在缺口，详见 ss_status 与 CLI 对账。');
    const items: Record<string, unknown>[] = [];
    const result = () => {
      const next = offset + items.length;
      return this.response(
        ambiguous ? 'ambiguous' : partial ? 'partial' : hits.length ? 'ok' : 'not_found',
        {
          mode,
          items,
          total: hits.length,
          warnings,
          truncated: next < hits.length,
          nextCursor: next < hits.length ? key + '.' + next : null,
        },
      );
    };
    for (const i of hits.slice(offset, offset + limit)) {
      items.push(this.describe(i));
      if (!fits(result())) {
        items.pop();
        if (!items.length) {
          const { value, file } = this.rows[i];
          items.push({
            evidenceId: this.id(i),
            source: file.source,
            line: value.line,
            path: lowerLimit(file.path, 400),
            name: lowerLimit(value.name, 128),
            detailTruncated: true,
          });
        }
        break;
      }
    }
    return result();
  }

  literals(id: string, source: string) {
    const patterns = this.patterns
      .filter(
        (p) =>
          id.startsWith(p.head) && id.endsWith(p.tail) && id.length > p.head.length + p.tail.length,
      )
      .map((p) => p.index);
    return [...(this.strings.get(id) ?? []), ...patterns]
      .filter((i) => this.literalRows[i].file.source === source)
      .map((i) => {
        const { file, value } = this.literalRows[i];
        return {
          source: file.source,
          path: file.path,
          line: value.line,
          pattern: value.pattern,
          evidenceId: 'java:' + this.snapshot + ':s' + i,
        };
      });
  }
  sourceCurrent(source: string) {
    try {
      const checked = new Set<() => boolean>();
      for (const file of this.files)
        if (file.source === source && !checked.has(file.current)) {
          if (!file.current()) return false;
          checked.add(file.current);
        }
      return true;
    } catch {
      return false;
    }
  }
  campaign(source: string) {
    return this.campaignRows.flatMap(({ file, value }, i) =>
      file.source !== source
        ? []
        : [
            {
              ...value,
              path: file.path,
              source,
              partial: file.partial,
              evidenceId: 'java:' + this.snapshot + ':c' + i,
              bindingEvidenceId: value.binding ? 'java:' + this.snapshot + ':b' + i : undefined,
            },
          ],
    );
  }
  async evidence(id: string, context = 4) {
    await this.ready;
    const [, snapshot, index] = id.split(':');
    if (snapshot !== this.snapshot) return this.response('stale');
    const literal = index?.startsWith('s');
    const fact = index?.startsWith('c') || index?.startsWith('b');
    const n = Number(literal || fact ? index.slice(1) : index);
    const row = fact ? this.campaignRows[n] : literal ? this.literalRows[n] : this.rows[n];
    if (!row || (literal || fact ? 'java:' + this.snapshot + ':' + index[0] + n : this.id(n)) !== id)
      return this.response('not_found');
    const { file, value } = row;
    let valid = false;
    try {
      valid = file.current();
    } catch {
      /* Removed or redirected */
    }
    if (!valid) return this.response('stale', { reason: '源码或压缩包已变化，请重启后重新查询。' });
    const line = fact && index.startsWith('b') ? this.campaignRows[n].value.binding?.line : value.line;
    if (!line) return this.response('not_found');
    for (let radius = context; radius >= 0; radius--) {
      const first = Math.max(1, line - radius),
        last = Math.min(file.lines.length, line + radius);
      const excerpt = file.lines.slice(first - 1, last).join('\n');
      if (radius > 0 && excerpt.length > 5000) continue;
      const out = this.response('ok', {
        source: file.source,
        path: file.path,
        first,
        last,
        line,
        encoding: file.encoding,
        evidenceId: id,
        kind: fact
          ? 'campaign'
          : literal
            ? 'pattern' in value && value.pattern
              ? 'pattern_candidate'
              : 'string_candidate'
            : 'arity' in value
              ? 'candidate'
              : 'declaration',
        excerpt: lowerLimit(excerpt, 5000),
        truncated: radius < context || excerpt.length > 5000,
      });
      if (fits(out)) return out;
    }
    return this.response('partial', {
      line,
      excerpt: lowerLimit(file.lines[line - 1], 1000),
      truncated: true,
      evidenceId: id,
    });
  }
}
