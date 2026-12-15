import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { z } from 'zod';
import { capabilities, commandNames, slots } from '../../packages/sdk/dist/index.js';
import { reserved } from '../addons/catalog.js';
import { SLASH_COMMANDS } from '../ui/commands.js';
import { HarnessError } from '../types.js';

const identifier = z.string().regex(/^[a-zA-Z][\w-]{0,63}$/);
export const addonId = z.string().regex(/^(?!ohmycli\.)(?!con\.|prn\.|aux\.|nul\.|com\d\.|lpt\d\.)[a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)+$/).max(100);
const label = z.string().trim().min(1).max(300).regex(/^[^\u0000-\u001f\u007f-\u009f]+$/);
const command = z.object({
  name: identifier, title: label, aliases: z.array(identifier).max(12).optional(), description: label.optional(),
  usage: label.optional(), examples: z.array(label).max(12).optional(), completions: z.array(label).max(64).optional(),
});
const tool = z.object({name: identifier, description: z.string().min(1).max(4096), parameters: z.record(z.string(), z.unknown())
  .refine(schema => schema.type === 'object', 'Use an object input schema'),
  activation: z.enum(['always','auto','lazy','manual','disabled']).default('lazy'),
  keywords: z.array(label).max(80).default([]), capabilities: z.array(label).max(50).default([])});
export const manifestSchema = z.object({
  id: addonId, name: label, version: z.string().regex(/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/), description: label, author: label.optional(),
  apiVersion: z.literal('1'), main: z.string().regex(/^(?:\.\/)?(?:[\w-]+\/)*[\w-]+\.m?js$/),
  permissions: z.array(z.enum(capabilities)).default([]), activationEvents: z.array(z.literal('onReady')).max(1).default([]),
  contributes: z.object({
    tools: z.array(tool).max(250).default([]), commands: z.array(command).max(80).default([]),
    views: z.array(z.enum(slots)).default([]), theme: z.record(identifier,z.string().regex(/^#[a-f0-9]{6}$/i)).default({}),
    keybindings: z.record(z.string().regex(/^ctrl\+[a-z]$/), identifier).default({}),
    settings: z.record(identifier, z.object({title: label, default: z.union([z.string(), z.number(), z.boolean()])})).default({}),
  }),
}).superRefine(({contributes, permissions}, context) => {
  const fail = (message: string) => context.addIssue({code:'custom', message});
  const names = new Set(reserved);
  for (const {name} of contributes.tools) {
    if (names.has(name)) fail('Duplicate or reserved tool: ' + name);
    names.add(name);
  }
  const commands = new Set(SLASH_COMMANDS().map(item => item.name.slice(1)));
  for (const name of contributes.commands.flatMap(commandNames)) {
    if (commands.has(name.toLowerCase())) fail('Duplicate or reserved command: ' + name);
    commands.add(name.toLowerCase());
  }
  for (const { completions } of contributes.commands) {
    if (completions && new Set(completions).size !== completions.length) fail('Duplicate command completion');
  }
  if (contributes.views.length && !permissions.includes('ui')) fail('Missing ui permission');
  if (contributes.views.includes('layout') && !permissions.includes('ui.layout')) fail('Missing ui.layout permission');
  if (Object.keys(contributes.theme).length && !permissions.includes('ui.theme')) fail('Missing ui.theme permission');
  for (const [key, command] of Object.entries(contributes.keybindings)) {
    if (/^ctrl\+[abcegijlotuwy]$/.test(key) || !contributes.commands.some(item => commandNames(item).includes(command))) fail('Invalid binding: ' + key);
  }
});
export type Manifest = z.infer<typeof manifestSchema>;
export type Contribution = Manifest['contributes']['tools'][number];
export type Bundle = { manifest: Manifest; code: string; digest: string };
export function bundle(input: unknown, code: string): Bundle {
  const manifest = manifestSchema.parse(input);
  if (!code.trim() || Buffer.byteLength(code) > 8_388_608) throw new HarnessError('ADDON_INVALID', 'Expected a single JS bundle up to 8 MiB');
  const digest = createHash('sha256').update(JSON.stringify(manifest)).update('\0').update(code).digest('hex');
  return { manifest, code, digest };
}
export function fileIn(directory: string, path: string, limit = 1_048_576) {
  let current = directory;
  for (const part of path.replace(/^\.\//, '').split('/')) {
    if (!part || part === '..' || part.includes(sep) || !lstatSync(current).isDirectory()) throw new Error('Invalid addon path');
    current = join(current, part);
  }
  const file = lstatSync(current);
  if (!file.isFile() || file.size > limit) throw new Error('Invalid addon file: ' + path);
  return readFileSync(current, 'utf8');
}
export function readBundle(directory: string): Bundle {
  const source = manifestSchema.parse(JSON.parse(fileIn(directory, 'addon.json')));
  return bundle(source, fileIn(directory, source.main, 8_388_608));
}
