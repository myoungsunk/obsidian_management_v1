#!/usr/bin/env node

import fs from "node:fs/promises";
import path from "node:path";

import {
  DEFAULT_VAULTPILOT_MODEL,
  clipTextForPrompt,
  createStructuredOpenAIResponse,
  normalizeVaultPilotModel,
} from "./lib/openai-responses.mjs";

const RELATED_START = "<!-- codex:related-start -->";
const RELATED_END = "<!-- codex:related-end -->";
const ORIGINAL_START = "<!-- codex:original-start -->";
const ORGANIZED_MARKER = "<!-- codex:organized -->";
const TOKEN_REGEX = /[\p{L}\p{N}][\p{L}\p{N}_-]+/gu;
const MAX_RELATED = 5;
const MIN_SHARED = 2;
const OPENAI_MODEL = normalizeVaultPilotModel(
  process.env.VAULTPILOT_OPENAI_MODEL || process.env.OPENAI_MODEL || DEFAULT_VAULTPILOT_MODEL,
);
const RELATED_LINK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    related: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          link: { type: "string" },
          reason: { type: "string" },
        },
        required: ["link", "reason"],
      },
    },
  },
  required: ["related"],
};

const STOPWORDS = new Set([
  "about",
  "after",
  "all",
  "an",
  "also",
  "analysis",
  "and",
  "any",
  "are",
  "as",
  "across",
  "algorithm",
  "at",
  "art",
  "based",
  "been",
  "being",
  "but",
  "by",
  "between",
  "both",
  "can",
  "com",
  "comprehensive",
  "compass",
  "cost",
  "defense",
  "doi",
  "each",
  "figure",
  "fig",
  "for",
  "from",
  "gpt",
  "have",
  "https",
  "http",
  "ieee",
  "ieeexplore",
  "image",
  "images",
  "img",
  "in",
  "indoor",
  "into",
  "is",
  "landscape",
  "market",
  "more",
  "note",
  "notes",
  "of",
  "open",
  "phd",
  "png",
  "positioning",
  "pdf",
  "report",
  "requirements",
  "research",
  "section",
  "standards",
  "study",
  "summary",
  "system",
  "systems",
  "survey",
  "technical",
  "that",
  "the",
  "their",
  "them",
  "then",
  "this",
  "those",
  "through",
  "to",
  "text",
  "imports",
  "on",
  "pasted",
  "was",
  "www",
  "using",
  "verified",
  "with",
  "org",
  "노트",
  "또는",
  "아직",
  "않은",
]);

function normalizeRelativePath(filePath) {
  return filePath.replace(/\\/g, "/").replace(/^\/+/, "");
}

function printUsageAndExit() {
  console.error(
    "Usage: node scripts/link-obsidian-notes.mjs [<vault-root>] [--target-prefix <prefix>] [--exclude-prefix <prefix>] [--write]",
  );
  process.exit(1);
}

function parseArgs(argv) {
  const options = {
    targetPrefixes: [],
    excludePrefixes: [],
    write: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case "--target-prefix":
        options.targetPrefixes.push(argv[index + 1] ?? "");
        index += 1;
        break;
      case "--exclude-prefix":
        options.excludePrefixes.push(argv[index + 1] ?? "");
        index += 1;
        break;
      case "--write":
        options.write = true;
        break;
      default:
        if (!arg.startsWith("--") && !options.vault) {
          options.vault = arg;
          break;
        }
        printUsageAndExit();
    }
  }

  return options;
}

function matchesAnyPrefix(relativePath, prefixes) {
  return prefixes.some((prefix) => relativePath.startsWith(prefix));
}

const options = parseArgs(process.argv.slice(2));
const vaultRoot = options.vault || process.env.OBSIDIAN_VAULT;
const shouldWrite = options.write;
const targetPrefixes = [...new Set(options.targetPrefixes.map((value) => normalizeRelativePath(value)).filter(Boolean))];
const excludePrefixes = [...new Set(options.excludePrefixes.map((value) => normalizeRelativePath(value)).filter(Boolean))];

if (!vaultRoot) {
  printUsageAndExit();
}

async function walkMarkdownFiles(rootDir) {
  const stack = [rootDir];
  const files = [];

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

      if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        files.push(fullPath);
      }
    }
  }

  files.sort((a, b) => a.localeCompare(b));
  return files;
}

