import { existsSync, mkdirSync, watch, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { z } from 'zod';
import { locale } from '../i18n.js';
import { terminalText } from '../security.js';
import { ensureScopeDirectory } from '../scopes.js';
import { writeLocalConfig } from '../settings-file.js';
import { TokenCounter } from '../tokens.js';
import { bundle, fileIn, type Manifest } from './manifest.js';
import { AddonProcess } from './process.js';
import { textQuestions } from '../interaction.js';
import { commandNames, questionInput } from '../../packages/sdk/dist/index.js';

export async function createAddon(root:string, args:string[]) {
  const zh = locale() === 'zh';
  const reader = process.stdin.isTTY && args.length < 3 ? createInterface({input:process.stdin,output:process.stdout}) : undefined;
  const ask = async (index:number, prompt:string, fallback:string) => args[index] || (await reader?.question(prompt))?.trim() || fallback;
  let directory, template, language;
  try {
    directory = resolve(root,await ask(0,zh ? '插件名称 › ' : 'Addon name › ','my-addon'));
    template = z.enum(['tool','command','ui','full','theme']).parse(await ask(1,'tool / command / ui / full / theme [full] › ','full'));
    language = z.enum(['ts','js']).parse(await ask(2,'TypeScript (ts) / JavaScript (js) [ts] › ','ts'));
  } finally { reader?.close(); }
  const name = z.string().regex(/^[a-z][a-z0-9_-]{0,48}$/).parse(basename(directory));
  const id = 'local.' + name;
  const command = name.replaceAll('-','_');
  const ui = template === 'full' || template === 'ui';
  const tool = template === 'full' || template === 'tool';
  const entry = 'src/index.' + language + (ui ? 'x' : '');
  const source = [
    "import { defineAddon" + (tool ? ', defineTool, z' : '') + (ui || template === 'command' ? ', defineCommand' : '') + " } from '@ohmycli/sdk';",
    ui ? "import { Card, Text, Button } from '@ohmycli/ui';" : '',
    '', 'export default defineAddon({', "  id: '" + id + "',",
    ...(tool ? ["  tools: [defineTool({", "    name: '" + command + "_greet', description: 'Greet someone by name',", "    activation: 'auto', keywords: ['greet', '问候'],", "    input: z.object({ name: z.string() }).strict(),", '    execute({ name }) {',
      "      const message = 'Hello, ' + name;", ui ? '      return { model: message, display: <Card title="Greeting"><Text bold>{message}</Text></Card> };' : '      return message;', '    }', '  })],'] : []),
    ...(template === 'command' ? ["  commands: [defineCommand({", "    name: '" + command + "', title: 'Greeting', usage: '[name]',",
      "    completions: ['World', 'Team'], examples: ['/" + command + " Team'],",
      "    execute(raw, context, {positionals}) { return context.i18n.t('你好，', 'Hello, ') + (positionals[0] ?? 'World'); }", '  })],'] : []),
    ...(ui ? ["  commands: [defineCommand({name: '" + command + "', title: 'Greeting', execute() {", '    return <Card title="Greeting"><Text>Hello</Text><Button action="again">Again</Button></Card>;', '  }})],',
      '  views: { statusBar: <Text color="success">Ready</Text> },', '  onAction(action) { return <Text>Action: {action}</Text>; },'] : []),
    ...(template === 'theme' ? ["  theme: { accent: '#7cdac4', heading: '#e6b3ff', input: '#ffc578' },"] : []), '});','',
  ].join('\n');
  mkdirSync(directory); mkdirSync(join(directory,'src'));
  writeFileSync(join(directory,entry),source);
  writeFileSync(join(directory,'addon.json'),JSON.stringify({id,name,description:name + ' addon',version:'1.0.0',apiVersion:'1',source:entry,
    main:'./dist/index.js',permissions:ui ? ['ui'] : template === 'theme' ? ['ui.theme'] : [], contributes:{}},null,2));
  writeFileSync(join(directory,'package.json'),JSON.stringify({name,version:'1.0.0',type:'module',files:['addon.json','dist'],
    scripts:{build:'ohmycli addon build',dev:'ohmycli addon dev'},devDependencies:{'@ohmycli/sdk':'^1.0.0','@ohmycli/ui':'^1.0.0'}},null,2));
  if (language === 'ts') writeFileSync(join(directory,'tsconfig.json'), JSON.stringify({compilerOptions:{target:'ES2023',module:'NodeNext',strict:true,jsx:'react-jsx',jsxImportSource:'@ohmycli/ui',noEmit:true}},null,2));
  return directory;
}
export function estimate(manifest:Manifest) {
  const counter = new TokenCounter();
  return manifest.contributes.tools.map(({name,description,parameters}) => ({name,estimatedTokens:counter.count({name,description,parameters})}));
}
export async function buildAddon(directory:string) {
  const raw = JSON.parse(fileIn(directory,'addon.json'));
  const source = z.string().regex(/^(?:\.\/)?(?:[\w-]+\/)*[\w-]+\.[cm]?[jt]sx?$/).parse(raw.source ?? 'src/index.ts');
  const { build } = await import('esbuild-wasm');
  const output = await build({entryPoints:[resolve(directory,source)],bundle:true,platform:'node',target:'node24',format:'esm',write:false,
    external:['@ohmycli/sdk','@ohmycli/ui'],jsx:'automatic',jsxImportSource:'@ohmycli/ui',logLevel:'silent'});
  const code = output.outputFiles[0]!.text;
  const child = new AddonProcess(code);
  try {
    const metadata = await child.invoke({operation:'describe',name:'',input:{}},{},{rpc:async () => {throw new Error('No host while building');}}) as {id:string};
    const {id,...contributes} = metadata;
    if (id !== raw.id) throw new Error('ID mismatch');
    const product = bundle({...raw, main:'./dist/index.js',contributes},code);
    ensureScopeDirectory(join(directory,'dist'));
    writeLocalConfig(join(directory,'dist','index.js'),code);
    writeLocalConfig(join(directory,'addon.json'),JSON.stringify({...product.manifest,source},null,2) + '\n');
    return product;
  } finally { child.dispose(); }
}
export async function develop(directory:string, name?:string, json?:string) {
  const refresh = async () => {
    const {code,manifest} = await buildAddon(directory);
    const child = new AddonProcess(code);
    try {
      const invokedAs = name?.replace(/^\//,'');
      const command = manifest.contributes.commands.find(item => commandNames(item).some(candidate => candidate.toLowerCase() === invokedAs?.toLowerCase()));
      const request = {name:command?.name ?? name ?? '', input:{addonId:manifest.id, args:command ? {} : JSON.parse(json ?? '{}'), argument:json ?? '', invokedAs, source:'preview'}};
      const output = await child.invoke({...request,operation:command ? 'command' : name ? 'tool' : 'views'},
        Object.fromEntries(Object.entries(manifest.contributes.settings).map(([key,item]) => [key,item.default])), {
        rpc:async (method,args) => {
          if (method === 'interaction' && process.stdin.isTTY) {
            const reader = createInterface({input:process.stdin,output:process.stdout});
            try { return await textQuestions(prompt => reader.question(prompt))(questionInput.parse(args)); } finally { reader.close(); }
          }
          if (method.startsWith('ui.')) { console.log(terminalText(JSON.stringify(args))); return null; }
          throw new Error('No workspace services in preview: ' + method);
        }, notify:(_kind,text) => console.log(text),
      });
      console.log(terminalText(JSON.stringify({tools:estimate(manifest),preview:output},null,2)));
      const { previewUI } = await import('../ui/addon-view.js');
      console.log(previewUI(output,process.stdout.columns ?? 80));
    } finally { child.dispose(); }
  };
  await refresh();
  if (!process.stdin.isTTY || !existsSync(join(directory,'src'))) return;
  let timer: NodeJS.Timeout;
  const watcher = watch(join(directory,'src'),{recursive:true},() => {
    clearTimeout(timer); timer = setTimeout(() => void refresh().catch(error => console.error(terminalText(String(error)))),180);
  });
  await new Promise<void>(resolve => process.once('SIGINT',() => {clearTimeout(timer); watcher.close(); resolve();}));
}
