#!/usr/bin/env node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const DEFAULT_VAULT = path.join(os.homedir(), "Obsidian Vault");
const TARGET_DIR = ["ISAC Docs", "07 Paper Reviews"];
const START_MARKER = "<!-- codex:isac-gap-review:start -->";
const END_MARKER = "<!-- codex:isac-gap-review:end -->";

function parseArgs(argv) {
  const args = {
    vaultPath: DEFAULT_VAULT,
    dryRun: false,
    limit: null,
    match: "",
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--vault-path" && argv[i + 1]) {
      args.vaultPath = argv[i + 1];
      i += 1;
    } else if (arg === "--dry-run") {
      args.dryRun = true;
    } else if (arg === "--limit" && argv[i + 1]) {
      args.limit = Number(argv[i + 1]);
      i += 1;
    } else if (arg === "--match" && argv[i + 1]) {
      args.match = argv[i + 1].toLowerCase();
      i += 1;
    } else if (arg === "--help" || arg === "-h") {
      printHelp();
      process.exit(0);
    }
  }

  return args;
}

function printHelp() {
  console.log(`Usage: node augment-isac-gap-reviews.mjs [options]

Options:
  --vault-path <path>   Obsidian vault path
  --dry-run             Preview without writing
  --limit <n>           Limit processed paper-review notes
  --match <substring>   Process only notes whose path contains substring
`);
}

async function walkMarkdownFiles(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const results = [];

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await walkMarkdownFiles(fullPath)));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      results.push(fullPath);
    }
  }

  return results;
}

function splitFrontmatter(raw) {
  if (!raw.startsWith("---\n")) {
    return { frontmatter: "", body: raw };
  }

  const endIndex = raw.indexOf("\n---\n", 4);
  if (endIndex === -1) {
    return { frontmatter: "", body: raw };
  }

  return {
    frontmatter: raw.slice(0, endIndex + 5),
    body: raw.slice(endIndex + 5),
  };
}

function frontmatterValue(frontmatter, key) {
  const pattern = new RegExp(`^${key}:\\s*(.+)$`, "m");
  const match = frontmatter.match(pattern);
  if (!match) {
    return "";
  }

  return match[1].trim().replace(/^"|"$/g, "");
}

