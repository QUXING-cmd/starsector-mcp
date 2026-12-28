import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';

export async function runClient(config, run, expectLogs = false) {
  const args = [resolve('dist/mcp/server.js')];
  if (config) args.push('--config', resolve(config));
  const transport = new StdioClientTransport({ command: process.execPath, args, stderr: 'pipe' });
  const client = new Client({ name: 'm1-check', version: '1.0.0' });
  const errors = [];
  transport.stderr.on('data', (chunk) => errors.push(chunk.toString()));
  client.onerror = (err) => errors.push(err.message);
  async function call(name, args = {}) {
    const out = await client.callTool({ name, arguments: args });
    assert.ok(!out.isError, JSON.stringify(out.content));
    assert.deepEqual(out.structuredContent, JSON.parse(out.content[0].text));
    assert.ok(Buffer.byteLength(out.content[0].text) <= 12288);
    return out.structuredContent;
  }
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), [
      'ss_api',
      'ss_campaign',
      'ss_compare',
      ...(expectLogs ? ['ss_diagnose'] : []),
      'ss_evidence',
      'ss_impact',
      'ss_object',
      'ss_refs',
      'ss_search',
      'ss_status',
      'ss_validate',
    ]);
    assert.ok(tools.every((t) => t.annotations?.readOnlyHint && t.outputSchema));
    await run(call, client);
  } finally {
    await client.close();
  }
  assert.deepEqual(errors, []);
}
