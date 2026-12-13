import JSZip from "jszip";
import { mergeAdjacentContentBlocks } from "./helpers";
import {
  contentPresentationTag,
  inferContentBlockPresentation,
  inferParsedLessonDesignProfile,
  type LessonDesignProfile,
} from "./contentPresentation";
import type { ParsedLesson, ParsedPage, ParsedQuestion, ParsedQuestionData, RunInfo } from "./types";

export interface ComparisonDocxResult {
  buffer: Buffer;
  fileName: string;
  issueCount: number;
  pageCount: number;
  questionCount: number;
}

const BODY_FONT = "Arial";
const CONTENT_WIDTH_DXA = 9360;
const CELL_WIDTH_DXA = 4680;

type ParagraphToken = {
  after: number;
  before: number;
  bold: boolean;
  color: string;
  highlight?: string;
  size: number;
};

const TOKENS = {
  body: { after: 100, before: 0, bold: false, color: "111827", size: 23 },
  meta: { after: 80, before: 0, bold: false, color: "475569", size: 21 },
  section: { after: 80, before: 180, bold: true, color: "0F4F97", size: 24 },
  small: { after: 70, before: 0, bold: false, color: "64748B", size: 20 },
  title: { after: 160, before: 0, bold: true, color: "0B2545", size: 34 },
  warning: { after: 80, before: 120, bold: true, color: "9A3412", highlight: "yellow", size: 22 },
} satisfies Record<string, ParagraphToken>;

