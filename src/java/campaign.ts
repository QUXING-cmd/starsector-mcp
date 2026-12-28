import type { Node } from 'web-tree-sitter';

export const phases = [
  'entry',
  'rules',
  'intel',
  'accept',
  'fleet',
  'battle',
  'reward',
  'recovery',
  'persistent',
  'memory',
  'condition',
  'state',
  'economy',
  'skill',
] as const;
export type Phase = (typeof phases)[number];
export interface Fact {
  owner: string;
  method: string;
  phase: Phase;
  line: number;
  operation: string;
  expression: string;
  values?: string[];
  binding?: { name: string; line: number };
  related?: string;
  guard?: string;
}

const clean = (v: string) => v.replace(/\s+/g, ' ').trim().slice(0, 300);
const prop = (n: Node, k: string) => n.childForFieldName(k);
function ancestor(n: Node, types: string[]) {
  for (let p = n.parent; p; p = p.parent) if (types.includes(p.type)) return p;
  return null;
}
const owners = ['class_declaration', 'interface_declaration', 'record_declaration', 'enum_declaration'];
const methods = ['method_declaration', 'constructor_declaration'];
const ident = (n: Node | null) => (n ? (prop(n, 'name')?.text ?? '') : '');
function simple(n: Node): string[] | undefined {
  if (n.type === 'array_initializer') {
    const values = n.namedChildren
      .filter((c): c is Node => !!c && !c.type.endsWith('_comment'))
      .map(simple);
    if (values.length <= 80 && values.every((v) => v?.length === 1)) return values.flat() as string[];
  }
  if (n.type === 'string_literal' && n.text.length <= 258) {
    try {
      return [JSON.parse(n.text)];
    } catch {
      return;
    }
  }
  if (['decimal_integer_literal', 'decimal_floating_point_literal', 'true', 'false'].includes(n.type))
    return [n.text.replaceAll('_', '')];
}
function callback(name: string): Phase | undefined {
  if (
    /^(onGameLoad|onApplicationLoad|onNewGame.*|beforeGameSave|afterGameSave|onGameSaveFailed|onEnabled)$/.test(
      name,
    )
  )
    return 'entry';
  if (/^(buttonPressConfirmed|acceptBounty|acceptMission|accept)$/.test(name)) return 'accept';
  if (
    /^(reportBattleOccurred|reportFleetDespawnedToListener|reportEncounterLootGenerated|endBounty|defeat)$/.test(
      name,
    )
  )
    return 'battle';
  if (/^reportShipsRecovered$/.test(name)) return 'recovery';
  if (/^(createIntelInfo|createSmallDescription|getIntelTags|getMapLocation)$/.test(name))
    return 'intel';
}
function classify(name: string, recv: string): Phase | undefined {
  if (/getPersistentData\(\)$/.test(recv)) return 'persistent';
  if (/(?:getMemory(?:WithoutUpdate)?\(\)|memory(?:API|WithoutUpdate)?|memoryMap)$/i.test(recv))
    return 'memory';
  if (/getCredits\(\)$/.test(recv) && /^(add|subtract|set)$/.test(name)) return 'reward';
  if (
    /^(addIntel|getFirstIntel|hasIntel|addScript|addListener|addEventListener|sendUpdateIfPlayerHasIntel|endAfterDelay|removeListener)$/.test(
      name,
    )
  )
    return 'intel';
  if (/^(addButton|accept|acceptBounty|acceptMission)$/.test(name)) return 'accept';
  if (
    /^(createFleet|createEmptyFleet|createFleetBuilder|addFleetMember|setFlagship|setFlagshipVariant|setSupportFleet|addAssignment|spawnFleet|addEntity|createActiveBounty)$/.test(
      name,
    )
  )
    return 'fleet';
  if (/^(isPlayerInvolved|onPlayerSide|defeat|isInvolved|endBounty)$/.test(name)) return 'battle';
  if (/^(isShipRecoverable|setFlagshipAlwaysRecoverable)$/.test(name)) return 'recovery';
  if (
    /^(getEconomy|getMarketsCopy|getSubmarketsCopy|addIndustry|addCondition|getMarket|getIndustry|getCommodityData|addCommodity)$/.test(
      name,
    )
  )
    return 'economy';
  if (/^(setSkillLevel|getSkillLevel|hasSkill)$/.test(name)) return 'skill';
  if (/^(fireBest|fireAll|fireRules|executeRule)$/.test(name)) return 'rules';
}

