import { z } from 'zod';
import { closeSync, fstatSync, openSync, readSync, lstatSync, realpathSync } from 'node:fs';
import { digest, safePath, type Config } from '../sources.js';
import { paginate, pageInput } from '../data/access.js';

export const diagnoseInput = {
  log: z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,39}$/)
    .describe('仅允许配置中 logs 的别名'),
  maxBytes: z.number().int().min(256).max(1048576).default(524288),
  ...pageInput,
};
type Input = z.output<z.ZodObject<typeof diagnoseInput>>;

// Output is assembled solely from these constants, counters, and registered aliases.
// Never forward log text, free-form exception messages, paths, tokens or stack frames.
const rules = [
  [
    'LOG_FORMAT',
    /UnknownFormatConversionException|MissingFormatArgumentException|IllegalFormat\w*Exception|DuplicateFormatFlagsException/i,
    '格式化参数或百分号不合法',
    '核对船插提示中的 %、占位符和参数数量。',
  ],
  [
    'LOG_CLASS',
    /ClassNotFoundException|NoClassDefFoundError|could not (?:find|load) class/i,
    '实现类或运行依赖不可用',
    '核对完整类名、mod_info 的 jars、编译产物和依赖版本。',
  ],
  [
    'LOG_VERSION',
    /UnsupportedClassVersionError|NoSuchMethodError|AbstractMethodError|NoSuchFieldError/i,
    '字节码或接口版本可能不兼容',
    '核对目标游戏、JRE 与编译时 API 版本。',
  ],
  [
    'LOG_PARSE',
    /JSONException|JsonParseException|NumberFormatException|error (?:loading|parsing).*?\.csv|malformed csv/i,
    '对象语法、表列或数值解析异常',
    '运行 ss_validate，核对失败文件、列名、引号与编码。',
  ],
  [
    'LOG_RESOURCE',
    /FileNotFoundException|NoSuchFileException|(?:missing|not found|failed to load|unknown) (?:sprite|texture|weapon|ship|hull|projectile|system|variant|resource)/i,
    '资源或对象引用可能失效',
    '核对素材路径、挂载来源和 ID，结合 ss_object 与 ss_refs。',
  ],
  [
    'LOG_COMPILE',
    /CompileException|compilation failed|JaninoRuntimeException/i,
    '运行时脚本编译异常',
    '复核源码声明、导入、语言版本和编译方式。',
  ],
  [
    'LOG_NULL',
    /NullPointerException/i,
    '可能使用了空对象',
    '在本机原日志查看最内层的首个项目栈帧，核对初始化与离场。',
  ],
  [
    'LOG_MEMORY',
    /OutOfMemoryError/i,
    '可能出现内存不足',
    '检查内存记录与复现环境，不能据此认定具体 Mod 负责。',
  ],
  [
    'LOG_AUDIO',
    /\b(?:music|audio|sound)\b|OpenAL|MusicPlayer|SoundPlayer|MusicManager|SoundSystem/i,
    '音频子系统相关异常',
    '核对音频设备、资源和异常链，不要仅凭时间关联到某艘船。',
  ],
  ['LOG_OTHER', /./, '未归类的错误记录', '在本机对照相应行和完整异常链。'],
] as const;

function readWindow(root: string, relative: string, limit: number) {
  const path = safePath(realpathSync.native(root), relative);
  if (!lstatSync(path).isFile()) throw Error();
  const fd = openSync(path, 'r');
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw Error();
    const offset = Math.max(0, st.size - limit);
    const buf = Buffer.alloc(st.size - offset);
    const n = readSync(fd, buf, 0, buf.length, offset);
    if (n !== buf.length || fstatSync(fd).size !== st.size) throw Error();
    const start = offset ? buf.indexOf(10) + 1 : 0;
    const text = offset && start === 0 ? '' : buf.subarray(start).toString('utf8');
    return { text, offset: offset + (offset && !start ? n : start), clipped: offset > 0, bytes: n };
  } finally {
    closeSync(fd);
  }
}
export function diagnose(cfg: Config, q: Input) {
  const reg = cfg.logs.find((l) => l.key === q.log);
  const root =
    reg?.source === 'game' ? cfg.gameRoot : cfg.projects.find((p) => p.key === reg?.source)?.root;
  const unavailable = {
    status: 'unavailable',
    snapshot: 'none',
    items: [],
    reason: '别名未配置或日志不可安全读取。',
  };
  if (!reg || !root) return unavailable;
  let sample;
  try {
    sample = readWindow(root, reg.path, q.maxBytes);
  } catch {
    return unavailable;
  }
  const { text, ...window } = sample;
  const snapshot = digest(JSON.stringify([reg.key, window, text]));
  const rows: Record<string, unknown>[] = [];
  let event: { line: number; end: number; index: number; level: string; causes: number } | undefined;
  let capped = false;
  function flush() {
    if (!event) return;
    const [rule, , candidate, action] = rules[event.index];
    rows.push({
      rule,
      candidate,
      action,
      confidence: 'hypothesis',
      evidence: {
        log: reg!.key,
        level: event.level,
        line: event.line,
        end: event.end,
        causes: event.causes,
      },
    });
    event = undefined;
  }
  let count = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.slice(0, 8192);
    count++;
    const level = line.match(/\b(FATAL|ERROR|WARN|INFO|DEBUG|TRACE)\b/)?.[1];
    const cause = /^\s*Caused by:/i.test(line);
    const exception = /^\s*(?:Exception in thread .*? )?(?:[\w$]+\.)+[\w$]*(?:Exception|Error)\b/.test(
      line,
    );
    if (!cause && (level || (!event && exception))) {
      flush();
      if (rows.length >= 500) {
        capped = true;
        break;
      }
      if (level !== 'FATAL' && level !== 'ERROR' && !exception) continue;
      event = {
        line: count,
        end: count,
        index: rules.length - 1,
        level: level === 'FATAL' ? 'fatal' : 'error',
        causes: 0,
      };
    }
    if (!event && cause)
      event = { line: count, end: count, index: rules.length - 1, level: 'fragment', causes: 0 };
    if (!event) continue;
    if (cause) event.causes++;
    if (cause || exception || event.line === count) {
      const index = rules.findIndex((r) => r[1].test(line));
      if (index >= 0 && index < rules.length - 1) event.index = index;
      event.end = count;
    }
  }
  flush();
  return paginate(
    snapshot,
    q,
    rows,
    (x) => x,
    window.clipped || capped ? 'partial' : 'ok',
    ['仅限指定窗口，行号相对首个完整行。异常类别是排查线索，无法证明归属。'],
    { window, redacted: true, capped },
  );
}
