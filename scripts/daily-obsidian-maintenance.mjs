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

const TIME_ZONE = "Asia/Seoul";
const SUMMARY_START = "<!-- codex:daily-summary-start -->";
const SUMMARY_END = "<!-- codex:daily-summary-end -->";
const RELATED_START = "<!-- codex:daily-related-start -->";
const RELATED_END = "<!-- codex:daily-related-end -->";
const DAILY_START = "<!-- codex:daily-maintenance-start -->";
const DAILY_END = "<!-- codex:daily-maintenance-end -->";
const IDEA_MARKER = "<!-- codex:idea-note -->";
const DAILY_TEMPLATE_PATH = "Templates/Daily Note.md";
const RELATED_LIMIT = 5;
const OPENAI_MODEL = normalizeVaultPilotModel(
  process.env.VAULTPILOT_OPENAI_MODEL || process.env.OPENAI_MODEL || DEFAULT_VAULTPILOT_MODEL,
);
const DAILY_NOTE_ANALYSIS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    summary_bullets: {
      type: "array",
      items: { type: "string" },
    },
    one_line_summary: { type: "string" },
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
  required: ["summary_bullets", "one_line_summary", "related"],
};
const DAILY_DIGEST_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    daily_overview: { type: "string" },
    idea_title: { type: "string" },
    idea_core_bullets: {
      type: "array",
      items: { type: "string" },
    },
    idea_questions: {
      type: "array",
      items: { type: "string" },
    },
    idea_actions: {
      type: "array",
      items: { type: "string" },
    },
  },
  required: ["daily_overview", "idea_title", "idea_core_bullets", "idea_questions", "idea_actions"],
};
const DEFAULT_CANDIDATE_EXCLUDED_PREFIXES = [
  "History/",
  "Compass Imports/",
  "paper review/",
  "Inbox/",
  "Mail Threads/",
  "Mail Projects/",
  "Excalidraw/",
];
const CORE_SECTION_NAMES = ["핵심", "한줄 요약", "Summary"];
const CONNECTION_SECTION_NAMES = ["연결", "관련 노트", "Related Notes"];
const NEXT_SECTION_NAMES = ["다음", "후속 질문", "Next Questions", "Action", "Next actions", "Next step"];
const EXCLUDED_PREFIXES = ["Daily Notes/", "Templates/", "System/", "copilot/"];
const EXCLUDED_TYPES = new Set(["daily-note", "workflow-note", "idea-note"]);
const ISAC_SOURCE_LINKS = new Set([
  "ISAC - 2026-03-19_GPT",
  "ISAC - 2026-03-19_claude",
  "ISAC 시스템 - Q&A",
  "OFDM - multiplexing system",
  "Joint Communication- Sensing Trade-off",
]);
const TOKEN_REGEX = /[\p{L}\p{N}][\p{L}\p{N}_-]+/gu;
const STOPWORDS = new Set([
  "a",
  "about",
  "after",
  "all",
  "also",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "been",
  "being",
  "between",
  "both",
  "but",
  "by",
  "can",
  "co",
  "communication",
  "communications",
  "data",
  "for",
  "from",
  "have",
  "how",
  "into",
  "is",
  "it",
  "its",
  "more",
  "network",
  "note",
  "notes",
  "of",
  "on",
  "or",
  "range",
  "rate",
  "sensing",
  "system",
  "systems",
  "that",
  "the",
  "their",
  "them",
  "this",
  "to",
  "today",
  "trade",
  "with",
  "관련",
  "구조",
  "기반",
  "내용",
  "노트",
  "다른",
  "대한",
  "문제",
  "방향",
  "병목",
  "사용",
  "설계",
  "시스템",
  "실험",
  "정리",
  "중심",
  "통신",
  "현재",
  "핵심",
]);

function printUsageAndExit() {
  console.error(
    "Usage: node scripts/daily-obsidian-maintenance.mjs [--date YYYY-MM-DD | --from-date YYYY-MM-DD --to-date YYYY-MM-DD] [--vault <path>] [--skip-idea-note] [--skip-daily-note] [--relations-only] [--candidate-exclude-prefix <prefix>] [--write]",
  );
  process.exit(1);
}

function parseArgs(argv) {
  const options = {
    candidateExcludePrefixes: [],
    relationsOnly: false,
    skipIdeaNote: false,
    skipDailyNote: false,
    write: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case "--date":
        options.date = argv[index + 1];
        index += 1;
        break;
      case "--from-date":
        options.fromDate = argv[index + 1];
        index += 1;
        break;
      case "--to-date":
        options.toDate = argv[index + 1];
        index += 1;
        break;
      case "--vault":
        options.vault = argv[index + 1];
        index += 1;
        break;
      case "--skip-idea-note":
        options.skipIdeaNote = true;
        break;
      case "--skip-daily-note":
        options.skipDailyNote = true;
        break;
      case "--relations-only":
        options.relationsOnly = true;
        break;
      case "--candidate-exclude-prefix":
        options.candidateExcludePrefixes.push(normalizeRelativePath(argv[index + 1] ?? ""));
        index += 1;
        break;
      case "--write":
        options.write = true;
        break;
      default:
        printUsageAndExit();
    }
  }

  for (const key of ["date", "fromDate", "toDate"]) {
    if (options[key] && !/^\d{4}-\d{2}-\d{2}$/.test(options[key])) {
      throw new Error(`Invalid --${key.replace(/[A-Z]/g, (value) => `-${value.toLowerCase()}`)} value: ${options[key]}`);
    }
  }

  if (options.date && (options.fromDate || options.toDate)) {
    throw new Error("--date cannot be combined with --from-date/--to-date");
  }

  if (options.fromDate || options.toDate) {
    if (!options.fromDate || !options.toDate) {
      throw new Error("--from-date and --to-date must be provided together");
    }
    if (options.fromDate > options.toDate) {
      throw new Error("--from-date must be earlier than or equal to --to-date");
    }
    options.skipIdeaNote = true;
  }

  return options;
}

