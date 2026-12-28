/** Copy to .local/exam/room/ask.mjs before running an isolated practical round. */
import { runClient } from '../../../test/client.mjs';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
process.chdir(fileURLToPath(new URL('../../../', import.meta.url)));
const [name, ...fields] = process.argv.slice(2);
const args = Object.fromEntries(
  fields.map((x) => {
    const k = x.indexOf('=');
    const v = x.slice(k + 1);
    return [x.slice(0, k), /^(depth|limit|contextLines)$/.test(x.slice(0, k)) ? Number(v) : v];
  }),
);
await runClient('examples/demo.config.json', async (call) => {
  const start = performance.now();
  const response = await call(name, args);
  const text = JSON.stringify(response);
  appendFileSync(
    '.local/exam/steps.jsonl',
    JSON.stringify({
      name,
      args,
      ms: performance.now() - start,
      bytes: Buffer.byteLength(text),
      status: response.status,
    }) + '\n',
  );
  console.log(text);
});
