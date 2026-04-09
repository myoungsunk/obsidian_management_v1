#!/usr/bin/env node

import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const serverPath = path.join(__dirname, "obsidian-mcp-server.mjs");
const vaultPath = process.env.OBSIDIAN_TEST_VAULT
  || path.join(__dirname, "..", "tmp", "obsidian-test-vault");
const sourceNote = "Projects/AI Workflow.md";
const outputNote = "Inbox/Auto Metadata Test.md";

function extractText(result) {
  const textPart = result.content?.find((item) => item.type === "text");
  return textPart?.text ?? "";
}

const client = new Client({
  name: "obsidian-mcp-smoke-test",
  version: "1.0.0",
}, {
  capabilities: {},
});

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [serverPath],
  env: {
    ...process.env,
    OBSIDIAN_VAULT: vaultPath,
  },
});

try {
  await client.connect(transport);

  const resources = await client.listResources();
  const tools = await client.listTools();
  const outline = await client.callTool({
    name: "get_note_outline",
    arguments: {
      path: sourceNote,
    },
  });
  const related = await client.callTool({
    name: "suggest_related_notes",
    arguments: {
      path: sourceNote,
      limit: 3,
    },
  });
  const frontmatter = await client.callTool({
    name: "upsert_frontmatter",
    arguments: {
      path: outputNote,
      title: "Auto Metadata Test",
      tags: ["obsidian", "ai", "metadata"],
      date: "2026-03-16",
      aliases: ["Metadata Smoke Test"],
      fields: {
        status: "draft",
      },
    },
  });
  const writtenNote = await client.callTool({
    name: "read_note",
    arguments: {
      path: outputNote,
    },
  });

  const summary = {
    vaultPath,
    resourceCount: resources.resources.length,
    toolNames: tools.tools.map((tool) => tool.name),
    outline: JSON.parse(extractText(outline)),
    related: JSON.parse(extractText(related)),
    frontmatter: extractText(frontmatter),
    writtenNote: extractText(writtenNote),
  };

  console.log(JSON.stringify(summary, null, 2));
} finally {
  await transport.close();
}
