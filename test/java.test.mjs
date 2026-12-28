import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, symlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runClient } from './client.mjs';
import { apiZip } from '../dist/java/inputs.js';
import { JavaIndex } from '../dist/java/index.js';
import { parseConfig } from '../dist/sources.js';
import { Catalog } from '../dist/catalog.js';
import { LegacyChecks } from '../dist/java/legacy.js';
import { setup, zip, example } from './java-fixture.mjs';

test('Java · nested generics, annotations, declaration types, documentation and locations', async () => {
  const f = setup();
  await runClient(f.config, async (call) => {
    const lookup = (symbol, more = {}) => call('ss_api', { symbol, ...more });
    assert.equal((await lookup('Engine')).total, 1);
    const cls = (await lookup('demo.Engine')).items[0];
    assert.equal(cls.kind, 'class');
    assert.deepEqual(cls.extends, ['Base<T>']);
    assert.deepEqual(cls.implements, ['Tick', 'Link']);
    assert.match(cls.comment, /引擎 🎆/);
    assert.equal(cls.typeParameters, '<T extends List<String>>');
    assert.equal((await lookup('Engine.Engine')).items[0].signature, 'Engine(String...)');
    assert.equal((await lookup('Engine.KEY')).items[0].fieldType, 'String');
    assert.equal((await lookup('Engine.Flag.BETA')).items[0].kind, 'enum_constant');
    assert.equal((await lookup('Marker.key')).items[0].returnType, 'String');
    assert.equal((await lookup('ghost')).status, 'not_found');
    const r = await lookup('getTimeMult');
    assert.equal(r.status, 'ambiguous');
    assert.equal(r.total, 2);
    const m = r.items[0];
    assert.equal(m.line, 10);
    assert.equal(m.returnType, 'List<R[]>');
    assert.equal(m.comment, '获取倍率。');
    assert.equal(m.typeParameters, '<R extends Number>');
    assert.deepEqual(m.parameters, [
      { name: 'table', type: 'Map<String, List<? extends R>>' },
      { name: 'ids', type: 'int[]' },
      { name: 'rest', type: 'R...' },
    ]);
    assert.equal((await lookup('Engine#getTimeMult', { signature: m.signature })).total, 1);
    assert.equal((await lookup('Engine.getTimeMult()')).items[0].returnType, 'long');
    assert.match(
      (await call('ss_evidence', { evidenceId: m.evidenceId, contextLines: 0 })).excerpt,
      /^  public <R/,
    );
    assert.equal((await lookup('Engine.Nested', { mode: 'members' })).total, 2);
    assert.deepEqual((await lookup('Nested')).items[0].extends, ['Tick', 'Link']);
    assert.equal(
      (await lookup('demo.Engine.Nested.emit', { signature: '(String,float)' })).status,
      'ok',
    );
    assert.equal((await lookup('emit(int)')).status, 'not_found');
    assert.equal((await lookup('emit(int)', { mode: 'usages' })).status, 'invalid');
  });
});

test('Java · invocation candidates, scoped sources and stale excerpts', async () => {
  const f = setup();
  await runClient(f.config, async (call) => {
    const lookup = (source) => call('ss_api', { symbol: 'emit', mode: 'usages', source });
    const r = await lookup('api');
    assert.equal(r.total, 1);
    assert.equal(r.items[0].arity, 2);
    assert.equal(r.items[0].kind, 'candidate');
    assert.match(r.warnings[0], /同名|方法名/);
    const project = await lookup('alpha');
    assert.equal(project.total, 1);
    assert.equal(project.items[0].arity, 1);
    assert.equal((await lookup('absent')).status, 'unavailable');
    assert.equal((await call('ss_status', { source: 'api' })).java.state, 'ready');
    writeFileSync(f.project, 'class New {}');
    assert.equal(
      (await call('ss_evidence', { evidenceId: project.items[0].evidenceId })).status,
      'stale',
    );
    writeFileSync(f.archive, zip([]));
    assert.equal((await call('ss_evidence', { evidenceId: r.items[0].evidenceId })).status, 'stale');
  });
});

test('Java · collisions across sources, stable paging and snapshot invalidation', async () => {
  const f = setup();
  writeFileSync(f.project, example.content);
  const run = async () => {
    const j = new JavaIndex(parseConfig(f.config));
    await j.ready;
    return j;
  };
  const j = await run();
  const args = { symbol: 'demo.Engine.Nested.emit', mode: 'declarations', limit: 1 };
  const first = await j.query(args);
  assert.equal(first.status, 'ambiguous');
  assert.equal(first.total, 4);
  const second = await j.query({ ...args, cursor: first.nextCursor });
  assert.notEqual(second.items[0].evidenceId, first.items[0].evidenceId);
  assert.equal((await j.query({ ...args, source: 'api', cursor: first.nextCursor })).status, 'stale');
  assert.equal((await j.query({ ...args, source: 'alpha', signature: '(String)' })).total, 1);
  writeFileSync(f.project, 'package newer; class Ship {}');
  const newer = await run();
  assert.equal((await newer.query({ ...args, cursor: first.nextCursor })).status, 'stale');
  assert.equal((await newer.evidence(first.items[0].evidenceId)).status, 'stale');
});

