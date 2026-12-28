import { readdirSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { digest, readSource, safePath, type Config } from './sources.js';

export const kinds = ['topic', 'demo', 'errata', 'document', 'symbol', 'row', 'project'] as const;
export type Kind = (typeof kinds)[number];
export type Topic = 'shield' | 'controls' | 'ids' | 'time' | 'split' | 'flux';
export interface Document {
  source: string;
  root: string;
  path: string;
  hash: string;
  lines: string[];
}
export interface Entry {
  doc: Document;
  line: number;
  radius: number;
  kind: Kind;
  title: string;
  aliases: string[];
  topic?: Topic;
  summary: string;
  id: string;
}
export interface Source {
  key: string;
  state: 'ready' | 'partial' | 'unavailable';
  documents: number;
  version?: string;
  issues: string[];
  stats?: Record<string, number | string>;
}
function source(key: string): Source {
  return { key, state: 'ready', documents: 0, issues: [] };
}
function warn(s: Source, reason: string) {
  if (s.state === 'ready') s.state = 'partial';
  s.issues.push(reason);
}
const manifest = z.object({
  schemaVersion: z.literal(1),
  gameVersion: z.string().max(80),
  index: z.literal('index.md'),
  files: z
    .array(
      z.object({
        path: z.string().min(1).max(250),
        title: z.string().min(1).max(200),
        count: z.number().int().nonnegative(),
      }),
    )
    .min(1)
    .max(1024),
});

const topics: Record<Topic, string[]> = {
  time: [
    '时流',
    '时间倍率',
    '加速补偿',
    'getTimeMult',
    '旗舰',
    '玩家视角',
    '切舰',
    '单舰加速',
    '时间修正',
  ],
  split: [
    '致命伤害',
    '细胞',
    '分裂',
    '重组',
    '单格',
    '装甲格',
    '复活',
    'spawnShipOrWing',
    '致死',
    '残块',
    '重载',
  ],
  flux: ['主炮', '聚合射弹体', '零幅耗', '额外弹', '原生费用', '幅容', '双发', '扣费', '幅耗', '补扣'],
  shield: [
    '护盾快满',
    '护盾溢出',
    '盾伤',
    '盾快满',
    '折后伤害',
    '盈辉',
    '伤害结算',
    '盾幅能',
    '实际幅能',
    '实际伤害',
    '计算伤害',
    '护盾快过载',
    '护盾接近上限',
    '打在盾上',
  ],
  controls: [
    '护盾键',
    '护盾按钮',
    '蓄力',
    '按住',
    '松手',
    '松开',
    '按键',
    '输入拦截',
    '输入事件',
    '自动驾驶',
    '传送',
  ],
  ids: [
    '槽位',
    '武器槽',
    '舰体ID',
    '装配ID',
    '船体ID',
    '舰体标识',
    '装配和武器',
    '舰体、装配',
    'hullId',
    'variantId',
    'weaponSlots',
  ],
};
export const errata = new Map([
  ['tables/skin-format.md', 2],
  ['tables/projectile-format.md', 3],
  ['tables/ship-format.md', 4],
]);

export class Catalog {
  readonly sources: Source[] = [];
  readonly entries: Entry[] = [];
  readonly files: Document[] = [];
  readonly byId = new Map<string, Entry>();
  readonly audit: { path: string; linked: boolean; symbols: number; declared: number }[] = [];
  readonly snapshot: string;
  private bytes = 0;

  constructor(cfg: Config) {
    const built = source('builtin'),
      demo = source('demo');
    this.sources.push(built, demo);
    const root = realpathSync.native(fileURLToPath(new URL('../knowledge', import.meta.url)));
    for (const t of Object.keys(topics) as Topic[]) {
      const doc = this.load(built, root, t + '.md');
      this.add(doc, 1, 'topic', doc.lines[0].slice(2), topics[t], t, 5);
    }
    const notes = this.load(built, root, 'errata.md');
    for (const line of errata.values())
      this.add(notes, line, 'errata', notes.lines[line - 1].split('。')[0], [], undefined, 0);
    this.add(
      this.load(demo, root, 'demo.md'),
      3,
      'demo',
      '自建试验艇 Dawn 的装配关系',
      ['demo_dawn', '演示', '样例'],
      'ids',
      3,
    );
    this.legacy(cfg);
    for (const project of cfg.projects) this.project(project);
    this.snapshot = digest(
      JSON.stringify([
        this.sources,
        this.files.map((d) => [d.source, d.path, d.hash]),
        this.entries.map((e) => e.id),
      ]),
    );
    for (const e of this.entries) {
      e.id = this.snapshot + ':' + e.id;
      this.byId.set(e.id, e);
    }
  }
  private load(s: Source, root: string, path: string) {
    const existing = this.files.find((d) => d.source === s.key && d.path === path);
    if (existing) return existing;
    const raw = readSource(root, path);
    const lines = raw.split(/\r\n?|\n/);
    if (
      lines.length > 30000 ||
      this.bytes + Buffer.byteLength(raw) > 16 * 1024 * 1024 ||
      lines.some((l) => l.length > 16384) ||
      raw.includes('\0')
    )
      throw Error('budget');
    this.bytes += Buffer.byteLength(raw);
    const doc = { source: s.key, root, path, hash: digest(raw), lines };
    this.files.push(doc);
    s.documents++;
    return doc;
  }
  private add(
    doc: Document,
    line: number,
    kind: Kind,
    title: string,
    aliases: string[] = [],
    topic?: Topic,
    radius = 1,
  ) {
    if (this.entries.length >= 40000) throw Error('index limit');
    const summary = doc.lines
      .slice(line - 1, line + (kind === 'topic' ? 3 : 0))
      .join(' ')
      .trim();
    const id = digest(JSON.stringify([doc.source, doc.path, line, kind, title, topic, radius]));
    this.entries.push({
      doc,
      line,
      kind,
      title: title.slice(0, 150),
      aliases,
      topic,
      radius,
      summary,
      id,
    });
  }
  private project(p: Config['projects'][number]) {
    if (!p.evidence.length && (p.javaRoots.length || p.data)) return;
    const s = source(p.key);
    this.sources.push(s);
    if (!p.evidence.length) warn(s, '未登记项目证据');
    for (const ref of p.evidence) {
      try {
        const doc = this.load(s, realpathSync.native(p.root), ref.path);
        const hits = doc.lines.flatMap((l, i) => (l.includes(ref.anchor) ? [i + 1] : []));
        if (hits.length !== 1) {
          warn(s, '锚点缺失或不唯一 · ' + ref.title);
          continue;
        }
        this.add(doc, hits[0], 'project', ref.title, [ref.anchor], ref.topic, ref.radius);
      } catch {
        warn(s, '无法安全读取 · ' + ref.title);
      }
    }
    if (!this.entries.some((e) => e.doc.source === s.key)) s.state = 'unavailable';
  }
  private legacy(cfg: Config) {
    const s = source('legacy');
    this.sources.push(s);
    if (!cfg.legacyKnowledge) {
      s.state = 'unavailable';
      s.issues.push('未配置旧库');
      return;
    }
    try {
      const root = realpathSync.native(cfg.legacyKnowledge);
      const raw = readSource(root, 'kb.json');
      const kb = manifest.parse(JSON.parse(raw));
      s.version = kb.gameVersion;
      if (cfg.expectedGameVersion && s.version !== cfg.expectedGameVersion)
        warn(s, '资料声明版本与期望不符');
      const links = new Set<string>();
      try {
        const home = readSource(root, kb.index);
        for (const m of home.matchAll(/\]\(([^)]+\.md)\)/g)) links.add(m[1]);
      } catch {
        warn(s, '首页不可用，仍按清单导入');
      }
      const seen = new Set<string>();
      let functions = 0,
        constants = 0,
        tables = 0,
        mechanics = 0;
      for (const f of kb.files) {
        const path = f.path;
        if (!/^(functions|constants|tables)\/[^/]+\.md$/.test(path)) {
          warn(s, '拒绝清单路径');
          continue;
        }
        if (seen.has(path.toLowerCase())) {
          warn(s, '重复条目 · ' + path);
          continue;
        }
        seen.add(path.toLowerCase());
        try {
          const d = this.load(s, root, path);
          if (this.entries.length + d.lines.length > 39000) {
            warn(s, '超出索引条目预算 · ' + path);
            continue;
          }
          const page = /^# +(.+)/.exec(d.lines[0])?.[1] ?? f.title;
          const ids = ['tables/variant-format.md', 'tables/ship-format.md'].includes(path);
          this.add(
            d,
            1,
            'document',
            page,
            [f.title, path, path.split('/')[1]],
            ids ? 'ids' : undefined,
            6,
          );
          let symbols = 0;
          const table = path.startsWith('tables/'),
            mech = path === 'functions/mechanics.md';
          const isFunction = path.startsWith('functions/') && !mech;
          if (table) tables++;
          for (const [i, line] of d.lines.entries()) {
            if (!i || !line.trim()) continue;
            const symbol = /^- `([^`]+)`/.exec(line)?.[1];
            if (symbol && !table && !mech) {
              const alias: string[] = [];
              let topic: Topic | undefined;
              if (symbol === 'MutableShipStatsAPI.getTimeMult()')
                alias.push('舰船本地时间', '时流', '时间倍率', '船体时间');
              if (symbol === 'DamageListener.reportDamageApplied') topic = 'shield';
              if (symbol.endsWith('.processInputPreCoreControls')) topic = 'controls';
              if (symbol.startsWith('MutableShipStatsAPI.getTimeMult')) topic = 'time';
              if (symbol.includes('notifyAboutToTakeHullDamage')) topic = 'split';
              if (symbol.endsWith('.onFire')) topic = 'flux';
              this.add(d, i + 1, 'symbol', symbol, alias, topic, 0);
              symbols++;
            } else if (line.startsWith('|') && !line.startsWith('|---')) {
              const col = line.split('|')[1].replaceAll('`', '').trim();
              this.add(d, i + 1, 'row', page + ' · ' + col, [col], undefined, 1);
              if (mech && !['主题', '来源'].includes(col)) mechanics++;
            } else if (!line.startsWith('#')) {
              this.add(d, i + 1, 'row', page + ' · 说明', [], undefined, 1);
            }
          }
          if (isFunction) functions += symbols;
          if (path.startsWith('constants/')) constants += symbols;
          if (!table && !mech && f.count !== symbols) warn(s, '符号数与清单不符 · ' + path);
          this.audit.push({ path, linked: links.has(path), symbols, declared: f.count });
        } catch {
          warn(s, '无法安全读取 · ' + path);
        }
      }
      for (const link of links)
        if (!seen.has(link.toLowerCase())) warn(s, '首页链接未登记 · ' + link.slice(0, 180));
      for (const dir of ['functions', 'constants', 'tables']) {
        try {
          for (const name of readdirSync(safePath(root, dir))) {
            const path = dir + '/' + name;
            if (name.endsWith('.md') && !seen.has(path.toLowerCase())) warn(s, '未登记文档 · ' + path);
          }
        } catch {
          if (kb.files.some((f) => f.path.startsWith(dir + '/'))) warn(s, '无法列举 · ' + dir);
        }
      }
      s.stats = {
        manifest: digest(raw),
        declaredDocuments: kb.files.length,
        outsideHome: this.audit.filter((x) => !x.linked).length,
        functions,
        constants,
        symbols: functions + constants,
        tables,
        mechanics,
      };
      if (!this.audit.length) s.state = 'unavailable';
    } catch {
      s.state = 'unavailable';
      s.issues.push('旧库根目录、清单或格式不可用');
    }
  }
}
