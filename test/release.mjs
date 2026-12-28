import { mkdtempSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { runClient } from './client.mjs';
import assert from 'node:assert/strict';
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const name = 'starsector-mcp-' + version;
const zip = resolve('releases', name + '-offline.zip');
const tmp = mkdtempSync(join(tmpdir(), 'M4 离线复装 '));
const codex = resolve('test/codex.mjs');
function run(bin, args) {
  const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 90000, windowsHide: true });
  if (r.status !== 0) throw Error(r.stderr || String(r.error));
  return r.stdout;
}
function hash(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}
assert.equal(hash(zip), readFileSync(zip + '.sha256', 'utf8').split(' ')[0]);
run('python', ['-B', '-m', 'zipfile', '-e', zip, tmp]);
process.chdir(join(tmp, name));
const manifest = readFileSync('MANIFEST.sha256', 'utf8').trim().split('\n');
for (const line of manifest) {
  const [sum, path] = line.split('  ');
  assert.equal(hash(path), sum, path);
}
const config = 'examples/demo.config.json';
const audit = JSON.parse(run(process.execPath, ['dist/cli/audit.js', '--config', config]));
assert.equal(audit.data.sources[0].state, 'ready');
await runClient(config, async (call) => {
  const weapon = await call('ss_object', { kind: 'weapon', id: 'demo_lamp' });
  assert.equal((await call('ss_validate', { source: 'workshop' })).total, 0);
  assert.equal((await call('ss_impact', { recordId: weapon.items[0].recordId })).summary.direct, 2);
  assert.equal(
    (await call('ss_refs', { recordId: weapon.items[0].recordId, direction: 'in' })).total,
    2,
  );
  assert.equal((await call('ss_api', { symbol: 'Beacon.sample' })).total, 2);
  assert.equal(
    (await call('ss_campaign', { source: 'workshop', phase: 'reward' })).items[0].values[0],
    '1200',
  );
  assert.equal(
    (
      await call('ss_compare', {
        left: 'workshop',
        right: 'workshop',
        kind: 'rule',
        id: 'dawn_start',
        rightId: 'dawn_offer',
      })
    ).resolution,
    'unknown',
  );
  const topic = await call('ss_search', { query: '分裂复活' });
  assert.match((await call('ss_evidence', { evidenceId: topic.items[0].evidenceId })).excerpt, /回收/);
  assert.equal((await call('ss_status')).version, version);
});
console.log(manifest.length, 'verified payload files. Standalone audit + SDK OK');
if (process.argv.includes('--codex')) console.log(run(process.execPath, [codex, config]));
