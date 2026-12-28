import { Parser, Language, type Node } from 'web-tree-sitter';
import { fileURLToPath } from 'node:url';
import { campaignFacts } from './campaign.js';

export async function newParser() {
  await Parser.init();
  const java = await Language.load(
    fileURLToPath(import.meta.resolve('tree-sitter-java/tree-sitter-java.wasm')),
  );
  const parser = new Parser();
  parser.setLanguage(java);
  return parser;
}

interface Parameter {
  name: string;
  type: string;
}
export interface Declaration {
  name: string;
  qualifiedName: string;
  owner: string;
  kind: string;
  line: number;
  declaration: string;
  comment?: string;
  typeParameters?: string;
  extends?: string[];
  implements?: string[];
  parameters?: Parameter[];
  returnType?: string;
  fieldType?: string;
  signature?: string;
}
export interface Call {
  name: string;
  line: number;
  arity: number;
}
const typeKinds = new Set([
  'class_declaration',
  'interface_declaration',
  'annotation_type_declaration',
  'record_declaration',
  'enum_declaration',
]);
const methods = new Set([
  'method_declaration',
  'constructor_declaration',
  'compact_constructor_declaration',
  'annotation_type_element_declaration',
]);
const clean = (x: string) => x.replace(/\s+/g, ' ').trim();
const field = (node: Node, name: string) => node.childForFieldName(name);
const value = (node: Node, name: string) => clean(field(node, name)?.text ?? '');
const children = (n: Node) =>
  n.namedChildren.filter((c): c is Node => !!c && !c.type.endsWith('_comment'));
const nameOf = (n: Node) => field(n, 'name')!;
function docText(n: Node) {
  const prev = n.previousNamedSibling;
  if (!prev || prev.type !== 'block_comment' || !prev.text.startsWith('/**')) return;
  return prev.text
    .slice(3, -2)
    .replace(/^\s*\* ?/gm, '')
    .trim()
    .slice(0, 3000);
}
function parameters(n: Node) {
  const params = field(n, 'parameters');
  if (!params) return [];
  return children(params)
    .filter((p) => ['formal_parameter', 'spread_parameter'].includes(p.type))
    .map((p) => {
      if (p.type === 'spread_parameter') {
        const parts = children(p).filter((c) => c.type !== 'modifiers');
        const variable = parts.at(-1)!;
        return { name: value(variable, 'name'), type: clean(parts[0].text) + '...' };
      }
      return { name: value(p, 'name'), type: value(p, 'type') + value(p, 'dimensions') };
    });
}

// Traverse direct named members only. Anonymous/local classes must not leak members into their enclosing type.
export function parseJava(parser: Parser, raw: string, collectStrings = false) {
  const text = raw.replace(/\r\n?/g, '\n');
  const tree = parser.parse(text);
  if (!tree) throw Error('parser unavailable');
  try {
    const root = tree.rootNode;
    const pkg = children(root).find((n) => n.type === 'package_declaration');
    const packageName = pkg ? (children(pkg).at(-1)?.text ?? '') : '';
    const declarations: Declaration[] = [],
      calls: Call[] = [];
    const errors: number[] = [];
    if (root.hasError)
      root
        .descendantsOfType('ERROR')
        .slice(0, 8)
        .forEach((n) => errors.push(n.startPosition.row + 1));
    const header = (n: Node) =>
      clean(text.slice(n.startIndex, field(n, 'body')?.startIndex ?? n.endIndex)).slice(0, 1000);
    function visit(node: Node, owner: string, depth: number) {
      if (depth > 50) throw Error('depth');
      if (node.type === 'enum_body_declarations') {
        for (const child of children(node)) visit(child, owner, depth);
        return;
      }
      const kind = node.type.replace(/_declaration$/, '');
      const isType = typeKinds.has(node.type);
      const body = field(node, 'body');
      if (node.hasError && children(node).some((c) => c.hasError && c.id !== body?.id)) return;
      const base = (id: Node) => {
        const name = id.text;
        return {
          name,
          owner,
          qualifiedName: owner ? owner + '.' + name : name,
          kind,
          line: id.startPosition.row + 1,
          comment: docText(node),
          typeParameters: value(node, 'type_parameters') || undefined,
        };
      };
      if (node.type === 'field_declaration' || node.type === 'constant_declaration') {
        for (const variable of children(node).filter((n) => n.type === 'variable_declarator')) {
          const id = nameOf(variable);
          if (!id) continue;
          const fieldType = value(node, 'type') + value(variable, 'dimensions');
          declarations.push({ ...base(id), declaration: header(node), fieldType });
        }
        return;
      }
      if (!isType && !methods.has(node.type) && node.type !== 'enum_constant') return;
      const id = nameOf(node);
      if (!id || id.isMissing) return;
      const entry: Declaration = { ...base(id), declaration: header(node) };
      if (isType) {
        const parents =
          children(node).find((c) => c.type === 'extends_interfaces') ?? field(node, 'superclass');
        function list(n: Node) {
          const t = children(n).find((c) => c.type === 'type_list');
          return children(t ?? n).map((c) => clean(c.text));
        }
        if (parents) entry.extends = list(parents);
        const impl = field(node, 'interfaces');
        if (impl) entry.implements = list(impl);
        if (node.type === 'record_declaration') entry.parameters = parameters(node);
      } else if (methods.has(node.type)) {
        entry.parameters = parameters(
          node.type === 'compact_constructor_declaration' ? node.parent!.parent! : node,
        );
        entry.signature = entry.name + '(' + entry.parameters.map((p) => p.type).join(', ') + ')';
        entry.returnType = value(node, 'type') + value(node, 'dimensions') || undefined;
      }
      declarations.push(entry);
      if (isType && body)
        for (const child of children(body)) visit(child, entry.qualifiedName, depth + 1);
    }
    for (const node of children(root)) if (typeKinds.has(node.type)) visit(node, packageName, 0);
    for (const node of root.descendantsOfType('method_invocation')) {
      const id = nameOf(node),
        args = field(node, 'arguments');
      if (id && args && !node.hasError)
        calls.push({ name: id.text, line: id.startPosition.row + 1, arity: children(args).length });
    }
    const literals: { id: string; line: number; tail?: string }[] = [];
    if (collectStrings) {
      for (const token of root.descendantsOfType('string_literal')) {
        if (token.hasError || token.endIndex - token.startIndex > 258) continue;
        const id = token.text.slice(1, -1);
        if (/^[A-Za-z0-9_.:-]+$/.test(id)) literals.push({ id, line: token.startPosition.row + 1 });
      }
      // Only a single simple variable between two literals is a pattern candidate.
      for (const node of root.descendantsOfType('binary_expression')) {
        if (node.hasError || node.endIndex - node.startIndex > 540) continue;
        const m = /^"([A-Za-z0-9_.:-]+)"\s*\+\s*[\w$]+\s*\+\s*"([A-Za-z0-9_.:-]+)"$/.exec(node.text);
        if (m && m[1].length + m[2].length >= 4)
          literals.push({ id: m[1], tail: m[2], line: node.startPosition.row + 1 });
      }
    }
    return {
      packageName,
      declarations,
      calls,
      literals,
      campaign: collectStrings ? campaignFacts(root, packageName) : [],
      partial: root.hasError,
      errors,
    };
  } finally {
    tree.delete();
  }
}
