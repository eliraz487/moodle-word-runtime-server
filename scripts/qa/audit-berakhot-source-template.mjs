import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseLessonDocx } from "../../src/word-lesson/parseLessonDocx.ts";
import { buildNewTemplateDocx } from "../../src/word-lesson/newTemplateDocx.ts";
import { buildModuleArtifactsFromParsedLessonAsync } from "../../src/word-lesson/lessonModuleArtifacts.ts";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "../..");
const auditRoot = path.join(
  repoRoot,
  "output",
  "qa",
  "live",
  "berakhot-source-template-audit-2026-09-02",
);
const sourceDir = path.join(auditRoot, "source-docx");
const normalizedDir = path.join(auditRoot, "normalized-docx");
const previewDir = path.join(auditRoot, "normalized-previews");

function normalize(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu, "")
    .replace(/[\u00a0\s]+/gu, " ")
    .replace(/[“”״]/gu, '"')
    .replace(/[׳’]/gu, "'")
    .trim();
}

function pages(parsed) {
  return parsed.lessons?.flatMap((lesson) => lesson.pages) ?? parsed.pages;
}

function questions(parsed) {
  return pages(parsed).flatMap((page) => page.questions);
}

function contentBlocks(parsed) {
  return pages(parsed).flatMap((page) => page.contentBlocks);
}

function replaceText(value, pattern, replacement) {
  return typeof value === "string" ? value.replace(pattern, replacement) : value;
}

function applyEditorialCorrections(parsed, lessonNumber) {
  const corrections = [];

  if (lessonNumber === 1 && /אכילה1$/u.test(parsed.meta?.lessonName ?? "")) {
    parsed.meta.lessonName = parsed.meta.lessonName.replace(/אכילה1$/u, "אכילה");
    corrections.push("הוסר המספר המיותר 1 מסוף שם השיעור.");
  }

  if (lessonNumber === 4) {
    for (const page of pages(parsed)) {
      const correctedPageTitle = replaceText(page.pageTitle, /פת\s+תפלה/gu, "פת טפלה");
      if (correctedPageTitle !== page.pageTitle) {
        page.pageTitle = correctedPageTitle;
        corrections.push("תוקנה הכותרת 'פת תפלה' ל'פת טפלה'.");
      }

      for (const block of page.contentBlocks) {
        const correctedText = replaceText(block.text, /שתי2\s+שאלות/gu, "שתי שאלות");
        const correctedHtml = replaceText(block.formattedHtml, /שתי2\s+שאלות/gu, "שתי שאלות");
        if (correctedText !== block.text || correctedHtml !== block.formattedHtml) {
          block.text = correctedText;
          block.formattedHtml = correctedHtml;
          corrections.push("תוקן הנוסח 'שתי2 שאלות' ל'שתי שאלות'.");
        }
      }

      for (const question of page.questions) {
        if (
          /מה\s+מברכים\s+על\s+קרמבו/u.test(question.questionText ?? "")
          && (question.parsed.options ?? []).some((option) => /שהכול\s+נהיה\s+בדברו/u.test(option))
          && (question.parsed.correctOptionIndexes ?? []).length === 0
        ) {
          const correctIndex = question.parsed.options.findIndex((option) =>
            /שהכול\s+נהיה\s+בדברו/u.test(option),
          );
          question.parsed.correctOptionIndexes = [correctIndex];
          corrections.push("סומנה 'שהכול נהיה בדברו' כתשובה הנכונה בשאלת הקרמבו.");
        }
      }
    }
  }

  return [...new Set(corrections)];
}