function escapeXml(value: string | number | null | undefined): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function cleanText(value: string | null | undefined): string {
  return String(value ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function splitLines(value: string | null | undefined): string[] {
  return cleanText(value)
    .split(/\n+/u)
    .map((line) => line.trim())
    .filter(Boolean);
}

function runXml(text: string, token: ParagraphToken): string {
  const props = [
    `<w:rFonts w:ascii="${BODY_FONT}" w:hAnsi="${BODY_FONT}" w:cs="${BODY_FONT}"/>`,
    `<w:sz w:val="${token.size}"/>`,
    `<w:szCs w:val="${token.size}"/>`,
    `<w:color w:val="${token.color}"/>`,
    "<w:rtl/>",
    token.bold ? "<w:b/><w:bCs/>" : "",
    token.highlight ? `<w:highlight w:val="${token.highlight}"/>` : "",
  ].join("");

  return `<w:r><w:rPr>${props}</w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
}

function paragraphXml(
  text: string,
  token: ParagraphToken = TOKENS.body,
  options: { pageBreakBefore?: boolean } = {},
): string {
  const lines = splitLines(text);
  const contentLines = lines.length > 0 ? lines : [""];
  const content = contentLines
    .map((line, index) => `${index > 0 ? "<w:br/>" : ""}${runXml(line, token)}`)
    .join("");

  return `<w:p>
    <w:pPr>
      ${options.pageBreakBefore ? "<w:pageBreakBefore/>" : ""}
      <w:bidi/>
      <w:jc w:val="right"/>
      <w:spacing w:before="${token.before}" w:after="${token.after}" w:line="310" w:lineRule="auto"/>
    </w:pPr>
    ${content}
  </w:p>`;
}

function tableCellXml(paragraphs: string[], fill = "FFFFFF"): string {
  return `<w:tc>
    <w:tcPr>
      <w:tcW w:w="${CELL_WIDTH_DXA}" w:type="dxa"/>
      <w:shd w:fill="${fill}"/>
      <w:vAlign w:val="top"/>
      <w:tcMar>
        <w:top w:w="140" w:type="dxa"/>
        <w:bottom w:w="140" w:type="dxa"/>
        <w:start w:w="180" w:type="dxa"/>
        <w:end w:w="180" w:type="dxa"/>
      </w:tcMar>
    </w:tcPr>
    ${paragraphs.length > 0 ? paragraphs.join("\n") : paragraphXml("")}
  </w:tc>`;
}

function comparisonTableXml(sourceParts: string[], templateParts: string[]): string {
  return `<w:tbl>
    <w:tblPr>
      <w:tblW w:w="${CONTENT_WIDTH_DXA}" w:type="dxa"/>
      <w:tblLayout w:type="fixed"/>
      <w:bidiVisual/>
      <w:tblBorders>
        <w:top w:val="single" w:sz="6" w:space="0" w:color="D7DEE8"/>
        <w:left w:val="single" w:sz="6" w:space="0" w:color="D7DEE8"/>
        <w:bottom w:val="single" w:sz="6" w:space="0" w:color="D7DEE8"/>
        <w:right w:val="single" w:sz="6" w:space="0" w:color="D7DEE8"/>
        <w:insideH w:val="single" w:sz="4" w:space="0" w:color="D7DEE8"/>
        <w:insideV w:val="single" w:sz="4" w:space="0" w:color="D7DEE8"/>
      </w:tblBorders>
    </w:tblPr>
    <w:tblGrid><w:gridCol w:w="${CELL_WIDTH_DXA}"/><w:gridCol w:w="${CELL_WIDTH_DXA}"/></w:tblGrid>
    <w:tr>
      ${tableCellXml([paragraphXml("מה נקרא מהמסמך הישן", TOKENS.section)], "FFF7ED")}
      ${tableCellXml([paragraphXml("איך זה ייראה בתבנית החדשה", TOKENS.section)], "EFF6FF")}
    </w:tr>
    <w:tr>
      ${tableCellXml(sourceParts, "FFFBEB")}
      ${tableCellXml(templateParts, "F8FAFC")}
    </w:tr>
  </w:tbl>`;
}

function normalizeQuestionType(questionType: string | null | undefined): string {
  return cleanText(questionType).toLowerCase();
}

function questionTag(question: ParsedQuestion): string {
  const type = normalizeQuestionType(question.questionType);
  const activityKind = question.parsed.activityKind;

  if (activityKind === "wordCloud" || /ענן/.test(type)) return "[ענן מילים]";
  if (activityKind === "stickyNotes" || /פתק|לוח/.test(type)) return "[לוח פתקים]";
  if (activityKind === "forum" || /פורום/.test(type)) return "[פורום]";
  if (/סקר/.test(type)) return "[שאלת סקר]";
  if (/נכון|true|false/.test(type)) return "[נכון או לא נכון]";
  if ((question.parsed.missingWords ?? []).length > 0) return "[השלמת מילים חסרות]";
  if ((question.parsed.markedWords ?? []).length > 0) return "[סימון מילים]";
  if ((question.parsed.pairs ?? []).length > 0) return "[התאמה]";
  if ((question.parsed.items ?? []).length > 0) return "[סידור פריטים]";
  if ((question.parsed.options ?? []).length > 0) return "[רב ברירה]";
  if (/חד|רב|אמריק|ברירה|בחירה|choice|american/.test(type)) return "[רב ברירה]";
  if (/התאמ(?:ה|ת)|matching|match|צימוד/.test(type)) return "[התאמה]";
  if (/סדר|סידור|רצף|order|ordering|דירוג/.test(type)) return "[סידור פריטים]";
  if (/סימון|wordselect|word select/.test(type)) return "[סימון מילים]";
  if (/השלמ(?:ה|ת)|מילים חסרות|גרירה.*מילים|gap/.test(type)) return "[השלמת מילים חסרות]";
  if (/h5p|גרירה לתוך תמונה/.test(type)) return "[דורש בדיקה]";

  return "[שאלה פתוחה]";
}

function questionPrompt(question: ParsedQuestion): string {
  const prompt = cleanText(question.raw.promptHtml);
  if (prompt) {
    return prompt;
  }

  return cleanText(question.questionText) || `${question.questionNumber}. נוסח השאלה לא זוהה`;
}

function hasOptions(data: ParsedQuestionData): boolean {
  return Array.isArray(data.options) && data.options.length > 0;
}

function isNumberOnly(value: string | null | undefined): boolean {
  return /^\s*\d+\.?\s*$/u.test(value ?? "");
}

function collectTooltips(question: ParsedQuestion): Array<{ text: string; tooltip: string }> {
  const runs: RunInfo[] = question.raw.paragraphs?.flatMap((paragraph) => paragraph.runs) ?? [];
  const seen = new Set<string>();
  const tooltips: Array<{ text: string; tooltip: string }> = [];

  for (const run of runs) {
    const text = cleanText(run.text);
    const tooltip = cleanText(run.tooltip);
    const key = `${text}::${tooltip}`;
    if (!text || !tooltip || seen.has(key)) {
      continue;
    }

    seen.add(key);
    tooltips.push({ text, tooltip });
  }

  return tooltips;
}

function questionWarnings(question: ParsedQuestion): string[] {
  const warnings: string[] = [];
  const tag = questionTag(question);
  const type = cleanText(question.questionType);

  if (!cleanText(question.questionText) || isNumberOnly(question.questionText)) {
    warnings.push("נוסח השאלה לא זוהה במלואו. בדקו אם הוא נבלע בתוכן, בתשובה או בתא אחר במסמך.");
  }
  if (!type || type.includes("בחר פריט")) {
    warnings.push("סוג השאלה לא זוהה. כתבו סוג שאלה בתגית מרובעת ברורה.");
  }
  if (tag === "[רב ברירה]" && (question.parsed.options ?? []).length < 2) {
    warnings.push("שאלת בחירה צריכה לפחות שתי אפשרויות.");
  }
  if (tag === "[התאמה]" && (question.parsed.pairs ?? []).length === 0) {
    warnings.push("שאלת התאמה צריכה זוגות התאמה.");
  }
  if (tag === "[סידור פריטים]" && (question.parsed.items ?? []).length < 2) {
    warnings.push("שאלת סדר צריכה לפחות שני פריטים.");
  }
  if (tag === "[סימון מילים]" && (question.parsed.markedWords ?? []).length === 0) {
    warnings.push("שאלת סימון מילים צריכה מילים מסומנות.");
  }
  if (tag === "[השלמת מילים חסרות]" && (question.parsed.missingWords ?? []).length === 0) {
    warnings.push("שאלת השלמה צריכה מילים חסרות או בנק מילים.");
  }
  if (tag === "[דורש בדיקה]") {
    warnings.push("סוג הפעילות לא נתמך להמרה אוטומטית מלאה כרגע.");
  }

  return warnings;
}

function buildSourceQuestionParts(question: ParsedQuestion): string[] {
  const parts = [
    paragraphXml(`שאלה ${question.questionNumber}`, TOKENS.section),
    paragraphXml(questionPrompt(question)),
  ];

  const type = cleanText(question.questionType);
  if (type) {
    parts.push(paragraphXml(`סוג שזוהה: ${type}`, TOKENS.small));
  }

  if (question.sourceLink) {
    parts.push(paragraphXml(`קישור מקור: ${question.sourceLink}`, TOKENS.small));
  }

  return parts;
}

function buildTemplateQuestionParts(question: ParsedQuestion): { issueCount: number; parts: string[] } {
  const parts: string[] = [
    paragraphXml(questionTag(question), TOKENS.section),
    paragraphXml(`${question.questionNumber}. ${questionPrompt(question)}`),
  ];

  if (question.sourceLink) {
    parts.push(paragraphXml("[מקור]", TOKENS.section));
    parts.push(paragraphXml(question.sourceLink));
  }

  if (hasOptions(question.parsed)) {
    const correct = new Set(question.parsed.correctOptionIndexes ?? []);
    for (const [index, option] of (question.parsed.options ?? []).entries()) {
      const value = cleanText(option);
      parts.push(paragraphXml(correct.has(index) ? `==${value}==` : value));
    }
  }

  if ((question.parsed.pairs ?? []).length > 0) {
    parts.push(paragraphXml("זוגות התאמה:", TOKENS.small));
    for (const pair of question.parsed.pairs ?? []) {
      parts.push(paragraphXml(`${cleanText(pair.right)} | ${cleanText(pair.left)}`));
    }
  }

  if ((question.parsed.items ?? []).length > 0) {
    parts.push(paragraphXml("פריטים לסידור:", TOKENS.small));
    for (const item of question.parsed.items ?? []) {
      parts.push(paragraphXml(cleanText(item)));
    }
  }

  if ((question.parsed.markedWords ?? []).length > 0) {
    parts.push(paragraphXml(`מילים לסימון: ${(question.parsed.markedWords ?? []).map((word) => `==${cleanText(word)}==`).join(", ")}`));
  }

  if ((question.parsed.missingWords ?? []).length > 0) {
    parts.push(paragraphXml(`מילים חסרות: ${(question.parsed.missingWords ?? []).map((word) => `==${cleanText(word)}==`).join(", ")}`));
  }

  if ((question.parsed.missingWordDistractors ?? []).length > 0) {
    parts.push(paragraphXml(`מילות הסחה: ${(question.parsed.missingWordDistractors ?? []).map(cleanText).join(", ")}`));
  }

  const responseTemplate = cleanText(question.raw.responseTemplateHtml);
  if (responseTemplate) {
    parts.push(paragraphXml("[תבנית תשובה]", TOKENS.section));
    parts.push(paragraphXml(responseTemplate));
  }

  const teacherAnswer = cleanText(question.raw.teacherAnswerHtml);
  if (teacherAnswer) {
    parts.push(paragraphXml("[תשובה למורה]", TOKENS.section));
    parts.push(paragraphXml(teacherAnswer));
  }

  const tooltips = collectTooltips(question);
  if (tooltips.length > 0) {
    parts.push(paragraphXml("[הערות tooltip]", TOKENS.section));
    for (const tooltip of tooltips) {
      parts.push(paragraphXml(`${tooltip.text}: ${tooltip.tooltip}`));
    }
  }

  const warnings = questionWarnings(question);
  if (warnings.length > 0) {
    parts.push(paragraphXml("[דורש בדיקה]", TOKENS.warning));
    for (const warning of warnings) {
      parts.push(paragraphXml(`הצעת תיקון: ${warning}`, TOKENS.warning));
    }
  }

  return { issueCount: warnings.length, parts };
}

function buildPageParts(
  page: ParsedPage,
  designProfile: LessonDesignProfile,
): { issueCount: number; parts: string[] } {
  const pageTitle = cleanText(page.pageTitle) || `עמוד ${page.pageNumber}`;
  const sourceParts: string[] = [
    paragraphXml(`עמוד ${page.pageNumber}`, TOKENS.section),
    paragraphXml(pageTitle, TOKENS.body),
  ];
  const templateParts: string[] = [
    paragraphXml(`[עמוד ${page.pageNumber}]`, TOKENS.section),
    paragraphXml(`כותרת: ${pageTitle}`),
  ];
  let issueCount = 0;

  if (page.contentBlocks.length === 0) {
    sourceParts.push(paragraphXml("לא זוהה תוכן עמוד במסמך המקורי.", TOKENS.warning));
    templateParts.push(paragraphXml("[דורש בדיקה]", TOKENS.warning));
    templateParts.push(paragraphXml("בדקו אם תוכן העמוד נפל בקריאה או שצריך לחבר את השאלות לעמוד קודם.", TOKENS.warning));
    issueCount += 1;
  }

  const contentBlocks = mergeAdjacentContentBlocks(page.contentBlocks);
  for (const [blockIndex, block] of contentBlocks.entries()) {
    const text = cleanText(block.text);
    if (!text) {
      continue;
    }

    const presentation = inferContentBlockPresentation(
      page,
      contentBlocks,
      blockIndex,
      designProfile,
    );
    const tag = contentPresentationTag(presentation, designProfile);

    sourceParts.push(paragraphXml(`${tag} כפי שנקרא`, TOKENS.section));
    sourceParts.push(paragraphXml(text));
    templateParts.push(paragraphXml(tag, TOKENS.section));
    templateParts.push(paragraphXml(text));
  }

  if (page.questions.length === 0) {
    sourceParts.push(paragraphXml("אין שאלות בעמוד הזה.", TOKENS.small));
    templateParts.push(paragraphXml("אין שאלות בעמוד הזה.", TOKENS.small));
  }

  for (const question of page.questions) {
    sourceParts.push(...buildSourceQuestionParts(question));
    const templateQuestion = buildTemplateQuestionParts(question);
    issueCount += templateQuestion.issueCount;
    templateParts.push(...templateQuestion.parts);
  }

  return {
    issueCount,
    parts: [
      paragraphXml(`השוואת עמוד ${page.pageNumber}: ${pageTitle}`, TOKENS.section),
      comparisonTableXml(sourceParts, templateParts),
    ],
  };
}

function flattenPages(parsedLesson: ParsedLesson): ParsedPage[] {
  return parsedLesson.lessons?.flatMap((lesson) => lesson.pages) ?? parsedLesson.pages;
}

function buildDocumentXml(parsedLesson: ParsedLesson, sourceFileName: string): ComparisonDocxResult & { xml: string } {
  const pages = flattenPages(parsedLesson);
  const designProfile = inferParsedLessonDesignProfile(parsedLesson);
  const questionCount = pages.reduce((sum, page) => sum + page.questions.length, 0);
  const parts: string[] = [
    paragraphXml("מסמך עבודה להשוואה ותיקון", TOKENS.title),
    paragraphXml(`מקור: ${sourceFileName}`, TOKENS.meta),
    paragraphXml("מטרת המסמך: להשוות בין מה שנקרא מה-Word הישן לבין התבנית החדשה לפני יצוא ל-Moodle.", TOKENS.meta),
    paragraphXml("העמודה הימנית מציגה את התבנית החדשה. סימוני [דורש בדיקה] הם המקומות שכדאי לתקן לפני העלאה חוזרת.", TOKENS.meta),
    paragraphXml("להעלאה חוזרת למערכת מומלץ להשתמש בקובץ התבנית החדשה הנקי. מסמך זה מיועד לבקרה והשוואה.", TOKENS.warning),
  ];
  let issueCount = 0;

  if (pages.length === 0) {
    issueCount += 1;
    parts.push(paragraphXml("[דורש בדיקה]", TOKENS.warning));
    parts.push(paragraphXml("לא זוהו עמודים במסמך המקורי.", TOKENS.warning));
  }

  for (const [index, page] of pages.entries()) {
    const pageParts = buildPageParts(page, designProfile);
    issueCount += pageParts.issueCount;
    if (index > 0) {
      parts.push(paragraphXml("", TOKENS.body, { pageBreakBefore: true }));
    }
    parts.push(...pageParts.parts);
  }

  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${parts.join("\n")}
    <w:sectPr>
      <w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/>
      <w:pgMar w:top="900" w:right="900" w:bottom="900" w:left="900" w:header="708" w:footer="708" w:gutter="0"/>
      <w:bidi/>
    </w:sectPr>
  </w:body>
</w:document>`;

  return {
    buffer: Buffer.alloc(0),
    fileName: buildOutputFileName(sourceFileName),
    issueCount,
    pageCount: pages.length,
    questionCount,
    xml,
  };
}

function stylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="${BODY_FONT}" w:hAnsi="${BODY_FONT}" w:cs="${BODY_FONT}"/>
        <w:sz w:val="23"/>
        <w:szCs w:val="23"/>
        <w:rtl/>
        <w:lang w:val="he-IL" w:bidi="he-IL"/>
      </w:rPr>
    </w:rPrDefault>
    <w:pPrDefault>
      <w:pPr>
        <w:bidi/>
        <w:jc w:val="right"/>
        <w:spacing w:after="100" w:line="310" w:lineRule="auto"/>
      </w:pPr>
    </w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:qFormat/>
  </w:style>
</w:styles>`;
}

function buildOutputFileName(fileName: string): string {
  const stem = cleanText(fileName)
    .replace(/\.[^.]+$/u, "")
    .replace(/[^\p{L}\p{N}._ -]+/gu, "-")
    .trim();
  return `${stem || "word-lesson"}-word-compare.docx`;
}

export async function buildComparisonDocx(
  parsedLesson: ParsedLesson,
  sourceFileName: string,
): Promise<ComparisonDocxResult> {
  const zip = new JSZip();
  const document = buildDocumentXml(parsedLesson, sourceFileName);

  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdOfficeDoc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
  );
  zip.file("word/document.xml", document.xml);
  zip.file("word/styles.xml", stylesXml());

  return {
    buffer: await zip.generateAsync({ type: "nodebuffer" }),
    fileName: document.fileName,
    issueCount: document.issueCount,
    pageCount: document.pageCount,
    questionCount: document.questionCount,
  };
}
