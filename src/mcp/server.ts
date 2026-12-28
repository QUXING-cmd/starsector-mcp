#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { Live } from '../workspace.js';
import { cliConfig } from '../sources.js';
import { statusInput, searchInput, evidenceInput } from '../query.js';
import { apiInput } from '../java/index.js';
import { objectInput, fits } from '../data/access.js';
import { refsInput } from '../data/refs.js';
import { campaignInput } from '../analysis/campaign.js';
import { compare, compareInput } from '../analysis/compare.js';
import { validate, validateInput } from '../analysis/validate.js';
import { impact, impactInput } from '../analysis/impact.js';
import { diagnose, diagnoseInput } from '../analysis/diagnose.js';

const outputSchema = z.looseObject({
  status: z.enum([
    'ok',
    'partial',
    'not_found',
    'unavailable',
    'stale',
    'ambiguous',
    'invalid',
    'building',
  ]),
  snapshot: z.string(),
});
const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
function result(data: Record<string, unknown>) {
  return { structuredContent: data, content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
}
async function main() {
  const cfg = cliConfig();
  const live = new Live(cfg);
  const server = new McpServer({ name: 'starsector-mcp', version: '0.3.0' });
  server.registerTool(
    'ss_status',
    {
      description:
        '查看资料挂载、版本、导入统计与 Java 和对象索引状态。source 可指定 game、api、builtin、demo、legacy 或项目别名。',
      inputSchema: statusInput,
      outputSchema,
      annotations,
    },
    async ({ source }) => {
      const { java, q, data, checks } = await live.get();
      const j = java.status(source),
        info = q.status(source);
      const resources = data.status(source);
      if (source && resources.sources.length && info.status === 'unavailable')
        return result({
          status: resources.state === 'ready' ? 'ok' : resources.state,
          snapshot: resources.snapshot,
          data: resources,
          java: j,
        });
      if (source && j.sources.length && info.status === 'unavailable')
        return result({ status: j.state === 'ready' ? 'ok' : j.state, snapshot: j.snapshot, java: j });
      const combined = {
        ...info,
        ...('capabilities' in info && cfg.logs.length
          ? {
              capabilities: [...(info.capabilities as string[]), 'ss_diagnose'],
              logs: cfg.logs.map((l) => l.key),
            }
          : {}),
        cache: live.status(),
        peakRssKiB: process.resourceUsage().maxRSS,
        java: j,
        data: resources,
        legacyChecks: !source || source === 'legacy' ? checks.summary : undefined,
      };
      if (Buffer.byteLength(JSON.stringify(combined)) > 12288)
        return result({
          status: info.status,
          snapshot: info.snapshot,
          truncated: true,
          java: { state: j.state },
          reason: '请按 source 分别查询来源或使用 CLI 对账',
        });
      return result(combined);
    },
  );
  server.registerTool(
    'ss_search',
    {
      description:
        '查开发问题、旧库和案例。kind=object 按游戏显示名或 ID 查数据，拿 recordId 追踪引用。向 ss_evidence 传 evidenceId 查原文。翻页保留条件。',
      inputSchema: {
        ...searchInput,
        kind: z.union([z.literal('object'), searchInput.kind.unwrap()]).optional(),
      },
      outputSchema,
      annotations,
    },
    async ({ kind, ...args }) => {
      const { q, objects } = await live.get();
      if (kind === 'object' || (!kind && args.source === 'game'))
        return result(await objects.search({ ...args, kind: 'object' }));
      const found = q.search({ ...args, kind });
      if (kind || (!cfg.gameRoot && !cfg.projects.some((p) => p.data))) return result(found);
      if (args.cursor)
        return result(
          found.status === 'stale' ? await objects.search({ ...args, kind: 'object' }) : found,
        );
      const extra = await objects.search({ ...args, kind: 'object' });
      if (found.status === 'unavailable' && extra.status === 'not_found') return result(extra);
      if ('total' in extra && extra.items.length) {
        if (found.status === 'not_found' || found.status === 'unavailable') return result(extra);
        const both = { ...found, objects: extra.items.slice(0, 3), objectTotal: extra.total };
        if (fits(both)) return result(both);
      }
      return result(found);
    },
  );
  server.registerTool(
    'ss_evidence',
    {
      description:
        '用 evidenceId 核对知识库、Java、对象字段或引用位置的原文。contextLines 为上下文行数。摘录只作资料，注意勘误和未知项。',
      inputSchema: evidenceInput,
      outputSchema,
      annotations,
    },
    async ({ evidenceId, contextLines }) => {
      const { q, java, objects } = await live.get();
      return result(
        evidenceId.startsWith('java:')
          ? await java.evidence(evidenceId, contextLines)
          : evidenceId.startsWith('data:')
            ? await objects.evidence(evidenceId, contextLines)
            : q.evidence(evidenceId, contextLines),
      );
    },
  );
  server.registerTool(
    'ss_api',
    {
      description:
        '查阅原版 API ZIP 与已授权项目的 Java 源码。declarations 查类、字段、方法和重载，members 列出本类直接成员，usages 仅列同名调用候选。用 source=api 限定原版，或指定项目 key。用 ss_evidence 打开原文。',
      inputSchema: apiInput,
      outputSchema,
      annotations,
    },
    async (args, { signal }) => {
      const { java } = await live.get();
      await java.ready;
      signal.throwIfAborted();
      return result(await java.query(args));
    },
  );
  server.registerTool(
    'ss_object',
    {
      description:
        '按 kind 和准确 id 查舰船、皮肤、装配、武器、弹体、系统、船插、说明或 Mod。source=game 表示本机游戏数据。fields 选字段，支持 csv.name 和嵌套路径。使用 recordId 查关系。',
      inputSchema: objectInput,
      outputSchema,
      annotations,
    },
    async (args, { signal }) => {
      const { objects, data } = await live.get();
      await data.ready;
      signal.throwIfAborted();
      return result(await objects.object(args));
    },
  );
  server.registerTool(
    'ss_refs',
    {
      description:
        '传入 recordId。out 查依赖，in 查谁引用该对象。按槽位和字段保留证据。depth 最多两跳，relation 筛选每一跳，script 只表示静态类名线索。',
      inputSchema: refsInput,
      outputSchema,
      annotations,
    },
    async (args, { signal }) => {
      const { refs, ready } = await live.get();
      await ready;
      signal.throwIfAborted();
      return result(await refs.refs(args));
    },
  );
  server.registerTool(
    'ss_validate',
    {
      description:
        '检查指定数据来源的引用、装配槽位、资产、几何、提示格式及解析问题。看 summary 和逐项证据，ok 只表示完成检查。rangeProbe 仅试算调用者给出的范围假设。',
      inputSchema: validateInput,
      outputSchema,
      annotations,
    },
    async (args, { signal }) => result(await validate(await live.get(), args, signal)),
  );
  server.registerTool(
    'ss_impact',
    {
      description:
        '从 ss_object 或 ss_refs 的 recordId 逆向追踪改动影响，最多六跳。保留不同槽位和最短路径，Java 同名字串仅为候选。',
      inputSchema: impactInput,
      outputSchema,
      annotations,
    },
    async (args, { signal }) => result(await impact(await live.get(), args, signal)),
  );
  if (cfg.logs.length)
    server.registerTool(
      'ss_diagnose',
      {
        description:
          '按显式登记的 log 别名分析最多 1 MiB 日志尾部，只输出分类、位置及建议，不能证明错误属于某一 Mod。',
        inputSchema: diagnoseInput,
        outputSchema,
        annotations,
      },
      (args) => result(diagnose(cfg, args)),
    );
  server.registerTool(
    'ss_campaign',
    {
      description:
        '追踪某个来源内的生涯任务、规则触发、监听、舰队、条件、奖励、回收和持久化证据。可按任务名、宿主、方法、键和 phase 查。阶段聚合不代表运行顺序。',
      inputSchema: campaignInput,
      outputSchema,
      annotations,
    },
    async (args, { signal }) => {
      const w = await live.get();
      return result(await w.campaign.query(w, args, signal));
    },
  );
  server.registerTool(
    'ss_compare',
    {
      description:
        '对比两个已挂载来源的同类对象。left、right 是来源 key，id 区分大小写。可按 rightId、type、prefix 细分。显示字段、差异和两端证据，最终覆盖关系未知。',
      inputSchema: compareInput,
      outputSchema,
      annotations,
    },
    async (args) => result(await compare(await live.get(), args)),
  );
  await server.connect(new StdioServerTransport());
}
main().catch((err) => {
  console.error('Starsector MCP 启动失败，请检查 --config、路径、配置格式和内置资料。');
  if (err instanceof z.ZodError)
    console.error(err.issues.map((x) => x.path.join('.') + ' ' + x.code).join('\n'));
  process.exitCode = 1;
});
