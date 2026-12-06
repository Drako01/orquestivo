const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, realpathSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

// dist/mcp.mjs is built by `npm test` (scripts/build-mcp.mjs) before the suites run.
const loadServer = async () => (await import('../dist/mcp.mjs')).default;
const pin = 'a'.repeat(40);
const workflow = 'name: CI\non: [push]\njobs:\n  verify:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: npm test\n';
const healthy = 'name: CI\non: [push, pull_request]\npermissions:\n  contents: read\njobs:\n  verify:\n    runs-on: ubuntu-latest\n    timeout-minutes: 10\n    steps:\n      - uses: actions/checkout@' + pin + '\n      - run: npm test\n';

function project() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orquestivo-mcp-')));
  const put = (path, text) => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), text); };
  put('.github/workflows/ci.yml', workflow);
  put('apps/web/.github/workflows/ok.yml', healthy);
  put('node_modules/dep/.github/workflows/ci.yml', workflow);
  return root;
}
const context = (root) => ({
  root, locale: 'en', signal: new AbortController().signal, progress: async () => {},
  resolvePath: async (relative) => {
    if (relative.startsWith('..')) throw Object.assign(new Error('outside'), { code: 'EXT_KIT_PATH_OUTSIDE_PROJECT' });
    return join(root, relative);
  },
});

test('the MCP manifest declares one read-only tool and matches the bundled server', async () => {
  const manifest = JSON.parse(readFileSync(join(__dirname, '../dist/mcp-tools.json'), 'utf8'));
  assert.deepEqual(manifest.tools.map((tool) => [tool.name, tool.annotations.readOnlyHint, tool.annotations.destructiveHint, tool.annotations.openWorldHint]),
    [['orquestivo_analyze_pipelines', true, false, false]]);
  const pkg = JSON.parse(readFileSync(join(__dirname, '../package.json'), 'utf8'));
  assert.deepEqual(pkg.armotusitio.mcp, { protocol: 1, command: 'node', args: ['dist/mcp.mjs', 'mcp'], tools: 'dist/mcp-tools.json' });
  assert.equal(manifest.server.version, pkg.version);
});

test('analyze_pipelines audits every project CI file, skips dependencies and never claims a run', async () => {
  const root = project();
  try {
    const [tool] = (await loadServer()).tools;
    const result = await tool.run({}, context(root));
    assert.deepEqual(result.data.files.map((file) => [file.path, file.provider]),
      [['.github/workflows/ci.yml', 'github-actions'], ['apps/web/.github/workflows/ok.yml', 'github-actions']]);
    assert.ok(result.data.files[0].findings.some((finding) => finding.code === 'ACTION_NOT_PINNED'));
    assert.deepEqual(result.data.files[1].findings, []);
    assert.equal(result.data.audit.status, 'attention');
    assert.match(result.summary, /no pipeline was run/);
    const scoped = await tool.run({ folder: 'apps/web' }, context(root));
    assert.deepEqual(scoped.data.files.map((file) => file.path), ['apps/web/.github/workflows/ok.yml']);
    await assert.rejects(tool.run({ folder: '../outside' }, context(root)), { code: 'EXT_KIT_PATH_OUTSIDE_PROJECT' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
