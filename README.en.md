# ohmycli · Token-efficient AI CLI

[简体中文](./README.md) · **English** · [Download](https://github.com/EasyCode-Obsidian/ohmycli/releases/latest) · [Quick start](#quick-start) · [No-key demo](#no-key-demo) · [Benchmark](#token-efficiency-benchmark) · [Good first issues](https://github.com/EasyCode-Obsidian/ohmycli/contribute) · [MIT](./LICENSE)

![ohmycli scans 10,000 refunds locally, finds two entries for R-204 and totals them to 168.30](./assets/context.svg)

**Check all 10,000 rows without sending all 10,000 to the model.** Use ohmycli to cross-check documents, analyze CSV files, draft a reply, debug code or pick up a conversation where you left off.

Ask about a policy and ohmycli selects the relevant section and its exceptions. Ask for a total and it can scan the table locally. Follow up and it checks for changes before reusing file content. Connect OpenAI, Anthropic, Gemini or a compatible endpoint, and extend the assistant with MCP tools.

> In a [same-model comparison](#token-efficiency-benchmark), both approaches passed **15/15 tasks**. Assembling context on demand used **37.87% fewer total tokens** than sending the full material (43,312 vs. 69,716). Savings vary by task.

## No-key demo

Want to inspect what the model would receive? Run this example with Node.js 24+ and Git. To use the assistant directly, skip to [Quick start](#quick-start).

```sh
git clone https://github.com/EasyCode-Obsidian/ohmycli.git
cd ohmycli
npm ci
npm run demo:context
```

The demo generates 10,000 synthetic entries in a temporary folder and captures the assembled request with a simulated provider. It prints **2 matches totaling 168.30** and estimates the file tokens for the full ledger versus the summary. It also checks that neither individual amount appears in the request messages. No model is called. These estimates are not billed usage for a full turn.

[Demo source](https://github.com/EasyCode-Obsidian/ohmycli/blob/main/test/context-cost.test.ts) · [Context selection](https://github.com/EasyCode-Obsidian/ohmycli/blob/main/src/context-cost.ts) · [Walkthrough](#one-ticket-three-ways-to-read) · [Permissions and privacy](#permissions-and-privacy) · [Contributing](./CONTRIBUTING.md)

## One ticket, three ways to read

An enterprise customer asks, **“Can I get a partial refund on my order? How much was recorded on ticket R-204?”** You have a service manual, a refund ledger, and an email to answer.

### Look up the rule and its exceptions

> According to the “Enterprise orders” section of service-manual.md, can the customer request a partial refund? List any exceptions.

ohmycli finds the section and includes its “Exceptions” subsection. The model sees both the general rule (partial refunds are allowed) and the exception (redeemed orders require manual review). It doesn't need the troubleshooting guide that follows.

### Check the amount by scanning the ledger locally

> From refunds.csv, calculate SUM(amount) WHERE ticket=R-204

The example ledger has 10,000 records. The first match, CNY 128.80, is in data row 32. The other, CNY 39.50, is in the very last row. ohmycli scans the entire file locally and adds the two amounts using decimal arithmetic. **The model gets the header and the aggregate, not 10,000 individual records.**

<details>
<summary>See what the model receives: 10,000 records → 2 matches → CNY 168.30</summary>

Here's the `selection` field from the file context ohmycli assembled for this example:

```json
{
  "kind": "aggregate",
  "complete": true,
  "dataRows": 10000,
  "column": "ticket",
  "value": "R-204",
  "count": 2,
  "field": "amount",
  "sum": "168.30"
}
```

This local calculation works with regularly structured CSV and TSV files. It supports `SUM` and `COUNT` with an optional equality filter on a single column. For more complex conditions or irregular data, the assistant can use file tools to investigate further.

</details>

### Check the full manual before drafting a reply

> Read all of service-manual.md. Check whether any other section adds to or overrides the refund policy.
>
> Write a short reply with the verified policy and the amount recorded. Make it clear that a refund recorded in the ledger hasn't necessarily reached the customer's account. Don't promise a payment date.

The question has changed from “What does this section say?” to “Does anything else in the manual change the answer?” ohmycli expands the scope and supplies the full text when it fits the context window. **The savings come from skipping irrelevant material and repeat transfers, not from skipping evidence the answer depends on.**

## Why ohmycli

### Keep working beyond a single context window

Turning interview notes into a final proposal can take many rounds of revision. ohmycli summarizes completed work, keeps active instructions in context, and saves the original conversation and tool results locally for reference. Close the terminal and pick up tomorrow with `ohmycli resume --last`.

Need the client's exact words? Search the full history with `/history delivery date`. If a requirement changes, find it with `/instructions` and replace it with `/replace <instruction-ID> <new requirement>`. You don't have to start over and explain the project again.

### Reuse what still applies and catch stale excerpts

If a file you just read is still in context, ohmycli checks whether it has changed before reusing it. When you update a quote or a colleague revises the instructions, ohmycli marks the old excerpt as stale so the assistant can read the new version.

For code, ohmycli can follow function definitions, imports, call sites, and related tests. Ask why a discount was applied twice, then ask for a fix and a test run. Use `/changes` to list edits, `/diff <number>` to inspect one, and `/undo <number>` to revert it.

### Give the model the tools the task calls for

Polishing an email doesn't require a description of every development tool. ohmycli keeps the tool list short for chat and document reading. When you ask it to edit files, run commands, or test a change, it makes the relevant tools available subject to your permissions.

### Let the model ask questions and make the terminal your own

For a survey brief, `askUserQuestion` can collect the audience, channels and tone in one round. Select, type, skip or cancel. An answer never approves a tool action. Open `/addons` to manage tools and layouts, and press `Ctrl+L` to switch back to the default shell.

Register tools with `@ohmycli/sdk` and build forms, charts or an entire terminal layout with `@ohmycli/ui`. Addon tools are discovered on demand by default. Charts stay local; only the model payload and artifact references enter the conversation.

Use `defineCommand` to add slash commands with aliases, argument validation and Tab completion. The briefing addon’s `/ol Annual review` prepares an editable outline request without calling a model until you send it. Try `/help ol` for usage.

[Addon guide](docs/addons.en.md) · [Briefing desk example](examples/briefing/src/index.tsx) · Try it from a source build without separately installing either SDK. Only trust reviewed code: Node child processes are not security sandboxes.

### Ask a question while the main task keeps running

While the main thread checks a report, type `/btw Which figures have you verified so far?`. The same model replies in a separate sidebar without pausing the review. Press `Ctrl+O` to inspect the plan, visible output, tool status and any public reasoning summaries returned by the provider. No summary is invented when none is available.

Side messages stay out of the main conversation by default. To share something, press `Ctrl+N` to edit the last answer, or type `/notify Please check the refund total separately` in the sidebar. Review the note and press Enter to queue it for the main thread, or Esc to cancel. Side questions make separate model requests labeled in `/metrics`.

### Turn a conversation into a repeatable workflow

Suppose you combine updates from several teams into a report every Friday. Refine the format in the full-screen interface, save the writing guidelines in an instruction pack, and use `ohmycli exec` to run the task from a script:

```sh
ohmycli exec "Combine engineering.md and operations.md into a weekly report. Group items under Delivered, Pending confirmation, and Next week. Flag conflicting dates separately." --permission-mode readonly
```

You can use the same workflow with different models. Manage connections with `/models`, turn more involved workflows into skills, or connect external tools through MCP. By default, file edits, shell commands, and custom external tool calls require your approval.

### Web search and deeper research

Configure a model that supports tool calls and ask directly. You don't need a separate search key, MCP configuration, or a server of your own. For example:

- “Check the latest stable GitHub CLI release and its publication date. Cite the official link.”
- “Do deep research on the admission policies of two museums. Cross-check English and Chinese sources and flag uncertainties.”

The client queries the official Parallel and Exa MCP endpoints rather than scraping search engine results pages. Standard searches use Parallel first, with Exa as a fallback. Research queries use both indexes in parallel, deduplicate URLs and prioritize reading original pages from different hosts. The model can search again, find passages and cite sources. Time-sensitive searches skip the local result cache. Tool details distinguish index snippets from source excerpts and retrieval times. Archived evidence holds additional results.

Keyless services can throttle requests or become unavailable. Retrieval time is not publication time, and even an original page may be outdated. Failed origin checks are flagged rather than counting index snippets as live reads. Sign-in walls, JavaScript-only content and direct PDF parsing are not supported by the page reader.

### See where the tokens go on each turn

Use `/context` to inspect what went into the context, `/metrics` to see actual usage for the turn, and `/stats` for session totals and response speed. If the assistant calls several tools before answering, you see token usage across all the requests, not just the last one.

## Token efficiency benchmark

One run sent all the source material to the model. The other let ohmycli assemble context on demand. The tasks covered Q&A, writing, document retrieval, spreadsheet calculations, code reading, and multi-turn conversations. Both runs passed **15/15 tasks**. ohmycli used **26,404 fewer tokens**.

| Metric | Full context | ohmycli on demand | Change |
| --- | ---: | ---: | ---: |
| Total tokens | 69,716 | 43,312 | **37.87% fewer** |
| Input tokens | 69,285 | 42,631 | **38.47% fewer** |
| Uncached input tokens | 56,569 | 28,805 | **49.08% fewer** |
| Tasks passed per 10,000 tokens | 2.15 | 3.46 | **60.96% more** |

**What if you send everything directly to the model, without a CLI?** A separate comparison on 13 of the tasks omitted the CLI system prompt and tool definitions from the direct requests. Sending all the material directly used 49,374 tokens. ohmycli used 35,184, **a reduction of 28.74%**.

Totals include all input and output tokens reported by the provider, including follow-up requests triggered by tool calls. Token efficiency is the number of tasks passed divided by total tokens used. The results include tasks where ohmycli used more tokens. Most of the savings came from searching long documents and aggregating tabular data.

## Quick start

### 1. Choose an installation method

**Portable builds** include Node.js. No separate npm or Git installation is required. Find your archive in [Releases](https://github.com/EasyCode-Obsidian/ohmycli/releases/latest) and verify it with `SHA256SUMS.txt` from the same release. If your archive isn't listed, use the cross-platform `ohmycli.tgz` installation below.

| Operating system | x64 (Intel / AMD) | ARM64 |
| --- | --- | --- |
| Windows | [Download ZIP](https://github.com/EasyCode-Obsidian/ohmycli/releases/latest/download/ohmycli-windows-x64.zip) | — |
| macOS 13.5+ | `ohmycli-macos-x64.tar.gz` | `ohmycli-macos-arm64.tar.gz` |
| Linux (kernel 4.18+, glibc 2.28+) | `ohmycli-linux-x64.tar.gz` | `ohmycli-linux-arm64.tar.gz` |

**Windows:** Extract the entire ZIP, then drag your working folder onto `ohmycli.cmd`. The setup wizard opens on first use.

**macOS / Linux:** Run `uname -m` to check your architecture. In the download directory, replace the example archive name and workspace path with your own. Keep the extracted folder together: the launcher needs the bundled runtime and application files.

```sh
tar -xzf ohmycli-linux-x64.tar.gz
./ohmycli/ohmycli --version
./ohmycli/ohmycli -C "$HOME/Documents"
```

If macOS cannot verify the download, use the npm installation below. Linux portable builds do not support musl-only distributions.

**Windows, macOS, or Linux via the command line:** With **Node.js 24 or later** and npm installed, run the following commands. The package is prebuilt, so you don't need to clone the repository or sign in to npm.

```sh
npm install -g https://github.com/EasyCode-Obsidian/ohmycli/releases/latest/download/ohmycli.tgz
ohmycli --version
```

Run the install command again to update. For an offline installation, download `ohmycli.tgz` and `SHA256SUMS.txt` from [Releases](https://github.com/EasyCode-Obsidian/ohmycli/releases/latest), verify the checksum, then run `npm install -g --offline ./ohmycli.tgz` in the download directory. The package includes its dependencies. Using a remote model still requires a connection to the provider.

<details>
<summary>For developers: build from source</summary>

```sh
git clone https://github.com/EasyCode-Obsidian/ohmycli.git
cd ohmycli
npm ci
npm run build
npm install -g .
ohmycli --version
```

With PowerShell 7.4+ and `tar` installed, run `npm run release:pack` to create five portable archives, the universal `ohmycli.tgz`, and `SHA256SUMS.txt` in `release/`. Use `npm run release:pack -- -NativeOnly` to target only the current platform. The first build downloads runtimes and licenses.

</details>

### 2. Configure a model in your working folder

If you're using the portable version, follow the wizard. If you installed via npm, open a terminal in the folder containing your documents or project and run:

```sh
ohmycli setup
```

The current folder becomes your workspace. It doesn't have to be a Git repository.

1. Choose the protocol your provider supports. Enter a name for the connection, the API base URL, and your API key.
2. At the model ID prompt, enter `/models` to choose from the provider's list, or type a model ID directly.
3. Review the context and permission settings, then save. The defaults are a good starting point.

ohmycli supports OpenAI Responses (`responses`), OpenAI Chat Completions (`chat`), Anthropic Messages (`claude`), Google Gemini (`gemini`), and services compatible with these protocols.

The wizard's connection test sends a real request to the model and may incur charges. To check only the local configuration, run `ohmycli doctor`.

### 3. Start a conversation

You can start chatting as soon as setup finishes. Next time, reopen the same folder with the portable launcher as shown above. If you installed via npm, run this command in your workspace:

```sh
ohmycli
```

If you're in the source directory, try this prompt with the README you're reading:

> Using the “Token efficiency benchmark” section of README.en.md, explain why the percentage of tokens saved differs from the percentage increase in tasks passed per token.

After the reply, enter `/metrics` to see the number of model requests, input and output tokens, and any cache usage reported by the provider.

## Persistent execution and goals

**You don't have to keep typing “continue.”** ohmycli manages progress locally with any configured provider. For example:

```text
/goal Reconcile three monthly reports, cite each discrepancy and its source, and verify the net difference
```

After a candidate answer, the CLI makes a **separate, tool-free review request** to the same model. It checks the objective against the answer, plan and excerpts of recent tool results. Unmet criteria go back into the working context without adding synthetic user instructions. Permission denials, missing user input, invalid reviews or repeated lack of progress halt automatic work. Reviews are model judgments, not a substitute for independent tests or human verification.

| Command | Purpose |
| --- | --- |
| `/goal <objective>` | Run one goal without changing workspace defaults |
| `/goal status` or `/state` | Inspect steps, checks, evidence, blockers and deadline |
| `/goal pause`, `/goal resume [clarification]` | Save progress or resume with additional information |
| `/goal stop` | End the goal without undoing earlier operations |
| `/persistent on`, `/persistent off` | Enable or disable automatic review and continuation for new workspace tasks. Off by default. |

In scripts, only the accepted answer goes to stdout. Progress and usage go to stderr. A second terminal can check status or request a pause or stop. Resume after the original process exits:

```sh
ohmycli goal "Find three anomalies in the sales data and cite source rows"
ohmycli goal status --session <ID>
ohmycli goal pause --session <ID>
ohmycli goal resume "Exclude refunded orders" --session <ID>
```

**Execution is local, not hosted.** Each window lasts up to 24 hours, including tool and approval waits. Compaction, automatic continuation and early pauses preserve the deadline. Resume manually after expiry. Closing the terminal stops execution; reopen the same session and run `/goal resume`. Reviews and continuations use extra tokens, included in `/metrics` and `/stats`. Automatic steps share the same run input budget, request timeouts and permissions. Use `--persistent` for a single invocation.

## GPT and Claude inference modes

Choose speed and reasoning effort in `/settings` → **Model & requests**. The default leaves speed to the provider. **Acceleration and long reasoning turns can cost more.** Availability depends on the model, account, and gateway.

| Protocol | Speed tiers | Reasoning options |
| --- | --- | --- |
| GPT · Responses | Fast, Ultrafast | Effort or native persistent reasoning |
| GPT · Chat Completions | Fast | Effort |
| Claude · Messages | Fast | Adaptive thinking and effort |

Use `/speed fast` or `/speed ultrafast` to request acceleration, and `/speed auto` to restore the default. Slash commands and settings are saved in the workspace. For a single invocation, use flags instead:

```sh
ohmycli --fast
ohmycli --ultrafast
ohmycli exec --persistent "Cross-check these reports and document each discrepancy with evidence"
ohmycli exec --speed auto --no-persistent --effort medium "Summarize the meeting notes"
```

`/metrics` shows the requested and reported tiers, for example `fast → priority`. A missing tier is marked unconfirmed. Title generation, connection checks, and BTW side chats do not inherit these main-task modes.

Only `/persistent native` or `--native-persistent` request the experimental hosted clock and per-turn 24-hour deadline on compatible Responses endpoints, replacing effort. If the gateway does not confirm the deadline, the CLI will not execute tools from that response. The default `/persistent on` and `/goal` paths do not require these provider-specific fields.

## Monitor usage and tune compression

`/metrics` shows the input, output, cache reads, and cache writes reported by your provider. `/stats` shows session totals, time to first text (TTFS), and output tokens per second (TPS), both per turn and on average. The token count for the full conversation history is a local estimate, not a substitute for a controlled comparison.

For scripts, use `ohmycli sessions` to find a session ID, then `ohmycli stats --session <ID>` to export JSON. When comparing strategies, check `usageComplete` before comparing `inputTokens`, `outputTokens`, and `cacheReadRatio`.

By default, ohmycli plans for a **128K context window** and starts compressing at **80% of the effective input limit**. That limit already accounts for reserved output tokens and a safety margin. Run `ohmycli budget` to see the values in effect.

If your model supports a 256K window and you want compression to start at 75% of the input limit, run:

```sh
ohmycli config set modelContextTokens 256k
ohmycli config set compressionThreshold 75%
```

These settings change how ohmycli assembles requests locally. They don't increase the model's actual context window.

## More ways to use ohmycli

<details>
<summary>Example prompts, scripting, saved sessions, and keyboard shortcuts</summary>

| Task | Try asking |
| --- | --- |
| Writing and editing | Rewrite `product.md` as a short introduction for new users. Keep the original numbers and limitations. Show me a draft first. |
| Document review | Compare the refund terms in `draft.md` and `final.md`. Quote the wording that changed for each clause. |
| Data analysis | Summarize monthly sales by channel in `orders.csv`. Report refunds and missing amounts separately. Explain how you calculated the totals. |
| Programming | Find the entry point for the import feature. Explain why blank lines cause an error, then propose the smallest fix. |

**Run a one-off task** with `exec`. For example, in a folder containing `minutes.md`, run:

```sh
ohmycli exec "Extract action items, owners, and due dates from minutes.md. Mark missing fields as unconfirmed." --permission-mode readonly
```

The answer goes to standard output. Logs and usage statistics go to standard error, so a script can save the answer separately.

**Pick up earlier work** by running these commands in the original workspace:

| Command | Purpose |
| --- | --- |
| `ohmycli resume --last` | Resume the most recent session for the current model connection |
| `ohmycli sessions` | List saved sessions and their IDs |
| `ohmycli resume <ID>` | Open a specific session |
| `ohmycli chat` | Chat line by line instead of using the full-screen interface |
| `ohmycli --help` | List commands and options |

ohmycli uses the current directory by default. Use `-C` to choose another workspace, for example `ohmycli -C ./notes`.

### Full-screen interface

| Command or shortcut | Action |
| --- | --- |
| `/new` · `/sessions` · `/history keyword` | Start a session, open a saved session, or search conversation history |
| `/btw` · `/btw question` | Open side chat or ask directly; Tab switches focus, Esc closes side chat |
| Side chat `Ctrl+O` · `Ctrl+N` · `Ctrl+C` | See main thread activity, draft a note, or stop a side response |
| `/btw clear` | Clear side chat history for this session without changing the main conversation |
| `/models` | Manage or switch model connections |
| `/settings` · `Ctrl+T` | Adjust settings and manage skills, instruction packs, and MCP servers |
| `/changes` · `/diff number` · `/undo number` | List file changes, inspect a diff, or undo a specific change |
| `Ctrl+J` or `Alt+Enter` | Insert a line break in a message |
| `Ctrl+B` · `Ctrl+O` | Toggle the sidebar, or expand and collapse conversation details and tool results |
| `/help` · `/exit` | Show help or exit the chat |

The interface supports English and Simplified Chinese and follows the system language by default. Run `ohmycli --lang en` or `ohmycli --lang zh` for a temporary override, or save your preference in Settings.

</details>

## Permissions and privacy

Press `Ctrl+T` or enter `/settings`, then choose **Permissions → Permission mode** to change the current workspace's mode. You can also set it in `ohmycli setup` or override it for one run with `--permission-mode`.

Switching modes clears remembered approvals. Enabling full access requires a second confirmation. In standard mode, use **Clear remembered approvals** to require approval again without switching modes.

| Mode | Behavior |
| --- | --- |
| `standard` (default) | Requires approval for file edits, shell commands, and custom external tool calls. In non-interactive runs, actions without approval are denied. |
| `readonly` | Allows reading files but blocks edits to working files, shell commands, and external tool calls. Sessions are still saved locally. |
| `full-access` | Automatically approves all available tool actions. Use only in trusted environments. |

**Web search is on by default and disabled in `readonly` mode.** In standard mode, detected web and time-sensitive requests do not require a separate approval. Model-generated search terms go to Parallel or Exa, and the client may contact public HTTPS sources directly. Keep sensitive information out of search terms. Turn it off under `/settings` → Tools or run `ohmycli config set webSearch false`. Use `true` to re-enable it.

The approval system is **not an operating system sandbox**. Disabling built-in search does not block network access by model connections, custom tools or approved commands. Commands run as your current system user. Even in read-only mode, your prompts and relevant file contents may be sent to the model provider you configured.

**Don't commit or share `.ohmycli/`.** By default, this directory lives in your workspace and contains model connections, credentials, permissions, and session history. Keys in `credentials.env` are encoded, not encrypted. If you use Git, add `.ohmycli/` to the workspace's `.gitignore`.

## License

ohmycli is released under the [MIT License](./LICENSE).
