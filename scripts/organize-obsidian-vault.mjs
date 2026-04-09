#!/usr/bin/env node

import fs from "node:fs/promises";
import path from "node:path";

import {
  DEFAULT_VAULTPILOT_MODEL,
  clipTextForPrompt,
  createStructuredOpenAIResponse,
  normalizeVaultPilotModel,
  toBulletLines,
} from "./lib/openai-responses.mjs";

const MARKER = "<!-- codex:organized -->";
const ORIGINAL_MARKER = "<!-- codex:original-start -->";
const MAX_RELATED = 4;
const DEFAULT_DATE = new Date().toISOString().slice(0, 10);
const TOKEN_REGEX = /[\p{L}\p{N}][\p{L}\p{N}_-]+/gu;
const STOPWORDS = new Set([
  "about",
  "after",
  "also",
  "and",
  "are",
  "for",
  "from",
  "have",
  "http",
  "https",
  "into",
  "its",
  "note",
  "notes",
  "that",
  "the",
  "this",
  "with",
  "그리고",
  "노트",
  "대한",
  "문서",
  "정리",
  "정의",
  "파일",
  "구현",
]);

const TAG_RULES = [
  { tag: "daily-note", patterns: [/^\d{4}-\d{2}-\d{2}$/, /^\d{2}-\d{2}-\d{2}/] },
  { tag: "obsidian", patterns: [/obsidian/i, /vault/i, /플러그인/, /plugin/i] },
  { tag: "isac", patterns: [/isac/i, /integrated sensing/i, /센싱/, /통신/] },
  { tag: "navigation", patterns: [/navigation/i, /amr/i, /agv/i, /uav/i] },
  { tag: "dataset", patterns: [/dataset/i, /데이터셋/] },
  { tag: "deep-learning", patterns: [/딥러닝/, /deep learning/i, /model/i] },
  { tag: "pdeep", patterns: [/pdeep/i] },
  { tag: "rssd", patterns: [/rssd/i] },
  { tag: "doa", patterns: [/doa/i, /angle/i] },
  { tag: "crb", patterns: [/crb/i] },
  { tag: "antenna", patterns: [/antenna/i, /polarized/i] },
  { tag: "seminar", patterns: [/세미나/, /발표/] },
  { tag: "experiment", patterns: [/experiment/i, /실험/] },
  { tag: "code-study", patterns: [/code/i, /study/i, /sketch/i] },
  { tag: "research", patterns: [/논문/, /report/i, /summary/i] },
  { tag: "draft", patterns: [/untitled/i, /첫 노트/, /create a link/i] },
];
const OPENAI_MODEL = normalizeVaultPilotModel(
  process.env.VAULTPILOT_OPENAI_MODEL || process.env.OPENAI_MODEL || DEFAULT_VAULTPILOT_MODEL,
);
const ORGANIZE_NOTE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    title: { type: "string" },
    tags: {
      type: "array",
      items: { type: "string" },
    },
    summary_bullets: {
      type: "array",
      items: { type: "string" },
    },
    structure_bullets: {
      type: "array",
      items: { type: "string" },
    },
    related_links: {
      type: "array",
      items: { type: "string" },
    },
  },
  required: ["title", "tags", "summary_bullets", "structure_bullets", "related_links"],
};

function normalizeRelativePath(notePath) {
  return notePath.replace(/\\/g, "/").replace(/^\/+/, "");
}

function printUsageAndExit() {
  console.error(
    "Usage: node scripts/organize-obsidian-vault.mjs [<vault-root>] [--target-prefix <prefix>] [--exclude-prefix <prefix>] [--write]",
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

      if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        results.push(fullPath);
      }
    }
  }

  results.sort((a, b) => a.localeCompare(b));
  return results;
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

function parseFrontmatterTitle(frontmatter) {
  const match = frontmatter.match(/^title:\s+"?(.+?)"?$/m);
  return match ? match[1].trim() : "";
}

