import type { TurnSpeed } from '../types.js';

function speedFields(speed: TurnSpeed): [string, string][] {
  return [['TTFS', speed.ttfsMs === null ? '—' : Math.round(speed.ttfsMs) + ' ms'],
    ['TPS', speed.tps === null ? '—' : speed.tps.toFixed(1) + ' tok/s']];
}

export function speedLabel(speed: TurnSpeed): string {
  return speedFields(speed).map(([label, value]) => label + ' ' + value).join(' · ');
}
