import { workspace } from './workspace.js';
import { filesystem } from './filesystem.js';
import { git } from './git.js';
import { memory } from './memory.js';
import { context } from './context.js';
import { task } from './task.js';
import { web } from './web.js';
import { terminal } from './terminal.js';
import { background } from './background.js';
import { skills } from './skills.js';
import { mcp } from './mcp.js';
import { interaction } from './interaction.js';
import { discovery } from './discovery.js';

export const bundled = [workspace, filesystem, git, memory, context, task, web, terminal, background, skills, mcp, interaction, discovery];
