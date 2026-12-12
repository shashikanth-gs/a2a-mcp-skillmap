#!/usr/bin/env node
// Packed-tarball check: what `npm publish` would upload must install into an
// empty project and work there. Steps:
//   1. `npm pack` the repository (the `dist` build must exist).
//   2. `npm install` the tarball into a fresh temporary directory.
//   3. Run the installed binary with `--help`.
//   4. Start a local A2A agent, launch the installed binary as an MCP stdio
//      server, and do `initialize`, `tools/list` and one tool call with the
//      MCP SDK that was installed as the package's own dependency.
// Runs on Linux, macOS and Windows. No network access beyond the npm registry.
import { execFileSync, fork } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const run = (command, args, cwd) =>
  execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
// npm is a .cmd shim on Windows and needs a shell there; quote for it.
const npm = (args, cwd) =>
  process.platform === 'win32'
    ? execFileSync('npm.cmd ' + args.map((arg) => `"${arg}"`).join(' '), {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'inherit'],
        shell: true,
      })
    : run('npm', args, cwd);

if (!existsSync(join(root, 'dist', 'cli', 'index.js'))) {
  throw new Error('dist/ is missing: run `npm run build` first');
}

const work = mkdtempSync(join(tmpdir(), 'skillmap-pack-'));
let agent;
try {
  const packed = JSON.parse(npm(['pack', '--json', '--pack-destination', work], root));
  const tarball = join(work, packed[0].filename);
  const files = packed[0].files.map((file) => file.path);
  for (const required of ['dist/cli/index.js', 'dist/index.js', 'dist/index.d.ts', 'README.md']) {
    if (!files.includes(required)) throw new Error('The package lacks ' + required);
  }
  const stray = files.filter((file) => /^(src|tests|scripts|\.github)\//.test(file));
  if (stray.length > 0) throw new Error('The package contains ' + stray.join(', '));
  console.log(`packed ${packed[0].filename}: ${files.length} files`);

  const project = join(work, 'project');
  mkdirSync(project);
  writeFileSync(join(project, 'package.json'), '{"name":"pack-smoke","private":true}\n');
  npm(['install', '--no-audit', '--no-fund', tarball], project);

  const bin = join(project, 'node_modules', manifest.name, manifest.bin[manifest.name]);
  const help = run(process.execPath, [bin, '--help'], project);
  if (!help.includes('--a2a-url')) throw new Error('--help did not list --a2a-url');
  console.log('installed binary answers --help');

  agent = fork(join(root, 'tests', 'e2e', 'sdk-agent.mjs'), ['{}'], { silent: true });
  const port = await new Promise((resolvePort, reject) => {
    agent.once('error', reject);
    agent.once('exit', (code) => reject(new Error('The test agent exited with ' + code)));
    agent.on('message', (message) => message.type === 'ready' && resolvePort(message.port));
  });

  // The client below runs inside the temporary project, so it resolves the
  // MCP SDK from the installed package's dependencies and nothing from the repo.
  const client = join(project, 'client.mjs');
  writeFileSync(
    client,
    `import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const [bin, url, version] = process.argv.slice(2);
const client = new Client({ name: 'pack-smoke', version: '1.0.0' });
await client.connect(
  new StdioClientTransport({ command: process.execPath, args: [bin, '--a2a-url', url] }),
);
const server = client.getServerVersion();
if (server?.version !== version) throw new Error('Unexpected server version ' + server?.version);
const { tools } = await client.listTools();
const names = tools.map((tool) => tool.name);
for (const name of ['Reference_SDK_Agent__chat', 'task_status', 'task_reply']) {
  if (!names.includes(name)) throw new Error('Missing tool ' + name + ' in ' + names.join(', '));
}
const result = await client.callTool({
  name: 'Reference_SDK_Agent__chat',
  arguments: { message: 'packed' },
});
if (result.structuredContent?.text !== 'echo: packed') {
  throw new Error('Unexpected result ' + JSON.stringify(result));
}
await client.close();
console.log('initialize, tools/list and a tool call succeed: ' + names.join(', '));
`,
  );
  process.stdout.write(
    run(process.execPath, [client, bin, 'http://127.0.0.1:' + port, manifest.version], project),
  );
  console.log('pack smoke check passed for ' + pathToFileURL(tarball).href.split('/').pop());
} finally {
  agent?.kill();
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
