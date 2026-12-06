// Bundles the MCP server (src/mcp.mts) to dist/mcp.mjs and writes its static tool manifest, dist/mcp-tools.json,
// which the ArmotuSitio IDE reads to know the tools and which ones only read.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
await build({
  entryPoints: ['src/mcp.mts'], outfile: 'dist/mcp.mjs', bundle: true, minify: true, format: 'esm', platform: 'node',
  target: 'node22', legalComments: 'external', logLevel: 'warning',
  define: { __ORQUESTIVO_VERSION__: JSON.stringify(version) },
  // Bundled CommonJS dependencies still call require().
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
});
execFileSync(process.execPath, [
  'node_modules/@armotusitio/mcp-kit/dist/manifest-cli.js', 'dist/mcp.mjs', 'dist/mcp-tools.json', ...process.argv.slice(2),
], { stdio: 'inherit' });
