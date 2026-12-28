import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseConfig } from '../dist/sources.js';
import { DataStore } from '../dist/data/store.js';
import { Objects } from '../dist/data/access.js';
import { JavaIndex } from '../dist/java/index.js';
import { References } from '../dist/data/refs.js';
import { parseCsv, parseSpec } from '../dist/data/parse.js';
import { runClient } from './client.mjs';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'M3 星域 '));
  const write = (file, body) => {
    const dest = join(root, file);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, typeof body === 'string' ? body : JSON.stringify(body));
    return dest;
  };
  const config = write('config.json', {
    projects: [
      { root: 'a', key: 'alpha', data: true },
      { root: 'b', key: 'beta', data: true },
    ],
  });
  for (const folder of ['a', 'b']) {
    write(folder + '/mod_info.json', {
      id: 'same',
      version: { major: 1, minor: 1 },
      name: 'Mod ' + folder,
    });
    write(folder + '/data/hulls/ship.ship', {
      hullId: 'demo',
      builtInMods: ['armor'],
      builtInWeapons: { L: 'pulse', R: 'pulse' },
    });
    write(folder + '/data/variants/main.variant', {
      variantId: 'main',
      hullId: 'demo',
      weaponGroups: [{ weapons: { L: 'pulse', R: 'pulse' } }],
    });
    write(folder + '/data/weapons/pulse.wpn', { id: 'pulse', projectileSpecId: 'beam', size: folder });
    write(folder + '/data/weapons/proj/beam.proj', { id: 'beam', payloadWeaponId: 'pulse' });
  }
  const load = async () => {
    const cfg = parseConfig(config),
      store = new DataStore(cfg);
    const objects = new Objects(store),
      graph = new References(store, new JavaIndex(cfg));
    await store.ready;
    return {
      store,
      objects,
      graph,
      one: (kind, id, extra = {}) => objects.object({ kind, id, source: 'alpha', limit: 20, ...extra }),
      refs: (record, options = {}) =>
        graph.refs({ recordId: record.recordId, direction: 'out', limit: 20, depth: 1, ...options }),
    };
  };
  return { root, write, config, load };
}

test('data · loose values, escapes, duplicate keys, arbitrary code rejected', () => {
  const r = parseSpec(
    '\ufeff{\n id: "demo", # hello\n list:[-1.5f,.8,ENERGY,true,null,], /* one\n two */ tag:"x#//", tag:"fine", "__proto__":42; } ,',
  );
  assert.equal(r.values.id, 'demo');
  assert.deepEqual(r.values.list, [-1.5, 0.8, 'ENERGY', true, null]);
  assert.equal(r.values.tag, 'fine');
  assert.equal(r.values.__proto__, 42);
  assert.equal(r.locations.get('tag').line, 4);
  assert.equal(r.comments.length, 2);
  assert.equal(r.warnings.length, 1);
  for (const bad of ['{x:call()}', '{x:1', '{};action()', '{"a":/*', '{"x":1, "b":"x}', '[1,2]'])
    assert.throws(() => parseSpec(bad));
});

test('data · CSV quotes, physical lines, blank and duplicate columns, missing vs empty vs zero', async () => {
  const f = fixture();
  const csv =
    '\ufeff,name,id,range,range,notes,\r\n,脉冲,pulse,0,2,"one,\r\n""two""",\r\n,next,next_id,';
  const rows = parseCsv(csv);
  assert.equal(rows[1].cells[5], 'one,\n"two"');
  assert.equal(rows[2].line, 4);
  assert.throws(() => parseCsv('id,x\nfoo,"open'));
  f.write('a/data/weapons/weapon_data.csv', csv);
  const { one, objects } = await f.load();
  const x = (
    await one('weapon', 'pulse', {
      fields: ['size', 'csv.#1', 'csv.#4', 'csv.#5', 'range', 'notes', 'csv.#7'],
      columns: true,
    })
  ).items[0];
  assert.deepEqual(x.columns, ['', 'name', 'id', 'range', 'range', 'notes', '']);
  assert.equal(x.fields['csv.#1'], '');
  assert.equal(x.fields['csv.#7'], '');
  assert.equal(x.fields['csv.#4'], '0');
  assert.equal(x.fields['csv.#5'], '2');
  assert.equal(x.fields.size, 'a');
  assert.ok(x.warnings.length);
  assert.deepEqual([x.origins.notes.line, x.origins.notes.end], [2, 3]);
  assert.match((await objects.evidence(x.origins.notes.evidenceId, 0)).excerpt, /two/);
  const y = (await one('weapon', 'next_id', { fields: ['csv.#4', 'csv.#5'] })).items[0];
  assert.equal(y.fields['csv.#4'], '');
  assert.deepEqual(y.missing, ['csv.#5']);
});

