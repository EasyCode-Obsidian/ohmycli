import { defineAddon, defineTool, describeTool, type Tool, z } from '../../packages/sdk/dist/index.js';
import type { ToolRegistry } from '../tools.js';
import type { ToolDefinition } from '../types.js';

type NativeTool = Tool & { definition: ToolDefinition; handler: (args: never, signal?: AbortSignal) => unknown };

export function builtin(id: string, install: (host: ToolRegistry, add: AddTool) => void) {
  return { id, load(host: ToolRegistry) {
    const tools: NativeTool[] = [];
    const add: AddTool = (name, description, shape, execute) => {
      const tool = defineTool({ name, description, input: z.object(shape).strict(), execute: (args, context) => execute(args, context.signal) });
      const { parameters } = describeTool(tool);
      const definition = { name, description, parameters };
      tools.push({ ...tool, definition, handler: execute });
      return definition;
    };
    install(host, add);
    return defineAddon({ id: 'ohmycli.' + id, tools });
  } };
}
type AddTool = <Shape extends z.ZodRawShape>(name: string, description: string, shape: Shape,
  execute: (args: z.output<z.ZodObject<Shape>>, signal?: AbortSignal) => unknown) => ToolDefinition;
