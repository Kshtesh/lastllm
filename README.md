# LastLLM

**A local AI agent I build and use every day.** One process runs a web UI, a multi-provider model router, long-term memory, tools (files, terminal, web search) and Telegram bots. It works with any OpenAI-compatible API and is tuned to run mostly on free model tiers.

The main codebase is private (it holds my personal setup). This repository is a public showcase: what the system does, how it is built, screenshots, a short demo video, and one clean, self-contained module with tests.

![Demo](docs/img/demo.gif)

▶ **Video, 1.5 min:** [docs/lastllm-demo.mp4](docs/lastllm-demo.mp4)

> The UI is in Russian (my native language). The demo runs against a local mock model with scripted replies, so no real keys or personal data appear anywhere in this repo.

## What it does

- **Agent loop with tools.** Read/edit files, run terminal commands, web search and page fetch, todo plans, asking the user. Every tool call goes through a permission prompt (once / for this session / always for this project / deny).
- **Multi-provider model router.** Manual mode (one model) or Auto mode (a ranked fallback chain). Switches on 429, 5xx, timeouts and network errors; a model that disappears from a provider (404/410) is skipped with a pause and shown in the chat. Never retries a bad request (400/422) on another model. Per-provider rate limits (per minute / per day) are checked before each call.
- **Model ranking from real data.** Hourly probes and live traffic give each model a success rate, latency (p50/p90), time to first token and tokens per second. A nightly "chain test" runs real tasks on the top models. Auto mode orders models by these numbers, not by benchmarks.
- **Free-API scout.** Daily check of provider catalogs for new free models and promos; new candidates show up as cards for review.
- **Cost and token dashboard.** Every request is plotted: prompt, cache hits, reasoning tokens, answer, and cost. Helped me study prompt caching and keep spending near zero.
- **Long-term memory.** A fact store (SQLite) with conflict handling (a new fact supersedes the old one, nothing is silently deleted) and a memory test harness that checks remember / recall / update / forget on several models.
- **Subagents.** Long tasks can be handed to a background subagent with its own context budget, then summarized back.
- **Telegram bots.** A secretary bot (email triage, calendar, notes, reminders, voice in and out), a dictation bot (speech-to-text), and a remote-command group for running checks on the machine.
- **Live voice.** Real-time voice conversation through Gemini Live; several questions in one turn are answered in order.
- **Self-update.** Pulls the new version, restarts as a `systemd --user` service and rolls back to the last verified release if the start fails. Unfinished tasks continue after a reboot.
- **Health alerts.** If a mail or messenger connection stays silent too long, or a background service or backup fails, the agent posts an alert with a plain status line (for example "⛔ Backup: failed") and a short explanation.

## Screenshots

| | |
|---|---|
| ![Chat](docs/img/chat.png) **Chat:** streaming answers, collapsible reasoning and tool calls | ![Permission](docs/img/permission.png) **Permissions:** every tool call needs approval |
| ![Chart](docs/img/chart.png) **Cost chart:** tokens, cache hits and cost per request | ![Models](docs/img/models.png) **Model registry:** groups, limits, live stats for Auto mode |
| ![Model picker](docs/img/model-picker.png) **Mode:** Manual or Auto | |

## Architecture

```mermaid
flowchart LR
  UI[Web UI<br/>chat + cost chart] <-->|WebSocket| S[Local server<br/>127.0.0.1, one-time token]
  TG[Telegram bots<br/>secretary, dictation, remote] <--> S
  S --> A[Agent loop]
  A --> T[Tools<br/>files, terminal, web, memory]
  A --> SA[Subagents]
  A --> R[Model router]
  R --> P1[(Provider A)]
  R --> P2[(Provider B)]
  R --> P3[(Provider C ...)]
  R --> ST[Stats + ranking]
  SC[Scout + probes<br/>hourly / nightly] --> ST
  A <--> M[(Memory<br/>SQLite facts)]
```

- **Runtime:** Node.js / Bun, plain ES modules, no framework. The web UI is vanilla JS.
- **Storage:** JSON files and SQLite in a data folder outside the code; keys live only there (file mode 0600) and are masked in the UI, logs and errors.
- **Network:** the server listens on localhost only and needs a one-time token. Provider traffic can go through a configurable HTTP proxy.
- **Safety:** permission prompts for tools, a loop detector, secret masking in logs and debug reports, and confirmation for destructive actions.

## Scale

Numbers from the private repo, as of December 22, 2026:

- about **81,000 lines** of source and **60,000 lines** of tests (about 700 test files, 3,200+ automated tests)
- about **2,100 commits**, **800+ pull requests** and **950 changelog entries** since mid-November 2026
- 10+ model providers wired in through one OpenAI-compatible interface

I design, test and run it myself, and I use AI coding agents heavily to write and review code. The parts I care most about are the rules: how to pick a model, when to switch, what counts as an error, and how to prove a change works with tests on real models.

## Code sample: model router

[`examples/model-router`](examples/model-router) is a small, standalone version of the routing rules described above. No dependencies, about 160 lines, with tests.

```bash
cd examples/model-router
node --test
```

## Stack

JavaScript (Node.js, Bun), SQLite, WebSocket, Playwright, Telegram Bot API, OpenAI-compatible LLM APIs, systemd, Linux. Earlier work: Python tools for road sensors and cameras, Zabbix, MikroTik networks.

## License

MIT for the code in this repository.
