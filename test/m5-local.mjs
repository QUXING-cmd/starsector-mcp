import { runClient } from './client.mjs';
import { writeFileSync, mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { parseConfig } from '../dist/sources.js';

const path = process.argv[2] ?? 'config.local.json';
const cfg = parseConfig(path);
const source = 'empyrean';
const audit = {};
await runClient(
  path,
  async (call) => {
    const all = async (name, args) => {
      let cursor, result;
      const items = [];
      do {
        result = await call(name, { ...args, limit: 20, cursor });
        assert.ok(['ok', 'partial'].includes(result.status), JSON.stringify(result).slice(0, 160));
        items.push(...result.items);
        cursor = result.nextCursor;
      } while (cursor);
      assert.equal(items.length, result.total);
      return { ...result, items };
    };
    audit.project = await all('ss_validate', { source });
    assert.equal(audit.project.summary.error, 0);
    assert.equal(audit.project.summary.objects, 33);
    for (const warning of audit.project.items) {
      if (warning.evidence.evidenceId) {
        const ev = await call('ss_evidence', { evidenceId: warning.evidence.evidenceId });
        assert.equal(ev.status, 'ok');
      }
    }
    console.log('Project', audit.project.summary);
    for (const f of audit.project.items) console.log(f.rule, f.id, f.evidence.line, f.message);
    audit.baseline = await all('ss_validate', { source: 'game' });
    console.log('Game', audit.baseline.summary);
    const probes = [];
    for (const target of ['onslaught', 'dominator']) {
      for (const clearance of [5, 9]) {
        const r = await all('ss_validate', {
          source,
          rangeProbe: { hull: 'empyrean_zac', target, targetSource: 'game', radius: 500, clearance },
        });
        const check = r.items.find((x) => x.rule.startsWith('RANGE_'));
        assert.equal(check.details.margin, target === 'onslaught' ? -75 - clearance : 20 - clearance);
        console.log(target, clearance, check.rule, check.details.minimum, check.details.margin);
        probes.push(check);
      }
    }
    audit.probes = probes;
    audit.impacts = {};
    for (const [kind, id] of [
      ['weapon', 'empyrean_aggregate'],
      ['projectile', 'empyrean_aggregate_shot'],
      ...Array.from({ length: 4 }, (_, i) => ['variant', 'empyrean_zac_cell' + i + '_Hull']),
    ]) {
      const obj = await call('ss_object', { source, kind, id });
      assert.equal(obj.status, 'ok');
      const result = await all('ss_impact', { recordId: obj.items[0].recordId, depth: 3 });
      if (kind === 'weapon') assert.equal(result.summary.direct, 6);
      if (kind === 'projectile') assert.equal(result.summary.direct, 2);
      if (kind === 'variant') {
        const hit = result.items.find((r) => r.kind === 'pattern_candidate');
        assert.ok(hit);
        assert.match(
          (await call('ss_evidence', { evidenceId: hit.evidence.evidenceId })).excerpt,
          /spawnShipOrWing/,
        );
      }
      audit.impacts[id] = result;
      console.log(id, result.summary);
    }
    audit.logs = [];
    for (const { key } of cfg.logs) {
      const report = await call('ss_diagnose', { log: key, maxBytes: 1048576, limit: 20 });
      assert.equal(report.redacted, true);
      audit.logs.push(report);
      console.log(
        'Log',
        key,
        report.window,
        report.total,
        report.items.map((x) => x.rule),
      );
    }
  },
  !!cfg.logs.length,
);
mkdirSync('.local', { recursive: true });
writeFileSync('.local/m5-audit.json', JSON.stringify(audit, null, 2));
