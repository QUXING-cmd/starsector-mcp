import { closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';

const key = z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/);
const dataEncoding = z.enum(['utf-8', 'gb18030', 'windows-1252']).default('utf-8');
const text = z.string().trim().min(1).max(240);
const registration = z.strictObject({
  topic: z.enum(['shield', 'controls', 'ids', 'time', 'split', 'flux']),
  path: z
    .string()
    .max(300)
    .regex(/\.(?:java|md|ship|variant|csv|wpn|system|proj|skin)$/i),
  anchor: text,
  title: text,
  radius: z.number().int().min(0).max(12).default(4),
});
const configSchema = z.strictObject({
  legacyKnowledge: z.string().min(1).optional(),
  expectedGameVersion: text.optional(),
  gameRoot: z.string().min(1).optional(),
  gameScripts: z.boolean().default(false),
  gameDataEncoding: dataEncoding,
  cache: z.enum(['memory', 'user-local']).default('memory'),
  logs: z
    .array(
      z.strictObject({
        key,
        source: key,
        path: z
          .string()
          .min(1)
          .max(260)
          .regex(/\.log(?:\.\d{1,3})?$/i),
      }),
    )
    .max(12)
    .default([]),
  projects: z
    .array(
      z.strictObject({
        key,
        root: z.string().min(1),
        data: z.boolean().default(false),
        dataEncoding,
        javaRoots: z.array(z.string().min(1).max(240)).max(12).default([]),
        evidence: z.array(registration).max(60).default([]),
      }),
    )
    .max(16)
    .default([]),
});

export const digest = (value: string | Buffer) =>
  createHash('sha256').update(value).digest('hex').slice(0, 24);
export function readBytes(file: string, max = 1024 * 1024) {
  if (!lstatSync(file).isFile()) throw Error('not-file');
  const fd = openSync(file, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > max) throw Error('size');
    const bytes = readFileSync(fd);
    if (bytes.length > max) throw Error('size');
    return bytes;
  } finally {
    closeSync(fd);
  }
}
export function readText(file: string, max = 1024 * 1024) {
  return new TextDecoder('utf-8', { fatal: true }).decode(readBytes(file, max));
}

// The configured root is trusted. Reject symlinks, junctions, device names and ADS below it.
export function safePath(root: string, path: string) {
  let file = root;
  for (const part of path.split('/')) {
    if (
      !part ||
      /[\\:*?"<>|\x00-\x1f]|[. ]$/.test(part) ||
      /^(?:con|aux|nul|prn|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part)
    )
      throw Error('path');
    file = join(file, part);
    if (lstatSync(file).isSymbolicLink()) throw Error('link');
  }
  if (resolve(realpathSync.native(file)) !== resolve(file)) throw Error('redirect');
  return file;
}

export function readSource(root: string, path: string) {
  const file = safePath(root, path);
  if (!lstatSync(file).isFile()) throw Error('not-file');
  return readText(file);
}

export function parseConfig(file?: string) {
  const cfg = configSchema.parse(file ? JSON.parse(readText(file, 262144)) : {});
  const base = file ? dirname(resolve(file)) : process.cwd();
  const seen = new Set(['legacy', 'builtin', 'demo', 'game', 'api']);
  for (const p of cfg.projects) {
    if (seen.has(p.key)) throw Error('duplicate or reserved source key');
    seen.add(p.key);
    p.root = resolve(base, p.root);
  }
  if (cfg.legacyKnowledge) cfg.legacyKnowledge = resolve(base, cfg.legacyKnowledge);
  if (cfg.gameRoot) cfg.gameRoot = resolve(base, cfg.gameRoot);
  const aliases = new Set<string>();
  for (const log of cfg.logs) {
    if (
      aliases.has(log.key) ||
      !(log.source === 'game' ? cfg.gameRoot : cfg.projects.some((p) => p.key === log.source))
    )
      throw Error('invalid log registration');
    if (log.path.split('/').some((p) => !p || p === '.' || p === '..' || /[\\:\x00-\x1f]/.test(p)))
      throw Error('invalid log path');
    aliases.add(log.key);
  }
  return cfg;
}
export type Config = ReturnType<typeof parseConfig>;

export function cliConfig() {
  const { values } = parseArgs({ options: { config: { type: 'string' } } });
  return parseConfig(values.config);
}
