#!/usr/bin/env node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const DEFAULT_VAULT = path.join(os.homedir(), "Obsidian Vault");
const VAULT_ROOT = path.resolve(process.env.OBSIDIAN_VAULT || DEFAULT_VAULT);
const MAX_RESOURCE_NOTES = 100;
const MAX_TOOL_RESULTS = 200;
const NOTE_URI_PREFIX = "obsidian://note/";
const INDEX_URI = "obsidian://vault/index";
const TOKEN_REGEX = /[\p{L}\p{N}][\p{L}\p{N}_-]+/gu;
const STOPWORDS = new Set([
  "about",
  "also",
  "and",
  "are",
  "from",
  "have",
  "https",
  "into",
  "note",
  "notes",
  "that",
  "this",
  "with",
  "yaml",
  "그것",
  "그리고",
  "노트",
  "대한",
  "문서",
  "설정",
  "옵시디언",
  "으로",
  "이것",
  "정리",
  "하는",
  "합니다",
]);

function normalizeRelativePath(notePath) {
  return notePath.replace(/\\/g, "/").replace(/^\/+/, "");
}

function isBlockedPath(relativePath) {
  return relativePath.split("/").some((part) => part.startsWith("."));
}

function resolveVaultPath(notePath) {
  const relativePath = normalizeRelativePath(notePath);
  if (!relativePath) {
    throw new Error("A note path is required.");
  }
  if (isBlockedPath(relativePath)) {
    throw new Error("Hidden paths are not allowed.");
  }

  const absolutePath = path.resolve(VAULT_ROOT, relativePath);
  const normalizedRoot = path.normalize(VAULT_ROOT);
  const normalizedPath = path.normalize(absolutePath);

  if (!normalizedPath.startsWith(normalizedRoot)) {
    throw new Error("Path is outside the configured vault.");
  }

  return {
    absolutePath,
    relativePath,
  };
}

async function ensureVaultExists() {
  const stats = await fs.stat(VAULT_ROOT);
  if (!stats.isDirectory()) {
    throw new Error(`Vault root is not a directory: ${VAULT_ROOT}`);
  }
}

async function walkMarkdownFiles(rootDir) {
  const stack = [rootDir];
  const results = [];

  while (stack.length > 0) {
    const currentDir = stack.pop();
    const entries = await fs.readdir(currentDir, { withFileTypes: true });

    for (const entry of entries) {
      if (entry.name.startsWith(".")) {
        continue;
      }

      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
        continue;
      }

      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".md")) {
        continue;
      }

      const relativePath = normalizeRelativePath(path.relative(VAULT_ROOT, fullPath));
      if (isBlockedPath(relativePath)) {
        continue;
      }

      results.push(relativePath);
    }
  }

  results.sort((a, b) => a.localeCompare(b));
  return results;
}

async function listNotes(directory = "") {
  const base = directory
    ? resolveVaultPath(directory).absolutePath
    : VAULT_ROOT;
  return walkMarkdownFiles(base);
}

async function readNote(relativePath) {
  const { absolutePath } = resolveVaultPath(relativePath);
  return fs.readFile(absolutePath, "utf8");
}

async function writeNote(relativePath, content) {
  const { absolutePath } = resolveVaultPath(relativePath);
  await fs.mkdir(path.dirname(absolutePath), { recursive: true });
  await fs.writeFile(absolutePath, content, "utf8");
}

async function appendNote(relativePath, content) {
  const { absolutePath } = resolveVaultPath(relativePath);
  await fs.mkdir(path.dirname(absolutePath), { recursive: true });
  await fs.appendFile(absolutePath, content, "utf8");
}

function splitFrontmatter(markdown) {
  const normalized = markdown.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return {
      frontmatter: "",
      body: normalized,
      hasFrontmatter: false,
    };
  }

  const closingIndex = normalized.indexOf("\n---\n", 4);
  if (closingIndex === -1) {
    return {
      frontmatter: "",
      body: normalized,
      hasFrontmatter: false,
    };
  }

  return {
    frontmatter: normalized.slice(4, closingIndex),
    body: normalized.slice(closingIndex + 5).replace(/^\n/, ""),
    hasFrontmatter: true,
  };
}

