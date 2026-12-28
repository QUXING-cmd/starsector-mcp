import { z } from 'zod';
import { Catalog, type Entry, type Topic, errata, kinds } from './catalog.js';
import { digest, readSource } from './sources.js';
import type { LegacyChecks } from './java/legacy.js';

const source = z
  .string()
  .regex(/^[a-z][a-z0-9_-]{0,39}$/)
  .optional();
export const statusInput = { source };
export const searchInput = {
  query: z.string().trim().min(1).max(180),
  kind: z.enum(kinds).optional(),
  source,
  limit: z.number().int().min(1).max(20).default(5),
  cursor: z.string().min(1).max(128).optional(),
};
export const evidenceInput = {
  evidenceId: z.string().min(1).max(128),
  contextLines: z.number().int().min(0).max(19).optional(),
};
type Search = z.output<z.ZodObject<typeof searchInput>>;
const budget = 12 * 1024;
const fits = (v: unknown) => Buffer.byteLength(JSON.stringify(v)) <= budget;
const normalize = (v: string) =>
  v.normalize('NFKC').toLowerCase().replaceAll('辐能', '幅能').replace(/\s+/g, '');
const terms = (q: string) => [
  ...new Set(
    q
      .toLowerCase()
      .match(/[a-z0-9_]+|[\p{Script=Han}]+/gu)
      ?.flatMap((x) =>
        /^\p{Script=Han}/u.test(x) && x.length > 2
          ? Array.from({ length: x.length - 1 }, (_, i) => x.slice(i, i + 2))
          : [x],
      ) ?? [],
  ),
];

function prepare(e: Entry) {
  const title = normalize(e.title);
  const aliases = e.aliases.map(normalize);
  const body = normalize(e.kind === 'topic' ? e.doc.lines.join(' ') : e.summary);
  const short = title.split('.').at(-1)?.replace(/\(\)$/, '');
  return { e, title, aliases, body, short };
}

