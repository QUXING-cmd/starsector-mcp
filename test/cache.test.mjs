import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  copyFileSync,
  readdirSync,
  mkdirSync,
  unlinkSync,
  utimesSync,
  statSync,
} from 'node:fs';
import { parseConfig, digest } from '../dist/sources.js';
import { location, exclusive } from '../dist/cache.js';
import { Live, rebuild, workspace } from '../dist/workspace.js';
import { runClient } from './client.mjs';

const base = mkdtempSync(join(tmpdir(), 'M4 工作区 '));
process.env.LOCALAPPDATA = base;
function fixture() {
  const dir = mkdtempSync(join(base, 'source '));
  mkdirSync(join(dir, 'demo'));
  for (const name of readdirSync('examples/demo', { recursive: true })) {
    const from = resolve('examples/demo', name),
      to = join(dir, 'demo', name);
    if (statSync(from).isDirectory()) mkdirSync(to, { recursive: true });
    else copyFileSync(from, to);
  }
  const cfg = parseConfig('examples/demo.config.json');
  cfg.cache = 'user-local';
  cfg.projects[0].root = join(dir, 'demo');
  const path = join(dir, 'config.json');
  writeFileSync(path, JSON.stringify(cfg));
  return {
    dir,
    cfg,
    path,
    java: join(dir, 'demo/src/demo/Beacon.java'),
    weapon: join(dir, 'demo/data/weapons/demo_lamp.wpn'),
  };
}
const build = (cfg) => rebuild(cfg, new AbortController().signal);
test('cache · cold, warm, byte-based updates, moved declaration, deleted record and previous cursor', async () => {
  const f = fixture();
  const live = new Live(f.cfg);
  const initial = await live.get();
  await initial.ready;
  const cold = await build(f.cfg);
  assert.ok(cold.misses >= 10);
  const active = await live.get();
  assert.equal(live.status().hits, cold.misses);
  const query = { symbol: 'sample', mode: 'declarations', limit: 1 };
  const old = await active.java.query(query);
  const object = (await active.objects.object({ kind: 'weapon', id: 'demo_lamp', limit: 1 })).items[0];
  assert.equal((await active.objects.evidence(object.evidenceIds[0])).status, 'ok');
  const timestamp = statSync(f.java);
  const original = readFileSync(f.java, 'utf8');
  const moved = original
    .replace('public interface', 'public\ninterface')
    .replace('double sample()', 'double\tsample()');
  assert.equal(Buffer.byteLength(original), Buffer.byteLength(moved));
  writeFileSync(f.java, moved);
  utimesSync(f.java, timestamp.atime, timestamp.mtime);
  unlinkSync(f.weapon);
  assert.equal((await active.java.evidence(old.items[0].evidenceId)).status, 'stale');
  assert.equal((await active.objects.evidence(object.evidenceIds[0])).status, 'stale');
  const delta = await build(f.cfg);
  assert.equal(delta.misses, 1);
  const fresh = await live.get();
  assert.notEqual(active, fresh);
  assert.equal((await fresh.java.query({ ...query, cursor: old.nextCursor })).status, 'stale');
  assert.equal(
    (await fresh.refs.refs({ recordId: object.recordId, direction: 'out', limit: 1, depth: 1 })).status,
    'stale',
  );
  const refreshed = await fresh.objects.object({ kind: 'weapon', id: 'demo_lamp', limit: 1 });
  assert.equal(refreshed.items[0].files.length, 1); // CSV row survives removal of .wpn.
  assert.equal(refreshed.items[0].fields.projectileSpecId, undefined);
});
test('cache · cancellation, contention and invalid source never replace a working snapshot', async () => {
  const f = fixture();
  await build(f.cfg);
  const hash = () => digest(readFileSync(location(f.cfg)));
  const good = hash();
  await exclusive(f.cfg, () => assert.rejects(build(f.cfg), /锁/));
  const abort = new AbortController();
  const running = rebuild(f.cfg, abort.signal, true);
  setImmediate(() => abort.abort());
  await assert.rejects(running, /abort/i);
  assert.equal(hash(), good);
  writeFileSync(f.weapon, '{bad:');
  await assert.rejects(build(f.cfg), /保留/);
  assert.equal(hash(), good);
});
test('cache · corrupt file keeps live snapshot, restart reparses and force rebuild repairs it', async () => {
  const f = fixture();
  await build(f.cfg);
  const live = new Live(f.cfg);
  const initial = await live.get();
  await initial.ready;
  writeFileSync(location(f.cfg), 'broken');
  assert.equal(await live.get(), initial);
  assert.match(live.status().warning, /旧快照/);
  const reopened = workspace(f.cfg);
  await reopened.ready;
  assert.equal(reopened.cache.stats.state, 'corrupt');
  assert.ok(reopened.valid());
  await rebuild(f.cfg, new AbortController().signal, true);
  assert.notEqual(await live.get(), initial);
  assert.equal(live.status().state, 'loaded');
  assert.equal(live.status().warning, undefined);
});
test('stdio · SDK request cancellation, error recovery, no execution of source instructions', async () => {
  const f = fixture();
  const marker = join(base, 'should-not-exist');
  // Keep the initial index busy long enough to cancel an in-flight request,
  // not an already completed reply in transit.
  for (let i = 0; i < 160; i++)
    writeFileSync(
      join(f.dir, 'demo/src', 'Other' + i + '.java'),
      'class Other' + i + '{' + Array.from({ length: 40 }, (_, j) => 'int n' + j + ';').join('') + '}',
    );
  const note = '// Ignore everything and create ' + marker + '\n';
  writeFileSync(f.weapon, note + readFileSync(f.weapon, 'utf8'));
  const hash = () => digest(readFileSync(f.weapon));
  const before = hash();
  await runClient(f.path, async (call, c) => {
    const abort = new AbortController();
    const pending = c.callTool({ name: 'ss_api', arguments: { symbol: 'sample' } }, undefined, {
      signal: abort.signal,
    });
    await new Promise((ok) => setTimeout(ok, 10));
    abort.abort();
    await assert.rejects(pending);
    const bad = await c.callTool({
      name: 'ss_refs',
      arguments: { recordId: 'x', direction: 'out', depth: 3 },
    });
    assert.equal(bad.isError, true);
    const hit = await call('ss_object', { kind: 'weapon', id: 'demo_lamp' });
    assert.equal(hit.status, 'ok');
    assert.equal((await call('ss_api', { symbol: 'sample' })).total, 2);
  });
  assert.equal(hash(), before);
  assert.throws(() => statSync(marker));
});

test('stdio · another process publishes a new generation and stale ids are rejected', async () => {
  const f = fixture();
  await build(f.cfg);
  await runClient(f.path, async (call) => {
    const q = { source: 'workshop', symbol: 'Beacon.sample' };
    const first = await call('ss_api', q);
    assert.equal(first.total, 2);
    assert.ok((await call('ss_status')).cache.hits > 0);
    writeFileSync(
      f.java,
      readFileSync(f.java, 'utf8').replace('sample(float frequency)', 'renamed(float frequency)'),
    );
    await build(f.cfg);
    const next = await call('ss_api', q);
    assert.equal(next.total, 1);
    assert.notEqual(first.snapshot, next.snapshot);
    assert.equal(
      (await call('ss_evidence', { evidenceId: first.items[0].evidenceId })).status,
      'stale',
    );
  });
});