function parseFrontmatterEntries(frontmatter) {
  if (!frontmatter.trim()) {
    return [];
  }

  const lines = frontmatter.split("\n");
  const entries = [];
  let current = null;

  for (const line of lines) {
    const keyMatch = line.match(/^([A-Za-z0-9_-]+):(.*)$/);
    if (keyMatch && !line.startsWith(" ")) {
      if (current) {
        entries.push(current);
      }
      current = {
        key: keyMatch[1],
        lines: [line],
      };
      continue;
    }

    if (!current) {
      current = {
        key: "__raw__",
        lines: [],
      };
    }
    current.lines.push(line);
  }

  if (current) {
    entries.push(current);
  }

  return entries;
}

function serializeYamlScalar(value) {
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  throw new Error(`Unsupported frontmatter value type: ${typeof value}`);
}

function serializeYamlBlock(key, value) {
  if (value === undefined) {
    return null;
  }
  if (value === null) {
    return null;
  }

  if (Array.isArray(value)) {
    const items = value
      .map((item) => {
        if (typeof item !== "string" && typeof item !== "number" && typeof item !== "boolean") {
          throw new Error(`Unsupported array value for ${key}`);
        }
        return String(item).trim();
      })
      .filter(Boolean);

    if (items.length === 0) {
      return `${key}: []`;
    }

    return `${key}:\n${items.map((item) => `  - ${JSON.stringify(item)}`).join("\n")}`;
  }

  return `${key}: ${serializeYamlScalar(value)}`;
}

function buildUpdatedFrontmatter(existingFrontmatter, updates) {
  const preferredOrder = ["title", "date", "tags", "aliases"];
  const entries = parseFrontmatterEntries(existingFrontmatter);
  const entryMap = new Map(entries.map((entry) => [entry.key, entry]));

  for (const [key, value] of Object.entries(updates)) {
    const serialized = serializeYamlBlock(key, value);
    if (serialized === null) {
      entryMap.delete(key);
      continue;
    }

    entryMap.set(key, {
      key,
      lines: serialized.split("\n"),
    });
  }

  const orderedKeys = [];
  for (const key of preferredOrder) {
    if (entryMap.has(key)) {
      orderedKeys.push(key);
    }
  }
  for (const entry of entries) {
    if (!orderedKeys.includes(entry.key) && entryMap.has(entry.key)) {
      orderedKeys.push(entry.key);
    }
  }
  for (const key of entryMap.keys()) {
    if (!orderedKeys.includes(key)) {
      orderedKeys.push(key);
    }
  }

  return orderedKeys
    .map((key) => entryMap.get(key)?.lines.join("\n") ?? "")
    .filter(Boolean)
    .join("\n");
}

async function upsertFrontmatter(relativePath, updates) {
  let existing = "";
  try {
    existing = await readNote(relativePath);
  } catch {
    existing = "";
  }

  const { body, frontmatter } = splitFrontmatter(existing);
  const nextFrontmatter = buildUpdatedFrontmatter(frontmatter, updates);
  const nextContent = nextFrontmatter
    ? `---\n${nextFrontmatter}\n---\n\n${body}`.trimEnd() + "\n"
    : `${body}`.trimEnd() + "\n";

  await writeNote(relativePath, nextContent);
  return nextContent;
}