// Project-only syntax facts. No command execution, type inference or simulated call order.
export function campaignFacts(root: Node, pkg: string) {
  const facts: Fact[] = [];
  const names = new Map<number, string>();
  const owner = (n: Node) => {
    const cls = ancestor(n, owners);
    if (!cls) return '';
    if (!names.has(cls.id)) {
      const parts = [];
      for (let c: Node | null = cls; c; c = ancestor(c, owners)) parts.unshift(ident(c));
      names.set(cls.id, [pkg, ...parts].filter(Boolean).join('.'));
    }
    return names.get(cls.id)!;
  };
  const constants = new Map<string, { name: string; line: number; values: string[] }>();
  const fields = new Map<string, string>();
  for (const n of root.descendantsOfType('variable_declarator')) {
    if (n.parent?.type === 'field_declaration') {
      const t = prop(n.parent, 'type')?.text;
      if (t && /^[\w.]+$/.test(t)) fields.set(owner(n) + '#' + ident(n), t);
    }
    if (
      n.parent?.type !== 'field_declaration' ||
      !n.parent.namedChildren.some((c) => c?.type === 'modifiers' && /\bfinal\b/.test(c.text))
    )
      continue;
    const v = prop(n, 'value'),
      name = ident(n);
    if (!v || !name) continue;
    const values = simple(v);
    if (values) constants.set(owner(n) + '#' + name, { name, line: n.startPosition.row + 1, values });
  }
  function emit(
    n: Node,
    method: string,
    phase: Phase,
    operation: string,
    expression: string,
    extra: Partial<Fact> = {},
  ) {
    if (facts.length >= 6000) throw Error('campaign limit');
    facts.push({
      owner: owner(n),
      method,
      phase,
      operation,
      expression: clean(expression),
      line: n.startPosition.row + 1,
      ...extra,
    });
  }
  for (const n of root.descendantsOfType([
    ...methods,
    'method_invocation',
    'assignment_expression',
    'if_statement',
    'return_statement',
    'object_creation_expression',
  ])) {
    if (n.hasError) continue;
    if (methods.includes(n.type)) {
      const phase = callback(ident(n));
      if (phase) emit(n, ident(n), phase, 'callback', ident(n) + (prop(n, 'parameters')?.text ?? ''));
      continue;
    }
    const fn = ancestor(n, methods);
    if (!fn) continue;
    const method = ident(fn);
    if (n.type === 'if_statement') {
      const cond = prop(n, 'condition');
      if (
        cond &&
        (/bounty|mission|accept|defeat|recover|battle|install|despawn/i.test(method) ||
          /\.getPersistentData|\.getMemory|\.accepted|\.defeated|\.recovered|\.unavailable/.test(
            cond.text,
          ))
      )
        emit(cond, method, 'condition', 'if', cond.text);
      continue;
    }
    if (n.type === 'assignment_expression') {
      const left = prop(n, 'left')?.text ?? '';
      if (
        /(?:^|\.)(accepted|defeated|recovered|unavailable|completed|state|stage|flagshipId|targetFleet|bountyResult)$/i.test(
          left,
        )
      )
        emit(n, method, 'state', 'assign', n.text);
      continue;
    }
    if (n.type === 'return_statement') {
      if (
        /^(?:getName|getTitle|getTitleText|getBountyName)$/.test(method) &&
        n.firstNamedChild?.type === 'string_literal'
      )
        emit(n, method, 'intel', 'title', n.text);
      continue;
    }
    if (n.type === 'object_creation_expression') {
      const type = prop(n, 'type')?.text ?? '';
      if (/Bounty|Mission|Intel|BarEvent/i.test(type))
        emit(n, method, 'intel', 'new', n.text, { related: type });
      continue;
    }
    const name = ident(n),
      receiver = prop(n, 'object')?.text ?? '';
    const args =
      prop(n, 'arguments')?.namedChildren.filter(
        (a): a is Node => !!a && !a.type.endsWith('_comment'),
      ) ?? [];
    let phase = classify(name, receiver);
    if (name === 'addTag' && /RECOVERABLE/.test(args[0]?.text ?? '')) phase = 'recovery';
    if (
      !phase &&
      callback(method) === 'entry' &&
      /^[A-Z]\w*$/.test(receiver) &&
      !/^(Global|System|String|Math)$/.test(receiver)
    )
      phase = 'entry';
    if (
      !phase &&
      /^(execute|executeRule)$/.test(method) &&
      /^(init|setPlugin|showInteractionDialog)$/.test(name)
    )
      phase = 'rules';
    if (!phase) continue;
    const extra: Partial<Fact> = {};
    if (/^[A-Z]\w*$/.test(receiver)) extra.related = receiver;
    else if (fields.has(owner(n) + '#' + receiver))
      extra.related = fields.get(owner(n) + '#' + receiver);
    const cond = ancestor(n, ['if_statement']);
    if (cond && prop(cond, 'condition')) extra.guard = clean(prop(cond, 'condition')!.text);
    const arg = args[name === 'addButton' ? 1 : 0];
    if (arg) {
      let values = simple(arg);
      let field = arg.text;
      const loop = ancestor(n, ['enhanced_for_statement']);
      if (loop && prop(loop, 'name')?.text === field) field = prop(loop, 'value')?.text ?? field;
      const c = constants.get(owner(n) + '#' + field);
      // A parameter or local of the same name defeats this simple constant lookup.
      if (
        !values &&
        c &&
        !fn
          .descendantsOfType(['formal_parameter', 'variable_declarator'])
          .some((a) => ident(a) === field)
      ) {
        values = c.values;
        extra.binding = { name: c.name, line: c.line };
      }
      if (values) extra.values = values;
    }
    const nameNode = prop(n, 'name') ?? n;
    const code =
      receiver.length > 135 ? '….' + name + n.text.slice(nameNode.endIndex - n.startIndex) : n.text;
    emit(nameNode, method, phase, name, code, extra);
  }
  return facts;
}
