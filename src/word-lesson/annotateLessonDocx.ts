import JSZip from "jszip";
import { parseLessonDocx } from "./parseLessonDocx";
import type { ParsedLesson, ParsedPage, ParsedQuestion } from "./types";

export interface AnnotatedLessonDocxResult {
  anchoredCommentCount: number;
  buffer: Buffer;
  fileName: string;
  issueCount: number;
}

type ReviewSeverity = "blocker" | "review" | "warning";

interface ReviewIssue {
  anchorTexts: string[];
  description: string;
  pageNumber?: number;
  questionNumber?: number;
  severity: ReviewSeverity;
  suggestion: string;
  title: string;
}

interface ReviewComment {
  id: number;
  issue: ReviewIssue;
  text: string;
}

const COMMENT_AUTHOR = "Codex QA";
const WORD_NAMESPACE = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const COMMENTS_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml";
const COMMENTS_REL_TYPE =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments";

function flattenPages(parsedLesson: ParsedLesson): ParsedPage[] {
  return parsedLesson.lessons?.flatMap((lesson) => lesson.pages) ?? parsedLesson.pages;
}

function normalizeText(value: string | null | undefined): string {
  return String(value ?? "").replace(/\s+/gu, " ").trim();
}

function xmlEscape(value: string | number): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function xmlDecode(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function looksLikeNumberOnly(value: string | null | undefined): boolean {
  return /^\s*\d+\.?\s*$/u.test(value ?? "");
}

function normalizedQuestionType(question: ParsedQuestion): string {
  return normalizeText(question.questionType).toLowerCase();
}

function questionLooksLikeChoice(question: ParsedQuestion): boolean {
  return /(american|choice|survey|אמריק|ברירה|בחירה|סקר|רב בריר)/u.test(
    normalizedQuestionType(question),
  );
}

function questionLooksLikeMatching(question: ParsedQuestion): boolean {
  return /(matching|match|התאמה|צימוד)/u.test(normalizedQuestionType(question));
}

function questionLooksLikeOrdering(question: ParsedQuestion): boolean {
  return /(ordering|order|סידור|סדר|רצף|דירוג)/u.test(normalizedQuestionType(question));
}

function questionLooksLikeGapfill(question: ParsedQuestion): boolean {
  return /(gapfill|gap fill|השלמה|מילים חסרות|חסר)/u.test(normalizedQuestionType(question));
}

function questionLooksLikeWordSelect(question: ParsedQuestion): boolean {
  return /(wordselect|word select|סימון מילים|סמן מילים|סימון טקסט)/u.test(
    normalizedQuestionType(question),
  );
}

function questionLooksLikeUnsupportedQuestionType(question: ParsedQuestion): boolean {
  return /(גרירה לתוך תמונה|h5p|hp5)/u.test(normalizedQuestionType(question));
}

function buildIssueAnchorTexts(page: ParsedPage, question?: ParsedQuestion): string[] {
  return [
    question?.questionText,
    question?.questionType,
    question ? `${question.questionNumber}.` : null,
    question ? `שאלה ${question.questionNumber}` : null,
    page.pageTitle,
    `עמוד ${page.pageNumber}`,
  ]
    .map(normalizeText)
    .filter((value) => value.length >= 2);
}

function buildReviewIssues(parsedLesson: ParsedLesson): ReviewIssue[] {
  const pages = flattenPages(parsedLesson);
  const issues: ReviewIssue[] = [];
  const seenQuestionNumbers = new Map<number, number>();

  if (pages.length === 0) {
    return [
      {
        anchorTexts: [],
        title: "לא זוהו עמודים במסמך",
        description: "המערכת לא מצאה חלוקה לעמודי דף עבודה.",
        severity: "blocker",
        suggestion: "בדקו שהמסמך כתוב בתבנית החדשה או סמנו כותרות עמוד בצורה עקבית.",
      },
    ];
  }

  for (const page of pages) {
    if (page.contentBlocks.length === 0 && page.questions.length === 0) {
      issues.push({
        anchorTexts: buildIssueAnchorTexts(page),
        title: `עמוד ${page.pageNumber} ריק`,
        description: "זוהה עמוד ללא תוכן וללא שאלות.",
        severity: "blocker",
        pageNumber: page.pageNumber,
        suggestion: "מחקו את העמוד, או הוסיפו כותרת/גוף תוכן/שאלות לפני המשך ההמרה.",
      });
    }

    if (page.contentBlocks.length === 0 && page.questions.length > 0) {
      issues.push({
        anchorTexts: buildIssueAnchorTexts(page, page.questions[0]),
        title: `עמוד ${page.pageNumber} מכיל שאלות בלבד`,
        description: "המערכת לא מצאה תוכן עמוד שמוביל את השאלות.",
        severity: "review",
        pageNumber: page.pageNumber,
        suggestion: "בדקו אם השאלות צריכות להתחבר לעמוד הקודם או אם צריך להוסיף פתיח/מקור לעמוד הזה.",
      });
    }

    for (const question of page.questions) {
      const anchorTexts = buildIssueAnchorTexts(page, question);
      const previousPage = seenQuestionNumbers.get(question.questionNumber);
      if (previousPage !== undefined) {
        issues.push({
          anchorTexts,
          title: "מספר שאלה חוזר",
          description: `שאלה ${question.questionNumber} כבר הופיעה בעמוד ${previousPage}.`,
          severity: "review",
          pageNumber: page.pageNumber,
          questionNumber: question.questionNumber,
          suggestion: "בדקו אם זו כפילות אמיתית, מספור שגוי, או שאלה שנקראה במקום הלא נכון.",
        });
      } else {
        seenQuestionNumbers.set(question.questionNumber, page.pageNumber);
      }

      if (!normalizeText(question.questionText) || looksLikeNumberOnly(question.questionText)) {
        issues.push({
          anchorTexts,
          title: "תוכן השאלה לא זוהה",
          description: "השאלה קיימת, אבל הטקסט שלה ריק או כולל רק מספור.",
          severity: "blocker",
          pageNumber: page.pageNumber,
          questionNumber: question.questionNumber,
          suggestion: "כתבו את נוסח השאלה מיד אחרי מספר השאלה או סמנו אותה כרכיב שאלה בתבנית החדשה.",
        });
      }

      if (!normalizeText(question.questionType) || normalizeText(question.questionType).includes("בחר פריט")) {
        issues.push({
          anchorTexts,
          title: "סוג שאלה חסר",
          description: "לא זוהה סוג שאלה ברור.",
          severity: "review",
          pageNumber: page.pageNumber,
          questionNumber: question.questionNumber,
          suggestion: "בחרו סוג שאלה נתמך, למשל פתוחה, אמריקאית, התאמה, סדר, השלמה או סימון מילים.",
        });
      }

      if (question.sourceLink && !question.sourceLink.startsWith("http")) {
        issues.push({
          anchorTexts,
          title: "קישור מקור לא תקין",
          description: "זוהה מקור לשאלה, אבל הקישור אינו נראה כמו כתובת תקינה.",
          severity: "warning",
          pageNumber: page.pageNumber,
          questionNumber: question.questionNumber,
          suggestion: "החליפו לכתובת מלאה שמתחילה ב-http או https, או הסירו את הקישור.",
        });
      }

      if (questionLooksLikeChoice(question) && (question.parsed.options ?? []).length < 2) {
        issues.push({
          anchorTexts,
          title: "שאלת בחירה בלי אפשרויות",
          description: "סוג השאלה דורש לפחות שתי אפשרויות.",
          severity: "blocker",
          pageNumber: page.pageNumber,
          questionNumber: question.questionNumber,
          suggestion: "הוסיפו אפשרויות תשובה מסומנות וברורות מתחת לשאלה.",
        });
      }

      if (questionLooksLikeMatching(question) && (question.parsed.pairs ?? []).length === 0) {
        issues.push({
          anchorTexts,
          title: "שאלת התאמה בלי זוגות",
          description: "סוג השאלה דורש זוגות התאמה.",
          severity: "blocker",
          pageNumber: page.pageNumber,
          questionNumber: question.questionNumber,
          suggestion: "סדרו את הזוגות בטבלה/רשימה עקבית כדי שהמערכת תזהה ימין מול שמאל.",
        });
      }

      if (questionLooksLikeOrdering(question) && (question.parsed.items ?? []).length < 2) {
        issues.push({
          anchorTexts,
          title: "שאלת סדר בלי פריטים",
          description: "סוג השאלה דורש לפחות שני פריטים לסידור.",
          severity: "blocker",
          pageNumber: page.pageNumber,
          questionNumber: question.questionNumber,
          suggestion: "הוסיפו פריטים ברשימה ברורה או ודאו שהמספור נשמר ב-Word.",
        });
      }

      if (questionLooksLikeGapfill(question) && (question.parsed.missingWords ?? []).length === 0) {
        issues.push({
          anchorTexts,
          title: "שאלת השלמה בלי מילים חסרות",
          description: "לא נמצאו מילים חסרות או בנק מילים.",
          severity: "blocker",
          pageNumber: page.pageNumber,
          questionNumber: question.questionNumber,
          suggestion: "סמנו את המילים החסרות לפי התבנית החדשה או הוסיפו בנק מילים ברור.",
        });
      }

      if (questionLooksLikeWordSelect(question) && (question.parsed.markedWords ?? []).length === 0) {
        issues.push({
          anchorTexts,
          title: "שאלת סימון מילים בלי מילים לסימון",
          description: "זוהתה שאלת סימון, אך לא נמצאו מילים מסומנות.",
          severity: "blocker",
          pageNumber: page.pageNumber,
          questionNumber: question.questionNumber,
          suggestion: "סמנו את המילים הנדרשות בתוך הטקסט לפני יצוא מחדש.",
        });
      }

      if (questionLooksLikeUnsupportedQuestionType(question)) {
        issues.push({
          anchorTexts,
          title: "סוג פעילות לא נתמך כרגע",
          description: "H5P או גרירה לתוך תמונה אינם נתמכים כרגע באוטומציה.",
          severity: "blocker",
          pageNumber: page.pageNumber,
          questionNumber: question.questionNumber,
          suggestion: "המירו את הפעילות לשאלה/תוכן נתמך או סמנו אותה לטיפול ידני.",
        });
      }
    }
  }

  return issues;
}

function buildCommentText(issue: ReviewIssue): string {
  const location = [
    issue.pageNumber ? `עמוד ${issue.pageNumber}` : "",
    issue.questionNumber ? `שאלה ${issue.questionNumber}` : "",
  ].filter(Boolean).join(" / ");

  return [
    location ? `${location}: ${issue.title}` : issue.title,
    issue.description,
    `הצעה לכותב: ${issue.suggestion}`,
  ].join("\n");
}

function paragraph(text: string, options: { bold?: boolean; color?: string; size?: number } = {}): string {
  const runProps = [
    options.bold ? "<w:b/>" : "",
    options.color ? `<w:color w:val="${xmlEscape(options.color)}"/>` : "",
    options.size ? `<w:sz w:val="${options.size}"/>` : "",
    "<w:rtl/>",
  ].join("");

  return [
    "<w:p>",
    '<w:pPr><w:bidi/><w:jc w:val="right"/></w:pPr>',
    "<w:r>",
    `<w:rPr>${runProps}</w:rPr>`,
    `<w:t xml:space="preserve">${xmlEscape(text)}</w:t>`,
    "</w:r>",
    "</w:p>",
  ].join("");
}

function buildReviewSummaryXml(parsedLesson: ParsedLesson, issues: ReviewIssue[]): string {
  const pages = flattenPages(parsedLesson);
  const blockerCount = issues.filter((issue) => issue.severity === "blocker").length;
  const reviewCount = issues.filter((issue) => issue.severity === "review").length;
  const warningCount = issues.filter((issue) => issue.severity === "warning").length;
  const lines = [
    paragraph("דוח בדיקת Word אוטומטי", { bold: true, color: "1F4E79", size: 32 }),
    paragraph("המסמך המקורי נשמר. ההערות בצד המסמך הן הצעות תיקון לכותב לפני יצוא למודל."),
    paragraph(
      `סיכום: ${pages.length} עמודים, ${pages.reduce((sum, page) => sum + page.questions.length, 0)} שאלות, ${issues.length} נקודות בדיקה.`,
      { bold: true },
    ),
    paragraph(`חסימות: ${blockerCount} | לבדיקה: ${reviewCount} | אזהרות: ${warningCount}`),
  ];

  if (issues.length === 0) {
    lines.push(paragraph("לא נמצאו בעיות אוטומטיות. עדיין מומלץ לעבור על המסמך לפני פרסום.", { color: "2F7D32" }));
  } else {
    lines.push(paragraph("רשימת תיקונים מוצעת", { bold: true, color: "1F4E79", size: 26 }));
    for (const [index, issue] of issues.slice(0, 30).entries()) {
      const location = [
        issue.pageNumber ? `עמוד ${issue.pageNumber}` : "",
        issue.questionNumber ? `שאלה ${issue.questionNumber}` : "",
      ].filter(Boolean).join(" / ");
      lines.push(
        paragraph(
          `${index + 1}. ${location ? `${location} - ` : ""}${issue.title}: ${issue.suggestion}`,
          { color: issue.severity === "blocker" ? "A61B1B" : issue.severity === "warning" ? "8A5A00" : "3B4A68" },
        ),
      );
    }
  }

  lines.push(paragraph("---- סוף דוח QA - תחילת המסמך המקורי ----", { bold: true, color: "666666" }));
  return lines.join("");
}

function insertReviewSummary(documentXml: string, parsedLesson: ParsedLesson, issues: ReviewIssue[]): string {
  const summaryXml = buildReviewSummaryXml(parsedLesson, issues);
  return documentXml.replace(/<w:body\b[^>]*>/u, (match) => `${match}${summaryXml}`);
}

function extractParagraphText(paragraphXml: string): string {
  const textMatches = paragraphXml.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/gu);
  return normalizeText(Array.from(textMatches, (match) => xmlDecode(match[1] ?? "")).join(""));
}

