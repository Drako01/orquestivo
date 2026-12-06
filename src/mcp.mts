// MCP server of Orquestivo: the static CI/CD audit of the Control Center, offered as a read-only tool to Lola
// (ArmotuSitio IDE) and any MCP client. Generating, applying and undoing improvements stays in the Control Center for now.
import { glob, readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { defineServer, defineTool, serveStdio, ToolError, type ServerDefinition } from '@armotusitio/mcp-kit';
import { summarizeAudit } from './core/recommendations.js';
import type { Analysis, Finding } from './core/types.js';
import { detectProvider, discoveryPatterns } from './providers/registry.js';
import { ANALYSIS_LIMITS } from './ui/settings.js';

/** The extension's version, set by the build from package.json. */
declare const __ORQUESTIVO_VERSION__: string;

const SKIPPED_FOLDERS = new Set(['node_modules', '.git']);
const maxFiles = ANALYSIS_LIMITS.maxFiles.fallback;
const maxFileBytes = ANALYSIS_LIMITS.maxFileBytes.fallback;

interface AnalyzeInput { folder?: string }
interface FileReport {
  path: string;
  provider: string;
  syntaxValid: boolean;
  findings: Pick<Finding, 'code' | 'severity' | 'category' | 'line' | 'message' | 'recommendation'>[];
}

/** Project-relative CI files of every provider, sorted, skipping dependency and Git folders. */
async function discover(root: string, folder: string, signal: AbortSignal): Promise<{ files: string[]; found: number }> {
  const files = new Set<string>();
  const prefix = folder ? folder.replace(/\\/g, '/').replace(/\/+$/, '') + '/' : '';
  for await (const match of glob(discoveryPatterns.map((pattern) => prefix + pattern), {
    cwd: root,
    exclude: (name) => SKIPPED_FOLDERS.has(basename(name)),
  })) {
    signal.throwIfAborted();
    const path = match.replace(/\\/g, '/');
    if (detectProvider(path)) files.add(path);
  }
  return { files: [...files].sort((a, b) => a.localeCompare(b)).slice(0, maxFiles), found: files.size };
}

const server = defineServer({
  name: 'orquestivo',
  version: __ORQUESTIVO_VERSION__,
  // Widened until @armotusitio/mcp-kit 0.1.2, which types tool outputs for exactOptionalPropertyTypes.
  tools: [
    defineTool<AnalyzeInput, Record<string, unknown>>({
      name: 'orquestivo_analyze_pipelines',
      description:
        'Audits the CI/CD files of the project (GitHub Actions, GitLab CI, Azure Pipelines, Jenkins) with static rules and returns each finding with its severity, line and recommendation. No pipeline is run.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          folder: { type: 'string', maxLength: 512, description: 'Project-relative folder to audit, for one project inside a monorepo. The whole project when omitted.' },
        },
        additionalProperties: false,
      },
      timeoutMs: 2 * 60_000,
      run: async (input, context) => {
        const folder = input.folder ?? '';
        if (folder) await context.resolvePath(folder);
        const { files, found } = await discover(context.root, folder, context.signal);
        const analyses: { path: string; provider: string; analysis: Analysis }[] = [];
        for (const path of files) {
          context.signal.throwIfAborted();
          // Refuses links that leave the project.
          const absolute = await context.resolvePath(path);
          const provider = detectProvider(path);
          if (!provider) continue;
          if ((await stat(absolute)).size > maxFileBytes) {
            throw new ToolError('EXT_ORQUESTIVO_FILE_TOO_LARGE', `${path} is larger than ${maxFileBytes} bytes; audit it in the Control Center.`);
          }
          const analysis = provider.analyze(await readFile(absolute, 'utf8'));
          analyses.push({ path, provider: provider.id, analysis });
        }
        const audit = summarizeAudit({
          trusted: true, scanned: true, truncated: found > files.length,
          files: analyses.map(({ analysis }) => ({ result: analysis })),
        });
        const reports: FileReport[] = analyses.map(({ path, provider, analysis }) => ({
          path, provider, syntaxValid: analysis.syntaxValid,
          findings: analysis.findings.map(({ code, severity, category, line, message, recommendation }) => ({ code, severity, category, line, message, recommendation })),
        }));
        const summary = [
          `${reports.length} CI/CD file(s) audited${found > files.length ? ` (first ${files.length} of ${found})` : ''}; status ${audit.status}, ${audit.needsAttention} item(s) need attention. Static rules only: no pipeline was run.`,
          ...reports.flatMap((report) => report.findings.map((finding) => `- ${report.path}:${finding.line} ${finding.severity} ${finding.code}: ${finding.message}`)),
        ].join('\n');
        return { summary, data: { audit, files: reports } };
      },
    }),
  ] as unknown as ServerDefinition['tools'],
});

export default server;

if (process.argv[2] === 'mcp') void serveStdio(server);
