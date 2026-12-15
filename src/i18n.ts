import { english } from './english.js';

export const languages = ['auto', 'zh', 'en'] as const;
export type Language = typeof languages[number];
export type Locale = Exclude<Language, 'auto'>;

export function systemLanguage(env: NodeJS.ProcessEnv = process.env, fallback = Intl.DateTimeFormat().resolvedOptions().locale): Locale {
  const locale = [env.LC_ALL, env.LC_MESSAGES, env.LANG, fallback].find(value => value && !/^(?:C|POSIX)(?:[.@]|$)/i.test(value));
  return /^zh(?:$|[-_.@])/i.test(locale ?? '') ? 'zh' : 'en';
}

let current = systemLanguage();
export function setLanguage(language: Language): void {
  current = language === 'auto' ? systemLanguage() : language;
}

export function locale(): Locale { return current; }

export function localized<Value>(create: () => Value): () => Value {
  const cache: Partial<Record<Locale, Value>> = {};
  return () => cache[current] ??= create();
}

export function tr(message: keyof typeof english, ...values: unknown[]): string {
  const template = current === 'en' ? english[message] : message;
  return values.length ? template.replace(/\{(\d+)\}/g, (_match, index: string) => String(values[Number(index)])) : template;
}