test('data · same ID/version stays isolated, slots remain separate, payload loop terminates', async () => {
  const f = fixture();
  const { one, refs } = await f.load();
  for (const [kind, id] of [
    ['mod', 'same'],
    ['ship', 'demo'],
    ['weapon', 'pulse'],
    ['variant', 'main'],
  ]) {
    const all = await one(kind, id, { source: undefined });
    assert.equal(all.status, 'ambiguous');
    assert.deepEqual(
      all.items.map((i) => i.source),
      ['alpha', 'beta'],
    );
  }
  const variant = (await one('variant', 'main', { fields: ['weaponGroups[0].weapons.R'] })).items[0];
  assert.equal(variant.fields['weaponGroups[0].weapons.R'], 'pulse');
  const out = await refs(variant, { depth: 2 });
  assert.equal(out.items.filter((e) => e.relation === 'weapon').length, 2);
  assert.equal(out.items.filter((e) => e.relation === 'projectile').length, 1);
  assert.ok(
    out.items.every((e) => e.from.source === 'alpha' && (!e.target || e.target.source === 'alpha')),
  );
  const w = (await one('weapon', 'pulse')).items[0];
  const reverse = await refs(w, { direction: 'in', relation: 'weapon' });
  assert.deepEqual(
    reverse.items.map((e) => e.slot),
    ['L', 'R'],
  );
  assert.equal((await refs(w, { depth: 2 })).total, 2);
  const first = await refs(variant, { limit: 1 });
  const second = await refs(variant, { limit: 1, cursor: first.nextCursor });
  assert.notEqual(second.items[0].field, first.items[0].field);
  assert.equal(
    (await refs(variant, { limit: 1, direction: 'in', cursor: first.nextCursor })).status,
    'stale',
  );
});

test('data · description type, system, hullmod script, skin and missing targets', async () => {
  const f = fixture();
  f.write('a/data/hulls/ship_data.csv', 'name,id,system id\n艇,demo,scan');
  f.write('a/data/strings/descriptions.csv', 'id,type,text1\ndemo,SHIP,船\ndemo,WEAPON,炮');
  f.write('a/data/hullmods/hull_mods.csv', 'id,script\narmor,example.Armor');
  f.write('a/data/shipsystems/system.system', { id: 'scan', weaponDataId: 'missing' });
  f.write('a/data/shipsystems/ship_systems.csv', 'name,id,cooldown\n扫描,scan,4');
  f.write('a/data/hulls/skins/red.skin', { skinHullId: 'demo_red', baseHullId: 'demo' });
  const { one, refs } = await f.load();
  assert.equal((await one('description', 'demo')).status, 'ambiguous');
  assert.equal((await one('description', 'demo', { type: 'SHIP' })).items[0].fields.text1, '船');
  const ship = (await one('ship', 'demo')).items[0];
  const edges = (await refs(ship, { depth: 2 })).items;
  assert.equal(edges.find((x) => x.relation === 'description').target.type, 'SHIP');
  assert.equal(edges.find((x) => x.relation === 'system').target.id, 'scan');
  assert.equal(edges.find((x) => x.relation === 'script').state, 'class_unverified');
  assert.equal(edges.find((x) => x.relation === 'systemWeapon').state, 'dependency_unknown');
  const skin = (await one('skin', 'demo_red')).items[0];
  assert.equal((await refs(skin)).items[0].target.recordId, ship.recordId);
});