function shouldMatchCandidate(paragraphText: string, candidate: string): boolean {
  const normalizedCandidate = normalizeText(candidate);
  if (normalizedCandidate.length < 2) {
    return false;
  }

  if (paragraphText.includes(normalizedCandidate)) {
    return true;
  }

  if (normalizedCandidate.length > 16 && paragraphText.includes(normalizedCandidate.slice(0, 16))) {
    return true;
  }

  return false;
}

function addCommentMarkupToParagraph(paragraphXml: string, commentId: number): string {
  const withStart = paragraphXml.replace(/(<w:p\b[^>]*>)/u, `$1<w:commentRangeStart w:id="${commentId}"/>`);
  return withStart.replace(
    /<\/w:p>$/u,
    `<w:commentRangeEnd w:id="${commentId}"/><w:r><w:commentReference w:id="${commentId}"/></w:r></w:p>`,
  );
}

function anchorComments(documentXml: string, comments: ReviewComment[]): { anchoredCount: number; xml: string } {
  const paragraphRegex = /<w:p\b[\s\S]*?<\/w:p>/gu;
  const paragraphs = Array.from(documentXml.matchAll(paragraphRegex), (match) => ({
    index: match.index ?? 0,
    xml: match[0],
    text: extractParagraphText(match[0]),
  }));

  const usedParagraphIndexes = new Set<number>();
  const replacements = new Map<number, string>();

  for (const comment of comments) {
    const paragraph = paragraphs.find((candidate, index) => {
      if (usedParagraphIndexes.has(index) || candidate.xml.includes("<w:commentRangeStart")) {
        return false;
      }
      return comment.issue.anchorTexts.some((anchorText) => shouldMatchCandidate(candidate.text, anchorText));
    });

    if (!paragraph) {
      continue;
    }

    const paragraphIndex = paragraphs.indexOf(paragraph);
    usedParagraphIndexes.add(paragraphIndex);
    replacements.set(paragraph.index, addCommentMarkupToParagraph(paragraph.xml, comment.id));
  }

  if (replacements.size === 0) {
    return { anchoredCount: 0, xml: documentXml };
  }

  let nextXml = "";
  let cursor = 0;
  for (const paragraph of paragraphs) {
    nextXml += documentXml.slice(cursor, paragraph.index);
    nextXml += replacements.get(paragraph.index) ?? paragraph.xml;
    cursor = paragraph.index + paragraph.xml.length;
  }
  nextXml += documentXml.slice(cursor);

  return { anchoredCount: replacements.size, xml: nextXml };
}

