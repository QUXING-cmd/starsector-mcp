import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runClient } from './client.mjs';

function setup({ game = true, logs = false, dependency = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'M5 星港 '));
  function put(file, body) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof body === 'string' ? body : JSON.stringify(body));
    return path;
  }
  const config = put('config.json', {
    gameRoot: game ? 'game' : undefined,
    projects: [{ key: 'shipyard', root: 'mod', data: true, javaRoots: ['src'] }],
    logs: logs ? [{ key: 'trial', source: 'shipyard', path: 'logs/test.log' }] : [],
  });
  put('game/starsector-core/data/hulls/trader.ship', { hullId: 'trader', collisionRadius: 100 });
  put('mod/mod_info.json', {
    id: 'work',
    version: '1',
    dependencies: dependency ? [{ id: 'offsite' }] : [],
  });
  put('mod/data/hulls/orbit.ship', {
    hullId: 'orbit',
    bounds: [0, 9, 9, 0, 0, -9],
    collisionRadius: 10,
    weaponSlots: [
      { id: 'L', size: 'LARGE', type: 'HYBRID' },
      { id: 'R', size: 'MEDIUM', type: 'BALLISTIC' },
    ],
  });
  put('mod/data/variants/load.variant', {
    variantId: 'load',
    hullId: 'orbit',
    weaponGroups: [{ weapons: { L: 'cannon', R: 'cannon' } }],
  });
  put('mod/data/weapons/cannon.wpn', {
    id: 'cannon',
    type: 'BALLISTIC',
    size: 'SMALL',
    projectileSpecId: 'round',
  });
  put('mod/data/weapons/proj/round.proj', { id: 'round', payloadWeaponId: 'cannon' });
  put('mod/src/C.java', 'class C { String key="cannon"; /* "cannon" */ String tag="ca"+i+"on"; }');
  return { root, config, put };
}

