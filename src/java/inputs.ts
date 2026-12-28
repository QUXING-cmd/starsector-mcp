import { readdirSync, realpathSync } from 'node:fs';
import { crc32, inflateRawSync } from 'node:zlib';
import { fromBufferPromise, type Entry } from 'yauzl';
import { digest, readBytes, safePath } from '../sources.js';

const mib = 1024 * 1024;
const archive = 'starsector-core/starfarer.api.zip';

export interface Input {
  path: string;
  bytes: () => Buffer;
  current: () => boolean;
}
export interface Batch {
  fingerprint?: string;
  files: Input[];
  issues: string[];
}

export async function apiZip(gameRoot: string): Promise<Batch> {
  const root = realpathSync.native(gameRoot);
  const read = () => readBytes(safePath(root, archive), 32 * mib);
  const buffer = read(),
    fingerprint = digest(buffer);
  const current = () => digest(read()) === fingerprint;
  const zip = await fromBufferPromise(buffer, {
    strictFileNames: true,
    validateEntrySizes: true,
    autoClose: false,
  });
  try {
    const entries: Entry[] = [],
      seen = new Set<string>();
    let total = 0;
    if (zip.entryCount > 8192) throw Error('ZIP 条目数超限');
    // Validate the complete directory before admitting any member. Never extract to disk.
    for await (const e of zip.eachEntry()) {
      const path = e.fileName.replace(/\/$/, '');
      const key = path.normalize('NFC').toLowerCase();
      if (
        path.length > 480 ||
        path.split('/').some((p) => !p || /[\\:\x00-\x1f]|[. ]$/.test(p)) ||
        ((e.externalFileAttributes >>> 16) & 0xf000) === 0xa000
      )
        throw Error('ZIP 路径不合法');
      if (seen.has(key)) throw Error('ZIP 成员名重复');
      seen.add(key);
      total += e.uncompressedSize;
      if (e.uncompressedSize > mib || total > 40 * mib || e.compressedSize > 32 * mib)
        throw Error('ZIP 解压预算超限');
      if (e.isEncrypted() || ![0, 8].includes(e.compressionMethod)) throw Error('ZIP 成员不支持');
      if (path.endsWith('.java') && !e.fileName.endsWith('/')) entries.push(e);
    }
    const files: Input[] = [];
    for (const e of entries) {
      const header = await zip.readLocalFileHeaderPromise(e);
      if (
        !header.fileName.equals(e.fileNameRaw) ||
        header.compressionMethod !== e.compressionMethod ||
        header.fileDataStart + e.compressedSize > buffer.length
      )
        throw Error('ZIP 文件头不匹配');
      // Enforce the advertised bound while inflating, even for corrupt size fields.
      const bytes = () => {
        const data = buffer.subarray(header.fileDataStart, header.fileDataStart + e.compressedSize);
        const raw =
          e.compressionMethod === 8
            ? inflateRawSync(data, { maxOutputLength: Math.max(1, e.uncompressedSize) })
            : data;
        if (raw.length !== e.uncompressedSize || crc32(raw) !== e.crc32) throw Error('bad ZIP member');
        return raw;
      };
      files.push({ path: archive + '!' + e.fileName, bytes, current });
    }
    return { fingerprint, files, issues: [] };
  } finally {
    zip.close();
  }
}

export function projectFiles(base: string, dirs: string[]): Batch {
  const root = realpathSync.native(base);
  const files: Input[] = [],
    issues: string[] = [];
  const seen = new Set<string>();
  let visited = 0;
  function walk(path: string, depth: number) {
    if (depth > 30 || visited > 20000 || files.length >= 4096) throw Error('project limit');
    const key = process.platform === 'win32' ? path.toLowerCase() : path;
    if (seen.has(key)) return;
    seen.add(key);
    let items;
    try {
      items = readdirSync(safePath(root, path), { withFileTypes: true });
    } catch {
      issues.push('无法读取登记目录或路径被拒绝 · ' + path);
      return;
    }
    for (const item of items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const child = path + '/' + item.name;
      if (++visited > 20000 || files.length >= 4096) throw Error('project limit');
      if (item.isSymbolicLink()) {
        issues.push('跳过链接 · ' + child);
        continue;
      }
      if (item.isDirectory()) {
        if (
          !item.name.startsWith('.') &&
          !/^(node_modules|build|dist|target|out|saves|logs)$/i.test(item.name)
        )
          walk(child, depth + 1);
      } else if (item.isFile() && item.name.endsWith('.java')) {
        const read = () => readBytes(safePath(root, child));
        let hash: string;
        files.push({
          path: child,
          bytes: () => {
            const b = read();
            hash = digest(b);
            return b;
          },
          current: () => digest(read()) === hash,
        });
      }
    }
  }
  for (const dir of dirs) walk(dir, 0);
  return { files, issues };
}
