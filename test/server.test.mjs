import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { runClient } from './client.mjs';
import { parseConfig } from '../dist/sources.js';
import { Queries } from '../dist/query.js';
import { Catalog } from '../dist/catalog.js';

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), '星域 MCP '));
  const put = (p, data) =>
    writeFileSync(join(dir, p), typeof data === 'string' ? data : JSON.stringify(data));
  mkdirSync(join(dir, '库', 'functions'), { recursive: true });
  const page = 'functions/events.md';
  const item = { path: page, title: '演示事件', count: 3 };
  const manifest = { schemaVersion: 1, index: 'index.md', gameVersion: 'demo', files: [item] };
  put('库/kb.json', manifest);
  put('库/index.md', '# 首页');
  const lines = [
    '# 事件示例',
    '- `Hook.alpha` — 第一个',
    '- `Hook.beta` — 第二个',
    '- `Hook.gamma` — 第三个',
  ];
  put('库/' + page, '\ufeff' + lines.join('\r\n'));
  put('演示.java', 'hidden top\nvisible 1\nanchor\nvisible 2\nhidden bottom');
  const reg = { topic: 'controls', path: '演示.java', title: '样例键盘', anchor: 'anchor', radius: 1 };
  const cfg = { legacyKnowledge: '库', projects: [{ key: 'example', root: '.', evidence: [reg] }] };
  const file = join(dir, '中文 配置.json');
  put('中文 配置.json', cfg);
  const queries = () => new Queries(new Catalog(parseConfig(file)));
  return { dir, put, page, item, manifest, cfg, file, reg, queries };
}

