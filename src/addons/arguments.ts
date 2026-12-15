import { z } from 'zod';

export const pathArg = z.string().min(1).describe('Workspace-relative path.');
export const hashArg = z.string().regex(/^[a-f0-9]{64}$/).describe('SHA-256 returned by a recent read/stat.');
export const versionArg = z.string().regex(/^(?:[a-f0-9]{64}|v:[a-f0-9]{12})$/).describe('Prefer the short versionRef from file evidence; a full SHA-256 is also accepted. Both enforce the complete observed file hash.');
export const nullableInt = (min: number, max: number) => z.number().int().min(min).max(max).nullable();
export const pageNumber = (min: number, max: number) => nullableInt(min, max).prefault(null);
export const taskStateShape = {
  phase: z.string().min(1).max(200), focus: z.string().min(1).max(4000), handoff: z.string().max(16000),
  plan: z.array(z.object({ id: z.string(), text: z.string(), status: z.enum(['todo', 'doing', 'done', 'cancelled']) }).strict()).max(100),
  open_questions: z.array(z.string()).max(100),
};
export const taskStateSchema = z.object(taskStateShape).strict();
export const executionPlanSchema = z.object({plan:taskStateShape.plan,open_questions:taskStateShape.open_questions}).strict();
export const checkCommandsSchema = z.array(z.object({ executable: z.string().min(1), args: z.array(z.string()).max(200), cwd: pathArg, timeout_ms: nullableInt(100, 120000) }).strict()).max(5);
export const configCheckSchema = (enabled: boolean) => enabled
  ? z.union([checkCommandsSchema, z.string().min(1)]).nullable().describe('Commands or a same-session checksRef to rerun an appropriate prior suite. Always executes; never reuses prior success. null skips checks.')
  : z.null();

/** UTF-16 cursors remain compatible; never cut a valid surrogate pair. */
export function textPage(text: string, requestedOffset: number, limit: number): {offset:number; text:string} {
  let offset = requestedOffset;
  const splitsPair = (index:number) => index > 0 && index < text.length
    && /[\uD800-\uDBFF]/.test(text[index-1]!) && /[\uDC00-\uDFFF]/.test(text[index]!);
  if (splitsPair(offset)) offset--;
  let end = Math.min(text.length,offset+limit);
  if (splitsPair(end)) end = end-1 === offset ? end+1 : end-1;
  return {offset,text:text.slice(offset,end)};
}
