import { Cache, revision, exclusive } from './cache.js';
import type { Config } from './sources.js';
import { Catalog } from './catalog.js';
import { Queries } from './query.js';
import { JavaIndex } from './java/index.js';
import { LegacyChecks } from './java/legacy.js';
import { DataStore } from './data/store.js';
import { Objects } from './data/access.js';
import { References } from './data/refs.js';
import { Campaign } from './analysis/campaign.js';
export type Workspace = ReturnType<typeof workspace>;

export function workspace(cfg: Config, cache = new Cache(cfg)) {
  const catalog = new Catalog(cfg);
  const java = new JavaIndex(cfg, cache);
  const checks = new LegacyChecks(java, catalog);
  const q = new Queries(catalog, checks);
  const data = new DataStore(cfg, cache);
  const objects = new Objects(data);
  const refs = new References(data, java);
  const ready = Promise.all([checks.ready, data.ready]).then(() => cache.release());
  const valid = () =>
    !java.reports.some((r) => r.state !== 'ready') &&
    !data.reports.some((r) => r.failed || r.issues.length) &&
    !catalog.sources.some((s) => s.state !== 'ready' && s.issues[0] !== '未配置旧库');
  return {
    catalog,
    java,
    checks,
    q,
    data,
    objects,
    refs,
    ready,
    cache,
    valid,
    campaign: new Campaign(),
  };
}

export async function rebuild(cfg: Config, signal: AbortSignal, force = false) {
  return exclusive(cfg, async () => {
    signal.throwIfAborted();
    const cache = new Cache(cfg, true, force);
    const next = workspace(cfg, cache);
    await next.ready;
    signal.throwIfAborted();
    if (!next.valid()) throw Error('存在未完成的资料源，保留上次缓存。请执行 audit:kb 核查');
    await next.refs.audit();
    await cache.publish(signal);
    return cache.stats;
  });
}

export class Live {
  private active: ReturnType<typeof workspace>;
  private observed: string;
  private updating?: Promise<void>;
  private warning?: string;
  constructor(private cfg: Config) {
    this.active = workspace(cfg);
    this.observed = this.active.cache.revision;
  }
  status() {
    return { ...this.active.cache.stats, updating: !!this.updating, warning: this.warning };
  }
  async get() {
    if (this.cfg.cache === 'user-local' && !this.updating) {
      const now = revision(this.active.cache.file);
      if (this.observed !== now) {
        this.observed = now;
        this.updating = this.replace().finally(() => {
          this.updating = undefined;
        });
      }
    }
    await this.updating;
    return this.active;
  }
  private async replace() {
    try {
      const next = workspace(this.cfg);
      await next.ready;
      if (!next.valid() || next.cache.stats.state === 'corrupt' || !this.observed) throw Error();
      this.active = next;
      this.warning = undefined;
    } catch {
      this.warning = '新快照校验失败，沿用旧快照。请重新生成缓存。';
    }
  }
}
