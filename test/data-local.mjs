import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { runClient } from './client.mjs';
import { parseConfig } from '../dist/sources.js';

const file = process.argv[2] ?? 'config.local.json';
let config = file;
const historic = process.argv[3];
if (historic) {
  const cfg = parseConfig(file);
  cfg.projects.push({ key: 'legacy-bounty', root: resolve(historic), data: true, javaRoots: ['src'] });
  mkdirSync('.local', { recursive: true });
  config = join(mkdtempSync('.local/conflict-'), 'sources.json');
  writeFileSync(config, JSON.stringify(cfg));
}
const start = performance.now();
await runClient(config, async (call) => {
  const first = await call('ss_status');
  console.log('First status ms', Math.round(performance.now() - start), first.data.state);
  const object = (kind, id, source = 'empyrean', extra = {}) =>
    call('ss_object', { kind, id, source, ...extra });
  const refs = (x, extra) => call('ss_refs', { recordId: x.recordId, direction: 'out', ...extra });
  const all = async (x, query) => {
    const rows = [];
    let cursor;
    do {
      const r = await refs(x, { ...query, cursor, limit: 20 });
      assert.ok(!r.edgeLimitReached);
      rows.push(...r.items);
      cursor = r.nextCursor;
      if (!cursor) assert.equal(rows.length, r.total);
    } while (cursor);
    return rows;
  };
  const name = 'empyrean_sovereign_Standard',
    weapon = 'empyrean_aggregate';
  const v = (
    await object('variant', name, 'empyrean', { fields: ['weaponGroups[0].weapons["WS 016"]'] })
  ).items[0];
  assert.equal(v.fields['weaponGroups[0].weapons["WS 016"]'], weapon);
  console.log('Data ready ms', Math.round(performance.now() - start));
  const sources = (await call('ss_status')).data.sources;
  for (const d of sources) {
    console.log('Data', d.key, d.objects, d.discovered, d.parsed, d.partial, d.failed);
    assert.equal(d.failed, 0);
    assert.equal(d.parsed + d.partial, d.discovered);
  }
  const game = sources.find((s) => s.key === 'game');
  assert.equal(game.discovered, 1159);
  assert.equal((await object('ship', 'module_bastion_pd1', 'game')).status, 'ambiguous');
  for (const id of ['kite_hegemony_Interceptor', 'kite_original_Stock', 'ziggurat_Experimental'])
    assert.equal((await object('variant', id, 'game')).status, 'ambiguous');
  const guns = (await all(v, { relation: 'weapon' })).filter((x) => x.target?.id === weapon);
  assert.deepEqual(
    guns.map((x) => x.slot),
    ['WS 016', 'WS 017'],
  );
  const w = (await object('weapon', weapon)).items[0];
  assert.equal(w.fields.range, '1000');
  assert.equal(w.fields.projectileSpecId, weapon + '_shot');
  assert.equal(w.fields.everyFrameEffect, 'empyrean.AggregateWeapon');
  assert.ok(guns.every((x) => x.target.recordId === w.recordId));
  const back = await all(w, { direction: 'in' });
  assert.equal(back.length, 6);
  assert.equal(back.filter((x) => x.from.id === name).length, 2);
  for (const link of back) {
    assert.equal(link.from.source, 'empyrean');
    const location = await call('ss_evidence', {
      evidenceId: link.evidence.evidenceId,
      contextLines: 0,
    });
    assert.ok(location.excerpt.includes(link.slot) && location.excerpt.includes(weapon));
  }
  const children = await all(v, { depth: 2 });
  const script = children.find((x) => x.from.id === weapon && x.relation === 'script');
  assert.ok(children.some((x) => x.target?.id === weapon + '_shot' && x.hop === 2));
  assert.equal(script.hop, 2);
  assert.equal(script.target.source, 'empyrean');
  assert.match(
    (await call('ss_evidence', { evidenceId: script.target.evidenceId })).excerpt,
    /class AggregateWeapon/,
  );
  assert.ok((await all(script.target, { direction: 'in' })).some((x) => x.from.id === weapon));
  console.log(
    'T04',
    back.map((x) => [x.from.id, x.slot, x.evidence.line]),
    script.target.path,
  );
  const named = (await call('ss_search', { kind: 'object', query: '攻势', source: 'game' })).items;
  const onslaught = named.find((n) => n.id === 'onslaught' && n.kind === 'ship');
  const cannon = (await all(onslaught, { relation: 'builtInWeapon' })).filter(
    (x) => x.target?.id === 'tpc',
  );
  assert.equal(cannon.length, 2);
  const system = (await object('system', 'ammofeed', 'game')).items[0];
  const code = (await refs(system, { relation: 'script' })).items[0].target;
  assert.equal(code.source, 'game');
  assert.match(
    (await call('ss_evidence', { evidenceId: code.evidenceId })).excerpt,
    /class AmmoFeedStats/,
  );
  if (historic) {
    const mods = await call('ss_object', { kind: 'mod', id: 'empyrean' });
    assert.equal(mods.status, 'ambiguous');
    assert.deepEqual(
      mods.items.map((x) => x.fields.version),
      ['1.1.0', '1.1.0'],
    );
    const both = await call('ss_object', {
      kind: 'ship',
      id: 'empyrean_sovereign',
      fields: ['ordnance points'],
    });
    assert.equal(both.status, 'ambiguous');
    assert.equal(both.items.find((x) => x.source === 'empyrean').fields['ordnance points'], '400');
    assert.equal(both.items.find((x) => x.source === 'legacy-bounty').fields['ordnance points'], '369');
    const other = (await object('weapon', weapon, 'legacy-bounty')).items[0];
    assert.notEqual(other.recordId, w.recordId);
    const oldLinks = await all(other, { direction: 'in' });
    assert.ok(oldLinks.length > 0 && oldLinks.every((e) => e.from.source === 'legacy-bounty'));
    const oldClass = (await refs(other, { relation: 'script' })).items[0].target;
    assert.equal(oldClass.source, 'legacy-bounty');
    assert.notEqual(oldClass.evidenceId, script.target.evidenceId);
    console.log('T05 same ID and version, separate objects, reverse slots and Java sources OK');
  }
  const times = [];
  for (let i = 0; i < 100; i++) {
    const t = performance.now();
    if (i % 2) await refs(w, { direction: 'in', limit: 10 });
    else await object('weapon', weapon);
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  console.log('Mixed object/refs SDK ms P50/P95', times[49].toFixed(2), times[94].toFixed(2));
});