function extractHeadings(markdown) {
  return markdown
    .split("\n")
    .map((line) => line.match(/^(#{1,6})\s+(.*)$/))
    .filter(Boolean)
    .map((match) => ({
      level: match[1].length,
      text: match[2].trim(),
    }));
}

function extractWikiLinks(markdown) {
  const links = new Set();
  const regex = /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g;
  let match;
  while ((match = regex.exec(markdown)) !== null) {
    const target = match[1].trim();
    if (target) {
      links.add(target);
    }
  }
  return [...links];
}

function tokenizeText(text) {
  const matches = text.match(TOKEN_REGEX) ?? [];
  return matches
    .map((token) => token.toLowerCase())
    .filter((token) => !STOPWORDS.has(token));
}

function buildFrequencyMap(tokens) {
  const map = new Map();
  for (const token of tokens) {
    map.set(token, (map.get(token) ?? 0) + 1);
  }
  return map;
}

function scoreOverlap(sourceMap, candidateMap) {
  let overlap = 0;
  let sourceWeight = 0;
  let candidateWeight = 0;
  const shared = [];

  for (const value of sourceMap.values()) {
    sourceWeight += value * value;
  }
  for (const value of candidateMap.values()) {
    candidateWeight += value * value;
  }

  for (const [token, sourceCount] of sourceMap.entries()) {
    const candidateCount = candidateMap.get(token);
    if (!candidateCount) {
      continue;
    }

    overlap += Math.min(sourceCount, candidateCount);
    shared.push([token, sourceCount + candidateCount]);
  }

  const denominator = Math.sqrt(sourceWeight) * Math.sqrt(candidateWeight);
  if (!denominator || overlap === 0) {
    return {
      score: 0,
      sharedTokens: [],
    };
  }

  shared.sort((a, b) => b[1] - a[1]);
  return {
    score: overlap / denominator,
    sharedTokens: shared.slice(0, 5).map(([token]) => token),
  };
}

async function buildNoteOutline(relativePath) {
  const content = await readNote(relativePath);
  const { frontmatter, body, hasFrontmatter } = splitFrontmatter(content);
  const headings = extractHeadings(body);
  const preview = body
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .slice(0, 8);

  return {
    path: relativePath,
    title: headings[0]?.text ?? path.basename(relativePath, ".md"),
    hasFrontmatter,
    frontmatter,
    headings,
    wikilinks: extractWikiLinks(body),
    preview,
    wordCount: tokenizeText(body).length,
  };
}

async function suggestRelatedNotes(relativePath, limit = 5) {
  const sourceContent = await readNote(relativePath);
  const { body } = splitFrontmatter(sourceContent);
  const sourceOutline = await buildNoteOutline(relativePath);
  const sourceTerms = buildFrequencyMap(
    tokenizeText(`${relativePath}\n${sourceOutline.title}\n${body.slice(0, 6000)}`),
  );
  const notes = await listNotes();
  const scored = [];

  for (const candidatePath of notes) {
    if (candidatePath === relativePath) {
      continue;
    }

    const candidateContent = await readNote(candidatePath);
    const candidateBody = splitFrontmatter(candidateContent).body;
    const candidateTerms = buildFrequencyMap(
      tokenizeText(`${candidatePath}\n${candidateBody.slice(0, 4000)}`),
    );
    const { score, sharedTokens } = scoreOverlap(sourceTerms, candidateTerms);
    if (score <= 0) {
      continue;
    }

    scored.push({
      path: candidatePath,
      score: Number(score.toFixed(4)),
      sharedTokens,
    });
  }

  return scored
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, Math.min(limit, MAX_TOOL_RESULTS));
}

async function searchNotes(query, limit = 50) {
  const lowered = query.toLowerCase();
  const allNotes = await listNotes();
  const results = [];

  for (const notePath of allNotes) {
    let matched = notePath.toLowerCase().includes(lowered);
    if (!matched) {
      try {
        matched = new RegExp(query, "i").test(notePath);
      } catch {
        matched = false;
      }
    }

    if (matched) {
      results.push(notePath);
      if (results.length >= Math.min(limit, MAX_TOOL_RESULTS)) {
        break;
      }
    }
  }

  return results;
}

function noteUri(relativePath) {
  return `${NOTE_URI_PREFIX}${encodeURIComponent(normalizeRelativePath(relativePath))}`;
}

function decodeNoteUri(uri) {
  if (!uri.startsWith(NOTE_URI_PREFIX)) {
    throw new Error(`Unsupported resource URI: ${uri}`);
  }
  return decodeURIComponent(uri.slice(NOTE_URI_PREFIX.length));
}

async function buildVaultIndex() {
  const notes = await listNotes();
  return {
    vaultRoot: VAULT_ROOT,
    noteCount: notes.length,
    notes: notes.slice(0, MAX_RESOURCE_NOTES),
  };
}

function asTextResult(text) {
  return {
    content: [{ type: "text", text }],
  };
}

function asErrorResult(error) {
  const message = error instanceof Error ? error.message : String(error);
  return {
    content: [{ type: "text", text: `Error: ${message}` }],
    isError: true,
  };
}

const server = new Server(
  {
    name: "obsidian-local-vault",
    version: "1.0.0",
  },
  {
    capabilities: {
      resources: {},
      tools: {},
    },
  },
);

server.setRequestHandler(ListResourcesRequestSchema, async () => {
  const notes = await listNotes();
  return {
    resources: [
      {
        uri: INDEX_URI,
        name: "Vault Index",
        description: "Summary of the Obsidian vault and the first batch of notes.",
        mimeType: "application/json",
      },
      ...notes.slice(0, MAX_RESOURCE_NOTES).map((relativePath) => ({
        uri: noteUri(relativePath),
        name: relativePath,
        mimeType: "text/markdown",
      })),
    ],
  };
});

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const { uri } = request.params;

  if (uri === INDEX_URI) {
    const index = await buildVaultIndex();
    return {
      contents: [
        {
          uri,
          mimeType: "application/json",
          text: JSON.stringify(index, null, 2),
        },
      ],
    };
  }

  const relativePath = decodeNoteUri(uri);
  const content = await readNote(relativePath);
  return {
    contents: [
      {
        uri,
        mimeType: "text/markdown",
        text: content,
      },
    ],
  };
});