function extractOriginalBody(body) {
  if (!body.includes(MARKER) || !body.includes(ORIGINAL_MARKER)) {
    return body.trim();
  }

  const parts = body.split(ORIGINAL_MARKER);
  return (parts[1] || "").trim();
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

function cleanInlineMarkdown(text) {
  return text
    .replace(/!\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/^\s*[-*+]\s+/g, "")
    .replace(/^\s*\d+[.)]\s+/g, "")
    .replace(/^#{1,6}\s+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractMeaningfulLines(markdown) {
  return markdown
    .split("\n")
    .map((line) => cleanInlineMarkdown(line))
    .filter((line) => line.length >= 8)
    .filter((line) => line !== "---");
}

function tokenizeText(text) {
  const matches = text.match(TOKEN_REGEX) ?? [];
  return matches
    .map((token) => token.toLowerCase())
    .filter((token) => token.length >= 2)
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
  }

  const denominator = Math.sqrt(sourceWeight) * Math.sqrt(candidateWeight);
  if (!denominator || overlap === 0) {
    return 0;
  }

  return overlap / denominator;
}

function deriveTitle(relativePath, frontmatter) {
  const frontmatterTitle = parseFrontmatterTitle(frontmatter);
  if (frontmatterTitle) {
    return frontmatterTitle;
  }

  return path.basename(relativePath, ".md");
}

function deriveDate(relativePath, stats) {
  const baseName = path.basename(relativePath, ".md");
  const isoMatch = baseName.match(/^(\d{4}-\d{2}-\d{2})$/);
  if (isoMatch) {
    return isoMatch[1];
  }

  const shortMatch = baseName.match(/^(\d{2})-(\d{2})-(\d{2})/);
  if (shortMatch) {
    return `20${shortMatch[1]}-${shortMatch[2]}-${shortMatch[3]}`;
  }

  return stats.mtime.toISOString().slice(0, 10) || DEFAULT_DATE;
}

function deriveTags(relativePath, title, body) {
  const baseName = path.basename(relativePath, ".md");
  const haystack = `${relativePath}\n${title}\n${body}`;
  const tags = [];

  if (/^\d{4}-\d{2}-\d{2}$/.test(baseName) || /^\d{2}-\d{2}-\d{2}/.test(baseName)) {
    tags.push("daily-note");
  }

  for (const rule of TAG_RULES) {
    if (rule.patterns.some((pattern) => pattern.test(haystack))) {
      tags.push(rule.tag);
    }
  }

  if (tags.length === 0) {
    const fallback = tokenizeText(title).slice(0, 3);
    tags.push(...fallback);
  }

  return [...new Set(tags)].slice(0, 5);
}

function deriveSummary(title, body, headings, relatedLinks) {
  const lines = extractMeaningfulLines(body);
  const paragraph = lines.find((line) => line.length >= 40) || lines[0] || "";
  const headingText = headings
    .slice(0, 4)
    .map((heading) => heading.text)
    .filter(Boolean);

  const bullets = [];
  bullets.push(`- 주제: ${title}`);

  if (paragraph) {
    const clipped = paragraph.length > 220 ? `${paragraph.slice(0, 217)}...` : paragraph;
    bullets.push(`- 요약: ${clipped}`);
  } else {
    bullets.push("- 요약: 아직 본문이 거의 없는 초안 노트다.");
  }

  if (headingText.length > 0) {
    bullets.push(`- 구조: ${headingText.join(", ")}`);
  }

  if (relatedLinks.length > 0) {
    bullets.push(`- 연결: ${relatedLinks.map((link) => `[[${link}]]`).join(", ")}`);
  }

  return bullets.join("\n");
}

function deriveStructureSection(headings, body) {
  if (headings.length > 0) {
    return headings
      .slice(0, 8)
      .map((heading) => `${"  ".repeat(Math.max(heading.level - 1, 0))}- ${heading.text}`)
      .join("\n");
  }

  const lines = extractMeaningfulLines(body).slice(0, 5);
  if (lines.length > 0) {
    return lines.map((line) => `- ${line}`).join("\n");
  }

  return "- 아직 정리된 섹션이 없다.";
}

function dedupeTrimmed(values, limit = Infinity) {
  const items = [];
  const seen = new Set();

  for (const value of values ?? []) {
    const normalized = String(value ?? "").replace(/\s+/g, " ").trim();
    if (!normalized || seen.has(normalized)) {
      continue;
    }

    seen.add(normalized);
    items.push(normalized);
    if (items.length >= limit) {
      break;
    }
  }

  return items;
}

