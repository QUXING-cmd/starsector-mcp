import { runClient } from './client.mjs';
import { Catalog } from '../dist/catalog.js';
import { parseConfig } from '../dist/sources.js';
import assert from 'node:assert/strict';

const file = process.argv[2] ?? 'config.local.json';
const cfg = parseConfig(file);
assert.ok(cfg.legacyKnowledge, '请配置 legacyKnowledge');
const start = performance.now();
const cat = new Catalog(cfg);
const legacy = cat.sources.find((s) => s.key === 'legacy');
assert.equal(legacy.state, 'ready', legacy.issues.join(','));
assert.equal(legacy.documents, 81);
assert.equal(legacy.stats.functions, 292);
assert.equal(legacy.stats.constants, 1620);
assert.equal(legacy.stats.mechanics, 18);
assert.equal(legacy.stats.tables, 28);
assert.equal(legacy.stats.outsideHome, 27);
console.log('Catalog build ms', Math.round(performance.now() - start), legacy.stats);
const times = [];
const javaTimes = [];
const boot = performance.now();
let homeMisses = 0;
await runClient(file, async (call) => {
  const status = await call('ss_status');
  console.log('First SDK status ms', Math.round(performance.now() - boot), status.java.state);
  assert.equal(status.snapshot, cat.snapshot);
  assert.equal(status.status, 'ok');
  assert.equal(status.errata.length, 3);
  const java = (symbol, extra = {}) => call('ss_api', { source: 'api', symbol, ...extra });
  const clocks = await java('getTimeMult');
  console.log('Java ready incl. SDK startup ms', Math.round(performance.now() - boot));
  assert.equal(clocks.status, 'ambiguous');
  assert.deepEqual(clocks.items.map((x) => x.owner.split('.').at(-1)).sort(), [
    'CombatEngineAPI',
    'MutableShipStatsAPI',
  ]);
  for (const method of clocks.items) {
    const precise = await java(method.qualifiedName + '()');
    assert.equal(precise.total, 1);
    assert.equal(precise.items[0].returnType, 'MutableStat');
  }
  const fleet = await java('CombatFleetManagerAPI.spawnShipOrWing');
  assert.equal(fleet.total, 3);
  assert.equal(fleet.status, 'ambiguous');
  assert.deepEqual(
    fleet.items.map((x) => x.parameters.length),
    [3, 4, 5],
  );
  for (const m of fleet.items) {
    const hit = await java(m.qualifiedName, { signature: m.signature });
    assert.equal(hit.total, 1);
    assert.equal(hit.items[0].evidenceId, m.evidenceId);
    const proof = await call('ss_evidence', { evidenceId: m.evidenceId, contextLines: 0 });
    assert.match(proof.excerpt, /spawnShipOrWing/);
  }
  const shield = await java('ApplyDamageResultAPI', { mode: 'members', limit: 20 });
  for (const field of [
    'getDamageToHull',
    'getTotalDamageToArmor',
    'getDamageToShields',
    'getOverMaxDamageToShields',
  ]) {
    const member = shield.items.find((x) => x.name === field);
    assert.ok(member, field);
    const proof = await call('ss_evidence', { evidenceId: member.evidenceId, contextLines: 0 });
    assert.ok(proof.excerpt.includes(field + '()'));
  }
  const uses = await java('spawnShipOrWing', { source: 'empyrean', mode: 'usages' });
  const cell = uses.items.find((x) => x.path.endsWith('ZacCombat.java'));
  assert.equal(cell.kind, 'candidate');
  assert.equal(cell.arity, 4);
  assert.equal((await java('CombatController.reportDamageApplied', { source: 'empyrean' })).total, 1);
  const { java: report, legacyChecks } = await call('ss_status');
  assert.deepEqual(legacyChecks, { state: 'ready', checked: 1912, matched: 1906, exceptions: 6 });
  for (const symbol of [
    'getRepairTimeBonus',
    'getPhaseCloakUpkeepMult',
    'getBaseSupplyUsePerDay',
    'getBaseRepairRatePercentPerDay',
    'getSupplyConsumptionAtMaxCRMult',
  ]) {
    const name = 'MutableShipStatsAPI.' + symbol;
    const old = (await call('ss_search', { query: name, source: 'legacy', kind: 'symbol' })).items[0];
    assert.equal(old.javaCheck.state, 'commented');
    assert.equal((await java(name)).status, 'not_found');
    assert.equal(
      (await call('ss_evidence', { evidenceId: old.evidenceId })).javaCheck.state,
      'commented',
    );
  }
  const angle = (await call('ss_search', { query: 'Misc.getUnitVectorAtDegreeAngle', kind: 'symbol' }))
    .items[0];
  assert.equal(angle.javaCheck.declarationLine, 1196);
  assert.equal((await call('ss_evidence', { evidenceId: angle.javaCheck.evidenceId })).line, 1196);
  console.log('Java x legacy', legacyChecks);
  assert.equal(report.state, 'ready');
  const api = report.sources.find((s) => s.key === 'api');
  assert.equal(api.parsed, 1947);
  assert.equal(api.parsed, api.discovered);
  assert.equal(api.fallbackFiles, 3);
  console.log('T03 OK, project use', cell.path, cell.line, report);
  for (let i = 0; i < 105; i++) {
    const t = performance.now();
    await java(
      [
        'getTimeMult',
        'spawnShipOrWing',
        'ShipAPI',
        'ApplyDamageResultAPI.getDamageToShields',
        'ShipAPI',
      ][i % 5],
      i % 5 === 4 ? { mode: 'members' } : {},
    );
    javaTimes.push(performance.now() - t);
  }
  javaTimes.sort((a, b) => a - b);
  console.log(
    'SDK Java ms P50/P95',
    ...[0.5, 0.95].map((p) => javaTimes[Math.ceil(javaTimes.length * p) - 1].toFixed(2)),
  );
  for (const { path, linked } of cat.audit) {
    const t = performance.now();
    const r = await call('ss_search', { source: 'legacy', kind: 'document', query: path });
    times.push(performance.now() - t);
    assert.equal(r.items[0]?.path, path);
    assert.equal((await call('ss_evidence', { evidenceId: r.items[0].evidenceId })).path, path);
    if (!linked) homeMisses++;
  }
  console.log('All 81 document searches and excerpts, outside homepage:', homeMisses);
  const checks = [
    ['护盾快满时怎样统计伤害', 'combat-listeners.md', 'CombatController.java'],
    ['怎么按住护盾键蓄力，松开后传送', 'combat-engine.md', 'ZacCombat.java'],
    ['舰体、装配和武器槽位 ID 如何对应', 'ship-format.md', '.variant'],
  ];
  for (const [query, legacyPath, projectPath] of checks) {
    const { items } = await call('ss_search', { query });
    assert.equal(items[0].kind, 'topic');
    for (const path of [legacyPath, projectPath]) {
      const item = items.find((x) => x.path.endsWith(path));
      assert.ok(item, path);
      const evidence = await call('ss_evidence', { evidenceId: item.evidenceId });
      assert.equal(evidence.status, 'ok');
      assert.ok(evidence.excerpt);
    }
    console.log(
      query,
      items.map((x) => x.path + ':' + x.line),
    );
  }
  for (const path of ['skin-format.md', 'projectile-format.md', 'ship-format.md']) {
    const correction = (await call('ss_search', { query: path })).items[0].correction;
    assert.ok(correction);
    assert.equal((await call('ss_evidence', { evidenceId: correction.evidenceId })).kind, 'errata');
  }
  const r = await call('ss_search', { query: '舰船本地时间' });
  assert.equal(r.items[0].path, 'constants/stats-slots-2.md');
  assert.equal(r.items[0].title, 'MutableShipStatsAPI.getTimeMult()');
  for (let i = 0; i < 30; i++) {
    const t = performance.now();
    await call('ss_search', { query: checks[i % 3][0] });
    times.push(performance.now() - t);
  }
});
times.sort((a, b) => a - b);
console.log(
  'Local SDK calls',
  times.length,
  'search P50/P95 ms',
  ...[0.5, 0.95].map((p) => times[Math.ceil(times.length * p) - 1].toFixed(2)),
);