async function getExistingCommentsXml(zip: JSZip): Promise<string> {
  return (
    (await zip.file("word/comments.xml")?.async("text")) ??
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments xmlns:w="${WORD_NAMESPACE}"></w:comments>`
  );
}

function getNextCommentId(commentsXml: string): number {
  const ids = Array.from(commentsXml.matchAll(/w:id="(\d+)"/gu), (match) => Number(match[1]));
  return ids.length > 0 ? Math.max(...ids) + 1 : 0;
}

function appendComments(commentsXml: string, comments: ReviewComment[]): string {
  const now = new Date().toISOString();
  const rows = comments.map(
    (comment) =>
      `<w:comment w:id="${comment.id}" w:author="${xmlEscape(COMMENT_AUTHOR)}" w:date="${xmlEscape(now)}">${paragraph(comment.text)}</w:comment>`,
  );

  return commentsXml.replace(/<\/w:comments>\s*$/u, `${rows.join("")}</w:comments>`);
}

async function ensureCommentsRelationship(zip: JSZip): Promise<void> {
  const relsPath = "word/_rels/document.xml.rels";
  const existingRels = await zip.file(relsPath)?.async("text");
  const fallbackRels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
  const relsXml = existingRels ?? fallbackRels;

  if (relsXml.includes(COMMENTS_REL_TYPE)) {
    return;
  }

  const existingIds = Array.from(relsXml.matchAll(/Id="rId(\d+)"/gu), (match) => Number(match[1]));
  const nextId = existingIds.length > 0 ? Math.max(...existingIds) + 1 : 1;
  const commentsRel = `<Relationship Id="rId${nextId}" Type="${COMMENTS_REL_TYPE}" Target="comments.xml"/>`;
  zip.file(relsPath, relsXml.replace(/<\/Relationships>\s*$/u, `${commentsRel}</Relationships>`));
}

async function ensureCommentsContentType(zip: JSZip): Promise<void> {
  const contentTypesPath = "[Content_Types].xml";
  const contentTypesXml = await zip.file(contentTypesPath)?.async("text");
  if (!contentTypesXml || contentTypesXml.includes('/word/comments.xml')) {
    return;
  }

  const override = `<Override PartName="/word/comments.xml" ContentType="${COMMENTS_CONTENT_TYPE}"/>`;
  zip.file(contentTypesPath, contentTypesXml.replace(/<\/Types>\s*$/u, `${override}</Types>`));
}

function buildOutputFileName(fileName: string): string {
  const baseName = normalizeText(fileName)
    .replace(/\.[^.]+$/u, "")
    .replace(/[^\p{L}\p{N}._ -]+/gu, "-")
    .trim();
  return `${baseName || "word-lesson"}-codex-review.docx`;
}

export async function buildAnnotatedLessonDocx(
  input: Buffer,
  fileName: string,
): Promise<AnnotatedLessonDocxResult> {
  const [parsedLesson, zip] = await Promise.all([
    parseLessonDocx(input),
    JSZip.loadAsync(input),
  ]);
  const docEntry = zip.file("word/document.xml");
  if (!docEntry) {
    throw new Error("Invalid DOCX: missing word/document.xml.");
  }

  let documentXml = await docEntry.async("text");
  const issues = buildReviewIssues(parsedLesson);
  const commentsXml = await getExistingCommentsXml(zip);
  const firstCommentId = getNextCommentId(commentsXml);
  const comments = issues.slice(0, 40).map((issue, index) => ({
    id: firstCommentId + index,
    issue,
    text: buildCommentText(issue),
  }));
  const anchored = anchorComments(documentXml, comments);
  documentXml = insertReviewSummary(anchored.xml, parsedLesson, issues);

  zip.file("word/document.xml", documentXml);

  if (comments.length > 0) {
    zip.file("word/comments.xml", appendComments(commentsXml, comments));
    await ensureCommentsRelationship(zip);
    await ensureCommentsContentType(zip);
  }

  return {
    anchoredCommentCount: anchored.anchoredCount,
    buffer: await zip.generateAsync({ type: "nodebuffer" }),
    fileName: buildOutputFileName(fileName),
    issueCount: issues.length,
  };
}
