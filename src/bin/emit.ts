#!/usr/bin/env node

/*
 * Copyright (C) 2026 SPORT-SERVICE RS★R
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

import { Command } from 'commander';
import { runMcpServer } from '../mcp/server.js';
import { createCliContextResolver } from '../cli/context.js';
import { registerProfileCommands } from '../cli/commands/profile.js';
import { registerNewCommand } from '../cli/commands/new.js';
import { registerNewTermCommand } from '../cli/commands/new-term.js';
import { registerUpdateTermCommand } from '../cli/commands/update-term.js';
import { registerDeleteTermCommand } from '../cli/commands/delete-term.js';
import { registerPullCommands } from '../cli/commands/pull.js';
import { registerPushCommand } from '../cli/commands/push.js';
import { registerPreviewCommand } from '../cli/commands/preview.js';
import { registerPublishCommand } from '../cli/commands/publish.js';
import { registerDiscardDraftCommand } from '../cli/commands/discard-draft.js';
import { registerStatusInitCommands } from '../cli/commands/status.js';
import { registerDeleteCommand } from '../cli/commands/delete.js';
import { registerConflictsCommand } from '../cli/commands/conflicts.js';
import { registerDoctorCommand } from '../cli/commands/doctor.js';
import {
  registerDeleteMediaCommand,
  registerMediaSearchCommand,
  registerPruneMediaCommand,
  registerPushMediaCommand,
} from '../cli/commands/media.js';
import { registerArticleSearchCommand } from '../cli/commands/article-search.js';
import { registerSnapshotCommand } from '../cli/commands/snapshot.js';
import { getPackageVersion } from '../utils/version.js';

export const program = new Command();

program
  .name('emit')
  .description('AI-First Local Workspace & Sync Tool for EmDash (Cloudflare Workers + D1)')
  .version(getPackageVersion())
  .option(
    '--offline',
    'Fail-closed offline mode: block all outbound HTTP requests (same as EMIT_OFFLINE=1)',
  );

program.hook('preAction', (thisCommand) => {
  const opts = thisCommand.optsWithGlobals() as { offline?: boolean };
  if (opts.offline) {
    process.env.EMIT_OFFLINE = '1';
  }
});

const resolveContext = createCliContextResolver();

// Register modular commands
registerProfileCommands(program);
registerNewCommand(program, resolveContext);
registerNewTermCommand(program, resolveContext);
registerUpdateTermCommand(program, resolveContext);
registerDeleteTermCommand(program, resolveContext);
registerPullCommands(program, resolveContext);
registerPushCommand(program, resolveContext);
registerPreviewCommand(program, resolveContext);
registerPublishCommand(program, resolveContext);
registerDiscardDraftCommand(program, resolveContext);
registerStatusInitCommands(program, resolveContext);
registerDeleteCommand(program, resolveContext);
registerConflictsCommand(program, resolveContext);
registerDoctorCommand(program, resolveContext);
registerMediaSearchCommand(program, resolveContext);
registerPushMediaCommand(program, resolveContext);
registerDeleteMediaCommand(program, resolveContext);
registerPruneMediaCommand(program, resolveContext);
registerArticleSearchCommand(program, resolveContext);
registerSnapshotCommand(program, resolveContext);

// emit mcp
program
  .command('mcp')
  .description('Run Emit as an MCP stdio server for AI agents (Antigravity, Claude Code)')
  .option('-w, --workspace <path>', 'Path to workspace directory')
  .action(async (options: { workspace?: string }) => {
    await runMcpServer({ workspaceRoot: options.workspace });
  });

export function runCli(argv = process.argv): void {
  program.parse(argv);
}

// Auto-run if executed directly as a script
const isDirectExecution =
  process.argv[1] &&
  (process.argv[1].endsWith('emit.js') ||
    process.argv[1].endsWith('emit.ts') ||
    process.argv[1].endsWith('emit'));

if (isDirectExecution) {
  runCli();
}