server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: "list_notes",
        description: "List markdown notes in the Obsidian vault.",
        inputSchema: {
          type: "object",
          properties: {
            directory: {
              type: "string",
              description: "Optional directory inside the vault.",
            },
            limit: {
              type: "integer",
              description: "Maximum number of notes to return.",
            },
          },
        },
      },
      {
        name: "search_notes",
        description: "Search note paths by substring or regex.",
        inputSchema: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description: "Substring or regex to match against note paths.",
            },
            limit: {
              type: "integer",
              description: "Maximum number of matches to return.",
            },
          },
          required: ["query"],
        },
      },
      {
        name: "read_note",
        description: "Read a markdown note from the vault.",
        inputSchema: {
          type: "object",
          properties: {
            path: {
              type: "string",
              description: "Path to the note relative to the vault root.",
            },
          },
          required: ["path"],
        },
      },
      {
        name: "write_note",
        description: "Create or replace a markdown note in the vault.",
        inputSchema: {
          type: "object",
          properties: {
            path: {
              type: "string",
              description: "Path to the note relative to the vault root.",
            },
            content: {
              type: "string",
              description: "Full markdown content for the note.",
            },
          },
          required: ["path", "content"],
        },
      },
      {
        name: "append_note",
        description: "Append markdown content to the end of a note.",
        inputSchema: {
          type: "object",
          properties: {
            path: {
              type: "string",
              description: "Path to the note relative to the vault root.",
            },
            content: {
              type: "string",
              description: "Markdown content to append.",
            },
          },
          required: ["path", "content"],
        },
      },
      {
        name: "upsert_frontmatter",
        description: "Create or update YAML frontmatter fields for a note.",
        inputSchema: {
          type: "object",
          properties: {
            path: {
              type: "string",
              description: "Path to the note relative to the vault root.",
            },
            title: {
              type: "string",
              description: "Title field for frontmatter.",
            },
            tags: {
              type: "array",
              items: { type: "string" },
              description: "Tags to store in frontmatter.",
            },
            date: {
              type: "string",
              description: "Date string to store in frontmatter.",
            },
            aliases: {
              type: "array",
              items: { type: "string" },
              description: "Aliases to store in frontmatter.",
            },
            fields: {
              type: "object",
              description: "Additional simple frontmatter fields.",
            },
          },
          required: ["path"],
        },
      },
      {
        name: "get_note_outline",
        description: "Extract headings, wikilinks, preview text, and frontmatter from a note.",
        inputSchema: {
          type: "object",
          properties: {
            path: {
              type: "string",
              description: "Path to the note relative to the vault root.",
            },
          },
          required: ["path"],
        },
      },
      {
        name: "suggest_related_notes",
        description: "Suggest related notes by content and filename overlap.",
        inputSchema: {
          type: "object",
          properties: {
            path: {
              type: "string",
              description: "Path to the source note relative to the vault root.",
            },
            limit: {
              type: "integer",
              description: "Maximum number of suggested notes.",
            },
          },
          required: ["path"],
        },
      },
    ],
  };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  try {
    const { name, arguments: args = {} } = request.params;

    switch (name) {
      case "list_notes": {
        const notes = await listNotes(args.directory || "");
        const limit = Math.min(Number(args.limit) || 50, MAX_TOOL_RESULTS);
        return asTextResult(notes.slice(0, limit).join("\n") || "No notes found.");
      }
      case "search_notes": {
        if (!args.query || typeof args.query !== "string") {
          throw new Error("search_notes requires a string query.");
        }
        const matches = await searchNotes(args.query, Number(args.limit) || 50);
        return asTextResult(matches.join("\n") || "No matches found.");
      }
      case "read_note": {
        if (!args.path || typeof args.path !== "string") {
          throw new Error("read_note requires a string path.");
        }
        const content = await readNote(args.path);
        return asTextResult(content);
      }
      case "write_note": {
        if (!args.path || typeof args.path !== "string") {
          throw new Error("write_note requires a string path.");
        }
        if (typeof args.content !== "string") {
          throw new Error("write_note requires string content.");
        }
        await writeNote(args.path, args.content);
        return asTextResult(`Wrote ${args.path}`);
      }
      case "append_note": {
        if (!args.path || typeof args.path !== "string") {
          throw new Error("append_note requires a string path.");
        }
        if (typeof args.content !== "string") {
          throw new Error("append_note requires string content.");
        }
        await appendNote(args.path, args.content);
        return asTextResult(`Appended to ${args.path}`);
      }
      case "upsert_frontmatter": {
        if (!args.path || typeof args.path !== "string") {
          throw new Error("upsert_frontmatter requires a string path.");
        }
        const updates = {
          title: args.title,
          tags: Array.isArray(args.tags) ? args.tags : undefined,
          date: args.date,
          aliases: Array.isArray(args.aliases) ? args.aliases : undefined,
          ...(args.fields && typeof args.fields === "object" ? args.fields : {}),
        };
        const content = await upsertFrontmatter(args.path, updates);
        return asTextResult(content);
      }
      case "get_note_outline": {
        if (!args.path || typeof args.path !== "string") {
          throw new Error("get_note_outline requires a string path.");
        }
        const outline = await buildNoteOutline(args.path);
        return asTextResult(JSON.stringify(outline, null, 2));
      }
      case "suggest_related_notes": {
        if (!args.path || typeof args.path !== "string") {
          throw new Error("suggest_related_notes requires a string path.");
        }
        const suggestions = await suggestRelatedNotes(args.path, Number(args.limit) || 5);
        return asTextResult(JSON.stringify(suggestions, null, 2));
      }
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  } catch (error) {
    return asErrorResult(error);
  }
});

await ensureVaultExists();

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`[obsidian-local-vault] serving ${VAULT_ROOT}`);
