import { test } from 'node:test';
import assert from 'node:assert/strict';
import stringWidth from 'string-width';
import { english } from '../src/english.js';
import { locale, setLanguage, systemLanguage, tr } from '../src/i18n.js';
import { sessionEfficiency } from '../src/metrics.js';
import { presentContextBudget } from '../src/budget.js';
import { matchingCommands } from '../src/ui/commands.js';
import { modeCommand } from '../src/model-modes.js';
import { configSchema } from '../src/config.js';
import { messageLines } from '../src/ui/messages.js';
import { efficiencyLines, panelLines, requestLines } from '../src/ui/panels.js';
import { settingGroups, settingsLines } from '../src/ui/settings.js';
import { toolCard } from '../src/ui/tool-details.js';
import { fixture, reply } from './helpers.js';

test('locale selection handles regional tags, neutral shells and an unsupported system locale', () => {
  assert.equal(systemLanguage({ LC_ALL: 'C.UTF-8', LANG: 'POSIX' }, 'zh-CN'), 'zh');
  assert.equal(systemLanguage({ LANG: 'zh_TW.UTF-8' }, 'en'), 'zh');
  assert.equal(systemLanguage({ LC_MESSAGES: 'en_GB', LANG: 'zh' }, 'zh'), 'en');
  assert.equal(systemLanguage({ LC_ALL: 'zh-Hant', LC_MESSAGES: 'en_US' }, 'en'), 'zh');
  assert.equal(systemLanguage({ LANG: 'fr_FR.UTF-8' }, 'zh-CN'), 'en');
});

test('all translations preserve placeholders and never translate interpolated user content', context => {
  const initial = locale();
  context.after(() => setLanguage(initial));
  const fields = (value: string) => (value.match(/\{\d+\}/g) ?? []).sort();
  for (const [source, target] of Object.entries(english)) {
    assert.deepEqual(fields(source), fields(target), source);
    assert.ok(target.trim(), source);
  }
  setLanguage('en');
  assert.equal(tr('错误：{0}', '助手 {0} $& 归档'), 'Error: 助手 {0} $& 归档');
  const send = messageLines('输入消息…', 50, 'user', 'user', { timestamp: undefined, userName: '对话', compact: true });
  assert.match(send.map(row => row.text).join('\n'), /› 对话[\s\S]*输入消息…/);
  assert.equal(matchingCommands('/help')[0]?.description, 'Shortcuts & commands');
  setLanguage('zh');
  assert.equal(matchingCommands('/help')[0]?.description, '快捷键与命令');
});

test('model modes expose only compatible settings, commands and completions', () => {
  const config = configSchema.parse({});
  const settings = () => settingGroups('active', config).flatMap(group => group.settings);
  const keys = () => settings().map(item => item.key);
  assert.ok(keys().includes('persistentReasoning'));
  assert.deepEqual(matchingCommands('/speed u').map(item => item.insertText), ['/speed ultrafast']);
  assert.equal(modeCommand(config, '/speed', '').changes, undefined);
  Object.assign(config, modeCommand(config, '/speed', 'ultrafast').changes, modeCommand(config, '/persistent', 'on').changes);
  assert.ok(config.persistentReasoning);
  assert.equal(config.speedMode, 'ultrafast');
  assert.deepEqual(matchingCommands('/goal re').map(item => item.insertText), ['/goal resume']);
  assert.ok(keys().includes('reasoningEffort'));
  Object.assign(config, modeCommand(config, '/persistent', 'native').changes);
  assert.ok(!keys().some(key => ['reasoningEffort', 'requestTimeoutMs', 'streamRetries'].includes(key)));
  config.provider = 'claude';
  assert.throws(() => modeCommand(config, '/persistent', 'native'), { code: 'UNSUPPORTED_MODE' });
  assert.ok(keys().includes('persistentReasoning'));
  assert.equal(modeCommand(config, '/persistent', 'on').changes?.persistentBackend, 'cli');
  assert.ok(keys().includes('claudeAdaptiveThinking'));
  const effort = settings().find(item => item.key === 'reasoningEffort');
  assert.ok(effort?.kind === 'choice');
  assert.deepEqual(effort.choices.map(choice => choice.value), ['', 'low', 'medium', 'high', 'xhigh', 'max']);
  config.provider = 'gemini';
  assert.ok(keys().includes('persistentReasoning'));
  assert.ok(!keys().some(key => ['reasoningEffort', 'speedMode', 'claudeAdaptiveThinking'].includes(key)));
});

test('both languages fit narrow panels, tool previews, settings and performance reports', async context => {
  const sample = fixture([reply('hi')]);
  const initial = locale();
  context.after(() => { setLanguage(initial); sample.close(); });
  await sample.harness.run('hello');
  const metrics = sample.store.metrics(sample.session.id);
  const data = { session: sample.session, sessions: sample.store.sessions(), metrics, efficiency: sessionEfficiency(metrics), changes: [], memories: [] };
  const budget = presentContextBudget(sample.config, sample.session.frame, metrics[0]);
  for (const language of ['en', 'zh'] as const) {
    setLanguage(language);
    for (const width of [20, 22, 28, 34, 42, 70, 96, 140]) {
      const stats = efficiencyLines(data, width);
      const rows = [...stats, ...requestLines(metrics, width),
        ...panelLines('help', data, width, 30, 0, budget), ...panelLines('tasks', data, width, 30, 0, budget),
        ...toolCard('list', {}, width, 'tools', { pending: true }),
        ...settingGroups(undefined, sample.config).flatMap(group => settingsLines(sample.config, group.settings, undefined, width, 0))];
      for (const row of rows) assert.ok(stringWidth(row.text) <= width, language + ' ' + width + ': ' + row.text);
      if (width === 96) {
        const text = stats.map(row => row.text).join('\n');
        assert.match(text, /TTFS .* · TPS —/);
        assert.match(text, language === 'en' ? /Session average[\s\S]*Turn speed/ : /会话平均[\s\S]*逐轮速度/);
        if (language === 'en') assert.doesNotMatch(text, /\p{Script=Han}/u);
      }
    }
  }
});
