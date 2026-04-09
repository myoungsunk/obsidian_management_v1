# Obsidian Tools

Standalone Obsidian vault automation and local MCP server.

## Included

- `scripts/`: vault maintenance scripts and MCP entry points
- `profiles/`: workflow profiles such as `vaultpilot-phase1.json`
- `results/`: runtime output directory created by the scripts

## Install

```powershell
npm install
```

## Main Entry Points

- `scripts/vaultpilot-phase1.ps1`: inbox organize -> daily note summary -> related note links
- `scripts/maintain-real-vault.ps1`: compose organize/daily/link/export tasks
- `scripts/obsidian-mcp-server.mjs`: local stdio MCP server for a vault
- `scripts/register-obsidian-startup-tasks.ps1`: register Windows scheduled tasks

## Runtime Requirements

- Set `OBSIDIAN_VAULT` or keep your vault at `$HOME\\Obsidian Vault`
- Set `OPENAI_API_KEY` for AI-powered organize/daily/link flows
- If `OPENAI_API_KEY` is missing, the scripts also check `.obsidian/plugins/copilot/data.json`

## Notes

- Runtime outputs under `results/` are ignored by Git
- This folder is self-contained and can be pushed on its own with `git subtree`
