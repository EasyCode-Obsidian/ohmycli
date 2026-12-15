# Developing ohmycli addons

[简体中文](addons.md) · [Tool SDK](../packages/sdk/index.ts) · [UI SDK](../packages/ui/index.ts) · [Briefing desk](../examples/briefing/src/index.tsx)

## Try it locally

Use a CLI build that includes the addon runtime. From this repository run `npm ci` and `npm run build`; replace `ohmycli` with `node dist/cli.js` in the commands below. Local previews require neither a model nor a separate SDK install.

```sh
ohmycli addon create sample full ts
ohmycli addon build sample
ohmycli addon validate sample
ohmycli addon dev sample /sample
ohmycli addon pack sample
ohmycli addon install ./sample/local.sample-1.0.0.tgz
ohmycli addon info local.sample
```

`dev` watches `src` in a TTY. Press Ctrl+C before continuing. To preview a tool use `ohmycli addon dev sample sample_greet '{"name":"Ada"}'`. If a Windows launcher drops JSON quotes, invoke `node dist/cli.js`. Preview supports questions, components and per-tool schema token estimates, not live workspace services or type checking. **build and dev execute local author code. Never use them to inspect an untrusted download.** `validate` reads an already built bundle without executing it.

Installation is inert by default. Review `addon.json`, the JS entry point, permissions, origin and digest in the directory printed by `info`. Once reviewed, run the printed `ohmycli addon trust local.sample <digest>` command with the full 64-character digest. Start `ohmycli` and enter `/sample` for a card. If already running, use `/addons reload`. Mention `sample_greet` in chat to offer the model that tool.

## Try the briefing desk

Copy `examples/briefing` to a new folder named `briefing`. Run `ohmycli addon build ./briefing` and `ohmycli addon install ./briefing`, then review and trust it as above. In the full-screen UI press Ctrl+R or type `/brief Quarterly survey`. Edit the subject and audience, select a format and choose Preview. A native question asks for the tone. This flow does not call a model. In chat, ask a model to summarize survey labels with `survey_summary`. The model sees the top five, the user sees a bar chart, and the full breakdown is archived.

## Build and distribute

- `addon create <directory> [tool|command|ui|theme|full] [ts|js]` also works interactively. Start the directory name with a lowercase letter and use lowercase letters, digits, hyphens and underscores. Keep the manifest ID and default export ID identical, e.g. `studio.reports`. The `ohmycli.*` namespace is reserved.
- Provide `id`, `name`, `description`, `version` and `apiVersion: "1"`. Specify `source` and `permissions` for development. `build` bundles dependencies into a single Node 24 ES module, writes `main` and `contributes`, and reports a SHA-256 digest. SDK imports resolve to the host's implementation. Do not bundle React or Ink instances. Inline resources or use host services. The entry file is limited to 8 MiB.
- For editor types, run `npm pack -w @ohmycli/sdk` and `npm pack -w @ohmycli/ui` in this repo. In an external addon project run `npm install -D <path-to-sdk-tgz> <path-to-ui-tgz>`. No published SDK packages are required. Use `jsx: "react-jsx"` and `jsxImportSource: "@ohmycli/ui"` for TSX. Type-check separately.
- `addon pack <directory>` includes only the manifest and entry file. `addon install` accepts a built directory, a tgz or a public npm package name, optionally pinned to `@x.y.z` or `@latest`. A registry archive must include `package/addon.json` and the bundled entry. Installation does not run package scripts. Use `-C <workspace>` for a target workspace and `--scope user` for a user-wide install.
- `addon list` / `info <id>` / `doctor` show status, paths, digests, conflicts and pending trust. `enable` / `disable` switch trusted entries. `set <id> <key> <value>` uses the declared default's type: string, number or boolean. `update [id]` reloads the installation origin. `remove <id>` takes it out of discovery. Updates and removals retain the previous directory as a hidden backup and do not delete author sources or settings.

## Built-in side chat: ohmycli.btw

In the full-screen UI, type `/btw` (or just `btw`) to open the sidebar or `/btw question` to ask directly. The addon is enabled by default; toggle it in `/addons btw`. It adds no model tools. The `btw` command and alias are reserved. Wide terminals dock it on the right; Tab switches panes on narrow screens. Side chat uses the standard layout and restores a custom layout on close. Approvals and user questions take priority.

