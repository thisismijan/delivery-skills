# macOS Menu-Bar Companion for Agent Session Monitor

Lightweight macOS menu-bar pill that polls the local Agent Session Monitor (`http://127.0.0.1:4319/api/sessions`) and shows active sessions, sessions needing input, unviewed completions, token totals, and quick actions (`Open Dashboard`, `Refresh`, and confirmation-guarded `Stop Killable Sessions`).

## Prerequisite

Start the local monitor server first:

```bash
cd factory && bun run scripts/monitor-server.ts
```

## Option 1: SwiftBar / xbar Plugin

Install SwiftBar first if not already installed:

```bash
brew install --cask swiftbar
```

Then install the plugin and launch SwiftBar:

```bash
cd factory && bun run scripts/monitor-menubar.ts --install-swiftbar "$HOME/Library/Application Support/SwiftBar/Plugins"
open -a SwiftBar
```

## Option 2: Zero-Dependency Native macOS Menu-Bar App

```bash
mkdir -p "$HOME/.local/bin"
swiftc -O -framework AppKit factory/scripts/menubar/AgentMonitorBar.swift -o "$HOME/.local/bin/AgentMonitorBar"
"$HOME/.local/bin/AgentMonitorBar" &
```

## CLI Usage

```bash
bun run factory/scripts/monitor-menubar.ts --format text
bun run factory/scripts/monitor-menubar.ts --format json
bun run factory/scripts/monitor-menubar.ts --format swiftbar --url http://127.0.0.1:4319
```

## Security

- **Loopback-only**: Both the CLI and native Swift app strictly refuse any non-`127.0.0.1` / non-`localhost` URL.
- **Safe Stop Killable Sessions**: Only targets explicitly confirmed sessions with `canKill: true` (skipping read-only IDE sessions) and requires explicit confirmation before sending `POST /api/sessions/kill-all`.
