#!/usr/bin/env node

import fs from "node:fs/promises";
import path from "node:path";

const vaultRoot = process.argv[2] || process.env.OBSIDIAN_VAULT;

if (!vaultRoot) {
  console.error("Usage: node scripts/export-obsidian-vault.mjs <vault-root>");
  process.exit(1);
}

function normalizeRelativePath(notePath) {
  return notePath.replace(/\\/g, "/").replace(/^\/+/, "");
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

      results.push(fullPath);
    }
  }

  results.sort((a, b) => a.localeCompare(b));
  return results;
}

function splitFrontmatter(markdown) {
  const normalized = markdown.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return {
      hasFrontmatter: false,
      frontmatter: "",
      body: normalized,
    };
  }

  const closingIndex = normalized.indexOf("\n---\n", 4);
  if (closingIndex === -1) {
    return {
      hasFrontmatter: false,
      frontmatter: "",
      body: normalized,
    };
  }

  return {
    hasFrontmatter: true,
    frontmatter: normalized.slice(4, closingIndex),
    body: normalized.slice(closingIndex + 5).replace(/^\n/, ""),
  };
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
    const value = match[1].trim();
    if (value) {
      links.add(value);
    }
  }

  return [...links];
}

const files = await walkMarkdownFiles(vaultRoot);
const notes = [];

for (const fullPath of files) {
  const relativePath = normalizeRelativePath(path.relative(vaultRoot, fullPath));
  const raw = await fs.readFile(fullPath, "utf8");
  const stat = await fs.stat(fullPath);
  const { hasFrontmatter, frontmatter, body } = splitFrontmatter(raw);
  const headings = extractHeadings(body);
  const preview = body
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 20);

  notes.push({
    path: relativePath,
    sizeBytes: stat.size,
    hasFrontmatter,
    frontmatter,
    headings,
    wikilinks: extractWikiLinks(body),
    preview,
    content: raw,
  });
}

console.log(JSON.stringify({
  vaultRoot,
  noteCount: notes.length,
  notes,
}, null, 2));
