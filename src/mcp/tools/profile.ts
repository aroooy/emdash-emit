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

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { loadProfilesFile, findProfileByDirectory } from '../../utils/profile.js';
import { cwdMatchedProfileName } from '../../utils/profile-resolution.js';
import { formatToolError } from '../tool-errors.js';

export interface ProfileToolOptions {
  getActiveOverride: () => string | undefined;
  setActiveOverride: (name: string | undefined) => void;
  /**
   * Custom profiles.yaml path forwarded from createMcpServer. When set, profile tools read and
   * write exactly the same file the sync tools resolve against, so an embedded server never
   * reports profiles it cannot actually use.
   */
  profilesPath?: string;
}

export function registerProfileTools(server: McpServer, options: ProfileToolOptions): void {
  // profile_list: List available profiles and which one resolves here
  server.tool(
    'profile_list',
    'List configured site profiles from the Emit profiles file (~/.config/emit/profiles.yaml by default), showing their origin URLs, workspace roots, and how they resolve for this server.',
    {},
    async () => {
      try {
        const data = loadProfilesFile(options.profilesPath);
        const sessionProfile = options.getActiveOverride();
        /**
         * v0.2.6 R10: profiles.yaml has no global `active` selection anymore. An agent decides which
         * site it will write to from three honest facts: the profile a command run in this server's
         * working directory resolves to, any profile switched for this session, and the list itself.
         */
        const names = Object.keys(data.profiles);
        const matchedName = cwdMatchedProfileName(names, (name) => {
          const workspace = data.profiles[name].workspace;
          if (!workspace) return false;
          return findProfileByDirectory(process.cwd(), options.profilesPath)?.name === name;
        });
        const profiles = names.map((name) => ({
          name,
          origin: data.profiles[name].origin,
          workspace: data.profiles[name].workspace,
          matchesCwd: name === matchedName,
        }));

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  resolvedByDirectory: matchedName,
                  ...(sessionProfile ? { sessionProfile } : {}),
                  profiles,
                  _meta: {
                    resolvedByDirectory: matchedName,
                    ...(sessionProfile ? { sessionProfile } : {}),
                    profilesPath: options.profilesPath || '~/.config/emit/profiles.yaml',
                  },
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (error) {
        return formatToolError(error);
      }
    },
  );

  // profile_switch: Switch active profile for this session only
  server.tool(
    'profile_switch',
    'Switch the active site profile for the current MCP session when managing multiple EmDash instances. Session-scoped only: it never writes to profiles.yaml.',
    {
      name: z.string().describe('Profile name to switch to'),
    },
    async (args) => {
      try {
        const data = loadProfilesFile(options.profilesPath);
        if (!data.profiles[args.name]) {
          // Marked as a tool error so clients/agents can branch on isError instead of scraping text.
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: `❌ Profile "${args.name}" not found. Available profiles: ${Object.keys(data.profiles).join(', ') || 'none'}.`,
              },
            ],
          };
        }

        options.setActiveOverride(args.name);

        const p = data.profiles[args.name];
        return {
          content: [
            {
              type: 'text',
              text: `✅ Switched active profile to "${args.name}" for this MCP session (origin: ${p.origin}, workspace: ${p.workspace}).`,
            },
          ],
        };
      } catch (error) {
        return formatToolError(error);
      }
    },
  );
}
