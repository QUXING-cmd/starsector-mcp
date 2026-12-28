import { workspace } from '../workspace.js';
import { cliConfig } from '../sources.js';

try {
  const cfg = cliConfig();
  const { catalog: c, java, data, checks, cache, refs } = workspace(cfg);
  const graph = await refs.audit();
  await checks.ready;
  const documents = c.audit.map((item) => {
    const doc = c.files.find((d) => d.source === 'legacy' && d.path === item.path)!;
    return { ...item, hash: doc.hash, lines: doc.lines.length };
  });
  console.log(
    JSON.stringify(
      {
        snapshot: c.snapshot,
        cache: cache.stats,
        sources: c.sources,
        documents,
        data: { ...data.status(), sources: data.reports, graph },
        java: { ...java.status(), sources: java.reports },
        campaign: java.reports
          .filter((r) => r.key !== 'api' && r.key !== 'game')
          .map((r) => ({
            source: r.key,
            javaFacts: java.campaign(r.key).length,
            declaredProviders: [...data.providers(r.key)],
          })),
        legacyChecks: { ...checks.summary, details: checks.exceptions },
      },
      null,
      2,
    ),
  );
  if (java.reports.some((s) => s.state !== 'ready')) process.exitCode = 1;
  if (data.reports.some((s) => s.failed || s.issues.length)) process.exitCode = 1;
  if (c.sources.some((s) => s.state !== 'ready' && s.issues[0] !== '未配置旧库')) process.exitCode = 1;
} catch {
  console.error('无法读取本机配置，请检查 --config 和目录。');
  process.exitCode = 1;
}
