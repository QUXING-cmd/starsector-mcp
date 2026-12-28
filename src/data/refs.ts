import { z } from 'zod';
import { digest } from '../sources.js';
import type { JavaIndex } from '../java/index.js';
import { type Kind, type Item, type Part, type Page, DataStore, csvField } from './store.js';
import { childPath, type Location } from './parse.js';
import { at, brief, current, pageInput, paginate } from './access.js';

export const refsInput = {
  recordId: z.string().min(1).max(128).describe('ss_object 或 ss_refs 返回的对象编号'),
  direction: z.enum(['out', 'in']),
  relation: z.string().min(1).max(64).optional(),
  depth: z.number().int().min(1).max(2).default(1),
  ...pageInput,
};
type Request = z.output<z.ZodObject<typeof refsInput>>;
export type NodeRef = {
  source: string;
  kind: string;
  id: string;
  recordId: string;
  type?: string;
  path?: string;
  line?: number;
  evidenceId?: string;
};
export type Link = {
  from: NodeRef;
  targets: NodeRef[];
  kind: Kind | 'java';
  id: string;
  relation: string;
  field: string;
  slot?: string;
  page: Page;
  loc: Location;
  state: string;
};
const scripts = [
  'everyFrameEffect',
  'beamEffect',
  'onHitEffect',
  'onFireEffect',
  'onExplosionEffect',
  'statsScript',
  'aiScript',
  'modPlugin',
];
const descKinds: Partial<Record<Kind, string>> = {
  ship: 'SHIP',
  skin: 'SHIP',
  weapon: 'WEAPON',
  system: 'SHIP_SYSTEM',
};