function parseSections(body) {
  const sections = new Map();
  const matches = [...body.matchAll(/^## (.+)$/gm)];

  for (let i = 0; i < matches.length; i += 1) {
    const heading = matches[i][1].trim();
    const start = matches[i].index + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : body.length;
    sections.set(heading, body.slice(start, end).trim());
  }

  return sections;
}

function stripManagedBlock(body) {
  const pattern = new RegExp(
    `${escapeRegExp(START_MARKER)}[\\s\\S]*?${escapeRegExp(END_MARKER)}\\s*`,
    "g",
  );
  return body.replace(pattern, "").trimEnd();
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeWhitespace(value) {
  return value
    .replace(/\r/g, "")
    .replace(/`/g, "")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[(.*?)\]\((.*?)\)/g, "$1")
    .replace(/^[-*]\s+/gm, "")
    .replace(/^\d+\.\s+/gm, "")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

function firstMeaningfulText(...candidates) {
  for (const candidate of candidates) {
    const cleaned = normalizeWhitespace(candidate || "");
    if (!cleaned) {
      continue;
    }

    const lines = cleaned
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);

    if (!lines.length) {
      continue;
    }

    return lines[0];
  }

  return "";
}

function summarizeList(text, maxItems = 3) {
  const cleaned = normalizeWhitespace(text || "");
  if (!cleaned) {
    return "";
  }

  const lines = cleaned
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, maxItems);

  return lines.join("; ");
}

function buildContext(filePath, frontmatter, sections) {
  const title =
    frontmatterValue(frontmatter, "paper_title") ||
    frontmatterValue(frontmatter, "title") ||
    path.basename(filePath, ".md");
  const relPath = filePath.toLowerCase();
  const allText = `${title}\n${[...sections.values()].join("\n")}`.toLowerCase();
  const validationSection = (sections.get("검증 방식") || "").toLowerCase();

  return {
    filePath,
    title,
    oneLine: firstMeaningfulText(sections.get("한줄 요약"), sections.get("핵심")),
    keyResult: firstMeaningfulText(sections.get("Key Result"), sections.get("핵심")),
    method: summarizeList(sections.get("Method")) || firstMeaningfulText(sections.get("What they do"), sections.get("How they do")),
    validation: summarizeList(sections.get("검증 방식")) || firstMeaningfulText(sections.get("검증 방식")),
    limitation: summarizeList(sections.get("Limitation")) || firstMeaningfulText(sections.get("Limitation")),
    focus: summarizeList(sections.get("What we focus")) || firstMeaningfulText(sections.get("What we focus")),
    problem: firstMeaningfulText(sections.get("Problem"), sections.get("각 논문의 목표")),
    features: {
      ai:
        relPath.includes("ai and learning") ||
        allText.includes("learning") ||
        allText.includes("lstm") ||
        allText.includes("neural") ||
        allText.includes("deep reinforcement"),
      iot:
        relPath.includes("iot") ||
        allText.includes("iot") ||
        allText.includes("backscatter") ||
        allText.includes("symbiotic") ||
        allText.includes("tag"),
      polarization:
        relPath.includes("polarization") ||
        allText.includes("polarization") ||
        allText.includes("dual-pol") ||
        allText.includes("dual-polar") ||
        allText.includes("circularly polarized") ||
        allText.includes("circular polarization") ||
        allText.includes("rhcp") ||
        allText.includes("lhcp") ||
        allText.includes("axial ratio"),
      cp:
        allText.includes("circularly polarized") ||
        allText.includes("circular polarization") ||
        allText.includes("dual-circular") ||
        allText.includes("rhcp") ||
        allText.includes("lhcp"),
      hardware:
        relPath.includes("antennas arrays") ||
        relPath.includes("prototype") ||
        allText.includes("prototype") ||
        allText.includes("measurement") ||
        allText.includes("antenna") ||
        allText.includes("array"),
      ris:
        allText.includes(" ris") ||
        allText.includes("reconfigurable intelligent surface") ||
        relPath.includes("ris and reconfigurable"),
      channelModel:
        allText.includes("channel model") ||
        allText.includes("channel modeling") ||
        allText.includes("spatial consistency") ||
        allText.includes("rcs"),
      cooperative:
        allText.includes("cooperative") ||
        allText.includes("symbiotic") ||
        allText.includes("multistatic"),
      radar:
        allText.includes("radar") || relPath.includes("radar"),
      survey:
        allText.includes("survey") ||
        allText.includes("tutorial") ||
        allText.includes("overview") ||
        allText.includes("perspective") ||
        allText.includes("open challenges"),
      measurementBacked:
        validationSection.includes("measurement-based") ||
        validationSection.includes("measurement +") ||
        validationSection.includes("experiment +") ||
        validationSection.includes("prototype") ||
        validationSection.includes("ota") ||
        validationSection.includes("testbed"),
    },
  };
}

function buildSolvedLine(ctx) {
  return (
    ctx.oneLine ||
    ctx.keyResult ||
    ctx.problem ||
    `${ctx.title}는 ISAC 성능 향상을 위한 특정 설계 자유도를 제안하고 그 효과를 보였다.`
  );
}

function buildUnsolvedLine(ctx) {
  if (ctx.features.ai) {
    return "예측 또는 학습 성능은 보였지만, 실제 RF 하드웨어 오차와 데이터 분포 이동까지 흡수하는 운용 계층은 남아 있다.";
  }
  if (ctx.features.ris) {
    return "RIS 또는 재구성 구조의 제어 지연, calibration 비용, 실제 aperture 오차까지 닫힌 시스템 수준 검증은 남아 있다.";
  }
  if (ctx.features.hardware && ctx.features.measurementBacked) {
    return "하드웨어 동작 가능성은 보였지만, 장기 안정성·패키징·기저대역 제어까지 포함한 시스템 closure는 아직 남아 있다.";
  }
  if (ctx.features.channelModel) {
    return "모델 또는 관측 프레임은 제시했지만, 실제 편파 데이터셋과 하드웨어-aware 파라미터화로 이어지는 브리지는 비어 있다.";
  }
  return "논문이 해결한 알고리즘 또는 구조적 이득과 별개로, 실제 RF 구현과 편파-aware 운용 계층은 충분히 닫히지 않았다.";
}

function buildPhysicalGap(ctx) {
  if (ctx.features.measurementBacked && ctx.features.hardware) {
    return "prototype 또는 측정은 제시했지만 케이블 벤딩에 따른 위상 오차, 커넥터 repeatability, RF switch/circulator 삽입 손실, 온도 drift, PCB/패키징 공차가 장기 성능에 주는 영향까지는 충분히 닫히지 않았다.";
  }
  if (ctx.features.ai) {
    return "학습 또는 최적화가 이상적 CSI와 연속 제어를 전제로 해 phase noise, beam squint, finite-resolution phase shifter, calibration residual, 추론 지연 같은 실제 물리 계층 제약을 충분히 반영하지 못한다.";
  }
  if (ctx.features.channelModel) {
    return "채널 또는 환경 모델이 정교해도 실제 관측값을 더럽히는 RF chain mismatch, mutual coupling, 케이블/스위치 손실, 안테나 패턴 왜곡을 별도 상태 변수로 분리하지 못한다.";
  }
  if (ctx.features.ris) {
    return "RIS 또는 재구성 구조는 이상적 위상 제어와 동기화를 가정하는 경우가 많아 element mismatch, switching latency, feed network loss, large-aperture calibration 비용이 과소평가된다.";
  }
  if (ctx.features.hardware) {
    return "안테나나 배열 구조는 제시되지만 실제 shared-aperture 운용에서 생기는 feed imbalance, insertion loss, 상호 결합, 반복 보정 비용이 완전히 닫혀 있지 않다.";
  }
  return "대부분의 분석이 이상적 배열, 정확한 동기화, 무시 가능한 삽입 손실을 전제로 해 실제 RF 프론트엔드의 위상 오차와 손실 구조를 충분히 다루지 않는다.";
}

function buildPolarizationGap(ctx) {
  if (ctx.features.cp) {
    return "원편파를 일부 활용하더라도 RHCP/LHCP purity, axial ratio drift, XPD, multipath depolarization, 사용자 회전 변화가 sensing/communication observables에 주는 영향은 더 정밀하게 닫혀 있지 않다.";
  }
  if (ctx.features.polarization) {
    return "편파를 변수로 넣었더라도 실제 dual-pol/PR/STAR 하드웨어의 co-pol·cross-pol imbalance, polarization switching loss, depolarization under clutter까지는 충분히 검증되지 않는다.";
  }
  return "편파를 거의 고려하지 않아 co-pol/cross-pol 분리, CP 기반 multipath suppression, orientation robustness, 추가 sensing feature로서의 polarization diversity를 놓칠 가능성이 크다.";
}

function buildAdditionalGap(ctx) {
  if (ctx.features.survey) {
    return "문제 지도와 연구 방향은 넓게 제시하지만, 어떤 측정 setup과 어떤 파라미터 budget으로 실제 하드웨어 검증을 해야 하는지까지 내려오지 않아 연구 기획의 마지막 단계가 비어 있다.";
  }
  if (ctx.features.ai) {
    return "알고리즘-물리 계층 괴리가 남는다. 모델이 실제 측정 기반 데이터 부족, hardware nonideality, deployment shift를 얼마나 견딜지 검증이 약하다.";
  }
  if (ctx.features.iot) {
    return "저전력 태그/anchor, 설치 오차, body blockage, orientation 변화까지 포함한 실제 IoT deployment 모델이 약해 현장 적용성 판단이 어렵다.";
  }
  if (ctx.features.ris) {
    return "재구성 표면의 제어 오버헤드와 large-scale scaling 이슈가 남아 있어 수학적 최적화가 실시간 sector/beam control로 바로 이어지지 않는다.";
  }
  if (ctx.features.hardware) {
    return "단품 또는 링크 수준 성능과 네트워크 수준 awareness task 사이의 중간 계층, 즉 baseband control logic과 multi-node coordination이 충분히 연결되지 않는다.";
  }
  return "논문이 제안한 기법을 실제 시스템 요구사항으로 내리기 위해 필요한 측정 프로토콜, 보정 절차, 데이터셋 설계가 충분히 정의되지 않는다.";
}

function buildIdeaOne(ctx) {
  if (ctx.features.ai) {
    return "RHCP/LHCP 또는 dual-CP anchor를 둔 뒤, axial ratio·XPD·phase quantization penalty를 loss에 포함한 hardware-aware predictive beam/sector 모델을 설계해 실제 회전·멀티패스 환경에서 beam sweeping을 줄이는 방향으로 확장할 수 있다.";
  }
  if (ctx.features.channelModel) {
    return "Horn 안테나와 hybrid coupler를 이용해 RHCP/LHCP/LP를 모두 측정하는 polarimetric channel sounding 캠페인을 구성하고, co/cross-pol CIR·XPD·axial ratio drift를 포함한 3GPP-style ISAC dataset으로 확장할 수 있다.";
  }
  if (ctx.features.iot) {
    return "dual-CP anchor-tag 또는 CP backscatter tag를 이용해 sector awareness·geofencing·tagged area recognition을 수행하고, orientation 변화에 대한 robustness를 실제 측정으로 검증하는 연구로 확장할 수 있다.";
  }
  if (ctx.features.hardware || ctx.features.radar) {
    return "Horn 안테나, hybrid coupler, dual-CP feed를 이용한 RHCP/LHCP/LP 비교 testbed를 만들어 동일 geometry에서 sensing SNR, self-interference suppression, multipath rejection을 정량 비교하는 연구가 가능하다.";
  }
  return "CP-aware sensing/communication joint design을 만들어 RHCP/LHCP 또는 dual-CP 모드를 side information dimension으로 활용하고, 실제 RF measurement로 beam/sector decision robustness를 검증하는 방향이 유망하다.";
}

function buildIdeaTwo(ctx) {
  if (ctx.features.ris) {
    return "circular 또는 dual-pol RIS에 CP probing을 결합해 visibility region, sector membership, coarse localization을 동시에 추정하고, phase error·switching latency를 포함한 closed-loop control 문제로 재정의할 수 있다.";
  }
  if (ctx.features.cooperative || ctx.features.iot) {
    return "cooperative anchor-tag 구조에서 CP state 자체를 low-rate control symbol로 써 beam 후보를 줄이고, device-free occupancy 대신 tagged sector awareness 문제로 framing하는 연구가 가능하다.";
  }
  if (ctx.features.ai) {
    return "simulation-only 학습 대신 measured CP dataset을 이용해 domain adaptation 또는 physics-informed learning을 구성하고, 실제 PCB·array 오차가 있는 환경에서도 견디는 surrogate controller로 확장할 수 있다.";
  }
  return "실제 RF 프론트엔드 오차를 포함한 CP-aware hardware-in-the-loop 검증을 설계해, 논문이 가정한 이상적 모델이 어느 조건에서 무너지는지부터 정량화하는 follow-up 연구가 필요하다.";
}

function buildPromptBlock(ctx) {
  const solved = buildSolvedLine(ctx);
  const unsolved = buildUnsolvedLine(ctx);
  const oneLineSummary = solved;
  const methodText = ctx.method || "기존 note 기준으로는 구체 기법이 제한적으로 정리돼 있어, 제안 구조와 최적화/추정 프레임을 중심으로 해석했다.";
  const resultText = ctx.keyResult || ctx.focus || "기존 note 기준으로는 정량 성과가 제한적으로 정리돼 있어, 주된 성능 이득과 비교 우위를 중심으로 읽어야 한다.";
  const validationText = ctx.validation || "기존 note 기준으로는 검증 환경 정리가 제한적이다.";
  const physicalGap = buildPhysicalGap(ctx);
  const polarizationGap = buildPolarizationGap(ctx);
  const additionalGap = buildAdditionalGap(ctx);
  const ideaOne = buildIdeaOne(ctx);
  const ideaTwo = buildIdeaTwo(ctx);

  return [
    START_MARKER,
    "## 프롬프트 기반 빈칸 리뷰",
    "",
    "> 아래 내용은 기존 리뷰 note를 바탕으로 한 연구기획용 재해석이다.",
    "",
    "### 해결한 것 vs 남겨둔 것",
    `- 해결한 것: ${solved}`,
    `- 남겨둔 것: ${unsolved}`,
    "",
    "### 1. 📝 One-Line Summary (핵심 요약)",
    oneLineSummary,
    "",
    "### 2. ⚙️ Method & Key Results (방법론 및 주요 결과)",
    `- 제안된 기법: ${methodText}`,
    `- 주요 성과: ${resultText}`,
    `- 검증 환경: ${validationText}`,
    "",
    "### 3. 🚧 The Missing Pieces (명시적/암묵적 한계점)",
    `- 물리적 제약 간과: ${physicalGap}`,
    `- 편파(Polarization)의 부재/불충분한 모델링: ${polarizationGap}`,
    `- 추가 빈칸: ${additionalGap}`,
    "",
    "### 4. 💡 CP(Circular Polarization) 기반 신규 연구 기회",
    `- 아이디어 1: ${ideaOne}`,
    `- 아이디어 2: ${ideaTwo}`,
    END_MARKER,
    "",
  ].join("\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const targetRoot = path.join(args.vaultPath, ...TARGET_DIR);
  const allFiles = (await walkMarkdownFiles(targetRoot)).sort();
  const paperReviewFiles = [];

  for (const file of allFiles) {
    const raw = await fs.readFile(file, "utf8");
    const { frontmatter } = splitFrontmatter(raw);
    if (frontmatterValue(frontmatter, "type") !== "paper-review") {
      continue;
    }
    if (args.match && !file.toLowerCase().includes(args.match)) {
      continue;
    }
    paperReviewFiles.push(file);
  }

  const selectedFiles =
    args.limit && Number.isFinite(args.limit)
      ? paperReviewFiles.slice(0, args.limit)
      : paperReviewFiles;

  const touched = [];

  for (const file of selectedFiles) {
    const raw = await fs.readFile(file, "utf8");
    const { frontmatter, body } = splitFrontmatter(raw);
    const cleanBody = stripManagedBlock(body);
    const sections = parseSections(cleanBody);
    const ctx = buildContext(file, frontmatter, sections);
    const block = buildPromptBlock(ctx);
    const nextBody = `${cleanBody.trimEnd()}\n\n${block}`.replace(/\n{3,}/g, "\n\n");
    const nextRaw = `${frontmatter}${nextBody}`;

    if (!args.dryRun) {
      await fs.writeFile(file, nextRaw, "utf8");
    }

    touched.push(path.relative(args.vaultPath, file));
  }

  const summary = {
    vaultPath: args.vaultPath,
    targetRoot,
    dryRun: args.dryRun,
    processed: touched.length,
    files: touched,
  };

  console.log(JSON.stringify(summary, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
