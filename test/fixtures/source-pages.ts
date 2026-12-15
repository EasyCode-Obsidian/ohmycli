const routes = Array.from({ length: 36 }, (_, index) => `  "route-${index}",`);

export const blockSource = [
  'export const routes = [', ...routes, '];', '',
  'export function lookup(code) {',
  '  switch (code) {',
  ...Array.from({ length: 125 }, (_, index) => `    case ${index}: return routes[${index % routes.length}];`),
  '    default: return null;',
  '  }',
  '}', '',
  'export const labels = [', ...routes, '];', '',
].join('\n');
