import JSZip from "jszip";
import { mergeAdjacentContentBlocks } from "./helpers";
import {
  contentPresentationTag,
  inferContentBlockPresentation,
  inferParsedLessonDesignProfile,
} from "./contentPresentation";
import type {
  ContentTooltip,
  EmbeddedImageInfo,
  ParsedLesson,
  ParsedPage,
  ParsedQuestion,
  ParsedQuestionData,
  RunInfo,
} from "./types";

export interface NewTemplateDocxResult {
  buffer: Buffer;
  fileName: string;
  issueCount: number;
}

const BODY_FONT = "Arial";
const CONTENT_WIDTH_DXA = 9360;

type ParagraphToken = {
  after: number;
  before: number;
  bold: boolean;
  color: string;
  highlight?: string;
  size: number;
};

interface NewTemplateMediaEntry {
  relationshipId: string;
  target: string;
  extension: string;
  mimeType: string;
  buffer: Buffer;
  widthEmu: number;
  heightEmu: number;
  docPropertyId: number;
  name: string;
  altText: string;
}

interface NewTemplateMediaRegistry {
  entries: NewTemplateMediaEntry[];
  add(image: EmbeddedImageInfo): NewTemplateMediaEntry;
}

interface NewTemplateCommentEntry {
  id: number;
  text: string;
}

interface NewTemplateCommentRegistry {
  entries: NewTemplateCommentEntry[];
  add(text: string): NewTemplateCommentEntry;
}

const TOKENS = {
  // Body text stays semantically neutral. The parser treats colored text as
  // an authoring mark, so using a decorative body color would mark every
  // multiple-choice option as correct when the normalized file is reopened.
  body: { after: 120, before: 0, bold: false, color: "000000", size: 23 },
  correctAnswer: {
    after: 120,
    before: 0,
    bold: false,
    color: "000000",
    size: 23,
    highlight: "yellow",
  },
  tag: { after: 90, before: 220, bold: true, color: "0F4F97", size: 24 },
  warning: { after: 90, before: 160, bold: true, color: "9A3412", size: 23, highlight: "yellow" },
  meta: { after: 70, before: 0, bold: false, color: "374151", size: 22 },
  title: { after: 160, before: 0, bold: true, color: "0B2545", size: 34 },
} satisfies Record<string, ParagraphToken>;

