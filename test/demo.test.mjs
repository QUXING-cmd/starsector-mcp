import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runClient } from './client.mjs';

test('standalone sample project has no private sources', async () => {
  await runClient('examples/demo.config.json', async (call) => {
    const status = await call('ss_status');
    assert.equal(status.sources.find((x) => x.key === 'legacy').state, 'unavailable');
    const result = await call('ss_search', { query: '武器槽位', source: 'workshop' });
    assert.equal(result.items.length, 1);
    const entry = await call('ss_evidence', { evidenceId: result.items[0].evidenceId });
    const obj = JSON.parse(entry.excerpt);
    assert.equal(obj.weaponGroups[0].weapons.PORT, 'demo_lamp');
    const methods = await call('ss_api', { symbol: 'Beacon.sample', source: 'workshop' });
    assert.equal(methods.status, 'ambiguous');
    assert.equal(methods.total, 2);
    const one = await call('ss_api', { symbol: 'demo.Beacon.sample(float)' });
    assert.equal(one.items[0].returnType, 'double');
    const proof = await call('ss_evidence', { evidenceId: one.items[0].evidenceId });
    assert.match(proof.excerpt, /sample\(float frequency\)/);
    assert.doesNotMatch(JSON.stringify([status, result, entry]), /empyrean|至高天|[a-z]:[\\/]/i);
  });
});