test('data · bad file, linked root and removed or stale evidence remain scoped', async () => {
  const f = fixture();
  f.write('a/data/weapons/broken.wpn', '{id:broken, x:new Date()}');
  f.write('private/hidden.wpn', { id: 'hidden' });
  symlinkSync(
    join(f.root, 'private'),
    join(f.root, 'a/data/link'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const { one, objects, store, refs } = await f.load();
  assert.equal(store.reports[0].failed, 1);
  assert.ok(store.reports[0].issues.some((i) => i.includes('link')));
  assert.equal((await one('weapon', 'hidden')).items.length, 0);
  const w = (await one('weapon', 'pulse')).items[0];
  f.write('a/data/weapons/pulse.wpn', { id: 'replaced' });
  assert.equal((await objects.evidence(w.evidenceIds[0])).status, 'stale');
  assert.equal((await refs(w)).status, 'stale');
  assert.equal((await one('weapon', 'pulse')).status, 'stale');
  const fresh = await f.load();
  assert.equal((await fresh.refs(w)).status, 'stale');
});

test('data · game collisions produce candidates, no accidental sibling fallback', async () => {
  const f = fixture();
  f.write('config.json', { gameRoot: 'game', projects: [{ key: 'alpha', data: true, root: 'a' }] });
  f.write('game/starsector-core/data/weapons/pulse.wpn', { id: 'pulse', type: 'ENERGY' });
  f.write('a/data/weapons/broken.wpn', { id: 'broken', projectileSpecId: 'missing' });
  const { one, refs } = await f.load();
  assert.equal((await one('weapon', 'pulse', { source: undefined })).status, 'ambiguous');
  const link = (await refs((await one('variant', 'main')).items[0], { relation: 'weapon' })).items[0];
  assert.equal(link.state, 'ambiguous');
  assert.equal(link.candidateCount, 2);
  assert.equal((await refs((await one('weapon', 'broken')).items[0])).items[0].state, 'unresolved');
  assert.equal((await one('weapon', 'unknown')).status, 'not_found');
  assert.equal((await one('weapon', 'pulse', { source: 'other' })).status, 'unavailable');
});

test('data · demo roundtrip through six tools, class and reference evidence', async () => {
  await runClient('examples/demo.config.json', async (call) => {
    const found = await call('ss_search', { query: '信标灯', kind: 'object' });
    assert.equal(found.items[0].id, 'demo_lamp');
    const info = await call('ss_object', { kind: 'weapon', id: 'demo_lamp' });
    const w = info.items[0];
    assert.equal(w.fields.range, '100');
    const back = await call('ss_refs', { direction: 'in', recordId: w.recordId });
    assert.equal(back.total, 2);
    const out = await call('ss_refs', { direction: 'out', recordId: w.recordId });
    const script = out.items.find((e) => e.relation === 'script');
    assert.equal(script.state, 'class_candidate');
    assert.equal(script.target.id, 'demo.Beacon');
    const cls = await call('ss_api', { symbol: script.target.id });
    assert.equal(cls.items[0].evidenceId, script.target.evidenceId);
    const proof = await call('ss_evidence', { evidenceId: script.target.evidenceId });
    assert.match(proof.excerpt, /interface Beacon/);
    assert.match(
      (await call('ss_evidence', { evidenceId: script.evidence.evidenceId })).excerpt,
      /demo.Beacon/,
    );
    const reverse = await call('ss_refs', { direction: 'in', recordId: script.target.recordId });
    assert.equal(reverse.items[0].from.id, 'demo_lamp');
  });
});

test('data · explicit legacy encoding, source identity, comment lines and stale handles', async () => {
  const f = fixture();
  f.write('config.json', {
    projects: [{ key: 'alpha', root: 'a', data: true, dataEncoding: 'gb18030' }],
  });
  writeFileSync(
    join(f.root, 'a/data/hulls/ship_data.csv'),
    Buffer.concat([Buffer.from('name,id\n'), Buffer.from('b9a5cac6', 'hex'), Buffer.from(',demo\n')]),
  );
  const { objects, one } = await f.load();
  const ship = (await one('ship', 'demo')).items[0];
  assert.equal(ship.label, '攻势');
  assert.equal((await objects.search({ query: '攻势级', limit: 5 })).items[0].id, 'demo');
  const id = ship.origins.name.evidenceId;
  assert.match((await objects.evidence(id, 0)).excerpt, /攻势/);
  assert.equal((await objects.evidence(id.replace(/:2:2$/, ':1:1'))).status, 'not_found');
  f.write('a/data/hulls/ship_data.csv', 'name,id\nother,demo');
  assert.equal((await objects.evidence(id)).status, 'stale');
});

test('data · bounded graph, complete cursor paging, dynamic ID and malformed syntax isolation', async () => {
  const f = fixture();
  const weapons = Object.fromEntries(Array.from({ length: 505 }, (_, i) => ['WS ' + i, 'pulse']));
  f.write('a/data/variants/large.variant', { variantId: 'large', weaponGroups: [{ weapons }] });
  f.write('a/data/weapons/dynamic.wpn', { id: 'dynamic', projectileSpecId: '$id' });
  const { one, refs } = await f.load();
  const variant = (await one('variant', 'large')).items[0];
  const seen = new Set();
  let cursor;
  do {
    const r = await refs(variant, { cursor });
    assert.ok(r.edgeLimitReached);
    assert.equal(r.total, 500);
    assert.ok(Buffer.byteLength(JSON.stringify(r)) <= 12288);
    for (const item of r.items) seen.add(item.slot);
    cursor = r.nextCursor;
  } while (cursor);
  assert.equal(seen.size, 500);
  const dynamic = (await one('weapon', 'dynamic')).items[0];
  assert.equal((await refs(dynamic)).items[0].state, 'dynamic_unknown');
});
