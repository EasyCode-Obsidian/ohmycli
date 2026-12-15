import { z } from 'zod';
import type { Command, RegisteredCommand } from './commands.js';
export * from './commands.js';
export { z };
export const apiVersion = '1';
export const slots = ['header', 'sidebar', 'chat', 'composer', 'statusBar', 'settings', 'panel', 'modal', 'page', 'layout'] as const;
export const capabilities = ['workspace.read', 'workspace.write', 'command.execute', 'network', 'storage', 'session.read', 'commands.read', 'instructions.read', 'memory.read', 'memory.write', 'context.write', 'artifacts', 'interaction', 'ui', 'ui.layout', 'ui.theme', 'events'] as const;
export type Capability = typeof capabilities[number];
export type Slot = typeof slots[number];
export const questionSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/), question: z.string().trim().min(1).max(1000),
  type: z.enum(['single', 'multiple', 'text']),
  options: z.array(z.object({ label: z.string().trim().min(1).max(200), description: z.string().max(600).nullable().prefault(null),
    recommended: z.boolean().prefault(false) }).strict()).max(24).prefault([]),
  allowCustom: z.boolean().prefault(true),
}).strict();
export const questionInput = z.object({ questions: z.array(questionSchema).min(1).max(12) }).strict().superRefine(({ questions }, context) => {
  if (new Set(questions.map(question => question.id)).size !== questions.length) context.addIssue({code:'custom', message:'Duplicate question ID'});
  for (const question of questions) {
    if (question.type !== 'text' && (!question.options.length || new Set(question.options.map(option => option.label)).size !== question.options.length)) {
      context.addIssue({code:'custom', message:'Choices require distinct options'});
    }
  }
});
export type Questions = z.input<typeof questionInput>;
export type QuestionRequest = z.output<typeof questionInput>;
export type Answers = { status: 'answered' | 'cancelled' | 'unavailable' | 'skipped'; answers: Record<string, string | string[]> };
export type Activation = 'always' | 'auto' | 'lazy' | 'manual' | 'disabled';
export type ToolResult = { model: unknown; display?: unknown; artifacts?: { name: string; data: unknown }[] };
export type Rpc = (method: string, args: unknown) => Promise<unknown>;
export type Selection = { title: string; options: string[] };
export interface ActiveInstruction { id: string; text: string; replaces: string | null }
export interface InstructionPack { name: string; description: string; scope: 'user' | 'project' | 'builtin' }
export interface Context {
  signal: AbortSignal;
  askUserQuestion(input: Questions): Promise<Answers>;
  workspace: { read(path: string): Promise<{ text: string; hash: string }>; write(path: string, content: string, expectedHash: string | null): Promise<unknown> };
  tools: { call(name: string, input: Record<string, unknown>): Promise<unknown> };
  session: { current(): Promise<{ id: string; title: string }> };
  commands: { list(): Promise<RegisteredCommand[]> };
  instructions: {
    active(): Promise<ActiveInstruction[]>;
    packs(): Promise<InstructionPack[]>;
    readPack(name: string): Promise<string>;
  };
  context: { add(label: string, text: string): Promise<string> };
  artifacts: { save(name: string, data: unknown): Promise<string>; read(id: string): Promise<string> };
  memory: { search(query: string): Promise<unknown>; save(text: string): Promise<unknown> };
  storage: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> };
  network: { get(url: string): Promise<string> };
  permissions: { request(capability: Capability, reason: string): Promise<boolean> };
  ui: { select(input: Selection): Promise<string | null>; show(slot: Slot, node: unknown): Promise<void>; toast(text: string): Promise<void> };
  events: { on(event: string, handler: (value: unknown) => void): () => void };
  settings: Readonly<Record<string, unknown>>;
  i18n: { locale: 'en' | 'zh'; t(zh: string, en: string): string };
  logger: { info(message: string): void; error(message: string): void };
  progress(message: string): void;
}
export interface Tool<Input = never> {
  name: string;
  description: string;
  input: z.ZodType;
  activation?: Activation;
  keywords?: string[];
  capabilities?: string[];
  execute(input: Input, context: Context): unknown;
}
export interface Setting { title: string; default: string | boolean | number }
export interface Addon {
  id: string;
  tools?: Tool[];
  commands?: Command[];
  settings?: Record<string, Setting>;
  views?: Partial<Record<Slot, unknown>>;
  theme?: Record<string, string>;
  keybindings?: Record<string, string>;
  renderers?: Record<string, (props: Record<string, unknown>) => unknown>;
  activate?(context: Context): unknown;
  deactivate?(): unknown;
  onAction?(action: string, values: Record<string, unknown>, context: Context): unknown;
}
export function defineTool<Schema extends z.ZodType>(tool: Omit<Tool<z.output<Schema>>, 'input'> & { input: Schema }) { return tool; }
export function defineAddon<Definition extends Addon>(addon: Definition): Definition { return addon; }
export function defineSettings(settings: Record<string, Setting>) { return settings; }
export function describeTool(tool: Tool) {
  const { $schema: _, ...parameters } = z.toJSONSchema(tool.input, { target: 'draft-7' });
  parameters.required ??= [];
  return { name: tool.name, description: tool.description, parameters, activation: tool.activation ?? 'lazy', keywords: tool.keywords ?? [], capabilities: tool.capabilities ?? [] };
}