- Press `Ctrl+O` to toggle main activity. Scroll with the wheel or PgUp/PgDn. Each question goes to the configured model with limited side history and a redacted snapshot of the task, visible conversation, public reasoning summaries (when available), tool names, target paths and result status. Private replay, raw tool output and system instructions are not copied.
- `Ctrl+N` drafts a note from the current input or latest side answer. Alternatively, type `/notify message`. Review and press Enter to send. A `[BTW]` note uses the normal user queue and permissions. It starts a turn when idle or steers a running task at the next safe boundary, which may cancel tools that have not started. Side chat cannot run tools or send notes automatically.
- `Ctrl+C` stops side generation. Closing, switching sessions or disabling the addon also cancels pending requests. Completed side turns use a separate table in the session store. The UI displays the last 30 turns. Use `/clear` inside the sidebar or `/btw clear` to clear side history; delivered notes and usage remain. Deleting a parent session deletes its side history.

## Slash command API

`ohmycli addon create hello command ts` creates a command-only addon. Preview it with `ohmycli addon dev hello /hello Ada`. After enabling, use `ohmycli addon commands` to list addon commands. In the TUI or `ohmycli chat`, `/help hello` and `/hello --help` show metadata without executing addon code. User commands do not add schemas to model requests.

```ts
import { defineAddon, defineCommand, draftPrompt, z } from '@ohmycli/sdk';

export default defineAddon({
  id: 'studio.outlines',
  commands: [defineCommand({
    name: 'outline', aliases: ['ol'], title: 'Draft an outline / 起草提纲',
    description: 'Prepare a message for review', usage: '<topic> [--short]',
    examples: ['/ol "Annual review" --short'], completions: ['Annual review', '季度调研'],
    input: z.object({ positionals: z.array(z.string()).min(1), flags: z.record(z.string(), z.union([z.string(), z.literal(true)])) }),
    execute(raw, { i18n }, { positionals, flags }) {
      const format = flags.short ? i18n.t('三点提纲', 'Three bullets') : i18n.t('提纲', 'Outline');
      return draftPrompt(format + ': ' + positionals.join(' '));
    },
  })],
});
```

- Omit the slash from `name` and `aliases`. Names are case insensitive and cannot shadow built-ins or enabled addons. Bind a name or alias in `keybindings`. Use `usage` for required `<...>` or optional `[...]` arguments. In the TUI, type `/ol Ann`, press Tab to complete, then Enter to run the current input. Static `completions` match the full argument prefix without waking the worker.
- Existing `execute(raw, context)` callbacks still work. The first argument preserves internal spacing and line breaks. The third argument defaults to `{ name, invokedAs, source, raw, argv, positionals, flags }`; source is `tui`, `chat`, `shortcut` or `preview`. An optional Zod `input` schema parses the third argument and infers the callback type. Use `parseCommandArguments(raw)` separately for parsing only.
- Group words with single or double quotes, or escape spaces with a backslash. `--short` is a boolean flag, `--to="Team A"` is a string, the last occurrence wins, and `--` ends options. No shell or variable expansion. A standalone `--help` is reserved for the host.
- Return a string for local output, `undefined` for no page, or a component with the `ui` permission (static preview in text chat). `draftPrompt(text)` prepares an editable message, never sends it automatically and rejects slash commands. It shows a preview instead of overwriting an existing draft; text chat only prints the draft. Use `context.signal` to handle cancellation.

## Model tools

```ts
import { defineAddon, defineTool, z } from '@ohmycli/sdk';

export default defineAddon({
  id: 'studio.reports',
  tools: [defineTool({
    name: 'count_topics', description: 'Count distinct topic labels.',
    activation: 'auto', keywords: ['话题统计', 'topics'],
    input: z.object({ topics: z.array(z.string()) }).strict(),
    execute({ topics }) { return { model: { distinct: new Set(topics).size } }; },
  })],
});
```

Use an object schema. Inputs are validated at execution time. Return a plain value for the model or `{ model, display?, artifacts? }`. With `ui`, `display` accepts a UI tree or `{ component, props }` resolved by `renderers`. With `artifacts`, pass `[{name,data}]`. The UI tree is stored separately from tool text. Artifacts remain retrievable: **this is not private storage**.

| activation | Default lazy mode |
| --- | --- |
| `lazy` (default) | Added by explicit user mention or via `tools_discover` for subsequent requests |
| `auto` | Also match the current task against the name, keywords and capability tags |
| `always` | Offered as user requests arrive |
| `manual` | Only when the user explicitly names the exact tool; excluded from fuzzy discovery |
| `disabled` | Not registered |

Eager mode exposes all available tools except manual and disabled entries. Discovery is not authorization. Tool `capabilities` are search tags, not manifest permissions. Avoid collisions with active tool names, slash commands, shortcuts and layouts.

## Questions and host services

