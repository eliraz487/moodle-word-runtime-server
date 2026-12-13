import { readFile, readdir, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";
import { DOMParser } from "@xmldom/xmldom";
import { parseLessonDocx } from "../../src/word-lesson/parseLessonDocx.ts";
import { mergeAdjacentContentBlocks } from "../../src/word-lesson/helpers.ts";

const sourceDir = path.resolve(
  process.env.WORD_DOCX_AUDIT_DIR ?? "output/qa/live/word-docx-audit-source",
);
const outputPath = path.resolve(
  process.env.WORD_DOCX_AUDIT_OUTPUT ?? path.join(sourceDir, "parser-audit.json"),
);

function clean(value) {
  return String(value ?? "").replace(/\s+/gu, " ").trim();
}

function normalizeComparable(value) {
  return clean(value)
    .replace(/<[^>]+>/gu, " ")
    .replace(/&(?:nbsp|amp|quot|#39|lt|gt);/giu, " ")
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu, "")
    .replace(/[\u0591-\u05c7]/gu, "")
    .replace(/(?:תיבת\s+טקסט|תשובה\s+למורה|תשובה)\s*[:：]?/gu, " ")
    .replace(/\\[nrt]?/gu, " ")
    .replace(/[*_()[\]{}"׳״:;.,!?־–—-]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function collectStringValues(value, output = []) {
  if (typeof value === "string") {
    output.push(value);
    return output;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => collectStringValues(item, output));
    return output;
  }
  if (value && typeof value === "object") {
    Object.values(value).forEach((item) => collectStringValues(item, output));
  }
  return output;
}

function directChildren(node, localName) {
  return Array.from(node?.childNodes ?? []).filter(
    (child) => child.nodeType === 1 && child.localName === localName,
  );
}

function elementText(node) {
  return clean(
    Array.from(node?.getElementsByTagNameNS("*", "t") ?? [])
      .map((textNode) => textNode.textContent ?? "")
      .join(""),
  );
}

function extractQuestionEntries(document) {
  const entries = [];
  const rows = Array.from(document.getElementsByTagNameNS("*", "tr"));
  const rowCells = rows.map((row) => directChildren(row, "tc").map(elementText));
  rows.forEach((row, rowIndex) => {
    const cells = rowCells[rowIndex];
    cells.forEach((value, cellIndex) => {
      const inline = value.match(/^מספר\s*שאלה\s*[:：]\s*(\d{1,3})\s*$/u);
      const adjacent = /^מספר\s*שאלה\s*[:：]?\s*$/u.test(value)
        ? cells[cellIndex + 1]?.match(/^\d{1,3}$/u)?.[0]
        : null;
      const number = inline?.[1] ?? adjacent;
      if (number) {
        const nextQuestionOffset = rowCells
          .slice(rowIndex + 1)
          .findIndex((candidateCells) =>
            candidateCells.some((candidate) => /^מספר\s*שאלה\s*[:：]?/u.test(candidate)),
          );
        const questionEndIndex = nextQuestionOffset < 0
          ? Math.min(rowCells.length, rowIndex + 8)
          : rowIndex + 1 + nextQuestionOffset;
        const questionRows = rowCells.slice(rowIndex, questionEndIndex);
        const labeledValue = (labelPattern) => {
          for (const candidateCells of questionRows) {
            for (let index = 0; index < candidateCells.length; index += 1) {
              const labelMatch = candidateCells[index].match(labelPattern);
              if (!labelMatch) {
                continue;
              }
              const inlineValue = clean(labelMatch[1] ?? "");
              if (inlineValue) {
                return inlineValue;
              }
              const adjacentValue = clean(candidateCells[index + 1] ?? "");
              if (adjacentValue) {
                return adjacentValue;
              }
            }
          }
          return null;
        };
        const entry = {
          rowIndex: rowIndex + 1,
          number,
          cells,
          questionType: labeledValue(/^סוג\s*שאלה\s*[:：]?\s*(.*)$/u),
          questionText: labeledValue(/^תוכן\s*ה?שאלה\s*[:：]?\s*(.*)$/u),
          contextRows: rowCells
            .slice(Math.max(0, rowIndex - 2), Math.min(rowCells.length, rowIndex + 4))
            .map((contextCells, offset) => ({
              rowIndex: Math.max(0, rowIndex - 2) + offset + 1,
              cells: contextCells,
            })),
        };
        if (entry.questionType || entry.questionText) {
          entries.push(entry);
        }
      }
    });
  });
  return entries;
}

async function extractSourceSnapshot(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const xml = await zip.file("word/document.xml")?.async("text");
  if (!xml) {
    return { lines: [], embeddedImages: [], questionEntries: [] };
  }

  const document = new DOMParser().parseFromString(xml, "application/xml");
  const paragraphs = Array.from(
    document.getElementsByTagNameNS(
      "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
      "p",
    ),
  );
  const lines = paragraphs
    .map((paragraph) =>
      clean(
        Array.from(
          paragraph.getElementsByTagNameNS(
            "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
            "t",
          ),
        )
          .map((node) => node.textContent ?? "")
          .join(""),
      ),
    )
    .filter(Boolean);
  const embeddedImageEntries = [
    ...Array.from(document.getElementsByTagName("a:blip")),
    ...Array.from(document.getElementsByTagName("blip")),
  ]
    .map((node) => {
      let paragraph = node.parentNode;
      while (paragraph && paragraph.localName !== "p") {
        paragraph = paragraph.parentNode;
      }
      return {
        relationshipId: clean(node.getAttribute("r:embed") ?? node.getAttribute("embed")),
        paragraphText: elementText(paragraph),
      };
    })
    .filter((entry) => entry.relationshipId)
    .filter(
      (entry, index, values) =>
        values.findIndex((candidate) => candidate.relationshipId === entry.relationshipId) === index,
    );
  const ignoredProductionEmbeddedImages = embeddedImageEntries
    .filter((entry) =>
      /(?:לצוות\s+(?:המודל|הפיתוח|העיצוב)|לטובת\s+עיצוב\s+הדף)/u.test(entry.paragraphText),
    )
    .map((entry) => entry.relationshipId);
  const embeddedImages = embeddedImageEntries
    .map((entry) => entry.relationshipId)
    .filter((relationshipId) => !ignoredProductionEmbeddedImages.includes(relationshipId));

  return {
    lines,
    embeddedImages,
    ignoredProductionEmbeddedImages,
    questionEntries: extractQuestionEntries(document),
  };
}

function findMissingSourceLines(sourceLines, parsed) {
  const parsedText = normalizeComparable(collectStringValues(parsed).join(" "));
  const parsedCompact = parsedText.replace(/\s+/gu, "");
  const parsedTokens = new Set(parsedText.split(/\s+/u).filter(Boolean));
  const sourceEntries = sourceLines.map((line) => ({ line, key: normalizeComparable(line) }));
  const represented = (key) =>
    key.length < 18 ||
    parsedText.includes(key) ||
    parsedCompact.includes(key.replace(/\s+/gu, ""));

  return sourceEntries
    .filter(({ line, key }) => {
      const tokens = key.split(/\s+/u).filter((token) => token.length > 1);
      const tokenCoverage = tokens.length === 0
        ? 1
        : tokens.filter((token) => parsedTokens.has(token)).length / tokens.length;
      if (
        represented(key) ||
        tokenCoverage >= 0.9
      ) {
        return false;
      }
      const optionMarker = clean(line).match(/^([א-תA-Za-z])\s*[.)]/u)?.[1] ?? null;
      if (
        optionMarker &&
        sourceEntries.some(
          (candidate) =>
            candidate.line !== line &&
            clean(candidate.line).match(/^([א-תA-Za-z])\s*[.)]/u)?.[1] === optionMarker &&
            represented(candidate.key),
        )
      ) {
        return false;
      }
      return !(
        /^\s*[\[(].+[\])]\s*$/u.test(line) ||
        /^(?:בס["״']ד|מחוון|שאלה\s*פתוחה)[:：]?$/u.test(clean(line)) ||
        /^(?:לצוות\s+(?:המודל|הפיתוח|העיצוב)|הפתרונות\s*:|ההתאמות\s+הנכונות\s*:|גרירה\s+ושחרור\s+לטבלה)/u.test(clean(line)) ||
        /^\((?:אני\s+חושב(?:ת)?|הערה|צריך\s+לעשות\s+פה)/u.test(clean(line))
      );
    })
    .map(({ line }) => line);
}

function inspectQuestion(question, pageNumber) {
  const options = question.parsed?.options ?? [];
  const pairs = question.parsed?.pairs ?? [];
  const items = question.parsed?.items ?? [];
  const markedWords = question.parsed?.markedWords ?? [];
  const missingWords = question.parsed?.missingWords ?? [];
  const correctOptionIndexes = question.parsed?.correctOptionIndexes ?? [];
  const type = clean(question.questionType);
  const text = clean(question.questionText);
  const promptHtml = question.raw?.promptHtml ?? null;
  const responseTemplateHtml = question.raw?.responseTemplateHtml ?? null;
  const promptComparable = clean(`${text} ${promptHtml ?? ""}`.replace(/<[^>]+>/gu, " "));
  const issues = [];

  if (!text) {
    issues.push("question-text-missing");
  }
  if (/חד\s*ברירה|רב\s*ברירה|אמריק|סקר/u.test(type) && options.length < 2) {
    issues.push("choice-options-missing");
  }
  if (/התאמה/u.test(type) && pairs.length === 0) {
    issues.push("matching-pairs-missing");
  }
  if (/סידור\s*פריטים/u.test(type) && items.length === 0) {
    issues.push("ordering-items-missing");
  }
  if (/סימון\s*(?:מילים|טקסט)/u.test(type) && markedWords.length === 0) {
    issues.push("wordselect-answers-missing");
  }
  if (/השלמ/u.test(type) && missingWords.length === 0) {
    issues.push("gapfill-answers-missing");
  }
  if (/^(?:פורום|סקר|ענן\s*מילים|לוח\s*פתקים)$/u.test(text)) {
    issues.push("activity-placeholder-used-as-prompt");
  }
  if (
    /^\[\s*(?:שאל(?:ה|ת|ות)|רב\s*ברירה|חד\s*ברירה|התאמה|מיון|סקר|פורום|ענן|לוח|סימון|השלמ)/u.test(
      text,
    )
  ) {
    issues.push("question-type-marker-leaked-into-prompt");
  }
  if (
    /^(?:קראו|עיינו|צפו).*(?:וענו|והשלימו)/u.test(text) &&
    options.length === 0 &&
    pairs.length === 0 &&
    items.length === 0 &&
    markedWords.length === 0 &&
    missingWords.length === 0
  ) {
    issues.push("generic-instruction-used-as-question");
  }
  if (/(?:תשובה\s+למורה|תשובה\s*[:：])/u.test(promptComparable)) {
    issues.push("teacher-answer-leaked-into-question");
  }
  if (/\(\s*$/u.test(text)) {
    issues.push("question-ends-with-dangling-parenthesis");
  }
  const rawParagraphs = question.raw?.paragraphs ?? [];
  const firstOptionIndex = rawParagraphs.findIndex((paragraph, index) =>
    index > 0 && /^(?:\d{1,3}|[א-תA-Za-z])\s*[.)]|^[•-]/u.test(clean(paragraph.text)),
  );
  const laterQuestionIndex = rawParagraphs.findIndex((paragraph, index) =>
    index > firstOptionIndex &&
    /^(?:מה|מהי|מהו|מי|מדוע|למה|כיצד|איך|איזה|איזו|אילו|האם)(?:\s|$).*[?؟]/u.test(
      clean(paragraph.text),
    ),
  );
  if (
    /חד\s*ברירה|רב\s*ברירה|אמריק|סקר/u.test(type) &&
    firstOptionIndex >= 0 &&
    laterQuestionIndex > firstOptionIndex
  ) {
    issues.push("choice-contains-second-question-prompt");
  }

  return {
    pageNumber,
    number: question.questionNumber,
    type,
    text,
    options,
    correctOptionIndexes,
    pairs,
    items,
    markedWords,
    missingWords,
    promptHtml,
    responseTemplateHtml,
    tableIndex: question.raw?.tableIndex ?? null,
    rowIndex: question.raw?.rowIndex ?? null,
    cellsText: question.raw?.cellsText ?? [],
    embeddedImageCount: question.raw?.embeddedImages?.length ?? 0,
    rawParagraphs: (question.raw?.paragraphs ?? []).map((paragraph) => ({
      isListItem: Boolean(paragraph.isListItem),
      text: paragraph.text,
    })),
    issues,
  };
}

function inspectContentBlock(block, pageNumber, index) {
  const text = clean(block.text);
  const issues = [];
  if (/\(?\s*(?:תשובה|תשובות)(?:\s+למורה)?\s*[:：]/u.test(text)) {
    issues.push("teacher-answer-leaked-into-page-content");
  }
  if (/מה\s+שבאדום.*מופיע\s+מראש/u.test(text)) {
    issues.push("editorial-note-leaked-into-page-content");
  }
  if (/(?:לצוות\s+(?:המודל|הפיתוח|העיצוב)|לטובת\s+עיצוב\s+הדף)/u.test(text)) {
    issues.push("production-note-leaked-into-page-content");
  }
  if (/(?:google\.[^/]+\/search|bing\.com\/search|search\.yahoo\.com\/search)/iu.test(text)) {
    issues.push("search-engine-link-rendered-as-content");
  }
  return {
    pageNumber,
    index,
    kind: block.kind,
    text,
    embeddedImageCount: block.embeddedImages?.length ?? 0,
    embeddedImageRelationshipIds: (block.embeddedImages ?? []).map(
      (image) => image.relationshipId,
    ),
    issues,
  };
}

const files = (await readdir(sourceDir))
  .filter((fileName) => /\.docx$/iu.test(fileName))
  .sort((left, right) => left.localeCompare(right, "he", { numeric: true }));

const documents = [];
for (const fileName of files) {
  const buffer = await readFile(path.join(sourceDir, fileName));
  const [parsed, sourceSnapshot] = await Promise.all([
    parseLessonDocx(buffer),
    extractSourceSnapshot(buffer),
  ]);
  const sourceLines = sourceSnapshot.lines;
  const questions = parsed.pages.flatMap((page) =>
    page.questions.map((question) => inspectQuestion(question, page.pageNumber)),
  );
  const content = parsed.pages.flatMap((page) =>
    page.contentBlocks.map((block, index) =>
      inspectContentBlock(block, page.pageNumber, index + 1),
    ),
  );
  const mergedContent = parsed.pages.flatMap((page) =>
    mergeAdjacentContentBlocks(page.contentBlocks).map((block, index) => ({
      pageNumber: page.pageNumber,
      index: index + 1,
      kind: block.kind,
      text: clean(block.text),
    })),
  );
  const missingSourceLines = findMissingSourceLines(sourceLines, parsed);
  const parsedQuestionNumbers = parsed.pages.flatMap((page) =>
    page.questions.map((question) => clean(question.questionNumber)),
  );
  const remainingParsedQuestionNumbers = [...parsedQuestionNumbers];
  const missingRawQuestionEntries = sourceSnapshot.questionEntries.filter((entry) => {
    const matchIndex = remainingParsedQuestionNumbers.indexOf(entry.number);
    if (matchIndex < 0) {
      return true;
    }
    remainingParsedQuestionNumbers.splice(matchIndex, 1);
    return false;
  });

  const parsedEmbeddedImageRelationshipIds = [
    ...new Set(
      parsed.pages.flatMap((page) =>
        [
          ...page.questions.flatMap((question) =>
            (question.raw?.embeddedImages ?? []).map((image) => image.relationshipId),
          ),
          ...page.contentBlocks.flatMap((block) =>
            (block.embeddedImages ?? []).map((image) => image.relationshipId),
          ),
        ],
      ),
    ),
  ];
  const unrenderedEmbeddedImageRelationshipIds = sourceSnapshot.embeddedImages.filter(
    (relationshipId) => !parsedEmbeddedImageRelationshipIds.includes(relationshipId),
  );
  const documentIssues = [
    ...(unrenderedEmbeddedImageRelationshipIds.length > 0
      ? ["embedded-image-not-rendered"]
      : []),
    ...(missingRawQuestionEntries.length > 0 ? ["question-marker-not-parsed"] : []),
  ];

  documents.push({
    fileName,
    sourceFormat: parsed.sourceFormat ?? null,
    meta: parsed.meta,
    pageCount: parsed.pages.length,
    questionCount: questions.length,
    contentBlockCount: content.length,
    mergedContentBlockCount: mergedContent.length,
    issueCount:
      questions.reduce((sum, question) => sum + question.issues.length, 0) +
      content.reduce((sum, block) => sum + block.issues.length, 0) +
      documentIssues.length,
    documentIssues,
    embeddedImageCount: sourceSnapshot.embeddedImages.length,
    embeddedImageRelationshipIds: sourceSnapshot.embeddedImages,
    parsedEmbeddedImageCount: parsedEmbeddedImageRelationshipIds.length,
    parsedEmbeddedImageRelationshipIds,
    unrenderedEmbeddedImageCount: unrenderedEmbeddedImageRelationshipIds.length,
    unrenderedEmbeddedImageRelationshipIds,
    ignoredProductionEmbeddedImageRelationshipIds:
      sourceSnapshot.ignoredProductionEmbeddedImages ?? [],
    sourceLineCount: sourceLines.length,
    missingSourceLineCount: missingSourceLines.length,
    missingSourceLines,
    rawQuestionEntries: sourceSnapshot.questionEntries,
    parsedQuestionNumbers,
    missingRawQuestionEntries,
    pages: parsed.pages.map((page) => ({
      pageNumber: page.pageNumber,
      pageTitle: page.pageTitle,
      contentBlockCount: page.contentBlocks.length,
      mergedContentBlockCount: mergeAdjacentContentBlocks(page.contentBlocks).length,
      questionCount: page.questions.length,
    })),
    questions,
    content,
    mergedContent,
  });
}

const report = {
  generatedAt: new Date().toISOString(),
  sourceDir,
  summary: {
    documentCount: documents.length,
    pageCount: documents.reduce((sum, document) => sum + document.pageCount, 0),
    questionCount: documents.reduce((sum, document) => sum + document.questionCount, 0),
    contentBlockCount: documents.reduce((sum, document) => sum + document.contentBlockCount, 0),
    mergedContentBlockCount: documents.reduce(
      (sum, document) => sum + document.mergedContentBlockCount,
      0,
    ),
    issueCount: documents.reduce((sum, document) => sum + document.issueCount, 0),
    missingSourceLineCount: documents.reduce(
      (sum, document) => sum + document.missingSourceLineCount,
      0,
    ),
    embeddedImageCount: documents.reduce(
      (sum, document) => sum + document.embeddedImageCount,
      0,
    ),
    parsedEmbeddedImageCount: documents.reduce(
      (sum, document) => sum + document.parsedEmbeddedImageCount,
      0,
    ),
    unrenderedEmbeddedImageCount: documents.reduce(
      (sum, document) => sum + document.unrenderedEmbeddedImageCount,
      0,
    ),
  },
  documents,
};

await mkdir(path.dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
console.log(JSON.stringify(report.summary, null, 2));
console.log(`Report written to ${outputPath}`);
