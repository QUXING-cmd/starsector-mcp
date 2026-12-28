/** All line references are one-based, with CRLF counted as one newline. */
export interface Location {
  line: number;
  end: number;
  column?: number;
}
export interface Spec {
  values: Record<string, unknown>;
  locations: Map<string, Location>;
  comments: Location[];
  warnings: string[];
}
export const childPath = (base: string, key: string) =>
  !base
    ? key
    : /^[A-Za-z_$][\w$]*$/.test(key)
      ? base + '.' + key
      : base + '[' + JSON.stringify(key) + ']';

export function parseSpec(raw: string): Spec {
  const s = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  let i = 0,
    line = 1;
  const locations = new Map<string, Location>(),
    comments: Location[] = [],
    warnings: string[] = [];
  const fail = (why: string): never => {
    throw Error('L' + line + ' ' + why);
  };
  function space() {
    while (i < s.length) {
      const c = s[i];
      if (/\s/.test(c)) {
        if (c === '\n') line++;
        i++;
        continue;
      }
      const start = line;
      if (c === '#' || s.startsWith('//', i)) {
        while (i < s.length && s[i] !== '\n') i++;
      } else if (s.startsWith('/*', i)) {
        i += 2;
        while (i < s.length && !s.startsWith('*/', i)) {
          if (s[i++] === '\n') line++;
        }
        if (i === s.length) fail('未闭合的注释');
        i += 2;
      } else break;
      comments.push({ line: start, end: line });
    }
  }
  function quoted() {
    const quote = s[i++];
    let value = '';
    while (i < s.length) {
      let c = s[i++];
      if (c === quote) return value;
      if (c === '\n') line++;
      if (c === '\\') {
        c = s[i++];
        const escapes: Record<string, string> = {
          '"': '"',
          "'": "'",
          '\\': '\\',
          '/': '/',
          n: '\n',
          t: '\t',
          b: '\b',
          r: '\r',
          f: '\f',
        };
        if (c === 'u' && /^[0-9a-fA-F]{4}$/.test(s.slice(i, i + 4))) {
          c = String.fromCharCode(parseInt(s.slice(i, i + 4), 16));
          i += 4;
        } else if (Object.hasOwn(escapes, c)) c = escapes[c];
        else fail('未知转义');
      }
      value += c;
    }
    return fail('未闭合的字符串');
  }
  const bare = /[^\s,;{}[\]:#/"']+/y;
  function token() {
    bare.lastIndex = i;
    const t = bare.exec(s)?.[0] ?? fail('需要标识或值');
    i = bare.lastIndex;
    return t;
  }
  const isString = () => s[i] === '"' || s[i] === "'";
  const identifier = /^[\p{L}_$][\p{L}\d_$.-]*$/u;
  function value(path: string, depth: number): unknown {
    if (depth > 60 || locations.size > 100000 || path.length > 2000) fail('对象结构超过限制');
    space();
    const start = line;
    let out: unknown;
    if (s[i] === '{' || s[i] === '[') {
      const array = s[i++] === '[';
      const close = array ? ']' : '}';
      const list: unknown[] = [],
        obj: Record<string, unknown> = Object.create(null);
      space();
      while (s[i] !== close) {
        if (array) list.push(value(path + '[' + list.length + ']', depth + 1));
        else {
          const quotedKey = isString();
          const key = quotedKey ? quoted() : token();
          if (!quotedKey && !identifier.test(key)) fail('非法键');
          const full = childPath(path, key);
          if (Object.hasOwn(obj, key)) warnings.push('L' + line + ' 重复键 ' + full + '，后值用于查询');
          space();
          if (s[i++] !== ':') fail('缺少冒号');
          obj[key] = value(full, depth + 1);
        }
        space();
        if (s[i] === close) break;
        if (s[i] !== ',' && s[i] !== ';') fail('缺少逗号');
        i++;
        space();
      }
      i++;
      out = array ? list : obj;
    } else if (isString()) out = quoted();
    else {
      const t = token();
      if (t === 'null') out = null;
      else if (t === 'true' || t === 'false') out = t === 'true';
      else if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?f?$/i.test(t) && Number.isFinite(parseFloat(t)))
        out = parseFloat(t);
      else if (identifier.test(t)) out = t;
      else fail('未知值语法');
    }
    locations.set(path, { line: start, end: line });
    return out;
  }
  space();
  if (s[i] !== '{') fail('顶层应为对象');
  const values = value('', 0) as Record<string, unknown>;
  space();
  if (s[i] === ',') {
    i++;
    space();
  }
  if (i !== s.length) fail('对象后存在未解析内容');
  return { values, locations, comments, warnings };
}

export interface CsvRow {
  cells: string[];
  locations: Location[];
  line: number;
  end: number;
}
export function parseCsv(raw: string): CsvRow[] {
  const s = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const rows: CsvRow[] = [];
  let i = 0,
    line = 1,
    total = 0;
  while (i < s.length) {
    const row: CsvRow = { cells: [], locations: [], line, end: line };
    for (;;) {
      if (++total > 500000 || row.cells.length >= 512) throw Error('CSV 单元格超过限制');
      const start = line;
      let value = '';
      if (s[i] === '"') {
        i++;
        while (true) {
          if (i >= s.length) throw Error('L' + start + ' CSV 引号未闭合');
          const c = s[i++];
          if (c === '"') {
            if (s[i] !== '"') break;
            i++;
          }
          if (c === '\n') line++;
          value += c;
        }
        while (s[i] === ' ' || s[i] === '\t') i++;
        if (i < s.length && s[i] !== ',' && s[i] !== '\n')
          throw Error('L' + line + ' CSV 引号后多余字符');
      } else {
        const pos = i;
        while (i < s.length && s[i] !== ',' && s[i] !== '\n') i++;
        value = s.slice(pos, i);
      }
      row.cells.push(value);
      row.locations.push({ line: start, end: line, column: row.cells.length });
      if (s[i] !== ',') break;
      i++;
    }
    row.end = line;
    if (s[i] === '\n') {
      i++;
      line++;
    }
    rows.push(row);
  }
  return rows;
}
