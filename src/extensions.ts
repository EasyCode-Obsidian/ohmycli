import { InstructionPacks } from './instruction-packs.js';
import { McpServers } from './mcp.js';
import { Skills } from './skills.js';
import type { ScopePaths } from './scopes.js';

export class Extensions {
  readonly skills: Skills;
  readonly instructionPacks: InstructionPacks;
  readonly mcp: McpServers;

  constructor(readonly paths: ScopePaths) {
    this.skills = new Skills(paths);
    this.instructionPacks = new InstructionPacks(paths);
    this.mcp = new McpServers(paths);
  }

  async reload(): Promise<void> {
    this.skills.reload();
    this.instructionPacks.reload();
    await this.mcp.reload();
  }

  close(): Promise<void> { return this.mcp.close(); }
}
