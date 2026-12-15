import { builtin } from './native.js';
import { taskStateShape } from './arguments.js';

export const task = builtin('task', (host, add) => {
  add('task_update', 'Replace the explicit execution state. Keep unfinished work, acceptance criteria, and open questions. This cannot overwrite the original user directives.', taskStateShape, a => {
    host.validateTaskState(a);
    return host.saveTaskState(a);
  });
});