```ts
const result = await context.askUserQuestion({ questions: [{
  id: 'audience', type: 'single', question: 'Who will read this?',
  options: [{ label: 'Team', recommended: true }, { label: 'Customer' }],
  allowCustom: true,
}] });
if (result.status === 'answered') context.progress(String(result.answers.audience));
```

Ask 1–12 questions with unique IDs, types `single`, `multiple` or `text` and up to 24 choices each. The status is `answered`, `skipped`, `cancelled` or `unavailable`. Multiple answers are arrays; skipped questions have no key. Use arrows to move, Space to toggle, Enter to advance or submit, Shift+Tab to go back, Ctrl+S to skip and Esc to cancel. In text mode enter comma-separated numbers, a blank line to skip, or `/cancel`. Noninteractive sessions do not wait. A model call to `askUserQuestion` pauses inference and prevents sibling tools in the same batch from executing. Answers are not approvals. Never ask for credentials.

| Manifest permissions | Context methods |
| --- | --- |
| `interaction` | `askUserQuestion`, `ui.select` |
| `workspace.read` / `workspace.write` | `workspace.read(path)` returns text/hash; `workspace.write(path, content, expectedHash)` creates with null or replaces with the observed hash |
| `command.execute` | Use `tools.call` with `command_run` when available. Only selected native file, Git, memory and other tools are exposed |
| `network` | `network.get(url)` reads public page text subject to web settings and approval |
| `memory.read` / `memory.write` | `memory.search` / `memory.save` |
| `context.write` / `artifacts` | `context.add`, `artifacts.save` / `artifacts.read` |
| `storage` / `session.read` | `storage.get` / `storage.set` scoped to addon and workspace; `session.current` |
| `commands.read` | `commands.list()` lists built-in and enabled addon command metadata. No execution rights. |
| `instructions.read` | `instructions.active()` reads active user instructions. `instructions.packs()` and `instructions.readPack(name)` list and read enabled packs with included fragments and redaction. No mutation. |
| `events` | Active instances can observe `turn.start`, `tool.end`, `turn.end` via `events.on`. Do not call host services from event handlers |
| `ui` / `ui.layout` / `ui.theme` | Components, notifications, layout replacement and colors |

`permissions.request` asks about a declared capability and does not bypass operation approvals. Await host calls sequentially and honor `signal`. Use `settings`, `i18n.t(Chinese, English)`, `progress` and `logger` for configuration, localization and diagnostics. `activate` runs before first use; `deactivate` runs on normal unload. Static views or `activationEvents: ["onReady"]` activate an addon when the full-screen UI starts. Each worker handles one operation at a time with a 60-second timeout paused while waiting on the host.

## Interfaces and layouts

`@ohmycli/ui` uses serializable declarative JSX, not arbitrary React components or a browser DOM. Compose `Column`, `Row`, `Grid`, `Card`, `Table`, `Markdown` or `BarChart`. Return a form from `defineCommand`, assign unique IDs to `Input` and `Select` and use `Button action="save"` to trigger `onAction(action, values, context)` in the worker. Return another tree to replace the page or call `context.ui.show` / `context.ui.toast`. Tool cards in the transcript are read-only snapshots.

- `views` supports `header`, `sidebar`, `chat`, `composer`, `statusBar`, `settings`, `panel`, `modal`, `page` and `layout`. Inline regions are limited to three rows. Open a registered page with `/addons open <id> [slot]`.
- A custom layout requires `ui` and `ui.layout`. Keep `<Host slot="main" />` for chat, editor and status together or arrange `header`, `sidebar`, `chat`, `composer` and `statusBar` individually. Use `defineTheme` with hex colors. Native questions and approvals always take priority.
- Ctrl+L switches layouts and Ctrl+Y toggles layout control focus. Tab focuses controls, left/right change options, Enter acts, wheel or PgUp/PgDn scrolls and Esc returns. In `/addons` use / to search, Enter for details, Space to toggle, T to trust, S for settings, U to update and R to reload.

## Trust boundary

Project addons live under `.ohmycli/addons/<id>`; user addons under `$OHMYCLI_HOME/addons/<id>` (default `~/.ohmycli/user/addons`). Project trust lives in user-owned workspace state, not in the checked-out manifest. User-wide trust applies across workspaces. Changes to the normalized manifest or JS invalidate the reviewed digest. Full-access mode does not auto-trust third-party code. Readonly mode does not run external addons.

Bundled addons run in-process. Context, memory, task and discovery are required services. External addons run in separate Node processes. Permissions and approval checks govern SDK calls, **not direct OS access. A worker is not a security sandbox.** Only trust reviewed code. Keep secrets out of manifests, settings, logs, forms and artifacts.