function splitFrontmatter(markdown) {
  const normalized = markdown.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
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

function serializeYamlBlock(key, value) {
  if (value === undefined || value === null) {
    return null;
  }

  if (Array.isArray(value)) {
    const items = value.map((item) => String(item).trim()).filter(Boolean);
    if (items.length === 0) {
      return `${key}: []`;
    }
    return `${key}:\n${items.map((item) => `  - ${JSON.stringify(item)}`).join("\n")}`;
  }

  return `${key}: ${JSON.stringify(String(value))}`;
}

function buildUpdatedFrontmatter(existingFrontmatter, updates) {
  const preferredOrder = ["title", "date", "tags", "related", "aliases"];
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

function parseFrontmatterTitle(frontmatter) {
  const match = frontmatter.match(/^title:\s+"?(.+?)"?$/m);
  return match ? match[1].trim() : "";
}

function parseFrontmatterTags(frontmatter) {
  const match = frontmatter.match(/^tags:\n((?:  - .*\n?)*)/m);
  if (!match || !match[1]) {
    return [];
  }
  return match[1]
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2).trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
}

function extractPrimaryBody(body) {
  if (!body.includes(ORIGINAL_START)) {
    return body.trim();
  }

  const original = body.split(ORIGINAL_START)[1] || "";
  return original.replace(/^## Original Content\s*/m, "").trim();
}

function extractTitle(relativePath, frontmatter, body) {
  const fromFrontmatter = parseFrontmatterTitle(frontmatter);
  if (fromFrontmatter) {
    return fromFrontmatter;
  }

  const headingMatch = body.match(/^#\s+(.+)$/m);
  if (headingMatch) {
    return headingMatch[1].trim();
  }

  return path.basename(relativePath, ".md");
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
    if (target && !/\.(png|jpg|jpeg|gif|webp|pdf)$/i.test(target)) {
      links.add(target);
    }
  }

  return [...links];
}

function tokenizeText(text) {
  const matches = text.match(TOKEN_REGEX) ?? [];
  return matches
    .map((token) => token.toLowerCase())
    .filter((token) => token.length >= 2)
    .filter((token) => !STOPWORDS.has(token));
}

function toTokenSet(tokens) {
  return new Set(tokens);
}

function buildTokenFrequency(tokens) {
  const frequency = new Map();
  for (const token of tokens) {
    frequency.set(token, (frequency.get(token) ?? 0) + 1);
  }
  return frequency;
}

function scoreSimilarity(source, candidate) {
  const shared = [];

  const allTokens = new Set([
    ...source.titleTokens,
    ...source.tagTokens,
    ...source.headingTokens,
    ...source.bodyTokens.keys(),
    ...candidate.titleTokens,
    ...candidate.tagTokens,
    ...candidate.headingTokens,
    ...candidate.bodyTokens.keys(),
  ]);

  for (const token of allTokens) {
    let weight = 0;

    if (source.titleTokens.has(token) && candidate.titleTokens.has(token)) {
      weight += 6;
    }
    if (source.tagTokens.has(token) && candidate.tagTokens.has(token)) {
      weight += 5;
    }
    if (source.headingTokens.has(token) && candidate.headingTokens.has(token)) {
      weight += 3;
    }

    const sourceBodyCount = source.bodyTokens.get(token) ?? 0;
    const candidateBodyCount = candidate.bodyTokens.get(token) ?? 0;
    weight += Math.min(sourceBodyCount, candidateBodyCount);

    if (weight > 0) {
      shared.push({
        token,
        weight,
      });
    }
  }

  if (shared.length === 0) {
    return {
      score: 0,
      sharedTokens: [],
    };
  }

  shared.sort((a, b) => b.weight - a.weight || a.token.localeCompare(b.token));
  return {
    score: shared.slice(0, 6).reduce((sum, item) => sum + item.weight, 0),
    sharedTokens: shared.slice(0, 4).map((item) => item.token),
  };
}

function linkPath(relativePath) {
  return normalizeRelativePath(relativePath).replace(/\.md$/i, "");
}

function dedupeRelatedItems(items, limit = MAX_RELATED) {
  const related = [];
  const seen = new Set();

  for (const item of items ?? []) {
    const link = String(item?.link ?? "").trim();
    const reason = String(item?.reason ?? "").replace(/\s+/g, " ").trim();
    if (!link || seen.has(link)) {
      continue;
    }

    seen.add(link);
    related.push({
      ...item,
      link,
      reason,
    });
    if (related.length >= limit) {
      break;
    }
  }

  return related;
}

function buildRelatedSection(relatedNotes) {
  const lines = [
    "## Related Notes",
    RELATED_START,
  ];

  if (relatedNotes.length === 0) {
    lines.push("- No strong keyword-based matches yet.");
  } else {
    for (const note of relatedNotes) {
      const reason = String(note.reason ?? "").trim();
      const keywordText = Array.isArray(note.sharedTokens)
        ? note.sharedTokens.map((token) => `\`${token}\``).join(", ")
        : "";
      const explanation = reason || keywordText;
      lines.push(`- [[${note.link}]]${explanation ? `: ${explanation}` : ""}`);
    }
  }

  lines.push(RELATED_END);
  return lines.join("\n");
}

function buildCandidateSummary(note) {
  const headingText = note.headings.slice(0, 3).map((heading) => heading.text).join(", ");
  const bodyPreview = [...note.bodyTokens.keys()].slice(0, 20).join(", ");
  const parts = [
    note.title,
    headingText ? `headings: ${headingText}` : "",
    bodyPreview ? `keywords: ${bodyPreview}` : "",
  ].filter(Boolean);
  return clipTextForPrompt(parts.join(" | "), 260);
}

async function generateRelatedLinksWithAI({ vaultRoot, note, candidateItems }) {
  const candidatePrompt = candidateItems
    .slice(0, 10)
    .map((candidate, index) => [
      `${index + 1}. ${candidate.link}`,
      `title: ${candidate.title}`,
      `why_shortlisted: ${candidate.sharedTokens.join(", ") || "existing wiki link or folder/topic overlap"}`,
      `summary_hint: ${buildCandidateSummary(candidate)}`,
    ].join("\n"))
    .join("\n\n");

  const userPrompt = [
    "Choose the strongest related notes for this Obsidian note.",
    "",
    `Path: ${note.relativePath}`,
    `Title: ${note.title}`,
    `Existing tags: ${note.tags.join(", ") || "(none)"}`,
    "",
    "Note excerpt:",
    clipTextForPrompt(note.primaryBody ?? "", 7000) || "(empty)",
    "",
    "Allowed candidate links:",
    candidatePrompt || "(none)",
    "",
    "Requirements:",
    "- Return 0 to 5 items.",
    "- Use only links from the allowed candidate list.",
    "- Reasons should be short and concrete.",
    "- Prefer topic overlap, dependency, or follow-up value over superficial keyword overlap.",
  ].join("\n");

  return createStructuredOpenAIResponse({
    vaultRoot,
    model: OPENAI_MODEL,
    schemaName: "vaultpilot_related_links",
    schema: RELATED_LINK_SCHEMA,
    systemPrompt:
      "You connect Obsidian notes for a research vault. Return structured JSON only. Never invent links. Keep reasons concise and useful.",
    userPrompt,
    reasoningEffort: "medium",
    verbosity: "low",
    maxOutputTokens: 900,
  });
}

function replaceManagedRelatedSection(body, relatedSection) {
  const managedPattern = new RegExp(
    `## Related Notes\\n${RELATED_START}[\\s\\S]*?${RELATED_END}\\n?`,
    "m",
  );

  if (managedPattern.test(body)) {
    return body.replace(managedPattern, `${relatedSection}\n`);
  }

  if (body.includes(ORGANIZED_MARKER) && body.includes(ORIGINAL_START)) {
    const headingIndex = body.indexOf("## Related Notes");
    const originalIndex = body.indexOf(ORIGINAL_START);
    if (headingIndex !== -1 && originalIndex !== -1 && headingIndex < originalIndex) {
      return `${body.slice(0, headingIndex)}${relatedSection}\n\n${body.slice(originalIndex)}`;
    }
  }

  const trimmed = body.trimEnd();
  return `${trimmed}\n\n${relatedSection}\n`;
}

const noteFiles = await walkMarkdownFiles(vaultRoot);
const notes = [];

for (const fullPath of noteFiles) {
  const relativePath = normalizeRelativePath(path.relative(vaultRoot, fullPath));
  if (matchesAnyPrefix(relativePath, excludePrefixes)) {
    continue;
  }
  const raw = await fs.readFile(fullPath, "utf8");
  const { hasFrontmatter, frontmatter, body } = splitFrontmatter(raw);
  const primaryBody = extractPrimaryBody(body);
  const title = extractTitle(relativePath, frontmatter, primaryBody);
  const headings = extractHeadings(primaryBody);
  const tags = parseFrontmatterTags(frontmatter);
  const wikiLinks = extractWikiLinks(primaryBody);
  const titleTokens = toTokenSet(tokenizeText(title));
  const folderName = path.dirname(relativePath) === "."
    ? ""
    : path.dirname(relativePath).replace(/compass imports/gi, "");
  const folderTokens = toTokenSet(tokenizeText(folderName));
  const tagTokens = toTokenSet(tokenizeText(tags.join(" ")));
  const headingTokens = toTokenSet(tokenizeText(headings.map((heading) => heading.text).join("\n")));
  const bodyTokens = buildTokenFrequency(tokenizeText(primaryBody.slice(0, 5000)));

  for (const token of folderTokens) {
    headingTokens.add(token);
  }

  notes.push({
    fullPath,
    relativePath,
    isTarget: targetPrefixes.length === 0 || matchesAnyPrefix(relativePath, targetPrefixes),
    raw,
    hasFrontmatter,
    frontmatter,
    body,
    primaryBody,
    title,
    headings,
    tags,
    wikiLinks,
    titleTokens,
    tagTokens,
    headingTokens,
    bodyTokens,
  });
}

for (const note of notes) {
  const candidates = notes
    .filter((candidate) => candidate.relativePath !== note.relativePath)
    .map((candidate) => {
      const similarity = scoreSimilarity(note, candidate);
      return {
        relativePath: candidate.relativePath,
        link: linkPath(candidate.relativePath),
        title: candidate.title,
        score: similarity.score,
        sharedTokens: similarity.sharedTokens,
        headings: candidate.headings,
        bodyTokens: candidate.bodyTokens,
      };
    })
    .filter((candidate) => candidate.score >= 6 && candidate.sharedTokens.length >= MIN_SHARED)
    .sort((a, b) => b.score - a.score || a.link.localeCompare(b.link))
    .slice(0, MAX_RELATED);

  const existingLinks = note.wikiLinks
    .map((link) => notes.find((candidate) => linkPath(candidate.relativePath) === link))
    .filter(Boolean)
    .map((candidate) => ({
      relativePath: candidate.relativePath,
      link: linkPath(candidate.relativePath),
      title: candidate.title,
      score: 1,
      sharedTokens: [],
      headings: candidate.headings,
      bodyTokens: candidate.bodyTokens,
    }));

  const merged = [];
  const seen = new Set();

  for (const item of [...candidates, ...existingLinks]) {
    if (seen.has(item.link)) {
      continue;
    }
    seen.add(item.link);
    merged.push(item);
  }

  let relatedNotes = merged.slice(0, MAX_RELATED);
  if (note.isTarget && note.primaryBody.trim()) {
    const aiResult = await generateRelatedLinksWithAI({
      vaultRoot,
      note,
      candidateItems: relatedNotes,
    });
    const allowedLinks = new Set(relatedNotes.map((item) => item.link));
    const selected = dedupeRelatedItems(aiResult.parsed.related)
      .filter((item) => allowedLinks.has(item.link))
      .map((item) => ({
        ...relatedNotes.find((candidate) => candidate.link === item.link),
        link: item.link,
        reason: item.reason,
      }))
      .filter(Boolean);
    if (selected.length > 0) {
      relatedNotes = selected;
    }
  }

  const relatedSection = buildRelatedSection(relatedNotes);
  const nextBody = replaceManagedRelatedSection(note.body, relatedSection);

  let nextFrontmatter = note.frontmatter;
  if (note.hasFrontmatter) {
    nextFrontmatter = buildUpdatedFrontmatter(note.frontmatter, {
      related: relatedNotes.map((item) => item.link),
    });
  }

  note.relatedNotes = relatedNotes;
  note.nextContent = note.hasFrontmatter
    ? `---\n${nextFrontmatter}\n---\n\n${nextBody.trimStart()}`
    : nextBody;
}

if (shouldWrite) {
  for (const note of notes.filter((item) => item.isTarget)) {
    await fs.writeFile(note.fullPath, note.nextContent, "utf8");
  }
}

console.log(JSON.stringify({
  vaultRoot,
  noteCount: notes.length,
  updatedNoteCount: notes.filter((note) => note.isTarget).length,
  model: OPENAI_MODEL,
  mode: shouldWrite ? "write" : "preview",
  targetPrefixes,
  excludePrefixes,
  notes: notes.filter((note) => note.isTarget).map((note) => ({
    path: note.relativePath,
    related: note.relatedNotes.map((item) => ({
      path: item.link,
      reason: item.reason || item.sharedTokens.join(", "),
    })),
  })),
}, null, 2));