function formatRelatedCandidatesForPrompt(links, notesByLink) {
  return links
    .slice(0, 8)
    .map((link, index) => {
      const candidate = notesByLink.get(link);
      if (!candidate) {
        return null;
      }

      return [
        `${index + 1}. ${link}`,
        `title: ${candidate.title}`,
        `summary_hint: ${clipTextForPrompt(deriveSummary(candidate.title, candidate.sourceBody, candidate.headings, []), 220)}`,
      ].join("\n");
    })
    .filter(Boolean)
    .join("\n\n");
}

async function generateInboxOrganizationWithAI({ vaultRoot, note, relatedLinks, notesByLink }) {
  const candidatePrompt = formatRelatedCandidatesForPrompt(relatedLinks, notesByLink);
  const userPrompt = [
    "Organize this raw Obsidian inbox note.",
    "",
    `Path: ${note.relativePath}`,
    `Current title guess: ${note.title}`,
    `Default date: ${deriveDate(note.relativePath, note.stats)}`,
    "",
    "Requirements:",
    "- Write concise Korean when the note is Korean.",
    "- Keep technical English terms unchanged when useful.",
    "- Produce 2 to 4 summary bullets.",
    "- Produce 1 to 8 structure bullets that reflect the note's internal shape or key points.",
    "- Choose 0 to 4 related_links only from the candidate list below.",
    "- Do not invent wiki links or tags that are not justified by the note.",
    "",
    "Raw note body:",
    clipTextForPrompt(note.sourceBody, 9000) || "(empty)",
    "",
    "Allowed related link candidates:",
    candidatePrompt || "(none)",
  ].join("\n");

  return createStructuredOpenAIResponse({
    vaultRoot,
    model: OPENAI_MODEL,
    schemaName: "vaultpilot_inbox_organize",
    schema: ORGANIZE_NOTE_SCHEMA,
    systemPrompt:
      "You organize Obsidian inbox notes for a research vault. Return structured JSON only. Prefer concrete titles and tags. Use only provided candidate links.",
    userPrompt,
    reasoningEffort: "medium",
    verbosity: "low",
    maxOutputTokens: 1400,
  });
}

function linkPath(relativePath) {
  return normalizeRelativePath(relativePath).replace(/\.md$/i, "");
}

function serializeYamlString(value) {
  return JSON.stringify(value);
}

function buildFrontmatter({ title, date, tags, relatedLinks }) {
  const lines = [
    "---",
    `title: ${serializeYamlString(title)}`,
    `date: ${serializeYamlString(date)}`,
    "tags:",
    ...tags.map((tag) => `  - ${serializeYamlString(tag)}`),
  ];

  if (relatedLinks.length > 0) {
    lines.push("related:");
    lines.push(...relatedLinks.map((item) => `  - ${serializeYamlString(item)}`));
  }

  lines.push(`codex_organized: true`);
  lines.push("---");
  return lines.join("\n");
}

const noteFiles = await walkMarkdownFiles(vaultRoot);
const notes = [];

for (const fullPath of noteFiles) {
  const relativePath = normalizeRelativePath(path.relative(vaultRoot, fullPath));
  if (matchesAnyPrefix(relativePath, excludePrefixes)) {
    continue;
  }
  const raw = await fs.readFile(fullPath, "utf8");
  const stats = await fs.stat(fullPath);
  const { hasFrontmatter, frontmatter, body } = splitFrontmatter(raw);
  const sourceBody = extractOriginalBody(body);
  const title = deriveTitle(relativePath, frontmatter);
  const headings = extractHeadings(sourceBody);
  const tokens = buildFrequencyMap(
    tokenizeText(`${relativePath}\n${title}\n${headings.map((heading) => heading.text).join("\n")}\n${sourceBody.slice(0, 12000)}`),
  );
  const isTarget = targetPrefixes.length === 0 || matchesAnyPrefix(relativePath, targetPrefixes);
  const shouldUpdate = isTarget && !hasFrontmatter && !raw.includes(MARKER);

  notes.push({
    fullPath,
    relativePath,
    hasFrontmatter,
    isTarget,
    shouldUpdate,
    stats,
    title,
    sourceBody,
    headings,
    existingLinks: extractWikiLinks(sourceBody),
    tokenMap: tokens,
  });
}

