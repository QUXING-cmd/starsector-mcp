import { z } from 'zod';
import type { Workspace } from '../workspace.js';
import { phases, type Phase } from '../java/campaign.js';
import { type Item, csvField, primary, type Page } from '../data/store.js';
import { pageInput, paginate, at, current, clip, brief } from '../data/access.js';
import { digest } from '../sources.js';

export const campaignInput = {
  source: z.string().min(1).max(40).describe('明确选择一个来源，例如 workshop 或 game'),
  query: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .optional()
    .describe('任务名、类名、回调、规则 ID、触发器或持久化键'),
  phase: z.enum(phases).optional(),
  mode: z
    .enum(['trace', 'match'])
    .default('trace')
    .describe('trace 包括命中类和直接关联类。match 只返回字面命中'),
  ...pageInput,
};
type Query = z.output<z.ZodObject<typeof campaignInput>>;
type JavaHit = ReturnType<Workspace['java']['campaign']>[number];
type Fact = {
  phase: Phase;
  operation: string;
  owner: string;
  method: string;
  path: string;
  line: number;
  expression: string;
  java?: JavaHit;
  item?: Item;
  column?: string;
};
const command = /^!?([A-Za-z_][\w.]*)\b/;
const split = (v: string) =>
  v
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('//'));
const column = (item: Item, k: string) => csvField(item.csv, k)?.value?.trim() ?? '';

function dataFacts(item: Item) {
  const rows: Fact[] = [];
  function add(phase: Phase, operation: string, field: string, value?: string) {
    const part = item.spec ?? item.csv!;
    const loc = item.spec?.spec?.locations.get(field) ?? csvField(item.csv, field)?.loc ?? part.loc;
    const expression = value ?? column(item, field);
    if (expression)
      rows.push({
        phase,
        operation,
        owner: item.id,
        method: field,
        expression,
        path: part.page.path,
        line: loc.line,
        item,
        column: field,
      });
  }
  if (item.kind === 'rule') {
    add('rules', 'trigger', 'trigger');
    add('rules', 'conditions', 'conditions');
    add('rules', 'script', 'script');
    add('rules', 'options', 'options');
  } else if (item.kind === 'mission' || item.kind === 'barEvent') {
    add('entry', item.kind, 'plugin');
  } else if (item.kind === 'mod' && typeof item.spec?.spec?.values.modPlugin === 'string') {
    add('entry', 'modPlugin', 'modPlugin', item.spec.spec.values.modPlugin);
  }
  return rows;
}
const priority = [
  'modPlugin',
  'title',
  'addIntel',
  'addButton',
  'createEmptyFleet',
  'createFleetBuilder',
  'reportBattleOccurred',
  'add',
  'get',
  'put',
  'set',
  'addTag',
];
function score(x: Fact) {
  const n = priority.indexOf(x.operation);
  return n === -1 ? 999 : n;
}

