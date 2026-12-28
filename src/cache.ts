import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { existsSync, mkdirSync, lstatSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { gzipSync, gunzipSync } from 'node:zlib';
import { type Config, digest, readBytes } from './sources.js';

// Local derived records only. Recheck the bytes of every source, even on cache hits.
const format = 'ss-parse-1';
const maxPacked = 48 * 1024 * 1024,
  maxUnpacked = 160 * 1024 * 1024;
export function location(cfg: Config) {
  const base = process.env.LOCALAPPDATA || process.env.XDG_CACHE_HOME || join(homedir(), '.cache');
  return join(base, 'starsector-mcp', digest(JSON.stringify(cfg)), format + '.gz');
}
export function revision(file: string) {
  try {
    const s = lstatSync(file, { bigint: true });
    return [s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');
  } catch {
    return '';
  }
}
export class Cache {
  readonly file: string;
  readonly revision: string;
  readonly stats = { mode: 'memory', state: 'off', hits: 0, misses: 0, bytes: 0 };
  private entries?: Map<string, unknown>;
  private pending?: Map<string, unknown>;
  constructor(
    cfg: Config,
    write = false,
    private force = false,
  ) {
    this.file = location(cfg);
    this.revision = cfg.cache === 'user-local' ? revision(this.file) : '';
    this.stats.mode = cfg.cache;
    if (cfg.cache === 'user-local') {
      this.stats.state = force ? 'forced' : this.revision ? 'pending' : 'cold';
      if (write) this.pending = new Map();
    }
  }
  private load() {
    this.entries = new Map();
    if (this.stats.state !== 'pending') return;
    try {
      const bytes = readBytes(this.file, maxPacked);
      this.stats.bytes = bytes.length;
      const payload = bytes.subarray(24);
      if (bytes.subarray(0, 24).toString() !== digest(payload)) throw Error();
      const parsed = JSON.parse(gunzipSync(payload, { maxOutputLength: maxUnpacked }).toString('utf8'));
      if (parsed.format !== format || !Array.isArray(parsed.records) || parsed.records.length > 24000)
        throw Error();
      this.entries = new Map(parsed.records);
      this.stats.state = 'loaded';
    } catch {
      this.stats.state = 'corrupt';
    }
  }
  get<T>(kind: string, hash: string, parse: () => T): T {
    if (this.stats.mode === 'memory') return parse();
    if (!this.entries) this.load();
    const key = kind + ':' + hash;
    let value: T;
    if (!this.force && this.entries!.has(key)) {
      value = this.entries!.get(key) as T;
      this.stats.hits++;
    } else {
      value = parse();
      this.stats.misses++;
    }
    this.pending?.set(key, value);
    return value;
  }
  release() {
    this.entries?.clear();
  }
  async publish(signal: AbortSignal) {
    if (!this.pending) throw Error('Disk cache disabled');
    signal.throwIfAborted();
    const json = JSON.stringify({ format, records: [...this.pending] });
    if (Buffer.byteLength(json) > maxUnpacked) throw Error('Cache too large');
    const payload = gzipSync(json, { level: 1 });
    const bytes = Buffer.concat([Buffer.from(digest(payload)), payload]);
    if (bytes.length > maxPacked) throw Error('Cache too large');
    const temp = this.file + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600, flush: true });
      if (digest(readBytes(temp, maxPacked)) !== digest(bytes))
        throw Error('Cache verification failed');
      await new Promise<void>((ok) => setImmediate(ok));
      signal.throwIfAborted();
      renameSync(temp, this.file);
      this.stats.bytes = bytes.length;
    } finally {
      if (existsSync(temp)) unlinkSync(temp);
    }
  }
}

// A kernel-owned local mutex disappears if the CLI exits abruptly. No TCP listener.
export async function exclusive<T>(cfg: Config, work: () => Promise<T>): Promise<T> {
  if (cfg.cache !== 'user-local') throw Error('请显式配置 cache 为 user-local');
  const file = location(cfg);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const lock = createServer((s) => s.destroy());
  const name = 'starsector-' + digest(file);
  const address =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\' + name
      : process.platform === 'linux'
        ? '\0' + name
        : join(dirname(file), 'writer.sock');
  await new Promise<void>((ok, fail) => {
    lock.once('error', () => fail(Error('缓存写入锁不可用，已有重建任务或系统不支持该锁')));
    lock.listen(address, ok);
  });
  try {
    return await work();
  } finally {
    lock.close();
  }
}
