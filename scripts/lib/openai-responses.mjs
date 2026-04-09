#!/usr/bin/env node

import fs from "node:fs/promises";
import path from "node:path";

const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";
export const DEFAULT_VAULTPILOT_MODEL = "gpt-5.4-mini";
const COPILOT_DATA_PATH = [".obsidian", "plugins", "copilot", "data.json"];

function readNonEmptyString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

export function normalizeVaultPilotModel(model) {
  const normalized = readNonEmptyString(model).toLowerCase().replace(/\s+/g, "-");
  if (!normalized) {
    return DEFAULT_VAULTPILOT_MODEL;
  }

  switch (normalized) {
    case "gpt-5.4-mini":
    case "gpt-5-mini":
    case "gpt-5.4":
      return normalized;
    case "gpt-5.4mini":
      return "gpt-5.4-mini";
    default:
      return normalized;
  }
}

async function loadCopilotData(vaultRoot) {
  if (!vaultRoot) {
    return null;
  }

  try {
    const raw = await fs.readFile(path.join(vaultRoot, ...COPILOT_DATA_PATH), "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function resolveOpenAIConfig({ vaultRoot } = {}) {
  const copilotData = await loadCopilotData(vaultRoot);

  return {
    apiKey:
      readNonEmptyString(process.env.OPENAI_API_KEY)
      || readNonEmptyString(copilotData?.openAIApiKey),
    organization:
      readNonEmptyString(process.env.OPENAI_ORG_ID)
      || readNonEmptyString(process.env.OPENAI_ORGANIZATION)
      || readNonEmptyString(copilotData?.openAIOrgId),
    project: readNonEmptyString(process.env.OPENAI_PROJECT_ID),
    baseUrl: readNonEmptyString(process.env.OPENAI_BASE_URL) || DEFAULT_OPENAI_BASE_URL,
  };
}

function extractOutputText(responseJson) {
  if (typeof responseJson.output_text === "string" && responseJson.output_text.trim()) {
    return responseJson.output_text.trim();
  }

  for (const outputItem of responseJson.output ?? []) {
    if (!Array.isArray(outputItem.content)) {
      continue;
    }

    for (const contentItem of outputItem.content) {
      if (contentItem?.type === "output_text" && typeof contentItem.text === "string" && contentItem.text.trim()) {
        return contentItem.text.trim();
      }
    }
  }

  return "";
}

function tryExtractJsonObject(text) {
  const source = String(text ?? "").trim();
  if (!source) {
    return "";
  }

  const fencedMatch = source.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : source;
  const objectStart = candidate.indexOf("{");
  const objectEnd = candidate.lastIndexOf("}");

  if (objectStart !== -1 && objectEnd !== -1 && objectEnd > objectStart) {
    return candidate.slice(objectStart, objectEnd + 1);
  }

  return candidate;
}

function escapeBareNewlinesInJsonStrings(text) {
  let result = "";
  let inString = false;
  let escaping = false;

  for (const char of text) {
    if (escaping) {
      result += char;
      escaping = false;
      continue;
    }

    if (char === "\\") {
      result += char;
      escaping = true;
      continue;
    }

    if (char === "\"") {
      result += char;
      inString = !inString;
      continue;
    }

    if (inString && char === "\n") {
      result += "\\n";
      continue;
    }

    if (inString && char === "\r") {
      result += "\\r";
      continue;
    }

    result += char;
  }

  return result;
}

function parseStructuredJson(text) {
  const rawCandidate = tryExtractJsonObject(text);
  const attempts = [
    rawCandidate,
    escapeBareNewlinesInJsonStrings(rawCandidate),
  ];

  let lastError = null;
  for (const attempt of attempts) {
    try {
      return JSON.parse(attempt);
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError ?? new Error("Unknown JSON parse error");
}

function buildRequestHeaders(config) {
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${config.apiKey}`,
  };

  if (config.organization) {
    headers["OpenAI-Organization"] = config.organization;
  }

  if (config.project) {
    headers["OpenAI-Project"] = config.project;
  }

  return headers;
}

function buildPromptInput(systemPrompt, userPrompt) {
  return [
    {
      role: "system",
      content: [
        {
          type: "input_text",
          text: systemPrompt,
        },
      ],
    },
    {
      role: "user",
      content: [
        {
          type: "input_text",
          text: userPrompt,
        },
      ],
    },
  ];
}

export async function createStructuredOpenAIResponse({
  vaultRoot,
  systemPrompt,
  userPrompt,
  schemaName,
  schema,
  model = DEFAULT_VAULTPILOT_MODEL,
  reasoningEffort = "medium",
  verbosity = "low",
  maxOutputTokens = 1600,
}) {
  const config = await resolveOpenAIConfig({ vaultRoot });

  if (!config.apiKey) {
    throw new Error(
      "OpenAI API key not found. Set OPENAI_API_KEY or populate .obsidian/plugins/copilot/data.json openAIApiKey.",
    );
  }

  const payload = {
    model: normalizeVaultPilotModel(model),
    store: false,
    input: buildPromptInput(systemPrompt, userPrompt),
    reasoning: {
      effort: reasoningEffort,
    },
    text: {
      format: {
        type: "json_schema",
        name: schemaName,
        schema,
        strict: true,
      },
      verbosity,
    },
    max_output_tokens: maxOutputTokens,
  };

  const response = await fetch(`${config.baseUrl}/responses`, {
    method: "POST",
    headers: buildRequestHeaders(config),
    body: JSON.stringify(payload),
  });

  const requestId = response.headers.get("x-request-id") || "";
  const rawResponseText = await response.text();

  if (!response.ok) {
    throw new Error(
      `OpenAI Responses API request failed (${response.status}${requestId ? `, request id ${requestId}` : ""}): ${rawResponseText}`,
    );
  }

  let responseJson;
  try {
    responseJson = JSON.parse(rawResponseText);
  } catch (error) {
    throw new Error(`OpenAI Responses API returned non-JSON output: ${error instanceof Error ? error.message : String(error)}`);
  }

  const outputText = extractOutputText(responseJson);
  if (!outputText) {
    throw new Error(
      `OpenAI Responses API returned no output_text${requestId ? ` (request id ${requestId})` : ""}.`,
    );
  }

  try {
    return {
      parsed: parseStructuredJson(outputText),
      requestId,
      responseJson,
    };
  } catch (error) {
    throw new Error(
      `Structured OpenAI output could not be parsed as JSON${requestId ? ` (request id ${requestId})` : ""}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export function clipTextForPrompt(text, maxLength = 12000) {
  const normalized = String(text ?? "").replace(/\r\n/g, "\n").trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }

  return `${normalized.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`;
}

export function toBulletLines(items) {
  return items
    .map((item) => String(item ?? "").trim())
    .filter(Boolean)
    .map((item) => `- ${item}`);
}
