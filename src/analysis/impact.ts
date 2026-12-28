import { z } from 'zod';
import type { Workspace } from '../workspace.js';
import { at, current, pageInput, paginate } from '../data/access.js';
import type { Link, NodeRef } from '../data/refs.js';
import type { Page } from '../data/store.js';

export const impactInput = {
  recordId: z.string().min(1).max(128).describe('从 ss_object / ss_refs 选择目标的 recordId'),
  depth: z.number().int().min(1).max(6).default(3),
  includeStrings: z.boolean().default(true),
  ...pageInput,
};
type Input = z.output<z.ZodObject<typeof impactInput>>;
export async function impact(w: Workspace, q: Input, signal?: AbortSignal) {
  const graph = await w.refs.graph();
  const { snapshot } = graph;
  const root = graph.find(q.recordId);
  if (!root)
    return { snapshot, status: /^(obj|class):/.test(q.recordId) ? 'stale' : 'not_found', items: [] };
  const queue: { node: NodeRef; via: string[] }[] = [{ node: root, via: [] }];
  const seenNodes = new Set([q.recordId]),
    seenEdges = new Set<Link>();
  const pages = new Set<Page>();
  const rows: Record<string, unknown>[] = [];
  const candidates: Record<string, unknown>[] = [];
  const verifiedJava = new Set<string>();
  let capped = false,
    uncertain = 0;
  // BFS preserves one shortest route to each node, but never merges distinct slots.
  outer: for (const { node, via } of queue) {
    signal?.throwIfAborted();
    if (
      node.kind === 'java' &&
      node.evidenceId &&
      (await w.java.evidence(node.evidenceId, 0)).status === 'stale'
    )
      return { status: 'stale', snapshot, reason: '脚本文件发生变化，请重建索引。' };
    for (const page of graph.pages(node.recordId)) pages.add(page);
    const hop = via.length + 1;
    if (hop > q.depth) continue;
    if (q.includeStrings) {
      for (const hit of w.java.literals(node.id, node.source)) {
        const file = hit.source + '!' + hit.path;
        if (!verifiedJava.has(file)) {
          if ((await w.java.evidence(hit.evidenceId, 0)).status === 'stale')
            return { status: 'stale', snapshot, reason: '脚本文件发生变化，请重建索引。' };
          verifiedJava.add(file);
        }
        if (candidates.length >= 100) {
          capped = true;
          break;
        }
        candidates.push({
          kind: hit.pattern ? 'pattern_candidate' : 'string_candidate',
          hop,
          via,
          target: node,
          evidence: hit,
          action: hit.pattern
            ? '前后缀与拼接表达式相符，请核查变量取值范围。'
            : '核实常量的使用点。同名 Java 字串不证明运行时绑定，不自动替换。',
        });
      }
    }
    for (const link of graph.reverse(node.recordId)) {
      if (seenEdges.has(link)) continue;
      if (rows.length >= 500) {
        capped = true;
        break outer;
      }
      seenEdges.add(link);
      pages.add(link.page);
      for (const page of graph.pages(link.from.recordId)) pages.add(page);
      const ambiguous = link.targets.length !== 1;
      if (ambiguous) uncertain++;
      rows.push({
        kind: 'reference',
        hop,
        via,
        target: node,
        from: link.from,
        relation: link.relation,
        slot: link.slot,
        field: link.field,
        state: link.state,
        evidence: { source: link.page.source, ...at(link.page, link.loc, w.data.snapshot) },
        action: ambiguous
          ? '有多个候选，核实实际加载来源后再继续追踪。'
          : link.state === 'dependency_candidate'
            ? '来自已声明的直接依赖，先核对实际装载的版本。'
            : link.relation === 'script'
              ? '核对类名、入口接口及实际打包的类。'
              : hop === 1
                ? '改名或删除目标时逐处检查该字段。'
                : '经上游对象间接受影响，检查回归行为，避免机械改写。',
      });
      if (!ambiguous && !seenNodes.has(link.from.recordId)) {
        seenNodes.add(link.from.recordId);
        queue.push({ node: link.from, via: [...via, link.from.recordId] });
      }
    }
  }
  for (const p of pages)
    if (!current(p)) return { snapshot, status: 'stale', reason: '引用对应文件已变化，请刷新索引。' };
  const warnings = ['仅追踪已建模的静态引用。动态拼接、反射与其他未挂载来源可能遗漏。'];
  if (capped) warnings.push('达到 500 个引用或 100 个字串候选上限。');
  if (uncertain) warnings.push('多来源歧义处停止展开。');
  return paginate(
    snapshot,
    q,
    [...rows, ...candidates],
    (x) => x,
    capped || uncertain ? 'partial' : 'ok',
    warnings,
    {
      root,
      summary: {
        direct: rows.filter((x) => x.hop === 1).length,
        indirect: rows.filter((x) => x.hop !== 1).length,
        strings: candidates.length,
        uncertain,
        capped,
      },
    },
  );
}