function tooltipEntries(parsed) {
  const content = contentBlocks(parsed).flatMap((block) => block.tooltips ?? []);
  const question = questions(parsed).flatMap((question) =>
    (question.raw?.paragraphs ?? [])
      .flatMap((paragraph) => paragraph.runs ?? [])
      .filter((run) => normalize(run.tooltip))
      .map((run) => ({ text: normalize(run.text), tooltip: normalize(run.tooltip) })),
  );
  const seen = new Set();
  return [...content, ...question]
    .map((entry) => ({ text: normalize(entry.text), tooltip: normalize(entry.tooltip) }))
    .filter((entry) => {
      const key = `${entry.text}\u0000${entry.tooltip}`;
      if (!entry.text || !entry.tooltip || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function embeddedImageCount(parsed) {
  return pages(parsed).reduce(
    (total, page) =>
      total
      + page.contentBlocks.reduce(
        (sum, block) => sum + (block.embeddedImages?.length ?? 0),
        0,
      )
      + page.questions.reduce(
        (sum, question) => sum + (question.raw?.embeddedImages?.length ?? 0),
        0,
      ),
    0,
  );
}

function semanticCorpus(parsed) {
  const values = [];
  for (const page of pages(parsed)) {
    values.push(page.pageTitle);
    for (const block of page.contentBlocks) values.push(block.text);
    for (const question of page.questions) {
      values.push(question.questionText);
      values.push(...(question.parsed.options ?? []));
      values.push(...(question.parsed.items ?? []));
      values.push(...(question.parsed.missingWords ?? []));
      values.push(...(question.parsed.missingWordDistractors ?? []));
      values.push(...(question.parsed.markedWords ?? []));
      for (const pair of question.parsed.pairs ?? []) {
        values.push(pair.right, pair.left);
      }
      values.push(question.raw?.responseTemplateHtml, question.raw?.teacherAnswerHtml);
    }
  }
  return normalize(values.filter(Boolean).join(" "));
}

function questionShape(question) {
  return {
    type: normalize(question.questionType),
    options: question.parsed.options?.length ?? 0,
    correctOptions: question.parsed.correctOptionIndexes?.length ?? 0,
    pairs: question.parsed.pairs?.length ?? 0,
    items: question.parsed.items?.length ?? 0,
    markedWords: question.parsed.markedWords?.length ?? 0,
    missingWords: question.parsed.missingWords?.length ?? 0,
    missingWordDistractors: question.parsed.missingWordDistractors?.length ?? 0,
  };
}

function compareParsed(source, roundTrip, lessonNumber) {
  const failures = [];
  const warnings = [];
  const sourcePages = pages(source);
  const roundTripPages = pages(roundTrip);
  const sourceQuestions = questions(source);
  const roundTripQuestions = questions(roundTrip);
  const sourceCorpus = semanticCorpus(source);
  const roundTripCorpus = semanticCorpus(roundTrip);

  if (sourcePages.length !== roundTripPages.length) {
    failures.push(`מספר העמודים השתנה: ${sourcePages.length} -> ${roundTripPages.length}`);
  }
  if (sourceQuestions.length !== roundTripQuestions.length) {
    failures.push(`מספר השאלות השתנה: ${sourceQuestions.length} -> ${roundTripQuestions.length}`);
  }
  if (embeddedImageCount(source) !== embeddedImageCount(roundTrip)) {
    failures.push(
      `מספר התמונות השתנה: ${embeddedImageCount(source)} -> ${embeddedImageCount(roundTrip)}`,
    );
  }

  for (const [key, value] of Object.entries(source.meta ?? {})) {
    if (normalize(value) !== normalize(roundTrip.meta?.[key])) {
      failures.push(`מטא־דאטה ${key} השתנה: ${normalize(value)} -> ${normalize(roundTrip.meta?.[key])}`);
    }
  }

  sourceQuestions.forEach((question, index) => {
    const next = roundTripQuestions[index];
    if (!next) return;
    const before = questionShape(question);
    const after = questionShape(next);
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      failures.push(
        `מבנה שאלה ${index + 1} השתנה: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`,
      );
    }
  });

  for (const block of contentBlocks(source)) {
    const text = normalize(block.text);
    if (text.length >= 8 && !roundTripCorpus.includes(text)) {
      failures.push(`תוכן חסר לאחר המרה: ${text.slice(0, 140)}`);
    }
  }
  for (const question of sourceQuestions) {
    const text = normalize(question.questionText);
    if (text.length >= 8 && !roundTripCorpus.includes(text)) {
      failures.push(`נוסח שאלה חסר לאחר המרה: ${text.slice(0, 140)}`);
    }
  }

  const sourceTooltips = tooltipEntries(source);
  const roundTripTooltipKeys = new Set(
    tooltipEntries(roundTrip).map((entry) => `${entry.text}\u0000${entry.tooltip}`),
  );
  for (const tooltip of sourceTooltips) {
    const key = `${tooltip.text}\u0000${tooltip.tooltip}`;
    if (!roundTripTooltipKeys.has(key)) {
      failures.push(`tooltip חסר לאחר המרה: ${tooltip.text} -> ${tooltip.tooltip}`);
    }
  }

  const editorialTooltip = tooltipEntries(source).find((entry) =>
    /^(?:https?:\/\/|צריך|האם|שימו\s+לב|הערת\s+הפקה)/u.test(entry.tooltip),
  );
  if (editorialTooltip) {
    failures.push(`הערת הפקה זוהתה כ-tooltip: ${editorialTooltip.tooltip}`);
  }

  if (!roundTripCorpus.includes(sourceCorpus.slice(0, Math.min(80, sourceCorpus.length)))) {
    warnings.push("תחילת הקורפוס אינה רציפה לאחר האיחוד; נבדקה גם שמירת כל רכיב בנפרד.");
  }

  if (lessonNumber === 1) {
    const quoteBlock = contentBlocks(source).find(
      (block) =>
        block.presentation === "mishnaSource"
        && normalize(block.text).includes("כל הנהנה מהעולם הזה בלא ברכה")
        && normalize(block.text).includes("תלמוד בבלי"),
    );
    if (!quoteBlock) {
      failures.push("הציטוט והייחוס במבוא אינם מאוחדים ברכיב מקור מעוצב אחד.");
    }
  }
  if (lessonNumber === 4) {
    const reference = normalize(source.meta?.mishnaReference);
    if (!reference.includes("משנה ד") || !reference.includes("משנה ז")) {
      failures.push(`מטא־דאטה של שתי המשניות לא נשמר: ${reference}`);
    }
  }
  if (lessonNumber === 5) {
    if (!sourcePages.some((page) => page.pageNumber === 8)) {
      failures.push("התגית [עמוד 8] שהוצמדה לסוף השאלה לא זוהתה כגבול עמוד.");
    }
    if (!sourceQuestions.some((question) => normalize(question.questionType) === "הקלטה")) {
      failures.push("פעילות ההקלטה לא זוהתה כשאלה ייעודית להעלאת קובץ.");
    }
  }

  return { failures, warnings };
}

await fs.mkdir(normalizedDir, { recursive: true });
await fs.mkdir(previewDir, { recursive: true });

const results = [];
for (let lessonNumber = 1; lessonNumber <= 5; lessonNumber += 1) {
  const sourcePath = path.join(sourceDir, `lesson-${lessonNumber}.docx`);
  const sourceBuffer = await fs.readFile(sourcePath);
  const source = await parseLessonDocx(sourceBuffer);
  const editorialCorrections = applyEditorialCorrections(source, lessonNumber);
  const converted = await buildNewTemplateDocx(source, `lesson-${lessonNumber}.docx`);
  const outputPath = path.join(normalizedDir, `lesson-${lessonNumber}-normalized.docx`);
  await fs.writeFile(outputPath, converted.buffer);
  const roundTrip = await parseLessonDocx(converted.buffer);
  const comparison = compareParsed(source, roundTrip, lessonNumber);
  const artifacts = await buildModuleArtifactsFromParsedLessonAsync(roundTrip, {
    category: `ברכות/שיעור ${lessonNumber}`,
    designProfile: "toshba",
  });
  for (const preview of artifacts.pageEmbeds) {
    await fs.writeFile(
      path.join(previewDir, `lesson-${lessonNumber}-page-${preview.pageNumber}.html`),
      preview.html,
      "utf8",
    );
  }

  results.push({
    lessonNumber,
    sourcePath,
    outputPath,
    issueCount: converted.issueCount,
    editorialCorrections,
    source: {
      pages: pages(source).length,
      questions: questions(source).length,
      contentBlocks: contentBlocks(source).length,
      tooltips: tooltipEntries(source),
      embeddedImages: embeddedImageCount(source),
      meta: source.meta,
    },
    roundTrip: {
      pages: pages(roundTrip).length,
      questions: questions(roundTrip).length,
      contentBlocks: contentBlocks(roundTrip).length,
      tooltips: tooltipEntries(roundTrip),
      embeddedImages: embeddedImageCount(roundTrip),
      meta: roundTrip.meta,
    },
    failures: comparison.failures,
    warnings: comparison.warnings,
    ok: comparison.failures.length === 0,
  });
}

const report = {
  generatedAt: new Date().toISOString(),
  lessons: results.length,
  passed: results.filter((result) => result.ok).length,
  failed: results.filter((result) => !result.ok).length,
  results,
};
await fs.writeFile(
  path.join(auditRoot, "normalized-roundtrip-report.json"),
  `${JSON.stringify(report, null, 2)}\n`,
  "utf8",
);

console.log(JSON.stringify({ lessons: report.lessons, passed: report.passed, failed: report.failed }, null, 2));
if (report.failed > 0) process.exitCode = 1;
