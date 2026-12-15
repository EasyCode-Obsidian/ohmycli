import { defineAddon, defineCommand, draftPrompt, defineSettings, defineTool, z } from '@ohmycli/sdk';
import { Badge, BarChart, Button, Card, Column, Form, Host, Input, Row, Select, Text, defineTheme } from '@ohmycli/ui';

const summarize = defineTool({
  name: 'survey_summary',
  description: 'Summarize one list of survey response labels. Count exact matches locally.',
  activation: 'auto',
  keywords: ['问卷', '调查结果', 'survey'],
  input: z.object({ responses: z.array(z.string().trim().min(1).max(80)).min(1).max(2000) }).strict(),
  execute({ responses }, { i18n }) {
    const counts = new Map<string, number>();
    for (const label of responses) counts.set(label, (counts.get(label) ?? 0) + 1);
    const rows = [...counts.entries()].sort((first, second) => second[1] - first[1]);
    const top = rows.slice(0, 5);
    return {
      model: { total: responses.length, categories: rows.length, top },
      display: <Card title={i18n.t('问卷 · 前五项', 'Survey · Top five')}>
        <BarChart options={top.map(([label]) => label)} values={top.map(([, count]) => count)} />
      </Card>,
      artifacts: [{ name: 'all-counts', data: rows }],
    };
  },
});

export default defineAddon({
  id: 'examples.briefing',
  tools: [summarize],
  settings: defineSettings({ audience: { title: 'Audience / 读者', default: 'Team' } }),
  theme: defineTheme({ accent: '#77dacd', input: '#ffcb88', heading: '#b9caff' }),
  views: {
    layout: <Column grow={1}>
      <Row><Badge color="accent">BRIEFING</Badge><Text muted>/brief · Ctrl+L</Text></Row>
      <Row><Host slot="sidebar" /><Host slot="main" /></Row>
    </Column>,
    statusBar: <Text muted>survey_summary  ·  /brief  ·  /addons</Text>,
  },
  keybindings: { 'ctrl+r': 'brief' },
  commands: [defineCommand({
    name: 'brief', title: 'Briefing desk / 简报工作台', aliases: ['briefing'], usage: '[topic]',
    description: 'Open a local preview / 本地预览简报', examples: ['/brief 季度调研', '/brief Annual review'],
    execute(argument, { settings, i18n }) {
      return <Form title={i18n.t('新建简报', 'New brief')}>
        <Input id="subject" label={i18n.t('主题', 'Subject')} value={argument} />
        <Input id="audience" label={i18n.t('读者', 'Audience')} value={String(settings.audience)} />
        <Select id="format" label={i18n.t('格式', 'Format')} options={i18n.locale === 'zh' ? ['邮件', '幻灯片'] : ['Email', 'Slides']} />
        <Button action="preview">{i18n.t('预览', 'Preview')}</Button>
      </Form>;
    },
  }), defineCommand({
    name: 'outline', title: 'Draft an outline / 起草提纲', aliases: ['ol'], usage: '<topic>',
    completions: ['季度调研', 'Annual review'], examples: ['/ol 季度调研'],
    input: z.object({ positionals: z.array(z.string().min(1)).min(1) }),
    execute(raw, { i18n }, { positionals }) {
      return draftPrompt(i18n.t('请为以下主题拟一份简报提纲：', 'Draft a briefing outline for: ') + positionals.join(' '));
    },
  })],
  async onAction(action, values, context) {
    if (action !== 'preview') return;
    const { i18n } = context;
    const answer = await context.askUserQuestion({ questions: [{
      id: 'tone', type: 'single', question: i18n.t('选择语气', 'Choose a tone'),
      options: [{ label: i18n.t('简明', 'Concise'), recommended: true }, { label: i18n.t('正式', 'Formal') }],
    }] });
    if (answer.status !== 'answered') return;
    return <Card title={String(values.subject)}>
      <Text>{String(values.audience)} · {String(values.format)} · {String(answer.answers.tone)}</Text>
      <Text muted>{i18n.t('本地预览，不会发送给模型。', 'Local preview. Nothing was sent to a model.')}</Text>
    </Card>;
  },
});