const notesByLink = new Map(notes.map((note) => [linkPath(note.relativePath), note]));

for (const note of notes) {
  const related = notes
    .filter((candidate) => candidate.relativePath !== note.relativePath)
    .map((candidate) => ({
      path: candidate.relativePath,
      score: scoreOverlap(note.tokenMap, candidate.tokenMap),
    }))
    .filter((item) => item.score > 0.03)
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .map((item) => linkPath(item.path));

  const mergedRelated = [...new Set([
    ...note.existingLinks.filter((link) => notes.some((candidate) => linkPath(candidate.relativePath) === link)),
    ...related,
  ])].slice(0, MAX_RELATED);

  let title = note.title;
  let tags = deriveTags(note.relativePath, note.title, note.sourceBody);
  const date = deriveDate(note.relativePath, note.stats);
  let summary = deriveSummary(note.title, note.sourceBody, note.headings, mergedRelated);
  let structure = deriveStructureSection(note.headings, note.sourceBody);
  let finalRelatedLinks = mergedRelated;

  if (note.shouldUpdate && note.sourceBody.trim()) {
    const aiResult = await generateInboxOrganizationWithAI({
      vaultRoot,
      note,
      relatedLinks: mergedRelated,
      notesByLink,
    });

    title = dedupeTrimmed([aiResult.parsed.title], 1)[0] || title;

    const aiTags = dedupeTrimmed(aiResult.parsed.tags, 6);
    if (aiTags.length > 0) {
      tags = aiTags;
    }

    const summaryBullets = toBulletLines(dedupeTrimmed(aiResult.parsed.summary_bullets, 4));
    if (summaryBullets.length > 0) {
      summary = summaryBullets.join("\n");
    }

    const structureBullets = toBulletLines(dedupeTrimmed(aiResult.parsed.structure_bullets, 8));
    if (structureBullets.length > 0) {
      structure = structureBullets.join("\n");
    }

    const allowedLinks = new Set(mergedRelated);
    const aiRelatedLinks = dedupeTrimmed(aiResult.parsed.related_links, MAX_RELATED)
      .filter((link) => allowedLinks.has(link));
    if (aiRelatedLinks.length > 0) {
      finalRelatedLinks = aiRelatedLinks;
    }
  }

  const relatedSection = finalRelatedLinks.length > 0
    ? finalRelatedLinks.map((item) => `- [[${item}]]`).join("\n")
    : "- 연결할 노트 후보가 아직 충분하지 않다.";
  const originalContent = note.sourceBody.trim()
    ? note.sourceBody.trimEnd()
    : "_빈 노트 또는 아직 작성되지 않은 초안._";

  const nextContent = [
    buildFrontmatter({
      title,
      date,
      tags,
      relatedLinks: finalRelatedLinks,
    }),
    "",
    MARKER,
    `# ${title}`,
    "",
    "## AI Summary",
    summary,
    "",
    "## Structure",
    structure,
    "",
    "## Related Notes",
    relatedSection,
    "",
    ORIGINAL_MARKER,
    "## Original Content",
    originalContent,
    "",
  ].join("\n");

  note.generatedTitle = title;
  note.generatedTags = tags;
  note.nextContent = nextContent;
}

if (shouldWrite) {
  for (const note of notes.filter((item) => item.shouldUpdate)) {
    await fs.writeFile(note.fullPath, note.nextContent, "utf8");
  }
}

console.log(JSON.stringify({
  vaultRoot,
  noteCount: notes.length,
  updatedNoteCount: notes.filter((note) => note.shouldUpdate).length,
  model: OPENAI_MODEL,
  mode: shouldWrite ? "write" : "preview",
  targetPrefixes,
  excludePrefixes,
  notes: notes.filter((note) => note.shouldUpdate).map((note) => ({
    path: note.relativePath,
    title: note.generatedTitle ?? note.title,
    tags: note.generatedTags ?? deriveTags(note.relativePath, note.title, note.sourceBody),
    bytes: note.stats.size,
  })),
}, null, 2));
