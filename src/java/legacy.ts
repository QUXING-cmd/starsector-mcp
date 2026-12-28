import type { Catalog, Entry } from '../catalog.js';
import type { JavaIndex } from './index.js';

type Check = ReturnType<JavaIndex['locate']>;
export class LegacyChecks {
  private results = new Map<string, Check>();
  readonly exceptions: (Check & { symbol: string; path: string; line: number })[] = [];
  readonly summary = { state: 'building', checked: 0, matched: 0, exceptions: 0 };
  readonly ready: Promise<void>;
  constructor(java: JavaIndex, catalog: Catalog) {
    this.ready = java.ready.then(() => {
      if (java.status('api').state === 'unavailable') {
        this.summary.state = 'unavailable';
        return;
      }
      for (const e of catalog.entries) {
        if (e.kind !== 'symbol') continue;
        const ref = e.summary.match(/出处 `(starsector-core\/starfarer\.api\.zip![^`]+\.java):(\d+)`/);
        const result = ref
          ? java.locate(e.title, ref[1], Number(ref[2]))
          : { state: 'unresolved', note: '缺少可定位的 Java 出处。' };
        this.results.set(e.id, result);
        if (result.state === 'matched') this.summary.matched++;
        else this.exceptions.push({ ...result, symbol: e.title, path: e.doc.path, line: e.line });
      }
      this.summary.checked = this.results.size;
      this.summary.exceptions = this.exceptions.length;
      this.summary.state = this.results.size ? 'ready' : 'unavailable';
    });
  }
  get(e: Entry) {
    if (e.kind !== 'symbol') return;
    return (
      this.results.get(e.id) ?? { state: this.summary.state, note: '旧库条目尚未与 Java 声明核对。' }
    );
  }
}