test('Java · invalid syntax and CRC reports, fallback encoding, healthy files still usable', async () => {
  const f = setup([
    example,
    { path: 'Demo.java', content: 'class Demo { void oops( { }' },
    {
      path: 'Old.java',
      content: Buffer.from('/** ' + String.fromCharCode(0x92) + ' */ interface Old {}', 'latin1'),
      stored: true,
    },
    { path: 'Bad.java', content: 'class Bad {}', crc: 1 },
    { path: 'FalseSize.java', content: 'class Nope {}', size: 1 },
  ]);
  const j = new JavaIndex(parseConfig(f.config));
  await j.ready;
  const r = j.reports.find((x) => x.key === 'api');
  assert.equal(r.state, 'partial');
  assert.equal(r.discovered, 5);
  assert.equal(r.partial, 1);
  assert.equal(r.failed, 2);
  assert.equal(r.parsed, 2);
  assert.equal(r.fallback.length, 1);
  const old = await j.query({ symbol: 'Old', mode: 'declarations', limit: 5 });
  assert.equal(old.status, 'partial');
  assert.equal(old.items[0].comment, '’');
  assert.equal((await j.query({ symbol: 'Bad', mode: 'declarations', limit: 5 })).total, 0);
});

test('Java · reject unsafe ZIP paths, duplicate aliases, invalid members and expansion limits', async () => {
  const f = setup();
  for (const entries of [
    [{ path: '../escape.java' }],
    [{ path: '/tmp/bad.java' }],
    [{ path: 'C:/bad.java' }],
    [{ path: 'a\\b.java' }],
    [example, example],
    [example, { path: 'DEMO/Engine.java' }],
    [{ path: 'Huge.java', size: 1048577 }],
    Array.from({ length: 41 }, (_, i) => ({ path: i + '.java', size: 1048576 })),
    Array.from({ length: 8193 }, (_, i) => ({ path: i + '.java' })),
  ]) {
    writeFileSync(f.archive, zip(entries));
    await assert.rejects(apiZip(f.dir));
  }
  writeFileSync(f.archive, Buffer.from('broken'));
  const j = new JavaIndex(parseConfig(f.config));
  await j.ready;
  assert.equal(j.status('api').state, 'unavailable');
  assert.equal(j.status('alpha').state, 'ready');
});

test('Java · project roots are opt-in, nested junctions and duplicate roots are isolated', async () => {
  const f = setup();
  mkdirSync(join(f.dir, 'private'));
  writeFileSync(join(f.dir, 'private', 'Hidden.java'), 'class Hidden {}');
  symlinkSync(
    join(f.dir, 'private'),
    join(f.dir, 'mod', 'src', 'jump'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const cfg = parseConfig(f.config);
  cfg.projects[0].javaRoots.push('src', '../private');
  const j = new JavaIndex(cfg);
  await j.ready;
  assert.equal(j.status('alpha').state, 'partial');
  assert.equal(j.reports[0].discovered, 1);
  assert.equal((await j.query({ symbol: 'Hidden', mode: 'declarations', limit: 5 })).total, 0);
  cfg.projects[0].javaRoots = [];
  const j2 = new JavaIndex(cfg);
  await j2.ready;
  assert.equal(j2.status('alpha').state, 'unavailable');
});

test('Java · compare legacy references with declarations, comments and invocation lines', async () => {
  const f = setup([
    {
      path: 'Test.java',
      content: 'class Test {\n// int old();\nvoid use(){ ping(); }\nvoid ping(){}\n}',
    },
  ]);
  mkdirSync(join(f.dir, 'functions'));
  writeFileSync(
    join(f.dir, 'kb.json'),
    JSON.stringify({
      schemaVersion: 1,
      gameVersion: 'test',
      index: 'index.md',
      files: [{ path: 'functions/test.md', title: 'Test', count: 3 }],
    }),
  );
  writeFileSync(join(f.dir, 'index.md'), '[Test](functions/test.md)');
  writeFileSync(
    join(f.dir, 'functions', 'test.md'),
    [
      '# 演示',
      ...['old', 'ping', 'ping'].map(
        (name, i) =>
          '- `Test.' + name + '` 出处 `starsector-core/starfarer.api.zip!Test.java:' + (2 + i) + '`',
      ),
    ].join('\n'),
  );
  const cfg = parseConfig(f.config);
  cfg.legacyKnowledge = f.dir;
  const cat = new Catalog(cfg),
    j = new JavaIndex(cfg);
  const checks = new LegacyChecks(j, cat);
  await checks.ready;
  assert.deepEqual(checks.summary, { state: 'ready', checked: 3, matched: 1, exceptions: 2 });
  assert.deepEqual(
    checks.exceptions.map((x) => x.state),
    ['commented', 'unmatched'],
  );
  const proof = await j.evidence(checks.exceptions[1].evidenceId, 0);
  assert.equal(proof.line, 4);
  assert.match(proof.excerpt, /void ping/);
});