export class References {
  private out = new Map<string, Link[]>();
  private incoming = new Map<string, Link[]>();
  private nodes = new Map<string, NodeRef>();
  private used = new Map<string, Page[]>();
  private snapshot = '';
  private built?: Promise<void>;
  private counts: Record<string, number> = {};
  constructor(
    private store: DataStore,
    private java: JavaIndex,
  ) {}
  private async build() {
    await Promise.all([this.store.ready, this.java.ready]);
    this.snapshot = digest(this.store.snapshot + ':' + this.java.status().snapshot);
    for (const x of this.store.items) {
      this.nodes.set(x.recordId, brief(x));
      this.used.set(
        x.recordId,
        [x.spec?.page, x.csv?.page].filter((v): v is Page => !!v),
      );
    }
    for (const x of this.store.items) this.connect(x);
  }
  async audit() {
    await (this.built ??= this.build());
    return { snapshot: this.snapshot, states: this.counts };
  }
  async graph() {
    await this.audit();
    return {
      snapshot: this.snapshot,
      find: (id: string) => this.nodes.get(id),
      forward: (id: string): readonly Link[] => this.out.get(id) ?? [],
      reverse: (id: string): readonly Link[] => this.incoming.get(id) ?? [],
      pages: (id: string): readonly Page[] => this.used.get(id) ?? [],
    };
  }
  private javaTargets(symbol: string, key: string) {
    return this.java.classes(symbol, key, false, this.store.providers(key)).map((hit) => {
      const target = {
        ...hit,
        kind: 'java',
        id: symbol,
        recordId: 'class:' + digest(this.snapshot + hit.evidenceId),
      };
      this.nodes.set(target.recordId, target);
      return target;
    });
  }
  private add(
    x: Item,
    part: Part,
    loc: Location,
    field: string,
    relation: string,
    kind: Link['kind'],
    id: unknown,
    slot?: string,
    type?: string,
  ) {
    if (typeof id !== 'string' || !id.trim() || id.length > 256) return;
    const local = (t: Kind) =>
      this.store
        .find(t, id)
        .filter(
          (v) =>
            (v.source === x.source ||
              v.source === 'game' ||
              this.store.providers(x.source).has(v.source)) &&
            (!type || v.type === type),
        );
    const targets: NodeRef[] =
      kind === 'java'
        ? this.javaTargets(id, x.source)
        : (kind === 'ship' ? [...local('ship'), ...local('skin')] : local(kind)).map(brief);
    const dynamic = /[$%{}]/.test(id) && !targets.length;
    const missingScope =
      x.source !== 'game' &&
      !this.store.reports.some((s) => s.key === 'game' && s.state !== 'unavailable');
    const state =
      targets.length > 1
        ? 'ambiguous'
        : targets.length === 1
          ? this.store.providers(x.source).has(targets[0].source)
            ? 'dependency_candidate'
            : kind === 'java'
              ? 'class_candidate'
              : 'resolved'
          : dynamic
            ? 'dynamic_unknown'
            : kind === 'java'
              ? 'class_unverified'
              : missingScope
                ? 'dependency_unknown'
                : 'unresolved';
    const edge = {
      from: brief(x),
      targets,
      kind,
      id,
      relation,
      field,
      slot,
      page: part.page,
      loc,
      state,
    };
    this.counts[state] = (this.counts[state] ?? 0) + 1;
    const append = (map: Map<string, Link[]>, key: string) => {
      const list = map.get(key);
      if (list) list.push(edge);
      else map.set(key, [edge]);
    };
    append(this.out, x.recordId);
    for (const target of targets) append(this.incoming, target.recordId);
  }
  private connect(x: Item) {
    const spec = x.spec?.spec;
    const v = spec?.values ?? {};
    const ref = (
      path: string,
      relation: string,
      kind: Link['kind'],
      id: unknown = v[path],
      slot?: string,
      type?: string,
    ) => {
      const loc = spec?.locations.get(path);
      if (loc) this.add(x, x.spec!, loc, path, relation, kind, id, slot, type);
    };
    const csv = (name: string, relation: string, kind: Link['kind']) => {
      const c = csvField(x.csv, name);
      if (c) this.add(x, x.csv!, c.loc, 'csv.' + name, relation, kind, c.value);
    };
    const slots = (obj: unknown, path: string, relation: string, kind: Kind) => {
      if (obj && typeof obj === 'object' && !Array.isArray(obj))
        for (const [slot, id] of Object.entries(obj)) {
          ref(childPath(path, slot), relation, kind, id, slot);
        }
    };
    if (x.kind === 'variant') {
      ref('hullId', 'hull', 'ship');
      if (Array.isArray(v.weaponGroups))
        v.weaponGroups.forEach((g, i) =>
          slots(g?.weapons, 'weaponGroups[' + i + '].weapons', 'weapon', 'weapon'),
        );
      if (Array.isArray(v.modules))
        v.modules.forEach((m, i) => slots(m, 'modules[' + i + ']', 'module', 'variant'));
      else slots(v.modules, 'modules', 'module', 'variant');
    }
    if (x.kind === 'skin') {
      ref('baseHullId', 'baseHull', 'ship');
      ref('systemId', 'system', 'system');
    }
    if (x.kind === 'ship' || x.kind === 'skin') {
      slots(v.builtInWeapons, 'builtInWeapons', 'builtInWeapon', 'weapon');
      csv('system id', 'system', 'system');
      csv('defense id', 'defense', 'system');
      csv('codex variant id', 'codexVariant', 'variant');
    }
    for (const key of ['hullMods', 'builtInMods', 'permaMods', 'sMods']) {
      const ids = v[key];
      if (Array.isArray(ids))
        ids.forEach((id, i) => ref(key + '[' + i + ']', 'hullmod', 'hullmod', id));
    }
    ref('projectileSpecId', 'projectile', 'projectile');
    ref('payloadWeaponId', 'payload', 'weapon');
    ref('weaponDataId', 'systemWeapon', 'weapon');
    ref('droneVariant', 'drone', 'variant');
    for (const key of scripts) ref(key, 'script', 'java');
    if (x.kind !== 'rule') csv('script', 'script', 'java');
    if (x.kind === 'mod' && Array.isArray(v.dependencies)) {
      v.dependencies.forEach((dep, i) => {
        const key = 'dependencies[' + i + ']';
        if (typeof dep === 'string') ref(key, 'dependency', 'mod', dep);
        else if (typeof dep?.id === 'string') ref(key + '.id', 'dependency', 'mod', dep.id);
      });
    }
    if (['mission', 'barEvent', 'industry', 'specialItem', 'ability'].includes(x.kind))
      csv('plugin', 'script', 'java');
    if (x.kind === 'ability') csv('ai', 'script', 'java');
    if (x.kind === 'industry') {
      csv('upgrade', 'upgrade', 'industry');
      csv('downgrade', 'downgrade', 'industry');
    }
    if (x.kind === 'submarket') csv('faction', 'faction', 'faction');
    if (x.kind === 'aptitude') csv('effect_skill_id', 'skill', 'skill');
    if (x.kind === 'skill') {
      ref('governingAptitude', 'aptitude', 'aptitude');
      if (Array.isArray(v.effectGroups))
        v.effectGroups.forEach((group, i) => {
          if (Array.isArray(group?.effects))
            group.effects.forEach((effect: { script?: unknown }, j: number) =>
              ref(
                'effectGroups[' + i + '].effects[' + j + '].script',
                'script',
                'java',
                effect?.script,
              ),
            );
        });
    }
    const type = descKinds[x.kind];
    if (type) {
      if (v.descriptionId)
        ref('descriptionId', 'description', 'description', v.descriptionId, undefined, type);
      else {
        // Join by both keys. Never associate other descriptions solely because their id matches.
        for (const desc of this.store.find('description', x.id)) {
          if (desc.type !== type || desc.source !== x.source) continue;
          const part = desc.csv!;
          this.add(
            x,
            part,
            part.loc,
            'csv.id + csv.type',
            'description',
            'description',
            x.id,
            undefined,
            type,
          );
          break;
        }
      }
    }
  }
  async refs(q: Request) {
    await (this.built ??= this.build());
    const id = q.recordId;
    const snapshot = this.snapshot;
    if (!this.nodes.has(id))
      return { status: /^(obj|class):/.test(id) ? 'stale' : 'not_found', snapshot, items: [] };
    const adjacency = q.direction === 'out' ? this.out : this.incoming;
    const visited = new Set<string>([id]),
      edges = new Set<Link>(),
      pages = new Set<Page>(this.used.get(id));
    const queue = [{ id, depth: 1 }];
    const rows: { link: Link; hop: number }[] = [];
    let capped = false;
    outer: for (const step of queue) {
      for (const link of adjacency.get(step.id) ?? []) {
        if (edges.has(link) || (q.relation && link.relation !== q.relation)) continue;
        if (edges.size >= 500) {
          capped = true;
          break outer;
        }
        edges.add(link);
        rows.push({ link, hop: step.depth });
        pages.add(link.page);
        for (const n of [link.from, ...link.targets]) {
          for (const page of this.used.get(n.recordId) ?? []) pages.add(page);
        }
        if (step.depth >= q.depth || link.targets.length !== 1) continue;
        const next = q.direction === 'out' ? link.targets[0] : link.from;
        if (!visited.has(next.recordId)) {
          queue.push({ id: next.recordId, depth: step.depth + 1 });
          visited.add(next.recordId);
        }
      }
    }
    for (const page of pages)
      if (!current(page)) return { status: 'stale', snapshot, reason: '引用文件已变更，请重启。' };
    const warnings: string[] = [];
    if (capped) warnings.push('达到 500 条边的限制，请用 relation 缩小范围。');
    if (rows.some((x) => x.link.state === 'ambiguous'))
      warnings.push('存在多个候选，不跨歧义目标继续展开。');
    if (rows.some((x) => !x.link.targets.length))
      warnings.push('当前来源内没有唯一可查的目标，可能缺依赖、源码或运行时数据。');
    const status =
      capped || rows.some((r) => r.link.state === 'ambiguous' || !r.link.targets.length)
        ? 'partial'
        : 'ok';
    return paginate(
      snapshot,
      q,
      rows,
      ({ link: l, hop }) => ({
        hop,
        from: l.from,
        relation: l.relation,
        slot: l.slot,
        field: l.field,
        state: l.state,
        requested: { kind: l.kind, id: l.id },
        target: l.targets.length === 1 ? l.targets[0] : undefined,
        candidates: l.targets.length > 1 ? l.targets.slice(0, 6) : undefined,
        candidateCount: l.targets.length,
        evidence: { source: l.page.source, ...at(l.page, l.loc, this.store.snapshot) },
      }),
      status,
      warnings,
      { edgeLimitReached: capped },
    );
  }
}
