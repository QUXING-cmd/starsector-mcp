import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createInterface } from 'node:readline';
import { once } from 'node:events';

const homeParent = resolve('.local');
mkdirSync(homeParent, { recursive: true });
const home = mkdtempSync(join(homeParent, 'Codex 验收 '));
const runner =
  process.env.CODEX_JS ||
  join(process.env.APPDATA || '', 'npm/node_modules/@openai/codex/bin/codex.js');
const args = [resolve('dist/mcp/server.js')];
if (process.argv[2]) args.push('--config', resolve(process.argv[2]));
writeFileSync(
  join(home, 'config.toml'),
  [
    '[mcp_servers.starsector]',
    'command = ' + JSON.stringify(process.execPath),
    'args = ' + JSON.stringify(args),
    'enabled = true',
    'startup_timeout_sec = 15',
    '',
  ].join('\n'),
);

async function round(i) {
  const child = spawn(
    existsSync(runner) ? process.execPath : 'codex',
    [...(existsSync(runner) ? [runner] : []), 'app-server', '--stdio'],
    {
      env: { ...process.env, CODEX_HOME: home },
      cwd: home,
      windowsHide: true,
    },
  );
  // On Windows a helper can inherit a pipe after the CLI has exited.
  // Wait for the launched process, then release our ends of its pipes.
  const done = once(child, 'exit');
  const waiters = new Map();
  let seq = 0;
  const send = (msg) => child.stdin.write(JSON.stringify(msg) + '\n');
  createInterface({ input: child.stdout }).on('line', (line) => {
    const msg = JSON.parse(line);
    if (msg.id !== undefined && !msg.method) waiters.get(msg.id)?.(msg);
  });
  child.stderr.on('data', (buf) => {
    if (process.env.DEBUG_CODEX) process.stderr.write(buf);
  });
  const rpc = (method, params) =>
    new Promise((ok, fail) => {
      const id = ++seq;
      const timer = setTimeout(() => fail(Error('Timeout ' + method)), 20000);
      waiters.set(id, (msg) => {
        clearTimeout(timer);
        waiters.delete(id);
        if (msg.error) fail(Error(method + ': ' + msg.error.message));
        else ok(msg.result);
      });
      send({ id, method, params });
    });
  try {
    await rpc('initialize', {
      clientInfo: { name: 'starsector_test', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    });
    send({ method: 'initialized', params: {} });
    const { thread } = await rpc('thread/start', {
      ephemeral: true,
      cwd: home,
      approvalPolicy: 'never',
      sandbox: 'read-only',
    });
    const threadId = thread.id;
    const info = await rpc('mcpServerStatus/list', { threadId, serverName: 'starsector' });
    const tools = Object.keys(info.data.find((x) => x.name === 'starsector')?.tools ?? {}).sort();
    assert.deepEqual(tools, [
      'ss_api',
      'ss_campaign',
      'ss_compare',
      ...(tools.includes('ss_diagnose') ? ['ss_diagnose'] : []),
      'ss_evidence',
      'ss_impact',
      'ss_object',
      'ss_refs',
      'ss_search',
      'ss_status',
      'ss_validate',
    ]);
    async function call(tool, args = {}) {
      const res = await rpc('mcpServer/tool/call', {
        threadId,
        server: 'starsector',
        tool,
        arguments: args,
      });
      assert.ok(!res.isError, JSON.stringify(res.content).slice(0, 250));
      return res.structuredContent ?? JSON.parse(res.content[0].text);
    }
    const status = await call('ss_status');
    assert.equal(status.status, 'ok');
    if (status.java.sources.some((s) => s.key === 'nine')) {
      const r = await call('ss_campaign', { source: 'nine', query: '九层天', phase: 'reward' });
      assert.equal(r.items[0].values[0], '250000');
      const different = await call('ss_compare', {
        kind: 'ship',
        id: 'empyrean_sovereign',
        left: 'nine',
        right: 'empyrean',
        prefix: 'csv.ordnance',
      });
      assert.equal(different.items[0].left.value, '369');
      assert.equal(different.items[0].right.value, '400');
    } else if (status.java.sources.some((s) => s.key === 'workshop')) {
      const r = await call('ss_campaign', { source: 'workshop', phase: 'reward' });
      assert.equal(r.items[0].values[0], '1200');
      const different = await call('ss_compare', {
        kind: 'rule',
        id: 'dawn_start',
        rightId: 'dawn_offer',
        left: 'workshop',
        right: 'workshop',
      });
      assert.ok(different.total > 0);
    }
    const invalid = await rpc('mcpServer/tool/call', {
      threadId,
      server: 'starsector',
      tool: 'ss_search',
      arguments: { query: '', limit: 99 },
    }).then(
      (res) => res.isError,
      () => true,
    );
    assert.equal(invalid, true);
    assert.equal((await call('ss_status')).status, 'ok');
    const real = status.data.sources.some((s) => s.key === 'empyrean');
    if (status.java.sources.some((s) => s.key === 'empyrean'))
      assert.ok(real, 'Expected the M3 data source');
    if (real || status.data.sources.some((s) => s.key === 'workshop')) {
      const obj = await call('ss_object', {
        kind: 'weapon',
        id: real ? 'empyrean_aggregate' : 'demo_lamp',
        source: real ? 'empyrean' : 'workshop',
      });
      assert.equal(obj.status, 'ok');
      const analysis = await call('ss_validate', { source: real ? 'empyrean' : 'workshop' });
      assert.equal(analysis.summary.error, 0);
      const affected = await call('ss_impact', { recordId: obj.items[0].recordId });
      assert.ok(affected.summary.direct >= 2);
      if (tools.includes('ss_diagnose')) {
        const logResult = await call('ss_diagnose', { log: status.logs[0] });
        assert.ok(logResult.redacted);
      }
      const links = await call('ss_refs', {
        recordId: obj.items[0].recordId,
        direction: 'in',
        relation: 'weapon',
        limit: 20,
      });
      const standard = links.items.filter(
        (x) => x.from.id === (real ? 'empyrean_sovereign_Standard' : 'demo_dawn_standard'),
      );
      assert.equal(standard.length, 2);
      assert.equal(new Set(standard.map((x) => x.slot)).size, 2);
      const proof = await call('ss_evidence', { evidenceId: standard[0].evidence.evidenceId });
      assert.ok(proof.excerpt.includes(standard[0].slot));
      console.log(
        'Weapon slots',
        standard.map((x) => x.slot),
      );
    }
    const api = await call('ss_api', { symbol: 'getTimeMult', source: 'api' });
    if (status.java.sources.some((s) => s.key === 'api')) {
      assert.equal(api.status, 'ambiguous');
      const spawn = await call('ss_api', { symbol: 'spawnShipOrWing', source: 'api' });
      assert.equal(spawn.total, 3);
      const entry = await call('ss_evidence', { evidenceId: spawn.items[0].evidenceId });
      assert.match(entry.excerpt, /spawnShipOrWing/);
      console.log(
        'API hosts',
        api.items.map((x) => x.owner),
        'spawn overloads',
        spawn.total,
      );
    } else {
      assert.equal(api.status, 'unavailable');
      if (status.java.sources.some((s) => s.key === 'workshop')) {
        const demo = await call('ss_api', { symbol: 'Beacon.sample(float)', source: 'workshop' });
        assert.equal(demo.items[0].returnType, 'double');
      }
    }
    const query = '护盾快满时怎样统计伤害';
    const found = await call('ss_search', { query });
    const titles = [];
    for (const item of found.items) {
      const evidence = await call('ss_evidence', { evidenceId: item.evidenceId });
      assert.equal(evidence.status, 'ok');
      titles.push(item.title);
    }
    assert.ok(titles.length);
    if (status.sources.some((s) => s.key === 'legacy' && s.state === 'ready'))
      assert.ok(titles.includes('DamageListener.reportDamageApplied'));
    console.log('Codex', i, tools.join(', '), status.snapshot, titles);
  } finally {
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 5000);
    const [code] = await done;
    clearTimeout(timer);
    child.stdout.destroy();
    child.stderr.destroy();
    assert.equal(code, 0);
  }
}
await round(1);
await round(2);