function formatDateInTimeZone(value, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(value);
  const lookup = Object.fromEntries(
    parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]),
  );
  return `${lookup.year}-${lookup.month}-${lookup.day}`;
}

function normalizeRelativePath(filePath) {
  return filePath.replace(/\\/g, "/").replace(/^\/+/, "");
}

function isDateInRange(value, startDate, endDate) {
  return value >= startDate && value <= endDate;
}

function linkPath(relativePath) {
  return normalizeRelativePath(relativePath).replace(/\.md$/i, "");
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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

  files.sort((left, right) => left.localeCompare(right));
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
  const preferredOrder = ["title", "date", "type", "status", "tags", "related"];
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

function parseFrontmatterValue(frontmatter, key) {
  const pattern = new RegExp(`^${escapeRegExp(key)}:\\s+"?(.+?)"?$`, "m");
  const match = frontmatter.match(pattern);
  return match ? match[1].trim() : "";
}

function cleanInlineMarkdown(text) {
  return text
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/!\[\[([^\]]+)\]\]/g, " ")
    .replace(/!\[[^\]]*]\([^)]+\)/g, " ")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/^>\s*/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+[.)]\s+/gm, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractHeadings(markdown) {
  return markdown
    .split("\n")
    .map((line) => line.match(/^(#{1,6})\s+(.*)$/))
    .filter(Boolean)
    .map((match) => ({
      level: match[1].length,
      text: cleanInlineMarkdown(match[2]),
    }))
    .filter((heading) => heading.text);
}

function extractWikiLinks(markdown) {
  const links = new Set();
  const regex = /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g;
  let match;

  while ((match = regex.exec(markdown)) !== null) {
    const value = match[1].trim();
    if (value && !/\.(png|jpg|jpeg|gif|webp|pdf)$/i.test(value)) {
      links.add(value);
    }
  }

  return [...links];
}

function extractMeaningfulParagraphs(markdown) {
  return markdown
    .split(/\n\s*\n/u)
    .map((paragraph) =>
      paragraph
        .split("\n")
        .filter((line) => !/^#{1,6}\s+/.test(line))
        .map((line) => cleanInlineMarkdown(line))
        .filter(Boolean)
        .filter((line) => !/^Thought for\b/i.test(line))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((paragraph) => paragraph.length >= 25)
    .filter((paragraph) => paragraph !== "---")
    .filter((paragraph) => !paragraph.startsWith("title:"))
    .filter((paragraph) => !paragraph.startsWith("date:"))
    .filter((paragraph) => !paragraph.includes(SUMMARY_START))
    .filter((paragraph) => !paragraph.includes(RELATED_START))
    .filter((paragraph) => !paragraph.includes(DAILY_START));
}

function extractMeaningfulSentences(paragraphs) {
  const sentences = [];

  for (const paragraph of paragraphs) {
    const parts = paragraph
      .split(/(?<=[.!?])\s+/u)
      .map((part) => part.trim())
      .filter((part) => part.length >= 25);

    if (parts.length === 0) {
      sentences.push(paragraph);
      continue;
    }

    sentences.push(...parts);
  }

  return [...new Set(sentences)];
}

function extractSectionBody(markdown, headingCandidates) {
  if (!markdown.trim()) {
    return "";
  }

  const normalizedCandidates = new Set(
    headingCandidates.map((candidate) => cleanInlineMarkdown(candidate)).filter(Boolean),
  );
  const ranges = findSectionRanges(markdown);

  for (let index = 0; index < ranges.length; index += 1) {
    const current = ranges[index];
    const headingText = cleanInlineMarkdown(current.heading.replace(/^##\s+/, ""));
    if (!normalizedCandidates.has(headingText)) {
      continue;
    }

    const nextSectionIndex = ranges[index + 1]?.index ?? markdown.length;
    const contentStart = current.index + current.length;
    return markdown.slice(contentStart, nextSectionIndex).trim();
  }

  return "";
}

function extractSectionItems(sectionBody) {
  if (!sectionBody.trim()) {
    return [];
  }

  const bulletItems = sectionBody
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^([-*+]\s+|\d+[.)]\s+|\[[ xX]\]\s+)/.test(line))
    .map((line) =>
      line
        .replace(/^[-*+]\s+/, "")
        .replace(/^\d+[.)]\s+/, "")
        .replace(/^\[[ xX]\]\s+/, "")
        .trim(),
    )
    .map((line) => cleanInlineMarkdown(line))
    .filter(Boolean);

  if (bulletItems.length > 0) {
    return [...new Set(bulletItems)];
  }

  const collapsed = cleanInlineMarkdown(sectionBody);
  return collapsed ? [collapsed] : [];
}

function clipText(text, maxLength = 160) {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }

  return `${normalized.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`;
}

function stripManagedSections(body) {
  const patterns = [
    new RegExp(
      `## Summary\\n${escapeRegExp(SUMMARY_START)}[\\s\\S]*?${escapeRegExp(SUMMARY_END)}\\n*`,
      "g",
    ),
    new RegExp(
      `## Related Notes\\n${escapeRegExp(RELATED_START)}[\\s\\S]*?${escapeRegExp(RELATED_END)}\\n*`,
      "g",
    ),
  ];

  let nextBody = body;
  for (const pattern of patterns) {
    nextBody = nextBody.replace(pattern, "");
  }

  return nextBody.replace(/^\s+/, "");
}

function stripManagedRelatedSection(body) {
  return body
    .replace(
      new RegExp(
        `## Related Notes\\n${escapeRegExp(RELATED_START)}[\\s\\S]*?${escapeRegExp(RELATED_END)}\\n*`,
        "g",
      ),
      "",
    )
    .replace(/^\s+/, "");
}

function tokenizeText(text) {
  const matches = text.match(TOKEN_REGEX) ?? [];
  return matches
    .map((token) => token.toLowerCase())
    .filter((token) => token.length >= 2)
    .filter((token) => !STOPWORDS.has(token));
}

function buildTokenSet(text) {
  return new Set(tokenizeText(text));
}

function buildTokenFrequency(text) {
  const map = new Map();
  for (const token of tokenizeText(text)) {
    map.set(token, (map.get(token) ?? 0) + 1);
  }
  return map;
}

function deriveTitle(relativePath, frontmatter, body) {
  const frontmatterTitle = parseFrontmatterValue(frontmatter, "title");
  if (frontmatterTitle) {
    return frontmatterTitle;
  }

  const heading = extractHeadings(body)[0];
  if (heading?.text) {
    return heading.text;
  }

  return path.basename(relativePath, ".md");
}

function isSystemLikePath(relativePath) {
  return EXCLUDED_PREFIXES.some((prefix) => relativePath.startsWith(prefix));
}

function isExcludedType(typeValue) {
  return EXCLUDED_TYPES.has(typeValue.trim().toLowerCase());
}

function buildLinkResolver(notes) {
  const fullPathMap = new Map();
  const basenameCounts = new Map();

  for (const note of notes) {
    fullPathMap.set(note.link, note);
    const basename = path.basename(note.link);
    basenameCounts.set(basename, (basenameCounts.get(basename) ?? 0) + 1);
  }

  return {
    resolve(target) {
      if (fullPathMap.has(target)) {
        return fullPathMap.get(target);
      }

      const basename = path.basename(target.replace(/\\/g, "/"));
      if (basenameCounts.get(basename) === 1) {
        return [...fullPathMap.values()].find((note) => path.basename(note.link) === basename) ?? null;
      }

      return null;
    },
  };
}

function scoreSimilarity(source, candidate) {
  const shared = [];
  const allTokens = new Set([
    ...source.titleTokens,
    ...source.headingTokens,
    ...source.bodyTokens.keys(),
    ...candidate.titleTokens,
    ...candidate.headingTokens,
    ...candidate.bodyTokens.keys(),
  ]);

  for (const token of allTokens) {
    let weight = 0;

    if (source.titleTokens.has(token) && candidate.titleTokens.has(token)) {
      weight += 6;
    }
    if (source.headingTokens.has(token) && candidate.headingTokens.has(token)) {
      weight += 3;
    }

    const sourceBodyCount = source.bodyTokens.get(token) ?? 0;
    const candidateBodyCount = candidate.bodyTokens.get(token) ?? 0;
    weight += Math.min(sourceBodyCount, candidateBodyCount);

    if (weight > 0) {
      shared.push({ token, weight });
    }
  }

  shared.sort((left, right) => right.weight - left.weight || left.token.localeCompare(right.token));
  return {
    score: shared.slice(0, 6).reduce((sum, item) => sum + item.weight, 0),
    sharedTokens: shared.slice(0, 4).map((item) => item.token),
  };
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

function dedupeRelatedItems(items, limit = RELATED_LIMIT) {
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

function formatRelatedCandidatesForPrompt(notes) {
  return notes
    .slice(0, 8)
    .map((note, index) => [
      `${index + 1}. ${note.link}`,
      `title: ${note.title}`,
      `summary_hint: ${clipTextForPrompt(buildOneLineSummary(note), 180)}`,
      `headings: ${clipTextForPrompt(note.headings.map((heading) => heading.text).join(", "), 180) || "(none)"}`,
    ].join("\n"))
    .join("\n\n");
}

async function generateDailyNoteAnalysisWithAI({ vaultRoot, note, relatedCandidates }) {
  const userPrompt = [
    "Analyze this note for daily maintenance.",
    "",
    `Path: ${note.relativePath}`,
    `Title: ${note.title}`,
    "",
    "Requirements:",
    "- Write concise Korean when the note is Korean.",
    "- Return 2 to 4 summary_bullets.",
    "- one_line_summary should be a short standalone sentence fragment.",
    "- Choose 0 to 5 related links only from the allowed candidate list below.",
    "- related reasons should be short and concrete.",
    "",
    "Note body:",
    clipTextForPrompt(note.analysisBody, 9000) || "(empty)",
    "",
    "Allowed related link candidates:",
    formatRelatedCandidatesForPrompt(relatedCandidates) || "(none)",
  ].join("\n");

  return createStructuredOpenAIResponse({
    vaultRoot,
    model: OPENAI_MODEL,
    schemaName: "vaultpilot_daily_note_analysis",
    schema: DAILY_NOTE_ANALYSIS_SCHEMA,
    systemPrompt:
      "You summarize research notes and connect them to nearby notes in an Obsidian vault. Return structured JSON only. Never invent links outside the candidate list.",
    userPrompt,
    reasoningEffort: "medium",
    verbosity: "low",
    maxOutputTokens: 1200,
  });
}

async function generateDailyDigestWithAI({
  vaultRoot,
  targetDate,
  candidateNotes,
  conceptNotes,
  suggestedIdeaTitle,
}) {
  const notePrompt = candidateNotes
    .map((note, index) => `${index + 1}. ${note.link}: ${clipTextForPrompt(buildOneLineSummary(note), 180)}`)
    .join("\n");
  const conceptPrompt = conceptNotes.length > 0
    ? conceptNotes
      .map((note, index) => `${index + 1}. ${note.link}: ${clipTextForPrompt(buildOneLineSummary(note), 180)}`)
      .join("\n")
    : "(none)";
  const userPrompt = [
    "Create a daily vault digest and idea-note scaffold.",
    "",
    `Target date: ${targetDate}`,
    `Suggested idea title: ${suggestedIdeaTitle}`,
    "",
    "Today's notes:",
    notePrompt || "(none)",
    "",
    "Connected concept notes:",
    conceptPrompt,
    "",
    "Requirements:",
    "- daily_overview should be 2 to 4 concise Korean sentences.",
    "- idea_title should be a usable note title.",
    "- idea_core_bullets should contain 3 to 4 design or synthesis bullets.",
    "- idea_questions should contain 3 sharp validation questions.",
    "- idea_actions should contain 3 actionable checklist lines without the checkbox prefix.",
  ].join("\n");

  return createStructuredOpenAIResponse({
    vaultRoot,
    model: OPENAI_MODEL,
    schemaName: "vaultpilot_daily_digest",
    schema: DAILY_DIGEST_SCHEMA,
    systemPrompt:
      "You synthesize daily research notes into a daily digest and an idea note scaffold for an Obsidian vault. Return structured JSON only.",
    userPrompt,
    reasoningEffort: "medium",
    verbosity: "low",
    maxOutputTokens: 1400,
  });
}

function buildSummaryBullets(note) {
  if (Array.isArray(note.aiSummaryBullets) && note.aiSummaryBullets.length > 0) {
    return toBulletLines(dedupeTrimmed(note.aiSummaryBullets, 4));
  }

  if (note.coreItems.length > 0) {
    return note.coreItems.slice(0, 4).map((item) => `- ${clipText(item, 180)}`);
  }

  const bullets = [];
  const seen = new Set();

  const addBullet = (label, value) => {
    const cleanedValue = clipText(cleanInlineMarkdown(value), 180);
    if (!cleanedValue) {
      return;
    }

    const bullet = `- ${label}: ${cleanedValue}`;
    if (!seen.has(bullet)) {
      seen.add(bullet);
      bullets.push(bullet);
    }
  };

  addBullet("핵심", note.sentences[0] ?? note.title);
  addBullet("보강", note.sentences[1] ?? note.paragraphs[0] ?? note.title);

  if (note.headings.length > 1) {
    addBullet(
      "다룬 축",
      note.headings
        .slice(0, 3)
        .map((heading) => heading.text)
        .join(", "),
    );
  } else if (note.sentences[2]) {
    addBullet("다룬 축", note.sentences[2]);
  }

  if (bullets.length < 2) {
    addBullet("주제", note.title);
  }

  if (bullets.length < 3 && note.paragraphs[1]) {
    addBullet("메모", note.paragraphs[1]);
  }

  return bullets.slice(0, 4);
}

function buildOneLineSummary(note) {
  if (typeof note.aiOneLineSummary === "string" && note.aiOneLineSummary.trim()) {
    return clipText(note.aiOneLineSummary, 110);
  }

  if (note.coreItems.length > 0) {
    return clipText(note.coreItems[0], 110);
  }

  const bullet = buildSummaryBullets(note)[0];
  if (!bullet) {
    return clipText(note.title, 110);
  }

  const match = bullet.match(/^- [^:]+:\s*(.*)$/);
  return clipText(match ? match[1] : bullet.replace(/^- /, ""), 110);
}

function buildSummarySection(note) {
  const bullets = buildSummaryBullets(note);
  return ["## Summary", SUMMARY_START, ...bullets, SUMMARY_END].join("\n");
}

function buildRelatedSection(relatedNotes) {
  const lines = ["## Related Notes", RELATED_START];

  if (relatedNotes.length === 0) {
    lines.push("- 강하게 연결된 노트는 아직 적습니다.");
  } else {
    for (const related of relatedNotes) {
      const reason = String(related.reason ?? "").trim();
      lines.push(`- [[${related.link}]]${reason ? `: ${reason}` : ""}`);
    }
  }

  lines.push(RELATED_END);
  return lines.join("\n");
}

function buildTopicLabel(notes) {
  const tokenCounts = new Map();

  for (const note of notes) {
    for (const token of tokenizeText(`${note.link}\n${note.title}\n${note.headings.map((heading) => heading.text).join("\n")}`)) {
      tokenCounts.set(token, (tokenCounts.get(token) ?? 0) + 1);
    }
  }

  if ((tokenCounts.get("isac") ?? 0) >= 2 && (tokenCounts.get("ofdm") ?? 0) >= 1) {
    return "ISAC 시스템과 OFDM 기반 sensing trade-off";
  }
  if ((tokenCounts.get("isac") ?? 0) >= 2) {
    return "ISAC 시스템";
  }
  if ((tokenCounts.get("ofdm") ?? 0) >= 1) {
    return "OFDM 기반 연구 메모";
  }

  const topTokens = [...tokenCounts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, 2)
    .map(([token]) => token.toUpperCase());

  if (topTokens.length > 0) {
    return `${topTokens.join(" / ")} 관련 메모`;
  }

  return "연구 메모";
}

function buildDailyOverview(notes, ideaNoteTitle, aiOverview = "") {
  if (aiOverview.trim()) {
    return aiOverview.trim();
  }

  const sentences = [];
  const sortedNotes = [...notes];
  const topicLabel = buildTopicLabel(sortedNotes);

  sentences.push(`오늘은 ${topicLabel} 관련 노트 ${sortedNotes.length}개를 정리하고 요약과 연결성을 보강했다.`);

  if (sortedNotes.length >= 2) {
    const anchorLinks = sortedNotes
      .slice(0, 3)
      .map((note) => `[[${note.link}]]`);
    sentences.push(`${anchorLinks.join(", ")}를 같은 흐름으로 묶어 오늘 메모의 맥락이 이어지도록 정리했다.`);
  }

  if (sortedNotes.some((note) => note.title.includes("특허"))) {
    sentences.push(`연구 아이디어와 별도로 [[특허 출원 절차 - 특허 목표]]에서 공개 시점과 출원 전략을 분리해 검토했다.`);
  }

  if (ideaNoteTitle) {
    sentences.push(`후속 가설과 검증 질문은 [[${ideaNoteTitle}]]에 따로 모아 두었다.`);
  }

  return sentences.slice(0, 4).join(" ");
}

function removeManagedDailyBlock(sectionBody) {
  const pattern = new RegExp(
    `${escapeRegExp(DAILY_START)}[\\s\\S]*?${escapeRegExp(DAILY_END)}\\n*`,
    "g",
  );
  return sectionBody.replace(pattern, "").trim();
}

function findSectionRanges(body) {
  return [...body.matchAll(/^##\s+.+$/gm)].map((match) => ({
    heading: match[0],
    index: match.index ?? 0,
    length: match[0].length,
  }));
}

function upsertNamedSection(body, headingText, managedBlock) {
  const ranges = findSectionRanges(body);
  const currentIndex = ranges.findIndex((range) => range.heading.trim() === `## ${headingText}`);

  if (currentIndex === -1) {
    const trimmedBody = body.trimEnd();
    return `${trimmedBody}\n\n## ${headingText}\n${managedBlock}\n`;
  }

  const section = ranges[currentIndex];
  const nextSectionIndex = ranges[currentIndex + 1]?.index ?? body.length;
  const contentStart = section.index + section.length;
  const before = body.slice(0, contentStart);
  const sectionBody = body.slice(contentStart, nextSectionIndex);
  const after = body.slice(nextSectionIndex);
  const preserved = removeManagedDailyBlock(sectionBody);

  const nextSectionBody = preserved
    ? `\n${managedBlock}\n\n${preserved}\n`
    : `\n${managedBlock}\n`;

  return `${before}${nextSectionBody}${after.replace(/^\n+/, "\n")}`;
}

function buildDailyManagedBlock(notes, ideaNote, dailyOverview = "") {
  const lines = [DAILY_START, buildDailyOverview(notes, ideaNote?.title, dailyOverview)];
  lines.push("");

  for (const note of notes) {
    lines.push(`- [[${note.link}]]: ${buildOneLineSummary(note)}`);
  }

  if (ideaNote) {
    lines.push(`- [[${ideaNote.link}]]: 오늘 메모를 묶은 통합 아이디어와 검증 질문 정리.`);
  }

  lines.push(DAILY_END);
  return lines.join("\n");
}

function buildIdeaTitle(notes, targetDate) {
  const topicLabel = buildTopicLabel(notes);
  if (topicLabel.includes("ISAC")) {
    return `ISAC 시스템 설계 아이디어 - ${targetDate}`;
  }
  return `연구 아이디어 - ${targetDate}`;
}

function buildIdeaCoreBullets(title, aiBullets = []) {
  if (Array.isArray(aiBullets) && aiBullets.length > 0) {
    return toBulletLines(dedupeTrimmed(aiBullets, 4));
  }

  if (title.startsWith("ISAC 시스템 설계 아이디어")) {
    return [
      "- OFDM numerology, 파일럿 밀도, CP 길이를 통신 rate와 sensing 정확도를 동시에 바꾸는 공동 설계 변수로 본다.",
      "- monostatic, bistatic, networked topology를 self-interference, 동기화, data fusion 비용 관점에서 나눠 비교한다.",
      "- symbol removal과 range-Doppler 처리 관점을 연결해 sensing에 남길 자원 셀과 reference 구조를 실험 변수로 정의한다.",
      "- 파형 설계에서 끝내지 않고 data transport, fusion, service exposure까지 포함한 end-to-end ISAC 구조로 묶는다.",
    ];
  }

  return [
    "- 오늘 작성한 메모의 공통 키워드를 하나의 설계 가설로 묶는다.",
    "- 배경 설명 중심 노트를 비교 가능한 변수와 병목 중심 질문으로 바꾼다.",
    "- 같은 날 작성된 노트 사이의 중복 논점을 다음 실험 단위로 재정렬한다.",
  ];
}

function buildIdeaQuestions(title, aiQuestions = []) {
  if (Array.isArray(aiQuestions) && aiQuestions.length > 0) {
    return toBulletLines(dedupeTrimmed(aiQuestions, 4));
  }

  if (title.startsWith("ISAC 시스템 설계 아이디어")) {
    return [
      "- 1차 baseline은 monostatic, bistatic, networked 중 어떤 topology로 두는 것이 맞는가?",
      "- 파일럿 밀도와 CP 길이를 바꿨을 때 CRB-rate boundary와 sensing coverage는 어떻게 움직이는가?",
      "- 중앙 집중형 fusion과 분산형 data plane 중 초기 실험에서 계산량 대비 설명력이 높은 쪽은 무엇인가?",
    ];
  }

  return [
    "- 오늘 노트들에서 반복된 병목은 무엇인가?",
    "- 바로 실험 가능한 변수 조합은 무엇인가?",
    "- 다음 노트에서 수치화해야 할 지표는 무엇인가?",
  ];
}

function buildIdeaActions(title, aiActions = []) {
  if (Array.isArray(aiActions) && aiActions.length > 0) {
    return toBulletLines(dedupeTrimmed(aiActions, 4)).map((line) => line.replace(/^- /, "- [ ] "));
  }

  if (title.startsWith("ISAC 시스템 설계 아이디어")) {
    return [
      "- [ ] monostatic / bistatic / networked 비교표 초안 작성",
      "- [ ] OFDM numerology, pilot, CP sweep 변수 목록 정리",
      "- [ ] 시스템 계층도와 sensing data flow 초안 연결",
    ];
  }

  return [
    "- [ ] 반복된 개념을 하나의 비교표로 정리",
    "- [ ] 다음 실험 또는 검증 질문 3개로 축소",
    "- [ ] 관련 기존 노트와 양방향 링크 점검",
  ];
}

function buildIdeaNoteContent(targetDate, title, sourceNotes, conceptNotes, aiIdea = {}) {
  const related = [...new Set([
    ...sourceNotes.map((note) => note.link),
    ...conceptNotes.map((note) => note.link),
  ])];

  const frontmatter = buildUpdatedFrontmatter("", {
    title,
    date: targetDate,
    type: "idea-note",
    status: "active",
    related,
  });

  const lines = [
    "---",
    frontmatter,
    "---",
    "",
    IDEA_MARKER,
    `# ${title}`,
    "",
    "## 핵심 아이디어",
    ...buildIdeaCoreBullets(title, aiIdea.coreBullets),
    "",
    "## 근거가 된 오늘의 노트",
    ...sourceNotes.map((note) => `- [[${note.link}]]: ${buildOneLineSummary(note)}`),
    "",
    "## 연결되는 기존 개념",
    ...(conceptNotes.length > 0
      ? conceptNotes.map((note) => `- [[${note.link}]]: ${buildOneLineSummary(note)}`)
      : ["- 아직 강하게 연결된 기존 개념 노트는 더 찾아야 한다."]),
    "",
    "## 검증 질문",
    ...buildIdeaQuestions(title, aiIdea.questions),
    "",
    "## 다음 액션",
    ...buildIdeaActions(title, aiIdea.actions),
    "",
  ];

  return lines.join("\n");
}

function renderDailyTemplate(templateContent, targetDate) {
  return templateContent
    .replace(/<%\s*tp\.file\.title\s*%>/g, targetDate)
    .replace(/<%\s*tp\.date\.now\((["'])YYYY-MM-DD\1\)\s*%>/g, targetDate)
    .replace(/\r\n/g, "\n");
}

function buildDefaultDailyNoteContent(targetDate) {
  const frontmatter = [
    "---",
    `title: ${JSON.stringify(targetDate)}`,
    `date: ${targetDate}`,
    "type: daily-note",
    "status: active",
    "tags:",
    "  - daily-note",
    "---",
    "",
  ].join("\n");

  const body = [
    `# ${targetDate}`,
    "",
    "## Today",
    "- Top 1:",
    "- Top 2:",
    "- Top 3:",
    "",
    "## Reading",
    "- Paper:",
    "- Clip:",
    "- Insight:",
    "",
    "## Experiments",
    "- What changed:",
    "- What failed:",
    "- What to try next:",
    "",
    "## Notes",
    "",
    "## Next",
    "- [ ]",
    "- [ ]",
    "",
  ].join("\n");

  return `${frontmatter}${body}`;
}

function buildDailyNoteRecord(rawContent, fullPath, relativePath, targetDate) {
  const { frontmatter, body } = splitFrontmatter(rawContent);
  return {
    fullPath,
    relativePath,
    raw: rawContent,
    frontmatter,
    body,
    title: targetDate,
    link: linkPath(relativePath),
  };
}

function isCandidateNote(note, scope, ideaTitle, candidateExcludePrefixes) {
  if (!isDateInRange(note.mtimeDate, scope.startDate, scope.endDate)) {
    return false;
  }
  if (!note.relativePath.toLowerCase().endsWith(".md")) {
    return false;
  }
  if (isSystemLikePath(note.relativePath)) {
    return false;
  }
  if (candidateExcludePrefixes.some((prefix) => note.relativePath.startsWith(prefix))) {
    return false;
  }
  if (ideaTitle && (note.title === ideaTitle || note.analysisBody.includes(IDEA_MARKER))) {
    return false;
  }
  if (isExcludedType(note.type)) {
    return false;
  }
  if (
    note.paragraphs.length === 0 &&
    note.coreItems.length === 0 &&
    note.connectionLinks.length === 0 &&
    note.nextItems.length === 0
  ) {
    return false;
  }
  return true;
}

function buildUpdatedNoteContent(note, relatedNotes, fallbackDate, relationsOnly) {
  const summarySection = relationsOnly ? "" : buildSummarySection(note);
  const relatedSection = buildRelatedSection(relatedNotes);
  const baseBody = (relationsOnly ? stripManagedRelatedSection(note.body) : stripManagedSections(note.body)).trimStart();
  const nextBody = relationsOnly
    ? `${relatedSection}\n\n${baseBody}`.trimEnd() + "\n"
    : `${summarySection}\n\n${relatedSection}\n\n${baseBody}`.trimEnd() + "\n";
  const nextFrontmatter = buildUpdatedFrontmatter(note.frontmatter, {
    title: note.title,
    date: parseFrontmatterValue(note.frontmatter, "date") || fallbackDate,
    related: relatedNotes.map((related) => related.link),
  });

  return `---\n${nextFrontmatter}\n---\n\n${nextBody}`;
}

const options = parseArgs(process.argv.slice(2));
const vaultRoot = options.vault ?? process.env.OBSIDIAN_VAULT;
if (!vaultRoot) {
  printUsageAndExit();
}

const targetDate = options.date ?? formatDateInTimeZone(new Date(), TIME_ZONE);
const scope = options.fromDate && options.toDate
  ? {
      kind: "range",
      startDate: options.fromDate,
      endDate: options.toDate,
    }
  : {
      kind: "single",
      startDate: targetDate,
      endDate: targetDate,
    };
const candidateExcludePrefixes = [
  ...new Set(
    [...DEFAULT_CANDIDATE_EXCLUDED_PREFIXES, ...options.candidateExcludePrefixes]
      .map((prefix) => normalizeRelativePath(prefix))
      .filter(Boolean),
  ),
];
const noteFiles = await walkMarkdownFiles(vaultRoot);
const notes = [];

for (const fullPath of noteFiles) {
  const relativePath = normalizeRelativePath(path.relative(vaultRoot, fullPath));
  const raw = await fs.readFile(fullPath, "utf8");
  const stats = await fs.stat(fullPath);
  const { frontmatter, body } = splitFrontmatter(raw);
  const analysisBody = stripManagedSections(body);
  const title = deriveTitle(relativePath, frontmatter, analysisBody);
  const headings = extractHeadings(analysisBody);
  const paragraphs = extractMeaningfulParagraphs(analysisBody);
  const sentences = extractMeaningfulSentences(paragraphs);
  const coreSectionBody = extractSectionBody(analysisBody, CORE_SECTION_NAMES);
  const connectionSectionBody = extractSectionBody(analysisBody, CONNECTION_SECTION_NAMES);
  const nextSectionBody = extractSectionBody(analysisBody, NEXT_SECTION_NAMES);

  notes.push({
    fullPath,
    relativePath,
    link: linkPath(relativePath),
    raw,
    frontmatter,
    body,
    analysisBody,
    title,
    type: parseFrontmatterValue(frontmatter, "type"),
    headings,
    paragraphs,
    sentences,
    coreItems: extractSectionItems(coreSectionBody),
    connectionLinks: extractWikiLinks(connectionSectionBody),
    nextItems: extractSectionItems(nextSectionBody),
    existingLinks: extractWikiLinks(analysisBody),
    titleTokens: buildTokenSet(title),
    headingTokens: buildTokenSet(headings.map((heading) => heading.text).join("\n")),
    bodyTokens: buildTokenFrequency(analysisBody.slice(0, 10000)),
    stats,
    mtimeDate: formatDateInTimeZone(stats.mtime, TIME_ZONE),
  });
}

const ideaTitle =
  scope.kind === "single"
    ? buildIdeaTitle(notes.filter((note) => note.mtimeDate === targetDate), targetDate)
    : null;
for (const note of notes) {
  note.isCandidate = isCandidateNote(note, scope, ideaTitle, candidateExcludePrefixes);
}

const resolver = buildLinkResolver(notes);
for (const note of notes) {
  note.existingLinksResolved = new Set(
    note.existingLinks
      .map((linkTarget) => resolver.resolve(linkTarget))
      .filter(Boolean)
      .map((resolved) => resolved.relativePath),
  );
  note.connectionLinksResolved = new Set(
    note.connectionLinks
      .map((linkTarget) => resolver.resolve(linkTarget))
      .filter(Boolean)
      .map((resolved) => resolved.relativePath),
  );
}

const candidateNotes = notes
  .filter((note) => note.isCandidate)
  .sort((left, right) => left.stats.mtimeMs - right.stats.mtimeMs || left.relativePath.localeCompare(right.relativePath));

const shouldUpdateDailyNote = scope.kind === "single" && !options.skipDailyNote;
const dailyNoteRelativePath = shouldUpdateDailyNote ? `Daily Notes/${targetDate}.md` : null;
let createdDailyNote = false;
let dailyNote = shouldUpdateDailyNote
  ? notes.find((note) => note.relativePath === dailyNoteRelativePath)
  : null;
if (shouldUpdateDailyNote && !dailyNote) {
  const templateNote = notes.find((note) => note.relativePath === DAILY_TEMPLATE_PATH);
  const dailyRawContent = templateNote
    ? renderDailyTemplate(templateNote.raw, targetDate)
    : buildDefaultDailyNoteContent(targetDate);
  const dailyNoteFullPath = path.join(vaultRoot, dailyNoteRelativePath);
  dailyNote = buildDailyNoteRecord(dailyRawContent, dailyNoteFullPath, dailyNoteRelativePath, targetDate);
  createdDailyNote = true;
}

function selectRelatedNotes(note) {
  const sameDayMatches = [];
  const historicMatches = [];

  for (const candidate of notes) {
    if (candidate.relativePath === note.relativePath) {
      continue;
    }
    if (isSystemLikePath(candidate.relativePath)) {
      continue;
    }
    if (candidate.type && isExcludedType(candidate.type)) {
      continue;
    }

    const similarity = scoreSimilarity(note, candidate);
    const hasConnectionLink =
      note.connectionLinksResolved.has(candidate.relativePath) ||
      candidate.connectionLinksResolved.has(note.relativePath);
    const hasExistingLink =
      note.existingLinksResolved.has(candidate.relativePath) ||
      candidate.existingLinksResolved.has(note.relativePath) ||
      hasConnectionLink;

    const match = {
      note: candidate,
      score:
        similarity.score +
        (hasConnectionLink ? 8 : 0) +
        (hasExistingLink ? 4 : 0) +
        (candidate.isCandidate ? 2 : 0),
      hasExistingLink,
      hasConnectionLink,
    };

    if (candidate.isCandidate) {
      if (match.score >= 4 || hasExistingLink) {
        sameDayMatches.push(match);
      }
      continue;
    }

    if (hasExistingLink || match.score >= 8) {
      historicMatches.push(match);
    }
  }

  const sorter = (left, right) =>
    right.score - left.score ||
    Number(right.hasConnectionLink) - Number(left.hasConnectionLink) ||
    Number(right.hasExistingLink) - Number(left.hasExistingLink) ||
    left.note.relativePath.localeCompare(right.note.relativePath);

  sameDayMatches.sort(sorter);
  historicMatches.sort(sorter);

  const merged = [];
  const seen = new Set();

  for (const match of [...sameDayMatches, ...historicMatches]) {
    if (seen.has(match.note.relativePath)) {
      continue;
    }
    seen.add(match.note.relativePath);
    merged.push(match.note);
    if (merged.length >= RELATED_LIMIT) {
      break;
    }
  }

  return merged;
}

function selectHistoricConceptNotes(note) {
  const matches = [];

  for (const candidate of notes) {
    if (candidate.relativePath === note.relativePath) {
      continue;
    }
    if (candidate.isCandidate || isSystemLikePath(candidate.relativePath)) {
      continue;
    }
    if (candidate.type && isExcludedType(candidate.type)) {
      continue;
    }
    if (candidate.title.includes("특허")) {
      continue;
    }

    const similarity = scoreSimilarity(note, candidate);
    const hasConnectionLink =
      note.connectionLinksResolved.has(candidate.relativePath) ||
      candidate.connectionLinksResolved.has(note.relativePath);
    const hasExistingLink =
      note.existingLinksResolved.has(candidate.relativePath) ||
      candidate.existingLinksResolved.has(note.relativePath) ||
      hasConnectionLink;
    const score = similarity.score + (hasConnectionLink ? 8 : 0) + (hasExistingLink ? 4 : 0);

    if (hasExistingLink || score >= 5) {
      matches.push({
        note: candidate,
        score,
        hasExistingLink,
        hasConnectionLink,
      });
    }
  }

  matches.sort(
    (left, right) =>
      right.score - left.score ||
      Number(right.hasConnectionLink) - Number(left.hasConnectionLink) ||
      Number(right.hasExistingLink) - Number(left.hasExistingLink) ||
      left.note.relativePath.localeCompare(right.note.relativePath),
  );

  return matches.slice(0, 3).map((match) => match.note);
}

for (const note of candidateNotes) {
  note.heuristicRelatedNotes = selectRelatedNotes(note);

  if (!note.analysisBody.trim()) {
    continue;
  }

  const aiResult = await generateDailyNoteAnalysisWithAI({
    vaultRoot,
    note,
    relatedCandidates: note.heuristicRelatedNotes,
  });

  note.aiSummaryBullets = dedupeTrimmed(aiResult.parsed.summary_bullets, 4);
  note.aiOneLineSummary = dedupeTrimmed([aiResult.parsed.one_line_summary], 1)[0] ?? "";

  const allowedLinks = new Set(note.heuristicRelatedNotes.map((candidate) => candidate.link));
  const selectedRelated = dedupeRelatedItems(aiResult.parsed.related)
    .filter((item) => allowedLinks.has(item.link))
    .map((item) => {
      const relatedNote = note.heuristicRelatedNotes.find((candidate) => candidate.link === item.link);
      return relatedNote
        ? {
          ...relatedNote,
          reason: item.reason,
        }
        : null;
    })
    .filter(Boolean);

  if (selectedRelated.length > 0) {
    note.aiRelatedNotes = selectedRelated;
  }
}

let dailyOverviewText = "";
let finalIdeaTitle = ideaTitle;
let aiIdeaNote = null;
let ideaNote = null;

if (candidateNotes.length > 0) {
  const sourceNotes = candidateNotes.filter((note) => ISAC_SOURCE_LINKS.has(note.link));
  const primarySources = sourceNotes.length > 0 ? sourceNotes : candidateNotes.slice(0, Math.min(5, candidateNotes.length));

  const conceptMatches = [];
  const seenConcepts = new Set();

  for (const source of primarySources) {
    for (const related of selectHistoricConceptNotes(source)) {
      if (seenConcepts.has(related.relativePath)) {
        continue;
      }
      seenConcepts.add(related.relativePath);
      conceptMatches.push(related);
      if (conceptMatches.length >= 3) {
        break;
      }
    }
    if (conceptMatches.length >= 3) {
      break;
    }
  }

  const digestResult = await generateDailyDigestWithAI({
    vaultRoot,
    targetDate,
    candidateNotes,
    conceptNotes: conceptMatches,
    suggestedIdeaTitle: finalIdeaTitle || buildIdeaTitle(candidateNotes, targetDate),
  });
  dailyOverviewText = String(digestResult.parsed.daily_overview ?? "").trim();
  finalIdeaTitle = String(digestResult.parsed.idea_title ?? "").trim() || finalIdeaTitle;
  aiIdeaNote = {
    coreBullets: dedupeTrimmed(digestResult.parsed.idea_core_bullets, 4),
    questions: dedupeTrimmed(digestResult.parsed.idea_questions, 4),
    actions: dedupeTrimmed(digestResult.parsed.idea_actions, 4),
  };

  if (!options.skipIdeaNote) {
    ideaNote = {
      title: finalIdeaTitle,
      link: finalIdeaTitle,
      relativePath: `${finalIdeaTitle}.md`,
      fullPath: path.join(vaultRoot, `${finalIdeaTitle}.md`),
      content: buildIdeaNoteContent(targetDate, finalIdeaTitle, primarySources, conceptMatches, aiIdeaNote),
    };
  }
}

const updatedNotes = [];

for (const note of candidateNotes) {
  const relatedNotes = note.aiRelatedNotes ?? note.heuristicRelatedNotes ?? selectRelatedNotes(note);
  const nextContent = buildUpdatedNoteContent(note, relatedNotes, note.mtimeDate, options.relationsOnly);
  updatedNotes.push({
    path: note.relativePath,
    link: note.link,
    related: relatedNotes.map((related) => related.link),
    nextContent,
  });
}

const dailyManagedBlock =
  shouldUpdateDailyNote && (candidateNotes.length > 0 || ideaNote)
    ? buildDailyManagedBlock(candidateNotes, ideaNote, dailyOverviewText)
    : "";
const updatedDailyBody =
  shouldUpdateDailyNote && dailyNote
    ? dailyManagedBlock
      ? upsertNamedSection(dailyNote.body, "Notes", dailyManagedBlock)
      : dailyNote.body
    : "";
const updatedDailyContent =
  shouldUpdateDailyNote && dailyNote
    ? dailyNote.frontmatter
      ? `---\n${dailyNote.frontmatter}\n---\n\n${updatedDailyBody.trimStart()}`
      : updatedDailyBody
    : "";

if (options.write) {
  for (const item of updatedNotes) {
    await fs.writeFile(path.join(vaultRoot, item.path), item.nextContent, "utf8");
  }

  if (shouldUpdateDailyNote && createdDailyNote) {
    await fs.mkdir(path.dirname(path.join(vaultRoot, dailyNote.relativePath)), { recursive: true });
  }
  if (shouldUpdateDailyNote && dailyNote) {
    await fs.writeFile(path.join(vaultRoot, dailyNote.relativePath), updatedDailyContent, "utf8");
  }

  if (ideaNote) {
    await fs.writeFile(ideaNote.fullPath, ideaNote.content, "utf8");
  }
}

console.log(
  JSON.stringify(
    {
      vaultRoot,
      model: OPENAI_MODEL,
      targetDate: scope.kind === "single" ? targetDate : null,
      scope,
      mode: options.write ? "write" : "preview",
      candidateExcludePrefixes,
      candidateNotes: candidateNotes.map((note) => note.relativePath),
      updatedNotes: updatedNotes.map((item) => ({
        path: item.path,
        related: item.related,
      })),
      dailyNote: dailyNote?.relativePath ?? null,
      createdDailyNote,
      ideaNote: ideaNote?.relativePath ?? null,
    },
    null,
    2,
  ),
);
