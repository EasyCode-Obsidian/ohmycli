import { builtin } from './native.js';
import { z } from 'zod';
import { HarnessError } from '../types.js';

export const mcp = builtin('mcp', (host, add) => {
  const mcp = host.extensions?.mcp;
  if (!mcp) return;
  const enabled = mcp.list().filter(entry => entry.enabled && (host.commandsAllowed || entry.transport === 'http'));
  if (mcp.available && enabled.length) {
    const names = enabled.map(entry => entry.name) as [string, ...string[]];
    const server = z.enum(names);
    add('mcp_tools', 'List tools for a configured MCP server. Pass a specific tool to inspect its input schema. Continue with nextCursor when present.', {
      server, cursor: z.string().nullable().prefault(null), tool: z.string().nullable().prefault(null),
    }, async (a, signal) => {
      const result = await mcp.listTools(a.server, a.cursor ?? undefined, a.tool ?? undefined, signal);
      host.enable(['mcp_call']);
      return result;
    });
    add('mcp_call', 'Call a configured MCP tool with a specific name and arguments from its schema. The arguments field is a JSON-encoded object.', {
      server, tool: z.string().min(1), arguments: z.string().prefault('{}'),
    }, async (a, signal) => {
      let args: unknown;
      try { args = JSON.parse(a.arguments); } catch { throw new HarnessError('INVALID_ARGUMENTS', 'MCP arguments must be a JSON object.'); }
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw new HarnessError('INVALID_ARGUMENTS', 'MCP arguments must be a JSON object.');
      return await mcp.call(a.server, a.tool, args as Record<string, unknown>, signal);
    });
  }
});
