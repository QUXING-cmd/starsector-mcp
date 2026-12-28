import { runClient } from './client.mjs';
import { parseConfig } from '../dist/sources.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const config = process.argv[2] ?? '.local/m6.local.json';
const cfg = parseConfig(config);
for (const source of ['empyrean', 'nine', 'magic'])
  assert.ok(
    cfg.projects.some((p) => p.key === source),
    source,
  );
const audit = {};
await runClient(
  config,
  async (call) => {
    const all = async (name, args) => {
      let cursor, out;
      const items = [];
      do {
        out = await call(name, { ...args, limit: 20, cursor });
        assert.equal(out.status, 'ok', JSON.stringify(out).slice(0, 320));
        items.push(...out.items);
        cursor = out.nextCursor;
      } while (cursor);
      assert.equal(items.length, out.total);
      return items;
    };
    const nine = await all('ss_campaign', { source: 'nine', query: '九层天' });
    const select = (phase, operation) =>
      nine.filter((r) => r.phase === phase && r.operation === operation);
    const plugin = select('entry', 'modPlugin')[0];
    assert.equal(plugin.expression, 'empyrean.EmpyreanModPlugin');
    assert.equal(plugin.links[0].source, 'nine');
    assert.deepEqual(
      select('entry', 'install')
        .map((r) => r.method)
        .sort(),
      ['onGameLoad', 'onNewGameAfterTimePass'],
    );
    assert.ok(select('intel', 'addIntel').length);
    assert.equal(select('accept', 'addButton')[0].values[0], 'empyrean_accept_bounty');
    assert.ok(select('accept', 'acceptBounty').some((e) => e.method === 'buttonPressConfirmed'));
    for (const op of ['get', 'put'])
      assert.equal(select('persistent', op)[0].values[0], 'empyrean_unique_bounty_v1');
    const members = select('fleet', 'addFleetMember');
    assert.deepEqual(
      members.flatMap((x) => x.variants).map((x) => [x.id, x.count]),
      [
        ['empyrean_sovereign_Standard', 1],
        ['eagle_Balanced', 2],
        ['hammerhead_Balanced', 2],
        ['wolf_Strike', 2],
      ],
    );
    for (const entry of members.flatMap((x) => x.variants)) {
      assert.equal(entry.total, 1);
      const choice = entry.candidates[0];
      assert.equal(choice.source, entry.id.startsWith('empyrean') ? 'nine' : 'game');
      assert.equal((await call('ss_evidence', { evidenceId: choice.evidenceId })).status, 'ok');
    }
    const reward = select('reward', 'add')[0];
    assert.equal(reward.values[0], '250000');
    assert.match(reward.guard, /progress\.defeat/);
    assert.ok(
      select('condition', 'if').some(
        (r) => r.owner.endsWith('BountyProgress') && r.expression.includes('flagshipGone'),
      ),
    );
    assert.match(select('recovery', 'addTag')[0].expression, /ALWAYS_RECOVERABLE/);
    assert.equal(select('recovery', 'callback')[0].method, 'reportShipsRecovered');
    assert.ok(select('state', 'assign').some((x) => x.expression.includes('progress.unavailable')));
    assert.ok(select('economy', 'getSubmarketsCopy').length);
    assert.equal(nine.filter((x) => x.phase === 'rules').length, 0);
    for (const item of nine) {
      const proof = await call('ss_evidence', {
        evidenceId: item.evidence.evidenceId,
        contextLines: 0,
      });
      assert.equal(proof.status, 'ok');
      assert.equal(proof.source, 'nine');
      if (item.binding)
        assert.equal((await call('ss_evidence', { evidenceId: item.binding.evidenceId })).status, 'ok');
    }
    audit.nine = nine;
    console.log(
      'Nine: evidence rows',
      nine.length,
      'roster',
      members.flatMap((x) => x.values),
      'reward',
      reward.values,
    );
    const rules = await all('ss_campaign', {
      source: 'magic',
      query: 'magiclib_bountyboard_selected',
      phase: 'rules',
    });
    const links = rules.flatMap((x) => x.links ?? []);
    assert.ok(links.some((l) => l.kind === 'selection_candidate' && l.candidates.length === 1));
    const commands = links.filter((l) => l.kind === 'command_candidate').flatMap((x) => x.candidates);
    for (const name of ['ShowMagicBountyBoardCmd', 'ShouldShowMagicBountyBoard']) {
      const command = commands.find((x) => x.qualifiedName.endsWith('.' + name));
      assert.equal(command.source, 'magic');
      assert.match(
        (await call('ss_evidence', { evidenceId: command.evidenceId })).excerpt,
        new RegExp(name),
      );
    }
    const magic = await all('ss_campaign', { source: 'magic', query: 'Bounty', mode: 'match' });
    for (const [phase, operation, symbol] of [
      ['intel', 'addIntel', 'ActiveBounty'],
      ['fleet', 'createFleetBuilder', 'MagicBountyCoordinator'],
      ['reward', 'add', 'ActiveBounty'],
      ['memory', 'get', 'MagicBountyCoordinator'],
      ['entry', 'onGameLoad', 'Magic_modPlugin'],
    ]) {
      const hit = magic.find(
        (x) => x.phase === phase && x.operation === operation && x.owner.endsWith(symbol),
      );
      assert.ok(hit, phase + ':' + operation);
      assert.equal((await call('ss_evidence', { evidenceId: hit.evidence.evidenceId })).status, 'ok');
    }
    assert.ok(magic.some((x) => x.values?.includes('$MagicBounties_active_bounties')));
    assert.equal(
      magic.find((x) => x.phase === 'reward' && x.owner.endsWith('ActiveBounty')).valueCount,
      0,
    );
    audit.magic = { rules, magic };
    console.log(
      'MagicLib: facts',
      magic.length,
      'rule commands',
      commands.map((x) => x.qualifiedName),
    );
    for (const [kind, id, key] of [
      ['ship', 'empyrean_sovereign', 'hull'],
      ['mod', 'empyrean', 'mod'],
    ]) {
      const diff = await all('ss_compare', { kind, id, left: 'nine', right: 'empyrean' });
      if (kind === 'ship') {
        const op = diff.find((x) => x.field === 'csv.ordnance points');
        assert.equal(op.left.value, '369');
        assert.equal(op.right.value, '400');
      } else assert.equal(diff.find((x) => x.field === 'spec.modPlugin').change, 'left_only');
      for (const d of diff)
        for (const side of ['left', 'right'])
          if (d[side].present) {
            const proof = await call('ss_evidence', { evidenceId: d[side].evidence.evidenceId });
            assert.equal(proof.source, side === 'left' ? 'nine' : 'empyrean');
          }
      audit[key] = diff;
      console.log(
        kind,
        'differences',
        diff.map((x) => x.field),
      );
    }
    const base = [];
    for (const [kind, id] of [
      ['mission', 'gaData'],
      ['barEvent', 'cheapCom'],
      ['industry', 'farming'],
      ['skill', 'helmsmanship'],
      ['submarket', 'open_market'],
      ['commodity', 'supplies'],
      ['faction', 'hegemony'],
    ]) {
      const r = await call('ss_object', { source: 'game', kind, id });
      assert.equal(r.status, 'ok');
      const links = await call('ss_refs', { recordId: r.items[0].recordId, direction: 'out' });
      if (!['commodity', 'faction'].includes(kind))
        assert.ok(links.items.some((x) => x.state === 'class_candidate'));
      base.push({ kind, id, refs: links.total });
    }
    console.log('Core', base);
    audit.status = await call('ss_status');
    audit.base = base;
    mkdirSync('.local', { recursive: true });
    writeFileSync('.local/m6-audit.json', JSON.stringify(audit, null, 2));
  },
  cfg.logs.length > 0,
);