test('clean install · SDK discovery, demo, three topics, missing sources and invalid input', async () => {
  await runClient(undefined, async (call, c) => {
    assert.equal((await call('ss_status')).status, 'ok');
    assert.equal((await call('ss_status', { source: 'api' })).status, 'unavailable');
    assert.equal((await call('ss_api', { symbol: 'ShipAPI' })).status, 'unavailable');
    assert.equal((await call('ss_search', { query: 'none', source: 'legacy' })).status, 'unavailable');
    for (const query of [
      '护盾快满时怎样统计伤害',
      '如何按住护盾键，松手时释放',
      '舰体和武器槽位怎么对应',
    ]) {
      const r = await call('ss_search', { query });
      assert.equal(r.items[0].kind, 'topic');
      assert.match((await call('ss_evidence', { evidenceId: r.items[0].evidenceId })).excerpt, /^#/);
    }
    const r = await call('ss_search', { query: 'demo_dawn' });
    assert.match(
      (await call('ss_evidence', { evidenceId: r.items[0].evidenceId })).excerpt,
      /demo_lamp/,
    );
    assert.equal((await call('ss_search', { query: 'nonexistentXYZXYZ' })).status, 'not_found');
    assert.equal((await call('ss_evidence', { evidenceId: '../../private' })).status, 'not_found');
    const bad = await c.callTool({ name: 'ss_search', arguments: { query: 'x', limit: 21 } });
    assert.equal(bad.isError, true);
    assert.equal((await call('ss_status')).status, 'ok');
  });
});
test('UTF-8 BOM, CRLF, relative Chinese paths, bounded excerpts and stale evidence', async () => {
  const f = fixture();
  await runClient(f.file, async (call) => {
    const r = await call('ss_status');
    assert.equal(r.sources.find((s) => s.key === 'legacy').stats.symbols, 3);
    const query = { query: 'Hook.beta' };
    const item = (await call('ss_search', query)).items[0];
    assert.equal(item.line, 3);
    assert.match((await call('ss_evidence', { evidenceId: item.evidenceId })).excerpt, /第二个/);
    const p = (await call('ss_search', { query: 'anchor' })).items[0];
    const context = await call('ss_evidence', { evidenceId: p.evidenceId, contextLines: 19 });
    assert.equal(context.excerpt, 'visible 1\nanchor\nvisible 2');
    assert.equal(context.truncated, true);
    f.put('演示.java', 'secret new content');
    assert.equal((await call('ss_evidence', { evidenceId: p.evidenceId })).status, 'stale');
    unlinkSync(join(f.dir, '库', f.page));
    assert.equal((await call('ss_evidence', { evidenceId: item.evidenceId })).status, 'stale');
  });
});
test('page tokens bind to filters and snapshot, no duplicate items', () => {
  const f = fixture(),
    q = f.queries(),
    args = { query: 'Hook', limit: 1, kind: 'symbol' };
  const r = q.search(args);
  assert.ok(r.nextCursor);
  const all = [r.items[0]];
  let cursor = r.nextCursor;
  while (cursor) {
    const next = q.search({ ...args, cursor });
    all.push(...next.items);
    cursor = next.nextCursor;
  }
  assert.equal(new Set(all.map((x) => x.evidenceId)).size, 3);
  assert.equal(q.search({ ...args, source: 'legacy', cursor: r.nextCursor }).status, 'stale');
  f.put('库/' + f.page, '# 已更新');
  const q2 = f.queries();
  assert.equal(q2.search({ ...args, cursor: r.nextCursor }).status, 'stale');
  assert.equal(q2.evidence(all[0].evidenceId).status, 'stale');
  assert.equal(q2.status().status, 'partial');
});
test('reject traversal, absolute paths, duplicate files, missing entries and undeclared notes', () => {
  const f = fixture();
  f.put('库/functions/unlisted.md', 'private_sentinel');
  f.put('库/kb.json', {
    ...f.manifest,
    files: [
      f.item,
      f.item,
      ...['../演示.md', 'functions/../../演示.md', 'D:/escape.md', 'functions/unknown.md'].map(
        (path) => ({ ...f.item, path }),
      ),
    ],
  });
  f.put('演示.md', 'private_sentinel');
  f.cfg.projects[0].evidence = [
    { ...f.reg, path: '../演示.md' },
    { ...f.reg, anchor: 'visible' },
  ];
  f.put('中文 配置.json', f.cfg);
  const q = f.queries();
  assert.equal(q.status().status, 'partial');
  assert.equal(q.catalog.sources.find((x) => x.key === 'legacy').documents, 1);
  assert.equal(q.status('example').status, 'unavailable');
  assert.equal(q.search({ query: 'private_sentinel', limit: 5 }).items.length, 0);
  assert.ok(
    q.catalog.sources.find((x) => x.key === 'legacy').issues.some((i) => i.includes('未登记文档')),
  );
});
test('junctions cannot expose another root', () => {
  const f = fixture();
  mkdirSync(join(f.dir, 'other'));
  f.put('other/Example.java', 'anchor');
  symlinkSync(
    join(f.dir, 'other'),
    join(f.dir, '库', 'linked'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  f.cfg.projects[0].evidence = [{ ...f.reg, path: '库/linked/Example.java' }];
  f.put('中文 配置.json', f.cfg);
  assert.equal(f.queries().status('example').status, 'unavailable');
});
test('bad legacy manifest degrades without losing built-ins', () => {
  const f = fixture();
  f.put('库/kb.json', '{');
  const q = f.queries();
  assert.equal(q.status('legacy').status, 'unavailable');
  assert.equal(q.search({ query: 'demo_dawn', limit: 5 }).items[0].kind, 'demo');
});
test('bad config fails closed, without protocol noise', () => {
  const f = fixture();
  for (const projects of [[{ key: 'legacy', root: '.' }], [f.cfg.projects[0], f.cfg.projects[0]]]) {
    f.put('中文 配置.json', { projects });
    assert.throws(() => parseConfig(f.file));
  }
  const r = spawnSync(process.execPath, [resolve('dist/mcp/server.js'), '--config', f.file], {
    encoding: 'utf8',
  });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.ok(r.stderr.includes('启动失败'));
});
test('long text and large result sets respect business JSON budget', () => {
  const f = fixture();
  f.put(
    '库/' + f.page,
    '# 标题\n' +
      Array.from({ length: 30 }, (_, i) => '- `Sample.m' + i + '` ' + '例'.repeat(9000)).join('\n'),
  );
  const q = f.queries();
  const r = q.search({ query: 'Sample', limit: 20 });
  assert.ok(r.items.length && r.truncated && r.nextCursor);
  assert.ok(Buffer.byteLength(JSON.stringify(r)) <= 12288);
  const data = q.evidence(r.items[0].evidenceId, 19);
  assert.ok(data.truncated && Buffer.byteLength(JSON.stringify(data)) <= 12288);
});
test('oversized files are skipped with an explicit issue', () => {
  const f = fixture();
  f.put('库/' + f.page, '例'.repeat(360000));
  const s = f.queries().status('legacy');
  assert.equal(s.status, 'unavailable');
  assert.match(s.sources[0].issues[0], /无法安全读取/);
});
