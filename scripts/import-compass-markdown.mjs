#!/usr/bin/env node

import fs from "node:fs/promises";
import path from "node:path";

const vaultRoot = process.argv[2] || process.env.OBSIDIAN_VAULT;
const targetFolder = process.argv[3] || "Compass Imports";
const sourceFiles = process.argv.slice(4);

if (!vaultRoot || sourceFiles.length === 0) {
  console.error("Usage: node scripts/import-compass-markdown.mjs <vault-root> [target-folder] <source-file>...");
  process.exit(1);
}

function normalizeFileName(name) {
  return name
    .replace(/[<>:"/\\|?*]/g, " - ")
    .replace(/\s+/g, " ")
    .replace(/\.+$/g, "")
    .trim();
}

function deriveTitle(content, fallbackName) {
  const firstLine = content.replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0].trim();
  if (firstLine.startsWith("#")) {
    return firstLine.replace(/^#+\s*/, "").trim();
  }
  return fallbackName;
}

async function ensureUniquePath(basePath) {
  const { dir, name, ext } = path.parse(basePath);
  let candidate = basePath;
  let counter = 2;

  while (true) {
    try {
      await fs.access(candidate);
      candidate = path.join(dir, `${name} (${counter})${ext}`);
      counter += 1;
    } catch {
      return candidate;
    }
  }
}

const destinationRoot = path.join(vaultRoot, targetFolder);
await fs.mkdir(destinationRoot, { recursive: true });

const imported = [];

for (const sourceFile of sourceFiles) {
  const content = await fs.readFile(sourceFile, "utf8");
  const fallbackName = path.basename(sourceFile, path.extname(sourceFile));
  const title = deriveTitle(content, fallbackName);
  const fileName = `${normalizeFileName(title)}.md`;
  const destination = await ensureUniquePath(path.join(destinationRoot, fileName));

  await fs.writeFile(destination, content, "utf8");

  imported.push({
    source: sourceFile,
    title,
    destination,
  });
}

console.log(JSON.stringify({
  vaultRoot,
  targetFolder,
  imported,
}, null, 2));