export class Campaign {
  private indexes = new Map<
    string,
    { facts: Fact[]; triggers: Map<string, Item[]>; pages: Set<Page> }
  >();
  private index(w: Workspace, source: string) {
    const existing = this.indexes.get(source);
    if (existing) return existing;
    const pages = new Set<Page>(),
      triggers = new Map<string, Item[]>(),
      facts: Fact[] = [];
    for (const item of w.data.items) {
      if (item.source !== source || !['mod', 'rule', 'mission', 'barEvent'].includes(item.kind))
        continue;
      const rows = dataFacts(item);
      facts.push(...rows);
      if (item.csv) pages.add(item.csv.page);
      if (item.spec) pages.add(item.spec.page);
      if (item.kind === 'rule') {
        const trigger = column(item, 'trigger');
        if (trigger) {
          const list = triggers.get(trigger) ?? [];
          list.push(item);
          triggers.set(trigger, list);
        }
      }
    }
    for (const java of w.java.campaign(source)) facts.push({ ...java, java });
    const result = { pages, triggers, facts };
    this.indexes.set(source, result);
    return result;
  }
  async query(w: Workspace, q: Query, signal?: AbortSignal) {
    await w.ready;
    const snapshot = digest(w.java.status().snapshot + w.data.snapshot);
    const report = w.data.reports.find((r) => r.key === q.source);
    const code = w.java.reports.find((r) => r.key === q.source);
    if (
      (!report || report.state === 'unavailable') &&
      (!code || code.state === 'unavailable' || q.source === 'api')
    )
      return { status: 'unavailable', snapshot, items: [] };
    const { facts, triggers, pages } = this.index(w, q.source);
    const providers = w.data.providers(q.source);
    const key = q.query?.toLowerCase();
    const literal = (r: Fact) =>
      !key ||
      [r.owner, r.method, r.operation, r.expression, ...(r.java?.values ?? [])].some((s) =>
        s.toLowerCase().includes(key),
      );
    const hits = facts.filter(literal);
    const related = new Set<string>(),
      direct = new Set(hits.map((r) => r.owner));
    const simple = new Set([...direct].map((s) => s.split('.').at(-1)));
    if (key && q.mode === 'trace') {
      for (const x of facts) {
        if (x.java?.related && simple.has(x.java.related)) related.add(x.owner);
        if (direct.has(x.owner) && x.java?.related) related.add(x.java.related);
        if (x.operation === 'modPlugin' && direct.has(x.expression)) related.add(x.owner);
      }
    }
    for (const r of facts)
      if (r.operation === 'modPlugin' && related.has(r.expression)) related.add(r.owner);
    const scope =
      !key || q.mode === 'match'
        ? hits
        : facts.filter(
            (r) =>
              direct.has(r.owner) || related.has(r.owner) || related.has(r.owner.split('.').at(-1)!),
          );
    const selected = scope.filter((x) => !q.phase || x.phase === q.phase);
    for (const p of pages) if (!current(p)) return { status: 'stale', snapshot };
    if (!w.java.sourceCurrent(q.source)) return { status: 'stale', snapshot };
    if (key) {
      const rank = (r: Fact) =>
        r.owner.toLowerCase() === key || r.owner.toLowerCase().endsWith('.' + key)
          ? 0
          : literal(r)
            ? 1
            : direct.has(r.owner)
              ? 2
              : 3;
      selected.sort((a, b) => rank(a) - rank(b));
    }
    const counts: Partial<Record<Phase, number>> = {};
    for (const r of selected) counts[r.phase] = (counts[r.phase] ?? 0) + 1;
    const available = phases.filter((p) => counts[p]);
    // Show a representative item per phase before filling the remaining pages.
    const top = new Set<Fact>();
    if (!q.phase) {
      for (const phase of available) {
        const group = selected.filter((r) => r.phase === phase);
        const best = group.reduce((a, b) => (score(a) <= score(b) ? a : b));
        top.add(best);
      }
    }
    const ordered = [...top, ...selected.filter((r) => !top.has(r))];
    const incomplete =
      !!report?.failed || !!report?.issues.length || (!!code && code.state !== 'ready');
    const warnings = ['按静态语法聚合，阶段和邻接类是检索线索，不能证明执行次序、发奖或存档兼容性。'];
    if (incomplete) warnings.push('部分文件未读或未完整解析。');
    const mode =
      q.source === 'game'
        ? '游戏注册表和规则，原版实现另查 ss_api'
        : '仅选定工程，游戏和声明的直接依赖可作候选';
    const summary = {
      source: q.source,
      providers: [...providers],
      phases: counts,
      matchingFacts: hits.length,
      coverage: mode,
      ruleRows: report?.formats['rules.csv']?.discovered ? 'registered' : 'not_indexed',
      javaFiles: code?.parsed ?? 0,
      rules: report?.formats['rules.csv']?.failed
        ? 'parse_failed'
        : triggers.size
          ? 'indexed'
          : 'none_in_scope',
    };
    const render = (r: Fact) => {
      signal?.throwIfAborted();
      const common = {
        phase: r.phase,
        operation: r.operation,
        owner: r.owner,
        method: r.method,
        expression: clip(r.expression, 440),
        match: !key
          ? 'all'
          : literal(r)
            ? 'direct'
            : direct.has(r.owner)
              ? 'same_owner'
              : 'related_candidate',
      };
      if (r.java) {
        const { java: j } = r;
        const members = j.operation === 'addFleetMember' || j.operation === 'setFlagshipVariant';
        const values = j.values ?? [];
        const variants = members
          ? [...new Set(values)].slice(0, 12).map((id) => {
              const options = w.data
                .find('variant', id)
                .filter((v) => v.source === q.source || v.source === 'game' || providers.has(v.source));
              return {
                id,
                count: values.filter((v) => v === id).length,
                candidates: options.slice(0, 3).map((v) => ({
                  ...brief(v),
                  evidenceId: at(primary(v).page, primary(v).loc, w.data.snapshot).evidenceId,
                })),
                total: options.length,
              };
            })
          : undefined;
        return {
          ...common,
          evidence: { source: q.source, path: j.path, line: j.line, evidenceId: j.evidenceId },
          partial: j.partial,
          guard: j.guard,
          values: values.slice(0, 16),
          valueCount: values.length,
          variants,
          detailTruncated: values.length > 16 || (members && new Set(values).size > 12),
          binding: j.binding ? { ...j.binding, evidenceId: j.bindingEvidenceId } : undefined,
          relatedCandidate: j.related,
        };
      }
      const item = r.item!,
        part = item.spec ?? item.csv!;
      const loc =
        item.spec?.spec?.locations.get(r.column!) ?? csvField(item.csv, r.column!)?.loc ?? part.loc;
      const expression = item.csv ? column(item, r.column!) : r.expression;
      const links: unknown[] = [];
      if (item.kind === 'rule' && r.column !== 'trigger') {
        for (const row of split(expression)) {
          if (links.length >= 12) break;
          const name = command.exec(row)?.[1];
          if (!name) continue;
          const ref = row.split(/\s+/)[1]?.replace(/^["']|["']$/g, '');
          if ((name === 'FireAll' || name === 'FireBest') && ref) {
            const next = [...(triggers.get(ref) ?? [])];
            for (const other of new Set(['game', ...providers]))
              if (other !== q.source) {
                next.push(...(this.index(w, other).triggers.get(ref) ?? []));
              }
            links.push({
              kind: 'trigger_candidate',
              trigger: ref,
              total: next.length,
              candidates: next.slice(0, 3).map(brief),
            });
          } else if (name === 'AddBarEvent' && ref) {
            links.push({
              kind: 'selection_candidate',
              id: ref,
              candidates: w.data
                .find('rule', ref)
                .filter((v) => v.source === q.source)
                .slice(0, 3)
                .map(brief),
            });
          } else {
            const candidates = w.java.classes(name, q.source, !name.includes('.'), providers);
            if (candidates.length)
              links.push({ kind: 'command_candidate', name, candidates: candidates.slice(0, 3) });
          }
        }
      } else if (r.phase === 'entry') {
        links.push(...w.java.classes(expression, q.source, false, providers).slice(0, 3));
      }
      return {
        ...common,
        record: brief(item),
        evidence: { source: q.source, ...at(part.page, loc, w.data.snapshot) },
        memoryKeys: [...new Set(expression.match(/\$[\w.]+/g) ?? [])].slice(0, 12),
        links: links.slice(0, 6),
        detailTruncated: expression.length > 440 || links.length > 6,
      };
    };
    return paginate(
      snapshot,
      q,
      ordered,
      render,
      incomplete ? 'partial' : ordered.length ? 'ok' : 'not_found',
      warnings,
      { summary },
    );
  }
}
