import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runClient } from './client.mjs';

function fixture() {
  const base = mkdtempSync(join(tmpdir(), 'M6 星港 '));
  function put(name, value) {
    const dest = join(base, name);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, typeof value === 'string' ? value : JSON.stringify(value));
    return dest;
  }
  const file = put('m6.json', {
    projects: ['alpha', 'beta', 'support', 'extra'].map((key) => ({
      root: key,
      key,
      data: true,
      javaRoots: key === 'alpha' || key === 'support' ? ['src'] : [],
    })),
  });
  put('alpha/mod_info.json', {
    id: 'twins',
    version: '1',
    modPlugin: 'test.Launch',
    dependencies: [{ id: 'freighter' }],
  });
  put('beta/mod_info.json', { id: 'twins', version: '1' });
  put('support/mod_info.json', { id: 'freighter' });
  put('extra/mod_info.json', { id: 'stranger' });
  put('support/data/variants/helper.variant', { variantId: 'escort', hullId: 'small' });
  put('extra/data/variants/helper.variant', { variantId: 'escort', hullId: 'wrong' });
  put('support/data/weapons/dock.wpn', { id: 'dock', range: 10 });
  put('extra/data/weapons/dock.wpn', { id: 'dock', range: 90 });
  put('alpha/data/hulls/carrier.ship', {
    hullId: 'carrier',
    builtInWeapons: { L: 'dock' },
    tags: ['A', 'B'],
    weight: null,
    empty: '',
  });
  put('beta/data/hulls/carrier.ship', {
    hullId: 'carrier',
    builtInWeapons: { L: 'dock' },
    tags: ['A', 'C'],
    empty: 0,
  });
  put('alpha/data/hulls/ship_data.csv', 'id,name,x,x,\ncarrier,运输船,1,2,a\n');
  put('beta/data/hulls/ship_data.csv', 'id,name,x,x,\ncarrier,运输船,1,3,\n');
  put(
    'alpha/src/test/Launch.java',
    `package test;
class Launch {
  void onGameLoad(boolean fresh) { Delivery.install(); }
}
class Delivery {
  static final String KEY = "pilot.job";
  static final String[] PAIRS = {"escort","escort"};
  static final int BONUS = 900;
  static void install(){
    var old = sector.getPersistentData().get(KEY);
    sector.getPersistentData().put(KEY,this);
    getIntelManager().addIntel(this);
  }
  String getName(){return "邮差委托";}
  void acceptMission(){
    for(String v: PAIRS) fleet.addFleetMember(v);
    fleet.getMemoryWithoutUpdate().set("$marked", true);
    // cargo.getCredits().add(999999);
    String s="fake.addIntel()";
  }
  void finish(){if (won) cargo.getCredits().add(BONUS);}
  void other(int BONUS){cargo.getCredits().add(BONUS);}
  void reportShipsRecovered(){recovered=true;}
}`,
  );
  put(
    'support/src/helper/rulecmd/Begin.java',
    'package helper.rulecmd; public class Begin extends BaseCommandPlugin {}',
  );
  put(
    'alpha/data/campaign/rules.csv',
    'id,trigger,conditions,script,text,options,notes\n# comment,,,,,,\nintro,Open,$ready,"FireAll Event\nBegin",,,\none,Event,$ready,Begin,,,\ntwo,Event,!,Begin,,,\n',
  );
  return { file, put };
}

