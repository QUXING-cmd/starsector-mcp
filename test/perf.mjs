import { runClient } from './client.mjs';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseConfig } from '../dist/sources.js';
import { rebuild } from '../dist/workspace.js';
import assert from 'node:assert/strict';

const local = process.argv[2] ?? 'config.local.json';
const cfg = parseConfig(local);
mkdirSync('.local', { recursive: true });
const runs = [];
const warmPath = resolve('.local/perf.local.json');
async function measure(file, kind) {
  const start = performance.now();
  await runClient(file, async (call) => {
    const first = await call('ss_status');
    const statusMs = performance.now() - start;
    const gun = await call('ss_object', {
      kind: 'weapon',
      id: 'empyrean_aggregate',
      source: 'empyrean',
    });
    assert.equal(gun.status, 'ok');
    const ref = { direction: 'in', recordId: gun.items[0].recordId };
    const links = await call('ss_refs', ref);
    assert.equal(links.total, 6);
    const fullMs = performance.now() - start;
    const calls = [
      ['ss_search', { query: '如何处理弹弓蓄力' }],
      ['ss_api', { symbol: 'getTimeMult' }],
      ['ss_object', { kind: 'ship', id: 'onslaught' }],
      ['ss_refs', ref],
      ['ss_evidence', { evidenceId: links.items[0].evidence.evidenceId }],
    ];
    const times = [];
    for (let i = 0; i < 100; i++) {
      const t = performance.now();
      await call(...calls[i % calls.length]);
      times.push(performance.now() - t);
    }
    const { peakRssKiB, cache } = await call('ss_status');
    times.sort((a, b) => a - b);
    const run = {
      kind,
      statusMs,
      fullMs,
      peakRssKiB,
      cache,
      p50: times[49],
      p95: times[94],
      max: times.at(-1),
      times,
      snapshot: first.snapshot,
    };
    runs.push(run);
    console.log(
      kind,
      Math.round(statusMs),
      Math.round(fullMs),
      peakRssKiB,
      cache.bytes,
      cache.hits,
      run.p50.toFixed(2),
      run.p95.toFixed(2),
      run.max.toFixed(2),
    );
  });
}
for (let i = 0; i < 3; i++) await measure(local, 'cold');
writeFileSync(warmPath, JSON.stringify({ ...cfg, cache: 'user-local' }));
process.env.LOCALAPPDATA = resolve('.local/perf-cache');
await rebuild(parseConfig(warmPath), new AbortController().signal, true);
await measure(warmPath, 'disk');
writeFileSync('.local/perf.json', JSON.stringify(runs, null, 2));
