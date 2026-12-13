import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { DOMParser } from "@xmldom/xmldom";
import {
  downloadGoogleDriveWordFile,
  fetchGoogleDriveFolderListing,
} from "../../src/word-lesson/parse/googleDriveFolder.ts";
import { parseLessonDocx } from "../../src/word-lesson/parseLessonDocx.ts";

const DEFAULT_FOLDER_URL =
  "https://drive.google.com/drive/folders/1zM2vjZR_m80K1fG6HF_eoPfYwZPZEKCN";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "../..");
const folderUrl = process.env.DRIVE_FOLDER_URL || DEFAULT_FOLDER_URL;
const outputDir =
  process.env.OUTPUT_DIR ||
  path.join(repoRoot, "output", "qa", "word-flow-killer-qa");
const selectedFileIds = new Set(
  String(process.env.WORD_COVERAGE_FILE_IDS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean),
);

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function normalizeText(value) {
  return decodeBasicHtmlEntities(String(value ?? ""))
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function decodeBasicHtmlEntities(value) {
  return String(value ?? "")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

function extractUrls(text) {
  return unique(
    decodeBasicHtmlEntities(text).match(/https?:\/\/[^\s"'<>]+/gi) ?? [],
  )
    .map((url) => url.replace(/[),.;]+$/g, ""))
    .filter(
      (url) =>
        !/^https?:\/\/schemas\./i.test(url) &&
        !/^https?:\/\/purl\.oclc\.org\//i.test(url) &&
        !/^https?:\/\/www\.w3\.org\//i.test(url) &&
        !/^https?:\/\/schemas\.microsoft\.com\//i.test(url),
    );
}

function isIgnorableAuthoringUrl(url) {
  return /(?:^|\/\/)(?:www\.)?(?:google\.[^/]+\/search|bing\.com\/search|search\.yahoo\.com\/search)(?:[/?#]|$)/iu.test(
    String(url ?? "").trim(),
  );
}

function directChildren(element, localName) {
  const children = [];
  for (let child = element.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1 && child.localName === localName) {
      children.push(child);
    }
  }
  return children;
}

function collectDocumentLines(document) {
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const lines = [];
  const paragraphs = Array.from(document.getElementsByTagNameNS(ns, "p"));
  for (const paragraph of paragraphs) {
    const text = normalizeText(
      Array.from(paragraph.getElementsByTagNameNS(ns, "t"))
        .map((node) => node.textContent || "")
        .join(""),
    );
    if (text) {
      lines.push(text);
    }
  }

  const tables = Array.from(document.getElementsByTagNameNS(ns, "tbl"));
  for (const table of tables) {
    for (const row of directChildren(table, "tr")) {
      const cells = directChildren(row, "tc")
        .map((cell) =>
          normalizeText(
            Array.from(cell.getElementsByTagNameNS(ns, "t"))
              .map((node) => node.textContent || "")
              .join(" "),
          ),
        )
        .filter(Boolean);
      if (cells.length > 0) {
        lines.push(cells.join(" | "));
      }
    }
  }

  return unique(lines);
}

function countQuestionNumberCells(document) {
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const rows = Array.from(document.getElementsByTagNameNS(ns, "tr"));
  const rowCells = rows.map((row) =>
    directChildren(row, "tc").map((cell) =>
      normalizeText(
        Array.from(cell.getElementsByTagNameNS(ns, "t"))
          .map((node) => node.textContent || "")
          .join(""),
      ),
    ),
  );
  let count = 0;

  for (let rowIndex = 0; rowIndex < rowCells.length; rowIndex += 1) {
    const cells = rowCells[rowIndex];
    for (let index = 0; index < cells.length; index += 1) {
      const current = cells[index];
      const inlineMatch = current.match(/^מספר\s*שאלה\s*[:：]\s*(\d{1,3})\s*$/u);
      const adjacentMatch = /^מספר\s*שאלה\s*[:：]?\s*$/u.test(current)
        ? cells[index + 1]?.match(/^\d{1,3}$/u)
        : null;
      if (!inlineMatch && !adjacentMatch) {
        continue;
      }

      const nextQuestionOffset = rowCells
        .slice(rowIndex + 1)
        .findIndex((candidateCells) =>
          candidateCells.some((candidate) => /^מספר\s*שאלה\s*[:：]?/u.test(candidate)),
        );
      const questionEndIndex = nextQuestionOffset < 0
        ? Math.min(rowCells.length, rowIndex + 8)
        : rowIndex + 1 + nextQuestionOffset;
      const questionRows = rowCells.slice(rowIndex, questionEndIndex);
      const hasAuthoredValue = questionRows.some((candidateCells) =>
        candidateCells.some((candidate, candidateIndex) => {
          const labelMatch = candidate.match(
            /^(?:סוג\s*שאלה|תוכן\s*ה?שאלה)\s*[:：]?\s*(.*)$/u,
          );
          return Boolean(
            normalizeText(labelMatch?.[1])
            || (labelMatch && normalizeText(candidateCells[candidateIndex + 1])),
          );
        }),
      );
      if (hasAuthoredValue) {
        count += 1;
      }
      break;
    }
  }

  return count;
}

async function extractRawDocxCoverage(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const documentXml = await zip.file("word/document.xml").async("text");
  const relsXml =
    (await zip.file("word/_rels/document.xml.rels")?.async("text")) ?? "";
  const document = new DOMParser().parseFromString(documentXml, "application/xml");
  const lines = collectDocumentLines(document);
  const text = lines.join("\n");

  return {
    text,
    lines,
    questionMarkers: countQuestionNumberCells(document),
    pageMarkers: (text.match(/(?:^|\s)עמוד\s+\d+(?:\s|$)/gu) ?? []).length,
    answerMarkers: (text.match(/תשובה\s*[:：]/gu) ?? []).length,
    urls: extractUrls([relsXml, text].join("\n")),
  };
}

function parsedQuestionCount(parsed) {
  return parsed.pages.reduce((total, page) => total + page.questions.length, 0);
}

function parsedContentBlockCount(parsed) {
  return parsed.pages.reduce((total, page) => total + page.contentBlocks.length, 0);
}

function parsedQuestions(parsed) {
  return parsed.pages.flatMap((page) =>
    page.questions.map((question) => ({
      pageNumber: page.pageNumber,
      ...question,
    })),
  );
}

function compactSignificantLine(line) {
  const normalized = normalizeText(line)
    .replace(/[*_()[\]{}"׳״:;.,!?־-]/g, "")
    .trim();
  if (normalized.length < 24 || normalized.length > 220) {
    return null;
  }
  if (/^(תוכן|שאלות|כותרת|גוף התוכן|גוף תוכן|סוג שאלה|תוכן השאלה|קישור למקור)$/u.test(normalized)) {
    return null;
  }
  return normalized;
}

function findMissingSignificantLines(rawLines, parsedSerialized) {
  const parsedNormalized = normalizeText(parsedSerialized)
    .replace(/[*_()[\]{}"׳״:;.,!?־-]/g, "");
  return unique(rawLines.map(compactSignificantLine))
    .filter((line) => line && !parsedNormalized.includes(line))
    .slice(0, 20);
}

function analyzeParsedLesson(file, parsed, raw) {
  const questions = parsedQuestions(parsed);
  const serialized = JSON.stringify(parsed);
  const ignoredAuthoringUrls = raw.urls.filter(
    (url) => !serialized.includes(url) && isIgnorableAuthoringUrl(url),
  );
  const missingUrls = raw.urls.filter(
    (url) => !serialized.includes(url) && !isIgnorableAuthoringUrl(url),
  );
  const missingQuestionText = questions
    .filter((question) => !normalizeText(question.questionText))
    .map((question) => ({ pageNumber: question.pageNumber, questionNumber: question.questionNumber }));
  const missingQuestionType = questions
    .filter((question) => !normalizeText(question.questionType))
    .map((question) => ({ pageNumber: question.pageNumber, questionNumber: question.questionNumber }));
  const responseTemplateCount = questions.filter((question) => question.raw?.responseTemplateHtml).length;
  const promptHtmlCount = questions.filter((question) => question.raw?.promptHtml).length;
  const missingSignificantLines = findMissingSignificantLines(raw.lines, serialized);

  const issues = [];
  if (raw.questionMarkers > questions.length) {
    issues.push({
      code: "question_marker_loss",
      severity: "critical",
      message: `${raw.questionMarkers} raw question markers but ${questions.length} parsed questions.`,
    });
  }
  if (raw.answerMarkers > 0 && responseTemplateCount === 0 && questions.length > 0) {
    issues.push({
      code: "answer_template_not_split",
      severity: "high",
      message: `${raw.answerMarkers} raw answer markers but no response template was detected.`,
    });
  }
  if (missingUrls.length > 0) {
    issues.push({
      code: "missing_urls",
      severity: "high",
      message: `${missingUrls.length} raw URLs are missing from the parsed output.`,
      missingUrls,
    });
  }
  if (missingQuestionText.length > 0) {
    issues.push({
      code: "missing_question_text",
      severity: "critical",
      message: `${missingQuestionText.length} questions have empty text.`,
      questions: missingQuestionText,
    });
  }
  if (missingQuestionType.length > 0) {
    issues.push({
      code: "missing_question_type",
      severity: "medium",
      message: `${missingQuestionType.length} questions have no type.`,
      questions: missingQuestionType,
    });
  }

  return {
    fileId: file.fileId,
    fileName: file.fileName,
    rawTextLength: raw.text.length,
    parsedTextLength: serialized.length,
    rawQuestionMarkers: raw.questionMarkers,
    parsedQuestions: questions.length,
    rawPageMarkers: raw.pageMarkers,
    parsedPages: parsed.pages.length,
    contentBlocks: parsedContentBlockCount(parsed),
    rawAnswerMarkers: raw.answerMarkers,
    responseTemplateCount,
    promptHtmlCount,
    rawUrlCount: raw.urls.length,
    parsedSourceLinkCount: questions.filter((question) => question.sourceLink).length,
    ignoredAuthoringUrls,
    missingUrls,
    missingQuestionText,
    missingQuestionType,
    missingSignificantLines,
    issues,
  };
}

await mkdir(outputDir, { recursive: true });

const listing = await fetchGoogleDriveFolderListing(folderUrl);
const selectedFiles = selectedFileIds.size > 0
  ? listing.files.filter((file) => selectedFileIds.has(file.fileId))
  : listing.files;
if (selectedFileIds.size > 0 && selectedFiles.length !== selectedFileIds.size) {
  const foundIds = new Set(selectedFiles.map((file) => file.fileId));
  const missingIds = [...selectedFileIds].filter((fileId) => !foundIds.has(fileId));
  throw new Error(`Requested Drive files were not found: ${missingIds.join(", ")}`);
}
const results = [];

for (const file of selectedFiles) {
  const buffer = await downloadGoogleDriveWordFile(file);
  const [raw, parsed] = await Promise.all([
    extractRawDocxCoverage(buffer),
    parseLessonDocx(buffer),
  ]);
  results.push(analyzeParsedLesson(file, parsed, raw));
}

const allIssues = results.flatMap((result) =>
  result.issues.map((issue) => ({
    fileName: result.fileName,
    ...issue,
  })),
);

const report = {
  folderTitle: listing.folderName,
  folderUrl,
  selectedFileIds: [...selectedFileIds],
  generatedAt: new Date().toISOString(),
  summary: {
    files: results.length,
    totalRawQuestionMarkers: results.reduce((total, item) => total + item.rawQuestionMarkers, 0),
    totalParsedQuestions: results.reduce((total, item) => total + item.parsedQuestions, 0),
    totalRawUrls: results.reduce((total, item) => total + item.rawUrlCount, 0),
    totalMissingUrls: results.reduce((total, item) => total + item.missingUrls.length, 0),
    totalIgnoredAuthoringUrls: results.reduce(
      (total, item) => total + item.ignoredAuthoringUrls.length,
      0,
    ),
    issueCount: allIssues.length,
    criticalIssueCount: allIssues.filter((issue) => issue.severity === "critical").length,
    highIssueCount: allIssues.filter((issue) => issue.severity === "high").length,
  },
  issues: allIssues,
  results,
};

const reportPath = path.join(outputDir, "content-coverage-report.json");
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

console.log(JSON.stringify(report.summary, null, 2));
console.log(`Report written to ${reportPath}`);

if (report.summary.criticalIssueCount > 0 || report.summary.highIssueCount > 0) {
  process.exitCode = 1;
}