test('M6 · named mission traces plugin, intel, save key, loop multiplicity, reward guards and recovery', async () => {
  const { file } = fixture();
  await runClient(file, async (call) => {
    const trace = (options = {}) =>
      call('ss_campaign', { source: 'alpha', query: '邮差委托', limit: 20, ...options });
    const result = await trace();
    for (const k of ['intel', 'entry', 'persistent', 'memory', 'fleet', 'reward', 'recovery'])
      assert.ok(result.summary.phases[k], k);
    const entry = (await trace({ phase: 'entry' })).items;
    assert.ok(
      entry.some(
        (e) => e.operation === 'modPlugin' && e.links.some((l) => l.qualifiedName === 'test.Launch'),
      ),
    );
    assert.ok(entry.some((e) => e.operation === 'install'));
    const fleet = (await trace({ phase: 'fleet' })).items[0];
    assert.equal(fleet.variants[0].count, 2);
    assert.deepEqual(
      fleet.variants[0].candidates.map((x) => x.source),
      ['support'],
    );
    const literal = await call('ss_evidence', {
      evidenceId: fleet.binding.evidenceId,
      contextLines: 0,
    });
    assert.match(literal.excerpt, /PAIRS/);
    const reward = (await trace({ phase: 'reward' })).items;
    assert.equal(reward.length, 2);
    assert.deepEqual(reward[0].values, ['900']);
    assert.match(reward[0].guard, /won/);
    assert.equal(reward[1].binding, undefined);
    assert.ok(reward.every((x) => !x.expression.includes('999999')));
    const save = await trace({ phase: 'persistent', limit: 1 });
    assert.equal(save.items[0].values[0], 'pilot.job');
    assert.equal((await trace({ phase: 'memory', limit: 1, cursor: save.nextCursor })).status, 'stale');
    const next = await trace({ phase: 'persistent', limit: 1, cursor: save.nextCursor });
    assert.equal(next.items[0].operation, 'put');
    assert.equal((await trace({ mode: 'match' })).total, 1);
    assert.equal((await trace({ source: 'beta' })).status, 'not_found');
    assert.equal((await trace({ source: 'absent' })).status, 'unavailable');
  });
});
test('M6 · multi-line rule, two trigger candidates, explicit provider, source drift', async () => {
  const f = fixture();
  await runClient(f.file, async (call) => {
    const q = { source: 'alpha', query: 'intro', phase: 'rules' };
    const result = await call('ss_campaign', q);
    const script = result.items.find((i) => i.operation === 'script');
    assert.equal(script.links[0].total, 2);
    assert.equal(script.links[1].candidates[0].qualifiedName, 'helper.rulecmd.Begin');
    assert.equal(script.links[1].candidates[0].source, 'support');
    assert.equal(script.evidence.line, 3);
    assert.equal(script.evidence.end, 4);
    assert.match(
      (await call('ss_evidence', { evidenceId: script.evidence.evidenceId, contextLines: 0 })).excerpt,
      /FireAll Event\nBegin/,
    );
    const rule = (await call('ss_object', { kind: 'rule', id: 'intro', source: 'alpha' })).items[0];
    assert.equal(
      (await call('ss_refs', { recordId: rule.recordId, direction: 'out', relation: 'script' })).total,
      0,
    );
    f.put('alpha/data/campaign/rules.csv', 'id,trigger\nnew,Next\n');
    assert.equal((await call('ss_campaign', q)).status, 'stale');
  });
});
test('M6 · data provenance, declared dependency visibility, no inferred load winner', async () => {
  const f = fixture();
  await runClient(f.file, async (call) => {
    for (const source of ['alpha', 'beta']) {
      const x = (await call('ss_object', { source, kind: 'ship', id: 'carrier' })).items[0];
      const refs = await call('ss_refs', { direction: 'out', recordId: x.recordId });
      const slot = refs.items.find((e) => e.relation === 'builtInWeapon');
      assert.equal(slot.target?.source, source === 'alpha' ? 'support' : undefined);
      if (source === 'alpha') assert.equal(slot.state, 'dependency_candidate');
    }
    const q = { left: 'alpha', right: 'beta', kind: 'ship', id: 'carrier', limit: 20 };
    const result = await call('ss_compare', q);
    assert.equal(result.resolution, 'unknown');
    assert.deepEqual(
      result.items.map((v) => v.field),
      ['csv.#4', 'csv.#5', 'spec.empty', 'spec.tags[1]', 'spec.weight'],
    );
    const weight = result.items.at(-1);
    assert.equal(weight.left.value, null);
    assert.equal(weight.right.present, false);
    const csv = result.items[0];
    assert.equal(csv.left.evidence.column, 4);
    assert.equal(csv.right.value, '3');
    assert.match(
      (await call('ss_evidence', { evidenceId: csv.right.evidence.evidenceId })).excerpt,
      /1,3/,
    );
    const first = await call('ss_compare', { ...q, limit: 1 });
    assert.equal(
      (await call('ss_compare', { ...q, limit: 1, cursor: first.nextCursor, prefix: 'csv.' })).status,
      'stale',
    );
    assert.equal((await call('ss_compare', { ...q, right: 'absent' })).status, 'unavailable');
    f.put('beta/data/hulls/carrier.ship', { hullId: 'changed' });
    assert.equal((await call('ss_compare', q)).status, 'stale');
  });
});
test('M6 · demo without game, static information only', async () => {
  await runClient('examples/demo.config.json', async (call) => {
    const r = await call('ss_campaign', { source: 'workshop', phase: 'reward' });
    assert.equal(r.items[0].values[0], '1200');
    assert.equal(
      (await call('ss_campaign', { source: 'workshop', query: 'DawnOffer', phase: 'rules' })).status,
      'ok',
    );
    assert.equal(
      (
        await call('ss_compare', {
          kind: 'rule',
          left: 'workshop',
          right: 'workshop',
          id: 'dawn_start',
          rightId: 'dawn_offer',
        })
      ).resolution,
      'unknown',
    );
  });
});

test('M6 · duplicate rule IDs, literal and missing data are kept distinct, extra providers stay ambiguous', async () => {
  const f = fixture();
  f.put('extra/mod_info.json', { id: 'freighter', version: '1' });
  f.put(
    'beta/data/campaign/rules.csv',
    'id,trigger,conditions,script,text,options,notes\nintro,Open,,First,,,\nintro,Open,,Second,,,\n',
  );
  await runClient(f.file, async (call) => {
    const compare = { kind: 'rule', id: 'intro', left: 'alpha', right: 'beta' };
    assert.equal((await call('ss_compare', compare)).status, 'ambiguous');
    const missing = await call('ss_compare', { ...compare, id: 'one' });
    assert.equal(missing.right, null);
    assert.ok(missing.items.every((e) => e.change === 'left_only' && !e.right.present));
    const spawns = await call('ss_campaign', { source: 'alpha', phase: 'fleet' });
    assert.equal(spawns.items[0].variants[0].total, 2);
    const ship = (await call('ss_object', { source: 'alpha', kind: 'ship', id: 'carrier' })).items[0];
    const refs = await call('ss_refs', { recordId: ship.recordId, direction: 'out' });
    assert.equal(refs.items.find((e) => e.relation === 'builtInWeapon').state, 'ambiguous');
    const key = await call('ss_campaign', { source: 'alpha', query: 'pilot.job', mode: 'match' });
    assert.equal(key.total, 2);
    f.put('alpha/src/test/Launch.java', 'package test; class Launch {}');
    assert.equal((await call('ss_campaign', { source: 'alpha' })).status, 'stale');
  });
});
