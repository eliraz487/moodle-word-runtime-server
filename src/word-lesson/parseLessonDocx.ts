import { promises as fs } from "node:fs";
import JSZip from "jszip";
import { DOMParser } from "@xmldom/xmldom";
import {
  ContentBlock,
  ContentBlockKind,
  ContentBlockPresentation,
  EmbeddedImageInfo,
  LessonMeta,
  ParsedLesson,
  ParsedLessonFile,
  ParsedPage,
  ParsedQuestion,
  ParagraphInfo,
  RowInfo,
  RunInfo,
  RunStyle,
  TableInfo,
  CellInfo,
} from "./types";
import { annotateParsedLessonContentPresentations } from "./contentPresentation";
import { isLegacyHalachaDocument, normalizeHalachaDocumentMarkers, normalizeHalachaQuestions } from "./halachaReading";

const PAGE_REGEX = /(?:^|\s)עמוד\s+(\d+)(?=\s|$|[.:：\-–—])/u;
const URL_START_PATTERN = /https?:\/\//gi;
const URL_SAFE_CHAR_PATTERN = /[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]/;
const URL_IGNORABLE_INLINE_PATTERN = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;

type UrlSpan = {
  start: number;
  end: number;
  url: string;
};

interface ReadDocumentPartsResult {
  documentXml: string;
  hyperlinkTargets: Map<string, string>;
  commentTexts: Map<string, string>;
  embeddedImageTargets: Map<string, EmbeddedImageInfo>;
}

type MetaKey = keyof LessonMeta;

interface WorkingQuestion {
  questionNumber: number;
  questionType: string | null;
  sourceLink: string | null;
  paragraphs: ParagraphInfo[];
  promptPreamble: ParagraphInfo[];
  groupsQuestionLikeContinuations: boolean;
  nestedTables: TableInfo[];
  tableIndex: number;
  rowIndex: number;
  rawCellsText: string[];
  promptHtml: string | null;
  responseTemplateHtml: string | null;
  teacherAnswerHtml: string | null;
  embeddedImages: EmbeddedImageInfo[];
}

interface PageTableParseResult {
  pageTitle: string | null;
  contentBlocks: ContentBlock[];
  questions: ParsedQuestion[];
}

interface LessonBuilder {
  meta: LessonMeta;
  pages: ParsedPage[];
}

type ColorTemplateSection =
  | {
      kind: "content";
      contentKind?: ContentBlockKind;
      presentation?: ContentBlockPresentation;
      renderWhenEmpty?: boolean;
    }
  | { kind: "ignore" }
  | { kind: "question"; questionType: string };

type QuestionSupplementField = "responseTemplateHtml" | "teacherAnswerHtml";

type BracketTemplateSection =
  | ColorTemplateSection
  | { kind: "questionSupplement"; field: QuestionSupplementField };

type ActivityQuestionKind = NonNullable<ParsedQuestion["parsed"]["activityKind"]>;

const META_LABELS: Array<{ key: MetaKey; regex: RegExp }> = [
  {
    key: "unitName",
    regex: /שם\s*(?:היחידה|ה?יצירה)|^נושא(?:\s*[:：]|$)/,
  },
  { key: "cluster", regex: /מקבץ/ },
  { key: "pair", regex: /צמד/ },
  { key: "lessonNumber", regex: /מס(?:פר|׳)?\s*שיעור/ },
  { key: "lessonName", regex: /שם\s*השיעור|שם\s*שיעור/ },
  { key: "lessonType", regex: /סוג\s*השיעור|סוג\s*שיעור/ },
  {
    key: "description",
    regex: /^מה\s+נלמד(?:\s+היום)?(?:\s*[:：]|$)/,
  },
  {
    key: "mishnaReference",
    regex: /^(?:משנ(?:ה|יות)|מקור)\s*(?:ה?נלמד(?:ות|ת)?(?:\s*בשיעור)?|לשיעור|בשיעור)/,
  },
];

const QUESTION_TYPE_PLACEHOLDER = /בחר\s*פריט\.?/;
const COLOR_TEMPLATE_PAGE_MARKER_REGEX =
  /^(?:מקטע(?:\s|$)|עמוד(?:\s+חדש|\s*\d+)\s*$)/u;
const COLOR_TEMPLATE_BLUE = "0000ff";
const COLOR_TEMPLATE_YELLOW = "yellow";
const COLOR_TEMPLATE_MAGENTA = "magenta";
const COLOR_TEMPLATE_CYAN = "cyan";
const FREEFORM_HEADING_HIGHLIGHT = "green";
const FREEFORM_ANSWER_COLORS = new Set(["980000", "990000", "c00000", "ff0000", "8b0000", "a61c00"]);
const FREEFORM_TEACHER_ANSWER_COLORS = new Set([
  "0000ff",
  "000099",
  "1c4587",
  "2e75b6",
  "4472c4",
]);
const TRUE_FALSE_PAIR_LINE_REGEX = /^(.*?)(?:[\s.:;\-–—]+)(לא\s*נכון|נכון)\s*$/u;

export async function parseLessonDocx(input: string | Buffer): Promise<ParsedLesson> {
  const buffer = await readInput(input);
  const { documentXml, hyperlinkTargets, commentTexts, embeddedImageTargets } =
    await readDocumentParts(buffer);
  const xmlDocument = parseXml(documentXml);
  const legacyHalacha = isLegacyHalachaDocument(xmlDocument);
  if (legacyHalacha) normalizeHalachaDocumentMarkers(xmlDocument);
  const body = getBodyElement(xmlDocument);
  const tables = extractTables(
    xmlDocument,
    hyperlinkTargets,
    commentTexts,
    embeddedImageTargets,
  );

  if (shouldParseBracketTemplate(body, hyperlinkTargets, commentTexts)) {
    const parsed = annotateParsedLessonContentPresentations({
      meta: extractMeta(tables, body),
      pages: extractBracketTemplatePages(
        body,
        hyperlinkTargets,
        commentTexts,
        embeddedImageTargets,
      ),
      sourceFormat: "bracket",
    });
    if (legacyHalacha) normalizeHalachaQuestions(parsed);
    return parsed;
  }

  if (
    looksLikeColorCodedTemplateXml(documentXml) ||
    shouldParseColorCodedTemplate(body, hyperlinkTargets, commentTexts)
  ) {
    const pages = removeColorCodedIntroSegment(
      extractColorCodedTemplatePages(
        body,
        hyperlinkTargets,
        commentTexts,
        embeddedImageTargets,
      ),
    );
    return annotateParsedLessonContentPresentations({
      meta: createEmptyMeta(),
      pages,
      sourceFormat: "color-coded",
    });
  }

  if (shouldParseFreeformMarkedTemplate(body, hyperlinkTargets, commentTexts)) {
    const pages = attachLegacyQuestionResources(
      extractFreeformMarkedPages(
        body,
        hyperlinkTargets,
        commentTexts,
        embeddedImageTargets,
      ),
    );
    return annotateParsedLessonContentPresentations({
      meta: extractMeta(tables, body),
      pages,
      sourceFormat: "freeform",
    });
  }

  const lessons = extractLessons(
    body,
    tables,
    hyperlinkTargets,
    commentTexts,
    embeddedImageTargets,
  );
  const pages =
    lessons.length > 0
      ? lessons.flatMap((lesson) => lesson.pages)
      : extractPages(
          body,
          tables,
          hyperlinkTargets,
          commentTexts,
          embeddedImageTargets,
        );
  const legacyMeta = extractMeta(tables, body);
  const meta = deriveDocumentMeta(lessons, legacyMeta);

  return annotateParsedLessonContentPresentations(
    lessons.length > 0 ? { meta, pages, lessons } : { meta, pages },
  );
}

async function readInput(input: string | Buffer): Promise<Buffer> {
  if (Buffer.isBuffer(input)) {
    return input;
  }

  try {
    return await fs.readFile(input);
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err.code === "ENOENT") {
      throw new Error(`DOCX file not found: ${input}`);
    }
    throw new Error(`Cannot read DOCX file: ${input}`);
  }
}

async function readDocumentParts(buffer: Buffer): Promise<ReadDocumentPartsResult> {
  let zip: JSZip;

  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new Error("Invalid DOCX: failed to open ZIP container.");
  }

  const docEntry = zip.file("word/document.xml");
  if (!docEntry) {
    throw new Error("Invalid DOCX: missing word/document.xml.");
  }

  const [documentXml, hyperlinkTargets, commentTexts, embeddedImageTargets] = await Promise.all([
    docEntry.async("string"),
    readHyperlinkTargets(zip),
    readCommentTexts(zip),
    readEmbeddedImageTargets(zip),
  ]);

  return { documentXml, hyperlinkTargets, commentTexts, embeddedImageTargets };
}

function imageMimeType(fileName: string): string | null {
  const extension = fileName.toLowerCase().match(/\.([a-z0-9]+)$/u)?.[1] ?? "";
  const mimeTypes: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    bmp: "image/bmp",
    svg: "image/svg+xml",
  };
  return mimeTypes[extension] ?? null;
}

async function readEmbeddedImageTargets(zip: JSZip): Promise<Map<string, EmbeddedImageInfo>> {
  const relEntry = zip.file("word/_rels/document.xml.rels");
  if (!relEntry) {
    return new Map();
  }

  const relDocument = parseXml(await relEntry.async("string"));
  const images = new Map<string, EmbeddedImageInfo>();
  for (const relationship of Array.from(relDocument.getElementsByTagName("Relationship"))) {
    const id = (relationship.getAttribute("Id") ?? "").trim();
    const type = (relationship.getAttribute("Type") ?? "").trim();
    const target = (relationship.getAttribute("Target") ?? "").trim().replace(/\\/gu, "/");
    if (!id || !target || !/\/image$/iu.test(type)) {
      continue;
    }

    const zipPath = target.startsWith("/")
      ? target.replace(/^\/+/, "")
      : `word/${target}`.replace(/\/\.\//gu, "/");
    const entry = zip.file(zipPath);
    const fileName = target.split("/").filter(Boolean).at(-1) ?? `image-${id}`;
    const mimeType = imageMimeType(fileName);
    if (!entry || !mimeType) {
      continue;
    }

    images.set(id, {
      relationshipId: id,
      fileName,
      mimeType,
      base64: await entry.async("base64"),
    });
  }
  return images;
}

function parseXml(xmlText: string): Document {
  const parseErrors: string[] = [];
  const document = new DOMParser({
    errorHandler: {
      warning: () => {},
      error: (message) => {
        parseErrors.push(message);
      },
      fatalError: (message) => {
        parseErrors.push(message);
      },
    },
  }).parseFromString(xmlText, "application/xml");
  const parserErrors = document.getElementsByTagName("parsererror");

  if (parserErrors.length > 0 || parseErrors.length > 0) {
    throw new Error("Invalid XML in word/document.xml.");
  }

  return document;
}

async function readHyperlinkTargets(zip: JSZip): Promise<Map<string, string>> {
  const relEntry = zip.file("word/_rels/document.xml.rels");
  if (!relEntry) {
    return new Map();
  }

  const relDocument = parseXml(await relEntry.async("string"));
  const hyperlinkTargets = new Map<string, string>();
  const relationships = Array.from(relDocument.getElementsByTagName("Relationship"));

  for (const relationship of relationships) {
    const id = (relationship.getAttribute("Id") ?? "").trim();
    const target = normalizeHyperlinkTarget(relationship.getAttribute("Target"));
    if (!id || !target) {
      continue;
    }
    hyperlinkTargets.set(id, target);
  }

  return hyperlinkTargets;
}

async function readCommentTexts(zip: JSZip): Promise<Map<string, string>> {
  const commentsEntry = zip.file("word/comments.xml");
  if (!commentsEntry) {
    return new Map();
  }

  const commentsDocument = parseXml(await commentsEntry.async("string"));
  const commentTexts = new Map<string, string>();
  const commentElements = [
    ...Array.from(commentsDocument.getElementsByTagName("w:comment")),
    ...Array.from(commentsDocument.getElementsByTagName("comment")),
  ];

  for (const comment of commentElements) {
    const id = (comment.getAttribute("w:id") ?? comment.getAttribute("id") ?? "").trim();
    if (!id) {
      continue;
    }

    const text = normalizeWhitespace(collectTextFromElement(comment));
    if (text) {
      commentTexts.set(id, text);
    }
  }

  return commentTexts;
}

function getBodyElement(document: Document): Element {
  const body =
    document.getElementsByTagName("w:body")[0] ?? document.getElementsByTagName("body")[0];

  if (!body) {
    throw new Error("Invalid DOCX structure: word/document.xml has no body.");
  }

  return body;
}

function getDirectChildElements(node: Element): Element[] {
  const result: Element[] = [];

  for (let i = 0; i < node.childNodes.length; i += 1) {
    const child = node.childNodes.item(i);
    if (child && child.nodeType === 1) {
      result.push(child as Element);
    }
  }

  return result;
}

function isWordTag(element: Element, localName: string): boolean {
  return element.tagName === `w:${localName}` || element.localName === localName;
}

function getBodyBlockElements(body: Element): Element[] {
  const blocks: Element[] = [];
  const transparentWrapperNames = new Set([
    "sdt",
    "sdtContent",
    "customXml",
    "smartTag",
    "ins",
    "moveTo",
  ]);

  const visit = (element: Element): void => {
    if (isWordTag(element, "p") || isWordTag(element, "tbl")) {
      blocks.push(element);
      return;
    }

    const localName = element.localName || element.tagName.replace(/^w:/, "");
    if (!transparentWrapperNames.has(localName)) {
      return;
    }

    for (const child of getDirectChildElements(element)) {
      visit(child);
    }
  };

  for (const child of getDirectChildElements(body)) {
    visit(child);
  }

  return blocks;
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function stripWrappingBrackets(text: string): string {
  const value = text.trim();
  if (value.startsWith("[") && value.endsWith("]") && value.length > 2) {
    return value.slice(1, -1).trim();
  }
  return value;
}

function cleanExtractedText(text: string): string {
  return stripWrappingBrackets(normalizeWhitespace(text));
}

function uniqueNonEmpty(values: Array<string | null | undefined>): string[] {
  return [...new Set(values.map((value) => String(value ?? "").trim()).filter(Boolean))];
}

function normalizeHyperlinkTarget(target: string | null | undefined): string | null {
  const trimmed = String(target ?? "").trim();
  if (!trimmed) {
    return null;
  }

  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

function isIgnorableInlineChar(char: string): boolean {
  return URL_IGNORABLE_INLINE_PATTERN.test(char);
}

function trimTrailingUrlPunctuation(url: string): string {
  return url.replace(/[.,;:!?)}\]]+$/u, "");
}

function scanUrlSpans(text: string): UrlSpan[] {
  const spans: UrlSpan[] = [];
  URL_START_PATTERN.lastIndex = 0;

  let startMatch: RegExpExecArray | null;
  while ((startMatch = URL_START_PATTERN.exec(text)) !== null) {
    const start = startMatch.index;
    let cursor = start + startMatch[0].length;
    let end = cursor;
    let normalizedUrl = startMatch[0];

    while (cursor < text.length) {
      const char = text[cursor];
      if (URL_SAFE_CHAR_PATTERN.test(char)) {
        normalizedUrl += char;
        end = cursor + 1;
        cursor += 1;
        continue;
      }

      if (/\s/u.test(char) || isIgnorableInlineChar(char)) {
        let lookahead = cursor;
        while (lookahead < text.length && (/\s/u.test(text[lookahead]) || isIgnorableInlineChar(text[lookahead]))) {
          lookahead += 1;
        }
        if (lookahead < text.length && URL_SAFE_CHAR_PATTERN.test(text[lookahead])) {
          cursor = lookahead;
          continue;
        }
      }

      break;
    }

    const trimmedUrl = trimTrailingUrlPunctuation(normalizedUrl);
    if (!trimmedUrl) {
      URL_START_PATTERN.lastIndex = Math.max(cursor, start + 1);
      continue;
    }

    try {
      const parsed = new URL(trimmedUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        URL_START_PATTERN.lastIndex = Math.max(cursor, start + 1);
        continue;
      }
      spans.push({ start, end, url: trimmedUrl });
    } catch {
      URL_START_PATTERN.lastIndex = Math.max(cursor, start + 1);
      continue;
    }

    URL_START_PATTERN.lastIndex = Math.max(cursor, end);
  }

  return spans;
}

function normalizeUrlsInText(text: string): string {
  const spans = scanUrlSpans(text);
  if (spans.length === 0) {
    return text;
  }

  let cursor = 0;
  const parts: string[] = [];
  for (const span of spans) {
    if (span.start > cursor) {
      parts.push(text.slice(cursor, span.start));
    }
    parts.push(span.url);
    cursor = Math.max(cursor, span.end);
  }

  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }

  return parts.join("");
}

function isEmptyOrPlaceholder(text: string): boolean {
  const value = cleanExtractedText(text);
  return value.length === 0 || QUESTION_TYPE_PLACEHOLDER.test(value);
}

function parseBooleanStyleValue(element: Element | null): boolean {
  if (!element) {
    return false;
  }

  const value = (element.getAttribute("w:val") ?? element.getAttribute("val") ?? "").trim();
  if (!value) {
    return true;
  }

  return !/^(0|false|off)$/i.test(value);
}

function createEmptyRunStyle(): RunStyle {
  return {
    highlight: null,
    color: null,
    underline: null,
    bold: false,
    shading: null,
    italic: false,
    strike: false,
    rtl: false,
    font: null,
    size: null,
  };
}

function parseRunStyle(runElement: Element): RunStyle {
  const style: RunStyle = createEmptyRunStyle();

  const children = getDirectChildElements(runElement);
  const rPr = children.find((child) => isWordTag(child, "rPr"));
  if (!rPr) {
    return style;
  }

  for (const child of getDirectChildElements(rPr)) {
    if (isWordTag(child, "highlight")) {
      style.highlight = child.getAttribute("w:val") ?? child.getAttribute("val");
    } else if (isWordTag(child, "color")) {
      style.color = child.getAttribute("w:val") ?? child.getAttribute("val");
    } else if (isWordTag(child, "u")) {
      style.underline = child.getAttribute("w:val") ?? child.getAttribute("val") ?? "single";
    } else if (isWordTag(child, "b")) {
      style.bold = parseBooleanStyleValue(child);
    } else if (isWordTag(child, "i")) {
      style.italic = parseBooleanStyleValue(child);
    } else if (isWordTag(child, "strike") || isWordTag(child, "dstrike")) {
      style.strike = parseBooleanStyleValue(child);
    } else if (isWordTag(child, "rtl")) {
      style.rtl = parseBooleanStyleValue(child);
    } else if (isWordTag(child, "rFonts")) {
      style.font =
        child.getAttribute("w:cs") ??
        child.getAttribute("w:ascii") ??
        child.getAttribute("w:hAnsi") ??
        child.getAttribute("w:eastAsia") ??
        child.getAttribute("cs") ??
        child.getAttribute("ascii") ??
        child.getAttribute("hAnsi") ??
        child.getAttribute("eastAsia");
    } else if (isWordTag(child, "sz")) {
      style.size = child.getAttribute("w:val") ?? child.getAttribute("val");
    } else if (isWordTag(child, "shd")) {
      style.shading =
        child.getAttribute("w:fill") ??
        child.getAttribute("fill") ??
        child.getAttribute("w:color") ??
        child.getAttribute("color");
    }
  }

  return style;
}

function collectTextFromElement(element: Element): string {
  if (isWordTag(element, "t")) {
    return element.textContent ?? "";
  }

  if (isWordTag(element, "tab")) {
    return "\t";
  }

  if (isWordTag(element, "br")) {
    return "\n";
  }

  let text = "";
  for (const child of getDirectChildElements(element)) {
    text += collectTextFromElement(child);
  }

  return text;
}

function parseRun(
  runElement: Element,
  linkUrl: string | null = null,
  tooltip: string | null = null,
): RunInfo | null {
  const style = parseRunStyle(runElement);
  const text = collectTextFromElement(runElement);

  if (!text) {
    return null;
  }

  return { text, style, linkUrl, ...(tooltip ? { tooltip } : {}) };
}

function normalizeStudentFacingTooltipComment(
  value: string | null | undefined,
): string | null {
  const text = normalizeWhitespace(value ?? "");
  if (!text) {
    return null;
  }

  const explicitTooltip = text.match(
    /^(?:מילה\s+חמה|tooltip|tool\s*tip)\s*[:：\-–—]?\s*(.*)$/iu,
  );
  if (explicitTooltip) {
    return normalizeWhitespace(explicitTooltip[1] ?? "") || null;
  }

  // Word review comments can span entire editorial or pedagogical reviews. They
  // are useful to authors, but they are not student-facing definitions and
  // must not leak into Moodle as oversized tooltips.
  if (text.length > 600) {
    return null;
  }

  if (
    /^(?:https?:\/\/|www\.)\S+$/iu.test(text) ||
    /assigned\s+to/iu.test(text) ||
    /@[A-Z0-9._%+-]+@[A-Z0-9.-]+/iu.test(text) ||
    /(?:ניקול|לצוות|למעצב(?:ת)?|הערת\s+(?:עיצוב|הפקה))/u.test(text) ||
    /(?:אייקון|איקון)\s+קבוע/u.test(text) ||
    /^(?:צריך|צריכים|יש\s+ל|נא\s+ל|שי(?:ם|מו)\s+לב|האם|למחוק|להוסיף|להחליף|להתחיל|להעביר|לכתוב|כאשר\s+מדובר|אחר(?:י| כך)|בהמשך\s+יהיה)/u.test(
      text,
    ) ||
    /(?:לינק|קישור)\s+(?:חסר|לתמונה|לסרטון)/u.test(text)
  ) {
    return null;
  }

  return text;
}

function collectRuns(
  element: Element,
  hyperlinkTargets: Map<string, string> = new Map(),
  commentTexts: Map<string, string> = new Map(),
): RunInfo[] {
  const runs: RunInfo[] = [];
  const activeCommentIds: string[] = [];

  const getActiveTooltip = (): string | null => {
    const text = uniqueNonEmpty(
      activeCommentIds
        .map((id) => commentTexts.get(id))
        .map(normalizeStudentFacingTooltipComment)
        .filter((value): value is string => Boolean(value)),
    );
    return text.length > 0 ? text.join("\n") : null;
  };

  const walk = (node: Element, inheritedLinkUrl: string | null = null): void => {
    for (const child of getDirectChildElements(node)) {
      if (isWordTag(child, "commentRangeStart")) {
        const id = (child.getAttribute("w:id") ?? child.getAttribute("id") ?? "").trim();
        if (id) {
          activeCommentIds.push(id);
        }
        continue;
      }

      if (isWordTag(child, "commentRangeEnd")) {
        const id = (child.getAttribute("w:id") ?? child.getAttribute("id") ?? "").trim();
        const index = id ? activeCommentIds.lastIndexOf(id) : -1;
        if (index >= 0) {
          activeCommentIds.splice(index, 1);
        }
        continue;
      }

      if (isWordTag(child, "hyperlink")) {
        const relationshipId = child.getAttribute("r:id") ?? child.getAttribute("id");
        const hyperlinkUrl = relationshipId ? hyperlinkTargets.get(relationshipId) ?? null : inheritedLinkUrl;
        walk(child, hyperlinkUrl);
        continue;
      }

      if (isWordTag(child, "r")) {
        const run = parseRun(child, inheritedLinkUrl, getActiveTooltip());
        if (run) {
          runs.push(run);
        }
        continue;
      }

      if (isWordTag(child, "tbl")) {
        continue;
      }

      walk(child, inheritedLinkUrl);
    }
  };

  walk(element);
  return runs;
}

function parseParagraph(
  paragraphElement: Element,
  hyperlinkTargets: Map<string, string> = new Map(),
  commentTexts: Map<string, string> = new Map(),
  embeddedImageTargets: Map<string, EmbeddedImageInfo> = new Map(),
): ParagraphInfo {
  const runs = collectRuns(paragraphElement, hyperlinkTargets, commentTexts);
  const text = normalizeWhitespace(runs.map((run) => run.text).join(""));
  const hyperlinkUrls = uniqueNonEmpty(runs.map((run) => run.linkUrl));
  const docProperties = Array.from(paragraphElement.getElementsByTagNameNS("*", "docPr"));
  const fallbackAltText = docProperties
    .map((node) =>
      (node.getAttribute("descr") ?? node.getAttribute("title") ?? node.getAttribute("name") ?? "").trim(),
    )
    .find(Boolean) ?? null;
  const embeddedImages = Array.from(paragraphElement.getElementsByTagNameNS("*", "blip"))
    .map((node) =>
      (
        node.getAttribute("r:embed") ??
        node.getAttributeNS(
          "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
          "embed",
        ) ??
        node.getAttribute("embed") ??
        ""
      ).trim(),
    )
    .filter((relationshipId, index, values) =>
      relationshipId.length > 0 && values.indexOf(relationshipId) === index,
    )
    .flatMap((relationshipId) => {
      const image = embeddedImageTargets.get(relationshipId);
      if (!image) {
        return [];
      }
      return [{ ...image, altText: image.altText ?? fallbackAltText }];
    });
  let isListItem = false;

  for (const child of getDirectChildElements(paragraphElement)) {
    if (!isWordTag(child, "pPr")) {
      continue;
    }

    for (const pPrChild of getDirectChildElements(child)) {
      if (isWordTag(pPrChild, "numPr")) {
        isListItem = true;
      }
    }
  }

  return {
    text,
    runs,
    isListItem,
    ...(hyperlinkUrls.length > 0 ? { hyperlinkUrls } : {}),
    ...(embeddedImages.length > 0 ? { embeddedImages } : {}),
  };
}

function parseCell(
  cellElement: Element,
  hyperlinkTargets: Map<string, string> = new Map(),
  commentTexts: Map<string, string> = new Map(),
  embeddedImageTargets: Map<string, EmbeddedImageInfo> = new Map(),
): CellInfo {
  const paragraphs: ParagraphInfo[] = [];
  const blocks: CellInfo["blocks"] = [];

  for (const child of getBodyBlockElements(cellElement)) {
    if (isWordTag(child, "p")) {
      const paragraph = parseParagraph(
        child,
        hyperlinkTargets,
        commentTexts,
        embeddedImageTargets,
      );
      paragraphs.push(paragraph);
      blocks.push({ kind: "paragraph", paragraph });
      continue;
    }

    if (isWordTag(child, "tbl")) {
      const table = parseTableElement(
        child,
        -1,
        true,
        hyperlinkTargets,
        commentTexts,
        embeddedImageTargets,
      );
      blocks.push({ kind: "table", table });
    }
  }

  const text = normalizeWhitespace(paragraphs.map((paragraph) => paragraph.text).join("\n"));
  return { text, paragraphs, blocks };
}

function parseTableElement(
  tableElement: Element,
  tableIndex: number,
  isNested: boolean,
  hyperlinkTargets: Map<string, string> = new Map(),
  commentTexts: Map<string, string> = new Map(),
  embeddedImageTargets: Map<string, EmbeddedImageInfo> = new Map(),
): TableInfo {
  const rows: RowInfo[] = [];
  const trElements = getDirectChildElements(tableElement).filter((child) => isWordTag(child, "tr"));

  for (let rowIndex = 0; rowIndex < trElements.length; rowIndex += 1) {
    const rowElement = trElements[rowIndex];
    const cellElements = getDirectChildElements(rowElement).filter((child) => isWordTag(child, "tc"));
    const cells = cellElements.map((cellElement) =>
      parseCell(cellElement, hyperlinkTargets, commentTexts, embeddedImageTargets),
    );
    rows.push({ rowIndex, cells });
  }

  return { tableIndex, isNested, element: tableElement, rows };
}

function uniqueEmbeddedImages(images: EmbeddedImageInfo[]): EmbeddedImageInfo[] {
  const seen = new Set<string>();
  return images.filter((image) => {
    const key = `${image.relationshipId}\u0000${image.fileName}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function collectTableEmbeddedImages(table: TableInfo): EmbeddedImageInfo[] {
  return uniqueEmbeddedImages(
    table.rows.flatMap((row) => row.cells.flatMap(collectCellEmbeddedImages)),
  );
}

function collectCellEmbeddedImages(cell: CellInfo): EmbeddedImageInfo[] {
  return uniqueEmbeddedImages(
    cell.blocks.flatMap((block) =>
      block.kind === "paragraph"
        ? block.paragraph.embeddedImages ?? []
        : collectTableEmbeddedImages(block.table),
    ),
  );
}

export function extractTables(
  document: Document,
  hyperlinkTargets: Map<string, string> = new Map(),
  commentTexts: Map<string, string> = new Map(),
  embeddedImageTargets: Map<string, EmbeddedImageInfo> = new Map(),
): TableInfo[] {
  const body = getBodyElement(document);
  const tables: TableInfo[] = [];
  let tableIndex = 0;

  for (const child of getBodyBlockElements(body)) {
    if (!isWordTag(child, "tbl")) {
      continue;
    }

    tables.push(
      parseTableElement(
        child,
        tableIndex,
        false,
        hyperlinkTargets,
        commentTexts,
        embeddedImageTargets,
      ),
    );
    tableIndex += 1;
  }

  return tables;
}

function getRowCellsText(row: RowInfo): string[] {
  return row.cells.map((cell) => cleanExtractedText(cell.text)).filter((cellText) => cellText.length > 0);
}

function findMetaLabel(text: string): MetaKey | null {
  const normalized = cleanExtractedText(text);
  for (const { key, regex } of META_LABELS) {
    if (regex.test(normalized)) {
      return key;
    }
  }
  return null;
}

function parseLabelValue(text: string): { label: MetaKey | null; value: string | null } {
  const normalized = cleanExtractedText(text);
  const label = findMetaLabel(normalized);
  if (!label) {
    return { label: null, value: null };
  }

  const colonMatch = normalized.match(/:\s*(.+)$/);
  if (!colonMatch) {
    return { label, value: null };
  }

  return { label, value: cleanExtractedText(colonMatch[1]) || null };
}

function extractValueAfterKnownLabel(text: string, key: MetaKey): string | null {
  const value = cleanExtractedText(text);
  const labelPattern = META_LABELS.find((entry) => entry.key === key);
  if (!labelPattern) {
    return null;
  }

  const match = value.match(labelPattern.regex);
  if (!match || match.index == null) {
    return null;
  }

  const start = match.index + match[0].length;
  const suffix = value.slice(start).replace(/^[:\-–\s]+/, "").trim();
  return suffix ? cleanExtractedText(suffix) : null;
}

function applyMetaAssignment(meta: LessonMeta, key: MetaKey, value: string | null): void {
  if (value == null) {
    return;
  }

  const cleaned = cleanExtractedText(value);
  if (!cleaned || isEmptyOrPlaceholder(cleaned)) {
    return;
  }

  const existing = cleanExtractedText(meta[key] ?? "");
  if (existing && existing !== cleaned) {
    if (key === "mishnaReference") {
      const values = existing.split(/\s*;\s*/u).filter(Boolean);
      const comparisonKey = (item: string) =>
        cleanExtractedText(item).replace(/[.'׳״"\s]+$/gu, "");
      if (!values.some((item) => comparisonKey(item) === comparisonKey(cleaned))) {
        meta[key] = [...values, cleaned].join("; ");
      }
      return;
    }
    if (key === "lessonName") {
      const values = existing.split(/\s+\+\s+/u).filter(Boolean);
      if (!values.some((item) => cleanExtractedText(item) === cleaned)) {
        meta[key] = [...values, cleaned].join(" + ");
      }
      return;
    }
  }

  meta[key] = cleaned;
}

function parseLessonNameAndNumber(meta: LessonMeta): void {
  if (meta.lessonName) {
    const lessonName = cleanExtractedText(meta.lessonName);
    const numberedName = lessonName.match(/^(\d+)\s*[\.\)]?\s*(.+)$/);
    if (numberedName) {
      if (!meta.lessonNumber) {
        meta.lessonNumber = numberedName[1];
      }
      meta.lessonName = numberedName[2].trim();
    } else {
      meta.lessonName = lessonName;
    }
  }

  if (meta.lessonNumber) {
    const numMatch = cleanExtractedText(meta.lessonNumber).match(/(\d+)/);
    meta.lessonNumber = numMatch ? numMatch[1] : meta.lessonNumber;
  }
}

function isLikelyMetaInstruction(text: string): boolean {
  return isDocumentHeaderNoiseText(text) ||
    /הנחיות כלליות|לשמור את שם השיעור|כל שיעור|משימות ה ?AI|קישור למקור|תשובה נכונה|בשאלות|נא להוסיף את הקישור לתמונה/.test(
      text,
    );
}

function isDocumentHeaderNoiseText(text: string): boolean {
  const normalized = cleanExtractedText(text).replace(/[\s.]+$/u, "");
  return /^בס["״']ד$/u.test(normalized);
}

export function extractMeta(tables: TableInfo[], body: Element): LessonMeta {
  const meta: LessonMeta = {
    unitName: null,
    cluster: null,
    pair: null,
    lessonNumber: null,
    lessonName: null,
    lessonType: null,
    description: null,
    mishnaReference: null,
  };
  let sawMetaLabelStructure = false;

  for (const table of tables) {
    for (const row of table.rows) {
      if (row.cells.length === 0) {
        continue;
      }

      const firstCell = cleanExtractedText(row.cells[0].text);
      const label = findMetaLabel(firstCell);

      if (!label) {
        const inline = parseLabelValue(firstCell);
        if (inline.label) {
          sawMetaLabelStructure = true;
          applyMetaAssignment(meta, inline.label, inline.value);
        }
        continue;
      }
      sawMetaLabelStructure = true;

      let value: string | null = null;
      const remainingCells = row.cells.slice(1).map((cell) => cleanExtractedText(cell.text));
      value = remainingCells.find((cellText) => !isEmptyOrPlaceholder(cellText)) ?? null;

      if (!value) {
        const inline = parseLabelValue(firstCell);
        value = inline.value;
      }

      if (!value) {
        value = extractValueAfterKnownLabel(firstCell, label);
      }

      applyMetaAssignment(meta, label, value);
    }
  }

  const bodyChildren = getBodyBlockElements(body);
  const hasBracketTemplateStructure = shouldParseBracketTemplate(body);
  let firstPrePageParagraph: string | null = null;

  for (const child of bodyChildren) {
    if (isWordTag(child, "p")) {
      const rawText = parseParagraph(child).text;
      const text = cleanExtractedText(rawText);
      if (!text) {
        continue;
      }

      const pageMarker = parsePageMarker(rawText);
      if (pageMarker !== null || parseBracketPageMarker(rawText)) {
        break;
      }

      if (isLikelyMetaInstruction(text)) {
        continue;
      }

      if (!firstPrePageParagraph && !isLikelyMetaInstruction(text)) {
        firstPrePageParagraph = text;
      }

      const inline = parseLabelValue(text);
      if (inline.label) {
        applyMetaAssignment(meta, inline.label, inline.value);
      }

      for (const { key, regex } of META_LABELS) {
        if (!regex.test(text)) {
          continue;
        }

        const m = text.match(/:\s*(.+)$/);
        if (m && m[1]) {
          applyMetaAssignment(meta, key, m[1]);
          continue;
        }

        const inferred = extractValueAfterKnownLabel(text, key);
        if (inferred) {
          applyMetaAssignment(meta, key, inferred);
        }
      }
    }
  }

  if (
    !meta.unitName &&
    firstPrePageParagraph &&
    !sawMetaLabelStructure &&
    !hasBracketTemplateStructure
  ) {
    meta.unitName = firstPrePageParagraph;
  }

  parseLessonNameAndNumber(meta);
  return meta;
}

function createEmptyMeta(): LessonMeta {
  return {
    unitName: null,
    cluster: null,
    pair: null,
    lessonNumber: null,
    lessonName: null,
    lessonType: null,
    description: null,
    mishnaReference: null,
  };
}

function cloneMeta(meta: LessonMeta): LessonMeta {
  return {
    unitName: meta.unitName,
    cluster: meta.cluster,
    pair: meta.pair,
    lessonNumber: meta.lessonNumber,
    lessonName: meta.lessonName,
    lessonType: meta.lessonType,
    description: meta.description ?? null,
    mishnaReference: meta.mishnaReference ?? null,
  };
}

function hasMeaningfulMetaValue(value: string | null): boolean {
  return cleanExtractedText(value ?? "").length > 0;
}

function hasAnyMetaValue(meta: LessonMeta): boolean {
  return Object.values(meta).some((value) => hasMeaningfulMetaValue(value));
}

function isMetaTable(table: TableInfo): boolean {
  const matched = new Set<MetaKey>();

  for (const row of table.rows) {
    for (const cell of row.cells) {
      const cellText = cleanExtractedText(cell.text);
      if (!cellText) {
        continue;
      }

      const directLabel = findMetaLabel(cellText);
      if (directLabel) {
        matched.add(directLabel);
      }

      const inline = parseLabelValue(cellText);
      if (inline.label) {
        matched.add(inline.label);
      }
    }
  }

  if (matched.size >= 3) {
    return true;
  }

  return matched.has("lessonName") && matched.has("lessonType");
}

function extractMetaFromTable(table: TableInfo): LessonMeta {
  const meta = createEmptyMeta();

  for (const row of table.rows) {
    if (row.cells.length === 0) {
      continue;
    }

    const firstCell = cleanExtractedText(row.cells[0].text);
    const label = findMetaLabel(firstCell);

    if (!label) {
      const inline = parseLabelValue(firstCell);
      if (inline.label) {
        applyMetaAssignment(meta, inline.label, inline.value);
      }
      continue;
    }

    let value: string | null = null;
    const remainingCells = row.cells.slice(1).map((cell) => cleanExtractedText(cell.text));
    value = remainingCells.find((cellText) => !isEmptyOrPlaceholder(cellText)) ?? null;

    if (!value) {
      const inline = parseLabelValue(firstCell);
      value = inline.value;
    }

    if (!value) {
      value = extractValueAfterKnownLabel(firstCell, label);
    }

    applyMetaAssignment(meta, label, value);
  }

  parseLessonNameAndNumber(meta);
  return meta;
}

function inferMissingLessonSequenceMeta(lessons: ParsedLessonFile[]): void {
  let previousLessonNumber: number | null = null;
  let previousSharedMeta: LessonMeta | null = null;

  for (let index = 0; index < lessons.length; index += 1) {
    const lesson = lessons[index];

    if (previousSharedMeta) {
      if (!hasMeaningfulMetaValue(lesson.meta.unitName) && hasMeaningfulMetaValue(previousSharedMeta.unitName)) {
        lesson.meta.unitName = previousSharedMeta.unitName;
      }
      if (!hasMeaningfulMetaValue(lesson.meta.cluster) && hasMeaningfulMetaValue(previousSharedMeta.cluster)) {
        lesson.meta.cluster = previousSharedMeta.cluster;
      }
      if (!hasMeaningfulMetaValue(lesson.meta.pair) && hasMeaningfulMetaValue(previousSharedMeta.pair)) {
        lesson.meta.pair = previousSharedMeta.pair;
      }
    }

    if (!hasMeaningfulMetaValue(lesson.meta.lessonNumber)) {
      if (previousLessonNumber != null) {
        lesson.meta.lessonNumber = String(previousLessonNumber + 1);
      } else {
        lesson.meta.lessonNumber = String(index + 1);
      }
    }

    const numericLessonNumber = Number.parseInt(lesson.meta.lessonNumber ?? "", 10);
    previousLessonNumber = Number.isFinite(numericLessonNumber) ? numericLessonNumber : previousLessonNumber;
    previousSharedMeta = cloneMeta(lesson.meta);
  }
}

function sanitizeFileNamePart(value: string): string {
  return value.replace(/[\\/:*?"<>|]/g, "-").replace(/\s+/g, " ").trim();
}

function buildLessonFileName(meta: LessonMeta, lessonIndex: number): string {
  const numberLabel = hasMeaningfulMetaValue(meta.lessonNumber)
    ? `שיעור ${sanitizeFileNamePart(meta.lessonNumber ?? "")}`
    : `שיעור ${lessonIndex}`;
  const parts = [
    numberLabel,
    sanitizeFileNamePart(meta.lessonName ?? ""),
    sanitizeFileNamePart(meta.lessonType ?? ""),
  ].filter(Boolean);

  return `${parts.join(" - ") || `lesson-${lessonIndex}`}.json`;
}

function finalizeLesson(lesson: LessonBuilder, lessonIndex: number): ParsedLessonFile {
  const normalizedMeta = cloneMeta(lesson.meta);
  parseLessonNameAndNumber(normalizedMeta);

  return {
    lessonIndex,
    fileName: buildLessonFileName(normalizedMeta, lessonIndex),
    meta: normalizedMeta,
    pages: lesson.pages.map((page) => ({
      pageNumber: page.pageNumber,
      pageTitle: page.pageTitle,
      contentBlocks: [...page.contentBlocks],
      questions: [...page.questions],
    })),
  };
}

function extractLessons(
  body: Element,
  tables: TableInfo[],
  hyperlinkTargets: Map<string, string> = new Map(),
  commentTexts: Map<string, string> = new Map(),
  embeddedImageTargets: Map<string, EmbeddedImageInfo> = new Map(),
): ParsedLessonFile[] {
  const tableMap = new Map<Element, TableInfo>();
  for (const table of tables) {
    tableMap.set(table.element, table);
  }

  const lessons: ParsedLessonFile[] = [];
  let currentLesson: LessonBuilder | null = null;
  let currentPage: ParsedPage | null = null;
  let pendingPageNumber: number | null = null;
  let fallbackPageNumber = 1;
  let currentPageSawTable = false;

  const commitPage = (): void => {
    if (!currentLesson || !currentPage) {
      currentPage = null;
      currentPageSawTable = false;
      return;
    }
    currentLesson.pages.push(currentPage);
    currentPage = null;
    currentPageSawTable = false;
  };

  const commitLesson = (): void => {
    commitPage();
    if (!currentLesson || currentLesson.pages.length === 0) {
      currentLesson = null;
      return;
    }
    lessons.push(finalizeLesson(currentLesson, lessons.length + 1));
    currentLesson = null;
  };

  for (const child of getBodyBlockElements(body)) {
    if (isWordTag(child, "p")) {
      const paragraph = parseParagraph(
        child,
        hyperlinkTargets,
        commentTexts,
        embeddedImageTargets,
      );
      const marker = parsePageMarker(paragraph.text);
      if (marker !== null) {
        commitPage();
        pendingPageNumber = marker;
        fallbackPageNumber = Math.max(fallbackPageNumber, marker + 1);
      }
      continue;
    }

    if (!isWordTag(child, "tbl")) {
      continue;
    }

    const table =
      tableMap.get(child) ??
      parseTableElement(
        child,
        -1,
        false,
        hyperlinkTargets,
        commentTexts,
        embeddedImageTargets,
      );
    if (isMetaTable(table)) {
      commitLesson();
      currentLesson = {
        meta: extractMetaFromTable(table),
        pages: [],
      };
      currentPageSawTable = false;
      continue;
    }

    if (!currentLesson) {
      currentLesson = {
        meta: createEmptyMeta(),
        pages: [],
      };
    }

    if (!pendingPageNumber && currentPage && currentPageSawTable) {
      commitPage();
    }

    if (!currentPage) {
      const pageNumber = pendingPageNumber ?? fallbackPageNumber;
      currentPage = {
        pageNumber,
        pageTitle: null,
        contentBlocks: [],
        questions: [],
      };
      pendingPageNumber = null;
      fallbackPageNumber = Math.max(fallbackPageNumber, pageNumber + 1);
    }

    currentPageSawTable = true;
    const parsed = parsePageTable(table);
    currentPage.contentBlocks.push(...parsed.contentBlocks);
    currentPage.questions.push(...parsed.questions);
    if (!currentPage.pageTitle && parsed.pageTitle) {
      currentPage.pageTitle = parsed.pageTitle;
    }
  }

  commitLesson();

  if (lessons.length === 0) {
    return [];
  }

  inferMissingLessonSequenceMeta(lessons);
  for (let index = 0; index < lessons.length; index += 1) {
    const lesson = lessons[index];
    lesson.fileName = buildLessonFileName(lesson.meta, lesson.lessonIndex);
  }

  return lessons;
}

function deriveDocumentMeta(lessons: ParsedLessonFile[], fallbackMeta: LessonMeta): LessonMeta {
  if (lessons.length === 0) {
    return fallbackMeta;
  }

  if (lessons.length === 1) {
    return cloneMeta(lessons[0].meta);
  }

  const keys: MetaKey[] = [
    "unitName",
    "cluster",
    "pair",
    "lessonNumber",
    "lessonName",
    "lessonType",
    "mishnaReference",
  ];
  const merged = createEmptyMeta();

  for (const key of keys) {
    const values = lessons
      .map((lesson) => cleanExtractedText(lesson.meta[key] ?? ""))
      .filter((value) => value.length > 0);
    const uniqueValues = [...new Set(values)];
    merged[key] = uniqueValues.length === 1 ? uniqueValues[0] : null;
  }

  if (!hasAnyMetaValue(merged) && hasAnyMetaValue(fallbackMeta)) {
    return fallbackMeta;
  }

  return merged;
}

function parsePageMarker(text: string): number | null {
  const bracketMarker = parseBracketPageMarker(text);
  if (bracketMarker) {
    return bracketMarker.pageNumber;
  }

  const cleaned = cleanExtractedText(text);
  const match = cleaned.match(PAGE_REGEX);
  if (!match) {
    return null;
  }

  const value = Number.parseInt(match[1], 10);
  return Number.isFinite(value) ? value : null;
}

function parseBracketTag(text: string): string | null {
  const cleaned = normalizeWhitespace(text);
  const match = cleaned.match(/^[\u005B\uFF3B]\s*([^\u005D\uFF3D]+?)\s*[\u005D\uFF3D]$/u);
  if (match) {
    return normalizeColorTemplateHeading(match[1] ?? "");
  }

  // Some legacy authoring files omit the closing bracket on a short marker.
  // Keep this fallback deliberately narrow so ordinary bracketed prose is not
  // reclassified as a template section.
  const unterminated = cleaned.match(
    /^[\u005B\uFF3B]\s*(טקסט|אשמח\s+שהתוכנה\s+תעשה\s+את\s+המשוב\s+הבא\s+לכל\s+תשובה)\s*[:：]?\s*$/u,
  );
  return unterminated ? normalizeColorTemplateHeading(unterminated[1] ?? "") : null;
}

function parseLeadingBracketTemplateParagraph(
  paragraph: ParagraphInfo,
): { section: BracketTemplateSection; paragraph: ParagraphInfo } | null {
  const rawText = paragraph.runs.length > 0
    ? paragraph.runs.map((run) => run.text ?? "").join("")
    : paragraph.text;
  const match = rawText.match(
    /^\s*((?:\[[^\]]+?\])|(?:［[^］]+?］))\s*[:：]?\s*(\S[\s\S]*)$/u,
  );
  if (!match) {
    return null;
  }

  const marker = match[1] ?? "";
  if (parseBracketPageMarker(marker)) {
    return null;
  }
  const section =
    resolveBracketTemplateSection(marker) ?? resolveLooseBracketTemplateSection(marker);
  if (!section) {
    return null;
  }

  const remainder = match[2] ?? "";
  const remainderOffset = match[0].length - remainder.length;
  const runs = sliceParagraphRuns(paragraph, remainderOffset, rawText.length);
  return {
    section,
    paragraph: {
      ...paragraph,
      text: cleanExtractedText(remainder),
      runs: runs.length > 0 ? runs : cloneParagraphWithText(paragraph, remainder).runs,
    },
  };
}

function parseBracketPageMarker(text: string): { pageNumber: number | null } | null {
  const tag = parseBracketTag(text);
  if (!tag) {
    return null;
  }

  const match = tag.match(/^(?:עמוד|דף)(?:\s*(\d+))?$/u);
  if (!match) {
    return null;
  }

  const pageNumber = match[1] ? Number.parseInt(match[1], 10) : null;
  return {
    pageNumber: pageNumber !== null && Number.isFinite(pageNumber) ? pageNumber : null,
  };
}

function normalizeBracketSectionTag(tag: string): string {
  return cleanExtractedText(tag)
    .replace(/^(?:שאלת|שאלה)\s+(?=(?:רב[\s-]*ברירה|לוח\s+שיתופי|השלמה\s+מתרמילון|סימון)$)/u, "")
    .replace(/^(?:שאלת|שאלה)\s+נכון\s*\/\s*לא\s+נכון$/u, "נכון או לא נכון")
    .replace(/^שאלת\s+כן\s*(?:או|[/\\])\s*לא(?:\s+נכון)?$/u, "נכון או לא נכון")
    .replace(/^שאלת\s+תרמילון$/u, "השלמה עם תרמילון")
    .replace(/^שאלת\s+מיון$/u, "מיון")
    .replace(/^משימת\s+מיון$/u, "מיון")
    .replace(/^שאלה\s+פתוחה\s+טבלה\s+להשלמה$/u, "טבלה פתוחה")
    .replace(
      /^שאלת\s+התאמה(?:\s*[-–—:：]\s*אפשר\s+משחק\s+זיכרון)?$/u,
      "התאמה",
    )
    .replace(/^רב\s*-\s*ברירה$/u, "רב ברירה")
    .replace(/^שאלה\s+פתוחה\s+קצרה$/u, "שאלה פתוחה")
    .replace(/^סידור\s+היגדים$/u, "סידור פריטים")
    .replace(/^משימת\s+התאמה$/u, "התאמה")
    .replace(/^(?:שאלת|משימת)\s+סימון$|^סימון$/u, "סימון מילים")
    .replace(/^השלמה\s+מתרמילון$/u, "השלמה עם תרמילון")
    .replace(/^נכון\s*\/\s*לא\s+נכון$/u, "נכון או לא נכון")
    .replace(/^צ[י]?רוף\s+קובץ$/u, "צירוף קובץ")
    .replace(/^רכיב\s*[:：\-–—]?\s*/u, "")
    .replace(/^שאלה\s*[:：\-–—]\s*/u, "שאלה ")
    .replace(/^שאלת\s+פתוחה$/u, "שאלה פתוחה")
    .replace(/^שאלת\s+רב\s+ברירה$/u, "רב ברירה")
    .replace(/^(?:עצוב|עיצוב)\s+מקור\s*[:：\-–—]?\s*פרשנות$/u, "פרשנות")
    .replace(/^מקור\s+פרשנות$/u, "פרשנות")
    .replace(/^מקור\s+פרשנות\s+ראשונים$/u, "פרשנות ראשונים")
    .replace(/^מקור\s+פרשנות\s+אחרונים$/u, "פרשנות אחרונים")
    .replace(/^מקור\s+ראשונים$/u, "פרשנות ראשונים")
    .replace(/^מקור\s+אחרונים$/u, "פרשנות אחרונים")
    .replace(/^(?:פרוש|פירוש)\s+משנת\s+רפאל$/u, "משנת רפאל")
    .replace(/^(?:פרוש|פירוש)\s+ראשונים$/u, "פרשנות ראשונים")
    .replace(/^(?:פרוש|פירוש)\s+אחרונים$/u, "פרשנות אחרונים")
    .replace(/^(?:מושג|יש\s+לי\s+מושג)$/u, "מושגים")
    .replace(/^תת\s+כותרת$/u, "כותרת משנה")
    .replace(/^משימת\s+סידור$/u, "סידור פריטים")
    .replace(/^לוח\s+פתקאות$/u, "לוח פתקים")
    .replace(/^שאלת\s+התאמה$/u, "התאמה")
    .replace(/^שאלת\s+חד\s+בר(?:י|)רה$/u, "חד ברירה")
    .replace(/^חד\s+בררה$/u, "חד ברירה")
    .replace(/^בחירה$/u, "חד ברירה")
    .replace(/^השלמת\s+עם\s+תרמילון$/u, "השלמה עם תרמילון")
    .replace(/^השלמה\s+באמצעות\s+תרמילון$/u, "השלמה עם תרמילון")
    .replace(/^(?:צ[י]?רוף|העלאת)\s+(?:קובץ\s+)?הקלטה$/u, "הקלטה")
    .replace(/^שאלת\s+ת(?:י|א)א?ור$/u, "טקסט")
    .replace(/^(?:כאמד|קמד)\s*["״׳']?\s*ט$/u, "MOE Marker")
    .replace(/^טקסט\s*[\-–—]\s*תמונה$/u, "טקסט תמונה")
    .replace(/^תמונה$/u, "טקסט תמונה")
    .replace(/^סימון\s+(?:כאמד\s*["״׳']?\s*ט|קמד\s*["״׳']?\s*ט|כאמדט|קמדט)$/u, "MOE Marker")
    .replace(/^moe\s*marker$/iu, "MOE Marker")
    .replace(/^סימון\s+קטע$/u, "סימון טקסט")
    .replace(/^סרט$/u, "סרטון")
    .replace(/^תוכן$/u, "טקסט")
    .replace(/^(?:קישור\s*)?מקור(?:\s*טקסט)?$/u, "מקור")
    .trim();
}

function resolveBracketTemplateSection(text: string): BracketTemplateSection | null {
  const tag = parseBracketTag(text);
  if (!tag || parseBracketPageMarker(text)) {
    return null;
  }

  const normalizedTag = normalizeBracketSectionTag(tag);
  if (normalizedTag === "צירוף קובץ") {
    return { kind: "question", questionType: "צירוף קובץ" };
  }
  if (/^(?:תבנית\s+(?:תשובה|מענה)(?:\s+לתלמיד)?|מענה\s+לתלמיד)$/u.test(normalizedTag)) {
    return { kind: "questionSupplement", field: "responseTemplateHtml" };
  }

  if (/^(?:(?:תשובה|תשובת|פתרון)\s+למורה|מחוון(?:\s+למורה)?|תשובה\s+לדוגמה)$/u.test(normalizedTag)) {
    return { kind: "questionSupplement", field: "teacherAnswerHtml" };
  }

  if (/^(?:הערות?\s+tooltip|דורש\s+בדיקה)$/iu.test(normalizedTag)) {
    return { kind: "ignore" };
  }

  if (/^אשמח\s+שהתוכנה\s+תעשה\s+את\s+המשוב\s+הבא\s+לכל\s+תשובה$/u.test(normalizedTag)) {
    return { kind: "ignore" };
  }

  if (/^פתיח\s+לדף\s+העבודה(?:\s*[-–—]\s*משנה)?$/u.test(normalizedTag)) {
    return {
      kind: "content",
      contentKind: "title",
      presentation: "pageTitle",
    };
  }

  if (/^פתיח$/u.test(normalizedTag)) {
    return { kind: "ignore" };
  }

  if (/^הזמנה\s+ללמידה$/u.test(normalizedTag)) {
    return {
      kind: "content",
      contentKind: "instructions",
      presentation: "instructions",
    };
  }

  if (/^כותרת\s+מקטע$/u.test(normalizedTag)) {
    return {
      kind: "content",
      contentKind: "title",
      presentation: "segmentTitle",
    };
  }

  if (/^מקור\s+משנה$/u.test(normalizedTag)) {
    return {
      kind: "content",
      contentKind: "source",
      presentation: "mishnaSource",
    };
  }

  if (/^משנת\s+רפאל$/u.test(normalizedTag)) {
    return {
      kind: "content",
      contentKind: "source",
      presentation: "mishnaCommentary",
    };
  }

  if (/^פרשנות\s+ראשונים$/u.test(normalizedTag)) {
    return {
      kind: "content",
      contentKind: "source",
      presentation: "earlyCommentary",
    };
  }

  if (/^פרשנות\s+אחרונים$/u.test(normalizedTag)) {
    return {
      kind: "content",
      contentKind: "source",
      presentation: "lateCommentary",
    };
  }

  if (/^מושגים$/u.test(normalizedTag)) {
    return {
      kind: "content",
      contentKind: "instructions",
      presentation: "concept",
    };
  }

  if (/^שאלות\s+פתוחות$/u.test(normalizedTag)) {
    return { kind: "question", questionType: "שאלות פתוחות" };
  }

  if (/^תרמילון$/u.test(normalizedTag)) {
    return { kind: "question", questionType: "השלמה עם תרמילון" };
  }

  if (/^טקסט\s+תמונה$/u.test(normalizedTag)) {
    return {
      kind: "content",
      contentKind: "body",
      presentation: "pageBody",
    };
  }

  if (/^אסיף$/u.test(normalizedTag)) {
    return {
      kind: "content",
      contentKind: "body",
      presentation: "gather",
      renderWhenEmpty: true,
    };
  }

  if (/^שאלת\s+בגרות\s+לתרגול$/u.test(normalizedTag)) {
    return {
      kind: "content",
      contentKind: "instructions",
      presentation: "practiceExam",
      renderWhenEmpty: true,
    };
  }

  if (/^העמקה$/u.test(normalizedTag)) {
    return {
      kind: "content",
      contentKind: "body",
      presentation: "deepening",
    };
  }

  if (/^לסיכום(?:\s*[-–—]\s*משנה)?$/u.test(normalizedTag)) {
    return {
      kind: "content",
      contentKind: "body",
      presentation: "summary",
    };
  }

  return resolveColorTemplateSection(normalizedTag);
}

function resolveLooseBracketTemplateSection(text: string): BracketTemplateSection | null {
  const normalized = normalizeBracketSectionTag(normalizeColorTemplateHeading(text))
    .replace(/^שאלת\s+התאמה$/u, "התאמה")
    .replace(/^משפטי\s+נכון\s*[/\\]?\s*לא\s+נכון$/u, "נכון או לא נכון");

  if (
    !/^(?:שאלה\s+פתוחה|רב\s+ברירה|חד\s+ברירה|התאמה|נכון\s+או\s+לא\s+נכון|ענן\s+מילים|לוח\s+פתקים|סידור\s+פריטים|טבלה\s+פתוחה|השלמה\s+עם\s+תרמילון|השלמת\s+מילים\s+חסרות|הקלטה|טקסט|טקסט\s+תמונה|אסיף)$/u.test(
      normalized,
    )
  ) {
    return null;
  }

  return resolveBracketTemplateSection(`[${normalized}]`);
}

function shouldParseBracketTemplate(
  body: Element,
  hyperlinkTargets: Map<string, string> = new Map(),
  commentTexts: Map<string, string> = new Map(),
): boolean {
  let pageMarkerCount = 0;
  let sectionMarkerCount = 0;
  let bracketStructureMarkerCount = 0;

  for (const child of getBodyBlockElements(body)) {
    if (!isWordTag(child, "p")) {
      continue;
    }

    const paragraph = parseParagraph(child, hyperlinkTargets, commentTexts);
    const text = normalizeWhitespace(paragraph.text);
    if (!text) {
      continue;
    }

    if (parseBracketPageMarker(text)) {
      pageMarkerCount += 1;
      continue;
    }

    const bracketTag = parseBracketTag(text);
    if (bracketTag && /^(?:פתיח|כותרת\s+(?:מקטע|עמוד))$/u.test(bracketTag)) {
      bracketStructureMarkerCount += 1;
    }

    if (resolveBracketTemplateSection(text) !== null) {
      sectionMarkerCount += 1;
    }
  }

  return (
    (pageMarkerCount >= 1 && sectionMarkerCount >= 1) ||
    (pageMarkerCount === 0 && bracketStructureMarkerCount >= 1 && sectionMarkerCount >= 3)
  );
}

function looksLikeColorCodedTemplateXml(documentXml: string): boolean {
  const xml = String(documentXml ?? "");
  const magentaHighlights = xml.match(/<w:highlight\b[^>]*w:val="magenta"/giu)?.length ?? 0;
  const yellowHighlights = xml.match(/<w:highlight\b[^>]*w:val="yellow"/giu)?.length ?? 0;
  const blueRuns = xml.match(/<w:color\b[^>]*w:val="0000ff"/giu)?.length ?? 0;
  const pageMarkers = xml.match(/מקטע/gu)?.length ?? 0;

  return magentaHighlights >= 2 && yellowHighlights >= 3 && blueRuns >= 1 && pageMarkers >= 2;
}

function normalizeColorTemplateHeading(text: string): string {
  return cleanExtractedText(text)
    .replace(/[.:：]+$/u, "")
    .replace(/\s+/g, " ")
    .trim();
}

function resolveColorTemplateSection(text: string): ColorTemplateSection | null {
  const normalized = normalizeColorTemplateHeading(text);
  if (!normalized) {
    return null;
  }

  if (/^כותרת\s*עמוד$/u.test(normalized)) {
    return { kind: "content", contentKind: "title", presentation: "pageTitle" };
  }

  if (/^כותרת\s*ראשית$/u.test(normalized)) {
    return { kind: "content", contentKind: "title", presentation: "pageTitle" };
  }

  if (/^כותרת\s*מקטע$/u.test(normalized)) {
    return { kind: "content", contentKind: "title", presentation: "segmentTitle" };
  }

  if (/^כותרת\s*(?:משנה|משנית)$/u.test(normalized)) {
    return { kind: "content", contentKind: "title", presentation: "sectionTitle" };
  }

  if (/^טקסט\s*מעוצב$/u.test(normalized)) {
    return { kind: "content", contentKind: "body", presentation: "styledText" };
  }

  if (/^מקור\s*משנה$/u.test(normalized)) {
    return { kind: "content", contentKind: "source", presentation: "mishnaSource" };
  }

  if (/^(?:פסוק|פסוקים|מקרא|ציטוט\s*מקראי)$/u.test(normalized)) {
    return { kind: "content", contentKind: "source", presentation: "scripture" };
  }

  if (/^(?:(?:פרוש|פירוש)\s+)?משנת\s+רפאל$/u.test(normalized)) {
    return { kind: "content", contentKind: "source", presentation: "mishnaCommentary" };
  }

  if (/^פרשנות\s+ראשונים$/u.test(normalized)) {
    return { kind: "content", contentKind: "source", presentation: "earlyCommentary" };
  }

  if (/^פרשנות\s+אחרונים$/u.test(normalized)) {
    return { kind: "content", contentKind: "source", presentation: "lateCommentary" };
  }

  if (/^(?:פרשנות|פירוש|ביאור)$/u.test(normalized)) {
    return { kind: "content", contentKind: "source", presentation: "commentary" };
  }

  if (/^(?:שאלה\s*למחשבה|למחשבה)$/u.test(normalized)) {
    return { kind: "content", contentKind: "instructions", presentation: "thought" };
  }

  if (/^אסיף$/u.test(normalized)) {
    return {
      kind: "content",
      contentKind: "body",
      presentation: "gather",
      renderWhenEmpty: true,
    };
  }

  if (/^שאלת\s+בגרות\s+לתרגול$/u.test(normalized)) {
    return {
      kind: "content",
      contentKind: "instructions",
      presentation: "practiceExam",
      renderWhenEmpty: true,
    };
  }

  if (/^(?:העמקה|הרחבה)$/u.test(normalized)) {
    return { kind: "content", contentKind: "body", presentation: "deepening" };
  }

  if (/^מושגים?$/u.test(normalized)) {
    return { kind: "content", contentKind: "instructions", presentation: "concept" };
  }

  if (/^סיכום\s+בסוף\s+עמוד$/u.test(normalized)) {
    return { kind: "content", contentKind: "body", presentation: "pageSummary" };
  }

  if (/^(?:לסיכום(?:\s*[-–—]\s*משנה)?|סיכום(?:\s+.+)?|נסכם)$/u.test(normalized)) {
    return { kind: "content", contentKind: "body", presentation: "summary" };
  }

  if (/^(?:הנחיה|הנחיות|הוראות)$/u.test(normalized)) {
    return { kind: "content", contentKind: "instructions", presentation: "instructions" };
  }

  if (/^קישור$/u.test(normalized)) {
    return { kind: "content", contentKind: "source", presentation: "link" };
  }

  if (/^מקור$/u.test(normalized)) {
    return { kind: "content", contentKind: "source" };
  }

  if (/^טקסט$/u.test(normalized)) {
    return {
      kind: "content",
      contentKind: "body",
    };
  }

  if (/^תסריט\s+לסרטון(?:\s|$)/u.test(normalized)) {
    return {
      kind: "content",
      contentKind: "body",
      presentation: "styledText",
    };
  }

  if (/^(?:תמונה|איור|תרשים)$/u.test(normalized)) {
    return {
      kind: "content",
      contentKind: "body",
      presentation: "pageBody",
    };
  }

  if (/^סרטון$/u.test(normalized)) {
    return {
      kind: "content",
      contentKind: "body",
      presentation: "video",
    };
  }

  if (/^(?:האזנה|אודיו)$/u.test(normalized)) {
    return {
      kind: "content",
      contentKind: "body",
      presentation: "audio",
    };
  }

  if (/^הקלטה$/u.test(normalized)) {
    return { kind: "question", questionType: "הקלטה" };
  }

  if (/^טבלה$/u.test(normalized)) {
    return {
      kind: "content",
      contentKind: "body",
      presentation: "table",
    };
  }

  if (/^(?:שאלת\s*סקר|סקר)$/u.test(normalized)) {
    return { kind: "question", questionType: "סקר" };
  }

  if (/^שאלות?\s+סקר\s*[/\\]\s*קיר\s+שיתופי$/u.test(normalized)) {
    return { kind: "question", questionType: "שאלה פתוחה" };
  }

  if (/^(?:שאלה\s*)?פתוחה$/u.test(normalized)) {
    return { kind: "question", questionType: "שאלה פתוחה" };
  }

  if (/^העתקה$/u.test(normalized)) {
    return { kind: "question", questionType: "שאלה פתוחה" };
  }

  // Legacy authors sometimes use this label for an image-based response
  // without supplying textual choice options. Keep it as an independent,
  // graded open question instead of folding it into the previous answer box.
  if (/^תשובת\s+רב\s*ברירה$/u.test(normalized)) {
    return { kind: "question", questionType: "שאלה פתוחה" };
  }

  const choiceMarker = normalized.match(
    /^(?:שאל(?:ה|ת|ות)\s+)?(חד|רב)\s*[\-–—]?\s*ברירה$/u,
  );
  if (choiceMarker) {
    return { kind: "question", questionType: `${choiceMarker[1]} ברירה` };
  }

  if (/^בחירה$/u.test(normalized)) {
    return { kind: "question", questionType: "חד ברירה" };
  }

  if (/^(?:שאל(?:ה|ת|ות)\s+|משימת\s+)?התאמה(?:\s*בין\s*פריטים)?$/u.test(normalized)) {
    return { kind: "question", questionType: "התאמה" };
  }

  if (
    /^(?:שאלת\s+)?סימון(?:\s+(?:טקסט|מילים|תשובה))?$/u.test(normalized)
  ) {
    return { kind: "question", questionType: "סימון מילים" };
  }

  if (/^moe\s*marker$/iu.test(normalized) || /^(?:סימון\s+)?(?:כאמד|קמד)\s*["״׳']?\s*ט$/u.test(normalized)) {
    return { kind: "question", questionType: "MOE Marker" };
  }

  if (
    /^(?:שאלת\s+)?נכון(?:(?:\s*או\s*)|(?:\s*[/\\]\s*))?לא\s*נכון$/u.test(
      normalized,
    )
  ) {
    return { kind: "question", questionType: "נכון או לא נכון" };
  }

  if (/^מיון$/u.test(normalized)) {
    return { kind: "question", questionType: "מיון" };
  }

  if (/^סידור\s*פריטים$/u.test(normalized)) {
    return { kind: "question", questionType: "סידור פריטים" };
  }

  if (/^(?:טבלה\s*פתוחה|טבלת\s*השלמה(?:\s*\(\s*עם\s*תרמילון\s*\))?)$/u.test(normalized)) {
    return { kind: "question", questionType: "טבלה פתוחה" };
  }

  if (
    /^(?:תרמילון|(?:שאלת\s+)?השלמ(?:ה|ת\s+מילים)\s*(?:עם|מ|מה)\s*תרמילון)$/u.test(
      normalized,
    )
  ) {
    return { kind: "question", questionType: "השלמה עם תרמילון" };
  }

  if (/^השלמת\s*מילים\s*חסרות$/u.test(normalized)) {
    return { kind: "question", questionType: "השלמת מילים חסרות" };
  }

  if (/^ענן\s*מילים$/u.test(normalized)) {
    return { kind: "question", questionType: "ענן מילים" };
  }

  if (/^לוח\s*(?:פתקים|שיתופי)$/u.test(normalized)) {
    return { kind: "question", questionType: "לוח פתקים" };
  }

  if (/^פורום$/u.test(normalized)) {
    return { kind: "question", questionType: "פורום" };
  }

  if (/^גרירה\s*לתוך\s*תמונה$/u.test(normalized)) {
    return { kind: "question", questionType: "גרירה לתוך תמונה" };
  }

  if (/^h5p\s*תמונה\s*חמה$/iu.test(normalized)) {
    return { kind: "question", questionType: "h5p תמונה חמה" };
  }

  if (/^h5p\s*גרירה\s*ושחרור$/iu.test(normalized)) {
    return { kind: "question", questionType: "h5p גרירה ושחרור" };
  }

  if (/^h5p\s*מציאת\s*אזור$/iu.test(normalized)) {
    return { kind: "question", questionType: "h5p מציאת אזור" };
  }

  if (/^(?:h5p|hp5)\s*ציר\s*זמן$/iu.test(normalized)) {
    return { kind: "question", questionType: "h5p ציר זמן" };
  }

  if (/^שאלת\s*רשות/u.test(normalized)) {
    return { kind: "question", questionType: "שאלה פתוחה" };
  }

  if (/^שאלת\s*בגרות/u.test(normalized)) {
    return { kind: "question", questionType: "שאלת בגרות" };
  }

  return null;
}

function normalizeRunColor(value: string | null | undefined): string {
  return String(value ?? "").trim().toLowerCase();
}

function paragraphHasHighlight(paragraph: ParagraphInfo, highlight: string): boolean {
  const normalizedHighlight = highlight.trim().toLowerCase();
  return paragraph.runs.some(
    (run) => normalizeRunColor(run.style.highlight) === normalizedHighlight,
  );
}

function paragraphHasAnyHighlight(paragraph: ParagraphInfo): boolean {
  return paragraph.runs.some((run) => {
    const highlight = normalizeRunColor(run.style.highlight);
    return highlight.length > 0 && highlight !== "none";
  });
}

function paragraphHasColor(paragraph: ParagraphInfo, color: string): boolean {
  const normalizedColor = color.trim().toLowerCase();
  return paragraph.runs.some((run) => normalizeRunColor(run.style.color) === normalizedColor);
}

function paragraphHasUnderline(paragraph: ParagraphInfo): boolean {
  return paragraph.runs.some((run) => {
    const underline = normalizeRunColor(run.style.underline);
    return underline.length > 0 && underline !== "none";
  });
}

function paragraphHasBoldRun(paragraph: ParagraphInfo): boolean {
  return paragraph.runs.some((run) => run.style.bold);
}

function paragraphHasNonDefaultColor(paragraph: ParagraphInfo): boolean {
  return paragraph.runs.some((run) => {
    const color = normalizeRunColor(run.style.color);
    return color.length > 0 && color !== "000000" && color !== "auto";
  });
}

function isColorCodedPageMarkerParagraph(paragraph: ParagraphInfo): boolean {
  const text = normalizeColorTemplateHeading(paragraph.text);
  if (COLOR_TEMPLATE_PAGE_MARKER_REGEX.test(text)) {
    return true;
  }

  // In the legacy color template the same author used a highlighted Assif or
  // practice-exam heading in the same way the newer Mishna template uses an
  // explicit [page] marker. Preserve that pedagogical boundary instead of
  // appending the activity to an already long learning page.
  return (
    /^(?:אסיף|שאלת\s+בגרות\s+לתרגול)$/u.test(text) &&
    (
      paragraphHasHighlight(paragraph, COLOR_TEMPLATE_MAGENTA) ||
      paragraphHasHighlight(paragraph, COLOR_TEMPLATE_CYAN)
    )
  );
}

function isColorTemplatePostLessonReviewHeading(text: string): boolean {
  const normalized = normalizeColorTemplateHeading(text);
  return /^(?:1\s*[.)]\s*)?ניתוח\s+מבנה\s+7\s+השלבים$/u.test(normalized);
}

function shouldParseColorCodedTemplate(
  body: Element,
  hyperlinkTargets: Map<string, string> = new Map(),
  commentTexts: Map<string, string> = new Map(),
): boolean {
  let pageMarkerCount = 0;
  let recognizedYellowMarkerCount = 0;
  let coloredHeadingCount = 0;

  for (const child of getBodyBlockElements(body)) {
    if (!isWordTag(child, "p")) {
      continue;
    }

    const paragraph = parseParagraph(child, hyperlinkTargets, commentTexts);
    const text = cleanExtractedText(paragraph.text);
    if (!text) {
      continue;
    }

    if (isColorCodedPageMarkerParagraph(paragraph)) {
      pageMarkerCount += 1;
      continue;
    }

    if (
      paragraphHasHighlight(paragraph, COLOR_TEMPLATE_YELLOW) &&
      (
        resolveColorTemplateSection(text) !== null ||
        splitTrailingInlineColorTemplateQuestionMarker(paragraph) !== null
      )
    ) {
      recognizedYellowMarkerCount += 1;
    }

    if (paragraphHasColor(paragraph, COLOR_TEMPLATE_BLUE)) {
      coloredHeadingCount += 1;
    }
  }

  return pageMarkerCount >= 2 && recognizedYellowMarkerCount >= 3 && coloredHeadingCount >= 1;
}

function paragraphHasAnyColor(paragraph: ParagraphInfo, colors: Set<string>): boolean {
  return paragraph.runs.some((run) => colors.has(normalizeRunColor(run.style.color)));
}

function paragraphHasAnyHyperlink(paragraph: ParagraphInfo): boolean {
  return uniqueNonEmpty(paragraph.hyperlinkUrls ?? []).length > 0 ||
    paragraph.runs.some((run) => Boolean(run.linkUrl));
}

function isFreeformGreenHeading(paragraph: ParagraphInfo): boolean {
  const text = cleanExtractedText(paragraph.text);
  if (!text || text.length > 140) {
    return false;
  }

  return (
    paragraphHasHighlight(paragraph, FREEFORM_HEADING_HIGHLIGHT) ||
    (paragraphHasBoldRun(paragraph) && paragraphHasAnyHighlight(paragraph))
  );
}

function isFreeformAnswerParagraph(paragraph: ParagraphInfo): boolean {
  return paragraphHasAnyColor(paragraph, FREEFORM_ANSWER_COLORS);
}

function isFreeformTeacherAnswerParagraph(paragraph: ParagraphInfo): boolean {
  if (!paragraphHasAnyColor(paragraph, FREEFORM_TEACHER_ANSWER_COLORS)) {
    return false;
  }

  const text = cleanExtractedText(paragraph.text);
  if (!text || paragraphHasAnyHyperlink(paragraph)) {
    return false;
  }

  return true;
}

function stripFreeformMarkerWrapper(text: string): string | null {
  const normalized = cleanExtractedText(text).replace(/\s+/g, " ").trim();
  if (!normalized) {
    return null;
  }

  const match = normalized.match(/^[\[(]\s*(.+?)\s*[\])]$/u);
  return match?.[1] ? cleanExtractedText(match[1]) : null;
}

function normalizeFreeformQuestionTypeMarker(text: string): string | null {
  const normalized = cleanExtractedText(text).replace(/\s+/g, " ").trim();
  const directLabel = normalized.match(
    /^(שאלה\s*פתוחה|שאלת\s*חשיבה|שאלת\s*בגרות|שאלת\s*ציטוט|רב\s*ברירה|חד\s*ברירה|שאלה\s*אמריקאית|סקר|פורום|ענן\s*מילים|לוח\s*(?:פתקים|שיתופי)|MOE\s*Marker|(?:סימון\s+)?(?:כאמד|קמד)\s*["״׳']?\s*ט|משימת\s*סימון|סימון\s*(?:מילים|טקסט)|משימת\s*(?:גרירה|התאמה)|התאמה|סידור\s*פריטים|השלמת\s*מילים\s*חסרות)\s*[:：]?$/iu,
  );
  const inner = stripFreeformMarkerWrapper(text) ?? directLabel?.[1] ?? null;
  if (!inner) {
    return null;
  }

  if (/מה\s+שבאדום|מופיע\s+מראש|תשובות?|למורה|הערה/u.test(inner)) {
    return null;
  }

  if (/רב\s*ברירה/u.test(inner)) {
    return "רב ברירה";
  }

  if (/חד\s*ברירה|אמריק/u.test(inner)) {
    return "חד ברירה";
  }

  if (/נכון(?:\s*או)?\s*לא\s*נכון/u.test(inner)) {
    return "התאמה";
  }

  if (/התאמה/u.test(inner)) {
    return "התאמה";
  }

  if (/גרירה|מיון/u.test(inner)) {
    return "מיון";
  }

  if (/סידור/u.test(inner)) {
    return "סידור פריטים";
  }

  if (/moe\s*marker/iu.test(inner) || /(?:כאמד|קמד)\s*["״׳']?\s*ט/u.test(inner)) {
    return "MOE Marker";
  }

  if (/משימת\s*סימון|סימון\s*(?:מילים|טקסט)?/u.test(inner)) {
    return "סימון מילים";
  }

  if (/השלמ/u.test(inner)) {
    return "השלמת מילים חסרות";
  }

  if (/סקר/u.test(inner)) {
    return "סקר";
  }

  if (/ענן\s*מילים/u.test(inner)) {
    return "ענן מילים";
  }

  if (/לוח\s*(?:פתקים|שיתופי)/u.test(inner)) {
    return "לוח פתקים";
  }

  if (/פורום/u.test(inner)) {
    return "פורום";
  }

  if (/פתוח|שאלת\s*חשיבה|שאלת\s*בגרות|שאלת\s*ציטוט/u.test(inner)) {
    return /שאלת\s*בגרות/u.test(inner) ? "שאלת בגרות" : "שאלה פתוחה";
  }

  return null;
}

function isFreeformGenericInstruction(text: string): boolean {
  const normalized = cleanExtractedText(text).replace(/\s+/g, " ").trim();
  if (!normalized) {
    return false;
  }

  if (/^השלימו\s+את\s+המשימות?\.?$/u.test(normalized)) {
    return true;
  }

  if (
    /^(?:קראו|עיינו|צפו)(?:\s+שוב)?(?:\s|$).*(?:וענו\s+על\s+(?:השאלה|השאלות)|והשלימו\s+את\s+(?:המשימה|המשימות))(?:\s+בעקבות(?:יהן|יהם|יו))?\.?$/u.test(
      normalized,
    )
  ) {
    return true;
  }

  return /^(?:קראו|עיינו|צפו)(?:\s+שוב)?\s+(?:את\s+)?(?:פסוק(?:ים)?|הקטע|המקור|המאמר|הסרטון)(?:\s|$).*[.:]?$/u.test(
    normalized,
  ) && !containsFreeformActionVerb(normalized);
}

function isGroupedFreeformQuestionMarker(text: string): boolean {
  const inner = stripFreeformMarkerWrapper(text) ?? cleanExtractedText(text);
  return /^שאלת\s*חשיבה\s*[:：]?$/u.test(inner);
}

function startsWithFreeformActionVerb(text: string): boolean {
  return /^(?:השלימו|סמנו|כתבו|ענו|התאימו|גררו|בחרו|דרגו|מיינו|דמיינו|חשבו|נסחו|הסבירו|נמקו|השוו|התבוננו|סדרו|תארו|מצאו|הביאו|ציינו|צטטו|הציעו|הוסיפו|שתפו|צרו|הציגו|קבעו|זהו|הדגימו|העתיקו|האזינו|חפשו|שבצו|מקמו|חברו)(?:\s|[:：]|$)/u.test(
    cleanExtractedText(text),
  );
}

function containsFreeformActionVerb(text: string): boolean {
  return /(?:^|[.!?]\s+|\s+)ו?(?:השלימו|סמנו|כתבו|ענו|התאימו|גררו|בחרו|דרגו|מיינו|דמיינו|חשבו|נסחו|הסבירו|נמקו|השוו|התבוננו|סדרו|תארו|מצאו|הביאו|ציינו|צטטו|הציעו|הוסיפו|שתפו|צרו|הציגו|קבעו|זהו|הדגימו|העתיקו|האזינו|חפשו|שבצו|מקמו|חברו)(?:\s|[:：]|$)/u.test(
    cleanExtractedText(text),
  );
}

function looksLikeFreeformQuestionSentence(text: string): boolean {
  const normalized = cleanExtractedText(text);
  return /^(?:מה|מהי|מהו|מהם|מהן|מי|מיהו|מיהי|מיהם|מיהן|מדוע|למה|כיצד|איך|איזה|איזו|אילו|היכן|האם|לדעתכם|על\s+מה|על\s*פי|לפי|ע["״׳']?פ)(?:\s|$)/u.test(
    normalized,
  ) && /[?؟]/u.test(normalized);
}

function containsEmbeddedFreeformQuestionSentence(text: string): boolean {
  const normalized = cleanExtractedText(text);
  return /(?:^|[.!?؟]\s+)(?:מה|מהי|מהו|מהם|מהן|מי|מיהו|מיהי|מיהם|מיהן|מדוע|למה|כיצד|איך|איזה|איזו|אילו|היכן|האם|לדעתכם|על\s+מה|על\s*פי|לפי)(?:\s|$)[^?؟]*[?؟]/u.test(
    normalized,
  );
}

function isFreeformSummaryHeading(text: string): boolean {
  const normalized = cleanExtractedText(text).replace(/\s+/g, " ").trim();
  return /^(?:נסכם\s*[–—-]?\s*)?מה\s+למדנו(?:\s+לעשות)?\??$/u.test(normalized);
}

function activityQuestionTypeFromHeading(text: string): string | null {
  const normalized = cleanExtractedText(text).replace(/\s+/g, " ").trim();
  if (/^פורום(?:\s*[:：-]|\s|$)/u.test(normalized)) {
    return "פורום";
  }
  if (/^ענן\s*מילים(?:\s*[:：-]|\s|$)/u.test(normalized)) {
    return "ענן מילים";
  }
  if (/^לוח\s*(?:פתקים|שיתופי)(?:\s*[:：-]|\s|$)/u.test(normalized)) {
    return "לוח פתקים";
  }
  return null;
}

function looksLikeFreeformActionPrompt(
  text: string,
  paragraph?: ParagraphInfo,
): boolean {
  const normalized = cleanExtractedText(text).replace(/\s+/g, " ").trim();
  if (!normalized || normalized.length > 300) {
    return false;
  }

  if (
    /^איפה\s+אנחנו\s+בסיפור\??$/u.test(normalized) ||
    isFreeformSummaryHeading(normalized) ||
    isFreeformGenericInstruction(normalized)
  ) {
    return false;
  }

  if (/^השלימו\s+את\s+המשימה\.?$/u.test(normalized)) {
    return false;
  }

  if (/^(?:קראו|עיינו|צפו)(?:\s|$).+וענו\s+על\s+השאלות\.?$/u.test(normalized)) {
    return false;
  }

  if (startsWithFreeformActionVerb(normalized)) {
    return true;
  }

  if (
    /^(?:קראו|עיינו|צפו)(?:\s|$)/u.test(normalized) &&
    containsFreeformActionVerb(normalized)
  ) {
    return true;
  }

  const hasQuestionPromptFormatting = paragraph === undefined || paragraph.isListItem;
  if (
    looksLikeFreeformQuestionSentence(normalized) &&
    hasQuestionPromptFormatting
  ) {
    return true;
  }

  if (paragraph?.isListItem && containsEmbeddedFreeformQuestionSentence(normalized)) {
    return true;
  }

  return false;
}

function inferFreeformQuestionType(text: string, pendingType: string | null): string {
  if (pendingType) {
    return pendingType;
  }

  const normalized = cleanExtractedText(text).replace(/\s+/g, " ").trim();
  if (/^בחרו\s+אחת\s+מהדמויות/u.test(normalized)) {
    return "שאלה פתוחה";
  }

  if (/^סמנו(?:\s|$).*(?:מילה|מילים|ביטוי|ביטויים|טקסט)/u.test(normalized)) {
    return "סימון מילים";
  }

  if (/נכון(?:(?:\s*או\s*)|(?:\s*[/\\]\s*))לא\s*נכון/u.test(normalized)) {
    return "התאמה";
  }

  if (/התאימו/u.test(normalized)) {
    return "התאמה";
  }

  if (/(?:^|\s)ו?(?:גררו|מיינו)(?:\s|$)|לתא\s+המתאים|בטבלה/u.test(normalized)) {
    return "מיון";
  }

  if (/סמנו\s+(?:את\s+כל|אילו|כל)|כל\s+התשובות\s+הנכונות|תשובות\s+נכונות/u.test(normalized)) {
    return "רב ברירה";
  }

  if (/בחרו|סמנו/u.test(normalized)) {
    return "חד ברירה";
  }

  if (/דרגו|סקר|מה\s+דעתכם/u.test(normalized)) {
    return "סקר";
  }

  if (/ענן\s*מילים/u.test(normalized)) {
    return "ענן מילים";
  }

  if (/פתק/u.test(normalized)) {
    return "לוח פתקים";
  }

  if (/פורום/u.test(normalized)) {
    return "פורום";
  }

  return "שאלה פתוחה";
}

function isFreeformActivityLabelPlaceholder(
  text: string,
  pendingType: string | null,
): boolean {
  if (!pendingType || activityKindForQuestionType(pendingType) === null) {
    return false;
  }

  const normalized = cleanExtractedText(text).replace(/\s+/g, " ").trim();
  return /^(?:פורום|סקר|ענן\s*מילים|לוח\s*(?:פתקים|שיתופי))[:：]?$/u.test(normalized);
}

function isFreeformScenarioPreamble(text: string): boolean {
  const normalized = cleanExtractedText(text).replace(/\s+/g, " ").trim();
  return (
    /(?:לפניכם(?:\s|$).*[：:]\s*$|^(?:דילמת|חשבו)\b.*[：:]\s*$)/u.test(normalized) &&
    !/(?:כתבו|ענו|בחרו|סמנו|התאימו|גררו|דרגו|מיינו)(?:\s|$)/u.test(normalized)
  );
}

function isFreeformPendingOpenPreamble(text: string): boolean {
  const normalized = cleanExtractedText(text).replace(/\s+/g, " ").trim();
  return (
    /^חשבו\s*[:：]\s*$/u.test(normalized) ||
    isFreeformScenarioPreamble(normalized) ||
    /^בחרו\s+אחת\s+מהדמויות\.?$/u.test(normalized) ||
    /^(?:אפשרות|יתרונות|חסרונות)\b/u.test(normalized)
  );
}

function shouldStartPendingFreeformQuestion(
  paragraph: ParagraphInfo,
  pendingType: string,
): boolean {
  const text = cleanExtractedText(paragraph.text);
  if (
    !text ||
    isFreeformGenericInstruction(text) ||
    isFreeformSummaryHeading(text) ||
    isPresentationOnlyPlaceholderParagraph(paragraph) ||
    isFreeformActivityLabelPlaceholder(text, pendingType)
  ) {
    return false;
  }

  const typeKey = normalizeQuestionTypeKey(normalizeQuestionType(pendingType));
  if (/פתוח|שאלת\s*בגרות/u.test(typeKey) && isFreeformPendingOpenPreamble(text)) {
    return false;
  }

  const hasEmbeddedImperative = containsFreeformActionVerb(text);
  return (
    looksLikeFreeformActionPrompt(text, paragraph) ||
    hasEmbeddedImperative ||
    looksLikeFreeformQuestionSentence(text) ||
    /^לו\s+הייתם(?:\s|$)/u.test(text) ||
    (paragraph.isListItem && /[?؟]\s*$/u.test(text))
  );
}

function shouldAttachQuestionLikeChoiceOption(
  question: WorkingQuestion,
  paragraph: ParagraphInfo,
): boolean {
  const typeKey = normalizeQuestionTypeKey(normalizeQuestionType(question.questionType));
  if (!/חד\s*ברירה|רב\s*ברירה|אמריק|סקר/u.test(typeKey) || !paragraph.isListItem) {
    return false;
  }

  const text = cleanExtractedText(paragraph.text);
  const prompt = cleanExtractedText(question.paragraphs[0]?.text ?? "");
  if (isFreeformGenericInstruction(text)) {
    return false;
  }
  if (/(?:אילו\s+שאלות|בחרו\s+את\s+כל\s+התשובות)/u.test(prompt)) {
    const priorQuestionOptions = question.paragraphs
      .slice(1)
      .filter((candidate) => looksLikeFreeformQuestionSentence(candidate.text));
    if (
      priorQuestionOptions.length >= 2 &&
      /^(?:מהו|מהי|מהם|מהן)\s+(?:המסר|הרעיון|הטענה|המסקנה|המטרה)(?:\s|$).*[?؟]/u.test(text)
    ) {
      return false;
    }
    return true;
  }

  if (looksLikeFreeformQuestionSentence(text)) {
    return false;
  }
  const hasOptions = question.paragraphs.length > 1;
  return hasOptions && !/[?؟]\s*$/u.test(text);
}

function shouldAttachFreeformOpenActionContinuation(
  question: WorkingQuestion,
  paragraph: ParagraphInfo,
): boolean {
  const typeKey = normalizeQuestionTypeKey(normalizeQuestionType(question.questionType));
  if (!/פתוח|שאלת\s*בגרות/u.test(typeKey)) {
    return false;
  }

  const text = cleanExtractedText(paragraph.text);
  const firstPrompt = cleanExtractedText(question.paragraphs[0]?.text ?? "");
  if (!text || question.paragraphs.length > 3) {
    return false;
  }

  if (/^בחרו\s+אחת\s+מהדמויות/u.test(firstPrompt) && /^לו\s+הייתם(?:\s|$)/u.test(text)) {
    return true;
  }

  return /^(?:כתבו|נסחו|הסבירו|נמקו|פרטו)(?:\s|$)/u.test(text);
}

function shouldAttachGroupedFreeformQuestionContinuation(
  question: WorkingQuestion,
  paragraph: ParagraphInfo,
): boolean {
  if (!question.groupsQuestionLikeContinuations) {
    return false;
  }

  const typeKey = normalizeQuestionTypeKey(normalizeQuestionType(question.questionType));
  const text = cleanExtractedText(paragraph.text);
  if (!/פתוח|שאלת\s*בגרות/u.test(typeKey) || !text) {
    return false;
  }

  return (
    paragraph.isListItem ||
    looksLikeFreeformQuestionSentence(text) ||
    looksLikeFreeformActionPrompt(text, paragraph)
  );
}

function shouldAttachFreeformActivityContinuation(
  question: WorkingQuestion,
  paragraph: ParagraphInfo,
): boolean {
  if (activityKindForQuestionType(question.questionType) === null) {
    return false;
  }

  const text = cleanExtractedText(paragraph.text);
  if (!text || isFreeformGenericInstruction(text) || isFreeformSummaryHeading(text)) {
    return false;
  }

  return (
    paragraph.isListItem ||
    looksLikeFreeformActionPrompt(text, paragraph) ||
    /[?؟]\s*$/u.test(text)
  );
}

function inferFreeformQuestionTypeFromStructure(question: WorkingQuestion): void {
  const normalizedType = normalizeQuestionTypeKey(normalizeQuestionType(question.questionType));
  if (!/^(?:שאלה\s*)?פתוחה$/u.test(normalizedType)) {
    return;
  }

  const paragraphs = question.paragraphs.filter((paragraph) => cleanExtractedText(paragraph.text));
  if (paragraphs.length < 3) {
    return;
  }

  const prompt = cleanExtractedText(paragraphs[0].text);
  const options = paragraphs.slice(1);
  const hasChoicePrompt = /[?؟]\s*$/u.test(prompt) && !/^(?:כתבו|נסחו|הסבירו|נמקו)/u.test(prompt);
  const allOptionsAreListItems = options.every((paragraph) => paragraph.isListItem);
  if (!hasChoicePrompt || !allOptionsAreListItems) {
    return;
  }

  question.questionType = /(?:אילו|כל\s+התשובות|סמנו\s+את\s+כל)/u.test(prompt)
    ? "רב ברירה"
    : "חד ברירה";
}

function freeformTypeKeepsColoredAnswerLines(questionType: string | null): boolean {
  const normalized = normalizeQuestionTypeKey(normalizeQuestionType(questionType));
  return /חד\s*ברירה|רב\s*ברירה|אמריק|סקר|התאמה|מיון|סידור\s*פריטים|סימון\s*מילים|סימון\s*טקסט|moe\s*marker|השלמ|ענן\s*מילים|לוח\s*פתקים|פורום/iu.test(normalized);
}

function shouldAttachFreeformOpenContinuation(
  question: WorkingQuestion,
  paragraph: ParagraphInfo,
): boolean {
  const text = cleanExtractedText(paragraph.text);
  if (!text || looksLikeFreeformActionPrompt(text, paragraph) || normalizeFreeformQuestionTypeMarker(text)) {
    return false;
  }

  if (
    question.groupsQuestionLikeContinuations &&
    question.paragraphs.slice(1).some((candidate) => candidate.isListItem) &&
    !paragraph.isListItem
  ) {
    return false;
  }

  const firstPrompt = cleanExtractedText(question.paragraphs[0]?.text ?? "");
  if (/[(:：]\s*$/u.test(firstPrompt) && text.length <= 260) {
    return true;
  }

  if (paragraph.isListItem) {
    return true;
  }

  return /^(?:[\-•]|[א-ת]\s*[\.)]\s+)/u.test(text);
}

function shouldAttachParagraphToFreeformQuestion(
  question: WorkingQuestion,
  paragraph: ParagraphInfo,
): boolean {
  const text = cleanExtractedText(paragraph.text);
  if (!text) {
    return false;
  }

  if (
    isFreeformGenericInstruction(text) ||
    isFreeformSummaryHeading(text) ||
    /^(?:נסכם|לסיכום|ראינו\s+ש|הכתוב\s+(?:אומר|מציג))(?:\s|$)/u.test(text)
  ) {
    return false;
  }

  if (isFreeformTeacherAnswerParagraph(paragraph) || isFreeformAnswerParagraph(paragraph)) {
    return true;
  }

  const typeKey = normalizeQuestionTypeKey(normalizeQuestionType(question.questionType));
  if (/moe\s*marker/iu.test(typeKey)) {
    return true;
  }

  if (/חד\s*ברירה|רב\s*ברירה|אמריק|סקר/u.test(typeKey)) {
    const optionParagraphs = question.paragraphs.slice(1);
    const hasListOptions = optionParagraphs.some((candidate) => candidate.isListItem);
    const hasGroupedOptionHeading = optionParagraphs.some((candidate) =>
      isGroupedChoiceOptionHeading(candidate.text),
    );
    const previousText = cleanExtractedText(question.paragraphs.at(-1)?.text ?? "");
    const isGroupedOptionHeading = isGroupedChoiceOptionHeading(text);

    if (hasGroupedOptionHeading || isGroupedOptionHeading) {
      return isGroupedOptionHeading || isGroupedChoiceOptionHeading(previousText);
    }

    if (hasListOptions) {
      return paragraph.isListItem || hasExplicitOptionMarker(text);
    }

    return hasExplicitOptionMarker(text) || paragraph.isListItem || text.length <= 90;
  }

  if (/סידור\s*פריטים/u.test(typeKey)) {
    return hasExplicitOptionMarker(text) || text.length <= 120;
  }

  if (/התאמה|מיון|נכון(?:\s*או|\s*[/\\])?\s*לא\s*נכון/u.test(typeKey)) {
    const existingTexts = question.paragraphs
      .slice(1)
      .map((candidate) => cleanExtractedText(candidate.text));
    const hasCharacterTableHeader = existingTexts.some((value) => /^דמות\s+תפקיד/u.test(value));
    const hasResistanceTableHeader = existingTexts.some((value) => /^סוג\s+ההתנגדות\s+ביטוי/u.test(value));
    if (/^(?:דמות\s+תפקיד|סוג\s+ההתנגדות\s+ביטוי)/u.test(text)) {
      return true;
    }
    if (hasCharacterTableHeader) {
      return true;
    }
    if (hasResistanceTableHeader) {
      return !/^הכתוב\s+אומר/u.test(text) && /["״“”].+["״“”]/u.test(text);
    }
    return paragraph.isListItem || hasExplicitOptionMarker(text);
  }

  if (/השלמ/u.test(typeKey)) {
    return (
      paragraphHasHighlight(paragraph, COLOR_TEMPLATE_YELLOW) ||
      /_{3,}|\u2026/u.test(text) ||
      /^תשובה\s*[:：]/u.test(text)
    );
  }

  if (/סימון\s*(?:מילים|טקסט)/u.test(typeKey)) {
    return paragraphHasHighlight(paragraph, COLOR_TEMPLATE_YELLOW);
  }

  if (/פתוח|שאלת\s*בגרות/u.test(typeKey)) {
    return (
      isCompletionTemplateParagraph(paragraph) ||
      isStandaloneFreeformTeacherAnswerText(text) ||
      isLabeledResponseTemplateText(text) ||
      shouldAttachFreeformOpenContinuation(question, paragraph)
    );
  }

  return false;
}

function classifyFreeformContentKind(paragraph: ParagraphInfo, isHeading = false): ContentBlockKind {
  const text = buildParagraphContentText(paragraph);
  const normalized = cleanExtractedText(stripSourceLinkNotes(text));

  if (isHeading) {
    return "title";
  }

  if (/^https?:\/\//iu.test(normalized) || uniqueNonEmpty(paragraph.hyperlinkUrls ?? []).length > 0) {
    return "source";
  }

  if (
    /^(?:הנחיה|הנחיות|שימו לב|חשוב|השלימו את המשימה)(?:\s|$)/u.test(normalized) ||
    isFreeformGenericInstruction(normalized)
  ) {
    return "instructions";
  }

  if (
    normalized.length > 0 &&
    normalized.length <= 90 &&
    (paragraphHasBoldRun(paragraph) || paragraphHasNonDefaultColor(paragraph)) &&
    !/[?!.]\s*$/u.test(normalized)
  ) {
    return "title";
  }

  return "body";
}

function addFreeformParagraphBlock(
  page: ParsedPage,
  paragraph: ParagraphInfo,
  forceHeading = false,
): void {
  const text = buildParagraphContentText(paragraph);
  if (!text || isPresentationOnlyPlaceholderParagraph(paragraph)) {
    return;
  }

  const kind = classifyFreeformContentKind(paragraph, forceHeading);
  const tooltips = collectContentTooltips(paragraph);
  const formattedHtml = renderSemanticParagraphHtml(paragraph);
  const previous = page.contentBlocks.at(-1);
  if (previous && previous.kind === kind && kind !== "title") {
    const previousText = cleanExtractedText(previous.text);
    const nextText = cleanExtractedText(text);
    if (previousText !== nextText) {
      previous.text = `${previous.text}\n\n${text}`;
      previous.formattedHtml = [previous.formattedHtml, formattedHtml]
        .filter((value) => value?.trim())
        .join("\n") || undefined;
      previous.tooltips = mergeContentTooltips(previous.tooltips, tooltips);
    }
  } else {
    page.contentBlocks.push({
      kind,
      text,
      ...(formattedHtml ? { formattedHtml } : {}),
      ...(tooltips.length > 0 ? { tooltips } : {}),
    });
  }
  if (!page.pageTitle && kind === "title") {
    page.pageTitle = cleanExtractedText(stripSourceLinkNotes(text));
  }
}

function addFreeformTableBlock(page: ParsedPage, table: TableInfo): void {
  const text = tableToContentText(table);
  if (!text) {
    return;
  }

  page.contentBlocks.push({ kind: "body", text });
}

type RequestedWordSelectColor = "yellow" | "red" | "green" | "blue";

function requestedWordSelectColor(question: WorkingQuestion): RequestedWordSelectColor | null {
  const text = cleanExtractedText(
    question.paragraphs.map((paragraph) => paragraph.text).join(" "),
  );

  if (/בצהוב|צהוב(?:ה|ים|ות)?/u.test(text)) return "yellow";
  if (/באדום|אדום(?:ה|ים|ות)?/u.test(text)) return "red";
  if (/בירוק|ירוק(?:ה|ים|ות)?/u.test(text)) return "green";
  if (/בכחול|כחול(?:ה|ים|ות)?/u.test(text)) return "blue";
  return null;
}

function runMatchesRequestedWordSelectColor(
  run: RunInfo,
  requestedColor: RequestedWordSelectColor,
): boolean {
  const values = [run.style.highlight, run.style.shading, run.style.color]
    .map((value) => String(value ?? "").replace(/^#/u, "").toLowerCase())
    .filter(Boolean);
  const aliases: Record<RequestedWordSelectColor, Set<string>> = {
    yellow: new Set(["yellow", "ffff00", "fff2cc", "ffe699"]),
    red: new Set(["red", "ff0000", "c00000", "980000"]),
    green: new Set(["green", "00ff00", "008000", "00b050", "92d050"]),
    blue: new Set(["blue", "0000ff", "0070c0", "5b9bd5"]),
  };
  return values.some((value) => aliases[requestedColor].has(value));
}

function stripWordSelectAnswerMarkerStyles(style: RunStyle): RunStyle {
  return {
    ...style,
    highlight: null,
    color: null,
    underline: null,
    bold: false,
    shading: null,
  };
}

function parseTrailingBracketPageMarker(
  text: string,
): { leadingText: string; pageNumber: number | null } | null {
  const cleaned = normalizeWhitespace(text);
  const match = cleaned.match(
    /^([\s\S]+?)\s*[\u005B\uFF3B]\s*(?:עמוד|דף)(?:\s*(\d+))?\s*[\u005D\uFF3D]\s*$/u,
  );
  const leadingText = cleanExtractedText(match?.[1] ?? "");
  if (!match || !leadingText) {
    return null;
  }

  const pageNumber = match[2] ? Number.parseInt(match[2], 10) : null;
  return {
    leadingText,
    pageNumber: pageNumber !== null && Number.isFinite(pageNumber) ? pageNumber : null,
  };
}

function attachMarkedPageContextToFreeformWordSelect(
  question: WorkingQuestion,
  pageContextParagraphs: ParagraphInfo[],
): void {
  const typeKey = normalizeQuestionTypeKey(normalizeQuestionType(question.questionType));
  if (!/סימון\s*(?:מילים|טקסט)/u.test(typeKey)) {
    return;
  }

  const questionMarkedWords = detectMarkedPhrases(question.paragraphs, "strict");
  if (questionMarkedWords.length > 0) {
    return;
  }

  const requestedColor = requestedWordSelectColor(question);
  const relevantParagraphs = pageContextParagraphs.flatMap((paragraph) => {
    if (isFreeformGreenHeading(paragraph)) {
      return [];
    }

    const hasRequestedMark = requestedColor
      ? paragraph.runs.some((run) => runMatchesRequestedWordSelectColor(run, requestedColor))
      : detectMarkedPhrases([paragraph], "strict").length > 0;
    if (!hasRequestedMark) {
      return [];
    }

    if (!requestedColor) {
      return [paragraph];
    }

    return [{
      ...paragraph,
      runs: paragraph.runs.map((run) =>
        runMatchesRequestedWordSelectColor(run, requestedColor)
          ? run
          : { ...run, style: stripWordSelectAnswerMarkerStyles(run.style) },
      ),
    }];
  });

  if (relevantParagraphs.length > 0) {
    // Old freeform documents often mark the answer inside the source passage
    // before the question marker. Keep the instruction first, then attach the
    // marked passage so Moodle's word-select question has selectable text.
    question.paragraphs.push(...relevantParagraphs);
  }
}

function isLikelyInlineTeacherAnswer(value: string): boolean {
  const normalized = cleanExtractedText(value);
  if (!normalized) {
    return false;
  }
  if (/^תשובה\s*[:：]/u.test(normalized)) {
    return true;
  }
  if (
    /(?:מילים|שורות|משפטים|חשבו|למשל|לדוגמה|פנו|בחרו|כתבו|הסבירו|נמקו|צטטו|כ־|לפחות|מלל|תמונה|הקלטה|סרטון|אחר)/u.test(
      normalized,
    )
  ) {
    return false;
  }
  return normalized.length <= 100 && /[\p{L}\p{N}]/u.test(normalized);
}

function splitInlineFreeformAnswerAnnotations(
  paragraph: ParagraphInfo,
): { promptParagraph: ParagraphInfo; answerParagraph: ParagraphInfo } | null {
  const sourceText = cleanExtractedText(paragraph.text);
  const answers: string[] = [];
  const promptText = sourceText.replace(
    /\(([^()]{1,120})\)|\[תיבת\s+טקסט\s*[:：]\s*([^\]]+)\]/gu,
    (fullMatch, parenthesized: string | undefined, textBox: string | undefined, offset: number) => {
      const candidate = cleanExtractedText(parenthesized ?? textBox ?? "");
      const precedingText = sourceText.slice(0, offset).trimEnd();
      const followingText = sourceText.slice(offset + fullMatch.length).trimStart();
      if (!textBox && /^\d{1,3}$/u.test(candidate) && followingText) {
        return fullMatch;
      }
      const followsPromptBoundary = /[?؟.!:]$/u.test(precedingText);
      if (!textBox && !followsPromptBoundary && !/^תשובה\s*[:：]/u.test(candidate)) {
        return fullMatch;
      }
      if (!isLikelyInlineTeacherAnswer(candidate)) {
        return fullMatch;
      }
      answers.push(candidate.replace(/^תשובה\s*[:：]\s*/u, ""));
      return "";
    },
  );
  const cleanedPrompt = cleanExtractedText(promptText)
    .replace(/([?؟!])\s*\.\s*$/u, "$1")
    .replace(/\.\s*\.\s*$/u, ".");
  if (!cleanedPrompt || answers.length === 0) {
    return null;
  }

  return {
    promptParagraph: cloneParagraphWithText(paragraph, cleanedPrompt),
    answerParagraph: {
      ...cloneParagraphWithText(
        paragraph,
        `תשובה למורה:\n${uniquePreserveOrder(answers).join("\n")}`,
      ),
      isListItem: false,
    },
  };
}

function splitInlineFreeformAnswerParagraph(
  paragraph: ParagraphInfo,
): { promptParagraph: ParagraphInfo; answerParagraph: ParagraphInfo } | null {
  const annotationSplit = splitInlineFreeformAnswerAnnotations(paragraph);
  if (annotationSplit) {
    return annotationSplit;
  }

  const normalizedText = cleanExtractedText(paragraph.text);
  const labeledAnswerMatch = normalizedText.match(
    /^(.*?)(\(\s*ה?תשובה\s*[:：]\s*.+\))\s*$/u,
  );
  if (labeledAnswerMatch?.[1] && labeledAnswerMatch[2]) {
    return {
      promptParagraph: cloneParagraphWithText(paragraph, cleanExtractedText(labeledAnswerMatch[1])),
      answerParagraph: {
        ...cloneParagraphWithText(paragraph, cleanExtractedText(labeledAnswerMatch[2])),
        isListItem: false,
      },
    };
  }

  const answerColors = new Set([
    ...FREEFORM_ANSWER_COLORS,
    ...FREEFORM_TEACHER_ANSWER_COLORS,
  ]);
  const firstAnswerRunIndex = paragraph.runs.findIndex((run) =>
    answerColors.has(normalizeRunColor(run.style.color)),
  );
  if (firstAnswerRunIndex <= 0) {
    return null;
  }

  const promptRuns = paragraph.runs.slice(0, firstAnswerRunIndex);
  const answerRuns = paragraph.runs.slice(firstAnswerRunIndex);
  const hasUnstyledAnswerText = answerRuns.some(
    (run) =>
      cleanExtractedText(run.text).length > 0 &&
      !answerColors.has(normalizeRunColor(run.style.color)),
  );
  let promptText = cleanExtractedText(promptRuns.map((run) => run.text).join(""));
  let answerText = cleanExtractedText(answerRuns.map((run) => run.text).join(""));
  if (promptText.endsWith("(") && answerText.endsWith(")")) {
    promptText = cleanExtractedText(promptText.slice(0, -1));
    answerText = `(${answerText}`;
  }
  if (!promptText || !answerText || hasUnstyledAnswerText) {
    return null;
  }

  return {
    promptParagraph: {
      ...paragraph,
      text: promptText,
      runs: promptRuns,
    },
    answerParagraph: {
      ...paragraph,
      text: answerText,
      isListItem: false,
      runs: answerRuns,
    },
  };
}

function splitFreeformTeacherAnswerTemplate(question: WorkingQuestion): void {
  if (question.teacherAnswerHtml || freeformTypeKeepsColoredAnswerLines(question.questionType)) {
    return;
  }

  const promptParagraphs: ParagraphInfo[] = [];
  const answerParagraphs: ParagraphInfo[] = [];

  question.paragraphs.forEach((paragraph, index) => {
    const text = cleanExtractedText(paragraph.text);
    const inlineSplit = splitInlineFreeformAnswerParagraph(paragraph);
    if (inlineSplit) {
      promptParagraphs.push(inlineSplit.promptParagraph);
      answerParagraphs.push(inlineSplit.answerParagraph);
      return;
    }
    const isAnswer =
      index > 0 &&
      (isFreeformTeacherAnswerParagraph(paragraph) ||
        isFreeformAnswerParagraph(paragraph) ||
        isStandaloneFreeformTeacherAnswerText(text));

    if (isAnswer) {
      answerParagraphs.push(paragraph);
    } else {
      promptParagraphs.push(paragraph);
    }
  });

  if (promptParagraphs.length === 0 || answerParagraphs.length === 0) {
    return;
  }

  const continuationPromptHtml = question.promptHtml
    ? renderParagraphsAndTablesPromptHtml(promptParagraphs.slice(1), [])
    : renderParagraphsAndTablesPromptHtml(promptParagraphs, []);
  question.promptHtml = [question.promptHtml, continuationPromptHtml]
    .filter((value) => value?.trim())
    .join("\n");
  question.teacherAnswerHtml = renderParagraphsAndTablesPromptHtml(answerParagraphs, []);
  question.paragraphs = promptParagraphs;
}

function shouldParseFreeformMarkedTemplate(
  body: Element,
  hyperlinkTargets: Map<string, string> = new Map(),
  commentTexts: Map<string, string> = new Map(),
): boolean {
  let paragraphCount = 0;
  let tableCount = 0;
  let greenHeadingCount = 0;
  let coloredAnswerCount = 0;
  let teacherAnswerCount = 0;
  let actionPromptCount = 0;
  let questionTypeMarkerCount = 0;

  for (const child of getBodyBlockElements(body)) {
    if (isWordTag(child, "tbl")) {
      tableCount += 1;
      continue;
    }

    if (!isWordTag(child, "p")) {
      continue;
    }

    const paragraph = parseParagraph(child, hyperlinkTargets, commentTexts);
    const text = cleanExtractedText(paragraph.text);
    if (!text) {
      continue;
    }

    paragraphCount += 1;

    if (isFreeformGreenHeading(paragraph)) {
      greenHeadingCount += 1;
    }
    if (isFreeformAnswerParagraph(paragraph)) {
      coloredAnswerCount += 1;
    }
    if (isFreeformTeacherAnswerParagraph(paragraph)) {
      teacherAnswerCount += 1;
    }
    if (looksLikeFreeformActionPrompt(text, paragraph)) {
      actionPromptCount += 1;
    }
    if (normalizeFreeformQuestionTypeMarker(text)) {
      questionTypeMarkerCount += 1;
    }
  }

  if (paragraphCount < 5) {
    return false;
  }

  const hasFreeformStructure =
    greenHeadingCount >= 1 ||
    questionTypeMarkerCount >= 1 ||
    coloredAnswerCount >= 4 ||
    teacherAnswerCount >= 2;

  const hasWorkloadSignals =
    actionPromptCount >= 3 ||
    questionTypeMarkerCount >= 2 ||
    coloredAnswerCount >= 8 ||
    tableCount >= 1;

  const hasCompactFreeformStructure =
    greenHeadingCount >= 1 &&
    (
      questionTypeMarkerCount >= 1 ||
      (actionPromptCount >= 1 && coloredAnswerCount >= 1)
    );

  return hasFreeformStructure && (hasWorkloadSignals || hasCompactFreeformStructure);
}

function extractFreeformMarkedPages(
  body: Element,
  hyperlinkTargets: Map<string, string> = new Map(),
  commentTexts: Map<string, string> = new Map(),
  embeddedImageTargets: Map<string, EmbeddedImageInfo> = new Map(),
): ParsedPage[] {
  const pages: ParsedPage[] = [];
  let currentPage: ParsedPage | null = null;
  let currentQuestion: WorkingQuestion | null = null;
  let pendingQuestionType: string | null = null;
  let pendingQuestionPreamble: ParagraphInfo[] = [];
  let pendingQuestionGroupsContinuations = false;
  let currentPageContextParagraphs: ParagraphInfo[] = [];
  let nextQuestionNumber = 1;
  let tableIndex = 0;

  const ensurePage = (title?: string | null): ParsedPage => {
    if (!currentPage) {
      currentPage = {
        pageNumber: pages.length + 1,
        pageTitle: title ?? null,
        contentBlocks: [],
        questions: [],
      };
      nextQuestionNumber = 1;
    }

    if (title && !currentPage.pageTitle) {
      currentPage.pageTitle = title;
    }

    return currentPage;
  };

  const commitQuestion = (): void => {
    if (!currentQuestion || !currentPage) {
      currentQuestion = null;
      return;
    }

    inferFreeformQuestionTypeFromStructure(currentQuestion);
    attachMarkedPageContextToFreeformWordSelect(
      currentQuestion,
      currentPageContextParagraphs,
    );
    splitFreeformTeacherAnswerTemplate(currentQuestion);

    if (currentQuestion.promptPreamble.length > 0) {
      const typeKey = normalizeQuestionTypeKey(normalizeQuestionType(currentQuestion.questionType));
      const promptParagraphs = /פתוח|שאלת\s*בגרות|פורום|ענן\s*מילים|לוח\s*פתקים/u.test(typeKey)
        ? currentQuestion.paragraphs
        : currentQuestion.paragraphs.slice(0, 1);
      currentQuestion.promptHtml = renderParagraphsAndTablesPromptHtml(
        [...currentQuestion.promptPreamble, ...promptParagraphs],
        [],
      );
    }

    if (hasMeaningfulQuestionContent(currentQuestion)) {
      currentPage.questions.push(...expandColorTemplateQuestion(parseQuestion(currentQuestion)));
    }

    currentQuestion = null;
  };

  const startQuestion = (
    paragraph: ParagraphInfo,
    questionType: string,
    preamble: ParagraphInfo[] = [],
    groupsQuestionLikeContinuations = pendingQuestionGroupsContinuations,
  ): void => {
    const page = ensurePage();
    currentQuestion = createWorkingQuestion(nextQuestionNumber, questionType, -1, -1, []);
    currentQuestion.paragraphs.push(paragraph);
    currentQuestion.promptPreamble = [...preamble];
    currentQuestion.groupsQuestionLikeContinuations = groupsQuestionLikeContinuations;
    currentQuestion.sourceLink = extractParagraphSourceLink(paragraph);
    nextQuestionNumber += 1;
    pendingQuestionType = null;
    pendingQuestionPreamble = [];
    pendingQuestionGroupsContinuations = false;
    void page;
  };

  const commitPendingQuestion = (): void => {
    if (!pendingQuestionType || pendingQuestionPreamble.length === 0) {
      pendingQuestionType = null;
      pendingQuestionPreamble = [];
      pendingQuestionGroupsContinuations = false;
      return;
    }

    const promptParagraph = pendingQuestionPreamble.at(-1)!;
    startQuestion(
      promptParagraph,
      pendingQuestionType,
      pendingQuestionPreamble.slice(0, -1),
    );
    commitQuestion();
  };

  const commitPage = (): void => {
    commitPendingQuestion();
    commitQuestion();
    if (!currentPage) {
      return;
    }

    currentPage.questions = renumberQuestions(currentPage.questions);
    if (currentPage.contentBlocks.length > 0 || currentPage.questions.length > 0) {
      pages.push(currentPage);
    }

    currentPage = null;
    currentPageContextParagraphs = [];
    nextQuestionNumber = 1;
  };

  for (const child of getBodyBlockElements(body)) {
    if (isWordTag(child, "p")) {
      const paragraph = parseParagraph(
        child,
        hyperlinkTargets,
        commentTexts,
        embeddedImageTargets,
      );
      const text = cleanExtractedText(paragraph.text);
      if (!text) {
        continue;
      }

      const markerType = normalizeFreeformQuestionTypeMarker(text);
      if (markerType) {
        commitPendingQuestion();
        commitQuestion();

        let precedingPromptIndex = -1;
        for (
          let index = currentPageContextParagraphs.length - 1;
          index >= Math.max(0, currentPageContextParagraphs.length - 3);
          index -= 1
        ) {
          const candidate = currentPageContextParagraphs[index];
          const candidateText = cleanExtractedText(candidate?.text ?? "");
          if (
            candidateText &&
            (
              looksLikeFreeformActionPrompt(candidateText, candidate) ||
              looksLikeFreeformQuestionSentence(candidateText) ||
              containsEmbeddedFreeformQuestionSentence(candidateText)
            )
          ) {
            precedingPromptIndex = index;
            break;
          }
        }

        const precedingPrompt = precedingPromptIndex >= 0
          ? currentPageContextParagraphs[precedingPromptIndex]
          : null;
        const precedingPromptText = cleanExtractedText(precedingPrompt?.text ?? "");
        let precedingBlockIndex = -1;
        const activePage = currentPage as ParsedPage | null;
        if (precedingPromptText && activePage) {
          for (let index = activePage.contentBlocks.length - 1; index >= 0; index -= 1) {
            if (cleanExtractedText(activePage.contentBlocks[index]?.text ?? "") === precedingPromptText) {
              precedingBlockIndex = index;
              break;
            }
          }
        }

        if (precedingPrompt && precedingBlockIndex >= 0) {
          activePage?.contentBlocks.splice(precedingBlockIndex, 1);
          currentPageContextParagraphs.splice(precedingPromptIndex, 1);
          startQuestion(precedingPrompt, markerType);
          continue;
        }

        pendingQuestionType = markerType;
        pendingQuestionPreamble = [];
        pendingQuestionGroupsContinuations = isGroupedFreeformQuestionMarker(text);
        continue;
      }

      if (isFreeformActivityLabelPlaceholder(text, pendingQuestionType)) {
        continue;
      }

      if (isPresentationOnlyPlaceholderParagraph(paragraph)) {
        continue;
      }

      if (isFreeformGreenHeading(paragraph)) {
        commitPage();
        const title = cleanExtractedText(text);
        const page = ensurePage(title);
        addFreeformParagraphBlock(page, paragraph, true);
        pendingQuestionType = activityQuestionTypeFromHeading(title);
        pendingQuestionPreamble = [];
        pendingQuestionGroupsContinuations = false;
        continue;
      }

      if (pendingQuestionType) {
        if (shouldStartPendingFreeformQuestion(paragraph, pendingQuestionType)) {
          startQuestion(paragraph, pendingQuestionType, pendingQuestionPreamble);
        } else {
          pendingQuestionPreamble.push(paragraph);
        }
        continue;
      }

      const activeQuestion = currentQuestion as WorkingQuestion | null;
      if (
        activeQuestion &&
        (
          shouldAttachQuestionLikeChoiceOption(activeQuestion, paragraph) ||
          shouldAttachGroupedFreeformQuestionContinuation(activeQuestion, paragraph) ||
          shouldAttachFreeformOpenActionContinuation(activeQuestion, paragraph) ||
          shouldAttachFreeformActivityContinuation(activeQuestion, paragraph)
        )
      ) {
        activeQuestion.paragraphs.push(paragraph);
        activeQuestion.sourceLink = activeQuestion.sourceLink ?? extractParagraphSourceLink(paragraph);
        currentQuestion = activeQuestion;
        continue;
      }

      const isQuestionPrompt = looksLikeFreeformActionPrompt(text, paragraph);
      if (isQuestionPrompt) {
        const hasInlineTeacherAnswer = splitInlineFreeformAnswerParagraph(paragraph) !== null;
        const repeatedQuestionType =
          activeQuestion &&
          !hasInlineTeacherAnswer &&
          /חד\s*ברירה|רב\s*ברירה|אמריק|סקר/u.test(
            normalizeQuestionTypeKey(normalizeQuestionType(activeQuestion.questionType)),
          ) &&
          activeQuestion.paragraphs.length > 1
            ? activeQuestion.questionType
            : null;
        commitQuestion();
        startQuestion(paragraph, inferFreeformQuestionType(text, repeatedQuestionType));
        continue;
      }

      if (activeQuestion && shouldAttachParagraphToFreeformQuestion(activeQuestion, paragraph)) {
        activeQuestion.paragraphs.push(paragraph);
        activeQuestion.sourceLink = activeQuestion.sourceLink ?? extractParagraphSourceLink(paragraph);
        currentQuestion = activeQuestion;
        continue;
      }

      commitQuestion();
      addFreeformParagraphBlock(ensurePage(), paragraph);
      currentPageContextParagraphs.push(paragraph);
      continue;
    }

    if (!isWordTag(child, "tbl")) {
      continue;
    }

    const table = parseTableElement(
      child,
      tableIndex,
      false,
      hyperlinkTargets,
      commentTexts,
      embeddedImageTargets,
    );
    tableIndex += 1;

    if (pendingQuestionType && pendingQuestionPreamble.length > 0) {
      const promptParagraph = pendingQuestionPreamble.at(-1)!;
      const preamble = pendingQuestionPreamble.slice(0, -1);
      startQuestion(promptParagraph, pendingQuestionType, preamble);
    }

    const activeQuestion = currentQuestion as WorkingQuestion | null;
    if (activeQuestion) {
      activeQuestion.nestedTables.push(table);
      if (activeQuestion.tableIndex < 0) {
        activeQuestion.tableIndex = table.tableIndex;
      }
      currentQuestion = activeQuestion;
      if (/התאמה|מיון|סידור\s*פריטים/u.test(normalizeQuestionTypeKey(activeQuestion.questionType))) {
        commitQuestion();
      }
      continue;
    }

    addFreeformTableBlock(ensurePage(), table);
    currentPageContextParagraphs.push(...collectNestedTableParagraphs([table]));
  }

  commitPage();
  return pages;
}

function classifyColorTemplateContentKind(paragraph: ParagraphInfo, text: string): ContentBlockKind {
  const normalized = cleanExtractedText(stripSourceLinkNotes(text));
  const hasLink = uniqueNonEmpty(paragraph.hyperlinkUrls ?? []).length > 0;
  const hasBlue = paragraphHasColor(paragraph, COLOR_TEMPLATE_BLUE);
  const hasUnderline = paragraphHasUnderline(paragraph);

  if (hasBlue && !hasUnderline && !hasLink) {
    return "title";
  }

  if (
    (paragraphHasNonDefaultColor(paragraph) || paragraphHasBoldRun(paragraph)) &&
    normalized.length > 0 &&
    normalized.length <= 60
  ) {
    return "instructions";
  }

  return "body";
}

function isPresentationOnlyPlaceholderParagraph(paragraph: ParagraphInfo): boolean {
  const normalized = normalizeUrlsInText(cleanExtractedText(paragraph.text));
  if (!normalized) {
    return false;
  }

  return isDocumentHeaderNoiseText(normalized) ||
    /^איקון(?:\s|$)/u.test(normalized) ||
    /^\[(?:תמונה|סרטון|קישור)\]\s*[:：]?\s*(?:קישור|לינק|חסר)?\s*$/u.test(normalized) ||
    /^(?:לינק|קישור)\s*(?:לסרטון|לתמונה)?\s+חסר\s*$/u.test(normalized) ||
    /^\((?:אני\s+חושב(?:ת)?|הערה|צריך\s+לעשות\s+פה)(?:\s|$)/u.test(normalized) ||
    /^\(מה\s+שבאדום.*מופיע\s+מראש\)\.?$/u.test(normalized);
}

function isStandaloneQuestionSourceParagraph(paragraph: ParagraphInfo): boolean {
  const normalized = normalizeUrlsInText(cleanExtractedText(paragraph.text));
  if (!normalized) {
    return false;
  }

  if (!(normalized.startsWith("(") && normalized.endsWith(")"))) {
    return false;
  }

  return /(משנה תורה|הלכות|שולחן ערוך|ליקוטי|גמרא|משנה|ברכות|ס["׳']?ק|פרק|תורה)/u.test(normalized);
}

function flattenTableToText(table: TableInfo): string {
  return table.rows
    .map((row) =>
      row.cells
        .map((cell) => buildParagraphContentText({ text: cell.text, runs: [], isListItem: false }))
        .filter(Boolean)
        .join(" | "),
    )
    .filter(Boolean)
    .join("\n");
}

function escapeHtml(text: string): string {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;");
}

function renderSemanticRunHtml(run: RunInfo): string {
  let html = escapeHtml(run.text).replace(/\t/gu, "&emsp;").replace(/\n/gu, "<br/>");
  if (!html) {
    return "";
  }

  if (run.style.bold) html = `<strong>${html}</strong>`;
  if (run.style.italic) html = `<em>${html}</em>`;
  if (run.style.underline && run.style.underline.toLowerCase() !== "none") {
    html = `<u>${html}</u>`;
  }
  if (run.style.strike) html = `<s>${html}</s>`;

  const linkUrl = String(run.linkUrl ?? "").trim();
  if (/^https?:\/\//iu.test(linkUrl)) {
    html = `<a href="${escapeHtml(linkUrl)}" target="_blank" rel="noopener noreferrer">${html}</a>`;
  }
  return html;
}

function renderSemanticParagraphHtml(paragraph: ParagraphInfo): string {
  const inlineHtml = paragraph.runs.length > 0
    ? paragraph.runs.map(renderSemanticRunHtml).join("")
    : escapeHtml(paragraph.text).replace(/\n/gu, "<br/>");
  const mainHtml = inlineHtml
    ? paragraph.isListItem
      ? `<ul><li>${inlineHtml}</li></ul>`
      : `<p>${inlineHtml}</p>`
    : "";
  const plainText = normalizeUrlsInText(cleanExtractedText(paragraph.text));
  const missingLinks = uniqueNonEmpty(paragraph.hyperlinkUrls ?? []).filter(
    (url) => !plainText.includes(url) && !isIncidentalSearchHyperlink(url, plainText),
  );
  const linksHtml = missingLinks
    .map(
      (url) =>
        `<p><a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a></p>`,
    )
    .join("\n");
  return [mainHtml, linksHtml].filter(Boolean).join("\n");
}

function renderParagraphsAndTablesPromptHtml(
  paragraphs: ParagraphInfo[],
  tables: TableInfo[],
): string {
  const parts: string[] = [];

  for (const paragraph of paragraphs) {
    const text = buildParagraphContentText(paragraph);
    if (!text) {
      continue;
    }
    parts.push(renderSemanticParagraphHtml(paragraph));
  }

  for (const table of tables) {
    const rowsHtml = table.rows
      .map((row, rowIndex) => {
        const cellsHtml = row.cells
          .map((cell) => renderHtmlTableCell(cleanExtractedText(cell.text), rowIndex === 0))
          .join("");
        return `<tr>${cellsHtml}</tr>`;
      })
      .join("");

    if (rowsHtml) {
      parts.push(`<table style="${RESPONSE_TEMPLATE_TABLE_STYLE}"><tbody>${rowsHtml}</tbody></table>`);
    }
  }

  return parts.join("\n");
}

const RESPONSE_TEMPLATE_TABLE_STYLE =
  "border-collapse:collapse;direction:rtl;text-align:right;border:1px solid #cbd5e1;margin:10px 0;";
const RESPONSE_TEMPLATE_TABLE_CELL_STYLE =
  "border:1px solid #cbd5e1;padding:8px 10px;vertical-align:top;font-family:Assistant,Arial,sans-serif;font-size:18px;line-height:1.5;";
const RESPONSE_TEMPLATE_TABLE_HEADER_STYLE =
  `${RESPONSE_TEMPLATE_TABLE_CELL_STYLE}background-color:#f8fafc;font-weight:700;`;

function renderHtmlTableCell(text: string, isHeader: boolean): string {
  const tagName = isHeader ? "th" : "td";
  const style = isHeader ? RESPONSE_TEMPLATE_TABLE_HEADER_STYLE : RESPONSE_TEMPLATE_TABLE_CELL_STYLE;
  const html = escapeHtml(text).replace(/\n/g, "<br/>") || "&nbsp;";
  return `<${tagName} style="${style}">${html}</${tagName}>`;
}

function isQuestionBuiltFromTrueFalseStatements(question: WorkingQuestion | null): boolean {
  if (!question || question.nestedTables.length > 0) {
    return false;
  }

  const normalizedQuestionType = normalizeQuestionTypeKey(normalizeQuestionType(question.questionType));
  if (!/התאמה/.test(normalizedQuestionType)) {
    return false;
  }

  return parseTrueFalsePairs(question.paragraphs).length > 0;
}

function extractTrueFalsePromptParagraphs(paragraphs: ParagraphInfo[]): ParagraphInfo[] {
  const promptParagraphs: ParagraphInfo[] = [];

  for (const paragraph of paragraphs) {
    const text = normalizeUrlsInText(cleanExtractedText(paragraph.text));
    if (!text) {
      continue;
    }

    if (TRUE_FALSE_PAIR_LINE_REGEX.test(text)) {
      break;
    }

    promptParagraphs.push(paragraph);
  }

  if (promptParagraphs.length > 0) {
    return promptParagraphs;
  }

  return [];
}

function shouldTreatParagraphAsContentAfterTrueFalseQuestion(
  question: WorkingQuestion | null,
  paragraph: ParagraphInfo,
): boolean {
  if (!isQuestionBuiltFromTrueFalseStatements(question)) {
    return false;
  }

  if (paragraphHasHighlight(paragraph, COLOR_TEMPLATE_YELLOW)) {
    return false;
  }

  return paragraphHasColor(paragraph, COLOR_TEMPLATE_BLUE);
}

function isCompletedColorTemplateChoiceQuestion(question: WorkingQuestion): boolean {
  const normalizedType = normalizeQuestionTypeKey(normalizeQuestionType(question.questionType));
  if (!/חד\s*ברירה|רב\s*ברירה|סקר/u.test(normalizedType)) {
    return false;
  }

  const explicitOptions = question.paragraphs
    .slice(1)
    .flatMap((paragraph) => extractOptionEntriesFromParagraph(paragraph))
    .filter((entry) => entry.marker !== null);
  if (explicitOptions.length >= 2) {
    return true;
  }

  return question.paragraphs.slice(1).filter((paragraph) => {
    const text = cleanExtractedText(paragraph.text);
    return text.length > 0 && !/[?؟]\s*$/u.test(text);
  }).length >= 2;
}

function hasColorTemplateResponseArea(question: WorkingQuestion): boolean {
  return (
    question.nestedTables.length > 0 ||
    question.paragraphs.some((paragraph) => isCompletionTemplateParagraph(paragraph))
  );
}

function hasUnclosedQuestionWordBank(question: WorkingQuestion): boolean {
  const text = cleanExtractedText(
    question.paragraphs.map((paragraph) => paragraph.text).join("\n"),
  );
  const markerIndex = text.lastIndexOf("[תרמילון");
  if (markerIndex < 0) {
    return false;
  }

  return !text.slice(markerIndex).includes("]");
}

const COLOR_TEMPLATE_AUTHORING_NOTE_PATTERN =
  /(?:דורשת\s+פירוק|יכולות\s+של\s+המודל|לשים\s+לינק|הערת?\s+הפקה|לטיפול\s+המערכת)/u;

function stripColorTemplateReviewRuns(paragraph: ParagraphInfo): ParagraphInfo {
  const runs = paragraph.runs.filter(
    (run) => normalizeRunColor(run.style.color) !== "ff0000",
  );
  if (runs.length === paragraph.runs.length) {
    return paragraph;
  }

  return {
    ...paragraph,
    text: runs.map((run) => run.text).join(""),
    runs,
  };
}

function isFullyHighlightedColorTemplateAnswer(paragraph: ParagraphInfo): boolean {
  const meaningfulRuns = paragraph.runs.filter((run) => cleanExtractedText(run.text).length > 0);
  return meaningfulRuns.length > 0 && meaningfulRuns.every(
    (run) => normalizeRunColor(run.style.highlight) === COLOR_TEMPLATE_YELLOW,
  );
}

function splitInlineColorTemplateAnswer(
  paragraph: ParagraphInfo,
): { prompt: ParagraphInfo; answer: ParagraphInfo } | null {
  const firstMarkedIndex = paragraph.runs.findIndex(
    (run) =>
      cleanExtractedText(run.text).length > 0 &&
      normalizeRunColor(run.style.highlight) === COLOR_TEMPLATE_YELLOW,
  );
  if (firstMarkedIndex <= 0) {
    return null;
  }

  const promptRuns = paragraph.runs.slice(0, firstMarkedIndex);
  const answerRuns = paragraph.runs.slice(firstMarkedIndex);
  if (
    !cleanExtractedText(promptRuns.map((run) => run.text).join("")) ||
    !cleanExtractedText(answerRuns.map((run) => run.text).join("")) ||
    !answerRuns
      .filter((run) => cleanExtractedText(run.text).length > 0)
      .every((run) => normalizeRunColor(run.style.highlight) === COLOR_TEMPLATE_YELLOW)
  ) {
    return null;
  }

  return {
    prompt: {
      ...paragraph,
      text: promptRuns.map((run) => run.text).join(""),
      runs: promptRuns,
    },
    answer: {
      ...paragraph,
      text: answerRuns.map((run) => run.text).join(""),
      runs: answerRuns,
      isListItem: false,
    },
  };
}

function extractColorTemplateOpenTeacherAnswer(question: WorkingQuestion): void {
  const type = normalizeQuestionTypeKey(normalizeQuestionType(question.questionType));
  if (question.teacherAnswerHtml || !/(?:פתוח|שאלת\s*בגרות)/u.test(type)) {
    return;
  }

  const promptParagraphs: ParagraphInfo[] = [];
  const answerParagraphs: ParagraphInfo[] = [];
  question.paragraphs.forEach((paragraph, index) => {
    const inline = splitInlineColorTemplateAnswer(paragraph);
    if (inline) {
      promptParagraphs.push(inline.prompt);
      answerParagraphs.push(inline.answer);
      return;
    }
    if (index > 0 && isFullyHighlightedColorTemplateAnswer(paragraph)) {
      answerParagraphs.push(paragraph);
      return;
    }
    promptParagraphs.push(paragraph);
  });

  if (promptParagraphs.length === 0 || answerParagraphs.length === 0) {
    return;
  }
  question.paragraphs = promptParagraphs;
  question.teacherAnswerHtml = renderParagraphsAndTablesPromptHtml(answerParagraphs, []);
}

function removeColorTemplateAuthoringNotes(question: WorkingQuestion): void {
  question.paragraphs = question.paragraphs
    .map((paragraph) => {
      const redText = cleanExtractedText(
        paragraph.runs
          .filter((run) => normalizeRunColor(run.style.color) === "ff0000")
          .map((run) => run.text)
          .join(""),
      );
      if (!COLOR_TEMPLATE_AUTHORING_NOTE_PATTERN.test(redText)) {
        return paragraph;
      }

      const runs = paragraph.runs.filter(
        (run) => normalizeRunColor(run.style.color) !== "ff0000",
      );
      return {
        ...paragraph,
        text: runs.map((run) => run.text).join(""),
        runs,
      };
    })
    .filter(
      (paragraph) =>
        cleanExtractedText(paragraph.text).length > 0 ||
        (paragraph.embeddedImages?.length ?? 0) > 0,
    );
}

function looksLikeColorTemplateContentHeading(paragraph: ParagraphInfo): boolean {
  const text = cleanExtractedText(paragraph.text);
  if (!text || text.length > 140 || /[?؟]\s*$/u.test(text)) {
    return false;
  }

  if (paragraphHasColor(paragraph, COLOR_TEMPLATE_BLUE)) {
    return true;
  }

  if (
    /^(?:(?:\d+|[א-ת])\s*[.)]\s*)?(?:סיכום|הבנת\s+מהלך|פירוש|פרוש|אסיף|מבנה|הבנה|העמקה|תשובת\s+הגמרא)(?:\s|[:：]|$)/u.test(
      text,
    )
  ) {
    return true;
  }

  return (
    paragraphHasBoldRun(paragraph) &&
    !/^(?:כתבו|הסבירו|נמקו|פרטו|ציינו|השיבו|מלאו|השלימו|סמנו|בחרו|התאימו)(?:\s|$)/u.test(
      text,
    )
  );
}

function shouldTreatParagraphAsContentAfterColorTemplateQuestion(
  question: WorkingQuestion | null,
  paragraph: ParagraphInfo,
): boolean {
  if (!question || paragraphHasHighlight(paragraph, COLOR_TEMPLATE_YELLOW)) {
    return false;
  }

  // A word bank can continue after a physical Word page break. Until its
  // closing bracket is read, headings and bold labels still belong to the
  // active question rather than to the following learning-content section.
  if (hasUnclosedQuestionWordBank(question)) {
    return false;
  }

  const normalizedQuestionType = normalizeQuestionTypeKey(
    normalizeQuestionType(question.questionType),
  );
  const openQuestionAlreadyHasAnswer =
    /(?:פתוח|שאלת\s*בגרות)/u.test(normalizedQuestionType) &&
    question.paragraphs.slice(1).some(
      (candidate) =>
        isFullyHighlightedColorTemplateAnswer(candidate) ||
        splitInlineColorTemplateAnswer(candidate) !== null,
    );
  if (openQuestionAlreadyHasAnswer) {
    return true;
  }

  if (shouldTreatParagraphAsContentAfterTrueFalseQuestion(question, paragraph)) {
    return true;
  }

  if (shouldTreatNarrativeParagraphAsContentAfterCompletedQuestion(question, paragraph)) {
    return true;
  }

  const paragraphText = cleanExtractedText(paragraph.text);
  if (
    question.paragraphs.length > 0 &&
    /^(?:\d+|[א-ת])\s*[.)]\s*(?:סיכום|הבנה|מבנה|העמקה|תשובת\s+הגמרא)(?:\s|[:：]|$)/u.test(
      paragraphText,
    )
  ) {
    return true;
  }

  if (
    isCompletedColorTemplateChoiceQuestion(question) &&
    (paragraphHasColor(paragraph, COLOR_TEMPLATE_BLUE) ||
      /^(?:\d+|[א-ת])\s*[.)]\s*(?:סיכום|הבנה|מבנה|העמקה|תשובת\s+הגמרא)(?:\s|[:：]|$)/u.test(
        cleanExtractedText(paragraph.text),
      ) ||
      shouldTreatNarrativeParagraphAsContentAfterCompletedQuestion(question, paragraph))
  ) {
    return true;
  }

  return (
    hasColorTemplateResponseArea(question) &&
    looksLikeColorTemplateContentHeading(paragraph)
  );
}

function splitTrailingInlineColorTemplateQuestionMarker(
  paragraph: ParagraphInfo,
): { paragraph: ParagraphInfo | null; section: Extract<ColorTemplateSection, { kind: "question" }> } | null {
  if (paragraph.runs.length < 2) {
    return null;
  }

  let markerStartRun = paragraph.runs.length;
  for (let index = paragraph.runs.length - 1; index >= 0; index -= 1) {
    const run = paragraph.runs[index];
    const highlighted = normalizeRunColor(run.style.highlight) === COLOR_TEMPLATE_YELLOW;
    const blue = normalizeRunColor(run.style.color) === COLOR_TEMPLATE_BLUE;
    if (!highlighted || !blue) {
      break;
    }
    markerStartRun = index;
  }

  if (markerStartRun === paragraph.runs.length || markerStartRun === 0) {
    return null;
  }

  const markerText = cleanExtractedText(
    paragraph.runs.slice(markerStartRun).map((run) => run.text).join(""),
  );
  const section = resolveColorTemplateSection(markerText);
  if (!section || section.kind !== "question") {
    return null;
  }

  const leadingRuns = paragraph.runs.slice(0, markerStartRun).map((run) => ({
    ...run,
    style: { ...run.style },
  }));
  const leadingText = cleanExtractedText(leadingRuns.map((run) => run.text).join(""));
  return {
    paragraph: leadingText
      ? {
          ...paragraph,
          text: leadingText,
          runs: leadingRuns,
        }
      : null,
    section,
  };
}

function shouldTreatUnhighlightedColorTemplateSection(
  paragraph: ParagraphInfo,
  section: ColorTemplateSection,
  text: string,
): boolean {
  const normalized = normalizeColorTemplateHeading(text);
  if (section.kind === "content") {
    return (
      /^אסיף$/u.test(normalized) ||
      /^סיכום(?:\s|[:：]|$)/u.test(normalized)
    );
  }

  if (section.kind !== "question") {
    return false;
  }

  if (/^שאלת\s*בגרות/u.test(normalized)) {
    return paragraphHasColor(paragraph, COLOR_TEMPLATE_BLUE) || paragraphHasBoldRun(paragraph);
  }

  return /^(?:שאל(?:ה|ת|ות)\s+התאמה|טבלה\s*פתוחה)$/u.test(normalized);
}

function questionTypeUsesTableResponseTemplate(questionType: string | null): boolean {
  const normalized = normalizeQuestionTypeKey(normalizeQuestionType(questionType));
  return /טבלה\s*פתוחה/.test(normalized);
}

function questionTypeUsesOpenCompletionResponseTemplate(questionType: string | null): boolean {
  const normalized = normalizeQuestionTypeKey(normalizeQuestionType(questionType));
  return /פתוח/u.test(normalized) || /שאלת\s*בגרות/u.test(normalized);
}

function shouldUseNestedTableAsOpenResponseTemplate(question: WorkingQuestion): boolean {
  if (
    !questionTypeUsesOpenCompletionResponseTemplate(question.questionType) ||
    question.nestedTables.length === 0
  ) {
    return false;
  }

  const promptText = normalizeQuestionTypeKey(
    question.paragraphs
      .map((paragraph) => normalizeUrlsInText(cleanExtractedText(paragraph.text)))
      .filter(Boolean)
      .join(" "),
  );
  const asksToCompleteTable =
    /(?:השלימו|מלאו|שבצו|השלמת)\b/u.test(promptText) ||
    /(?:טבלה|תרשים|כאמד["״']?ט)/u.test(promptText);
  const hasExplicitAnswerColumn = question.nestedTables.some((table) => {
    const headerTexts = table.rows[0]?.cells
      .map((cell) => normalizeQuestionTypeKey(cleanExtractedText(cell.text)))
      .filter(Boolean) ?? [];
    const hasAnswerHeader = headerTexts.some((value) =>
      /^(?:תשובה|מענה|תשובת\s+התלמיד)$/u.test(value),
    );
    const hasBlankResponseCell = table.rows.slice(1).some((row) =>
      row.cells.some((cell) => cleanExtractedText(cell.text).length === 0),
    );
    return hasAnswerHeader && hasBlankResponseCell;
  });
  if (!asksToCompleteTable && !hasExplicitAnswerColumn) {
    return false;
  }

  return question.nestedTables.some((table) =>
    table.rows.some((row) =>
      row.cells.some((cell) => cleanExtractedText(cell.text).length === 0),
    ),
  );
}

function isCompletionTemplateParagraph(paragraph: ParagraphInfo): boolean {
  const text = normalizeUrlsInText(cleanExtractedText(paragraph.text));
  return /_{3,}|\u2026/u.test(text);
}

function isLabeledResponseTemplateText(text: string): boolean {
  const normalized = normalizeUrlsInText(cleanExtractedText(text));
  if (!normalized) {
    return false;
  }

  return /(תשובה|תשובות|מקום\s*לתשובה)\s*[:：]/u.test(normalized) && /_{3,}|\u2026|\.{4,}/u.test(normalized);
}

function isStandaloneFreeformTeacherAnswerText(text: string): boolean {
  const normalized = normalizeUrlsInText(cleanExtractedText(text));
  if (!normalized) {
    return false;
  }

  return /^\(?\s*(?:ה?תשובה|תשובות|דוגמאות?\s+לתשובות?\s+אפשריות)(?:\s+למורה)?\s*[:：]/u.test(
    normalized,
  );
}

function splitInlineResponseTemplateParagraph(
  paragraph: ParagraphInfo,
): { promptParagraph: ParagraphInfo | null; templateParagraph: ParagraphInfo | null } | null {
  const text = normalizeUrlsInText(cleanExtractedText(paragraph.text));
  if (!text) {
    return null;
  }

  const introMatch = text.match(/מלאו\s+את\s+תשובתכם\s+בתבנית\s+הבאה\s*[:：]?/u);
  if (introMatch?.index != null) {
    const splitIndex = introMatch.index + introMatch[0].length;
    const promptText = cleanExtractedText(text.slice(0, splitIndex));
    const templateText = cleanExtractedText(text.slice(splitIndex));
    if (templateText && isLabeledResponseTemplateText(templateText)) {
      return {
        promptParagraph: promptText ? cloneParagraphWithText(paragraph, promptText) : null,
        templateParagraph: cloneParagraphWithText(paragraph, templateText),
      };
    }
  }

  const fieldMatch = text.match(/(?:תשובה|תשובות|מקום\s*לתשובה)\s*[:：]\s*[_\u2026. ]{3,}/u);
  if (fieldMatch?.index != null && fieldMatch.index > 0) {
    const promptText = cleanExtractedText(text.slice(0, fieldMatch.index));
    const templateText = cleanExtractedText(text.slice(fieldMatch.index));
    if (promptText && templateText) {
      return {
        promptParagraph: cloneParagraphWithText(paragraph, promptText),
        templateParagraph: cloneParagraphWithText(paragraph, templateText),
      };
    }
  }

  return null;
}

function splitLabeledResponseTemplateParagraphs(
  paragraphs: ParagraphInfo[],
): { promptParagraphs: ParagraphInfo[]; templateParagraphs: ParagraphInfo[] } | null {
  for (let index = 0; index < paragraphs.length; index += 1) {
    const paragraph = paragraphs[index];
    const inlineSplit = splitInlineResponseTemplateParagraph(paragraph);
    if (inlineSplit) {
      return {
        promptParagraphs: [
          ...paragraphs.slice(0, index),
          ...(inlineSplit.promptParagraph ? [inlineSplit.promptParagraph] : []),
        ],
        templateParagraphs: [
          ...(inlineSplit.templateParagraph ? [inlineSplit.templateParagraph] : []),
          ...paragraphs.slice(index + 1),
        ],
      };
    }

    if (index > 0 && isLabeledResponseTemplateText(paragraph.text)) {
      return {
        promptParagraphs: paragraphs.slice(0, index),
        templateParagraphs: paragraphs.slice(index),
      };
    }
  }

  return null;
}

function splitOpenCompletionPromptAndTemplateParagraphs(
  paragraphs: ParagraphInfo[],
): { promptParagraphs: ParagraphInfo[]; templateParagraphs: ParagraphInfo[] } | null {
  if (paragraphs.length < 2) {
    return null;
  }

  const templateParagraphs = paragraphs.slice(1);
  if (!templateParagraphs.some(isCompletionTemplateParagraph)) {
    return null;
  }

  return {
    promptParagraphs: paragraphs.slice(0, 1),
    templateParagraphs,
  };
}

function applyOpenCompletionResponseTemplate(question: WorkingQuestion): void {
  if (!questionTypeUsesOpenCompletionResponseTemplate(question.questionType)) {
    return;
  }

  const split =
    splitLabeledResponseTemplateParagraphs(question.paragraphs) ??
    splitOpenCompletionPromptAndTemplateParagraphs(question.paragraphs);
  if (!split) {
    return;
  }

  question.promptHtml = renderParagraphsAndTablesPromptHtml(split.promptParagraphs, []);
  question.responseTemplateHtml = renderParagraphsAndTablesPromptHtml(
    split.templateParagraphs,
    [],
  );
  question.paragraphs = split.promptParagraphs;
}

function applyQuestionResponseTemplates(question: WorkingQuestion): void {
  if (
    !question.responseTemplateHtml &&
    (
      questionTypeUsesTableResponseTemplate(question.questionType) ||
      shouldUseNestedTableAsOpenResponseTemplate(question)
    ) &&
    question.nestedTables.length > 0
  ) {
    question.promptHtml = renderParagraphsAndTablesPromptHtml(question.paragraphs, []);
    question.responseTemplateHtml = renderParagraphsAndTablesPromptHtml([], question.nestedTables);
  }

  if (!question.responseTemplateHtml) {
    applyOpenCompletionResponseTemplate(question);
  }

  if (
    !question.promptHtml &&
    question.nestedTables.length > 0 &&
    !questionTypeUsesNestedTablesAsStructuredAnswers(question.questionType)
  ) {
    question.promptHtml = renderParagraphsAndTablesPromptHtml(question.paragraphs, question.nestedTables);
  }
}

function questionTypeUsesNestedTablesAsStructuredAnswers(questionType: string | null): boolean {
  const normalized = normalizeQuestionTypeKey(normalizeQuestionType(questionType));
  return (
    questionTypeUsesTableResponseTemplate(questionType) ||
    /התאמ(?:ה|ת)|מיון|מילוי\s*טבלה|טבלת\s*מיון|גרירה\s*ושחרור\s*לטבלה|סידור\s*פריטים|נכון(?:(?:\s*או\s*)|(?:\s*[/\\]\s*))?לא\s*נכון/u.test(normalized)
  );
}

function addColorTemplateParagraphBlock(
  page: ParsedPage,
  paragraph: ParagraphInfo,
  forcedKind?: ContentBlockKind,
  presentation?: ContentBlockPresentation,
): void {
  if (isPresentationOnlyPlaceholderParagraph(paragraph)) {
    return;
  }

  const text = buildParagraphContentText(paragraph);
  const embeddedImages = paragraph.embeddedImages ?? [];
  if (!text && embeddedImages.length === 0) {
    return;
  }

  const kind = forcedKind ?? classifyColorTemplateContentKind(paragraph, text);
  const tooltips = collectContentTooltips(paragraph);
  const formattedHtml = renderSemanticParagraphHtml(paragraph);
  page.contentBlocks.push({
    kind,
    presentation,
    text,
    ...(formattedHtml ? { formattedHtml } : {}),
    ...(tooltips.length > 0 ? { tooltips } : {}),
    ...(embeddedImages.length > 0
      ? { embeddedImages: embeddedImages.map((image) => ({ ...image })) }
      : {}),
  });

  if (!page.pageTitle && kind === "title") {
    page.pageTitle = cleanExtractedText(stripSourceLinkNotes(text));
  }
}

function addColorTemplateTableBlock(
  page: ParsedPage,
  table: TableInfo,
  forcedKind: ContentBlockKind = "body",
  presentation?: ContentBlockPresentation,
): void {
  const text = flattenTableToText(table);
  if (!text) {
    return;
  }

  const embeddedImages = collectTableEmbeddedImages(table);
  const formattedHtml = renderParagraphsAndTablesPromptHtml([], [table]);
  page.contentBlocks.push({
    kind: forcedKind,
    presentation,
    text,
    ...(formattedHtml ? { formattedHtml } : {}),
    ...(embeddedImages.length > 0
      ? { embeddedImages: embeddedImages.map((image) => ({ ...image })) }
      : {}),
  });
}

function classifyBracketTemplateContentKind(
  paragraph: ParagraphInfo,
  text: string,
  paragraphIndexInSection: number,
): ContentBlockKind {
  const normalized = cleanExtractedText(stripSourceLinkNotes(text));
  if (/^(?:הנחיה|הנחיות|שימו לב|חשוב)\b/u.test(normalized)) {
    return "instructions";
  }

  if (
    paragraphHasColor(paragraph, COLOR_TEMPLATE_BLUE) &&
    !paragraphHasUnderline(paragraph) &&
    uniqueNonEmpty(paragraph.hyperlinkUrls ?? []).length === 0
  ) {
    return "title";
  }

  if (
    paragraphIndexInSection === 0 &&
    normalized.length > 0 &&
    normalized.length <= 80 &&
    !/^https?:\/\//i.test(normalized)
  ) {
    return "title";
  }

  return "body";
}

function collectContentTooltips(
  paragraph: ParagraphInfo,
): NonNullable<ContentBlock["tooltips"]> {
  const tooltips: NonNullable<ContentBlock["tooltips"]> = [];
  let activeTooltip = "";
  let activeText = "";

  const flush = (): void => {
    const text = normalizeWhitespace(activeText);
    const tooltip = normalizeWhitespace(activeTooltip);
    if (text && tooltip) {
      tooltips.push({ text, tooltip });
    }
    activeTooltip = "";
    activeText = "";
  };

  const tooltipParts = (value: string | null | undefined): string[] =>
    uniqueNonEmpty(
      String(value ?? "")
        .split(/\r?\n/u)
        .map((part) => normalizeWhitespace(part)),
    );
  const canonicalTooltip = (parts: string[]): string =>
    [...parts].sort((left, right) => right.length - left.length)[0] ?? "";

  let activeParts: string[] = [];
  for (const run of paragraph.runs) {
    const parts = tooltipParts(run.tooltip);
    const tooltip = canonicalTooltip(parts);
    if (!tooltip) {
      flush();
      activeParts = [];
      continue;
    }

    if (activeTooltip) {
      const sharesDefinition = parts.some((part) => activeParts.includes(part));
      if (!sharesDefinition) {
        flush();
        activeParts = [];
      }
    }
    activeParts = uniqueNonEmpty([...activeParts, ...parts]);
    activeTooltip = canonicalTooltip(activeParts);
    activeText += run.text;
  }
  flush();

  return mergeContentTooltips(tooltips);
}

function mergeContentTooltips(
  ...groups: Array<ContentBlock["tooltips"]>
): NonNullable<ContentBlock["tooltips"]> {
  const merged: NonNullable<ContentBlock["tooltips"]> = [];
  const seen = new Set<string>();

  for (const tooltip of groups.flatMap((group) => group ?? [])) {
    const text = normalizeWhitespace(tooltip.text);
    const value = normalizeWhitespace(tooltip.tooltip);
    const key = `${text}\u0000${value}`;
    if (!text || !value || seen.has(key)) {
      continue;
    }
    seen.add(key);
    merged.push({ text, tooltip: value });
  }

  return merged;
}

function addBracketTemplateParagraphBlock(
  page: ParsedPage,
  paragraph: ParagraphInfo,
  paragraphIndexInSection: number,
  forcedKind?: ContentBlockKind,
  presentation?: ContentBlockPresentation,
): boolean {
  if (isPresentationOnlyPlaceholderParagraph(paragraph)) {
    return false;
  }

  const text = buildParagraphContentText(paragraph);
  const embeddedImages = paragraph.embeddedImages ?? [];
  if (!text && embeddedImages.length === 0) {
    return false;
  }

  if (
    paragraphHasHighlight(paragraph, COLOR_TEMPLATE_MAGENTA) &&
    /^שיעור\s+[\d.]+\s+.*\s+עמוד\s+\d+$/u.test(cleanExtractedText(text))
  ) {
    return false;
  }

  const kind = forcedKind ?? classifyBracketTemplateContentKind(
    paragraph,
    text,
    paragraphIndexInSection,
  );
  const tooltips = collectContentTooltips(paragraph);
  const formattedHtml = renderSemanticParagraphHtml(paragraph);
  const contentBlock: ContentBlock = {
    kind,
    presentation,
    text,
    ...(formattedHtml ? { formattedHtml } : {}),
    ...(tooltips.length > 0 ? { tooltips } : {}),
    ...(embeddedImages.length > 0
      ? { embeddedImages: embeddedImages.map((image) => ({ ...image })) }
      : {}),
  };
  const fixedPlaceholder = page.contentBlocks.at(-1);
  if (
    fixedPlaceholder?.renderWhenEmpty === true
    && !fixedPlaceholder.text.trim()
    && fixedPlaceholder.presentation === presentation
  ) {
    page.contentBlocks[page.contentBlocks.length - 1] = {
      ...contentBlock,
      renderWhenEmpty: true,
    };
  } else {
    page.contentBlocks.push(contentBlock);
  }

  if (!page.pageTitle && kind === "title") {
    page.pageTitle = cleanExtractedText(stripSourceLinkNotes(text));
  }

  return true;
}

function appendWorkingQuestionEmbeddedImages(
  question: WorkingQuestion,
  paragraph: ParagraphInfo,
): void {
  for (const image of paragraph.embeddedImages ?? []) {
    if (
      question.embeddedImages.some(
        (candidate) => candidate.relationshipId === image.relationshipId,
      )
    ) {
      continue;
    }
    question.embeddedImages.push({ ...image });
  }
}

function appendQuestionSupplementHtml(
  question: WorkingQuestion,
  field: QuestionSupplementField,
  fragmentHtml: string,
): void {
  const fragment = fragmentHtml.trim();
  if (!fragment) {
    return;
  }

  question[field] = [question[field], fragment]
    .filter((value) => value?.trim())
    .join("\n");
}

function removeDuplicateGeneratedPageTitleBlock(page: ParsedPage): void {
  const firstBlock = page.contentBlocks[0];
  if (!firstBlock || firstBlock.kind !== "title") {
    return;
  }

  const match = cleanExtractedText(firstBlock.text).match(/^כותרת\s*[:：]\s*(.+)$/u);
  const title = cleanExtractedText(match?.[1] ?? "");
  if (!title) {
    return;
  }

  const duplicateTitleIndex = page.contentBlocks.findIndex(
    (block, index) =>
      index > 0 &&
      block.kind === "title" &&
      cleanExtractedText(stripSourceLinkNotes(block.text)) === title,
  );
  if (duplicateTitleIndex < 0) {
    return;
  }

  page.contentBlocks.shift();
  page.pageTitle = title;
}

function mergeQuotedSectionTitleWithAttribution(page: ParsedPage): void {
  for (let index = 0; index < page.contentBlocks.length - 1; index += 1) {
    const block = page.contentBlocks[index];
    const attribution = page.contentBlocks[index + 1];
    const quoteText = cleanExtractedText(block.text);
    const attributionText = cleanExtractedText(attribution.text);
    const looksLikeAttribution =
      /^\([^()]{3,180}\)[.!]?$/u.test(attributionText) ||
      /^(?:מקור|מתוך)\s*[:：]/u.test(attributionText);
    const looksLikeQuotedHeading =
      quoteText.length >= 24 &&
      /["“”״]/u.test(quoteText);

    if (
      block.presentation !== "sectionTitle" ||
      (attribution.presentation != null && attribution.presentation !== "mishnaSource") ||
      !looksLikeQuotedHeading ||
      !looksLikeAttribution
    ) {
      continue;
    }

    page.contentBlocks.splice(index, 2, {
      ...block,
      kind: "source",
      presentation: "mishnaSource",
      text: `${block.text}\n${attribution.text}`,
      formattedHtml: [block.formattedHtml, attribution.formattedHtml]
        .filter((value) => value?.trim())
        .join("\n") || undefined,
      tooltips: mergeContentTooltips(block.tooltips, attribution.tooltips),
      embeddedImages: uniqueEmbeddedImages([
        ...(block.embeddedImages ?? []),
        ...(attribution.embeddedImages ?? []),
      ]),
    });
  }
}

function addFixedEmptyTemplateBlock(
  page: ParsedPage,
  section: ColorTemplateSection,
): void {
  if (section.kind !== "content" || !section.renderWhenEmpty || !section.presentation) {
    return;
  }
  page.contentBlocks.push({
    kind: section.contentKind ?? "body",
    presentation: section.presentation,
    text: "",
    renderWhenEmpty: true,
  });
}

function extractBracketTemplatePages(
  body: Element,
  hyperlinkTargets: Map<string, string> = new Map(),
  commentTexts: Map<string, string> = new Map(),
  embeddedImageTargets: Map<string, EmbeddedImageInfo> = new Map(),
): ParsedPage[] {
  const pages: ParsedPage[] = [];
  let currentPage: ParsedPage | null = null;
  let currentSection: BracketTemplateSection = { kind: "content" };
  let currentQuestion: WorkingQuestion | null = null;
  let nextPageNumber = 1;
  let nextQuestionNumber = 1;
  let contentParagraphIndexInSection = 0;
  let tableIndex = 0;
  const hasExplicitPageMarkers = getBodyBlockElements(body).some((child) => {
    if (!isWordTag(child, "p")) {
      return false;
    }
    return Boolean(
      parseBracketPageMarker(
        parseParagraph(child, hyperlinkTargets, commentTexts).text,
      ),
    );
  });

  const ensurePage = (explicitPageNumber?: number | null): ParsedPage => {
    if (!currentPage) {
      const pageNumber = explicitPageNumber ?? nextPageNumber;
      currentPage = {
        pageNumber,
        pageTitle: null,
        contentBlocks: [],
        questions: [],
      };
      nextPageNumber = Math.max(nextPageNumber, pageNumber + 1);
    }

    return currentPage;
  };

  const commitQuestion = (): void => {
    if (!currentPage || !currentQuestion) {
      currentQuestion = null;
      return;
    }

    splitFreeformTeacherAnswerTemplate(currentQuestion);

    if (
      questionTypeUsesTableResponseTemplate(currentQuestion.questionType) &&
      currentQuestion.nestedTables.length > 0
    ) {
      currentQuestion.promptHtml = renderParagraphsAndTablesPromptHtml(currentQuestion.paragraphs, []);
      currentQuestion.responseTemplateHtml = renderParagraphsAndTablesPromptHtml(
        [],
        currentQuestion.nestedTables,
      );
    }

    applyOpenCompletionResponseTemplate(currentQuestion);

    if (isQuestionBuiltFromTrueFalseStatements(currentQuestion)) {
      const promptParagraphs = extractTrueFalsePromptParagraphs(currentQuestion.paragraphs);
      if (promptParagraphs.length > 0) {
        currentQuestion.promptHtml = renderParagraphsAndTablesPromptHtml(promptParagraphs, []);
      }
    }

    if (
      currentPage.contentBlocks.some(
        (block) =>
          block.presentation === "practiceExam" ||
          (
            block.presentation === "segmentTitle" &&
            /שאלת\s+בגרות/u.test(cleanExtractedText(block.text))
          ),
      ) &&
      /^שאלה\s+פתוחה$/u.test(
        normalizeQuestionTypeKey(normalizeQuestionType(currentQuestion.questionType)),
      )
    ) {
      currentQuestion.questionType = "שאלת בגרות";
    }

    if (hasMeaningfulQuestionContent(currentQuestion)) {
      currentPage.questions.push(...expandColorTemplateQuestion(parseQuestion(currentQuestion)));
    }

    currentQuestion = null;
  };

  const commitPage = (): void => {
    commitQuestion();
    if (!currentPage) {
      return;
    }

    mergeQuotedSectionTitleWithAttribution(currentPage);
    removeDuplicateGeneratedPageTitleBlock(currentPage);
    currentPage.questions = renumberQuestions(currentPage.questions);

    if (currentPage.contentBlocks.length > 0 || currentPage.questions.length > 0) {
      pages.push(currentPage);
    }

    currentPage = null;
    currentSection = { kind: "content" };
    nextQuestionNumber = 1;
    contentParagraphIndexInSection = 0;
  };

  const startQuestionSection = (questionType: string): void => {
    const page = ensurePage();
    currentSection = { kind: "question", questionType };
    currentQuestion = createWorkingQuestion(nextQuestionNumber, questionType, -1, -1, []);
    currentQuestion.sourceLink = null;
    currentQuestion.promptHtml = null;
    nextQuestionNumber += 1;
    contentParagraphIndexInSection = 0;
    void page;
  };

  for (const child of getBodyBlockElements(body)) {
    if (isWordTag(child, "p")) {
      const paragraph = parseParagraph(
        child,
        hyperlinkTargets,
        commentTexts,
        embeddedImageTargets,
      );
      const text = normalizeWhitespace(paragraph.text);
      if (!text && (paragraph.embeddedImages?.length ?? 0) === 0) {
        continue;
      }

      if (isPresentationOnlyPlaceholderParagraph(paragraph)) {
        continue;
      }

      const pageMarker = text ? parseBracketPageMarker(text) : null;
      if (pageMarker) {
        commitPage();
        ensurePage(pageMarker.pageNumber);
        currentSection = { kind: "content" };
        contentParagraphIndexInSection = 0;
        continue;
      }

      const trailingPageMarker = text ? parseTrailingBracketPageMarker(text) : null;
      if (trailingPageMarker) {
        const leadingParagraph = cloneParagraphWithText(
          paragraph,
          trailingPageMarker.leadingText,
        );
        if (currentSection.kind === "question" && currentQuestion) {
          currentQuestion.paragraphs.push(leadingParagraph);
          appendWorkingQuestionEmbeddedImages(currentQuestion, leadingParagraph);
          currentQuestion.sourceLink =
            currentQuestion.sourceLink ?? extractParagraphSourceLink(leadingParagraph);
        } else if (currentSection.kind === "questionSupplement" && currentQuestion) {
          appendQuestionSupplementHtml(
            currentQuestion,
            currentSection.field,
            renderParagraphsAndTablesPromptHtml([leadingParagraph], []),
          );
        } else if (currentSection.kind === "content") {
          const page = ensurePage();
          addBracketTemplateParagraphBlock(
            page,
            leadingParagraph,
            contentParagraphIndexInSection,
            currentSection.contentKind,
            currentSection.presentation,
          );
        }
        commitPage();
        ensurePage(trailingPageMarker.pageNumber);
        currentSection = { kind: "content" };
        contentParagraphIndexInSection = 0;
        continue;
      }

      const leadingTemplateParagraph = parseLeadingBracketTemplateParagraph(paragraph);
      if (leadingTemplateParagraph) {
        const { section, paragraph: remainderParagraph } = leadingTemplateParagraph;
        if (section.kind === "questionSupplement") {
          if (currentQuestion) {
            appendQuestionSupplementHtml(
              currentQuestion,
              section.field,
              renderParagraphsAndTablesPromptHtml([remainderParagraph], []),
            );
            currentSection = section;
          }
          continue;
        }

        commitQuestion();
        currentQuestion = null;
        currentSection = section;
        contentParagraphIndexInSection = 0;
        if (section.kind === "question") {
          startQuestionSection(section.questionType);
          const startedQuestion = currentQuestion as WorkingQuestion | null;
          startedQuestion?.paragraphs.push(remainderParagraph);
          if (startedQuestion) {
            appendWorkingQuestionEmbeddedImages(startedQuestion, remainderParagraph);
            startedQuestion.sourceLink =
              startedQuestion.sourceLink ?? extractParagraphSourceLink(remainderParagraph);
          }
        } else if (section.kind === "content") {
          const page = ensurePage();
          addFixedEmptyTemplateBlock(page, section);
          if (
            addBracketTemplateParagraphBlock(
              page,
              remainderParagraph,
              contentParagraphIndexInSection,
              section.contentKind,
              section.presentation,
            )
          ) {
            contentParagraphIndexInSection += 1;
          }
        }
        continue;
      }

      const bracketTag = text ? parseBracketTag(text) : null;
      const normalizedBracketTag = bracketTag ? normalizeBracketSectionTag(bracketTag) : null;
      const activeTrueFalse = currentQuestion as WorkingQuestion | null;
      const isTrueFalseAnswerLine = !bracketTag &&
        /^(?:נכון\s*\/\s*לא\s*נכון|לא\s*נכון\s*\/\s*נכון)\s*[.]?$/u.test(text) &&
        /נכון/u.test(activeTrueFalse?.questionType ?? "") &&
        (activeTrueFalse?.paragraphs.length ?? 0) > 0;
      const nextSection = text && !isTrueFalseAnswerLine
        ? resolveBracketTemplateSection(text) ?? resolveLooseBracketTemplateSection(text)
        : null;
      const activePage = currentPage as ParsedPage | null;
      const startsMishnaAnalysisPage = Boolean(
        !hasExplicitPageMarkers &&
        normalizedBracketTag === "כותרת משנה" &&
        activePage?.contentBlocks.some((block) => block.presentation === "mishnaSource") &&
        activePage?.contentBlocks.some((block) => block.presentation === "mishnaCommentary") &&
        activePage?.questions.some((question) =>
          /^סימון\s+מילים$/u.test(
            normalizeQuestionTypeKey(normalizeQuestionType(question.questionType)),
          ),
        ),
      );
      const startsPracticeExamPage = Boolean(
        activePage?.contentBlocks.some((block) => block.presentation === "gather") &&
        (
          (nextSection?.kind === "question" && /^שאלת\s+בגרות/u.test(nextSection.questionType)) ||
          (nextSection?.kind === "content" && nextSection.presentation === "practiceExam")
        ),
      );
      const isImplicitPageStart = Boolean(
        bracketTag !== null &&
        (
          (!hasExplicitPageMarkers && normalizedBracketTag === "כותרת מקטע") ||
          normalizedBracketTag === "כותרת ראשית" ||
          startsMishnaAnalysisPage ||
          startsPracticeExamPage
        ),
      );
      if (
        isImplicitPageStart &&
        activePage &&
        (activePage.contentBlocks.length > 0 || activePage.questions.length > 0 || currentQuestion)
      ) {
        commitPage();
      }

      if (nextSection) {
        if (nextSection.kind === "questionSupplement") {
          currentSection = currentQuestion ? nextSection : { kind: "ignore" };
          contentParagraphIndexInSection = 0;
          continue;
        }

        let precedingPromptBlock: ContentBlock | null = null;
        const pageBeforeSectionChange = currentPage as ParsedPage | null;
        if (nextSection.kind === "question" && pageBeforeSectionChange) {
          for (
            let index = pageBeforeSectionChange.contentBlocks.length - 1;
            index >= Math.max(0, pageBeforeSectionChange.contentBlocks.length - 3);
            index -= 1
          ) {
            const candidate = pageBeforeSectionChange.contentBlocks[index];
            const candidateText = cleanExtractedText(candidate?.text ?? "");
            if (
              candidateText &&
              candidate.presentation !== "video" &&
              candidate.presentation !== "audio" &&
              candidate.kind !== "source" &&
              candidate.presentation !== "segmentTitle" &&
              candidate.presentation !== "sectionTitle" &&
              candidate.presentation !== "pageTitle" &&
              (
                looksLikeFreeformQuestionSentence(candidateText) ||
                containsEmbeddedFreeformQuestionSentence(candidateText)
              )
            ) {
              precedingPromptBlock = candidate;
              pageBeforeSectionChange.contentBlocks.splice(index, 1);
              break;
            }
          }
        }

        if (
          currentSection.kind === "content" &&
          currentSection.presentation === "instructions" &&
          contentParagraphIndexInSection === 0 &&
          nextSection.kind === "content" &&
          nextSection.presentation === "pageBody"
        ) {
          ensurePage();
          continue;
        }

        commitQuestion();
        currentQuestion = null;
        currentSection = nextSection;
        contentParagraphIndexInSection = 0;
        if (nextSection.kind === "question") {
          startQuestionSection(nextSection.questionType);
          const startedQuestion = currentQuestion as WorkingQuestion | null;
          if (precedingPromptBlock && startedQuestion) {
            const promptParagraph = cloneParagraphWithText(paragraph, precedingPromptBlock.text);
            startedQuestion.paragraphs.push(promptParagraph);
            startedQuestion.promptHtml = precedingPromptBlock.formattedHtml ??
              renderParagraphsAndTablesPromptHtml([promptParagraph], []);
          }
        } else if (nextSection.kind === "content") {
          const page = ensurePage();
          addFixedEmptyTemplateBlock(page, nextSection);
        }
        continue;
      }

      if (!currentPage) {
        continue;
      }

      if (currentSection.kind === "ignore") {
        continue;
      }

      if (currentSection.kind === "questionSupplement") {
        if (currentQuestion) {
          appendQuestionSupplementHtml(
            currentQuestion,
            currentSection.field,
            renderParagraphsAndTablesPromptHtml([paragraph], []),
          );
        }
        continue;
      }

      if (currentSection.kind === "question") {
        let activeQuestion = currentQuestion as WorkingQuestion | null;
        if (
          activeQuestion &&
          (isPresentationOnlyPlaceholderParagraph(paragraph) ||
            isStandaloneQuestionSourceParagraph(paragraph))
        ) {
          continue;
        }
        if (
          activeQuestion &&
          shouldTreatNarrativeParagraphAsContentAfterCompletedQuestion(activeQuestion, paragraph)
        ) {
          commitQuestion();
          currentSection = {
            kind: "content",
            contentKind: "body",
            presentation: "pageBody",
          };
          currentQuestion = null;
          contentParagraphIndexInSection = 0;
          if (
            addBracketTemplateParagraphBlock(
              currentPage,
              paragraph,
              contentParagraphIndexInSection,
              "body",
              "pageBody",
            )
          ) {
            contentParagraphIndexInSection += 1;
          }
          continue;
        }
        if (activeQuestion && shouldSplitRepeatedChoiceQuestion(activeQuestion, paragraph)) {
          const repeatedQuestionType = activeQuestion.questionType;
          commitQuestion();
          currentQuestion = createWorkingQuestion(nextQuestionNumber, repeatedQuestionType, -1, -1, []);
          nextQuestionNumber += 1;
          activeQuestion = currentQuestion;
        }
        if (shouldTreatParagraphAsContentAfterTrueFalseQuestion(activeQuestion, paragraph)) {
          commitQuestion();
          currentSection = { kind: "content" };
          currentQuestion = null;
          if (addBracketTemplateParagraphBlock(currentPage, paragraph, contentParagraphIndexInSection)) {
            contentParagraphIndexInSection += 1;
          }
          continue;
        }
        if (
          activeQuestion &&
          /^(?:בשיעור\s+הבא|להמשך\s+הלמידה|לסיום\s+השיעור)(?:\s|[:：\-–—]|$)/u.test(
            cleanExtractedText(paragraph.text),
          )
        ) {
          commitQuestion();
          currentSection = {
            kind: "content",
            contentKind: "body",
            presentation: "pageBody",
          };
          currentQuestion = null;
          contentParagraphIndexInSection = 0;
          if (
            addBracketTemplateParagraphBlock(
              currentPage,
              paragraph,
              contentParagraphIndexInSection,
              "body",
              "pageBody",
            )
          ) {
            contentParagraphIndexInSection += 1;
          }
          continue;
        }
        if (activeQuestion) {
          activeQuestion.paragraphs.push(paragraph);
          appendWorkingQuestionEmbeddedImages(activeQuestion, paragraph);
          activeQuestion.sourceLink =
            activeQuestion.sourceLink ?? extractParagraphSourceLink(paragraph);
        }
        continue;
      }

      if (addBracketTemplateParagraphBlock(
        currentPage,
        paragraph,
        contentParagraphIndexInSection,
        currentSection.contentKind,
        currentSection.presentation,
      )) {
        contentParagraphIndexInSection += 1;
        if (
          currentSection.kind === "content" &&
          (
            currentSection.presentation === "pageTitle" ||
            currentSection.presentation === "segmentTitle" ||
            currentSection.presentation === "sectionTitle"
          )
        ) {
          currentSection = { kind: "content" };
          contentParagraphIndexInSection = 1;
        }
      }
      continue;
    }

    if (!isWordTag(child, "tbl")) {
      continue;
    }

    const table = parseTableElement(
      child,
      tableIndex,
      false,
      hyperlinkTargets,
      commentTexts,
      embeddedImageTargets,
    );
    tableIndex += 1;

    if (!currentPage) {
      continue;
    }

    if (currentSection.kind === "ignore") {
      continue;
    }

    if (currentSection.kind === "questionSupplement") {
      if (currentQuestion) {
        appendQuestionSupplementHtml(
          currentQuestion,
          currentSection.field,
          renderParagraphsAndTablesPromptHtml([], [table]),
        );
      }
      continue;
    }

    if (currentSection.kind === "question") {
      const activeQuestion = currentQuestion as WorkingQuestion | null;
      if (activeQuestion) {
        activeQuestion.nestedTables.push(table);
        if (activeQuestion.tableIndex < 0) {
          activeQuestion.tableIndex = table.tableIndex;
        }
      }
      continue;
    }

    addColorTemplateTableBlock(
      currentPage,
      table,
      currentSection.kind === "content" ? currentSection.contentKind ?? "body" : "body",
      currentSection.kind === "content" ? currentSection.presentation : undefined,
    );
    contentParagraphIndexInSection += 1;
  }

  commitPage();
  return pages;
}

function extractColorCodedTemplatePages(
  body: Element,
  hyperlinkTargets: Map<string, string> = new Map(),
  commentTexts: Map<string, string> = new Map(),
  embeddedImageTargets: Map<string, EmbeddedImageInfo> = new Map(),
): ParsedPage[] {
  const pages: ParsedPage[] = [];
  let currentPage: ParsedPage | null = null;
  let currentSection: ColorTemplateSection = { kind: "content" };
  let currentQuestion: WorkingQuestion | null = null;
  let hasSeenPageMarker = false;
  let nextQuestionNumber = 1;
  let tableIndex = 0;
  let pendingGatherQuestionLead: Array<{
    paragraph: ParagraphInfo;
    block: ContentBlock;
  }> = [];

  const ensurePage = (): ParsedPage => {
    if (!currentPage) {
      currentPage = {
        pageNumber: pages.length + 1,
        pageTitle: null,
        contentBlocks: [],
        questions: [],
      };
    }

    return currentPage;
  };

  const commitQuestion = (): void => {
    if (!currentPage || !currentQuestion) {
      currentQuestion = null;
      return;
    }

    removeColorTemplateAuthoringNotes(currentQuestion);
    extractColorTemplateOpenTeacherAnswer(currentQuestion);

    if (
      questionTypeUsesTableResponseTemplate(currentQuestion.questionType) &&
      currentQuestion.nestedTables.length > 0
    ) {
      currentQuestion.promptHtml = renderParagraphsAndTablesPromptHtml(currentQuestion.paragraphs, []);
      currentQuestion.responseTemplateHtml = renderParagraphsAndTablesPromptHtml(
        [],
        currentQuestion.nestedTables,
      );
    }

    applyOpenCompletionResponseTemplate(currentQuestion);

    if (isQuestionBuiltFromTrueFalseStatements(currentQuestion)) {
      const promptParagraphs = extractTrueFalsePromptParagraphs(currentQuestion.paragraphs);
      if (promptParagraphs.length > 0) {
        currentQuestion.promptHtml = renderParagraphsAndTablesPromptHtml(promptParagraphs, []);
      }
    }

    if (hasMeaningfulQuestionContent(currentQuestion)) {
      currentPage.questions.push(...expandColorTemplateQuestion(parseQuestion(currentQuestion)));
    }

    currentQuestion = null;
  };

  const commitPage = (): void => {
    commitQuestion();
    if (!currentPage) {
      return;
    }

    currentPage.questions = renumberQuestions(currentPage.questions);

    if (currentPage.contentBlocks.length > 0 || currentPage.questions.length > 0) {
      pages.push(currentPage);
    }

    currentPage = null;
    currentSection = { kind: "content" };
    nextQuestionNumber = 1;
    pendingGatherQuestionLead = [];
  };

  const startQuestionSection = (questionType: string): void => {
    const page = ensurePage();
    currentSection = { kind: "question", questionType };
    currentQuestion = createWorkingQuestion(nextQuestionNumber, questionType, -1, -1, []);
    currentQuestion.sourceLink = null;
    currentQuestion.promptHtml = null;
    nextQuestionNumber += 1;
    void page;
  };

  for (const child of getBodyBlockElements(body)) {
    if (isWordTag(child, "p")) {
      const rawParagraph = parseParagraph(
        child,
        hyperlinkTargets,
        commentTexts,
        embeddedImageTargets,
      );
      const rawText = cleanExtractedText(rawParagraph.text);
      if (hasSeenPageMarker && rawText && isColorTemplatePostLessonReviewHeading(rawText)) {
        commitPage();
        break;
      }
      const paragraph = stripColorTemplateReviewRuns(rawParagraph);
      const text = cleanExtractedText(paragraph.text);
      if (!text && (paragraph.embeddedImages?.length ?? 0) === 0) {
        continue;
      }

      if (text && isColorCodedPageMarkerParagraph(paragraph)) {
        const markerText = normalizeColorTemplateHeading(text);
        const markerSection = resolveColorTemplateSection(markerText);
        commitPage();
        hasSeenPageMarker = true;
        const page = ensurePage();
        if (markerSection?.kind === "content") {
          currentSection = markerSection;
          addFixedEmptyTemplateBlock(page, markerSection);
          page.pageTitle = markerText;
        }
        continue;
      }

      if (!hasSeenPageMarker) {
        continue;
      }

      const inlineQuestionMarker = splitTrailingInlineColorTemplateQuestionMarker(paragraph);
      if (inlineQuestionMarker) {
        const page = ensurePage();
        if (inlineQuestionMarker.paragraph) {
          if (currentSection.kind === "question" && currentQuestion) {
            currentQuestion.paragraphs.push(inlineQuestionMarker.paragraph);
            appendWorkingQuestionEmbeddedImages(currentQuestion, inlineQuestionMarker.paragraph);
            currentQuestion.sourceLink =
              currentQuestion.sourceLink ?? extractParagraphSourceLink(inlineQuestionMarker.paragraph);
          } else if (currentSection.kind === "content") {
            addColorTemplateParagraphBlock(
              page,
              inlineQuestionMarker.paragraph,
              currentSection.contentKind,
              currentSection.presentation,
            );
          }
        }
        commitQuestion();
        startQuestionSection(inlineQuestionMarker.section.questionType);
        pendingGatherQuestionLead = [];
        continue;
      }

      const activeQuestion = currentQuestion as WorkingQuestion | null;
      const activeQuestionHasPayload = Boolean(
        activeQuestion &&
        (activeQuestion.paragraphs.length > 0 || activeQuestion.nestedTables.length > 0),
      );
      const startsImplicitAssifMatchingQuestion = Boolean(
        text &&
        /^חלק\s+[אבג]\s+של\s+הסוגיה(?:\s|[-–—:]|$)/u.test(
          normalizeColorTemplateHeading(text),
        ) &&
        paragraphHasBoldRun(paragraph) &&
        (
          (currentSection.kind === "content" && currentSection.presentation === "gather") ||
          (
            currentSection.kind === "question" &&
            /התאמה/u.test(currentSection.questionType) &&
            activeQuestionHasPayload
          )
        )
      );
      if (startsImplicitAssifMatchingQuestion) {
        commitQuestion();
        startQuestionSection("התאמה");
        const startedQuestion = currentQuestion as WorkingQuestion | null;
        if (startedQuestion) {
          startedQuestion.paragraphs.push(paragraph);
          appendWorkingQuestionEmbeddedImages(startedQuestion, paragraph);
          startedQuestion.sourceLink = extractParagraphSourceLink(paragraph);
        }
        pendingGatherQuestionLead = [];
        continue;
      }

      const nextSection = text ? resolveColorTemplateSection(text) : null;
      if (
        nextSection &&
        (paragraphHasHighlight(paragraph, COLOR_TEMPLATE_YELLOW) ||
          shouldTreatUnhighlightedColorTemplateSection(paragraph, nextSection, text))
      ) {
        const gatherQuestionLead =
          nextSection.kind === "question" &&
          currentSection.kind === "content" &&
          currentSection.presentation === "gather"
            ? [...pendingGatherQuestionLead]
            : [];
        if (gatherQuestionLead.length > 0) {
          const leadBlocks = new Set(gatherQuestionLead.map((entry) => entry.block));
          const page = ensurePage();
          page.contentBlocks = page.contentBlocks.filter((block) => !leadBlocks.has(block));
          if (!page.contentBlocks.some((block) => block.presentation === "gather")) {
            page.contentBlocks.push({
              kind: "body",
              presentation: "gather",
              text: "",
              renderWhenEmpty: true,
            });
          }
        }
        commitQuestion();
        currentQuestion = null;
        currentSection = nextSection;
        if (nextSection.kind === "question") {
          startQuestionSection(nextSection.questionType);
          const startedQuestion = currentQuestion as WorkingQuestion | null;
          if (startedQuestion) {
            for (const entry of gatherQuestionLead) {
              startedQuestion.promptPreamble.push(entry.paragraph);
              appendWorkingQuestionEmbeddedImages(startedQuestion, entry.paragraph);
              startedQuestion.sourceLink =
                startedQuestion.sourceLink ?? extractParagraphSourceLink(entry.paragraph);
            }
          }
        } else if (nextSection.kind === "content") {
          addFixedEmptyTemplateBlock(ensurePage(), nextSection);
        }
        pendingGatherQuestionLead = [];
        continue;
      }

      const page = ensurePage();

      if (currentSection.kind === "ignore") {
        continue;
      }

      if (currentSection.kind === "question") {
        let activeQuestion = currentQuestion as WorkingQuestion | null;
        if (
          activeQuestion &&
          (isPresentationOnlyPlaceholderParagraph(paragraph) ||
            isStandaloneQuestionSourceParagraph(paragraph))
        ) {
          continue;
        }
        if (shouldTreatParagraphAsContentAfterColorTemplateQuestion(activeQuestion, paragraph)) {
          commitQuestion();
          currentSection = { kind: "content" };
          currentQuestion = null;
          addColorTemplateParagraphBlock(page, paragraph);
          continue;
        }
        if (activeQuestion && shouldSplitRepeatedChoiceQuestion(activeQuestion, paragraph)) {
          const repeatedQuestionType = activeQuestion.questionType;
          commitQuestion();
          currentQuestion = createWorkingQuestion(nextQuestionNumber, repeatedQuestionType, -1, -1, []);
          nextQuestionNumber += 1;
          activeQuestion = currentQuestion;
        }
        if (activeQuestion) {
          activeQuestion.paragraphs.push(paragraph);
          appendWorkingQuestionEmbeddedImages(activeQuestion, paragraph);
          activeQuestion.sourceLink =
            activeQuestion.sourceLink ?? extractParagraphSourceLink(paragraph);
        }
        continue;
      }

      const previousBlockCount = page.contentBlocks.length;
      addColorTemplateParagraphBlock(
        page,
        paragraph,
        currentSection.kind === "content" ? currentSection.contentKind : undefined,
        currentSection.kind === "content" ? currentSection.presentation : undefined,
      );
      if (
        currentSection.kind === "content" &&
        currentSection.presentation === "gather" &&
        page.contentBlocks.length > previousBlockCount
      ) {
        const addedBlock = page.contentBlocks[page.contentBlocks.length - 1];
        if (addedBlock) {
          pendingGatherQuestionLead.push({ paragraph, block: addedBlock });
        }
      }
      continue;
    }

    if (!isWordTag(child, "tbl")) {
      continue;
    }

    const table = parseTableElement(
      child,
      tableIndex,
      false,
      hyperlinkTargets,
      commentTexts,
      embeddedImageTargets,
    );
    tableIndex += 1;

    const tableText = cleanExtractedText(
      table.rows.flatMap((row) => row.cells.map((cell) => cell.text)).join(" "),
    );
    if (hasSeenPageMarker && isColorTemplatePostLessonReviewHeading(tableText)) {
      commitPage();
      break;
    }

    if (!hasSeenPageMarker) {
      continue;
    }

    const page = ensurePage();

    if (currentSection.kind === "ignore") {
      continue;
    }

    if (currentSection.kind === "question") {
      const activeQuestion = currentQuestion as WorkingQuestion | null;
      if (activeQuestion) {
        activeQuestion.nestedTables.push(table);
        if (activeQuestion.tableIndex < 0) {
          activeQuestion.tableIndex = table.tableIndex;
        }
      }
      continue;
    }

    addColorTemplateTableBlock(
      page,
      table,
      currentSection.kind === "content" ? currentSection.contentKind ?? "body" : "body",
      currentSection.kind === "content" ? currentSection.presentation : undefined,
    );
  }

  commitPage();
  return pages;
}

function removeColorCodedIntroSegment(pages: ParsedPage[]): ParsedPage[] {
  const firstPage = pages[0];
  const firstPageText = firstPage
    ? [
        firstPage.pageTitle ?? "",
        ...firstPage.contentBlocks.map((block) => block.text),
      ].join(" ")
    : "";
  const firstPageIsTeacherOnly = Boolean(
    firstPage &&
    firstPage.questions.length === 0 &&
    /(?:מדריך|הנחיות?)\s+למורה|לשימוש\s+המורה/u.test(firstPageText),
  );
  const retainedPages = firstPageIsTeacherOnly ? pages.slice(1) : pages;

  return retainedPages.map((page, index) => ({
    ...page,
    pageNumber: index + 1,
  }));
}

function isLegacyMapDragQuestionWithoutData(question: ParsedQuestion): boolean {
  const type = normalizeQuestionTypeKey(normalizeQuestionType(question.questionType));
  const text = cleanExtractedText(question.questionText ?? "");
  const hasStructuredData =
    (question.parsed.pairs?.length ?? 0) > 0 ||
    (question.parsed.items?.length ?? 0) > 0;

  return (
    !hasStructuredData &&
    /^(?:התאמה|מיון)$/u.test(type) &&
    /(?:מפה|תמונה)/u.test(text) &&
    /(?:גררו|גרירה|התבוננו)/u.test(text)
  );
}

function standaloneContentSourceUrl(block: ContentBlock): string | null {
  const text = normalizeUrlsInText(cleanExtractedText(stripSourceLinkNotes(block.text)));
  const url = extractUrl(text);
  if (!url) {
    return null;
  }

  const residue = cleanExtractedText(text.replace(url, ""));
  return residue ? null : url;
}

/**
 * Old free-form authoring files sometimes place a resource URL immediately
 * after an image-drag instruction. The URL belongs to the question, but the
 * legacy parser sees it as page content because the authoring file contains no
 * actual image or drag labels. Preserve the resource with the question and
 * report the unsupported interaction accurately instead of inventing pairs.
 */
function attachLegacyQuestionResources(pages: ParsedPage[]): ParsedPage[] {
  return pages.map((page) => {
    const unresolvedQuestions = page.questions.filter(isLegacyMapDragQuestionWithoutData);
    const sourceCandidates = page.contentBlocks
      .map((block, index) => ({ index, url: standaloneContentSourceUrl(block) }))
      .filter((candidate): candidate is { index: number; url: string } => Boolean(candidate.url));

    if (unresolvedQuestions.length !== 1 || sourceCandidates.length !== 1) {
      return page;
    }

    const target = unresolvedQuestions[0];
    const source = sourceCandidates[0];
    return {
      ...page,
      contentBlocks: page.contentBlocks.filter((_, index) => index !== source.index),
      questions: page.questions.map((question) =>
        question === target
          ? {
              ...question,
              questionType: "גרירה לתוך תמונה",
              sourceLink: question.sourceLink ?? source.url,
            }
          : question,
      ),
    };
  });
}

function classifyContentKind(text: string): ContentBlockKind {
  if (/כותרת/.test(text)) {
    return "title";
  }
  if (/הנחיות/.test(text)) {
    return "instructions";
  }
  if (/תוכן/.test(text) && text.length <= 10) {
    return "unknown";
  }
  return "body";
}

function maybeExtractPageTitle(text: string): string | null {
  const normalized = cleanExtractedText(text);
  if (!/כותרת/.test(normalized)) {
    return null;
  }

  const match = normalized.match(/כותרת\s*:?\s*(.+)$/);
  if (!match || !match[1]) {
    return null;
  }

  const value = cleanExtractedText(match[1]);
  if (!value || /\(אם יש\)|\bאם יש\b/.test(value)) {
    return null;
  }
  return value;
}

function stripSourceLinkNotes(text: string): string {
  return text.replace(/\*[^*\n]*\*/g, " ");
}

function isIncidentalSearchHyperlink(url: string, paragraphText: string): boolean {
  const normalizedUrl = url.trim();
  const normalizedText = cleanExtractedText(paragraphText);
  if (normalizedText.length < 30) {
    return false;
  }

  return /(?:^|\/\/)(?:www\.)?(?:google\.[^/]+\/search|bing\.com\/search|search\.yahoo\.com\/search)(?:[/?#]|$)/iu.test(
    normalizedUrl,
  );
}

function isEditorialProductionNote(text: string): boolean {
  const normalized = cleanExtractedText(text);
  return Boolean(normalized) && !stripEditorialProductionNotes(normalized);
}

function stripEditorialProductionNotes(text: string): string {
  let normalized = cleanExtractedText(text);
  normalized = normalized.replace(
    /\(\s*לכתוב\s+כמילה\s+חמה\s*[:：]\s*([^()]{1,400})\)\s*/gu,
    "($1) ",
  );
  normalized = normalized.replace(
    /\(\s*(?:לצוות\s+(?:ה?מודל|הפיתוח|העיצוב)|הערה\s+לצוות|לטובת\s+עיצוב\s+הדף)[^()]{0,400}\)\s*/gu,
    " ",
  );
  const inlineInstructions = [
    /(?:לצוות\s+(?:ה?מודל|הפיתוח|העיצוב)|הערה\s+לצוות)\s*[:：\-]?\s*קטע\s+זה\s+יופיע\s+אחרי\s+שאלה\s+\d+\s*/gu,
    /(?:לצוות\s+(?:ה?מודל|הפיתוח|העיצוב)|הערה\s+לצוות)\s*[:：\-]?\s*(?:מבקשת\s+)?גם\s+להטמיע\s*,?\s*גם\s+לצרף\s+קישור\s+ולכתוב\s+את\s+המקור\s*/gu,
    /(?:לצוות\s+(?:ה?מודל|הפיתוח|העיצוב)|הערה\s+לצוות)\s*[:：\-]?\s*להטמיע\s+את\s+התמונה\s+ולצרף\s+גם\s+את\s+פרטיה\s+ואת\s+הקישור\s+למקור\s+התמונה\s*/gu,
    /(?:לצוות\s+(?:ה?מודל|הפיתוח|העיצוב)|הערה\s+לצוות)\s*[:：\-]?\s*להטמיע\s+את\s+התמונות\s+ולצרף\s+תחתיהן\s+את\s+הפרטים\s+והקישור\s+למקור\s*/gu,
    /(?:לצוות\s+(?:ה?מודל|הפיתוח|העיצוב)|הערה\s+לצוות)\s*[:：\-]?\s*יש\s+לשלב\s+רשימה\s+נפתחת\s+ולערבב\s+בכל\s+פעם\s+את\s+[^\s]+\s+האפשרויות\s*/gu,
  ];
  for (const instruction of inlineInstructions) {
    normalized = normalized.replace(instruction, " ");
  }
  const leadingEditorial = normalized.match(
    /^\s*(?:[([{]\s*)?(?:לצוות\s+(?:ה?מודל|הפיתוח|העיצוב)|הערה\s+לצוות|לטובת\s+עיצוב\s+הדף)\s*[:：\-]?\s*/u,
  );
  if (leadingEditorial) {
    const remainder = normalized.slice(leadingEditorial[0].length);
    const contentPrefix = remainder.match(
      /^גוף\s+התוכן\s+לשאלה\s+\d+\s*(?:[*•/|:：\-]\s*)*/u,
    );
    if (!contentPrefix) {
      return "";
    }
    normalized = remainder.slice(contentPrefix[0].length);
  }
  normalized = normalized.replace(
    /\s+(?:לצוות\s+(?:ה?מודל|הפיתוח|העיצוב)|הערה\s+לצוות|לטובת\s+עיצוב\s+הדף)(?:\s|[:：\-]|$)[\s\S]*$/u,
    "",
  );
  return cleanExtractedText(normalized);
}

function buildParagraphContentText(paragraph: ParagraphInfo): string {
  const text = normalizeUrlsInText(cleanExtractedText(paragraph.text));
  const missingUrls = uniqueNonEmpty(paragraph.hyperlinkUrls ?? []).filter(
    (url) => !text.includes(url) && !isIncidentalSearchHyperlink(url, text),
  );
  return [text, ...missingUrls].filter(Boolean).join("\n");
}

function buildCellContentText(cell: CellInfo): string {
  return cell.paragraphs.map(buildParagraphContentText).filter(Boolean).join("\n");
}

function maybeDeriveStandaloneParagraphTitle(text: string): string | null {
  const normalized = cleanExtractedText(stripSourceLinkNotes(text));
  if (!normalized) {
    return null;
  }
  if (normalized.length > 120) {
    return null;
  }
  if (/[.!?]\s*$/u.test(normalized)) {
    return null;
  }
  return normalized;
}

function extractParagraphSourceLink(paragraph: ParagraphInfo): string | null {
  const hyperlinkUrl = uniqueNonEmpty(paragraph.hyperlinkUrls ?? [])[0] ?? null;
  if (hyperlinkUrl) {
    return hyperlinkUrl;
  }

  return extractUrl(normalizeUrlsInText(stripSourceLinkNotes(paragraph.text)));
}

function extractCellSourceLink(valueCell: CellInfo | null, fallbackText: string | null = null): string | null {
  if (valueCell) {
    for (const paragraph of valueCell.paragraphs) {
      const sourceLink = extractParagraphSourceLink(paragraph);
      if (sourceLink) {
        return sourceLink;
      }
    }
  }

  return fallbackText ? extractUrl(normalizeUrlsInText(stripSourceLinkNotes(fallbackText))) : null;
}

function isSourceLinkText(text: string): boolean {
  return /^קישור\s*למקור/u.test(cleanExtractedText(text));
}

function tableToContentText(table: TableInfo): string {
  return table.rows
    .map((row) =>
      row.cells
        .map((cell) => buildCellContentText(cell))
        .filter(Boolean)
        .join(" | "),
    )
    .filter(Boolean)
    .join("\n");
}

function parseContentCell(cell: CellInfo): { blocks: ContentBlock[]; pageTitle: string | null } {
  const blocks: ContentBlock[] = [];
  let pageTitle: string | null = null;

  for (const block of cell.blocks) {
    const rawText =
      block.kind === "paragraph"
        ? buildParagraphContentText(block.paragraph)
        : tableToContentText(block.table);
    const text = stripEditorialProductionNotes(rawText);
    const embeddedImages = block.kind === "paragraph"
      ? block.paragraph.embeddedImages ?? []
      : collectTableEmbeddedImages(block.table);
    if (!text && embeddedImages.length === 0) {
      continue;
    }

    if (text === "תוכן") {
      continue;
    }

    const kind = text ? classifyContentKind(text) : "body";
    const tooltips =
      block.kind === "paragraph"
        ? collectContentTooltips(block.paragraph)
        : [];
    const formattedHtml = block.kind === "paragraph"
      ? renderSemanticParagraphHtml(block.paragraph)
      : "";
    blocks.push({
      kind,
      text,
      ...(formattedHtml ? { formattedHtml } : {}),
      ...(tooltips.length > 0 ? { tooltips } : {}),
      ...(embeddedImages.length > 0
        ? { embeddedImages: uniqueEmbeddedImages(embeddedImages).map((image) => ({ ...image })) }
        : {}),
    });

    if (!pageTitle) {
      pageTitle = maybeExtractPageTitle(text);
    }
  }

  return { blocks, pageTitle };
}

function parseContentOnlyTable(table: TableInfo): PageTableParseResult {
  const contentBlocks: ContentBlock[] = [];
  let pageTitle: string | null = null;

  for (const row of table.rows) {
    for (const cell of row.cells) {
      const parsed = parseContentCell(cell);
      contentBlocks.push(...parsed.blocks);
      if (!pageTitle && parsed.pageTitle) {
        pageTitle = parsed.pageTitle;
      }
    }
  }

  return {
    pageTitle,
    contentBlocks,
    questions: [],
  };
}

function normalizeQuestionType(value: string | null): string | null {
  if (!value) {
    return null;
  }

  const normalized = cleanExtractedText(value).replace(/\s+/g, " ");
  if (!normalized) {
    return null;
  }

  if (QUESTION_TYPE_PLACEHOLDER.test(normalized) || normalized === "בחרפריט.") {
    return null;
  }

  if (normalized.startsWith("בחרפריט")) {
    return "בחר פריט.";
  }

  if (/^(?:שאלה\s*)?פתוחה$/u.test(normalized)) {
    return "שאלה פתוחה";
  }

  if (/^שאלת\s*סקר$/u.test(normalized)) {
    return "סקר";
  }

  if (/^moe\s*marker$/iu.test(normalized) || /^(?:סימון\s+)?(?:כאמד|קמד)\s*["״׳']?\s*ט$/u.test(normalized)) {
    return "MOE Marker";
  }

  if (/^התאמ(?:ה|ת)(?:\s+בין)?\s*פריטים(?:\s*[-–—:].*)?$/u.test(normalized)) {
    return "התאמה";
  }

  if (/^לוח\s*שיתופי$/u.test(normalized)) {
    return "לוח פתקים";
  }

  if (/^(?:h5p|hp5)\s*ציר\s*זמן$/iu.test(normalized)) {
    return "h5p ציר זמן";
  }

  if (/^h5p\s*תמונה\s*חמה$/iu.test(normalized)) {
    return "h5p תמונה חמה";
  }

  if (/^h5p\s*גרירה\s*ושחרור$/iu.test(normalized)) {
    return "h5p גרירה ושחרור";
  }

  if (/^h5p\s*מציאת\s*אזור$/iu.test(normalized)) {
    return "h5p מציאת אזור";
  }

  return normalized;
}

function extractQuestionTypeFromText(text: string): string | null {
  const normalized = cleanExtractedText(text);
  if (!/סוג\s*שאלה/.test(normalized)) {
    return null;
  }

  const match = normalized.match(/סוג\s*שאלה\s*(?::|：|-|–|—)?\s*(.+)$/u);
  return normalizeQuestionType(match?.[1] ?? null);
}

function parseQuestionStart(text: string): { questionNumber: number; rest: string } | null {
  const normalized = cleanExtractedText(text).replace(/^[\[\(\{'"״]+\s*/, "");
  const match = normalized.match(/^(\d{1,3})\s*(?:[\.\)]|-|–|—)\s*(.*)$/u);
  if (!match) {
    return null;
  }

  const number = Number.parseInt(match[1], 10);
  if (!Number.isFinite(number)) {
    return null;
  }

  return { questionNumber: number, rest: match[2] ?? "" };
}

function parseBareQuestionNumber(text: string): number | null {
  const normalized = cleanExtractedText(text);
  const match = normalized.match(/^(\d{1,3})$/);
  if (!match) {
    return null;
  }

  const number = Number.parseInt(match[1], 10);
  return Number.isFinite(number) ? number : null;
}

function parseQuestionNumberLabel(text: string): { hasLabel: boolean; questionNumber: number | null } {
  const normalized = cleanExtractedText(text);
  const match = normalized.match(/^מספר\s*שאלה\s*(?::|：|-|–|—)?\s*(\d{1,3})?\s*$/u);
  if (!match) {
    return { hasLabel: false, questionNumber: null };
  }

  const parsedNumber = match[1] ? Number.parseInt(match[1], 10) : NaN;
  return {
    hasLabel: true,
    questionNumber: Number.isFinite(parsedNumber) ? parsedNumber : null,
  };
}

function parseQuestionTypeLabel(text: string): { hasLabel: boolean; questionType: string | null } {
  const normalized = cleanExtractedText(text);
  const match = normalized.match(/^סוג\s*שאלה\s*(?::|：|-|–|—)?\s*(.*?)\s*$/u);
  if (!match) {
    return { hasLabel: false, questionType: null };
  }

  return {
    hasLabel: true,
    questionType: normalizeQuestionType(match[1] ?? null),
  };
}

function parseQuestionContentLabel(text: string): { hasLabel: boolean; content: string | null } {
  const normalized = cleanExtractedText(text);
  const match = normalized.match(/^תוכן\s*ה?שאלה\s*(?::|：|-|–|—)?\s*(.*?)\s*$/u);
  if (!match) {
    return { hasLabel: false, content: null };
  }

  return {
    hasLabel: true,
    content: cleanExtractedText(match[1] ?? "") || null,
  };
}

function parseSourceLinkLabel(text: string): { hasLabel: boolean; sourceText: string | null } {
  const normalized = cleanExtractedText(text);
  const match = normalized.match(/^קישור\s*למקור\s*(?::|：|-|–|—)?\s*(.*?)\s*$/u);
  if (!match) {
    return { hasLabel: false, sourceText: null };
  }

  return {
    hasLabel: true,
    sourceText: cleanExtractedText(match[1] ?? "") || null,
  };
}

function cloneParagraphWithText(paragraph: ParagraphInfo, text: string): ParagraphInfo {
  return {
    ...paragraph,
    text,
    runs:
      paragraph.runs.length > 0
        ? paragraph.runs.map((run, index) => ({
            ...run,
            text: index === 0 ? text : "",
          }))
        : [
            {
              text,
              style: {
                highlight: null,
                color: null,
                underline: null,
                bold: false,
                shading: null,
                italic: false,
                strike: false,
                rtl: true,
                font: null,
                size: null,
              },
            },
          ],
  };
}

function createPlainParagraph(text: string): ParagraphInfo {
  return {
    text,
    isListItem: false,
    runs: [
      {
        text,
        style: {
          highlight: null,
          color: null,
          underline: null,
          bold: false,
          shading: null,
          italic: false,
          strike: false,
          rtl: true,
          font: null,
          size: null,
        },
      },
    ],
  };
}

function hasMeaningfulQuestionContent(question: WorkingQuestion): boolean {
  if (question.nestedTables.length > 0) {
    return true;
  }

  return question.paragraphs.some((paragraph) => {
    const text = cleanExtractedText(paragraph.text);
    if (!text) {
      return false;
    }
    if (text === "שאלות") {
      return false;
    }
    if (/^סוג\s*שאלה/.test(text)) {
      return false;
    }
    return true;
  });
}

function hasExplicitOptionMarker(text: string): boolean {
  const normalized = cleanExtractedText(text);
  if (!normalized) {
    return false;
  }

  return (
    /^(?:\d{1,3}\s*\)|\d{1,3}\s*\.(?!\d))/.test(normalized) ||
    /^[א-תA-Za-z]\s*[\.\)]/.test(normalized) ||
    /^[•\-]/.test(normalized)
  );
}

function shouldSplitRepeatedChoiceQuestion(
  question: WorkingQuestion,
  nextParagraph: ParagraphInfo,
): boolean {
  const normalizedType = normalizeQuestionTypeKey(normalizeQuestionType(question.questionType));
  if (!/רב\s*ברירה|חד\s*ברירה|סקר/.test(normalizedType)) {
    return false;
  }

  const nextText = cleanExtractedText(nextParagraph.text);
  if (!nextText || hasExplicitOptionMarker(nextText)) {
    return false;
  }

  const optionParagraphCount = question.paragraphs
    .slice(1)
    .filter((paragraph) => hasExplicitOptionMarker(paragraph.text)).length;

  return optionParagraphCount >= 1;
}

function shouldTreatNarrativeParagraphAsContentAfterCompletedQuestion(
  question: WorkingQuestion,
  nextParagraph: ParagraphInfo,
): boolean {
  const nextText = cleanExtractedText(nextParagraph.text);
  if (
    !/^(?:למדנו|לאחר\s+ש\S*|כעת|עתה|ועכשיו|עכשיו|בהמשך|לסיום|נפתח|נעבור|עברו|לפני\s+שנמשיך|בשיעור(?:\s+היום)?|בדרך\s+כלל|אצלנו|אחד\s+מסוגי)(?:\s|[,.:;\-–—]|$)/u.test(
      nextText,
    )
  ) {
    return false;
  }

  const normalizedType = normalizeQuestionTypeKey(normalizeQuestionType(question.questionType));
  const completedChoice =
    /רב\s*ברירה|חד\s*ברירה|סקר/u.test(normalizedType) &&
    isCompletedColorTemplateChoiceQuestion(question);
  const completedStructuredQuestion =
    /התאמה|מיון|נכון(?:\s*או|\s*[/\\])?\s*לא\s*נכון/u.test(normalizedType) &&
    (question.nestedTables.length > 0 ||
      parseMatchingPairsFromParagraphs(question.paragraphs).length >= 2 ||
      (question.embeddedImages.length > 0 && question.paragraphs.length >= 2));
  const completedOpenQuestion =
    /(?:פתוח|שאלת\s*בגרות)/u.test(normalizedType) &&
    question.paragraphs.filter((paragraph) => /[?؟]/u.test(paragraph.text)).length >= 2;

  return completedChoice || completedStructuredQuestion || completedOpenQuestion;
}

function createWorkingQuestion(
  questionNumber: number,
  questionType: string | null,
  tableIndex: number,
  rowIndex: number,
  rawCellsText: string[],
): WorkingQuestion {
  return {
    questionNumber,
    questionType,
    sourceLink: null,
    paragraphs: [],
    promptPreamble: [],
    groupsQuestionLikeContinuations: false,
    nestedTables: [],
    tableIndex,
    rowIndex,
    rawCellsText,
    promptHtml: null,
    responseTemplateHtml: null,
    teacherAnswerHtml: null,
    embeddedImages: [],
  };
}

function parseQuestionsFromSingleCell(table: TableInfo, row: RowInfo, questionCell: CellInfo): ParsedQuestion[] {
  const parsedQuestions: ParsedQuestion[] = [];
  let currentQuestionType: string | null = null;
  let currentQuestion: WorkingQuestion | null = null;
  let pendingSourceLink: string | null = null;
  let awaitingQuestionNumber = false;
  let awaitingQuestionType = false;
  let awaitingSourceLink = false;
  let fallbackNumber = 1;
  const rowCellsText = getRowCellsText(row);

  const startQuestion = (
    questionNumber: number,
    questionType: string | null = currentQuestionType,
  ): WorkingQuestion => {
    currentQuestion = createWorkingQuestion(
      questionNumber,
      questionType,
      table.tableIndex,
      row.rowIndex,
      rowCellsText,
    );
    currentQuestion.sourceLink = pendingSourceLink;
    pendingSourceLink = null;
    fallbackNumber = Math.max(fallbackNumber, questionNumber + 1);
    return currentQuestion;
  };

  const commitCurrentQuestion = (): void => {
    if (!currentQuestion) {
      return;
    }
    if (hasMeaningfulQuestionContent(currentQuestion)) {
      parsedQuestions.push(parseQuestion(currentQuestion));
    }
    currentQuestion = null;
  };

  for (const block of questionCell.blocks) {
    if (block.kind === "paragraph") {
      const text = cleanExtractedText(block.paragraph.text);
      if (!text || text === "שאלות") {
        continue;
      }

      if (awaitingQuestionNumber) {
        const questionNumber = parseBareQuestionNumber(text);
        if (questionNumber !== null) {
          commitCurrentQuestion();
          startQuestion(questionNumber, null);
          awaitingQuestionNumber = false;
          continue;
        }
        awaitingQuestionNumber = false;
      }

      if (awaitingQuestionType) {
        const questionType = normalizeQuestionType(text);
        if (questionType) {
          if (currentQuestion) {
            currentQuestion.questionType = questionType;
          } else {
            currentQuestionType = questionType;
          }
          awaitingQuestionType = false;
          continue;
        }
        awaitingQuestionType = false;
      }

      if (awaitingSourceLink) {
        const sourceLink = extractParagraphSourceLink(block.paragraph) ?? extractUrl(text);
        if (sourceLink) {
          if (currentQuestion) {
            currentQuestion.sourceLink = currentQuestion.sourceLink ?? sourceLink;
          } else {
            pendingSourceLink = pendingSourceLink ?? sourceLink;
          }
          awaitingSourceLink = false;
          continue;
        }
        awaitingSourceLink = false;
      }

      const questionNumberLabel = parseQuestionNumberLabel(text);
      if (questionNumberLabel.hasLabel) {
        commitCurrentQuestion();
        if (questionNumberLabel.questionNumber !== null) {
          startQuestion(questionNumberLabel.questionNumber, null);
        } else {
          awaitingQuestionNumber = true;
        }
        continue;
      }

      const questionTypeLabel = parseQuestionTypeLabel(text);
      if (questionTypeLabel.hasLabel) {
        if (questionTypeLabel.questionType) {
          if (currentQuestion) {
            currentQuestion.questionType = questionTypeLabel.questionType;
          } else {
            currentQuestionType = questionTypeLabel.questionType;
          }
        } else {
          awaitingQuestionType = true;
        }
        continue;
      }

      const sourceLinkLabel = parseSourceLinkLabel(text);
      if (sourceLinkLabel.hasLabel) {
        const sourceLink =
          extractParagraphSourceLink(block.paragraph) ??
          extractUrl(sourceLinkLabel.sourceText ?? "");
        if (sourceLink) {
          if (currentQuestion) {
            currentQuestion.sourceLink = currentQuestion.sourceLink ?? sourceLink;
          } else {
            pendingSourceLink = pendingSourceLink ?? sourceLink;
          }
        } else {
          awaitingSourceLink = true;
        }
        continue;
      }

      const questionContentLabel = parseQuestionContentLabel(text);
      if (questionContentLabel.hasLabel) {
        if (!currentQuestion) {
          currentQuestion = createWorkingQuestion(
            fallbackNumber,
            currentQuestionType,
            table.tableIndex,
            row.rowIndex,
            rowCellsText,
          );
          currentQuestion.sourceLink = pendingSourceLink;
          pendingSourceLink = null;
          fallbackNumber += 1;
        }
        if (questionContentLabel.content) {
          currentQuestion.paragraphs.push(
            cloneParagraphWithText(block.paragraph, questionContentLabel.content),
          );
        }
        continue;
      }

      const inlineType = extractQuestionTypeFromText(text);
      if (inlineType !== null || /סוג\s*שאלה/.test(text)) {
        if (currentQuestion && hasMeaningfulQuestionContent(currentQuestion)) {
          commitCurrentQuestion();
        }
        currentQuestionType = inlineType;
        continue;
      }

      const questionStart = parseQuestionStart(text);
      if (questionStart) {
        commitCurrentQuestion();
        const startedQuestion = startQuestion(questionStart.questionNumber);
        startedQuestion.paragraphs.push(block.paragraph);
        continue;
      }

      if (isSourceLinkText(text)) {
        const sourceLink = extractParagraphSourceLink(block.paragraph);
        if (currentQuestion) {
          currentQuestion.sourceLink = currentQuestion.sourceLink ?? sourceLink;
        } else {
          pendingSourceLink = pendingSourceLink ?? sourceLink;
        }
        continue;
      }

      if (!currentQuestion) {
        currentQuestion = createWorkingQuestion(
          fallbackNumber,
          currentQuestionType,
          table.tableIndex,
          row.rowIndex,
          rowCellsText,
        );
        currentQuestion.sourceLink = pendingSourceLink;
        pendingSourceLink = null;
        fallbackNumber += 1;
      }

      currentQuestion.paragraphs.push(block.paragraph);
      continue;
    }

    if (block.kind === "table") {
      if (!currentQuestion) {
        currentQuestion = createWorkingQuestion(
          fallbackNumber,
          currentQuestionType,
          table.tableIndex,
          row.rowIndex,
          rowCellsText,
        );
        currentQuestion.sourceLink = pendingSourceLink;
        pendingSourceLink = null;
        fallbackNumber += 1;
      }
      currentQuestion.nestedTables.push(block.table);
    }
  }

  commitCurrentQuestion();
  return parsedQuestions;
}

interface RowLabelPair {
  label: string;
  value: string | null;
  valueCell: CellInfo | null;
  labelCellIndex: number;
  valueCellIndex: number | null;
  inlineValue: boolean;
}

function parseStructuredRowLabel(text: string): { label: string; inlineValue: string | null } | null {
  const normalized = cleanExtractedText(text);
  if (!normalized) {
    return null;
  }

  const labelPatterns = [
    /^מספר\s*שאלה/u,
    /^סוג\s*שאלה/u,
    /^תוכן\s*ה?שאלה/u,
    /^כותרת/u,
    /^גוף\s*תוכן/u,
    /^גוף\s*התוכן/u,
    /^קישור\s*למקור/u,
  ];

  for (const pattern of labelPatterns) {
    const match = normalized.match(pattern);
    if (!match) {
      continue;
    }

    const labelText = match[0];
    const rest = normalized.slice(labelText.length).trim();
    if (!rest) {
      return { label: labelText, inlineValue: null };
    }

    if (/^(?::|：|-|–|—)\s*/u.test(rest)) {
      return {
        label: `${labelText}:`,
        inlineValue: cleanExtractedText(rest.replace(/^(?::|：|-|–|—)\s*/u, "")) || null,
      };
    }

    return null;
  }

  return null;
}

function extractRowLabelPairs(row: RowInfo): RowLabelPair[] {
  const pairs: RowLabelPair[] = [];
  for (let i = 0; i < row.cells.length; i += 1) {
    const parsedLabel = parseStructuredRowLabel(row.cells[i].text);
    if (!parsedLabel) {
      continue;
    }

    const inlineValue = parsedLabel.inlineValue !== null;
    const adjacentCell = row.cells[i + 1] ?? null;
    const adjacentCellIsLabel = adjacentCell
      ? parseStructuredRowLabel(adjacentCell.text) !== null
      : false;
    const valueCell = inlineValue
      ? row.cells[i]
      : adjacentCellIsLabel
        ? null
        : adjacentCell;
    const value = inlineValue
      ? parsedLabel.inlineValue
      : valueCell
        ? buildCellContentText(valueCell)
        : null;

    pairs.push({
      label: parsedLabel.label,
      value,
      valueCell,
      labelCellIndex: i,
      valueCellIndex: inlineValue || !valueCell ? null : i + 1,
      inlineValue,
    });

    if (!inlineValue && valueCell) {
      i += 1;
    }
  }
  return pairs;
}

function findStructuredQuestionCellStart(table: TableInfo): number | null {
  const indexes = table.rows.flatMap((row) =>
    extractRowLabelPairs(row)
      .filter((pair) =>
        /(?:מספר\s*שאלה|סוג\s*שאלה|תוכן\s*ה?שאלה)/u.test(
          cleanExtractedText(pair.label),
        ),
      )
      .map((pair) => pair.labelCellIndex),
  );

  return indexes.length > 0 ? Math.min(...indexes) : null;
}

function normalizeStandaloneQuestionType(value: string): string | null {
  const normalized = normalizeQuestionType(value);
  if (!normalized) {
    return null;
  }

  const key = normalizeQuestionTypeKey(normalized);
  return /(?:חד\s*ברירה|רב\s*ברירה|אמריק|פתוח|התאמה|גרירה|מיון|נכון(?:(?:\s*או\s*)|(?:\s*[/\\]\s*))?לא\s*נכון|סידור\s*פריטים|השלמ|סימון\s*(?:מילים|טקסט)|moe\s*marker|(?:כאמד|קמד)\s*["״׳']?\s*ט|סקר|ענן\s*מילים|לוח\s*(?:פתקים|שיתופי)|פורום)/iu.test(key)
    ? normalized
    : null;
}

function appendCellBlocksToQuestion(question: WorkingQuestion, cell: CellInfo): void {
  for (const block of cell.blocks) {
    if (block.kind === "paragraph") {
      const text = cleanExtractedText(block.paragraph.text);
      if (text && text !== "תוכן" && text !== "שאלות") {
        question.paragraphs.push(block.paragraph);
      }
    } else {
      question.nestedTables.push(block.table);
    }
  }
}

function extractImplicitQuestionNumber(row: RowInfo): number | null {
  const meaningfulCells = row.cells
    .map((cell) => cleanExtractedText(buildCellContentText(cell)))
    .filter(Boolean);
  if (meaningfulCells.length !== 1 || !/^\d{1,3}$/u.test(meaningfulCells[0])) {
    return null;
  }

  const value = Number.parseInt(meaningfulCells[0], 10);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function parseQuestionsFromStructuredRows(table: TableInfo): ParsedQuestion[] {
  const questions: ParsedQuestion[] = [];
  const questionCellStart = findStructuredQuestionCellStart(table);
  let currentQuestion: WorkingQuestion | null = null;
  let fallbackNumber = 1;

  const commitCurrentQuestion = (): void => {
    if (!currentQuestion) {
      return;
    }
    if (hasMeaningfulQuestionContent(currentQuestion)) {
      questions.push(parseQuestion(currentQuestion));
    }
    currentQuestion = null;
  };

  for (const row of table.rows) {
    const rowCellsText = getRowCellsText(row);
    const pairs = extractRowLabelPairs(row);
    const implicitQuestionNumber = pairs.length === 0 ? extractImplicitQuestionNumber(row) : null;

    if (implicitQuestionNumber !== null) {
      commitCurrentQuestion();
      currentQuestion = createWorkingQuestion(
        implicitQuestionNumber,
        null,
        table.tableIndex,
        row.rowIndex,
        rowCellsText,
      );
      fallbackNumber = Math.max(fallbackNumber, implicitQuestionNumber + 1);
      continue;
    }

    const consumedCellIndexes = new Set<number>();
    for (const pair of pairs) {
      consumedCellIndexes.add(pair.labelCellIndex);
      if (pair.valueCellIndex !== null) {
        consumedCellIndexes.add(pair.valueCellIndex);
      }
    }

    for (const pair of pairs) {
      const label = cleanExtractedText(pair.label);
      const embeddedImages = pair.valueCell
        ? collectCellEmbeddedImages(pair.valueCell)
        : [];

      if (/מספר\s*שאלה/.test(label)) {
        commitCurrentQuestion();
        const parsedNumber = pair.value ? Number.parseInt((pair.value.match(/\d+/) ?? [])[0] ?? "", 10) : NaN;
        const questionNumber = Number.isFinite(parsedNumber) ? parsedNumber : fallbackNumber;
        currentQuestion = createWorkingQuestion(questionNumber, null, table.tableIndex, row.rowIndex, rowCellsText);
        fallbackNumber = Math.max(fallbackNumber, questionNumber + 1);
        continue;
      }

      if (!currentQuestion) {
        if (!/(?:סוג\s*שאלה|תוכן\s*ה?שאלה)/u.test(label)) {
          continue;
        }
        currentQuestion = createWorkingQuestion(fallbackNumber, null, table.tableIndex, row.rowIndex, rowCellsText);
        fallbackNumber += 1;
      }

      for (const image of embeddedImages) {
        if (!currentQuestion.embeddedImages.some(
          (candidate) => candidate.relationshipId === image.relationshipId,
        )) {
          currentQuestion.embeddedImages.push({ ...image });
        }
      }

      if (/סוג\s*שאלה/.test(label)) {
        currentQuestion.questionType = normalizeQuestionType(pair.value);
        continue;
      }

      if (/תוכן\s*ה?שאלה/.test(label) && pair.valueCell) {
        if (pair.inlineValue) {
          if (pair.value) {
            const sourceParagraph = pair.valueCell.paragraphs[0] ?? null;
            currentQuestion.paragraphs.push(
              sourceParagraph
                ? cloneParagraphWithText(sourceParagraph, pair.value)
                : createPlainParagraph(pair.value),
            );
          }
        } else {
          for (const block of pair.valueCell.blocks) {
            if (block.kind === "paragraph") {
              const text = cleanExtractedText(block.paragraph.text);
              if (text) {
                currentQuestion.paragraphs.push(block.paragraph);
              }
            } else {
              currentQuestion.nestedTables.push(block.table);
            }
          }
        }
        continue;
      }

      if (/קישור\s*למקור/.test(label)) {
        if (
          questionCellStart !== null &&
          pair.labelCellIndex < questionCellStart
        ) {
          continue;
        }
        currentQuestion.sourceLink =
          currentQuestion.sourceLink ?? extractCellSourceLink(pair.valueCell, pair.value);
        const sourceImages = pair.valueCell?.paragraphs.flatMap(
          (paragraph) => paragraph.embeddedImages ?? [],
        ) ?? [];
        for (const image of sourceImages) {
          if (
            !currentQuestion.embeddedImages.some(
              (candidate) => candidate.relationshipId === image.relationshipId,
            )
          ) {
            currentQuestion.embeddedImages.push(image);
          }
        }
      }
    }

    if (!currentQuestion) {
      continue;
    }

    const normalizedCurrentType = normalizeQuestionTypeKey(
      normalizeQuestionType(currentQuestion.questionType),
    );
    const matchingPairCells = pairs.length === 0 && /התאמ/u.test(normalizedCurrentType)
      ? row.cells.filter((cell) => cleanExtractedText(buildCellContentText(cell)))
      : [];
    if (
      matchingPairCells.length === 2 &&
      matchingPairCells.every((cell) => !isEditorialProductionNote(buildCellContentText(cell)))
    ) {
      currentQuestion.nestedTables.push({
        ...table,
        isNested: true,
        rows: [{ ...row, cells: matchingPairCells }],
      });
      continue;
    }

    const questionPairs = pairs.filter((pair) =>
      /(?:מספר\s*שאלה|סוג\s*שאלה|תוכן\s*ה?שאלה|קישור\s*למקור)/u.test(
        cleanExtractedText(pair.label),
      ),
    );
    const pageContentPairs = pairs.filter((pair) =>
      /(?:כותרת|גוף\s*תוכן|גוף\s*התוכן)/u.test(cleanExtractedText(pair.label)),
    );
    const lastQuestionCellIndex = questionPairs.reduce(
      (lastIndex, pair) =>
        Math.max(lastIndex, pair.labelCellIndex, pair.valueCellIndex ?? pair.labelCellIndex),
      -1,
    );

    for (let cellIndex = 0; cellIndex < row.cells.length; cellIndex += 1) {
      if (consumedCellIndexes.has(cellIndex)) {
        continue;
      }

      if (questionPairs.length > 0 && cellIndex <= lastQuestionCellIndex) {
        continue;
      }
      if (questionPairs.length === 0 && pageContentPairs.length > 0) {
        continue;
      }

      const cell = row.cells[cellIndex];
      const text = buildCellContentText(cell);
      const hasNestedTable = cell.blocks.some((block) => block.kind === "table");
      if (
        (!text && !hasNestedTable) ||
        text === "תוכן" ||
        text === "שאלות" ||
        (text && isEditorialProductionNote(text))
      ) {
        continue;
      }

      if (!currentQuestion.questionType && currentQuestion.paragraphs.length === 0) {
        const standaloneType = normalizeStandaloneQuestionType(text);
        if (standaloneType) {
          currentQuestion.questionType = standaloneType;
          continue;
        }
      }

      appendCellBlocksToQuestion(currentQuestion, cell);
    }
  }

  commitCurrentQuestion();
  return questions;
}

function parseSingleRowPageTable(table: TableInfo): PageTableParseResult {
  const row = table.rows[0];
  const contentCell = row.cells[0];
  const questionCell = row.cells[1];
  const content = parseContentCell(contentCell);
  const questions = parseQuestionsFromSingleCell(table, row, questionCell);

  return {
    pageTitle: content.pageTitle,
    contentBlocks: content.blocks,
    questions,
  };
}

interface InlineContentChoiceExtraction {
  questions: ParsedQuestion[];
  remainingText: string;
}

function extractInlineChoiceQuestionsFromContentCell(
  cell: CellInfo,
  tableIndex: number,
  rowIndex: number,
): InlineContentChoiceExtraction {
  const paragraphs = cell.paragraphs.filter((paragraph) =>
    Boolean(cleanExtractedText(paragraph.text)),
  );
  const consumedParagraphIndexes = new Set<number>();
  const questions: ParsedQuestion[] = [];

  for (let promptIndex = 0; promptIndex < paragraphs.length; promptIndex += 1) {
    if (consumedParagraphIndexes.has(promptIndex)) {
      continue;
    }

    const prompt = paragraphs[promptIndex];
    const promptText = cleanExtractedText(prompt.text);
    if (promptText.length < 10 || !/[?؟]\s*$/u.test(promptText)) {
      continue;
    }

    const optionParagraphs: ParagraphInfo[] = [];
    const optionEntries: ChoiceOptionEntry[] = [];
    let optionIndex = promptIndex + 1;
    while (optionIndex < paragraphs.length) {
      const entries = extractOptionEntriesFromParagraph(paragraphs[optionIndex]);
      if (entries.length === 0 || entries.some((entry) => !entry.marker)) {
        break;
      }
      optionParagraphs.push(paragraphs[optionIndex]);
      optionEntries.push(...entries);
      optionIndex += 1;
    }

    if (optionEntries.length < 3) {
      continue;
    }

    const distinctMarkers = new Set(
      optionEntries.map((entry) => String(entry.marker ?? "").replace(/[.)\s]/gu, "")),
    );
    if (distinctMarkers.size !== optionEntries.length) {
      continue;
    }

    const markedOptionCount = optionEntries.filter((entry) => entry.marked).length;
    const questionType =
      markedOptionCount > 1 ||
      /(?:סמנו\s+את\s+כל|כל\s+התשובות\s+הנכונות|אילו\s+מן)/u.test(promptText)
        ? "רב ברירה"
        : "חד ברירה";
    const workingQuestion = createWorkingQuestion(
      questions.length + 1,
      questionType,
      tableIndex,
      rowIndex,
      [cell.text],
    );
    workingQuestion.paragraphs = [prompt, ...optionParagraphs];
    questions.push(parseQuestion(workingQuestion));

    for (let consumedIndex = promptIndex; consumedIndex < optionIndex; consumedIndex += 1) {
      consumedParagraphIndexes.add(consumedIndex);
    }
    promptIndex = optionIndex - 1;
  }

  const remainingText = paragraphs
    .filter((_, index) => !consumedParagraphIndexes.has(index))
    .map(buildParagraphContentText)
    .filter(Boolean)
    .join("\n");

  return { questions, remainingText };
}

function parseStructuredPageTable(table: TableInfo): PageTableParseResult {
  const contentBlocks: ContentBlock[] = [];
  const inlineContentQuestions: ParsedQuestion[] = [];
  const questionCellStart = findStructuredQuestionCellStart(table);
  let pageTitle: string | null = null;
  let insideQuestionRows = false;

  for (const row of table.rows) {
    const pairs = extractRowLabelPairs(row);
    const hasQuestionLabel = pairs.some((pair) =>
      /(?:מספר\s*שאלה|סוג\s*שאלה|תוכן\s*ה?שאלה)/u.test(cleanExtractedText(pair.label)),
    );
    const hasExplicitPageContentLabel = pairs.some((pair) =>
      /(?:כותרת|גוף\s*תוכן|גוף\s*התוכן)/u.test(cleanExtractedText(pair.label)),
    );

    if (hasExplicitPageContentLabel && !hasQuestionLabel) {
      insideQuestionRows = false;
    }
    if (hasQuestionLabel) {
      insideQuestionRows = true;
    }

    const consumedCellIndexes = new Set<number>();

    for (const pair of pairs) {
      consumedCellIndexes.add(pair.labelCellIndex);
      if (pair.valueCellIndex !== null) {
        consumedCellIndexes.add(pair.valueCellIndex);
      }
    }

    for (const pair of pairs) {
      const label = cleanExtractedText(pair.label);
      const embeddedImages = pair.valueCell
        ? collectCellEmbeddedImages(pair.valueCell)
        : [];
      const rawValue = /קישור\s*למקור/.test(label)
        ? (() => {
            const sourceText = pair.value ? normalizeUrlsInText(cleanExtractedText(pair.value)) : "";
            const sourceLink = extractCellSourceLink(pair.valueCell, pair.value);
            return [
              sourceText,
              sourceLink && !sourceText.includes(sourceLink) ? sourceLink : "",
            ]
              .filter(Boolean)
              .join("\n");
          })()
        : pair.value
          ? normalizeUrlsInText(cleanExtractedText(pair.value))
          : "";
      const value = stripEditorialProductionNotes(rawValue);
      if (!value && embeddedImages.length === 0) {
        continue;
      }
      if (value && isEditorialProductionNote(value)) {
        continue;
      }

      if (/כותרת/.test(label)) {
        const isStandaloneUrl = /^https?:\/\/\S+$/iu.test(value);
        contentBlocks.push({
          kind: isStandaloneUrl ? "body" : "title",
          text: value,
          ...(embeddedImages.length > 0
            ? { embeddedImages: embeddedImages.map((image) => ({ ...image })) }
            : {}),
        });
        if (!isStandaloneUrl && !pageTitle && !/\(אם יש\)|אם יש/.test(value)) {
          pageTitle = value;
        }
      } else if (/גוף\s*תוכן|גוף\s*התוכן/.test(label)) {
        const inlineChoiceExtraction = pair.valueCell
          ? extractInlineChoiceQuestionsFromContentCell(
              pair.valueCell,
              table.tableIndex,
              row.rowIndex,
            )
          : { questions: [], remainingText: value };
        inlineContentQuestions.push(...inlineChoiceExtraction.questions);
        const remainingContent = stripEditorialProductionNotes(
          inlineChoiceExtraction.remainingText,
        );
        if (remainingContent || embeddedImages.length > 0) {
          contentBlocks.push({
            kind: "body",
            text: remainingContent,
            ...(embeddedImages.length > 0
              ? { embeddedImages: embeddedImages.map((image) => ({ ...image })) }
              : {}),
          });
        }
      } else if (
        /קישור\s*למקור/.test(label) &&
        (
          !insideQuestionRows ||
          (questionCellStart !== null && pair.labelCellIndex < questionCellStart)
        )
      ) {
        contentBlocks.push({
          kind: "body",
          text: value,
          ...(embeddedImages.length > 0
            ? { embeddedImages: embeddedImages.map((image) => ({ ...image })) }
            : {}),
        });
      }
    }

    const firstQuestionCellIndex = pairs
      .filter((pair) =>
        /(?:מספר\s*שאלה|סוג\s*שאלה|תוכן\s*ה?שאלה)/u.test(
          cleanExtractedText(pair.label),
        ),
      )
      .reduce(
        (firstIndex, pair) => Math.min(firstIndex, pair.labelCellIndex),
        Number.POSITIVE_INFINITY,
      );

    for (let cellIndex = 0; cellIndex < row.cells.length; cellIndex += 1) {
      if (consumedCellIndexes.has(cellIndex)) {
        continue;
      }

      // Old structured templates often place the question number, type and
      // prompt in unlabeled rows. The question parser consumes those rows;
      // exposing them here duplicates question data inside page content.
      const isParallelContentCell =
        Number.isFinite(firstQuestionCellIndex) && cellIndex < firstQuestionCellIndex;
      if (
        insideQuestionRows &&
        !hasExplicitPageContentLabel &&
        !isParallelContentCell
      ) {
        continue;
      }

      const text = stripEditorialProductionNotes(buildCellContentText(row.cells[cellIndex]));
      const embeddedImages = collectCellEmbeddedImages(row.cells[cellIndex]);
      if ((!text && embeddedImages.length === 0) || text === "תוכן" || text === "שאלות") {
        continue;
      }
      if (isEditorialProductionNote(text)) {
        continue;
      }

      const kind = text ? classifyContentKind(text) : "body";
      contentBlocks.push({
        kind,
        text,
        ...(embeddedImages.length > 0
          ? { embeddedImages: embeddedImages.map((image) => ({ ...image })) }
          : {}),
      });
      if (!pageTitle) {
        pageTitle = maybeExtractPageTitle(text);
      }
    }
  }

  const structuredQuestions = parseQuestionsFromStructuredRows(table);
  const questions = [...inlineContentQuestions, ...structuredQuestions]
    .filter((question, index, allQuestions) => {
      const normalizedText = cleanExtractedText(question.questionText ?? "");
      const key = `${question.raw.tableIndex}\u0000${question.raw.rowIndex}\u0000${normalizedText}`;
      return allQuestions.findIndex(
        (candidate) =>
          `${candidate.raw.tableIndex}\u0000${candidate.raw.rowIndex}\u0000${cleanExtractedText(candidate.questionText ?? "")}` === key,
      ) === index;
    })
    .sort((left, right) => left.raw.rowIndex - right.raw.rowIndex);
  return { pageTitle, contentBlocks, questions };
}

function parsePageTable(table: TableInfo): PageTableParseResult {
  const firstRow = table.rows[0];
  if (!firstRow || firstRow.cells.length === 0) {
    return { pageTitle: null, contentBlocks: [], questions: [] };
  }

  if (table.rows.length === 1 && firstRow.cells.length >= 2) {
    return parseSingleRowPageTable(table);
  }

  const containsStructuredLabels = table.rows.some((row) =>
    row.cells.some((cell) =>
      /(מספר\s*שאלה|סוג\s*שאלה|תוכן\s*ה?שאלה|כותרת|גוף\s*תוכן|קישור\s*למקור)/.test(cleanExtractedText(cell.text)),
    ),
  );

  if (containsStructuredLabels) {
    return parseStructuredPageTable(table);
  }

  if (firstRow.cells.length >= 2) {
    return parseSingleRowPageTable(table);
  }

  return parseContentOnlyTable(table);
}

export function extractPages(
  body: Element,
  tables: TableInfo[],
  hyperlinkTargets: Map<string, string> = new Map(),
  commentTexts: Map<string, string> = new Map(),
  embeddedImageTargets: Map<string, EmbeddedImageInfo> = new Map(),
): ParsedPage[] {
  const tableMap = new Map<Element, TableInfo>();
  for (const table of tables) {
    tableMap.set(table.element, table);
  }

  const pages: ParsedPage[] = [];
  let currentPage: ParsedPage | null = null;
  let fallbackPageNumber = 1;
  let sawPageMarker = false;
  let currentPageSawTable = false;
  let currentPageParagraphBlocks: ContentBlock[] = [];
  let currentPageParagraphTitle: string | null = null;
  const standaloneParagraphBlocks: ContentBlock[] = [];
  let standalonePageTitle: string | null = null;

  const appendParagraphBlock = (
    blocks: ContentBlock[],
    paragraph: ParagraphInfo,
    pageTitle: string | null,
  ): string | null => {
    const text = buildParagraphContentText(paragraph);
    const embeddedImages = paragraph.embeddedImages ?? [];
    if ((!text && embeddedImages.length === 0) || text === "תוכן") {
      return pageTitle;
    }

    const derivedTitle = maybeDeriveStandaloneParagraphTitle(text);
    const isFirstBlock = blocks.length === 0;
    const kind = isFirstBlock && derivedTitle
      ? "title"
      : text
        ? classifyContentKind(text)
        : "body";
    blocks.push({
      kind,
      text,
      ...(embeddedImages.length > 0
        ? { embeddedImages: uniqueEmbeddedImages(embeddedImages).map((image) => ({ ...image })) }
        : {}),
    });

    return pageTitle ?? maybeExtractPageTitle(text) ?? (isFirstBlock ? derivedTitle : null);
  };

  const flushPendingParagraphBlocks = (): void => {
    if (!currentPage || currentPageSawTable || currentPageParagraphBlocks.length === 0) {
      return;
    }

    currentPage.contentBlocks.push(...currentPageParagraphBlocks);
    if (!currentPage.pageTitle && currentPageParagraphTitle) {
      currentPage.pageTitle = currentPageParagraphTitle;
    }
  };

  const commitPage = (): void => {
    if (currentPage) {
      flushPendingParagraphBlocks();
      if (currentPage.contentBlocks.length > 0 || currentPage.questions.length > 0) {
        pages.push(currentPage);
      }
      currentPage = null;
    }
    currentPageSawTable = false;
    currentPageParagraphBlocks = [];
    currentPageParagraphTitle = null;
  };

  for (const child of getBodyBlockElements(body)) {
    if (isWordTag(child, "p")) {
      const paragraph = parseParagraph(
        child,
        hyperlinkTargets,
        commentTexts,
        embeddedImageTargets,
      );
      const marker = parsePageMarker(paragraph.text);
      if (marker !== null) {
        commitPage();
        sawPageMarker = true;
        currentPage = {
          pageNumber: marker,
          pageTitle: null,
          contentBlocks: [],
          questions: [],
        };
        fallbackPageNumber = Math.max(fallbackPageNumber, marker + 1);
        currentPageSawTable = false;
        currentPageParagraphBlocks = [];
        currentPageParagraphTitle = null;
        continue;
      }

      if (
        !cleanExtractedText(paragraph.text) &&
        (paragraph.embeddedImages?.length ?? 0) === 0
      ) {
        continue;
      }

      if (currentPage) {
        currentPageParagraphTitle = appendParagraphBlock(
          currentPageParagraphBlocks,
          paragraph,
          currentPageParagraphTitle,
        );
      } else if (!sawPageMarker && tables.length === 0) {
        standalonePageTitle = appendParagraphBlock(standaloneParagraphBlocks, paragraph, standalonePageTitle);
      }
      continue;
    }

    if (!isWordTag(child, "tbl")) {
      continue;
    }

    if (!sawPageMarker && currentPage && currentPageSawTable) {
      commitPage();
    }

    if (!currentPage) {
      if (!sawPageMarker) {
        currentPage = {
          pageNumber: fallbackPageNumber,
          pageTitle: null,
          contentBlocks: [],
          questions: [],
        };
        fallbackPageNumber += 1;
      } else {
        currentPage = {
          pageNumber: fallbackPageNumber,
          pageTitle: null,
          contentBlocks: [],
          questions: [],
        };
        fallbackPageNumber += 1;
      }
    }

    currentPageSawTable = true;
    const table =
      tableMap.get(child) ??
      parseTableElement(
        child,
        -1,
        false,
        hyperlinkTargets,
        commentTexts,
        embeddedImageTargets,
      );
    const parsed = parsePageTable(table);

    currentPage.contentBlocks.push(...parsed.contentBlocks);
    currentPage.questions.push(...parsed.questions);
    if (!currentPage.pageTitle && parsed.pageTitle) {
      currentPage.pageTitle = parsed.pageTitle;
    }
  }

  commitPage();

  if (pages.length === 0 && tables.length > 0) {
    let pageNumber = 1;
    for (const table of tables) {
      const parsed = parsePageTable(table);
      pages.push({
        pageNumber,
        pageTitle: parsed.pageTitle,
        contentBlocks: parsed.contentBlocks,
        questions: parsed.questions,
      });
      pageNumber += 1;
    }
  }

  if (pages.length === 0 && standaloneParagraphBlocks.length > 0) {
    pages.push({
      pageNumber: 1,
      pageTitle: standalonePageTitle,
      contentBlocks: standaloneParagraphBlocks,
      questions: [],
    });
  }

  return pages;
}

type MarkDetectionMode = "strict" | "lenient";

function isRunMarked(run: RunInfo, mode: MarkDetectionMode): boolean {
  const highlight = (run.style.highlight ?? "").toLowerCase();
  const color = (run.style.color ?? "").toLowerCase();
  const underline = (run.style.underline ?? "").toLowerCase();
  const shading = (run.style.shading ?? "").toLowerCase();

  // Word authors sometimes use a white highlight to visually clear an older
  // mark. It is formatting noise, not an answer marker.
  if (
    highlight &&
    highlight !== "none" &&
    highlight !== "white" &&
    highlight !== "auto" &&
    highlight !== "ffffff"
  ) {
    return true;
  }

  const isNeutralTextColor =
    /^(?:([0-9a-f])\1{5}|([0-9a-f]{2})\2\2)$/u.test(color) ||
    /^(?:202122|303030|374151|444746|1e293b)$/u.test(color);
  const isCommonHyperlinkColor = /^(?:0000ff|0563c1|1155cc)$/u.test(color);
  if (
    color &&
    color !== "auto" &&
    color !== "000000" &&
    !isNeutralTextColor &&
    !isCommonHyperlinkColor
  ) {
    return true;
  }

  if (mode === "lenient" && underline && underline !== "none") {
    return true;
  }

  if (mode === "lenient" && run.style.bold) {
    const words = splitMarkedWords(run.text);
    if (words.length > 0 && words.length <= 2) {
      return true;
    }
  }

  if (shading && shading !== "auto" && shading !== "clear" && shading !== "000000") {
    return true;
  }

  return false;
}

function splitMarkedWords(text: string): string[] {
  return text
    .split(/\s+/)
    .map((word) => word.replace(/^[^\p{L}\p{N}\p{M}]+|[^\p{L}\p{N}\p{M}]+$/gu, ""))
    .filter((word) => word.length > 0 && !/^\d+$/.test(word));
}

function cleanMarkedPhrase(text: string): string {
  return cleanExtractedText(text)
    .replace(/^[^\p{L}\p{N}\p{M}]+|[^\p{L}\p{N}\p{M}]+$/gu, "")
    .trim();
}

function uniquePreserveOrder(values: string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();

  for (const value of values) {
    if (seen.has(value)) {
      continue;
    }
    seen.add(value);
    result.push(value);
  }

  return result;
}

export function detectMarkedRuns(runs: RunInfo[], mode: MarkDetectionMode = "lenient"): string[] {
  const words: string[] = [];
  for (const run of runs) {
    if (!isRunMarked(run, mode)) {
      continue;
    }
    const cleanedText = cleanExtractedText(run.text);
    if (!cleanedText) {
      continue;
    }
    words.push(...splitMarkedWords(cleanedText));
  }

  return uniquePreserveOrder(words);
}

function isIgnoredWordselectPhrase(text: string): boolean {
  const normalized = cleanExtractedText(text).replace(/\s+/g, " ").trim();
  if (!normalized) {
    return true;
  }

  return (
    /^מחסן(?:\s+המילים?)?:?$/u.test(normalized) ||
    /^שימו\s+לב:?$/u.test(normalized) ||
    /^(?:ו?בצבע\s+)?(?:צהוב|ירוק|תכלת|כחול|אדום|כתום)(?:\s|[-–—:]|$)/u.test(normalized) ||
    /^(השלימו|לפניכם|מהרשימה|סמנו|התאימו|בחרו|היעזרו)\b/u.test(normalized)
  );
}

export function detectMarkedPhrases(
  paragraphs: Array<Pick<ParagraphInfo, "runs">>,
  mode: MarkDetectionMode = "lenient",
  allowNumericPhrases = false,
): string[] {
  const phrases: string[] = [];

  for (const paragraph of paragraphs) {
    let currentPhrase = "";

    const flushCurrentPhrase = () => {
      const cleaned = cleanMarkedPhrase(currentPhrase);
      currentPhrase = "";
      if (
        !cleaned ||
        (!allowNumericPhrases && /^\d+(?:[.,]\d+)?$/u.test(cleaned)) ||
        isIgnoredWordselectPhrase(cleaned)
      ) {
        return;
      }
      phrases.push(cleaned);
    };

    for (const run of paragraph.runs ?? []) {
      if (isRunMarked(run, mode)) {
        currentPhrase += run.text ?? "";
        continue;
      }

      if (currentPhrase && /^\s+$/u.test(run.text ?? "")) {
        currentPhrase += run.text ?? "";
        continue;
      }

      if (currentPhrase) {
        flushCurrentPhrase();
      }
    }

    if (currentPhrase) {
      flushCurrentPhrase();
    }
  }

  return uniquePreserveOrder(phrases);
}

function detectPreferredAnswerPhrases(
  paragraphs: Array<Pick<ParagraphInfo, "runs">>,
): string[] {
  const highlightOnlyParagraphs = paragraphs.map((paragraph) => ({
    runs: (paragraph.runs ?? []).map((run) => ({
      ...run,
      style: {
        ...run.style,
        color: null,
        shading: null,
        underline: null,
        bold: false,
      },
    })),
  }));
  const highlighted = detectMarkedPhrases(highlightOnlyParagraphs, "strict");
  return highlighted.length > 0 ? highlighted : detectMarkedPhrases(paragraphs, "strict");
}

function extractUrl(text: string): string | null {
  const spans = scanUrlSpans(text);
  return spans[0]?.url ?? null;
}

function lineLooksLikeOption(line: string): boolean {
  const normalized = cleanExtractedText(line);
  if (!normalized) {
    return false;
  }

  if (/^סוג\s*שאלה/.test(normalized)) {
    return false;
  }

  // Numeric prefixes are valid option markers in many templates (e.g. "1. ...").
  if (/^\d{1,3}\s*[\.\)]/.test(normalized)) {
    return true;
  }

  if (/^[א-תA-Za-z]\s*[\.\)]/.test(normalized)) {
    return true;
  }

  if (/^[•\-]/.test(normalized)) {
    return true;
  }

  return true;
}

function stripOptionMarker(line: string): { marker: string | null; text: string } {
  const normalized = cleanExtractedText(line);
  if (!normalized) {
    return { marker: null, text: "" };
  }

  const patterns: RegExp[] = [
    /^((?:[A-Za-z\u05d0-\u05ea])\s*[\.\)])\s*(.+)$/u,
    /^(\d{1,3}\s*\))\s*(.+)$/u,
    /^(\d{1,3}\s*\.(?!\d))\s*(.+)$/u,
    /^([\(\[]\s*(?:[A-Za-z\u05d0-\u05ea]|\d{1,3})\s*[\)\]])\s*(.+)$/u,
    /^((?:[A-Za-z\u05d0-\u05ea]|\d{1,3})\s*[-–—:])\s*(.+)$/u,
    /^([•\-\u2022])\s+(.+)$/u,
  ];

  for (const pattern of patterns) {
    const match = normalized.match(pattern);
    if (!match) {
      continue;
    }

    const marker = cleanExtractedText(match[1] ?? "");
    const text = cleanExtractedText(match[2] ?? "");
    if (!text) {
      continue;
    }

    return {
      marker: marker || null,
      text,
    };
  }

  return { marker: null, text: normalized };
}

function parseNestedPairs(tables: TableInfo[]): Array<{ right: string; left: string }> {
  const pairs: Array<{ right: string; left: string }> = [];
  for (const nestedTable of tables) {
    for (const row of nestedTable.rows) {
      if (row.cells.length < 2) {
        continue;
      }
      const right = cleanExtractedText(row.cells[0].text);
      const left = cleanExtractedText(row.cells[1].text);
      if (!right && !left) {
        continue;
      }
      pairs.push({ right, left });
    }
  }
  return pairs;
}

const DIRECT_MATCHING_HEADER_CELL_REGEX =
  /^(?:(?:מהי\s+ה?)?ה?(?:ביטוי(?:\s+מהפסוק)?|משמעות(?:\s+הביטוי)?|טיעון|פירוש|ציטוט|הסבר|הגדרה(?:\s+של)?|פסוק|דמות|תפקיד|דוגמה(?:\s+מן\s+השיר)?|גורם|רקע(?:\s+ביוגרפי)?|השפעה(?:\s+פואטית)?|סוג(?:\s+(?:המעבר|ההשפעה))?|מקרה|דין|תיאור|מושג|הקשר|סמכות|מידה|התייחסות(?:\s+המשנה)?|שאלה|תשובה)|על\s+מה\s+מברכים)(?:\s|[?؟:]|$)/u;

function rowCellText(row: RowInfo, cellIndex: number): string {
  return cleanExtractedText(row.cells[cellIndex]?.text ?? "");
}

function looksLikeDirectMatchingHeaderRow(row: RowInfo): boolean {
  if (row.cells.length < 2) {
    return false;
  }

  const values = row.cells.map((_, cellIndex) => rowCellText(row, cellIndex));
  return values.every((value) => value && DIRECT_MATCHING_HEADER_CELL_REGEX.test(value));
}

function tableUsesCategoryColumns(table: TableInfo): boolean {
  if (table.rows.length < 2) {
    return false;
  }

  const firstRow = table.rows[0];
  const columnCount = firstRow.cells.length;
  if (columnCount < 2 || looksLikeDirectMatchingHeaderRow(firstRow)) {
    return false;
  }

  const firstCellText = rowCellText(firstRow, 0);
  if (!firstCellText && columnCount >= 3) {
    return true;
  }

  if (columnCount >= 3) {
    return true;
  }

  const dataRows = table.rows.slice(1);
  const hasMissingCategoryCell = dataRows.some((row) =>
    row.cells.length < columnCount ||
    row.cells.slice(0, columnCount).some((_, cellIndex) => !rowCellText(row, cellIndex)),
  );
  if (hasMissingCategoryCell) {
    return true;
  }

  const firstRowContainsOnlyCompactLabels = firstRow.cells.every((cell) => {
    const text = cleanExtractedText(cell.text);
    const paragraphCount = cell.paragraphs.filter((paragraph) => cleanExtractedText(paragraph.text)).length;
    return text.length > 0 && text.length <= 60 && paragraphCount <= 1;
  });
  const dataContainsMultipleItemsInCell = dataRows.some((row) =>
    row.cells.some(
      (cell) => cell.paragraphs.filter((paragraph) => cleanExtractedText(paragraph.text)).length > 1,
    ),
  );

  return firstRowContainsOnlyCompactLabels && dataContainsMultipleItemsInCell;
}

function parseDirectTablePairs(tables: TableInfo[]): Array<{ right: string; left: string }> {
  const pairs: Array<{ right: string; left: string }> = [];

  for (const table of tables) {
    const firstPairRowIndex = table.rows.findIndex(
      (row) => row.cells.filter((_, index) => rowCellText(row, index)).length >= 2,
    );
    const candidateRows = firstPairRowIndex >= 0
      ? table.rows.slice(firstPairRowIndex)
      : [];
    const rows = candidateRows.length > 1 && looksLikeDirectMatchingHeaderRow(candidateRows[0])
      ? candidateRows.slice(1)
      : candidateRows;

    for (const row of rows) {
      if (row.cells.length < 2) {
        continue;
      }

      const right = rowCellText(row, 0);
      const left = rowCellText(row, 1);
      if (right && left) {
        pairs.push({ right, left });
      }
    }

  }

  return uniqueMatchingPairs(pairs);
}

function looksLikeCompositeRelationTable(table: TableInfo): boolean {
  if (table.rows.length < 2 || table.rows[0].cells.length < 3) {
    return false;
  }

  const headers = table.rows[0].cells.map((_, index) => rowCellText(table.rows[0], index));
  return (
    /(?:מיקום|נקודה|פריט)/u.test(headers[0] ?? "") &&
    /(?:שורה|שורת|ציטוט|טקסט)/u.test(headers[1] ?? "") &&
    /(?:אמצעי|משמעות|הסבר|סוג)/u.test(headers.at(-1) ?? "")
  );
}

function parseCompositeRelationPairs(table: TableInfo): Array<{ right: string; left: string }> {
  return uniqueMatchingPairs(
    table.rows.slice(1).map((row) => {
      const values = row.cells.map((_, index) => rowCellText(row, index)).filter(Boolean);
      return {
        right: values.slice(0, -1).join(" — "),
        left: values.at(-1) ?? "",
      };
    }),
  );
}

function uniqueMatchingPairs(
  pairs: Array<{ right: string; left: string }>,
): Array<{ right: string; left: string }> {
  const seen = new Set<string>();
  return pairs.filter((pair) => {
    const right = cleanExtractedText(pair.right);
    const left = cleanExtractedText(pair.left);
    if (!right || !left) {
      return false;
    }

    const key = `${right}\u0000${left}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function parseMatchingPairsFromTables(
  tables: TableInfo[],
): Array<{ right: string; left: string }> {
  const pairs = tables.flatMap((table) =>
    looksLikeCompositeRelationTable(table)
      ? parseCompositeRelationPairs(table)
      : tableUsesCategoryColumns(table)
      ? parseTableHeaderSortingPairs([table])
      : parseDirectTablePairs([table]),
  );
  return uniqueMatchingPairs(pairs);
}

function isSelectionMatrixMarker(value: string): boolean {
  const normalized = cleanExtractedText(value).replace(/\s+/g, "").toLowerCase();
  return /^(?:x|v|1|כן|\+|✓|✔|☑|●|•)$/u.test(normalized);
}

function mergeCellParagraphItems(items: string[]): string[] {
  const merged: string[] = [];
  for (const item of items) {
    const previous = merged.at(-1);
    const isCitationContinuation =
      Boolean(previous) &&
      /["״”']\s*$/u.test(previous!) &&
      /^\([^()]{1,80}\)$/u.test(item);
    if (isCitationContinuation) {
      merged[merged.length - 1] = `${previous} ${item}`;
    } else {
      merged.push(item);
    }
  }
  return merged;
}

function prefixTableRowLabel(rowLabel: string, item: string): string {
  if (!rowLabel) {
    return item;
  }
  return /[?؟:：.!]$/u.test(rowLabel)
    ? `${rowLabel} ${item}`
    : `${rowLabel}: ${item}`;
}

function parseTableHeaderSortingPairs(tables: TableInfo[]): Array<{ right: string; left: string }> {
  const pairs: Array<{ right: string; left: string }> = [];

  for (const table of tables) {
    if (table.rows.length < 2) {
      continue;
    }

    const headers = table.rows[0].cells.map((cell) => cleanExtractedText(cell.text));
    const matrixValues = table.rows
      .slice(1)
      .flatMap((row) => row.cells.slice(1).map((cell) => cleanExtractedText(cell.text)))
      .filter(Boolean);
    const isSelectionMatrix =
      !headers[0] &&
      headers.slice(1).filter(Boolean).length >= 2 &&
      matrixValues.length > 0 &&
      matrixValues.every(isSelectionMatrixMarker);

    if (isSelectionMatrix) {
      for (const row of table.rows.slice(1)) {
        const item = cleanExtractedText(row.cells[0]?.text ?? "");
        if (!item) {
          continue;
        }
        row.cells.slice(1).forEach((cell, offset) => {
          const marker = cleanExtractedText(cell.text);
          const header = headers[offset + 1] ?? "";
          if (marker && header) {
            pairs.push({ right: item, left: header });
          }
        });
      }
      continue;
    }

    for (const row of table.rows.slice(1)) {
      const rowLabel = !headers[0] ? cleanExtractedText(row.cells[0]?.text ?? "") : "";
      row.cells.forEach((cell, cellIndex) => {
        const header = headers[cellIndex] ?? "";
        const cellItems = mergeCellParagraphItems(
          cell.paragraphs
            .map((paragraph) => cleanExtractedText(paragraph.text))
            .filter(Boolean),
        );
        const items = cellItems.length > 0 ? cellItems : [cleanExtractedText(cell.text)].filter(Boolean);
        if (items.length === 0 || !header) {
          return;
        }
        items.forEach((item) =>
          pairs.push({
            right: prefixTableRowLabel(rowLabel, item),
            left: header,
          }),
        );
      });
    }
  }

  return pairs;
}

function parseItems(paragraphs: ParagraphInfo[]): string[] {
  if (paragraphs.length <= 1) {
    return [];
  }

  const items: string[] = [];
  for (let i = 1; i < paragraphs.length; i += 1) {
    const text = cleanExtractedText(paragraphs[i].text);
    if (!text) {
      continue;
    }
    if (/^לצוות\s+ה?מודל/u.test(text)) {
      continue;
    }
    if (
      /^(?:גררו\s+ו?סדרו|סדרו\s+את|סדר\s+הפריטים\s+הנכון|הסדר\s+הנכון)/u.test(text)
    ) {
      continue;
    }
    if (!lineLooksLikeOption(text)) {
      continue;
    }
    items.push(stripOptionMarker(text).text);
  }
  return items;
}

function parseItemsFromTables(tables: TableInfo[]): string[] {
  const items: string[] = [];

  for (const table of tables) {
    const dataRows = table.rows.length > 1 ? table.rows.slice(1) : table.rows;
    for (const row of dataRows) {
      for (const cell of row.cells) {
        const text = cleanExtractedText(cell.text);
        if (!text) {
          continue;
        }
        if (
          /^(?:לצוות\s+ה?מודל|גררו\s+ו?סדרו|סדרו\s+את|סדר\s+הפריטים\s+הנכון|הסדר\s+הנכון)/u.test(
            text,
          )
        ) {
          continue;
        }
        items.push(stripOptionMarker(text).text);
      }
    }
  }

  return uniquePreserveOrder(items);
}

function extractOrderingInstructionFromTables(tables: TableInfo[]): string | null {
  const extractInstruction = (value: string): string | null => {
    const text = cleanExtractedText(value);
    if (!/^(?:גררו\s+ו?סדרו|סדרו\s+את).*(?:בסדר|מהשלב|לפי)/u.test(text)) {
      return null;
    }

    const instruction = text
      .replace(
        /(?:סדר\s+הפריטים\s+הנכון|הסדר\s+הנכון)(?:\s*\([^)]*\))?\s*:?.*$/u,
        "",
      )
      .trim();
    return instruction || null;
  };

  for (const table of tables) {
    for (const row of table.rows) {
      for (const cell of row.cells) {
        for (const paragraph of cell.paragraphs) {
          const instruction = extractInstruction(paragraph.text);
          if (instruction) {
            return instruction;
          }
        }

        const instruction = extractInstruction(cell.text);
        if (instruction) {
          return instruction;
        }
      }
    }
  }
  return null;
}

function extractMarkedTrueFalseAnswer(paragraph: ParagraphInfo): string | null {
  const markedSegments: string[] = [];
  let currentSegment = "";
  // An explicit answer highlight takes precedence over bold text used for the whole row.
  const hasHighlight = paragraph.runs.some(run =>
    Boolean(run.style.highlight) && !/^(none|white|auto|ffffff)$/iu.test(run.style.highlight ?? ""),
  );
  const mode = paragraph.runs.some(run => isRunMarked(run, "strict")) ? "strict" : "lenient";

  const flushSegment = (): void => {
    const normalized = cleanExtractedText(currentSegment);
    if (normalized) {
      markedSegments.push(normalized);
    }
    currentSegment = "";
  };

  for (const run of paragraph.runs) {
    if (hasHighlight
      ? Boolean(run.style.highlight) && !/^(none|white|auto|ffffff)$/iu.test(run.style.highlight ?? "")
      : isRunMarked(run, mode)) {
      currentSegment += run.text;
      continue;
    }

    if (currentSegment) {
      flushSegment();
    }
  }

  if (currentSegment) {
    flushSegment();
  }

  const combined = markedSegments.join(" ").replace(/\s+/g, " ").trim();
  if (!combined) {
    return null;
  }

  if (/לא\s*נכון/u.test(combined)) {
    return "לא נכון";
  }

  if (/נכון/u.test(combined)) {
    return "נכון";
  }

  return null;
}

function stripTrueFalseStatement(value: string): string {
  return cleanExtractedText(value)
    .replace(/[.。]\s*$/u, "")
    .replace(/\(\s*(?:נכון\s*\/\s*לא\s*נכון|לא\s*נכון\s*\/\s*נכון)\s*\)\s*$/u, "")
    .replace(/(?:נכון\s*\/\s*לא\s*נכון|לא\s*נכון\s*\/\s*נכון)\s*$/u, "")
    .replace(/^\s*(?:\d{1,2}|[א-ת])\s*[.)]\s*/u, "")
    .replace(/[\s.:：;,!?؟]+$/gu, "")
    .trim();
}

function parseTrueFalsePairsFromTables(
  tables: TableInfo[],
): Array<{ right: string; left: string }> {
  const pairs: Array<{ right: string; left: string }> = [];

  for (const table of tables) {
    const headerText = table.rows[0]?.cells
      .map((cell) => cleanExtractedText(cell.text))
      .join(" ") ?? "";
    const hasTrueFalseHeader = /נכון.*לא\s*נכון/u.test(headerText);
    const rows = hasTrueFalseHeader
      ? table.rows.slice(1)
      : table.rows;

    for (const row of rows) {
      let answer = row.cells
        .flatMap((cell) => cell.paragraphs)
        .map(extractMarkedTrueFalseAnswer)
        .find((value): value is string => Boolean(value));
      if (!answer && hasTrueFalseHeader) {
        const statementCell = row.cells.find((cell) => stripTrueFalseStatement(cell.text));
        const hasMarkedStatement = statementCell?.paragraphs.some((paragraph) =>
          paragraph.runs.some((run) => isRunMarked(run, "strict")),
        ) ?? false;
        answer = hasMarkedStatement ? "נכון" : "לא נכון";
      }
      if (!answer) {
        continue;
      }

      const statement = row.cells
        .map((cell) => stripTrueFalseStatement(cell.text))
        .filter((value) => value && value !== "נכון" && value !== "לא נכון")
        .sort((a, b) => b.length - a.length)[0];
      if (statement) {
        pairs.push({ right: statement, left: answer });
      }
    }
  }

  return uniqueMatchingPairs(pairs);
}

function parseTrueFalsePairs(paragraphs: ParagraphInfo[]): Array<{ right: string; left: string }> {
  const pairs: Array<{ right: string; left: string }> = [];

  for (let paragraphIndex = 0; paragraphIndex < paragraphs.length; paragraphIndex += 1) {
    const sourceParagraph = paragraphs[paragraphIndex];
    const nextParagraph = paragraphs[paragraphIndex + 1];
    if (
      nextParagraph &&
      /^(?:נכון\s*\/\s*לא\s*נכון|לא\s*נכון\s*\/\s*נכון)\s*[.]?$/u.test(nextParagraph.text.trim()) &&
      !/נכון\s*(?:או|\/)\s*לא\s*נכון/u.test(sourceParagraph.text)
    ) {
      const answer = extractMarkedTrueFalseAnswer(nextParagraph);
      const statement = stripTrueFalseStatement(sourceParagraph.text);
      if (answer && statement) {
        pairs.push({ right: statement, left: answer });
        paragraphIndex += 1;
        continue;
      }
    }
    const explicitBreakParagraphs = splitParagraphOnExplicitBreaks(sourceParagraph);
    const consumedBreakIndexes = new Set<number>();

    for (let index = 1; index < explicitBreakParagraphs.length; index += 1) {
      const answer = cleanExtractedText(explicitBreakParagraphs[index].text)
        .replace(/\s+/gu, " ")
        .trim();
      if (!/^(?:נכון|לא\s*נכון)$/u.test(answer)) {
        continue;
      }

      const statement = stripTrueFalseStatement(
        cleanExtractedText(explicitBreakParagraphs[index - 1].text),
      );
      if (!statement || /נכון\s*(?:או|\/)\s*לא\s*נכון/u.test(statement)) {
        continue;
      }

      pairs.push({ right: statement, left: answer.replace(/לא\s*נכון/u, "לא נכון") });
      consumedBreakIndexes.add(index - 1);
      consumedBreakIndexes.add(index);
    }

    const candidateParagraphs = explicitBreakParagraphs
      .filter((_, index) => !consumedBreakIndexes.has(index))
      .flatMap((paragraph) => splitParagraphOnRepeatedTrueFalseChoices(paragraph));
    for (const paragraph of candidateParagraphs) {
      const text = normalizeUrlsInText(cleanExtractedText(paragraph.text));
      if (!text) {
        continue;
      }

      if (/^(?:נכון\s*\/\s*לא\s*נכון|לא\s*נכון\s*\/\s*נכון)$/u.test(text)) {
        continue;
      }

      if (
        /^(?:סמנו|קבעו|בחרו|ציינו|כתבו)(?:\s|$)/u.test(text) &&
        /נכון\s*(?:או|\/)\s*לא\s*נכון/u.test(text)
      ) {
        continue;
      }

      const dualOptionMatch = text.match(
        /^(.*?)(?:[\s.:;\-–—]+)(נכון\s*\/\s*לא\s*נכון|לא\s*נכון\s*\/\s*נכון)\s*[.]?$/u,
      );
      if (dualOptionMatch) {
        const statement = cleanExtractedText(dualOptionMatch[1]).replace(/[\s.:;\-–—/]+$/u, "").trim();
        const answer = extractMarkedTrueFalseAnswer(paragraph);
        if (!statement || !answer) {
          continue;
        }

        pairs.push({ right: statement, left: answer });
        continue;
      }

      const match = text.match(TRUE_FALSE_PAIR_LINE_REGEX);
      if (!match) {
        continue;
      }

      const statement = cleanExtractedText(match[1]).replace(/[\s.:;\-–—]+$/u, "").trim();
      const answer = cleanExtractedText(match[2]).replace(/\s+/g, " ").trim();
      if (!statement || !answer) {
        continue;
      }

      pairs.push({ right: statement, left: answer });
    }
  }

  if (
    pairs.length === 0 &&
    paragraphs.length >= 3 &&
    /נכו(?:ן|נים)\s*(?:או|[/\\])\s*לא\s*נכו(?:ן|נים)/u.test(
      cleanExtractedText(paragraphs[0]?.text ?? ""),
    )
  ) {
    for (const paragraph of paragraphs.slice(1)) {
      const statement = stripTrueFalseStatement(paragraph.text);
      if (!statement || /נכו(?:ן|נים)\s*(?:או|[/\\])\s*לא\s*נכו(?:ן|נים)/u.test(statement)) {
        continue;
      }
      const marked = paragraph.runs.some((run) => isRunMarked(run, "strict"));
      pairs.push({ right: statement, left: marked ? "נכון" : "לא נכון" });
    }
  }

  return uniqueMatchingPairs(pairs);
}

function paragraphRawText(paragraph: ParagraphInfo): string {
  return paragraph.runs
    .map((run) => run.text ?? "")
    .join("")
    .replace(/\u00a0/gu, " ")
    .trim();
}

function splitParagraphOnExplicitBreaks(paragraph: ParagraphInfo): ParagraphInfo[] {
  const paragraphs: ParagraphInfo[] = [];
  let currentRuns: RunInfo[] = [];

  const commit = (): void => {
    const text = cleanExtractedText(currentRuns.map((run) => run.text).join(""));
    if (text) {
      paragraphs.push({
        ...paragraph,
        text,
        runs: currentRuns,
      });
    }
    currentRuns = [];
  };

  for (const run of paragraph.runs) {
    const parts = String(run.text ?? "").split(/\r?\n/u);
    parts.forEach((part, index) => {
      if (part) {
        currentRuns.push({ ...run, text: part });
      }
      if (index < parts.length - 1) {
        commit();
      }
    });
  }
  commit();

  return paragraphs.length > 0 ? paragraphs : [paragraph];
}

function sliceParagraphRuns(
  paragraph: ParagraphInfo,
  startOffset: number,
  endOffset: number,
): RunInfo[] {
  const slicedRuns: RunInfo[] = [];
  let offset = 0;

  for (const run of paragraph.runs) {
    const runText = String(run.text ?? "");
    const runStart = offset;
    const runEnd = runStart + runText.length;
    offset = runEnd;

    const overlapStart = Math.max(startOffset, runStart);
    const overlapEnd = Math.min(endOffset, runEnd);
    if (overlapStart >= overlapEnd) {
      continue;
    }

    slicedRuns.push({
      ...run,
      text: runText.slice(overlapStart - runStart, overlapEnd - runStart),
      style: { ...run.style },
    });
  }

  return slicedRuns;
}

function splitParagraphOnRepeatedTrueFalseChoices(paragraph: ParagraphInfo): ParagraphInfo[] {
  const rawText = paragraph.runs.map((run) => String(run.text ?? "")).join("");
  const matches = Array.from(
    rawText.matchAll(/(?:נכון\s*\/\s*לא\s*נכון|לא\s*נכון\s*\/\s*נכון)/gu),
  );
  if (matches.length <= 1) {
    return [paragraph];
  }

  const splitParagraphs: ParagraphInfo[] = [];
  let startOffset = 0;
  for (const match of matches) {
    const endOffset = (match.index ?? startOffset) + match[0].length;
    const runs = sliceParagraphRuns(paragraph, startOffset, endOffset);
    const text = cleanExtractedText(runs.map((run) => run.text).join(""));
    if (text) {
      splitParagraphs.push({
        ...paragraph,
        text,
        runs,
      });
    }
    startOffset = endOffset;
  }

  return splitParagraphs.length > 0 ? splitParagraphs : [paragraph];
}

function stripMatchingTerminalPunctuation(value: string): string {
  return cleanExtractedText(value)
    .replace(/[\s.:：;,!?؟]+$/gu, "")
    .trim();
}

function parseDelimitedMatchingPairs(
  paragraphs: ParagraphInfo[],
): Array<{ right: string; left: string }> {
  const pairs: Array<{ right: string; left: string }> = [];

  for (const paragraph of paragraphs.flatMap((item) => splitParagraphOnExplicitBreaks(item))) {
    const text = cleanExtractedText(paragraph.text);
    if (
      !text ||
      /^(?:עמודה\s+[אב][׳']?|ה?(?:פתרון|פתרונות)|אפשרויות?)(?:\s|[:：]|$)/u.test(text)
    ) {
      continue;
    }

    const compactListPair = paragraph.isListItem
      ? text.match(/^(.{1,300}?)[\-–—]\s*((?:לא\s+)?יצא(?:ה)?(?:\s+ידי\s+חובה.*)?)$/u)
      : null;
    const parentheticalCategoryPair = text.match(
      /^(.{1,400}?)\s*\(([^()]{1,120})\)\s*[.]?$/u,
    );
    const match =
      compactListPair ??
      parentheticalCategoryPair ??
      text.match(/^(.{1,180}?)\s*=\s*(.{1,400})$/u) ??
      text.match(/^(.{1,180}?)\s*>\s*(.{1,400})$/u) ??
      text.match(/^(.{1,180}?)\s+(?:[\-–—]\s*){2,}(.{1,400})$/u) ??
      text.match(/^(.{1,180}?)\s+[\-–—]\s+(.{1,400})$/u);
    if (!match) {
      continue;
    }

    const right = stripMatchingTerminalPunctuation(match[1]);
    const left = stripMatchingTerminalPunctuation(match[2]);
    if (right && left) {
      pairs.push({ right, left });
    }
  }

  return uniqueMatchingPairs(pairs);
}

function parseHebrewLabeledEntries(value: string): Array<{ label: string; text: string }> {
  const normalized = cleanExtractedText(value);
  const matches = Array.from(normalized.matchAll(/(?:^|\s)([א-ת])\.\s*/gu));
  if (matches.length === 0) {
    return [];
  }

  return matches
    .map((match, index) => {
      const start = (match.index ?? 0) + match[0].length;
      const end = matches[index + 1]?.index ?? normalized.length;
      return {
        label: match[1],
        text: stripMatchingTerminalPunctuation(normalized.slice(start, end)),
      };
    })
    .filter((entry) => entry.label && entry.text);
}

function parseNumericLabeledEntries(value: string): Array<{ label: string; text: string }> {
  const normalized = cleanExtractedText(value);
  const matches = Array.from(normalized.matchAll(/(?:^|\s)(\d{1,2})\.\s*/gu));
  if (matches.length === 0) {
    return [];
  }

  return matches
    .map((match, index) => {
      const start = (match.index ?? 0) + match[0].length;
      const end = matches[index + 1]?.index ?? normalized.length;
      return {
        label: match[1],
        text: stripMatchingTerminalPunctuation(normalized.slice(start, end)),
      };
    })
    .filter((entry) => entry.label && entry.text);
}

function parseSectionedMatchingSolutionPairs(
  paragraphs: ParagraphInfo[],
): Array<{ right: string; left: string }> {
  const texts = paragraphs
    .flatMap((paragraph) => splitParagraphOnExplicitBreaks(paragraph))
    .map((paragraph) => cleanExtractedText(paragraph.text))
    .filter(Boolean);
  const solutionIndex = texts.findIndex((text) =>
    /^(?:ה?(?:פתרון|פתרונות|תשובה|תשובות)|ההתאמות\s+הנכונות)\s*[:：]/u.test(text),
  );
  if (solutionIndex < 0) {
    return [];
  }

  const headingIndexes = texts
    .slice(0, solutionIndex)
    .map((text, index) => (/^[^?؟]{1,80}[:：]$/u.test(text) ? index : -1))
    .filter((index) => index >= 0);
  if (headingIndexes.length < 2) {
    return [];
  }

  const firstHeadingIndex = headingIndexes.at(-2)!;
  const secondHeadingIndex = headingIndexes.at(-1)!;
  const rightTexts = texts.slice(firstHeadingIndex + 1, secondHeadingIndex);
  const leftTexts = texts.slice(secondHeadingIndex + 1, solutionIndex);
  if (rightTexts.length === 0 || leftTexts.length === 0) {
    return [];
  }

  const rightByLabel = new Map<string, string>();
  rightTexts.forEach((text, index) => {
    const entries = parseNumericLabeledEntries(text);
    if (entries.length > 0) {
      entries.forEach((entry) => rightByLabel.set(entry.label, entry.text));
    } else {
      rightByLabel.set(String(index + 1), stripMatchingTerminalPunctuation(text));
    }
  });

  const hebrewLabels = "אבגדהוזחטיכלמנסעפצקרשת";
  const leftByLabel = new Map<string, string>();
  leftTexts.forEach((text, index) => {
    const entries = parseHebrewLabeledEntries(text);
    if (entries.length > 0) {
      entries.forEach((entry) => leftByLabel.set(entry.label, entry.text));
    } else {
      const label = hebrewLabels[index];
      if (label) {
        leftByLabel.set(label, stripMatchingTerminalPunctuation(text));
      }
    }
  });

  const mappingText = texts.slice(solutionIndex).join(" ");
  return uniqueMatchingPairs(
    Array.from(mappingText.matchAll(/(\d{1,2})\s*[\-–—]\s*([א-ת])/gu)).map((match) => ({
      right: rightByLabel.get(match[1]) ?? "",
      left: leftByLabel.get(match[2]) ?? "",
    })),
  );
}

function stripMatchingEntryLabel(value: string): string {
  return stripMatchingTerminalPunctuation(
    cleanExtractedText(value).replace(/^\s*(?:\d{1,2}|[א-ת])\s*[.)\-:：]\s*/u, ""),
  );
}

function parseTableMatchingSolutionPairs(
  tables: TableInfo[],
  paragraphs: ParagraphInfo[],
): Array<{ right: string; left: string }> {
  const mappingText = paragraphs
    .map((paragraph) => cleanExtractedText(paragraph.text))
    .filter((text) => /^(?:ה?(?:פתרון|פתרונות|תשובה|תשובות)|ההתאמות\s+הנכונות)\s*[:：]/u.test(text))
    .join(" ");
  const mappings = Array.from(
    mappingText.matchAll(/(\d{1,2})\s*[\-–—]\s*([א-ת])/gu),
  );
  if (mappings.length < 2) {
    return [];
  }

  for (const table of tables) {
    const rows = looksLikeDirectMatchingHeaderRow(table.rows[0])
      ? table.rows.slice(1)
      : table.rows;
    const rightByLabel = new Map<string, string>();
    const leftByLabel = new Map<string, string>();

    rows.forEach((row, index) => {
      if (row.cells.length < 2) {
        return;
      }
      const rawRight = rowCellText(row, 0);
      const rawLeft = rowCellText(row, 1);
      const explicitRightLabel = rawRight.match(/^\s*(\d{1,2})\s*[.)\-:：]\s*/u)?.[1];
      const explicitLeftLabel = rawLeft.match(/^\s*([א-ת])\s*[.)\-:：]\s*/u)?.[1];
      const right = stripMatchingEntryLabel(rawRight);
      const left = stripMatchingEntryLabel(rawLeft);
      if (right) {
        rightByLabel.set(explicitRightLabel ?? String(index + 1), right);
      }
      if (left) {
        const fallbackLabel = "אבגדהוזחטיכלמנסעפצקרשת"[index];
        const label = explicitLeftLabel ?? fallbackLabel;
        if (label) {
          leftByLabel.set(label, left);
        }
      }
    });

    const pairs = uniqueMatchingPairs(
      mappings.map((match) => ({
        right: rightByLabel.get(match[1]) ?? "",
        left: leftByLabel.get(match[2]) ?? "",
      })),
    );
    if (pairs.length === mappings.length) {
      return pairs;
    }
  }

  return [];
}

function parseIndexedMatchingSolutionPairs(
  paragraphs: ParagraphInfo[],
): Array<{ right: string; left: string }> {
  const texts = paragraphs.map((paragraph) => cleanExtractedText(paragraph.text));
  const firstColumnIndex = texts.findIndex((text) => /^עמודה\s*א[׳']?/u.test(text));
  const secondColumnIndex = texts.findIndex(
    (text, index) => index > firstColumnIndex && /^עמודה\s*ב[׳']?/u.test(text),
  );
  const solutionIndex = texts.findIndex(
    (text, index) =>
      index > secondColumnIndex &&
      /^(?:ה?(?:פתרון|פתרונות)|ההתאמות\s+הנכונות)\s*[:：]/u.test(text),
  );
  if (firstColumnIndex < 0 || secondColumnIndex < 0 || solutionIndex < 0) {
    return [];
  }

  const prompts = texts
    .slice(firstColumnIndex + 1, secondColumnIndex)
    .map(stripMatchingTerminalPunctuation)
    .filter(Boolean);
  const answersByLabel = new Map<string, string>();
  for (const text of texts.slice(secondColumnIndex + 1, solutionIndex)) {
    for (const entry of parseHebrewLabeledEntries(text)) {
      // Repeated labels in old templates usually hold the author's corrected wording.
      answersByLabel.set(entry.label, entry.text);
    }
  }

  const mappingText = texts.slice(solutionIndex).join(" ");
  const pairs = Array.from(mappingText.matchAll(/(\d{1,2})\s*[\-–—]\s*([א-ת])/gu))
    .map((match) => ({
      right: prompts[Number(match[1]) - 1] ?? "",
      left: answersByLabel.get(match[2]) ?? "",
    }));

  return uniqueMatchingPairs(pairs);
}

function parseMatchingPairsFromParagraphs(
  paragraphs: ParagraphInfo[],
): Array<{ right: string; left: string }> {
  const indexedPairs = parseIndexedMatchingSolutionPairs(paragraphs);
  if (indexedPairs.length > 0) {
    return indexedPairs;
  }

  const sectionedPairs = parseSectionedMatchingSolutionPairs(paragraphs);
  if (sectionedPairs.length > 0) {
    return sectionedPairs;
  }

  const terminalLabelPairs = parseTerminalHebrewLabelMatchingPairs(paragraphs);
  if (terminalLabelPairs.length > 0) {
    return terminalLabelPairs;
  }

  const delimitedPairs = parseDelimitedMatchingPairs(paragraphs);
  if (delimitedPairs.length > 0) {
    return delimitedPairs;
  }

  const compactPairs = parseCompactMatchingPairsFromParagraphs(paragraphs);
  if (compactPairs.length > 0) {
    return compactPairs;
  }

  const dashPairs = uniqueMatchingPairs(
    paragraphs.map((paragraph) => {
      const text = cleanExtractedText(paragraph.text);
      const match = text.match(/^(.{1,80}?)\s+[-–—]\s+(.{10,})$/u);
      return {
        right: cleanExtractedText(match?.[1] ?? ""),
        left: cleanExtractedText(match?.[2] ?? ""),
      };
    }),
  );
  return dashPairs.length >= 2 ? dashPairs : [];
}

function parseTerminalHebrewLabelMatchingPairs(
  paragraphs: ParagraphInfo[],
): Array<{ right: string; left: string }> {
  const texts = paragraphs
    .flatMap((paragraph) => splitParagraphOnExplicitBreaks(paragraph))
    .map((paragraph) => cleanExtractedText(paragraph.text))
    .filter(Boolean);
  const referencedItems = texts.flatMap((text, index) => {
    if (/^[א-ת]\s*[.)]/u.test(text)) {
      return [];
    }
    const match = text.match(/^(.{5,500}?)\s+([א-ת])\s*[.:;]?\s*$/u);
    const right = stripMatchingTerminalPunctuation(match?.[1] ?? "");
    return match?.[2] && right
      ? [{ index, label: match[2], right }]
      : [];
  });
  const referencedLabels = new Set(referencedItems.map((item) => item.label));
  if (referencedLabels.size < 2) {
    return [];
  }

  const lastReferenceIndex = Math.max(...referencedItems.map((item) => item.index));
  const answersByLabel = new Map<string, string>();
  for (const text of texts.slice(lastReferenceIndex + 1)) {
    for (const entry of parseHebrewLabeledEntries(text)) {
      if (referencedLabels.has(entry.label)) {
        answersByLabel.set(entry.label, entry.text);
      }
    }
  }

  const pairs = referencedItems.map((item) => ({
    right: item.right,
    left: answersByLabel.get(item.label) ?? "",
  }));
  return pairs.length >= 2 && pairs.every((pair) => pair.right && pair.left)
    ? uniqueMatchingPairs(pairs)
    : [];
}

function parseCompactMatchingPairsFromParagraphs(
  paragraphs: ParagraphInfo[],
): Array<{ right: string; left: string }> {
  const texts = paragraphs
    .map((paragraph) => stripMatchingTerminalPunctuation(paragraph.text))
    .filter(Boolean);
  if (texts.length < 3) {
    return [];
  }

  const prompt = texts[0] ?? "";
  const binaryCategoryMatch = prompt.match(
    /מה\s+([א-ת][א-ת'׳״\-]{0,24})\s+ומה\s+([א-ת][א-ת'׳״\-]{0,24})(?:\s|[?؟]|$)/u,
  );
  if (binaryCategoryMatch) {
    const categories = uniquePreserveOrder([
      binaryCategoryMatch[1] ?? "",
      binaryCategoryMatch[2] ?? "",
    ]).filter(Boolean);
    const binaryPairs = uniqueMatchingPairs(
      texts.slice(1).flatMap((text) => {
        const category = categories.find((candidate) => text.endsWith(` ${candidate}`));
        if (!category) {
          return [];
        }
        const right = stripMatchingTerminalPunctuation(
          text.slice(0, -(category.length + 1)),
        );
        return right ? [{ right, left: category }] : [];
      }),
    );
    if (binaryPairs.length >= 2) {
      return binaryPairs;
    }
  }

  const rowCandidates = texts.slice(1).filter((text) => {
    const words = text.split(/\s+/u).filter(Boolean);
    return words.length >= 2 && words.length <= 16 && !/[?؟]/u.test(text);
  });
  if (rowCandidates.length < 4) {
    return [];
  }

  const suffixCounts = new Map<string, number>();
  for (const text of rowCandidates) {
    const words = text.split(/\s+/u).filter(Boolean);
    const maxSuffixWords = Math.min(4, words.length - 1);
    for (let suffixWords = 1; suffixWords <= maxSuffixWords; suffixWords += 1) {
      const suffix = words.slice(-suffixWords).join(" ");
      suffixCounts.set(suffix, (suffixCounts.get(suffix) ?? 0) + 1);
    }
  }

  const repeatedSuffixes = Array.from(suffixCounts.entries())
    .filter(([, count]) => count >= 2)
    .map(([suffix]) => suffix)
    .sort((left, right) => right.split(/\s+/u).length - left.split(/\s+/u).length);
  const pairs = uniqueMatchingPairs(
    rowCandidates.flatMap((text) => {
      const suffix = repeatedSuffixes.find((candidate) => text.endsWith(` ${candidate}`));
      if (!suffix) {
        return [];
      }
      const right = stripMatchingTerminalPunctuation(
        text.slice(0, -(suffix.length + 1)),
      );
      return right ? [{ right, left: suffix }] : [];
    }),
  );
  const distinctAnswers = new Set(
    pairs.map((pair) => normalizeMatchingComparisonText(pair.left)),
  );
  return pairs.length >= 4 && distinctAnswers.size >= 2 ? pairs : [];
}

function parseMatchingOptionValues(paragraphs: ParagraphInfo[]): string[] {
  const values = paragraphs.flatMap((paragraph) => {
    const text = cleanExtractedText(paragraph.text);
    const match = text.match(
      /^(?:ה)?(?:אפשרויות|אפשריות|אפשרות)(?:\s+הן)?\s*[:：]\s*(.+)$/u,
    );
    if (!match) {
      return [];
    }

    const labeledEntries = parseHebrewLabeledEntries(match[1]);
    if (labeledEntries.length >= 2) {
      return labeledEntries.map((entry) => entry.text);
    }

    const slashSeparated = match[1]
      .split(/\s*(?:\/|\||;|؛)\s*/u)
      .map(stripMatchingTerminalPunctuation)
      .filter(Boolean);
    if (slashSeparated.length >= 2) {
      return slashSeparated;
    }

    return match[1]
      .split(/\s*[,،]\s*/u)
      .map(stripMatchingTerminalPunctuation)
      .filter(Boolean);
  });

  return uniquePreserveOrder(values);
}

function parsePseudoTablePairs(
  paragraphs: ParagraphInfo[],
): Array<{ right: string; left: string }> {
  const headerIndex = paragraphs.findIndex((paragraph) => {
    const text = cleanExtractedText(paragraph.text);
    return /^(?:דמות\s+תפקיד|סוג\s+ההתנגדות\s+ביטוי)/u.test(text);
  });
  if (headerIndex < 0) {
    return [];
  }

  const header = cleanExtractedText(paragraphs[headerIndex].text);
  const pairs: Array<{ right: string; left: string }> = [];
  for (const paragraph of paragraphs.slice(headerIndex + 1)) {
    const normalized = cleanExtractedText(paragraph.text);
    const raw = paragraphRawText(paragraph);
    if (!normalized) {
      continue;
    }

    if (/^סוג\s+ההתנגדות\s+ביטוי/u.test(header)) {
      const quoteMatch = normalized.match(/^(.*?)\s+(["״“][\s\S]+["״”])\s*$/u);
      if (!quoteMatch) {
        break;
      }
      const right = cleanExtractedText(quoteMatch[1]);
      const left = cleanExtractedText(quoteMatch[2]);
      if (right && left) {
        pairs.push({ right, left });
      }
      continue;
    }

    const tabColumns = raw
      .split(/\t+/u)
      .map((value) => cleanExtractedText(value))
      .filter(Boolean);
    if (tabColumns.length >= 2) {
      pairs.push({ right: tabColumns[0], left: tabColumns.slice(1).join(" ") });
      continue;
    }

    const characterRow = normalized.match(/^(\S+)\s+(.+)$/u);
    if (!characterRow) {
      break;
    }
    pairs.push({
      right: cleanExtractedText(characterRow[1]),
      left: cleanExtractedText(characterRow[2]),
    });
  }

  return pairs;
}

function normalizeMatchingComparisonText(value: string): string {
  return cleanExtractedText(value)
    .replace(/^(?:\d{1,2}|[א-ת])\s*[.)]\s*/u, "")
    .replace(/[\s.:：;,!?؟\-–—"'״”“‘’()[\]{}]+$/gu, "")
    .replace(/^[\s.:：;,!?؟\-–—"'״”“‘’()[\]{}]+/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function paragraphIsMatchingPairData(
  paragraph: ParagraphInfo,
  pairs: Array<{ right: string; left: string }>,
): boolean {
  const text = normalizeMatchingComparisonText(paragraph.text);
  if (!text) {
    return false;
  }

  if (parseTrueFalsePairs([paragraph]).length > 0) {
    return true;
  }

  if (/^(?:דמות\s+תפקיד|ביטוי\s+משמעות|ביטוי\s+מהפסוק\s+משמעות|טיעון\s+פירוש|ציטוט\s+הסבר|סוג\s+ההתנגדות\s+ביטוי)/u.test(text)) {
    return true;
  }

  if (/^(?:היגד(?:\s+מן\s+הסרטון)?|דימוי|משמעות|רעיון|יצירה)\s*[:：]?$/u.test(text)) {
    return true;
  }

  const normalizedPairs = pairs.map((pair) => ({
    right: normalizeMatchingComparisonText(pair.right),
    left: normalizeMatchingComparisonText(pair.left),
  }));

  if (
    normalizedPairs.some(({ right, left }) =>
      text === right ||
      text === left ||
      text === `${right} ${left}` ||
      text === `${left} ${right}` ||
      (text.startsWith(right) && /^[א-ת0-9]$/u.test(text.slice(right.length).trim())),
    )
  ) {
    return true;
  }

  const values = uniquePreserveOrder(
    normalizedPairs
      .flatMap(({ right, left }) => [right, left])
      .filter((value) => value.length >= 2)
      .sort((a, b) => b.length - a.length),
  );
  let residue = text;
  for (const value of values) {
    residue = residue.split(value).join(" ");
  }
  residue = residue
    .replace(/נכון\s*\/\s*לא\s*נכון|לא\s*נכון\s*\/\s*נכון/gu, " ")
    .replace(/(?:^|\s)\d{1,2}\s*[.)]\s*/gu, " ")
    .replace(/[\s.:：;,!?؟=<>\-–—"'״”“‘’()[\]{}|/]+/gu, "")
    .trim();
  return residue.length === 0;
}

function stripEmbeddedMatchingPairDataFromPrompt(
  paragraph: ParagraphInfo,
  pairs: Array<{ right: string; left: string }>,
): ParagraphInfo {
  const text = cleanExtractedText(paragraph.text);
  if (!/(?:התאימ|שייכ|חבר|גרר)/u.test(text)) {
    return paragraph;
  }

  const pairStarts = uniquePreserveOrder(
    pairs
      .map((pair) => cleanExtractedText(pair.right))
      .filter((value) => value.length >= 4),
  )
    .map((value) => text.indexOf(value))
    .filter((index) => index >= 0)
    .sort((left, right) => left - right);
  if (pairStarts.length < 2) {
    return paragraph;
  }

  const instruction = text.slice(0, pairStarts[0]).trim();
  return instruction.length >= 12
    ? cloneParagraphWithText(paragraph, instruction)
    : paragraph;
}

function extractMatchingPromptParagraphs(
  paragraphs: ParagraphInfo[],
  pairs: Array<{ right: string; left: string }>,
): ParagraphInfo[] {
  const firstColumnIndex = paragraphs.findIndex((paragraph) =>
    /^עמודה\s*א[׳']?(?:\s|[:：\-–—]|$)/u.test(cleanExtractedText(paragraph.text)),
  );
  const hasSecondColumn = paragraphs.some((paragraph, index) =>
    index > firstColumnIndex &&
    /^עמודה\s*ב[׳']?(?:\s|[:：\-–—]|$)/u.test(cleanExtractedText(paragraph.text)),
  );
  const answerValues = new Set(
    pairs.map((pair) => normalizeMatchingComparisonText(pair.left)).filter(Boolean),
  );

  return paragraphs
    .map((paragraph) => stripEmbeddedMatchingPairDataFromPrompt(paragraph, pairs))
    .filter((paragraph, index) => {
    const text = cleanExtractedText(paragraph.text);
    if (firstColumnIndex >= 0 && hasSecondColumn && index >= firstColumnIndex) {
      return false;
    }
    if (
      /^(?:עמודה\s+[אב][׳']?|ה?(?:פתרון|פתרונות|תשובה|תשובות)|ההתאמות\s+הנכונות|(?:ה)?(?:אפשרויות|אפשריות|אפשרות)(?:\s+הן)?)(?:\s|[:：]|$)/u.test(text) ||
      /^לצוות\s+(?:ה?מודל|הפיתוח)(?:\s|[:：\-–—]|$)/u.test(text) ||
      /^(?:\d{1,2}\s*[\-–—]\s*[א-ת]\s*,?\s*){2,}$/u.test(text)
    ) {
      return false;
    }

    const labeledEntries = parseHebrewLabeledEntries(text);
    if (
      labeledEntries.length > 0 &&
      labeledEntries.every((entry) =>
        answerValues.has(normalizeMatchingComparisonText(entry.text)),
      )
    ) {
      return false;
    }

    return !paragraphIsMatchingPairData(paragraph, pairs);
    });
}

function extractOrderingPromptParagraphs(
  paragraphs: ParagraphInfo[],
  items: string[],
): ParagraphInfo[] {
  const itemValues = new Set(items.map(normalizeMatchingComparisonText).filter(Boolean));
  return paragraphs.filter((paragraph) => {
    const text = cleanExtractedText(paragraph.text);
    return (
      !/^לצוות\s+ה?מודל/u.test(text) &&
      !/^(?:סדר\s+הפריטים\s+הנכון|הסדר\s+הנכון)(?:\s*\([^)]*\))?\s*:?/u.test(text) &&
      !itemValues.has(normalizeMatchingComparisonText(text))
    );
  });
}

function collectNestedTableParagraphs(tables: TableInfo[]): ParagraphInfo[] {
  return tables.flatMap((table) =>
    table.rows.flatMap((row) => row.cells.flatMap((cell) => cell.paragraphs)),
  );
}

function inferInlineMarkedWords(text: string): string[] {
  const normalized = cleanExtractedText(text);
  const candidates: string[] = [];
  const answerLabel = normalized.match(
    /(?:תשובה\s*[:：]\s*)["״“]?([^"״”()]{1,60})["״”]?\)?\s*$/u,
  )?.[1];
  const trailingParenthesis = normalized.match(/\(([^()]{1,40})\)\s*[.!]?$/u)?.[1];
  const trailingDash = normalized.match(/[–—-]\s*([א-ת][א-ת\s]{0,30})[.!]?\s*$/u)?.[1];

  for (const candidate of [answerLabel, trailingParenthesis, trailingDash]) {
    const value = cleanExtractedText(candidate ?? "");
    if (
      !value ||
      /\d/u.test(value) ||
      /(?:בחרו|סמנו|מילים|משפטים|תשובות|שורות|צהוב|אדום)/u.test(value)
    ) {
      continue;
    }
    candidates.push(value.replace(/^["״“]|["״”]$/gu, ""));
  }

  return uniquePreserveOrder(candidates);
}

function inferCaseAndLawMarkedPhrases(paragraphs: ParagraphInfo[]): string[] {
  const normalizeInstructionText = (value: string) =>
    cleanExtractedText(value)
      .normalize("NFKD")
      .replace(/[\u0591-\u05c7]/gu, "")
      .replace(/["״׳']/gu, "")
      .toLowerCase();
  const normalizedParagraphs = paragraphs.map((paragraph) =>
    normalizeInstructionText(paragraph.text),
  );
  const combinedInstructions = normalizedParagraphs.join("\n");
  const hasCaseInstruction = /(?:סמנו[^\n]*את\s+(?:שלושת\s+)?ה?מקר(?:ים|ה)|ה?מקר(?:ים|ה)[^\n]*(?:בירוק|סמנו))/u.test(
    combinedInstructions,
  );
  const hasLawInstruction = /(?:סמנו[^\n]*את\s+(?:שלושת\s+)?ה?די(?:נים|ן)|ה?די(?:נים|ן)[^\n]*(?:בצהוב|סמנו))/u.test(
    combinedInstructions,
  );
  const hasSpeakerInstruction = /(?:סמנו[^\n]*את\s+ה?אומר(?:ים)?|ה?אומר(?:ים)?[^\n]*(?:בתכלת|סמנו))/u.test(
    combinedInstructions,
  );
  const instructionIndex = normalizedParagraphs.findIndex(
    (text) =>
      (/מקר(?:ים|ה)/u.test(text) || /אומר(?:ים)?/u.test(text)) &&
      /די(?:נים|ן)/u.test(text),
  );

  if (hasSpeakerInstruction && hasLawInstruction) {
    const markedPhrases = paragraphs.slice(Math.max(0, instructionIndex + 1)).flatMap((paragraph) => {
      const text = cleanExtractedText(paragraph.text);
      const normalizedText = normalizeInstructionText(text);
      const colonIndex = text.search(/[:：]/u);
      if (colonIndex < 1 || !/אומר(?:ים)?/u.test(normalizedText.slice(0, colonIndex + 1))) {
        return [];
      }

      const speaker = text.slice(0, colonIndex).trim();
      const law = text.slice(colonIndex + 1).replace(/[.,;:：!?؟]+$/u, "").trim();
      return speaker && law ? [speaker, law] : [];
    });
    if (markedPhrases.length >= 2) {
      return uniquePreserveOrder(markedPhrases);
    }
  }

  if (hasCaseInstruction && hasLawInstruction) {
    const contentHeadingIndex = normalizedParagraphs.findIndex((text) => /^תוכן\s*:?$/u.test(text));
    const sourceStartIndex = Math.max(instructionIndex + 1, contentHeadingIndex + 1, 0);
    const expectedCaseCount = /(?:שלושה|שלושת|3)\s+(?:מקרים|חלקים)/u.test(combinedInstructions) ? 3 : null;
    const includeTitle = /(?:סמנו[^\n]*את\s+הכותרת|הכותרת[^\n]*(?:בכתום|סמנו))/u.test(
      combinedInstructions,
    );
    const markedPhrases: string[] = [];
    let casesFound = 0;

    if (includeTitle) {
      const titleParagraph = paragraphs
        .slice(sourceStartIndex)
        .find((paragraph) => /\?\s*$/u.test(cleanExtractedText(paragraph.text)));
      const titleText = cleanExtractedText(titleParagraph?.text ?? "").replace(/[.!]+$/u, "");
      if (titleText) markedPhrases.push(titleText);
    }

    for (const paragraph of paragraphs.slice(sourceStartIndex)) {
      if (expectedCaseCount !== null && casesFound >= expectedCaseCount) break;
      const text = cleanExtractedText(paragraph.text);
      if (!text || /^תוכן\s*:?$/u.test(normalizeInstructionText(text))) continue;

      const dashMatch = text.match(/^(.+?)\s+[-–—]\s+(.+)$/u);
      if (dashMatch) {
        const caseText = cleanExtractedText(dashMatch[1] ?? "").replace(/[.,;:：!?؟]+$/u, "");
        const lawText = cleanExtractedText(dashMatch[2] ?? "").replace(/[.,;:：!?؟]+$/u, "");
        if (caseText && lawText) {
          markedPhrases.push(caseText, lawText);
          casesFound += 1;
        }
        continue;
      }

      const normalizedText = normalizeInstructionText(text);
      if (/^(?:שעל|רבי\s)/u.test(normalizedText)) continue;
      const saysMatch = text.match(/^(.+?)\s+((?:הוּא\s+)?אוֹמֵר|(?:הוא\s+)?אומר)\s*[:：]?\s*(.+)$/u);
      if (!saysMatch) continue;
      const caseText = cleanExtractedText(saysMatch[1] ?? "").replace(/[.,;:：!?؟]+$/u, "");
      const lawText = cleanExtractedText(
        `${saysMatch[2] ?? ""}${saysMatch[3] ? `: ${saysMatch[3]}` : ""}`,
      ).replace(/[.,;:：!?؟]+$/u, "");
      if (caseText && lawText) {
        markedPhrases.push(caseText, lawText);
        casesFound += 1;
      }
    }

    if (casesFound > 0) return uniquePreserveOrder(markedPhrases);
  }

  const explicitLawInstructionIndex = paragraphs.findIndex((paragraph) =>
    /סמנו(?:\s+בצהוב)?\s+את\s+הדין(?:\s|$)/u.test(
      cleanExtractedText(paragraph.text),
    ),
  );
  const ruleHeadingIndex = paragraphs.findIndex(
    (paragraph, index) =>
      index > explicitLawInstructionIndex &&
      /^זה\s+הכלל\s*[:：]?$/u.test(
        cleanExtractedText(paragraph.text)
          .normalize("NFKD")
          .replace(/[\u0591-\u05c7]/gu, ""),
      ),
  );
  if (explicitLawInstructionIndex < 0 || ruleHeadingIndex < 0) {
    return [];
  }

  return uniquePreserveOrder(
    paragraphs
      .slice(ruleHeadingIndex + 1)
      .map((paragraph) => cleanExtractedText(paragraph.text).replace(/[.,;:：!?؟]+$/u, ""))
      .filter(Boolean),
  );
}

function shouldPreferInferredCaseAndLawPhrases(
  paragraphs: ParagraphInfo[],
  markedWords: string[],
): boolean {
  const combined = paragraphs
    .map((paragraph) => cleanExtractedText(paragraph.text))
    .join("\n")
    .normalize("NFKD")
    .replace(/[\u0591-\u05c7]/gu, "")
    .replace(/["״׳']/gu, "");
  if (!/מקר(?:ים|ה)/u.test(combined) || !/די(?:נים|ן)/u.test(combined)) return false;
  if (markedWords.length <= 1) return true;

  const metadataWords = new Set([
    "כאמד",
    "קמד",
    "ט",
    "כותרת",
    "אומר",
    "מקרה",
    "דין",
    "טעם",
  ]);
  return markedWords.every((word) =>
    metadataWords.has(
      cleanExtractedText(word)
        .normalize("NFKD")
        .replace(/[\u0591-\u05c7]/gu, "")
        .replace(/["״׳'(),]/gu, "")
        .trim(),
    ),
  );
}

function inferExplicitDelimitedMarkedWords(paragraphs: ParagraphInfo[]): string[] {
  return uniquePreserveOrder(
    paragraphs.flatMap((paragraph) =>
      Array.from(cleanExtractedText(paragraph.text).matchAll(/==([^=\r\n]+?)==/gu))
        .map((match) => cleanGapfillListValue(match[1] ?? ""))
        .filter(Boolean),
    ),
  );
}

function inferColorLegendMarkedPhrases(paragraphs: ParagraphInfo[]): string[] {
  const normalized = paragraphs.map((paragraph) =>
    cleanExtractedText(paragraph.text)
      .normalize("NFKD")
      .replace(/[\u0591-\u05c7]/gu, "")
      .replace(/["״׳']/gu, "")
      .trim(),
  );
  const legendIndexes = normalized
    .map((text, index) => ({ text, index }))
    .filter(({ text }) =>
      /(?:סמנו|בצבע).*(?:צהוב|ירוק|תכלת|כחול|אדום|כתום)/u.test(text),
    )
    .map(({ index }) => index);
  if (legendIndexes.length === 0) {
    return [];
  }

  const sourceStartIndex = Math.max(...legendIndexes) + 1;
  return uniquePreserveOrder(
    paragraphs
      .slice(sourceStartIndex)
      .map((paragraph) => cleanExtractedText(paragraph.text))
      .filter(Boolean)
      .filter((text, index) => !(index === 0 && /[?؟]\s*$/u.test(text)))
      .map((text) => text.replace(/[.,;:：!?؟]+$/u, "").trim())
      .filter(Boolean),
  );
}

const GAPFILL_METADATA_LABEL_PATTERN =
  /^(?:תשובה|מילים\s+חסרות|מחסן(?:\s+ה?מילים?)?|בנק(?:\s+ה?מילים?)?|תרמילון|מילות?\s+הסחה|מסיחים)\s*[:：]/u;

function cleanGapfillListValue(value: string): string {
  return cleanExtractedText(value)
    .replace(/^==|==$/gu, "")
    .replace(/^["״“]|["״”]$/gu, "")
    .replace(/[.,;]+$/gu, "")
    .trim();
}

function splitGapfillListValues(value: string): string[] {
  return value
    .split(/\s*(?:[/,;|]|\r?\n)\s*/u)
    .map(cleanGapfillListValue)
    .filter(Boolean);
}

function inferLabeledMissingWords(paragraphs: ParagraphInfo[]): string[] {
  return uniquePreserveOrder(
    paragraphs.flatMap((paragraph) => {
      const match = cleanExtractedText(paragraph.text).match(
        /^(?:תשובה|מילים\s+חסרות)\s*[:：]\s*(.+)$/u,
      );
      return match?.[1] ? splitGapfillListValues(match[1]) : [];
    }),
  );
}

function normalizeGapfillComparisonValue(value: string): string {
  return cleanGapfillListValue(value)
    .normalize("NFKC")
    .replace(/[\s.:：,;!?؟\-–—'"״”“‘’()[\]{}]+/gu, "")
    .toLocaleLowerCase("he");
}

function inferMissingWordDistractors(
  paragraphs: ParagraphInfo[],
  missingWords: string[],
): string[] {
  if (missingWords.length === 0) {
    return [];
  }

  const answerKeys = new Set(
    missingWords
      .flatMap((word) => [word, ...splitGapfillListValues(word)])
      .map(normalizeGapfillComparisonValue)
      .filter(Boolean),
  );
  const bankValues = uniquePreserveOrder(
    paragraphs.flatMap((paragraph) => {
      const match = cleanExtractedText(paragraph.text).match(
        /^(?:מחסן(?:\s+ה?מילים?)?|בנק(?:\s+ה?מילים?)?|תרמילון|מילות?\s+הסחה|מסיחים)\s*[:：]\s*(.+)$/u,
      );
      return match?.[1] ? splitGapfillListValues(match[1]) : [];
    }),
  );

  return bankValues.filter(
    (value) => !answerKeys.has(normalizeGapfillComparisonValue(value)),
  );
}

function isGapfillMetadataParagraph(paragraph: ParagraphInfo): boolean {
  return GAPFILL_METADATA_LABEL_PATTERN.test(cleanExtractedText(paragraph.text));
}

interface ChoiceOptionEntry {
  marker: string | null;
  text: string;
  originalText: string;
  marked: boolean;
  strictMarked: boolean;
}

function splitParagraphOnRepeatedChoiceMarkers(paragraph: ParagraphInfo): ParagraphInfo[] {
  const rawText = paragraph.runs.map((run) => String(run.text ?? "")).join("");
  const matches = Array.from(
    rawText.matchAll(/(?<!\S)(?:[א-תA-Za-z]|\d{1,3})\s*[.)]\s+/gu),
  );
  if (matches.length <= 1) {
    return [paragraph];
  }

  const paragraphs: ParagraphInfo[] = [];
  matches.forEach((match, index) => {
    const startOffset = match.index ?? 0;
    const endOffset = matches[index + 1]?.index ?? rawText.length;
    const runs = sliceParagraphRuns(paragraph, startOffset, endOffset);
    const text = cleanExtractedText(runs.map((run) => run.text).join(""));
    if (text) {
      paragraphs.push({
        ...paragraph,
        text,
        runs,
        isListItem: paragraph.isListItem && index === 0,
      });
    }
  });

  return paragraphs.length > 1 ? paragraphs : [paragraph];
}

function extractOptionEntriesFromParagraph(paragraph: ParagraphInfo): ChoiceOptionEntry[] {
  const splitParagraphs = splitParagraphOnRepeatedChoiceMarkers(paragraph);
  if (splitParagraphs.length > 1) {
    return splitParagraphs.flatMap((item) => extractOptionEntriesFromParagraph(item));
  }

  const lines: Array<{ text: string; marked: boolean; strictMarked: boolean }> = [];
  let currentText = "";
  let currentMarked = false;
  let currentStrictMarked = false;

  const flushLine = (): void => {
    const normalized = cleanExtractedText(currentText);
    if (normalized) {
      lines.push({
        text: normalized,
        marked: currentMarked,
        strictMarked: currentStrictMarked,
      });
    }
    currentText = "";
    currentMarked = false;
    currentStrictMarked = false;
  };

  const sourceRuns =
    paragraph.runs.length > 0
      ? paragraph.runs
      : [{ text: paragraph.text, style: createEmptyRunStyle() }];

  for (const run of sourceRuns) {
    const parts = String(run.text ?? "").split(/\r?\n/u);
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index];
      if (part) {
        currentText += part;
        currentMarked = currentMarked || isRunMarked(run as RunInfo, "lenient");
        currentStrictMarked = currentStrictMarked || isRunMarked(run as RunInfo, "strict");
      }

      if (index < parts.length - 1) {
        flushLine();
      }
    }
  }

  flushLine();

  if (lines.length === 0) {
    return [];
  }

  return lines
    .filter((line) => lineLooksLikeOption(line.text))
    .map((line) => ({
      originalText: line.text,
      ...stripOptionMarker(line.text),
      marked: line.marked,
      strictMarked: line.strictMarked,
    }))
    .filter((entry) => entry.text.length > 0);
}

function isGroupedChoiceOptionHeading(text: string): boolean {
  return /^(?:הסבר|אפשרות)\s+[א-תA-Za-z0-9]+\s*[:：-]/u.test(cleanExtractedText(text));
}

function extractGroupedChoiceOptionEntries(
  paragraphs: ParagraphInfo[],
): ChoiceOptionEntry[] | null {
  if (!paragraphs.some((paragraph) => isGroupedChoiceOptionHeading(paragraph.text))) {
    return null;
  }

  const groups: ParagraphInfo[][] = [];
  let currentGroup: ParagraphInfo[] = [];
  for (const paragraph of paragraphs) {
    if (isGroupedChoiceOptionHeading(paragraph.text)) {
      if (currentGroup.length > 0) {
        groups.push(currentGroup);
      }
      currentGroup = [paragraph];
      continue;
    }

    if (currentGroup.length > 0) {
      currentGroup.push(paragraph);
    }
  }
  if (currentGroup.length > 0) {
    groups.push(currentGroup);
  }

  return groups
    .map((group) => {
      const originalText = group
        .map((paragraph) => cleanExtractedText(paragraph.text))
        .filter(Boolean)
        .join("\n");
      const heading = cleanExtractedText(group[0]?.text ?? "");
      const marker = heading.match(/^(?:הסבר|אפשרות)\s+([א-תA-Za-z0-9]+)/u)?.[1] ?? null;
      return {
        marker,
        text: originalText,
        originalText,
        marked: group.some((paragraph) =>
          paragraph.runs.some((run) => isRunMarked(run, "lenient")),
        ),
        strictMarked: group.some((paragraph) =>
          paragraph.runs.some((run) => isRunMarked(run, "strict")),
        ),
      };
    })
    .filter((entry) => entry.text.length > 0);
}

function findChoiceOptionStartIndex(paragraphs: ParagraphInfo[]): number {
  const explicitMarkerIndex = paragraphs.findIndex((paragraph) =>
    extractOptionEntriesFromParagraph(paragraph).some((entry) => entry.marker != null),
  );
  const listItemIndex = paragraphs.findIndex((paragraph, index) => index > 0 && paragraph.isListItem);
  if (explicitMarkerIndex >= 0 && listItemIndex >= 0 && listItemIndex < explicitMarkerIndex) {
    const paragraphsBeforeExplicitMarker = paragraphs.slice(listItemIndex, explicitMarkerIndex);
    if (
      paragraphsBeforeExplicitMarker.length >= 2 &&
      paragraphsBeforeExplicitMarker.every((paragraph) => paragraph.isListItem)
    ) {
      return listItemIndex;
    }
  }
  if (explicitMarkerIndex >= 0) {
    return explicitMarkerIndex;
  }

  return listItemIndex >= 0 ? listItemIndex : Math.min(1, paragraphs.length);
}

function splitParagraphAtManualBreaks(paragraph: ParagraphInfo): ParagraphInfo[] {
  const lines: ParagraphInfo[] = [];
  let currentRuns: RunInfo[] = [];
  let currentText = "";

  const flushLine = (): void => {
    const text = cleanExtractedText(currentText);
    if (text) {
      lines.push({
        text,
        runs: currentRuns.length > 0
          ? currentRuns.map((run) => ({ ...run, style: { ...run.style } }))
          : [{ text, style: createEmptyRunStyle() }],
        isListItem: paragraph.isListItem && lines.length === 0,
        ...(paragraph.hyperlinkUrls?.length
          ? { hyperlinkUrls: [...paragraph.hyperlinkUrls] }
          : {}),
        ...(paragraph.embeddedImages?.length && lines.length === 0
          ? { embeddedImages: paragraph.embeddedImages.map((image) => ({ ...image })) }
          : {}),
      });
    }
    currentRuns = [];
    currentText = "";
  };

  const sourceRuns = paragraph.runs.length > 0
    ? paragraph.runs
    : [{ text: paragraph.text, style: createEmptyRunStyle() }];
  for (const run of sourceRuns) {
    const parts = String(run.text ?? "").split(/\r?\n/u);
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index];
      if (part) {
        currentText += part;
        currentRuns.push({ ...run, text: part, style: { ...run.style } });
      }
      if (index < parts.length - 1) {
        flushLine();
      }
    }
  }
  flushLine();

  return lines;
}

function isChoiceAnswerSectionLabel(text: string): boolean {
  return /^(?:אפשרויות|האפשרויות|תשובות|התשובות|תשובות\s+אפשריות|מסיחים|חלופות)\s*[:：]?$/u.test(
    cleanExtractedText(text),
  );
}

function extractChoicePromptParagraphs(
  paragraphs: ParagraphInfo[],
  optionStartIndex: number,
): ParagraphInfo[] {
  const safeOptionStartIndex = Math.max(0, Math.min(optionStartIndex, paragraphs.length));
  const promptParagraphs = [...paragraphs.slice(0, safeOptionStartIndex)];
  const optionStartParagraph = paragraphs[safeOptionStartIndex];

  if (optionStartParagraph && !optionStartParagraph.isListItem) {
    const logicalLines = splitParagraphAtManualBreaks(optionStartParagraph);
    const firstOptionLineIndex = logicalLines.findIndex((paragraph) =>
      extractOptionEntriesFromParagraph(paragraph).some((entry) => entry.marker != null),
    );
    if (firstOptionLineIndex > 0) {
      promptParagraphs.push(...logicalLines.slice(0, firstOptionLineIndex));
    }
  }

  const lastPromptParagraph = promptParagraphs.at(-1);
  if (lastPromptParagraph) {
    const rawText = lastPromptParagraph.runs.map((run) => String(run.text ?? "")).join("");
    const inlineOption = Array.from(
      rawText.matchAll(/(?<!\S)(?:[א-תA-Za-z]|\d{1,3})\s*[.)]\s+/gu),
    ).find((match) => {
      const offset = match.index ?? 0;
      if (offset <= 0) {
        return false;
      }
      const prefix = cleanExtractedText(rawText.slice(0, offset));
      return /[?؟:]\s*$/u.test(prefix);
    });

    if (inlineOption?.index != null) {
      const runs = sliceParagraphRuns(lastPromptParagraph, 0, inlineOption.index);
      const text = cleanExtractedText(runs.map((run) => run.text).join(""));
      if (text) {
        promptParagraphs[promptParagraphs.length - 1] = {
          ...lastPromptParagraph,
          text,
          runs,
        };
      }
    }
  }

  return promptParagraphs.filter(
    (paragraph) => !isChoiceAnswerSectionLabel(paragraph.text),
  );
}

function parseCategorizedChoiceQuestion(
  paragraphs: ParagraphInfo[],
  typeKey: string,
): {
  promptParagraphs: ParagraphInfo[];
  optionEntries: ChoiceOptionEntry[];
} | null {
  if (!/גרירת\s*פריטים/u.test(typeKey)) {
    return null;
  }

  const texts = paragraphs.map((paragraph) => cleanExtractedText(paragraph.text));
  const correctHeadingIndex = texts.findIndex((text) => /^היגדים\s+המתאימים/u.test(text));
  const distractorHeadingIndex = texts.findIndex(
    (text, index) => index > correctHeadingIndex && /^מסיחים\s*[:：]?$/u.test(text),
  );
  if (correctHeadingIndex < 1 || distractorHeadingIndex < 0) {
    return null;
  }

  const editorialIndex = texts.findIndex(
    (text, index) => index > distractorHeadingIndex && /^לצוות\s+ה?מודל/u.test(text),
  );
  const distractorEndIndex = editorialIndex >= 0 ? editorialIndex : paragraphs.length;
  const toEntries = (items: ParagraphInfo[], marked: boolean) =>
    items
      .map((paragraph) => cleanExtractedText(paragraph.text))
      .filter(Boolean)
      .map((originalText) => {
        const stripped = stripOptionMarker(originalText);
        return {
          marker: stripped.marker,
          text: stripped.text,
          originalText,
          marked,
          strictMarked: marked,
        };
      })
      .filter((entry) => entry.text.length > 0);

  const optionEntries = [
    ...toEntries(paragraphs.slice(correctHeadingIndex + 1, distractorHeadingIndex), true),
    ...toEntries(paragraphs.slice(distractorHeadingIndex + 1, distractorEndIndex), false),
  ];
  if (optionEntries.length < 2 || !optionEntries.some((entry) => entry.marked)) {
    return null;
  }

  return {
    promptParagraphs: paragraphs.slice(0, correctHeadingIndex),
    optionEntries,
  };
}

interface SurveyRatingScale {
  min: number;
  max: number;
  minLabel: string | null;
  maxLabel: string | null;
}

function isSurveyQuestionType(questionType: string | null): boolean {
  return /סקר/u.test(normalizeQuestionTypeKey(questionType));
}

function extractSurveyRatingScale(values: string[]): SurveyRatingScale | null {
  const text = values.map((value) => cleanExtractedText(value)).filter(Boolean).join(" ");
  const rangeMatch = text.match(/מ[\s־-]*(\d{1,2})\s*עד\s*(\d{1,2})/u);
  if (!rangeMatch) {
    return null;
  }

  const min = Number(rangeMatch[1]);
  const max = Number(rangeMatch[2]);
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max <= min || max - min > 20) {
    return null;
  }

  const labels = extractSurveyRatingEndpointLabels(text, min, max);
  return {
    min,
    max,
    minLabel: labels.minLabel,
    maxLabel: labels.maxLabel,
  };
}

function extractSurveyRatingEndpointLabels(
  text: string,
  min: number,
  max: number,
): { minLabel: string | null; maxLabel: string | null } {
  const pattern = new RegExp(
    `(?:^|[\\s(])${min}\\s*[\\-–—]\\s*([^|()]+?)\\s*\\|\\s*${max}\\s*[\\-–—]\\s*([^()]+?)(?=[)\\]]|$)`,
    "u",
  );
  const match = text.match(pattern);
  if (!match) {
    return { minLabel: null, maxLabel: null };
  }

  return {
    minLabel: cleanSurveyEndpointLabel(match[1]),
    maxLabel: cleanSurveyEndpointLabel(match[2]),
  };
}

function cleanSurveyEndpointLabel(value: string): string | null {
  const label = cleanExtractedText(value).replace(/[.:：;]+$/u, "").trim();
  return label || null;
}

function buildSurveyRatingOptions(scale: SurveyRatingScale): string[] {
  const options: string[] = [];
  for (let value = scale.min; value <= scale.max; value += 1) {
    if (value === scale.min && scale.minLabel) {
      options.push(`${value} - ${scale.minLabel}`);
      continue;
    }
    if (value === scale.max && scale.maxLabel) {
      options.push(`${value} - ${scale.maxLabel}`);
      continue;
    }
    options.push(String(value));
  }
  return options;
}

function stripSurveyScaleHint(text: string): string {
  return cleanExtractedText(text)
    .replace(/\s*\([^)]*\d{1,2}\s*[\-–—][^)]*\|[^)]*\d{1,2}\s*[\-–—][^)]*\)\s*$/u, "")
    .trim();
}

function renderPlainTextPromptHtml(lines: string[]): string {
  return lines
    .map((line) => normalizeUrlsInText(cleanExtractedText(line)))
    .filter(Boolean)
    .map((line) => `<p>${escapeHtml(line).replace(/\n/g, "<br/>")}</p>`)
    .join("\n");
}

function buildGeneratedOptionMetadata(options: string[]): ParsedQuestion["raw"]["optionMetadata"] {
  return options.map((option, index) => ({
    index,
    marker: null,
    originalText: option,
    normalizedText: option,
  }));
}

function expandSurveyRatingQuestions(question: ParsedQuestion): ParsedQuestion[] {
  if (!isSurveyQuestionType(question.questionType)) {
    return [question];
  }

  const sourceOptions = question.parsed.options ?? [];
  if (sourceOptions.length < 2) {
    return [question];
  }

  const promptText =
    normalizeUrlsInText(cleanExtractedText(question.raw.paragraphs?.[0]?.text ?? "")) ||
    normalizeUrlsInText(cleanExtractedText((question.questionText ?? "").split("\n")[0] ?? ""));
  const basePromptHtml = question.raw.promptHtml?.trim() || renderPlainTextPromptHtml([promptText]);
  const explicitScale = extractSurveyRatingScale([promptText, ...sourceOptions]);

  if (explicitScale && sourceOptions.length > 1) {
    const ratingOptions = buildSurveyRatingOptions(explicitScale);
    return sourceOptions.map((optionText) => {
      const itemText = stripSurveyScaleHint(optionText);
      const promptLines = [promptText, itemText].filter(Boolean);
      return {
        ...question,
        questionText: promptLines.join("\n") || question.questionText,
        parsed: {
          ...question.parsed,
          options: ratingOptions,
          correctOptionIndexes: [],
        },
        raw: {
          ...question.raw,
          promptHtml: [
            basePromptHtml,
            itemText ? renderPlainTextPromptHtml([itemText]) : "",
          ].filter(Boolean).join("\n"),
          optionMetadata: buildGeneratedOptionMetadata(ratingOptions),
        },
      };
    });
  }

  return [
    {
      ...question,
      parsed: {
        ...question.parsed,
        options: sourceOptions,
        correctOptionIndexes: [],
      },
    },
  ];
}

function expandPluralOpenQuestions(question: ParsedQuestion): ParsedQuestion[] {
  const typeKey = normalizeQuestionTypeKey(normalizeQuestionType(question.questionType));
  if (!/^שאלות\s+פתוחות$/u.test(typeKey)) {
    return [question];
  }

  const paragraphs = (question.raw.paragraphs ?? []).filter(
    (paragraph) => normalizeUrlsInText(cleanExtractedText(paragraph.text)).length > 0,
  );
  if (
    paragraphs.length <= 1 ||
    question.raw.responseTemplateHtml ||
    question.raw.teacherAnswerHtml
  ) {
    return [{ ...question, questionType: "שאלה פתוחה" }];
  }

  return paragraphs.map((paragraph, index) => {
    const questionText = normalizeUrlsInText(cleanExtractedText(paragraph.text));
    return {
      ...question,
      questionNumber: question.questionNumber + index,
      questionType: "שאלה פתוחה",
      questionText,
      parsed: {},
      raw: {
        cellsText: question.raw.cellsText,
        tableIndex: question.raw.tableIndex,
        rowIndex: question.raw.rowIndex,
        promptHtml: renderParagraphsAndTablesPromptHtml([paragraph], []),
        paragraphs: [paragraph],
      },
    };
  });
}

function expandColorTemplateQuestion(question: ParsedQuestion): ParsedQuestion[] {
  const pluralOpenQuestions = expandPluralOpenQuestions(question);
  if (pluralOpenQuestions.length !== 1 || pluralOpenQuestions[0] !== question) {
    return pluralOpenQuestions;
  }

  if (isBagrutQuestionType(question.questionType)) {
    const bagrutQuestions = expandBagrutSubquestions(question);
    if (bagrutQuestions.length > 0) {
      return bagrutQuestions;
    }

    return [
      {
        ...question,
        questionType: "שאלה פתוחה",
      },
    ];
  }

  return expandSurveyRatingQuestions(question);
}

function isBagrutQuestionType(questionType: string | null): boolean {
  return /^שאלת\s*בגרות/u.test(normalizeQuestionTypeKey(normalizeQuestionType(questionType)));
}

function normalizeBagrutSubquestionStart(text: string): string {
  return cleanExtractedText(text)
    .replace(/^[^\p{L}\p{N}(]+/u, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isBagrutSubquestionStart(text: string): boolean {
  const normalized = normalizeBagrutSubquestionStart(text);
  return (
    /^[א-ת]\s*\.\s*\(\d+\)/u.test(normalized) ||
    /^\(\d+\)/u.test(normalized) ||
    /^[א-ת]\s*\./u.test(normalized)
  );
}

function isHebrewLetteredBagrutSubquestionStart(text: string): boolean {
  return /^[א-ת]\s*\./u.test(normalizeBagrutSubquestionStart(text));
}

function isBagrutSourceTitleParagraph(text: string): boolean {
  return /^תפילה\s*\d{4}$/u.test(normalizeBagrutSubquestionStart(text));
}

function stripBagrutSubquestionMarker(text: string): string {
  return cleanExtractedText(text)
    .replace(/^[\p{M}\s]+/u, "")
    .replace(/^[א-ת]\s*\.\s*(?:\(\d+\)\s*)?/u, "")
    .replace(/^\(\d+\)\s*/u, "")
    .trim();
}

function cleanBagrutParagraphGroup(
  paragraphs: NonNullable<ParsedQuestion["raw"]["paragraphs"]>,
): NonNullable<ParsedQuestion["raw"]["paragraphs"]> {
  const withoutSourceTitle = paragraphs.filter(
    (paragraph) => !isBagrutSourceTitleParagraph(paragraph.text),
  );

  return withoutSourceTitle
    .map((paragraph, index) => {
      if (index !== 0) {
        return paragraph;
      }

      const strippedText = stripBagrutSubquestionMarker(paragraph.text);
      if (!strippedText || strippedText === cleanExtractedText(paragraph.text)) {
        return paragraph;
      }

      return {
        ...paragraph,
        text: strippedText,
        runs: [{ text: strippedText, style: createEmptyRunStyle() }],
      };
    })
    .filter((paragraph) => normalizeUrlsInText(cleanExtractedText(paragraph.text)).length > 0);
}

function rawParagraphsToQuestionText(
  paragraphs: NonNullable<ParsedQuestion["raw"]["paragraphs"]>,
): string | null {
  const lines = paragraphs
    .map((paragraph) => normalizeUrlsInText(cleanExtractedText(paragraph.text)))
    .filter(Boolean);

  return lines.length > 0 ? lines.join("\n") : null;
}

function expandBagrutSubquestions(question: ParsedQuestion): ParsedQuestion[] {
  const paragraphs = question.raw.paragraphs ?? [];
  if (paragraphs.length === 0) {
    return [];
  }

  const preferHebrewLetteredSections =
    paragraphs.filter((paragraph) => isHebrewLetteredBagrutSubquestionStart(paragraph.text)).length >= 2;

  const introParagraphs: typeof paragraphs = [];
  const groups: Array<typeof paragraphs> = [];
  let currentGroup: typeof paragraphs | null = null;

  for (const paragraph of paragraphs) {
    const startsGroup = preferHebrewLetteredSections
      ? isHebrewLetteredBagrutSubquestionStart(paragraph.text)
      : isBagrutSubquestionStart(paragraph.text);
    if (startsGroup) {
      if (currentGroup && currentGroup.length > introParagraphs.length) {
        groups.push(currentGroup);
      }

      currentGroup = [...introParagraphs, paragraph];
      continue;
    }

    if (currentGroup) {
      currentGroup.push(paragraph);
      continue;
    }

    introParagraphs.push(paragraph);
  }

  if (currentGroup && currentGroup.length > introParagraphs.length) {
    groups.push(currentGroup);
  }

  if (groups.length <= 1) {
    return [];
  }

  return groups.map((group, index) => {
    const cleanedGroup = cleanBagrutParagraphGroup(group);
    const promptHtml = renderParagraphsAndTablesPromptHtml(cleanedGroup, []);

    return {
      ...question,
      questionNumber: question.questionNumber + index,
      questionType: "שאלה פתוחה",
      questionText: rawParagraphsToQuestionText(cleanedGroup),
      parsed: {},
      raw: {
        cellsText: question.raw.cellsText,
        tableIndex: question.raw.tableIndex,
        rowIndex: question.raw.rowIndex,
        ...(promptHtml ? { promptHtml } : {}),
        paragraphs: cleanedGroup,
      },
    };
  });
}

function renumberQuestions(questions: ParsedQuestion[]): ParsedQuestion[] {
  return questions.map((question, index) => ({
    ...question,
    questionNumber: index + 1,
  }));
}

function normalizeQuestionTypeKey(questionType: string | null): string {
  return (questionType ?? "").replace(/\s+/g, " ").trim();
}

function activityKindForQuestionType(questionType: string | null): ActivityQuestionKind | null {
  const normalized = normalizeQuestionTypeKey(questionType);
  if (/^סקר$/u.test(normalized)) {
    return "survey";
  }
  if (/^ענן\s*מילים$/u.test(normalized)) {
    return "wordCloud";
  }
  if (/^לוח\s*פתקים$/u.test(normalized)) {
    return "stickyNotes";
  }
  if (/^פורום$/u.test(normalized)) {
    return "forum";
  }
  return null;
}

function isTableClassificationQuestion(question: WorkingQuestion, typeKey: string): boolean {
  if (
    !/^(?:מיון)$/u.test(typeKey) &&
    !/מילוי\s*טבלה|טבלת\s*מיון|גרירה\s*ושחרור\s*לטבלה|סידור\s*פריטים/u.test(typeKey)
  ) {
    return false;
  }

  const promptText = question.paragraphs
    .map((paragraph) => cleanExtractedText(paragraph.text))
    .filter(Boolean)
    .join(" ");
  if (!/(?:מיינו|סווגו|שייכו).*(?:לפי|מתאים|לקטגוריה)/u.test(promptText)) {
    return false;
  }

  return question.nestedTables.some((table) => {
    if (table.rows.length < 2 || table.rows[0].cells.length < 2) {
      return false;
    }
    const headers = table.rows[0].cells
      .map((cell) => cleanExtractedText(cell.text))
      .filter(Boolean);
    const itemCount = table.rows
      .slice(1)
      .flatMap((row) => row.cells)
      .map((cell) => cleanExtractedText(cell.text))
      .filter(Boolean)
      .length;
    return headers.length >= 2 && itemCount >= 2;
  });
}

function inferChoiceTypeFromQuestionStructure(
  question: WorkingQuestion,
  declaredType: string | null,
): string | null {
  const entries = question.paragraphs
    .flatMap((paragraph) => extractOptionEntriesFromParagraph(paragraph))
    .filter((entry) => entry.marker !== null);
  if (entries.length < 2) {
    return null;
  }

  const allText = question.paragraphs
    .map((paragraph) => cleanExtractedText(paragraph.text))
    .filter(Boolean)
    .join("\n");
  if (/נכון(?:(?:\s*או\s*)|(?:\s*[/\\]\s*))?לא\s*נכון/u.test(allText)) {
    return null;
  }

  const declaredKey = normalizeQuestionTypeKey(declaredType);
  const declaredIsMissing = !declaredKey || QUESTION_TYPE_PLACEHOLDER.test(declaredKey);
  const declaredIsMatching = /התאמ|גרירה\s*והתאמה/u.test(declaredKey);
  const declaredIsUnsupportedInteractive =
    /(?:h5p|hp5|גרירה\s+לתוך\s+תמונה)/u.test(declaredKey);
  if (
    !declaredIsMissing &&
    !declaredIsUnsupportedInteractive &&
    !(declaredIsMatching && !/(?:התאימו|גררו|שייכו|חברו)(?:\s|$)/u.test(allText))
  ) {
    return null;
  }

  return /(?:סמנו\s+את\s+כל|כל\s+התשובות\s+הנכונות|אילו|אילו\s+מן|שתי\s+(?:קביעות|תשובות|אפשרויות))/u.test(
    allText,
  )
    ? "רב ברירה"
    : "חד ברירה";
}

interface LegacyInlineDropdownMatching {
  pairs: Array<{ right: string; left: string }>;
  promptParagraphs: ParagraphInfo[];
  matchingDistractors: string[];
}

/**
 * Older authoring files express a dropdown-per-row task as prose:
 * "א. <item> option A / option B", with the correct option highlighted.
 * Moodle's matching question preserves that interaction without relying on
 * fragile inline gap positions, so normalize this legacy shape to pairs.
 */
function parseLegacyInlineDropdownMatching(
  question: WorkingQuestion,
  declaredType: string | null,
): LegacyInlineDropdownMatching | null {
  const declaredKey = normalizeQuestionTypeKey(declaredType);
  if (
    !/(?:תפריט\s*נפתח|בחירה\s*מתוך\s*תפריט|התאמ|חד\s*ברירה|בחירה)/u.test(
      declaredKey,
    )
  ) {
    return null;
  }

  interface DropdownRow {
    paragraphIndex: number;
    paragraphs: ParagraphInfo[];
    text: string;
  }

  const rows: DropdownRow[] = [];
  let firstItemIndex = -1;
  let pendingRow: DropdownRow | null = null;

  question.paragraphs.forEach((paragraph, paragraphIndex) => {
    const text = cleanExtractedText(paragraph.text);
    if (!text) {
      return;
    }

    const startsItem = /^(?:[א-תA-Za-z]|\d{1,2})\s*[.)]\s*/u.test(text);
    if (startsItem) {
      if (pendingRow) {
        rows.push(pendingRow);
      }
      pendingRow = {
        paragraphIndex,
        paragraphs: [paragraph],
        text,
      };
      if (firstItemIndex < 0) {
        firstItemIndex = paragraphIndex;
      }
    } else if (pendingRow) {
      pendingRow.text = `${pendingRow.text} ${text}`.trim();
      pendingRow.paragraphs.push(paragraph);
    } else {
      return;
    }
  });
  if (pendingRow) {
    rows.push(pendingRow);
  }

  const markedAnswers = uniquePreserveOrder(
    rows.flatMap((row) => detectPreferredAnswerPhrases(row.paragraphs)),
  );
  const trailingOptions = rows
    .map((row) => row.text.split(/\s+\/\s+/u).at(-1) ?? "")
    .map((value) => cleanExtractedText(value))
    .filter(Boolean);
  const optionValues = uniquePreserveOrder([...markedAnswers, ...trailingOptions]);
  if (optionValues.length < 2) {
    return null;
  }

  const pairs = rows.flatMap((row) => {
    const choicesWithPositions = optionValues
      .map((choice) => ({ choice, index: row.text.lastIndexOf(choice) }))
      .filter(({ index }) => index >= 0)
      .sort((left, right) => left.index - right.index);
    if (choicesWithPositions.length < 2) {
      return [];
    }

    const rowMarkedAnswers = detectPreferredAnswerPhrases(row.paragraphs);
    const normalizedChoices = choicesWithPositions.map(({ choice }) =>
      normalizeMatchingComparisonText(choice),
    );
    const answer = rowMarkedAnswers.find((candidate) => {
      const normalizedCandidate = normalizeMatchingComparisonText(candidate);
      return normalizedChoices.some(
        (choice) =>
          choice === normalizedCandidate ||
          choice.endsWith(normalizedCandidate) ||
          normalizedCandidate.endsWith(choice),
      );
    });
    const item = cleanExtractedText(
      row.text.slice(0, choicesWithPositions[0].index),
    )
      .replace(/^(?:[א-תA-Za-z]|\d{1,2})\s*[.)]\s*/u, "")
      .replace(/[\s/|:-]+$/u, "")
      .trim();
    return answer && item
      ? [{ right: item, left: cleanExtractedText(answer) }]
      : [];
  });

  if (pairs.length < 2 || firstItemIndex < 0) {
    return null;
  }

  const usedAnswers = new Set(
    pairs.map((pair) => normalizeMatchingComparisonText(pair.left)),
  );
  return {
    pairs,
    promptParagraphs: question.paragraphs.slice(0, firstItemIndex),
    matchingDistractors: uniquePreserveOrder(optionValues).filter(
      (value) => !usedAnswers.has(normalizeMatchingComparisonText(value)),
    ),
  };
}

function inferDropdownCompletionType(question: WorkingQuestion): string | null {
  const text = question.paragraphs
    .map((paragraph) => cleanExtractedText(paragraph.text))
    .filter(Boolean)
    .join(" ");
  const slashCount = (text.match(/\s\/\s/gu) ?? []).length;
  if (
    slashCount >= 4 &&
    /(?:בחרו\s+את\s+המילים?.*להשלמ|תפריט\s+נפתח)/u.test(text)
  ) {
    return "השלמת מילים (תפריט נפתח)";
  }
  return null;
}

function inferLeadingQuestionType(paragraphs: ParagraphInfo[]): {
  consumedParagraphs: number;
  questionType: string | null;
} {
  const leading = paragraphs
    .slice(0, 3)
    .map((paragraph) => cleanExtractedText(paragraph.text).replace(/[:：]+$/u, ""));
  if (/^(?:שאלה\s+)?פתוחה$/u.test(leading[0] ?? "")) {
    return { consumedParagraphs: 1, questionType: "שאלה פתוחה" };
  }
  if (
    /^סוג(?:\s+שאלה)?$/u.test(leading[0] ?? "") &&
    /^(?:שאלה\s+)?פתוחה$/u.test(leading[1] ?? "")
  ) {
    return { consumedParagraphs: 2, questionType: "שאלה פתוחה" };
  }
  return { consumedParagraphs: 0, questionType: null };
}

function inferSupportedLegacyInteractionType(
  question: WorkingQuestion,
  declaredType: string | null,
): string | null {
  const declaredKey = normalizeQuestionTypeKey(declaredType);
  if (!/(?:h5p|hp5|גרירה\s+לתוך\s+תמונה)/u.test(declaredKey)) {
    return null;
  }

  const promptText = [
    ...question.paragraphs.map((paragraph) => cleanExtractedText(paragraph.text)),
    ...question.nestedTables.map(tableToContentText),
  ]
    .filter(Boolean)
    .join(" ");
  const hasStructuredTable = question.nestedTables.some(
    (table) =>
      table.rows.filter(
        (row) => row.cells.filter((_, index) => rowCellText(row, index)).length >= 2,
      ).length >= 2,
  );
  const hasInteractionInstruction =
    /(?:התאימו|גררו|מיינו|סווגו|שייכו|חברו)(?:\s|$)/u.test(promptText);
  if (hasStructuredTable && hasInteractionInstruction) {
    return /(?:מיינו|סווגו|שייכו).*(?:קטגוריה|לאומן|לפי|מתאים)/u.test(promptText)
      ? "מיון"
      : "התאמה";
  }

  return parseMatchingPairsFromParagraphs(question.paragraphs).length >= 2
    ? "התאמה"
    : null;
}

function sanitizeQuestionDisplayParagraph(paragraph: ParagraphInfo): ParagraphInfo {
  const originalText = cleanExtractedText(paragraph.text);
  const cleanedText = stripEditorialProductionNotes(originalText)
    .replace(/_{1,}\s*\d{1,2}\s*_{2,}/gu, "_____")
    .replace(
      /^\[\s*(?:שאל(?:ה|ת|ות)\s*(?:פתוחה|פתוחות|בגרות|סקר)?|רב\s*ברירה|חד\s*ברירה|התאמה|מיון|סקר|פורום|ענן\s*מילים|לוח\s*פתקים|MOE\s*Marker|(?:סימון\s+)?(?:כאמד|קמד)\s*["״׳']?\s*ט|סימון\s*(?:מילים|טקסט)|השלמ(?:ה|ת)\s*מילים(?:\s*חסרות)?)\s*\]\s*/iu,
      "",
    )
    .replace(
      /\s*(?:הנחיות?|הערה)\s+(?:לאתר|למערכת|לצוות)\s*[:：]\s*[\s\S]*$/u,
      "",
    )
    .trim();
  return cleanedText === originalText
    ? paragraph
    : cloneParagraphWithText(paragraph, cleanedText);
}

function stripLeadingQuestionTypeMarkerFromPromptHtml(value: string): string {
  const marker = String.raw`(?:שאל(?:ה|ת|ות)\s*(?:פתוחה|פתוחות|בגרות|סקר)?|רב\s*ברירה|חד\s*ברירה|התאמה|מיון|סקר|פורום|ענן\s*מילים|לוח\s*פתקים|סידור\s*פריטים|MOE\s*Marker|(?:סימון\s+)?(?:כאמד|קמד)\s*["״׳']?\s*ט|סימון\s*(?:מילים|טקסט)|השלמ(?:ה|ת)\s*מילים(?:\s*חסרות)?)`;
  return value
    .replace(
      new RegExp(`^(\\s*<p\\b[^>]*>)\\s*\\[\\s*${marker}\\s*\\]\\s*(?:<br\\s*\\/?>\\s*)?`, "iu"),
      "$1",
    )
    .replace(/^\s*<p\b[^>]*>\s*<\/p>\s*/iu, "")
    .trim();
}

const MOE_MARKER_COLOR_PATTERN =
  /(?:בצבע\s+|ב)(צהוב|ירוק|תכלת|כחול|אדום|כתום|סגול|ורוד|אפור|שחור|לבן)(?=\s|[,.،;:–—-]|$)/gu;

function shouldUseMoeMarker(
  question: WorkingQuestion,
  declaredType: string | null,
): boolean {
  const corpus = [
    declaredType ?? "",
    ...question.paragraphs.map((paragraph) => cleanExtractedText(paragraph.text)),
    ...question.nestedTables.map(tableToContentText),
  ]
    .filter(Boolean)
    .join("\n")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/\s+/gu, " ")
    .trim();

  const normalizedDeclaredType = (declaredType ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  if (
    /moe\s*marker/iu.test(normalizedDeclaredType) ||
    /(?:כאמד|קמד)\s*["״׳']?\s*ט/u.test(normalizedDeclaredType)
  ) {
    return true;
  }

  if (!/(?:סמנ|צבעו|הדגישו|מרקר)/u.test(corpus)) {
    return false;
  }

  const colors = new Set(
    Array.from(corpus.matchAll(MOE_MARKER_COLOR_PATTERN), (match) => match[1]),
  );
  return colors.size >= 2;
}

export function parseQuestion(question: WorkingQuestion): ParsedQuestion {
  applyQuestionResponseTemplates(question);

  const leadingType = inferLeadingQuestionType(question.paragraphs);
  const declaredType =
    normalizeQuestionType(question.questionType) ?? leadingType.questionType;
  const legacyInlineDropdownMatching = parseLegacyInlineDropdownMatching(
    question,
    declaredType,
  );
  const inferredChoiceType = inferChoiceTypeFromQuestionStructure(question, declaredType);
  const inferredType =
    (legacyInlineDropdownMatching ? "התאמה" : null) ??
    inferDropdownCompletionType(question) ??
    inferredChoiceType ??
    inferSupportedLegacyInteractionType(question, declaredType) ??
    declaredType;
  const rawType = shouldUseMoeMarker(question, inferredType)
    ? "MOE Marker"
    : inferredType;
  const typeKey = normalizeQuestionTypeKey(rawType);
  const separatorNormalizedTypeKey = typeKey.replace(/[\-‐‑‒–—]+/gu, " ");
  const isSurvey = isSurveyQuestionType(typeKey);
  const categorizedChoice = parseCategorizedChoiceQuestion(question.paragraphs, typeKey);
  const isChoice =
    /חד\s*ברירה|רב\s*ברירה|אמריק/.test(separatorNormalizedTypeKey) ||
    categorizedChoice != null;
  const isMissingWords =
    /השלמת\s*מילים(?:\s*חסרות)?|השלמה\s*עם\s*תרמילון|גרירה\s*ושחרור\s*מילים|gapfill/.test(typeKey);
  const isMarkedWords = /סימון\s*מילים|סימון\s*טקסט/.test(typeKey);
  const isSortingMatch = /^מיון$/u.test(typeKey);
  const isTableClassification = isTableClassificationQuestion(question, typeKey);
  const paragraphTrueFalsePairs = parseTrueFalsePairs(question.paragraphs);
  const isTrueFalse =
    /נכון(?:(?:\s*או\s*)|(?:\s*[/\\]\s*))?לא\s*נכון/.test(separatorNormalizedTypeKey)
    || (/התאמ(?:ה|ת)/.test(typeKey) && paragraphTrueFalsePairs.length > 0);
  const isMatching =
    /התאמ(?:ה|ת)/.test(typeKey)
    || isTrueFalse
    || isSortingMatch
    || isTableClassification;
  const isOrdering = /סידור\s*פריטים/.test(typeKey);
  const activityKind = activityKindForQuestionType(typeKey);
  const sourceParagraphs = question.paragraphs.slice(leadingType.consumedParagraphs);
  const sanitizedDisplayParagraphs = sourceParagraphs
    .map(sanitizeQuestionDisplayParagraph)
    .filter((paragraph) => cleanExtractedText(paragraph.text));
  const displayParagraphs = isMissingWords
    ? sanitizedDisplayParagraphs.filter(
        (paragraph) => !isGapfillMetadataParagraph(paragraph),
      )
    : isMarkedWords
      ? sanitizedDisplayParagraphs.filter(
          (paragraph) => !/^מילים\s+לסימון\s*[:：]/u.test(cleanExtractedText(paragraph.text)),
        )
      : sanitizedDisplayParagraphs;
  const lines = displayParagraphs
    .map((paragraph) => normalizeUrlsInText(cleanExtractedText(paragraph.text)))
    .filter(Boolean);
  let questionText = lines.length > 0 ? lines.join("\n") : null;
  const sourceLink =
    question.sourceLink ??
    sourceParagraphs.map((paragraph) => extractParagraphSourceLink(paragraph)).find(Boolean) ??
    extractUrl(questionText ?? "");
  const parsed: ParsedQuestion["parsed"] = {};

  const markedParagraphs = [
    ...sourceParagraphs,
    ...collectNestedTableParagraphs(question.nestedTables),
  ];
  const explicitlyDelimitedMarkedWords = inferExplicitDelimitedMarkedWords(markedParagraphs);
  const strictMarkedPhrases = explicitlyDelimitedMarkedWords.length > 0
    ? []
    : detectMarkedPhrases(markedParagraphs, "strict", isMissingWords);
  const colorLegendMarkedPhrases =
    isMarkedWords && explicitlyDelimitedMarkedWords.length === 0 && strictMarkedPhrases.length === 0
      ? inferColorLegendMarkedPhrases(sourceParagraphs)
      : [];
  let markedWords =
    explicitlyDelimitedMarkedWords.length > 0
      ? explicitlyDelimitedMarkedWords
      : strictMarkedPhrases.length > 0
      ? strictMarkedPhrases
      : colorLegendMarkedPhrases.length > 0
      ? colorLegendMarkedPhrases
      : detectMarkedPhrases(markedParagraphs, "lenient", isMissingWords);

  let optionMetadata: ParsedQuestion["raw"]["optionMetadata"] = undefined;
  let choicePromptParagraphs: ParagraphInfo[] | null = null;

  if (isChoice || isSurvey) {
    const optionStartIndex = categorizedChoice
      ? -1
      : findChoiceOptionStartIndex(sourceParagraphs);
    choicePromptParagraphs = (
      categorizedChoice?.promptParagraphs ??
      extractChoicePromptParagraphs(sourceParagraphs, optionStartIndex)
    )
      .filter((paragraph) => !isChoiceAnswerSectionLabel(paragraph.text))
      .map(sanitizeQuestionDisplayParagraph)
      .filter((paragraph) => cleanExtractedText(paragraph.text));
    const optionParagraphs = categorizedChoice
      ? []
      : sourceParagraphs.slice(optionStartIndex);
    const extractedOptionEntries =
      categorizedChoice?.optionEntries ??
      (extractGroupedChoiceOptionEntries(optionParagraphs) ??
        optionParagraphs
          .flatMap((paragraph) => extractOptionEntriesFromParagraph(paragraph))
          .filter((entry) => entry.text.length > 0));
    const explicitlyMarkedEntries = extractedOptionEntries.filter((entry) => entry.marker != null);
    const optionEntries = explicitlyMarkedEntries.length >= 2
      ? explicitlyMarkedEntries
      : extractedOptionEntries;

    parsed.options = optionEntries.map((entry) => entry.text);
    optionMetadata = optionEntries.map((entry, index) => ({
      index,
      marker: entry.marker,
      originalText: entry.originalText,
      normalizedText: entry.text,
    }));

    if (isSurvey) {
      parsed.correctOptionIndexes = [];
    } else {
      const hasStrictlyMarkedOption = optionEntries.some((entry) => entry.strictMarked);
      parsed.correctOptionIndexes = optionEntries
        .map((entry, index) => (
          (hasStrictlyMarkedOption ? entry.strictMarked : entry.marked) ? index : -1
        ))
        .filter((index) => index >= 0);
    }

    const promptLines = choicePromptParagraphs
      .map((paragraph) => normalizeUrlsInText(cleanExtractedText(paragraph.text)))
      .filter(Boolean);
    questionText = promptLines.length > 0
      ? promptLines.join("\n")
      : isSurvey
        ? "בחרו את האפשרות המתאימה ביותר לדעתכם."
        : "בחרו את התשובה הנכונה.";
  }

  if (isMissingWords) {
    if (markedWords.length === 0) {
      markedWords = inferLabeledMissingWords(sourceParagraphs);
    }
    parsed.missingWords = markedWords;
    const distractors = inferMissingWordDistractors(sourceParagraphs, markedWords);
    if (distractors.length > 0) {
      parsed.missingWordDistractors = distractors;
    }
  }

  if (isMarkedWords) {
    const inferredCaseAndLawPhrases = inferCaseAndLawMarkedPhrases(sourceParagraphs);
    if (
      markedWords.length === 0 ||
      (inferredCaseAndLawPhrases.length > 0 &&
        (colorLegendMarkedPhrases.length > 0 ||
          shouldPreferInferredCaseAndLawPhrases(sourceParagraphs, markedWords)))
    ) {
      markedWords = inferredCaseAndLawPhrases;
    }
    if (markedWords.length === 0) {
      markedWords = inferInlineMarkedWords(questionText ?? "");
    }
    parsed.markedWords = markedWords;
  }

  if (isMatching) {
    const solvedTablePairs = !isTrueFalse && !isTableClassification
      ? parseTableMatchingSolutionPairs(question.nestedTables, question.paragraphs)
      : [];
    parsed.pairs = legacyInlineDropdownMatching
      ? legacyInlineDropdownMatching.pairs
      : solvedTablePairs.length > 0
      ? solvedTablePairs
      : isTrueFalse
      ? parseTrueFalsePairsFromTables(question.nestedTables)
      : isTableClassification
        ? parseTableHeaderSortingPairs(question.nestedTables)
        : parseMatchingPairsFromTables(question.nestedTables);
    if ((parsed.pairs?.length ?? 0) === 0 && !isTrueFalse) {
      parsed.pairs = parseMatchingPairsFromParagraphs(question.paragraphs);
    }
    if ((parsed.pairs?.length ?? 0) === 0) {
      parsed.pairs = paragraphTrueFalsePairs;
    }
    if ((parsed.pairs?.length ?? 0) === 0) {
      parsed.pairs = parsePseudoTablePairs(question.paragraphs);
    }

    const usedAnswers = new Set(
      (parsed.pairs ?? [])
        .map((pair) => normalizeMatchingComparisonText(pair.left))
        .filter(Boolean),
    );
    const matchingDistractors = (
      legacyInlineDropdownMatching?.matchingDistractors ??
      parseMatchingOptionValues(question.paragraphs)
    ).filter((option) => !usedAnswers.has(normalizeMatchingComparisonText(option)));
    if (matchingDistractors.length > 0) {
      parsed.matchingDistractors = matchingDistractors;
    }
  }

  if (isOrdering) {
    parsed.items = parseItems(question.paragraphs);
    if ((parsed.items?.length ?? 0) === 0) {
      parsed.items = parseItemsFromTables(question.nestedTables);
    }
  }

  const structuredPromptParagraphs = isMatching
    ? legacyInlineDropdownMatching
      ? legacyInlineDropdownMatching.promptParagraphs
          .map(sanitizeQuestionDisplayParagraph)
          .filter((paragraph) => cleanExtractedText(paragraph.text))
      : extractMatchingPromptParagraphs(displayParagraphs, parsed.pairs ?? [])
    : isOrdering
      ? extractOrderingPromptParagraphs(displayParagraphs, parsed.items ?? [])
      : choicePromptParagraphs ?? displayParagraphs;
  if (isMatching || isOrdering) {
    const matchingPromptLines = structuredPromptParagraphs
      .map((paragraph) => normalizeUrlsInText(cleanExtractedText(paragraph.text)))
      .filter(Boolean);
    questionText = matchingPromptLines.length > 0
      ? matchingPromptLines.join("\n")
      : isTrueFalse
        ? "קבעו אם כל היגד נכון או לא נכון."
        : isMatching
        ? "התאימו בין הפריטים."
        : "סדרו את הפריטים.";
  }

  if (isOrdering) {
    const tableInstruction = extractOrderingInstructionFromTables(question.nestedTables);
    if (tableInstruction && !String(questionText ?? "").includes(tableInstruction)) {
      questionText = [questionText, tableInstruction].filter(Boolean).join("\n");
    }
  }

  if (
    !questionText &&
    /(?:גרירה\s+לתוך\s+תמונה|h5p|hp5)/u.test(separatorNormalizedTypeKey)
  ) {
    const nestedPrompt = question.nestedTables
      .map(tableToContentText)
      .map(stripEditorialProductionNotes)
      .filter(Boolean)
      .join("\n");
    questionText = nestedPrompt || null;
  }

  if (activityKind) {
    parsed.activityKind = activityKind;
  }

  if (parsed.correctOptionIndexes == null && (isChoice || isSurvey)) {
    parsed.correctOptionIndexes = [];
  }

  const promptHtml = isChoice || isSurvey
    ? choicePromptParagraphs && choicePromptParagraphs.length > 0
      ? renderParagraphsAndTablesPromptHtml(
          [...question.promptPreamble, ...choicePromptParagraphs],
          [],
        )
      : question.promptHtml
    : isMatching
      ? structuredPromptParagraphs.length > 0
        ? renderParagraphsAndTablesPromptHtml(
            [
              ...question.promptPreamble
                .map(sanitizeQuestionDisplayParagraph)
                .filter((paragraph) => cleanExtractedText(paragraph.text)),
              ...structuredPromptParagraphs,
            ],
            [],
          )
        : renderPlainTextPromptHtml(String(questionText ?? "").split("\n"))
    : isOrdering
      ? renderPlainTextPromptHtml(String(questionText ?? "").split("\n"))
      : leadingType.consumedParagraphs > 0
      ? renderParagraphsAndTablesPromptHtml(displayParagraphs, question.nestedTables)
      : question.promptHtml ??
      (isMissingWords && displayParagraphs.length !== sourceParagraphs.length
        ? renderParagraphsAndTablesPromptHtml(displayParagraphs, [])
        : null);

  const sanitizedPreambleParagraphs = question.promptPreamble
    .map(sanitizeQuestionDisplayParagraph)
    .filter((paragraph) => cleanExtractedText(paragraph.text));
  const promptHtmlText = cleanExtractedText(
    String(promptHtml ?? "")
      .replace(/<[^>]*>/gu, " ")
      .replace(/&(?:nbsp|#160);/giu, " ")
      .replace(/&quot;/giu, '"')
      .replace(/&amp;/giu, "&"),
  );
  const missingPreambleParagraphs = sanitizedPreambleParagraphs.filter(
    (paragraph) => !promptHtmlText.includes(cleanExtractedText(paragraph.text)),
  );
  const promptHtmlWithPreamble = missingPreambleParagraphs.length > 0
    ? [
        renderParagraphsAndTablesPromptHtml(missingPreambleParagraphs, []),
        promptHtml ?? renderPlainTextPromptHtml(String(questionText ?? "").split("\n")),
      ].filter(Boolean).join("\n")
    : promptHtml;

  const sanitizedPromptHtml = promptHtmlWithPreamble
    ? stripLeadingQuestionTypeMarkerFromPromptHtml(promptHtmlWithPreamble)
    : null;
  const effectiveQuestionType =
    isMatching &&
    (parsed.pairs?.length ?? 0) === 0 &&
    question.embeddedImages.length > 0
      ? "שאלה פתוחה"
      : isChoice &&
    !isSurvey &&
    /חד\s*ברירה|אמריק/u.test(separatorNormalizedTypeKey) &&
    (parsed.correctOptionIndexes?.length ?? 0) > 1
      ? "רב ברירה"
      : isSortingMatch || isTableClassification
        ? "התאמה"
        : rawType;
  const embeddedImages = uniqueEmbeddedImages([
    ...question.embeddedImages,
    ...question.promptPreamble.flatMap((paragraph) => paragraph.embeddedImages ?? []),
    ...sourceParagraphs.flatMap((paragraph) => paragraph.embeddedImages ?? []),
    ...question.nestedTables.flatMap(collectTableEmbeddedImages),
  ]);

  return {
    questionNumber: question.questionNumber,
    questionType: effectiveQuestionType,
    sourceLink,
    questionText,
    parsed,
    raw: {
      cellsText: question.rawCellsText,
      tableIndex: question.tableIndex,
      rowIndex: question.rowIndex,
      ...(sanitizedPromptHtml ? { promptHtml: sanitizedPromptHtml } : {}),
      ...(question.responseTemplateHtml ? { responseTemplateHtml: question.responseTemplateHtml } : {}),
      ...(question.teacherAnswerHtml ? { teacherAnswerHtml: question.teacherAnswerHtml } : {}),
      ...(embeddedImages.length > 0
        ? { embeddedImages: embeddedImages.map((image) => ({ ...image })) }
        : {}),
      paragraphs: structuredPromptParagraphs.map((paragraph) => ({
        text: paragraph.text,
        isListItem: paragraph.isListItem,
        ...(paragraph.hyperlinkUrls?.length ? { hyperlinkUrls: [...paragraph.hyperlinkUrls] } : {}),
        ...(paragraph.embeddedImages?.length
          ? { embeddedImages: paragraph.embeddedImages.map((image) => ({ ...image })) }
          : {}),
        runs: paragraph.runs.map((run) => ({
          text: run.text,
          ...(run.linkUrl ? { linkUrl: run.linkUrl } : {}),
          ...(run.tooltip ? { tooltip: run.tooltip } : {}),
          style: { ...run.style },
        })),
      })),
      optionMetadata,
    },
  };
}
