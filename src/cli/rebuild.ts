import { parseArgs } from 'node:util';
import { parseConfig } from '../sources.js';
import { rebuild } from '../workspace.js';
const abort = new AbortController();
process.on('SIGINT', () => abort.abort());
process.on('SIGTERM', () => abort.abort());
try {
  const { values } = parseArgs({ options: { config: { type: 'string' }, force: { type: 'boolean' } } });
  const stats = await rebuild(parseConfig(values.config), abort.signal, values.force);
  console.log(JSON.stringify(stats));
} catch (err) {
  console.error(
    abort.signal.aborted
      ? '已取消，未切换快照。'
      : err instanceof Error && /^[\u4e00-\u9fff]/.test(err.message)
        ? err.message
        : '重建失败，请检查配置和缓存目录。',
  );
  process.exitCode = 1;
}