function escapeXml(value: string | number | null | undefined): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function cleanText(value: string | null | undefined): string {
  const text = String(value ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, "\n")
    // Inline HTML often splits a sentence into many adjacent formatting
    // elements. Removing those tags with a space changes punctuation and
    // quoted text; the actual spaces already live in the text nodes.
    .replace(/<[^>]+>/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  // Prompt HTML can already contain escaped entities. Decode twice so an
  // entity such as &amp;quot; does not become visible text in the new DOCX.
  let decoded = text;
  for (let pass = 0; pass < 2; pass += 1) {
    decoded = decoded
        .replace(/&nbsp;|&#160;/gi, " ")
        .replace(/&quot;|&#34;/gi, '"')
        .replace(/&apos;|&#39;/gi, "'")
        .replace(/&lt;|&#60;/gi, "<")
        .replace(/&gt;|&#62;/gi, ">")
        .replace(/&#x([0-9a-f]+);/gi, (_match: string, code: string) =>
          String.fromCodePoint(Number.parseInt(code, 16)),
        )
        .replace(/&#(\d+);/g, (_match: string, code: string) =>
          String.fromCodePoint(Number.parseInt(code, 10)),
        )
        .replace(/&amp;/gi, "&");
  }
  return decoded;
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

function createCommentRegistry(): NewTemplateCommentRegistry {
  const entries: NewTemplateCommentEntry[] = [];
  return {
    entries,
    add(text) {
      const entry = { id: entries.length, text: cleanText(text) };
      entries.push(entry);
      return entry;
    },
  };
}

function commentedLineXml(
  line: string,
  token: ParagraphToken,
  tooltips: ContentTooltip[],
  comments: NewTemplateCommentRegistry | null,
): string {
  if (!comments || tooltips.length === 0 || !line) {
    return runXml(line, token);
  }

  const candidates = tooltips
    .map((tooltip) => ({
      text: cleanText(tooltip.text),
      tooltip: cleanText(tooltip.tooltip),
    }))
    .filter((tooltip) => tooltip.text && tooltip.tooltip)
    .sort((left, right) => right.text.length - left.text.length);
  const spans: Array<{ start: number; end: number; tooltip: string }> = [];
  for (const candidate of candidates) {
    let offset = 0;
    while (offset < line.length) {
      const start = line.indexOf(candidate.text, offset);
      if (start < 0) break;
      const end = start + candidate.text.length;
      if (!spans.some((span) => start < span.end && end > span.start)) {
        spans.push({ start, end, tooltip: candidate.tooltip });
        break;
      }
      offset = end;
    }
  }
  spans.sort((left, right) => left.start - right.start);
  if (spans.length === 0) {
    return runXml(line, token);
  }

  const parts: string[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start > cursor) {
      parts.push(runXml(line.slice(cursor, span.start), token));
    }
    const comment = comments.add(span.tooltip);
    parts.push(
      `<w:commentRangeStart w:id="${comment.id}"/>`,
      runXml(line.slice(span.start, span.end), token),
      `<w:commentRangeEnd w:id="${comment.id}"/>`,
      `<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="${comment.id}"/></w:r>`,
    );
    cursor = span.end;
  }
  if (cursor < line.length) {
    parts.push(runXml(line.slice(cursor), token));
  }
  return parts.join("");
}

function paragraphXml(
  text: string,
  token: ParagraphToken = TOKENS.body,
  tooltips: ContentTooltip[] = [],
  comments: NewTemplateCommentRegistry | null = null,
): string {
  const lines = splitLines(text);
  const contentLines = lines.length > 0 ? lines : [""];
  const content = contentLines
    .map(
      (line, index) =>
        `${index > 0 ? "<w:r><w:br/></w:r>" : ""}${commentedLineXml(line, token, tooltips, comments)}`,
    )
    .join("");

  return `<w:p>
    <w:pPr>
      <w:bidi/>
      <w:jc w:val="right"/>
      <w:spacing w:before="${token.before}" w:after="${token.after}" w:line="310" w:lineRule="auto"/>
    </w:pPr>
    ${content}
  </w:p>`;
}

function paragraphXmlWithMarkedWords(
  text: string,
  markedWords: string[],
  matchedWords: Set<string>,
  tooltips: ContentTooltip[] = [],
  comments: NewTemplateCommentRegistry | null = null,
): string {
  const candidates = markedWords
    .map(cleanText)
    .filter(Boolean)
    .sort((left, right) => right.length - left.length);
  const lines = splitLines(text);
  const contentLines = lines.length > 0 ? lines : [""];
  const content = contentLines.map((line, lineIndex) => {
    const spans: Array<{ start: number; end: number; value: string }> = [];
    for (const candidate of candidates) {
      let offset = 0;
      while (offset < line.length) {
        const start = line.indexOf(candidate, offset);
        if (start < 0) break;
        const end = start + candidate.length;
        if (!spans.some((span) => start < span.end && end > span.start)) {
          spans.push({ start, end, value: candidate });
        }
        offset = end;
      }
    }
    spans.sort((left, right) => left.start - right.start || right.end - left.end);

    const runs: string[] = [];
    let cursor = 0;
    for (const span of spans) {
      if (span.start < cursor) continue;
      if (span.start > cursor) {
        runs.push(commentedLineXml(line.slice(cursor, span.start), TOKENS.body, tooltips, comments));
      }
      runs.push(commentedLineXml(line.slice(span.start, span.end), TOKENS.correctAnswer, tooltips, comments));
      matchedWords.add(span.value);
      cursor = span.end;
    }
    if (cursor < line.length || runs.length === 0) {
      runs.push(commentedLineXml(line.slice(cursor), TOKENS.body, tooltips, comments));
    }
    return `${lineIndex > 0 ? "<w:r><w:br/></w:r>" : ""}${runs.join("")}`;
  }).join("");

  return `<w:p>
    <w:pPr>
      <w:bidi/>
      <w:jc w:val="right"/>
      <w:spacing w:before="${TOKENS.body.before}" w:after="${TOKENS.body.after}" w:line="310" w:lineRule="auto"/>
    </w:pPr>
    ${content}
  </w:p>`;
}

function imageExtension(image: EmbeddedImageInfo): string {
  const fileExtension = image.fileName.match(/\.([A-Za-z0-9]+)$/u)?.[1]?.toLowerCase();
  if (fileExtension && /^(?:png|jpe?g|gif|bmp|tiff?)$/u.test(fileExtension)) {
    return fileExtension === "jpg" ? "jpeg" : fileExtension;
  }

  const mimeExtension = image.mimeType.split("/")[1]?.toLowerCase();
  if (mimeExtension && /^(?:png|jpe?g|gif|bmp|tiff?)$/u.test(mimeExtension)) {
    return mimeExtension === "jpg" ? "jpeg" : mimeExtension;
  }

  return "png";
}

function imageMimeType(image: EmbeddedImageInfo, extension: string): string {
  if (/^image\//u.test(image.mimeType)) {
    return image.mimeType === "image/jpg" ? "image/jpeg" : image.mimeType;
  }
  return extension === "jpeg" ? "image/jpeg" : `image/${extension}`;
}

function readImagePixelSize(buffer: Buffer): { width: number; height: number } | null {
  if (
    buffer.length >= 24 &&
    buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  ) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }

  if (buffer.length >= 10 && buffer.subarray(0, 3).toString("ascii") === "GIF") {
    return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
  }

  if (buffer.length >= 26 && buffer.subarray(0, 2).toString("ascii") === "BM") {
    return {
      width: Math.abs(buffer.readInt32LE(18)),
      height: Math.abs(buffer.readInt32LE(22)),
    };
  }

  if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    const startOfFrameMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
    let offset = 2;
    while (offset + 8 < buffer.length) {
      if (buffer[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = buffer[offset + 1];
      if (startOfFrameMarkers.has(marker)) {
        return {
          width: buffer.readUInt16BE(offset + 7),
          height: buffer.readUInt16BE(offset + 5),
        };
      }
      if (marker === 0xd8 || marker === 0xd9) {
        offset += 2;
        continue;
      }
      const segmentLength = buffer.readUInt16BE(offset + 2);
      if (segmentLength < 2) {
        break;
      }
      offset += segmentLength + 2;
    }
  }

  return null;
}

function imageExtent(buffer: Buffer): { widthEmu: number; heightEmu: number } {
  const pixelSize = readImagePixelSize(buffer) ?? { width: 1200, height: 800 };
  const safeWidth = Math.max(1, pixelSize.width);
  const safeHeight = Math.max(1, pixelSize.height);
  const ratio = safeWidth / safeHeight;
  const maxWidthEmu = 5_850_000;
  const maxHeightEmu = 4_200_000;
  let widthEmu = maxWidthEmu;
  let heightEmu = Math.round(widthEmu / ratio);
  if (heightEmu > maxHeightEmu) {
    heightEmu = maxHeightEmu;
    widthEmu = Math.round(heightEmu * ratio);
  }
  return { widthEmu, heightEmu };
}

function createMediaRegistry(): NewTemplateMediaRegistry {
  const entries: NewTemplateMediaEntry[] = [];
  const bySourceImage = new Map<string, NewTemplateMediaEntry>();

  return {
    entries,
    add(image) {
      const key = `${image.relationshipId}:${image.fileName}:${image.base64.length}:${image.base64.slice(0, 32)}`;
      const existing = bySourceImage.get(key);
      if (existing) {
        return existing;
      }

      const extension = imageExtension(image);
      const buffer = Buffer.from(image.base64.replace(/^data:[^;]+;base64,/u, ""), "base64");
      const index = entries.length + 1;
      const extent = imageExtent(buffer);
      const entry: NewTemplateMediaEntry = {
        relationshipId: `rIdImage${index}`,
        target: `media/image-${index}.${extension}`,
        extension,
        mimeType: imageMimeType(image, extension),
        buffer,
        widthEmu: extent.widthEmu,
        heightEmu: extent.heightEmu,
        docPropertyId: 1000 + index,
        name: image.fileName || `image-${index}.${extension}`,
        altText: cleanText(image.altText) || "תמונה מתוך מסמך המקור",
      };
      entries.push(entry);
      bySourceImage.set(key, entry);
      return entry;
    },
  };
}

function imageParagraphXml(image: EmbeddedImageInfo, media: NewTemplateMediaRegistry): string {
  const entry = media.add(image);
  return `<w:p>
    <w:pPr><w:bidi/><w:jc w:val="center"/><w:spacing w:before="120" w:after="160"/></w:pPr>
    <w:r><w:drawing>
      <wp:inline distT="0" distB="0" distL="0" distR="0">
        <wp:extent cx="${entry.widthEmu}" cy="${entry.heightEmu}"/>
        <wp:docPr id="${entry.docPropertyId}" name="${escapeXml(entry.name)}" descr="${escapeXml(entry.altText)}"/>
        <wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>
        <a:graphic>
          <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
            <pic:pic>
              <pic:nvPicPr>
                <pic:cNvPr id="0" name="${escapeXml(entry.name)}" descr="${escapeXml(entry.altText)}"/>
                <pic:cNvPicPr/>
              </pic:nvPicPr>
              <pic:blipFill>
                <a:blip r:embed="${entry.relationshipId}"/>
                <a:stretch><a:fillRect/></a:stretch>
              </pic:blipFill>
              <pic:spPr>
                <a:xfrm><a:off x="0" y="0"/><a:ext cx="${entry.widthEmu}" cy="${entry.heightEmu}"/></a:xfrm>
                <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
              </pic:spPr>
            </pic:pic>
          </a:graphicData>
        </a:graphic>
      </wp:inline>
    </w:drawing></w:r>
  </w:p>`;
}

function tableCellXml(text: string, width: number, fill = "FFFFFF"): string {
  return `<w:tc>
    <w:tcPr>
      <w:tcW w:w="${width}" w:type="dxa"/>
      <w:shd w:fill="${fill}"/>
      <w:vAlign w:val="top"/>
      <w:tcMar>
        <w:top w:w="120" w:type="dxa"/>
        <w:bottom w:w="120" w:type="dxa"/>
        <w:start w:w="160" w:type="dxa"/>
        <w:end w:w="160" w:type="dxa"/>
      </w:tcMar>
    </w:tcPr>
    ${paragraphXml(text, TOKENS.body)}
  </w:tc>`;
}

function tableXml(rows: Array<[string, string]>): string {
  if (rows.length === 0) {
    return "";
  }

  return `<w:tbl>
    <w:tblPr>
      <w:tblW w:w="${CONTENT_WIDTH_DXA}" w:type="dxa"/>
      <w:tblLayout w:type="fixed"/>
      <w:tblBorders>
        <w:top w:val="single" w:sz="6" w:space="0" w:color="D7DEE8"/>
        <w:left w:val="single" w:sz="6" w:space="0" w:color="D7DEE8"/>
        <w:bottom w:val="single" w:sz="6" w:space="0" w:color="D7DEE8"/>
        <w:right w:val="single" w:sz="6" w:space="0" w:color="D7DEE8"/>
        <w:insideH w:val="single" w:sz="4" w:space="0" w:color="D7DEE8"/>
        <w:insideV w:val="single" w:sz="4" w:space="0" w:color="D7DEE8"/>
      </w:tblBorders>
    </w:tblPr>
    <w:tblGrid><w:gridCol w:w="4680"/><w:gridCol w:w="4680"/></w:tblGrid>
    ${rows
      .map(
        ([right, left]) =>
          `<w:tr>${tableCellXml(right, 4680)}${tableCellXml(left, 4680)}</w:tr>`,
      )
      .join("")}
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
  if (/הקלטה|audio\s*record|recording/.test(type)) return "[הקלטה]";
  if (/נכון|true|false/.test(type)) return "[נכון או לא נכון]";
  if (/טבלה\s*פתוחה/.test(type)) return "[טבלה פתוחה]";
  if (/שאלת\s*בגרות/.test(type)) return "[שאלת בגרות]";
  if (/השלמה\s*עם\s*תרמילון/.test(type)) return "[השלמה עם תרמילון]";
  if (/השלמ(?:ה|ת)|מילים חסרות|גרירה.*מילים|gap/.test(type)) {
    return "[השלמת מילים חסרות]";
  }
  if (/סימון|wordselect|word select/.test(type)) return "[סימון מילים]";
  if (/התאמ(?:ה|ת)|matching|match|צימוד/.test(type)) return "[התאמה]";
  if (/^מיון$/u.test(type)) return "[מיון]";
  if (/סדר|סידור|רצף|order|ordering|דירוג/.test(type)) return "[סידור פריטים]";
  if (/חד|single/.test(type)) return "[חד ברירה]";
  if (/רב|אמריק|ברירה|בחירה|choice|american/.test(type)) return "[רב ברירה]";
  if (/h5p|גרירה לתוך תמונה/.test(type)) return "[דורש בדיקה]";

  if ((question.parsed.missingWords ?? []).length > 0) return "[השלמת מילים חסרות]";
  if ((question.parsed.markedWords ?? []).length > 0) return "[סימון מילים]";
  if ((question.parsed.pairs ?? []).length > 0) return "[התאמה]";
  if ((question.parsed.items ?? []).length > 0) return "[סידור פריטים]";
  if ((question.parsed.options ?? []).length > 0) {
    return (question.parsed.correctOptionIndexes ?? []).length <= 1
      ? "[חד ברירה]"
      : "[רב ברירה]";
  }

  return "[שאלה פתוחה]";
}

function questionPrompt(question: ParsedQuestion): string {
  const prompt = cleanText(question.raw.promptHtml);
  if (prompt) {
    return prompt;
  }

  return cleanText(question.questionText) || `${question.questionNumber}. נוסח השאלה לא זוהה`;
}

function isNumberOnly(value: string | null | undefined): boolean {
  return /^\s*\d+\.?\s*$/u.test(value ?? "");
}

function hasOptions(data: ParsedQuestionData): boolean {
  return Array.isArray(data.options) && data.options.length > 0;
}

function questionIssues(question: ParsedQuestion): string[] {
  const issues: string[] = [];
  const tag = questionTag(question);
  const type = cleanText(question.questionType);

  if (!cleanText(question.questionText) || isNumberOnly(question.questionText)) {
    issues.push("נוסח השאלה לא זוהה במלואו. בדקו אם הטקסט נבלע בתוכן או בתבנית תשובה.");
  }
  if (!type || type.includes("בחר פריט")) {
    issues.push("סוג השאלה לא זוהה. החליפו את התגית לסוג שאלה נתמך.");
  }
  if (tag === "[רב ברירה]" && (question.parsed.options ?? []).length < 2) {
    issues.push("שאלת בחירה צריכה לפחות שתי אפשרויות.");
  }
  if (tag === "[התאמה]" && (question.parsed.pairs ?? []).length === 0) {
    issues.push("שאלת התאמה צריכה זוגות התאמה בטבלה או ברשימה.");
  }
  if (tag === "[סידור פריטים]" && (question.parsed.items ?? []).length < 2) {
    issues.push("שאלת סדר צריכה לפחות שני פריטים.");
  }
  if (tag === "[סימון מילים]" && (question.parsed.markedWords ?? []).length === 0) {
    issues.push("שאלת סימון מילים צריכה מילים מסומנות.");
  }
  if (tag === "[השלמת מילים חסרות]" && (question.parsed.missingWords ?? []).length === 0) {
    issues.push("שאלת השלמה צריכה מילים חסרות או תרמילון.");
  }
  if (tag === "[דורש בדיקה]") {
    issues.push("סוג הפעילות לא נתמך כרגע להמרה אוטומטית מלאה.");
  }

  return issues;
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

function buildQuestionParts(
  question: ParsedQuestion,
  media: NewTemplateMediaRegistry,
  comments: NewTemplateCommentRegistry,
): { issueCount: number; parts: string[] } {
  const tag = questionTag(question);
  const parts: string[] = [paragraphXml(tag, TOKENS.tag)];
  let issueCount = 0;
  const tooltips = collectTooltips(question);
  const markedWords = (question.parsed.markedWords ?? []).map(cleanText).filter(Boolean);
  const preservesWordSelectBody = tag === "[סימון מילים]"
    && markedWords.length > 0
    && (question.raw.paragraphs?.length ?? 0) > 0;
  const matchedWords = new Set<string>();

  if (preservesWordSelectBody) {
    for (const paragraph of question.raw.paragraphs ?? []) {
      const text = cleanText(paragraph.text);
      if (text) {
        parts.push(paragraphXmlWithMarkedWords(text, markedWords, matchedWords, tooltips, comments));
      }
    }
  } else {
    parts.push(paragraphXml(questionPrompt(question), TOKENS.body, tooltips, comments));
  }

  for (const image of question.raw.embeddedImages ?? []) {
    parts.push(imageParagraphXml(image, media));
  }

  if (question.sourceLink && !questionPrompt(question).includes(question.sourceLink)) {
    // Keep a question-level source inside the question section. A standalone
    // [מקור] tag starts a content section and would prematurely close it.
    parts.push(paragraphXml(`מקור: ${question.sourceLink}`));
  }

  if (hasOptions(question.parsed)) {
    const correct = new Set(question.parsed.correctOptionIndexes ?? []);
    for (const [index, option] of (question.parsed.options ?? []).entries()) {
      const value = cleanText(option);
      parts.push(
        paragraphXml(
          `${index + 1}. ${value}`,
          correct.has(index) ? TOKENS.correctAnswer : TOKENS.body,
          tooltips,
          comments,
        ),
      );
    }
  }

  if ((question.parsed.pairs ?? []).length > 0) {
    if (/נכון|true|false/.test(normalizeQuestionType(question.questionType))) {
      for (const pair of question.parsed.pairs ?? []) {
        parts.push(paragraphXml(`${cleanText(pair.right)}: ${cleanText(pair.left)}`));
      }
    } else {
      parts.push(tableXml((question.parsed.pairs ?? []).map((pair) => [pair.right, pair.left])));
    }
  }

  for (const item of question.parsed.items ?? []) {
    parts.push(paragraphXml(cleanText(item)));
  }

  if (markedWords.length > 0) {
    parts.push(paragraphXml(`מילים לסימון: ${markedWords.map((word) => `==${word}==`).join(", ")}`));
  }

  if ((question.parsed.missingWords ?? []).length > 0) {
    parts.push(paragraphXml(`מילים חסרות: ${(question.parsed.missingWords ?? []).map((word) => `==${cleanText(word)}==`).join(", ")}`));
  }

  if ((question.parsed.missingWordDistractors ?? []).length > 0) {
    parts.push(paragraphXml(`מילות הסחה: ${(question.parsed.missingWordDistractors ?? []).map(cleanText).join(", ")}`));
  }

  const responseTemplate = cleanText(question.raw.responseTemplateHtml);
  if (responseTemplate) {
    parts.push(paragraphXml("[תבנית תשובה]", TOKENS.tag));
    parts.push(paragraphXml(responseTemplate));
  }

  const teacherAnswer = cleanText(question.raw.teacherAnswerHtml);
  if (teacherAnswer) {
    parts.push(paragraphXml("[תשובה למורה]", TOKENS.tag));
    parts.push(paragraphXml(teacherAnswer));
  }

  const issues = questionIssues(question);
  if (issues.length > 0) {
    issueCount += issues.length;
    parts.push(paragraphXml("[דורש בדיקה]", TOKENS.warning));
    for (const issue of issues) {
      parts.push(paragraphXml(issue, TOKENS.warning));
    }
  }

  return { issueCount, parts };
}

function flattenPages(parsedLesson: ParsedLesson): ParsedPage[] {
  return parsedLesson.lessons?.flatMap((lesson) => lesson.pages) ?? parsedLesson.pages;
}

function buildDocumentXml(
  parsedLesson: ParsedLesson,
  sourceFileName: string,
  media: NewTemplateMediaRegistry,
  comments: NewTemplateCommentRegistry,
): { issueCount: number; xml: string } {
  const parts: string[] = [];
  let issueCount = 0;
  const meta = parsedLesson.meta;
  const pages = flattenPages(parsedLesson);
  const designProfile = inferParsedLessonDesignProfile(parsedLesson);

  parts.push(paragraphXml("מסמך מומר לתבנית החדשה", TOKENS.title));
  parts.push(paragraphXml(`מקור: ${sourceFileName}`, TOKENS.meta));
  if (meta.unitName) parts.push(paragraphXml(`שם היחידה: ${meta.unitName}`, TOKENS.meta));
  if (meta.lessonName) parts.push(paragraphXml(`שם השיעור: ${meta.lessonName}`, TOKENS.meta));
  if (meta.lessonNumber) parts.push(paragraphXml(`מספר שיעור: ${meta.lessonNumber}`, TOKENS.meta));
  if (meta.lessonType) parts.push(paragraphXml(`סוג שיעור: ${meta.lessonType}`, TOKENS.meta));
  if (meta.description) parts.push(paragraphXml(`מה נלמד: ${meta.description}`, TOKENS.meta));
  if (meta.mishnaReference) {
    parts.push(paragraphXml(`משניות נלמדות: ${meta.mishnaReference}`, TOKENS.meta));
  }

  if (pages.length === 0) {
    issueCount += 1;
    parts.push(paragraphXml("[דורש בדיקה]", TOKENS.warning));
    parts.push(paragraphXml("לא זוהו עמודים במסמך המקורי.", TOKENS.warning));
  }

  for (const page of pages) {
    parts.push(paragraphXml(`[עמוד ${page.pageNumber}]`, TOKENS.tag));
    if (page.pageTitle) {
      parts.push(paragraphXml(`כותרת: ${page.pageTitle}`));
    }

    if (page.contentBlocks.length === 0 && page.questions.length > 0) {
      issueCount += 1;
      parts.push(paragraphXml("[דורש בדיקה]", TOKENS.warning));
      parts.push(paragraphXml("בעמוד הזה זוהו שאלות ללא תוכן מקדים. בדקו אם צריך לחבר אותן לעמוד הקודם או להוסיף תוכן.", TOKENS.warning));
    }

    const contentBlocks = mergeAdjacentContentBlocks(page.contentBlocks);
    for (const [blockIndex, block] of contentBlocks.entries()) {
      const text = cleanText(block.text);
      const images = block.embeddedImages ?? [];
      if (!text && images.length === 0) {
        continue;
      }

      const presentation = inferContentBlockPresentation(
        page,
        contentBlocks,
        blockIndex,
        designProfile,
      );
      parts.push(paragraphXml(contentPresentationTag(presentation, designProfile), TOKENS.tag));
      if (text) {
        parts.push(paragraphXml(text, TOKENS.body, block.tooltips ?? [], comments));
      }
      for (const image of images) {
        parts.push(imageParagraphXml(image, media));
      }
    }

    for (const question of page.questions) {
      const questionParts = buildQuestionParts(question, media, comments);
      issueCount += questionParts.issueCount;
      parts.push(...questionParts.parts);
    }

    if (page.contentBlocks.length === 0 && page.questions.length === 0) {
      issueCount += 1;
      parts.push(paragraphXml("[דורש בדיקה]", TOKENS.warning));
      parts.push(paragraphXml("העמוד ריק אחרי הקריאה האוטומטית. בדקו אם תוכן נאבד או אם צריך למחוק את העמוד.", TOKENS.warning));
    }
  }

  return {
    issueCount,
    xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document
  xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
    ${parts.join("\n")}
    <w:sectPr>
      <w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="1260" w:right="1260" w:bottom="1260" w:left="1260" w:header="708" w:footer="708" w:gutter="0"/>
      <w:bidi/>
    </w:sectPr>
  </w:body>
</w:document>`,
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
        <w:spacing w:after="120" w:line="310" w:lineRule="auto"/>
      </w:pPr>
    </w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:qFormat/>
  </w:style>
</w:styles>`;
}

function commentsXml(entries: NewTemplateCommentEntry[]): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
${entries
  .map(
    (entry) =>
      `  <w:comment w:id="${entry.id}" w:author="מערכת ההמרה"><w:p><w:pPr><w:bidi/><w:jc w:val="right"/></w:pPr>${runXml(entry.text, TOKENS.body)}</w:p></w:comment>`,
  )
  .join("\n")}
</w:comments>`;
}

function buildOutputFileName(fileName: string): string {
  const stem = cleanText(fileName)
    .replace(/\.[^.]+$/u, "")
    .replace(/[^\p{L}\p{N}._ -]+/gu, "-")
    .trim();
  return `${stem || "word-lesson"}-new-template.docx`;
}

export async function buildNewTemplateDocx(
  parsedLesson: ParsedLesson,
  sourceFileName: string,
): Promise<NewTemplateDocxResult> {
  const zip = new JSZip();
  const media = createMediaRegistry();
  const comments = createCommentRegistry();
  const document = buildDocumentXml(parsedLesson, sourceFileName, media, comments);
  const imageContentTypes = [
    ...new Map(
      media.entries.map((entry) => [entry.extension, entry.mimeType] as const),
    ).entries(),
  ]
    .map(
      ([extension, mimeType]) =>
        `  <Default Extension="${escapeXml(extension)}" ContentType="${escapeXml(mimeType)}"/>`,
    )
    .join("\n");
  const imageRelationships = media.entries
    .map(
      (entry) =>
        `  <Relationship Id="${entry.relationshipId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${escapeXml(entry.target)}"/>`,
    )
    .join("\n");

  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
${imageContentTypes}
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
${comments.entries.length > 0 ? '  <Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>' : ""}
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
${comments.entries.length > 0 ? '  <Relationship Id="rIdComments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>' : ""}
${imageRelationships}
</Relationships>`,
  );
  zip.file("word/document.xml", document.xml);
  zip.file("word/styles.xml", stylesXml());
  if (comments.entries.length > 0) {
    zip.file("word/comments.xml", commentsXml(comments.entries));
  }
  for (const entry of media.entries) {
    zip.file(`word/${entry.target}`, entry.buffer);
  }

  return {
    buffer: await zip.generateAsync({ type: "nodebuffer" }),
    fileName: buildOutputFileName(sourceFileName),
    issueCount: document.issueCount,
  };
}
