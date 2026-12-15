import { builtin } from './native.js';
import { z } from 'zod';
import { textPage, nullableInt } from './arguments.js';

export const skills = builtin('skills', (host, add) => {
  const skills = host.extensions?.skills;
  if (!skills) return;
  if (skills.available) {
    add('skill_list', 'List enabled user and project skills by name and description. Read only the applicable skill with skill_read.', {}, () => {
      host.enable(['skill_read']);
      return skills.list().filter(skill => skill.enabled).map(({ name, description, scope }) => ({ name, description, scope }));
    });
    add('skill_read', 'Read the applicable skill instructions or a referenced text file inside that skill. Use nextOffset to continue a long file.', {
      name: z.string().min(1), path: z.string().nullable().prefault(null), offset: nullableInt(0, 100000000).prefault(null),
    }, a => {
      const { content, ...skill } = skills.read(a.name, a.path ?? undefined);
      const { offset, text } = textPage(content, a.offset ?? 0, 6000);
      return { ...skill, text, offset, nextOffset: offset + text.length < content.length ? offset + text.length : null };
    });
  }
});
