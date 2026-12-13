import { JSDOM } from "jsdom";
import type {
  ContentBlock,
  ContentBlockPresentation,
  ParsedLesson,
  ParsedPage,
  ParsedQuestion,
  ParsedRawParagraph,
} from "./types";

export type LessonDesignProfile = "literature" | "bible" | "toshba";

const URL_PATTERN = /https?:\/\/[^\s<>()]+/giu;
const VIDEO_URL_PATTERN = /(?:youtube\.com|youtu\.be|vimeo\.com)/iu;
const AUDIO_URL_PATTERN = /\.(?:aac|m4a|mp3|oga|ogg|wav)(?:[?#]|$)/iu;
const VIDEO_URL_LITERAL_PATTERN =
  /(?:(?:https?:)?\/\/|www\.)(?:[\w-]+\.)?(?:youtube\.com|youtu\.be|vimeo\.com)\/[^\s<>"'()[\]{}]*/giu;
const VIDEO_CONTENT_DESCRIPTION_PATTERN =
  /(?:סרטון|וידאו|הסרט(?:\s|["״']|$)|קטע\s+מהסרט|טריילר|ביצוע(?:\s+מוזיקלי)?|האזנ(?:ה|ו)|צפ(?:ו|ייה)|פרק\s+מתוך|מצורף\s+קישור|שירו\s+של)/u;
const LEADING_VIDEO_INSTRUCTION_PATTERN =
  /^(?:צפו|האזינו|הקשיבו|התבוננו|צפייה|האזנה|סרטון|וידאו|קישור\s+(?:ל)?סרטון|לפניכם\s+(?:סרטון|וידאו|קטע|פרק|ביצוע))(?:\s|:|$)/u;
const QUESTION_SENTENCE_PATTERN =
  /[?؟]|^(?:מה(?:ו|י)?|כיצד|מדוע|למה|איזה|איזו|מי|מתי|האם|הסבירו|כתבו|בחרו|סמנו|התאימו|דרגו|תארו|נמקו)(?:\s|$)/u;
const INLINE_BULLET_PATTERN = /([^\r\n])[^\S\r\n]+(?=[•●○▪▫◦‣⁃]\s*)/gu;
const BIBLE_BOOK_PATTERN =
  /(?:^|\s)(?:בראשית|שמות|ויקרא|במדבר|דברים|יהושע|שופטים|שמואל|מלכים|ישעיהו|ירמיהו|יחזקאל|תרי עשר|הושע|יואל|עמוס|עובדיה|יונה|מיכה|נחום|חבקוק|צפניה|חגי|זכריה|מלאכי|תהילים|תהלים|משלי|איוב|שיר השירים|רות|איכה|קהלת|אסתר|דניאל|עזרא|נחמיה|דברי הימים)(?:\s|$)/u;
const COMMENTARY_PATTERN =
  /(?:פירוש|פרשנות|ביאור|מצודת|רש["״']?י|רד["״']?ק|רמב["״']?ן|מלבי["״']?ם|דעת מקרא|תרגום|אברבנאל|שטיינזלץ|מהר["״']?ל|הרב\s)/u;
const SUMMARY_PATTERN = /(?:^|\s)(?:נסכם|מה למדנו|לסיכום|סיכום|חתימה)(?:\s|:|$)/u;
const GATHER_PATTERN = /^אסיף(?:\s|:|$)/u;
const PRACTICE_EXAM_PATTERN = /^שאלת\s+בגרות\s+לתרגול(?:\s|:|$)/u;
const DEEPENING_PATTERN = /^העמקה(?:\s|:|[-–—]|$)/u;
const EXPANSION_PATTERN = /^הרחבה(?:\s|:|[-–—]|$)/u;
const AUDIO_INSTRUCTION_PATTERN = /^(?:האזנה|האזינו|הקשיבו)(?:\s|:|$)/u;
const TABLE_CONTENT_PATTERN = /^טבלה(?:\s|:|$)/u;
const THOUGHT_PATTERN = /(?:שאלה למחשבה|למחשבה|חשבו|חשבי|חשוב על|חשבי על)/u;
const INSTRUCTION_PATTERN = /(?:^|\s)(?:הנחיה|הנחיות|הוראות|משימה|שימו לב)(?:\s|:|$)/u;
const SECTION_TITLE_PATTERN = /^(?:מילות\s+השיר|קטע\s+מקור|מקור|רקע|העשרה)$/u;
const SCRIPTURE_REFERENCE_PATTERN =
  /(?:פסוק(?:ים)?\s+[א-ת\d]|פרק\s+[א-ת\d]|\b[א-ת]{1,3}[׳']?\s*[-–]\s*[א-ת]{1,3}[׳']?\b)/u;
const TOSHBA_PATTERN =
  /(?:תושבע|תורה\s+שבעל\s+פה|משנת\s+רפאל|מסכת\s+[א-ת]|משנה\s+(?:ברכות|פאה|דמאי|כלאים|שביעית|תרומות|מעשרות|שבת|עירובין|פסחים|יומא|סוכה|ביצה|ראש\s+השנה|תענית|מגילה|מועד\s+קטן|חגיגה|יבמות|כתובות|נדרים|נזיר|סוטה|גיטין|קידושין|בבא|סנהדרין|מכות|שבועות|עדויות|עבודה\s+זרה|אבות|הוריות|זבחים|מנחות|חולין|בכורות|ערכין|תמורה|כריתות|מעילה|תמיד|מידות|קינים|כלים|אהלות|נגעים|פרה|טהרות|מקוואות|נידה|מכשירין|זבים|טבול\s+יום|ידיים|עוקצין|פרק))/u;
const TOSHBA_SOURCE_PATTERN = /(?:^|\s)(?:משנה|מסכת|ברייתא|תלמוד|גמרא)(?:\s|:|$)/u;
const TOSHBA_PAGE_SUMMARY_PATTERN =
  /^(?:לסיכום|סיכום(?:\s+העמוד)?|מה\s+למדנו|בשיעור\s+(?:היום|זה)\s+למדנו)(?:\s|[:：]|$)/u;
const FRAMED_CONTENT_AUTHORING_NOTE_PATTERN =
  /^(?:נא\s+)?(?:לעצב|עיצוב)(?:\s+את\s+(?:הטקסט|הקטע|התוכן))?\s+(?:בתוך\s+)?(?:ב?מסגרת|ב?תיבה|ב?קופסה)[.!]?$/u;

const PROFILE_CONTENT_PRESENTATIONS: Record<
  LessonDesignProfile,
  ReadonlySet<ContentBlockPresentation>
> = {
  literature: new Set([
    "pageTitle", "segmentTitle", "sectionTitle", "pageBody", "styledText", "instructions", "gather",
    "practiceExam", "thought", "deepening", "concept", "commentary", "summary", "video", "link",
  ]),
  bible: new Set([
    "pageTitle", "sectionTitle", "pageBody", "styledText", "thought", "summary", "video",
    "audio", "scripture", "deepening", "table",
  ]),
  toshba: new Set([
    "pageTitle", "pageBody", "segmentTitle", "sectionTitle", "instructions", "gather",
    "practiceExam", "concept", "summary", "earlyCommentary", "lateCommentary", "mishnaSource",
    "mishnaCommentary", "deepening", "pageSummary", "styledText", "video", "audio", "link",
  ]),
};

export function normalizeContentPresentationForProfile(
  presentation: ContentBlockPresentation,
  designProfile: LessonDesignProfile,
): ContentBlockPresentation {
  if (PROFILE_CONTENT_PRESENTATIONS[designProfile].has(presentation)) {
    return presentation;
  }

  if (designProfile === "bible") {
    if (presentation === "segmentTitle") return "sectionTitle";
    if (presentation === "pageSummary") return "summary";
    if (
      presentation === "commentary"
      || presentation === "mishnaSource"
      || presentation === "mishnaCommentary"
      || presentation === "earlyCommentary"
      || presentation === "lateCommentary"
    ) {
      return "styledText";
    }
    return "pageBody";
  }

  if (designProfile === "toshba") {
    if (presentation === "scripture") return "mishnaSource";
    return "pageBody";
  }

  if (
    presentation === "commentary"
    || presentation === "mishnaCommentary"
    || presentation === "earlyCommentary"
    || presentation === "lateCommentary"
  ) {
    return "commentary";
  }
  return "pageBody";
}

function normalizedText(value: string | null | undefined): string {
  return String(value ?? "")
    .replace(/\s+/gu, " ")
    .trim();
}

function normalizeContentAuthoringNotes(block: ContentBlock): ContentBlock {
  const tooltips = block.tooltips ?? [];
  const hasFramedContentNote = tooltips.some((entry) =>
    FRAMED_CONTENT_AUTHORING_NOTE_PATTERN.test(normalizedText(entry.tooltip)),
  );
  if (!hasFramedContentNote) {
    return block;
  }

  const studentFacingTooltips = tooltips.filter((entry) =>
    !FRAMED_CONTENT_AUTHORING_NOTE_PATTERN.test(normalizedText(entry.tooltip)),
  );
  return {
    ...block,
    presentation: "styledText",
    tooltips: studentFacingTooltips.length > 0 ? studentFacingTooltips : undefined,
  };
}

function hasContentBlockPayload(block: ContentBlock): boolean {
  return block.renderWhenEmpty === true
    || normalizedText(block.text).length > 0
    || (block.embeddedImages?.length ?? 0) > 0;
}

function urlsIn(value: string): string[] {
  return value.match(URL_PATTERN) ?? [];
}

function normalizeInlineBulletBreaks(value: string): string {
  return String(value ?? "").replace(INLINE_BULLET_PATTERN, "$1\n");
}

function normalizeResourceUrl(value: string): string {
  return value.trim().replace(/[.,;:!?]+$/u, "");
}

function decodeBasicHtmlEntities(value: string): string {
  return String(value ?? "")
    .replace(/&amp;/giu, "&")
    .replace(/&quot;/giu, '"')
    .replace(/&#39;|&apos;/giu, "'")
    .replace(/&lt;/giu, "<")
    .replace(/&gt;/giu, ">");
}

function normalizeVideoUrlCandidate(value: string | null | undefined): string | null {
  let candidate = decodeBasicHtmlEntities(value ?? "")
    .trim()
    .replace(/^[<([{'"\s]+/u, "")
    .replace(/[>\])}'".,;:!?\s]+$/u, "");
  if (!candidate) {
    return null;
  }
  if (candidate.startsWith("//")) {
    candidate = `https:${candidate}`;
  } else if (candidate.startsWith("www.")) {
    candidate = `https://${candidate}`;
  }

  try {
    const url = new URL(candidate);
    const host = url.hostname.toLowerCase();
    const isSupportedVideoHost =
      host === "youtu.be"
      || host === "youtube.com"
      || host.endsWith(".youtube.com")
      || host === "vimeo.com"
      || host.endsWith(".vimeo.com");
    return isSupportedVideoHost ? url.toString() : null;
  } catch {
    return null;
  }
}

function videoUrlsIn(value: string | null | undefined): string[] {
  const decoded = decodeBasicHtmlEntities(value ?? "");
  const candidates = [decoded, ...(decoded.match(VIDEO_URL_LITERAL_PATTERN) ?? [])];
  const output: string[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const normalized = normalizeVideoUrlCandidate(candidate);
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    output.push(normalized);
  }
  return output;
}

function uniqueVideoUrls(values: Array<string | null | undefined>): string[] {
  const output: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    for (const url of videoUrlsIn(value)) {
      if (seen.has(url)) {
        continue;
      }
      seen.add(url);
      output.push(url);
    }
  }
  return output;
}

function paragraphVideoUrls(paragraph: ParsedRawParagraph): string[] {
  return uniqueVideoUrls([
    paragraph.text,
    ...(paragraph.hyperlinkUrls ?? []),
    ...paragraph.runs.flatMap((run) => [run.text, run.linkUrl]),
  ]);
}

function questionVideoUrls(question: ParsedQuestion): string[] {
  return uniqueVideoUrls([
    question.sourceLink,
    question.questionText,
    question.raw.promptHtml,
    ...(question.raw.paragraphs ?? []).flatMap((paragraph) => [
      paragraph.text,
      ...(paragraph.hyperlinkUrls ?? []),
      ...paragraph.runs.flatMap((run) => [run.text, run.linkUrl]),
    ]),
  ]);
}

function stripVideoMarkupFromText(value: string | null | undefined): string {
  return String(value ?? "")
    .replace(
      /<iframe\b[^>]*>[\s\S]*?<\/iframe\s*>|<iframe\b[^>]*\/?>|<video\b[^>]*>[\s\S]*?<\/video\s*>|<source\b[^>]*\/?>/giu,
      (markup) => (videoUrlsIn(markup).length > 0 ? " " : markup),
    )
    .replace(VIDEO_URL_LITERAL_PATTERN, (candidate) =>
      normalizeVideoUrlCandidate(candidate) ? " " : candidate
    )
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n[ \t]+/gu, "\n")
    .replace(/[ \t]{2,}/gu, " ")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

function movableLeadingVideoParagraphCount(paragraphs: ParsedRawParagraph[]): number {
  if (paragraphs.length < 2) {
    return 0;
  }

  let count = 0;
  for (let index = 0; index < paragraphs.length - 1; index += 1) {
    const text = normalizedText(paragraphs[index].text);
    if (!text || QUESTION_SENTENCE_PATTERN.test(text)) {
      break;
    }
    const hasVideoLink = paragraphVideoUrls(paragraphs[index]).length > 0;
    const hasVideoLanguage =
      LEADING_VIDEO_INSTRUCTION_PATTERN.test(text)
      || (count > 0 && VIDEO_CONTENT_DESCRIPTION_PATTERN.test(text));
    if (!hasVideoLink && !hasVideoLanguage) {
      break;
    }
    count += 1;
  }

  return count > 0 && paragraphs.slice(count).some((paragraph) => normalizedText(paragraph.text))
    ? count
    : 0;
}

function sanitizeVideoParagraph(paragraph: ParsedRawParagraph): ParsedRawParagraph {
  const runs = paragraph.runs.map((run) => {
    const cleanedText = stripVideoMarkupFromText(run.text);
    if (!normalizeVideoUrlCandidate(run.linkUrl)) {
      return { ...run, text: cleanedText };
    }
    const { linkUrl: _removedLinkUrl, ...rest } = run;
    return { ...rest, text: cleanedText };
  });
  const hyperlinkUrls = (paragraph.hyperlinkUrls ?? []).filter(
    (url) => !normalizeVideoUrlCandidate(url),
  );
  return {
    ...paragraph,
    text: stripVideoMarkupFromText(paragraph.text),
    runs,
    ...(hyperlinkUrls.length > 0 ? { hyperlinkUrls } : { hyperlinkUrls: undefined }),
  };
}

function sanitizeVideoPromptHtml(
  html: string | null | undefined,
  movedInstructions: string[],
): string | undefined {
  if (!String(html ?? "").trim()) {
    return undefined;
  }

  const dom = new JSDOM(`<body>${String(html)}</body>`);
  const documentValue = dom.window.document;
  for (const element of Array.from(documentValue.querySelectorAll("iframe,video,source"))) {
    if (videoUrlsIn(element.outerHTML).length > 0) {
      element.remove();
    }
  }
  for (const anchor of Array.from(documentValue.querySelectorAll("a[href]"))) {
    if (normalizeVideoUrlCandidate(anchor.getAttribute("href"))) {
      anchor.replaceWith(documentValue.createTextNode(anchor.textContent ?? ""));
    }
  }

  const movedInstructionSet = new Set(movedInstructions.map(normalizedText).filter(Boolean));
  if (movedInstructionSet.size > 0) {
    const candidates = Array.from(documentValue.querySelectorAll("p,li,div,section"));
    for (const element of candidates) {
      if (movedInstructionSet.has(normalizedText(element.textContent))) {
        element.remove();
      }
    }
  }

  const walker = documentValue.createTreeWalker(
    documentValue.body,
    dom.window.NodeFilter.SHOW_TEXT,
  );
  const textNodes: Text[] = [];
  while (walker.nextNode()) {
    textNodes.push(walker.currentNode as Text);
  }
  for (const node of textNodes) {
    node.nodeValue = stripVideoMarkupFromText(node.nodeValue);
  }

  const sanitized = documentValue.body.innerHTML.trim();
  return normalizedText(documentValue.body.textContent) || documentValue.body.querySelector("img,table")
    ? sanitized
    : undefined;
}

function blockContainsResourceUrl(block: ContentBlock, sourceUrl: string): boolean {
  const normalizedSourceUrl = normalizeResourceUrl(sourceUrl);
  return urlsIn(block.text).some(
    (candidate) => normalizeResourceUrl(candidate) === normalizedSourceUrl,
  );
}

function appendUniqueContentLines(blockText: string, additions: string[]): string {
  const lines = [blockText];
  let comparableText = normalizedText(blockText);
  for (const addition of additions) {
    const normalizedAddition = normalizedText(addition);
    if (!normalizedAddition || comparableText.includes(normalizedAddition)) {
      continue;
    }
    lines.push(addition.trim());
    comparableText = normalizedText(lines.join("\n"));
  }
  return lines.filter((line) => line.trim()).join("\n");
}

function moveQuestionVideoSourcesToContent(page: ParsedPage): ParsedPage {
  const contentBlocks = page.contentBlocks.map((block) => ({
    ...block,
    text: normalizeInlineBulletBreaks(block.text),
  }));
  const questions = page.questions.map((question) => {
    const videoUrls = questionVideoUrls(question);
    if (videoUrls.length === 0) {
      return question;
    }

    const rawParagraphs = question.raw.paragraphs ?? [];
    const movableParagraphCount = movableLeadingVideoParagraphCount(rawParagraphs);
    const movedInstructions = rawParagraphs
      .slice(0, movableParagraphCount)
      .map((paragraph) => paragraph.text)
      .filter((text) => normalizedText(text));
    const movedContentInstructions = movedInstructions
      .map(stripVideoMarkupFromText)
      .filter((text) => normalizedText(text));

    const existingUrlBlockIndex = contentBlocks.findIndex((block) =>
      videoUrls.some((sourceUrl) => blockContainsResourceUrl(block, sourceUrl))
    );
    let targetBlockIndex = existingUrlBlockIndex;
    if (targetBlockIndex < 0) {
      for (let index = contentBlocks.length - 1; index >= 0; index -= 1) {
        const block = contentBlocks[index];
        if (block.kind !== "title" && VIDEO_CONTENT_DESCRIPTION_PATTERN.test(normalizedText(block.text))) {
          targetBlockIndex = index;
          break;
        }
      }
    }
    if (targetBlockIndex < 0) {
      contentBlocks.push({
        kind: "instructions",
        presentation: "video",
        text: appendUniqueContentLines(
          movedContentInstructions.join("\n") || "צפו בסרטון המצורף.",
          videoUrls,
        ),
      });
      targetBlockIndex = contentBlocks.length - 1;
    } else {
      const targetBlock = contentBlocks[targetBlockIndex];
      contentBlocks[targetBlockIndex] = {
        ...targetBlock,
        presentation: "video",
        text: appendUniqueContentLines(targetBlock.text, [
          ...movedContentInstructions,
          ...videoUrls,
        ]),
      };
    }

    const questionLines = String(question.questionText ?? "")
      .split(/\n+/u)
      .filter((line) => normalizedText(line));
    for (const movedInstruction of movedInstructions) {
      if (normalizedText(questionLines[0]) === normalizedText(movedInstruction)) {
        questionLines.shift();
      }
    }
    const questionText = stripVideoMarkupFromText(questionLines.join("\n")) || null;
    const remainingParagraphs = rawParagraphs
      .slice(movableParagraphCount)
      .map(sanitizeVideoParagraph)
      .filter((paragraph) =>
        normalizedText(paragraph.text) || (paragraph.embeddedImages?.length ?? 0) > 0
      );

    return {
      ...question,
      sourceLink: normalizeVideoUrlCandidate(question.sourceLink) ? null : question.sourceLink,
      questionText,
      raw: {
        ...question.raw,
        paragraphs: remainingParagraphs,
        promptHtml: sanitizeVideoPromptHtml(question.raw.promptHtml, movedInstructions),
      },
    };
  });

  return {
    ...page,
    contentBlocks,
    questions,
  };
}

function normalizeParsedPages(
  pages: ParsedPage[],
  mergeQuestionOnlyPages: boolean,
): ParsedPage[] {
  const nonEmptyPages = pages.filter((page) =>
    normalizedText(page.pageTitle).length > 0
    || page.contentBlocks.some(hasContentBlockPayload)
    || page.questions.length > 0
  );

  const mergedPages = nonEmptyPages.reduce<ParsedPage[]>((output, page) => {
    const hasPageContent =
      normalizedText(page.pageTitle).length > 0
      || page.contentBlocks.some(hasContentBlockPayload);
    const previousPage = output.at(-1);

    if (mergeQuestionOnlyPages && !hasPageContent && page.questions.length > 0 && previousPage) {
      output[output.length - 1] = {
        ...previousPage,
        questions: [...previousPage.questions, ...page.questions],
      };
      return output;
    }

    output.push(page);
    return output;
  }, []);

  return mergedPages.map((page, index) => {
    const pageNumber = index + 1;
    return page.pageNumber === pageNumber ? page : { ...page, pageNumber };
  });
}

function pageLooksBiblical(page: ParsedPage): boolean {
  const text = [
    page.pageTitle,
    ...page.contentBlocks.map((block) => block.text),
  ]
    .map(normalizedText)
    .join(" ");
  return BIBLE_BOOK_PATTERN.test(text) || SCRIPTURE_REFERENCE_PATTERN.test(text);
}

export function inferParsedLessonDesignProfile(parsedLesson: ParsedLesson): LessonDesignProfile {
  const pages = parsedLesson.lessons?.flatMap((lesson) => lesson.pages) ?? parsedLesson.pages;
  const metaText = [
    parsedLesson.meta.unitName,
    parsedLesson.meta.lessonName,
    parsedLesson.meta.mishnaReference,
    ...((parsedLesson.lessons ?? []).flatMap((lesson) => [
      lesson.meta.unitName,
      lesson.meta.lessonName,
      lesson.meta.mishnaReference,
    ])),
  ]
    .map(normalizedText)
    .join(" ");

  if (TOSHBA_PATTERN.test(metaText)) {
    return "toshba";
  }

  if (BIBLE_BOOK_PATTERN.test(metaText)) {
    return "bible";
  }

  const toshbaPages = pages.filter((page) =>
    TOSHBA_PATTERN.test([
      page.pageTitle,
      ...page.contentBlocks.map((block) => block.text),
    ].map(normalizedText).join(" ")),
  ).length;
  if (toshbaPages >= 1) {
    return "toshba";
  }

  const explicitToshbaBlocks = pages.flatMap((page) => page.contentBlocks).filter(
    (block) =>
      block.presentation === "mishnaSource" ||
      block.presentation === "mishnaCommentary" ||
      block.presentation === "earlyCommentary" ||
      block.presentation === "lateCommentary" ||
      block.presentation === "pageSummary",
  ).length;
  if (explicitToshbaBlocks > 0) {
    return "toshba";
  }

  const explicitBibleBlocks = pages.flatMap((page) => page.contentBlocks).filter(
    (block) =>
      block.presentation === "scripture" ||
      block.presentation === "styledText",
  ).length;
  const biblicalPages = pages.filter(pageLooksBiblical).length;
  return explicitBibleBlocks > 0 || biblicalPages >= 2 ? "bible" : "literature";
}

export function inferContentBlockPresentation(
  page: ParsedPage,
  blocks: ContentBlock[],
  blockIndex: number,
  designProfile: LessonDesignProfile = "literature",
): ContentBlockPresentation {
  const block = blocks[blockIndex];
  const text = normalizedText(block.text);
  const isLastMeaningfulBlock = blocks
    .slice(blockIndex + 1)
    .every((candidate) => !hasContentBlockPayload(candidate));
  if (
    designProfile === "toshba"
    && block.presentation === "pageBody"
    && page.questions.length > 0
    && isLastMeaningfulBlock
    && TOSHBA_PAGE_SUMMARY_PATTERN.test(text)
  ) {
    return "pageSummary";
  }
  if (block.presentation) {
    return normalizeContentPresentationForProfile(block.presentation, designProfile);
  }

  const previousText = normalizedText(blocks[blockIndex - 1]?.text);
  const urls = urlsIn(block.text);

  if (PRACTICE_EXAM_PATTERN.test(text)) {
    return normalizeContentPresentationForProfile("practiceExam", designProfile);
  }
  if (GATHER_PATTERN.test(text)) {
    return normalizeContentPresentationForProfile("gather", designProfile);
  }
  if (DEEPENING_PATTERN.test(text) || EXPANSION_PATTERN.test(text)) {
    return "deepening";
  }
  if (SUMMARY_PATTERN.test(`${page.pageTitle ?? ""} ${previousText} ${text}`)) {
    return "summary";
  }

  if (block.kind === "title") {
    const firstTitleIndex = blocks.findIndex((candidate) => candidate.kind === "title");
    const matchesPageTitle =
      !!page.pageTitle && text.localeCompare(normalizedText(page.pageTitle), "he") === 0;
    return blockIndex === firstTitleIndex || matchesPageTitle ? "pageTitle" : "sectionTitle";
  }

  if (SECTION_TITLE_PATTERN.test(text)) {
    return "sectionTitle";
  }

  if (designProfile === "bible" && TABLE_CONTENT_PATTERN.test(text)) {
    return "table";
  }
  if (AUDIO_INSTRUCTION_PATTERN.test(text) || urls.some((url) => AUDIO_URL_PATTERN.test(url))) {
    return designProfile === "bible" ? "audio" : "pageBody";
  }
  if (urls.some((url) => VIDEO_URL_PATTERN.test(url))) {
    return normalizeContentPresentationForProfile("video", designProfile);
  }
  if (urls.length > 0) {
    return normalizeContentPresentationForProfile("link", designProfile);
  }
  if (THOUGHT_PATTERN.test(text)) {
    return normalizeContentPresentationForProfile("thought", designProfile);
  }
  if (block.kind === "instructions" || INSTRUCTION_PATTERN.test(text)) {
    return normalizeContentPresentationForProfile("instructions", designProfile);
  }
  if (COMMENTARY_PATTERN.test(previousText) || COMMENTARY_PATTERN.test(text)) {
    if (designProfile === "toshba") {
      const commentaryText = `${previousText} ${text}`;
      if (/משנת\s+רפאל/u.test(commentaryText)) return "mishnaCommentary";
      if (/ראשונים/u.test(commentaryText)) return "earlyCommentary";
      if (/אחרונים/u.test(commentaryText)) return "lateCommentary";
      return "pageBody";
    }
    return designProfile === "bible" ? "styledText" : "commentary";
  }

  if (
    designProfile === "toshba" &&
    (block.kind === "source" || TOSHBA_SOURCE_PATTERN.test(previousText) || TOSHBA_SOURCE_PATTERN.test(text))
  ) {
    return "mishnaSource";
  }

  const biblicalContext = designProfile === "bible" || pageLooksBiblical(page);
  if (
    biblicalContext &&
    (block.kind === "source" ||
      BIBLE_BOOK_PATTERN.test(previousText) ||
      BIBLE_BOOK_PATTERN.test(text) ||
      SCRIPTURE_REFERENCE_PATTERN.test(text))
  ) {
    return "scripture";
  }

  return "pageBody";
}

export function annotateParsedLessonContentPresentations(parsedLesson: ParsedLesson): ParsedLesson {
  const designProfile = inferParsedLessonDesignProfile(parsedLesson);
  const annotatePages = (
    pages: ParsedPage[],
    mergeQuestionOnlyPages: boolean,
  ): ParsedPage[] => {
    const preparedPages = normalizeParsedPages(pages, mergeQuestionOnlyPages).map(
      moveQuestionVideoSourcesToContent,
    );
    return preparedPages.map((page) => {
      const contentBlocks = page.contentBlocks.map(normalizeContentAuthoringNotes);
      const normalizedPage = { ...page, contentBlocks };
      return {
        ...normalizedPage,
        contentBlocks: contentBlocks.map((block, blockIndex, blocks) => ({
          ...block,
          presentation: inferContentBlockPresentation(
            normalizedPage,
            blocks,
            blockIndex,
            designProfile,
          ),
        })),
      };
    });
  };

  if (parsedLesson.lessons?.length) {
    const lessons = parsedLesson.lessons.map((lesson) => ({
      ...lesson,
      pages: annotatePages(
        lesson.pages,
        (lesson.sourceFormat ?? parsedLesson.sourceFormat) == null,
      ),
    }));
    return {
      ...parsedLesson,
      lessons,
      pages: lessons.flatMap((lesson) => lesson.pages),
    };
  }

  return {
    ...parsedLesson,
    pages: annotatePages(parsedLesson.pages, parsedLesson.sourceFormat == null),
  };
}

export function contentPresentationTag(
  presentation: ContentBlockPresentation,
  designProfile: LessonDesignProfile = "literature",
): string {
  const tags: Record<ContentBlockPresentation, string> = {
    pageTitle: "[כותרת עמוד]",
    segmentTitle: "[כותרת מקטע]",
    sectionTitle: "[כותרת משנה]",
    pageBody: "[טקסט]",
    styledText: "[טקסט מעוצב]",
    instructions: "[הנחיות]",
    gather: "[אסיף]",
    practiceExam: "[שאלת בגרות לתרגול]",
    thought: "[שאלה למחשבה]",
    deepening: "[העמקה]",
    concept: "[מושגים]",
    scripture: "[פסוקים]",
    mishnaSource: "[מקור משנה]",
    commentary: "[פרשנות]",
    mishnaCommentary: "[פירוש משנת רפאל]",
    earlyCommentary: "[פרשנות ראשונים]",
    lateCommentary: "[פרשנות אחרונים]",
    summary: "[סיכום]",
    pageSummary: "[סיכום בסוף עמוד]",
    video: "[סרטון]",
    audio: "[האזנה]",
    table: "[טבלה]",
    link: "[קישור]",
  };
  const profileTags: Partial<
    Record<LessonDesignProfile, Partial<Record<ContentBlockPresentation, string>>>
  > = {
    bible: {
      pageTitle: "[כותרת ראשית]",
      sectionTitle: "[כותרת משנית]",
      pageBody: "[תוכן]",
      deepening: "[הרחבה]",
      scripture: "[פסוק]",
      summary: "[נסכם]",
    },
    toshba: {
      pageTitle: "[פתיח לדף העבודה - משנה]",
      pageBody: "[תוכן]",
      mishnaSource: "[מקור משנה]",
      summary: "[לסיכום - משנה]",
    },
  };
  return profileTags[designProfile]?.[presentation] ?? tags[presentation];
}