export class Queries {
  private rows: ReturnType<typeof prepare>[];
  constructor(
    readonly catalog: Catalog,
    private readonly checks?: LegacyChecks,
  ) {
    this.rows = catalog.entries.map(prepare);
  }
  private response(status: string, fields: Record<string, unknown> = {}) {
    return { status, snapshot: this.catalog.snapshot, ...fields };
  }
  status(filter?: string) {
    const sources = this.catalog.sources.filter((s) => !filter || s.key === filter);
    if (!sources.length) return this.response('unavailable', { reason: '未登记来源或该能力尚未实现' });
    const partial = sources.some(
      (s) => s.state === 'partial' || (s.state === 'unavailable' && s.issues[0] !== '未配置旧库'),
    );
    const reports = sources.map((s) => ({
      ...s,
      issueCount: s.issues.length,
      issues: s.issues.slice(0, 2).map((i) => i.slice(0, 52)),
    }));
    const unavailable = filter && sources[0].state === 'unavailable';
    const report = this.response(unavailable ? 'unavailable' : partial ? 'partial' : 'ok', {
      version: '0.3.0',
      milestone: 'M6',
      sources: reports,
      capabilities: [
        'ss_status',
        'ss_search',
        'ss_evidence',
        'ss_api',
        'ss_campaign',
        'ss_compare',
        'ss_object',
        'ss_refs',
        'ss_validate',
        'ss_impact',
      ],
      limits:
        '使用 ss_campaign 查生涯证据，ss_compare 对比已挂载来源。资料变更后重建或重启，不推断运行时覆盖顺序。',
      errata: this.catalog.entries
        .filter((e) => e.kind === 'errata')
        .map((e) => ({ title: e.title, evidenceId: e.id })),
      truncated: sources.some((s) => s.issues.length > 2 || s.issues.some((i) => i.length > 52)),
    });
    if (!fits(report))
      return { ...report, truncated: true, sources: reports.map((s) => ({ ...s, issues: [] })) };
    return report;
  }
  search(input: Search) {
    const { query, kind, source, limit, cursor } = input;
    const s = this.catalog.sources.find((s) => s.key === source);
    if (source && (!s || s.state === 'unavailable'))
      return this.response('unavailable', { items: [], reason: '来源未接入' });
    const q = normalize(query),
      words = terms(query.normalize('NFKC').replaceAll('辐能', '幅能'));
    const key = digest(JSON.stringify([this.catalog.snapshot, q, words, kind, source, limit]));
    let offset = 0;
    if (cursor) {
      const parts = cursor.split('.');
      if (parts.length !== 2 || parts[0] !== key || !/^[1-9]\d{0,7}$/.test(parts[1]))
        return this.response('stale', { reason: '游标不属于当前快照或查询条件' });
      offset = Number(parts[1]);
    }
    const topics = new Set<Topic>();
    for (const r of this.rows)
      if (r.e.kind === 'topic' && r.e.topic && r.aliases.some((a) => q.includes(a)))
        topics.add(r.e.topic);
    // Long questions rarely repeat half their words verbatim. Only fall back
    // to strong topic overlaps if there was no explicit alias.
    if (!topics.size && words.length >= 3) {
      const ranked = this.rows
        .filter((r) => r.e.kind === 'topic')
        .map((r) => ({
          topic: r.e.topic!,
          hits: words.filter((w) => r.body.includes(w)).length,
        }))
        .sort((a, b) => b.hits - a.hits);
      for (const t of ranked.slice(0, 2))
        if (t.hits >= 2 && t.hits === ranked[0].hits) topics.add(t.topic);
    }
    const matches = [];
    for (const r of this.rows) {
      const { e, title, short, aliases, body } = r;
      if ((kind && kind !== e.kind) || (source && source !== e.doc.source)) continue;
      let score = 0,
        reason = '';
      if (title === q || short === q) {
        score = 130;
        reason = '名称';
      } else if (aliases.includes(q)) {
        score = 125;
        reason = '别名或路径';
      } else if (e.topic && topics.has(e.topic)) {
        score =
          (
            { topic: 108, symbol: 99, document: 98, project: 97, demo: 83 } as Partial<
              Record<Entry['kind'], number>
            >
          )[e.kind] ?? 60;
        reason = '专题关联';
      } else if (title.includes(q) || aliases.some((a) => a.includes(q))) {
        score = 86;
        reason = '标题或别名';
      } else if (body.includes(q)) {
        score = 68;
        reason = '原文';
      } else if (words.length > 1) {
        const hits = words.filter(
          (w) => title.includes(w) || body.includes(w) || aliases.some((a) => a.includes(w)),
        ).length;
        if (hits >= Math.max(2, Math.ceil(words.length * 0.45))) {
          score = (55 * hits) / words.length;
          reason = '关键词';
        }
      }
      if (score) matches.push({ e, score, reason });
    }
    matches.sort((a, b) => b.score - a.score); // Stable manifest order breaks ties.
    if (cursor && offset >= matches.length) return this.response('stale', { reason: '分页位置已失效' });
    const partial = this.catalog.sources.some(
      (x) =>
        (!source || x.key === source) &&
        (x.state === 'partial' || (x.state === 'unavailable' && x.issues[0] !== '未配置旧库')),
    );
    const status = partial ? 'partial' : matches.length ? 'ok' : 'not_found';
    const items: Record<string, unknown>[] = [];
    const result = () => {
      const next = offset + items.length;
      return this.response(status, {
        items,
        total: matches.length,
        warnings: partial ? ['部分资料不可用，详情见 ss_status'] : [],
        truncated: next < matches.length,
        nextCursor: next < matches.length ? key + '.' + next : null,
      });
    };
    for (const { e, reason } of matches.slice(offset, offset + limit)) {
      const correction = this.correction(e);
      items.push({
        source: e.doc.source,
        kind: e.kind,
        title: e.title,
        reason,
        path: e.doc.path,
        line: e.line,
        summary: e.summary.slice(0, 180),
        summaryTruncated: e.summary.length > 180,
        javaCheck: this.checks?.get(e),
        apiSymbols:
          e.kind === 'topic' && e.topic === 'shield'
            ? ['ApplyDamageResultAPI', 'DamageListener.reportDamageApplied']
            : e.kind === 'topic' && e.topic === 'controls'
              ? [
                  'InputEventAPI.isControlDownEvent',
                  'EveryFrameCombatPlugin.processInputPreCoreControls',
                ]
              : e.kind === 'topic' && e.topic === 'time'
                ? ['CombatEngineAPI.getTimeMult', 'MutableShipStatsAPI.getTimeMult']
                : e.kind === 'topic' && e.topic === 'split'
                  ? ['CombatFleetManagerAPI.spawnShipOrWing', 'ArmorGridAPI']
                  : e.kind === 'topic' && e.topic === 'flux'
                    ? ['WeaponAPI', 'OnFireEffectPlugin.onFire']
                    : undefined,
        evidenceId: e.id,
        correction,
      });
      if (!fits(result())) {
        items.pop();
        break;
      }
    }
    return result();
  }
  private correction(e: Entry) {
    if (e.doc.source !== 'legacy') return;
    const line = errata.get(e.doc.path);
    const note = line && this.catalog.entries.find((x) => x.kind === 'errata' && x.line === line);
    return note ? { note: note.summary, evidenceId: note.id } : undefined;
  }
  evidence(id: string, context?: number) {
    const e = this.catalog.byId.get(id);
    if (!e)
      return this.response(
        id.includes(':') && !id.startsWith(this.catalog.snapshot + ':') ? 'stale' : 'not_found',
      );
    const { doc, line } = e;
    try {
      if (digest(readSource(doc.root, doc.path)) !== doc.hash) throw Error();
    } catch {
      return this.response('stale', { reason: '出处已变化或不可读，请重启后重新检索。' });
    }
    // A registration grants only its configured window, even when a larger context is requested.
    let radius = context ?? e.radius;
    if (e.kind === 'project') radius = Math.min(radius, e.radius);
    const make = (r: number, max: number) => {
      const first = Math.max(1, line - r),
        last = Math.min(doc.lines.length, line + r);
      const lines = doc.lines.slice(first - 1, last);
      return this.response('ok', {
        source: doc.source,
        path: doc.path,
        line,
        first,
        last,
        version: this.catalog.sources.find((s) => s.key === doc.source)?.version,
        title: e.title,
        kind: e.kind,
        evidenceId: id,
        correction: this.correction(e),
        javaCheck: this.checks?.get(e),
        excerpt: lines.map((l) => l.slice(0, max)).join('\n'),
        truncated: r < (context ?? e.radius) || lines.some((l) => l.length > max),
      });
    };
    for (let r = radius; r >= 0; r--) {
      const out = make(r, 16384);
      if (fits(out)) return out;
    }
    return make(0, 900);
  }
}
