import chalk from 'chalk';

export const terminalColors = {
  canvas: '#171926',
  surface: '#202438',
  selected: '#383257',
  foreground: '#eff1fa',
  secondary: '#c8cfe5',
  line: '#8796bb',
  outline: '#505b78',
  primary: '#c6abff',
  sky: '#84caff',
  apricot: '#ffb184',
  mint: '#6ce1cd',
} as const;

export const palette = {
  normal: terminalColors.foreground,
  secondary: terminalColors.secondary,
  outline: terminalColors.outline,
  userOutline: '#ae775f',
  userDivider: '#674c48',
  userTitle: terminalColors.apricot,
  assistantOutline: '#4e968e',
  assistantDivider: '#355959',
  assistantTitle: terminalColors.mint,
  turnDivider: '#60577f',
  muted: '#a5aec8',
  accent: terminalColors.primary,
  heading: '#b1d5ff',
  info: terminalColors.sky,
  input: terminalColors.apricot,
  output: terminalColors.mint,
  markdownHeading: '#b8c4ff',
  markdownStrong: '#ffda9c',
  markdownLink: terminalColors.sky,
  markdownCode: '#f4add5',
  markdownQuote: '#baa5e6',
  success: '#9ce3a1',
  warning: '#ffce70',
  error: '#ff899e',
} as const;

export function blendColor(from: string, to: string, progress: number): string {
  if (progress <= 0) return from;
  if (progress >= 1) return to;
  const start = Number.parseInt(from.slice(1), 16);
  const end = Number.parseInt(to.slice(1), 16);
  const mix = (shift: number) => Math.round(((start >> shift) & 255) * (1 - progress) + ((end >> shift) & 255) * progress);
  return '#' + ((mix(16) << 16) | (mix(8) << 8) | mix(0)).toString(16).padStart(6, '0');
}

/** Modern Windows native TTYs support true color even with an inherited TERM=dumb. */
export function configureTerminalColors(tty: boolean): () => void {
  const previous = chalk.level;
  if (tty && process.platform === 'win32' && process.env.NO_COLOR === undefined && process.env.FORCE_COLOR === undefined && previous === 0) {
    chalk.level = 3;
  }
  return () => { chalk.level = previous; };
}
