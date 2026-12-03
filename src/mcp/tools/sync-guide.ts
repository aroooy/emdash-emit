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

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { getEmitGuide, type EmitGuideTopic } from '../../presentation/guide.js';
import { formatToolError } from '../tool-errors.js';

export function registerSyncGuideTool(server: McpServer): void {
  server.tool(
    'sync_guide',
    'Return the Emit Authoring & Search Guide (0-HTTP, no workspace required). Use when you need the 3-universe data visibility map, Golden Path workflows (authoring, batch translation, article/media search, media reset), Guard G1-G25 rules, or timeout recovery steps without cluttering tool calls.',
    {
      topic: z
        .enum(['all', 'authoring', 'search', 'media', 'guards', 'troubleshooting'])
        .optional()
        .describe('Section to return (defaults to "all")'),
    },
    async (args) => {
      try {
        const topic = (args.topic ?? 'all') as EmitGuideTopic;
        return {
          content: [{ type: 'text', text: getEmitGuide(topic) }],
        };
      } catch (error) {
        return formatToolError(error);
      }
    },
  );
}
