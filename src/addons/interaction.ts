import { builtin } from './native.js';
import { questionInput } from '../../packages/sdk/dist/index.js';

export const interaction = builtin('interaction', (host, add) => {
  add('askUserQuestion', 'Ask the user only for missing decisions that materially change the result. Send related questions together, as the only call. Never request secrets or authorization. If cancelled or unavailable do not retry.', questionInput.shape, (args, signal) => host.question(questionInput.parse(args), signal));
});