test('M5 · valid hybrid and undersized weapon, clean demo, logs disabled', async () => {
  for (const [config, source] of [
    [setup().config, 'shipyard'],
    ['examples/demo.config.json', 'workshop'],
  ]) {
    await runClient(config, async (call, c) => {
      assert.equal(
        (await c.listTools()).tools.some((x) => x.name === 'ss_diagnose'),
        false,
      );
      const r = await call('ss_validate', { source });
      assert.equal(r.total, 0, JSON.stringify(r.items));
      assert.equal((await call('ss_validate', { source: 'missing' })).status, 'unavailable');
    });
  }
});
test('M5 · broken data, location evidence, severity, paging, source isolation', async () => {
  const f = setup();
  f.put('mod/data/hulls/orbit.ship', {
    hullId: 'orbit',
    collisionRadius: 10,
    bounds: [13, 0, 0, 5, -5, 0],
    spriteName: 'graphics/no.png',
    weaponSlots: [{ id: 'R', size: 'SMALL', type: 'ENERGY' }, { id: 'Z' }, { id: 'Z' }],
  });
  f.put('mod/data/weapons/bad.wpn', '{id:bad,x:call()}');
  f.put('mod/data/weapons/extra.wpn', { id: 'extra', projectileSpecId: 'ghost' });
  f.put('mod/data/hullmods/hull_mods.csv', 'id,script,desc\nthing,absent.Code,加成 50%伤害');
  f.put('mod/data/variants/other.variant', {
    variantId: 'other',
    hullId: 'orbit',
    weaponGroups: [{ weapons: { R: 'cannon' } }, { weapons: { R: 'cannon' } }],
  });
  await runClient(f.config, async (call) => {
    let cursor;
    const hits = [];
    do {
      const r = await call('ss_validate', { source: 'shipyard', limit: 2, cursor });
      hits.push(...r.items);
      cursor = r.nextCursor;
      if (!cursor) assert.equal(hits.length, r.total);
    } while (cursor);
    const rules = hits.map((x) => x.rule);
    for (const rule of [
      'DATA_PARSE',
      'SLOT_DUPLICATE',
      'SLOT_UNKNOWN',
      'SLOT_REPEAT',
      'SLOT_TYPE',
      'ASSET_MISSING',
      'JAVA_UNVERIFIED',
      'FORMAT_PERCENT',
      'BOUNDS_RADIUS',
      'REF_MISSING',
    ])
      assert.ok(rules.includes(rule), rule + rules);
    const geo = hits.find((x) => x.rule === 'BOUNDS_RADIUS');
    assert.equal(geo.severity, 'warning');
    assert.match(
      (await call('ss_evidence', { evidenceId: geo.evidence.evidenceId })).excerpt,
      /bounds/,
    );
    assert.ok(hits.every((x) => x.action && x.evidence && x.source === 'shipyard'));
    const errors = await call('ss_validate', { source: 'shipyard', severity: 'error' });
    assert.ok(errors.items.every((x) => x.severity === 'error'));
  });
});
test('M5 · missing dependency and missing game cannot prove target absent', async () => {
  for (const fixture of [{ game: false }, { dependency: true }]) {
    const f = setup(fixture);
    f.put('mod/data/weapons/extra.wpn', { id: 'extra', projectileSpecId: 'ghost' });
    await runClient(f.config, async (call) => {
      const r = await call('ss_validate', { source: 'shipyard', limit: 20 });
      assert.ok(r.items.some((x) => x.rule === 'REF_DEPENDENCY'));
      assert.ok(!r.items.some((x) => x.rule === 'REF_MISSING'));
    });
  }
});
test('M5 · transitive impact, repeated positions, cycles, Java literals and stale definitions', async () => {
  const f = setup();
  await runClient(f.config, async (call) => {
    const obj = (await call('ss_object', { kind: 'projectile', id: 'round' })).items[0];
    const r = await call('ss_impact', { recordId: obj.recordId, depth: 4, limit: 20 });
    assert.equal(r.items.filter((x) => x.kind === 'reference' && x.relation === 'weapon').length, 2);
    assert.ok(r.items.some((x) => x.hop === 2 && x.via.length === 1));
    const candidate = r.items.filter((x) => x.kind === 'string_candidate');
    assert.equal(candidate.length, 1);
    assert.equal(r.items.filter((x) => x.kind === 'pattern_candidate').length, 1);
    assert.match(
      (await call('ss_evidence', { evidenceId: candidate[0].evidence.evidenceId })).excerpt,
      /cannon/,
    );
    f.put('mod/data/weapons/cannon.wpn', { id: 'cannon' });
    assert.equal((await call('ss_impact', { recordId: obj.recordId })).status, 'stale');
    assert.equal((await call('ss_validate', { source: 'shipyard' })).status, 'stale');
  });
});
test('M5 · named log only, private content suppressed, cause grouping and pagination', async () => {
  const f = setup({ logs: true });
  const path = f.put(
    'mod/logs/test.log',
    '[ERROR] Z:SAFETY_TEST token=FAKE123\\n' +
      'x'.repeat(1100000) +
      '\nFATAL load cannon failed C:\\\\Users\\\\PRIVATE_PERSON\\\\abc api_key=FAKE123\njava.lang.RuntimeException: private@example.com\nCaused by: java.util.UnknownFormatConversionException: Conversion = 内\n at package.Hidden.run(C.java:42)\nERROR java.lang.ClassNotFoundException: superSecret\n',
  );
  const before = readFileSync(path);
  await runClient(
    f.config,
    async (call) => {
      assert.equal((await call('ss_diagnose', { log: 'other' })).status, 'unavailable');
      const first = await call('ss_diagnose', { log: 'trial', limit: 1 });
      assert.ok(first.window.clipped && first.window.bytes <= 1048576);
      assert.ok(first.nextCursor);
      const second = await call('ss_diagnose', { log: 'trial', limit: 1, cursor: first.nextCursor });
      const items = first.items.concat(second.items);
      assert.deepEqual(items.map((x) => x.rule).sort(), ['LOG_CLASS', 'LOG_FORMAT']);
      assert.doesNotMatch(
        JSON.stringify([first, second]),
        /FAKE|PRIVATE|superSecret|@|SAFETY_TEST|Hidden/,
      );
      assert.deepEqual(readFileSync(path), before);
      f.put('mod/logs/test.log', 'INFO done\n');
      assert.equal(
        (await call('ss_diagnose', { log: 'trial', limit: 1, cursor: first.nextCursor })).status,
        'stale',
      );
    },
    true,
  );
});
test('M5 · log junction escape denied', async () => {
  const f = setup({ logs: true });
  f.put('private/test.log', 'ERROR confidential');
  symlinkSync(
    join(f.root, 'private'),
    join(f.root, 'mod/logs'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  await runClient(
    f.config,
    async (call) => assert.equal((await call('ss_diagnose', { log: 'trial' })).status, 'unavailable'),
    true,
  );
});

test('M5 · skin inheritance, built-ins, escaped percentages and unequal ID forms', async () => {
  const f = setup();
  f.put('mod/data/hulls/skins/lance.skin', {
    skinHullId: 'lance',
    baseHullId: 'orbit',
    weaponSlotChanges: { S: { type: 'ENERGY' } },
  });
  f.put('mod/data/variants/lance.variant', {
    variantId: 'lance_fit',
    hullId: 'lance',
    weaponGroups: [{ weapons: { S: 'cannon' } }],
  });
  f.put('mod/data/hulls/test.ship', {
    hullId: 'test',
    weaponSlots: [{ id: 'M', type: 'BUILT_IN', size: 'SMALL' }],
    builtInWeapons: { M: 'cannon' },
  });
  f.put(
    'mod/data/hullmods/hull_mods.csv',
    'id,desc,cost_frigate,cost_dest,cost_cruiser,cost_capital\nvalid,增幅 {%s} 100%%,0,0,0,0',
  );
  f.put('mod/data/variants/no.variant', { variantId: 'no', weaponGroups: [{ weapons: [] }] });
  await runClient(f.config, async (call) => {
    const r = await call('ss_validate', { source: 'shipyard' });
    assert.deepEqual(r.items.map((x) => x.rule).sort(), ['FIELD_ID', 'FIELD_WEAPONS']);
    assert.ok(r.items.every((x) => x.id === 'no'));
  });
});
test('M5 · distance test uses explicit caller inputs and preserves both radius locations', async () => {
  const f = setup();
  await runClient(f.config, async (call) => {
    for (const radius of [114, 115]) {
      const r = await call('ss_validate', {
        source: 'shipyard',
        rangeProbe: { hull: 'orbit', target: 'trader', targetSource: 'game', radius, clearance: 5 },
      });
      assert.equal(r.items[0].rule, radius === 114 ? 'RANGE_GAP' : 'RANGE_OVERLAP');
      assert.equal(r.items[0].details.margin, radius - 115);
      assert.equal(r.items[0].details.targetEvidence.source, 'game');
    }
  });
});
test('M5 · same ID stays ambiguous, source update invalidates Java candidates, unknown class remains review', async () => {
  const f = setup();
  f.put('game/starsector-core/data/weapons/cannon.wpn', { id: 'cannon', type: 'ENERGY' });
  f.put('mod/data/weapons/ghost.wpn', { id: 'ghost', beamEffect: 'org.external.Script' });
  await runClient(f.config, async (call) => {
    const q = { source: 'shipyard' };
    const r = await call('ss_validate', q);
    assert.equal(r.summary.error, 0);
    assert.deepEqual(
      r.items
        .filter((x) => x.rule === 'REF_AMBIGUOUS')
        .map((x) => x.evidence.field)
        .sort(),
      ['payloadWeaponId', 'weaponGroups[0].weapons.L', 'weaponGroups[0].weapons.R'],
    );
    assert.equal(r.items.find((x) => x.rule === 'JAVA_UNVERIFIED').severity, 'review');
    const obj = await call('ss_object', { ...q, kind: 'weapon', id: 'cannon' });
    const recordId = obj.items[0].recordId;
    const impact = await call('ss_impact', { recordId });
    assert.equal(impact.summary.uncertain, 3);
    f.put('mod/src/C.java', 'class C {}');
    assert.equal((await call('ss_impact', { recordId })).status, 'stale');
  });
});
