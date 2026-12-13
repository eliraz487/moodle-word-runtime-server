import { promises as fs } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { JSDOM } from "jsdom";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { createAmericanQuestion } from "../class-e-to-xmlModule/americanQuestion";
import { createDescriptionQuestion } from "../class-e-to-xmlModule/description";
import { createEssayQuestion } from "../class-e-to-xmlModule/essay";
import { createGapfillQuestionFromInlineText } from "../class-e-to-xmlModule/gapfill";
import { createMatchingQuestion } from "../class-e-to-xmlModule/matching";
import { createMoeMarkerQuestion } from "../class-e-to-xmlModule/moemarker";
import { createModuleXml, type QuizItem } from "../class-e-to-xmlModule/quiz";
import {
  buildWordSelectIntroductionHtml,
  createWordSelectQuestion,
  markCorrectWordsWithDelimiters,
  wrapWordSelectPromptForMoodle,
} from "../class-e-to-xmlModule/wordselect";
import { parseLessonDocx } from "./parseLessonDocx";
import { mergeAdjacentContentBlocks, mergeContentBlockHtml } from "./helpers";
import { withMishnaReadingContext, type MarkerReadingSource } from "./readingSourceContext";
import { inferContentBlockPresentation } from "./contentPresentation";
import { createDefaultTemplateSettings, createTemplateSettings } from "./template-settings/defaults";
import { renderTemplateSection, renderTemplateString } from "./template-settings/renderer";
import { applyTemplateTableStyles } from "./template-settings/tableStyles";
import type {
  TemplateContentKey,
  TemplateDesignProfile,
  TemplatePreviewContext,
  TemplateQuestionKey,
  TemplateSettings,
} from "./template-settings/types";
import {
  applyToshbaThemeHtml,
  resolveToshbaTheme,
} from "./template-settings/toshbaTheme";
import { normalizeTemplateSettings, validateTemplateSettings } from "./template-settings/validator";
import {
  normalizeCompanionLessonContent,
  prependLessonCompanionSourceHtml,
} from "./companionSource";
import type {
  ContentBlock,
  ContentBlockKind,
  ContentBlockPresentation,
  ParsedLesson,
  ParsedPage,
  ParsedQuestion,
  ParsedRawParagraph,
  RunInfo,
  RunStyle,
  LessonCompanionSource,
} from "./types";

type ExportQuestionKind =
  | "choice"
  | "matching"
  | "ordering"
  | "gapfill"
  | "wordselect"
  | "moemarker"
  | "essay";

export interface BuildModuleArtifactsOptions {
  categoryPath?: string;
  includeCategoryHeader?: boolean;
  includePageDescriptionQuestions?: boolean;
  contentPlacementMode?: "pageDescriptions" | "questionAdjacent" | "sourcePages";
  designProfile?: TemplateDesignProfile;
  previewOnly?: boolean;
  resolveRemoteUrls?: boolean;
  templateSettings?: TemplateSettings;
  companionSource?: LessonCompanionSource | null;
}

export interface PageEmbedArtifact {
  pageNumber: number;
  pageTitle: string | null;
  fileName: string;
  html: string;
  contentHtml?: string;
  questionsHtml?: string;
}

export interface LessonModuleArtifacts {
  moduleXml: string;
  pageEmbeds: PageEmbedArtifact[];
  quizItemCount: number;
  splitPageEmbeds: Array<{
    contentHtml: string;
    pageNumber: number;
    sourcePageNumbers: number[];
  }>;
  terminalDescriptions: Array<{
    html: string;
    pageNumber: number;
    sourcePageNumbers: number[];
  }>;
}

export interface WrittenLessonArtifacts {
  outputDir: string;
  moduleXmlPath: string;
  pageEmbedPaths: string[];
  manifestPath: string;
}

const DEFAULT_CATEGORY_PATH = "$course$/Imported/WordLesson";
const DEFAULT_INLINE_TYPOGRAPHY_STYLE =
  "font-family:'Assistant','Segoe UI',Arial,sans-serif;font-size:18px;line-height:1.7;color:#374151;font-weight:400;overflow-wrap:anywhere;word-break:normal;";
const DEFAULT_PAGE_TITLE = "\u05dc\u05dc\u05d0 \u05db\u05d5\u05ea\u05e8\u05ea";
const DEFAULT_QUESTION_TEXT = "\u05dc\u05dc\u05d0 \u05ea\u05d5\u05db\u05df";

const COLOR_NAME_MAP: Record<string, string> = {
  auto: "",
  none: "",
  black: "#000000",
  blue: "#0000ff",
  cyan: "#00ffff",
  darkblue: "#00008b",
  darkcyan: "#008b8b",
  darkgray: "#555555",
  darkgreen: "#006400",
  darkred: "#8b0000",
  darkyellow: "#9a7b00",
  green: "#008000",
  lightgray: "#d3d3d3",
  magenta: "#ff00ff",
  red: "#ff0000",
  white: "#ffffff",
  yellow: "#ffff00",
};

const EMBED_STYLES = `
  :root {
    color-scheme: light;
    --bg: #f4f7fd;
    --surface: #ffffff;
    --line: #d5e0f2;
    --ink: #1c2c47;
    --muted: #5d6f91;
    --accent: #0f67be;
    --accent-soft: #e9f2ff;
    --ok-soft: #e8f8ed;
    --warn-soft: #fff3df;
  }
  * { box-sizing: border-box; overflow-wrap: anywhere; }
  body {
    margin: 0;
    padding: 20px;
    background: linear-gradient(180deg, #fbfdff 0%, var(--bg) 100%);
    color: var(--ink);
    font-family: "Assistant", "Segoe UI", Arial, sans-serif;
    font-size: 1.125rem;
    line-height: 1.7;
  }
  .lesson-embed {
    max-width: 1400px;
    margin: 0 auto;
    display: grid;
    gap: 14px;
  }
  .lesson-embed__card {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 14px;
    padding: 16px;
  }
  .lesson-embed__header {
    border-right: 4px solid var(--accent);
    display: grid;
    gap: 8px;
  }
  .lesson-embed__meta {
    margin: 0;
    color: var(--muted);
    font-size: 14px;
  }
  .lesson-embed__title {
    margin: 0;
    font-size: 28px;
    line-height: 1.25;
  }
  .lesson-embed__split {
    display: grid;
    direction: ltr;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.35fr);
    grid-template-areas: "questions content";
    gap: 14px;
    align-items: start;
  }
  .lesson-embed__split--single {
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas: none;
  }
  .lesson-embed__split--single > * {
    grid-area: auto;
  }
  .lesson-embed__content-column {
    grid-area: content;
    min-width: 0;
    direction: rtl;
    text-align: right;
    display: grid;
    gap: 10px;
    justify-items: center;
    align-content: start;
    font-family: "Assistant", "Segoe UI", Arial, sans-serif;
    font-size: 1.125rem;
    line-height: 1.7;
  }
  .lesson-embed__content-column > * {
    width: min(100%, 980px);
    min-width: 0;
    max-width: 100%;
    margin-inline: auto !important;
  }
  .lesson-embed__content-column--full {
    width: min(100%, 1180px);
    margin: 0 auto;
  }
  .lesson-embed__questions-column > * {
    min-width: 0;
    max-width: 100%;
  }
  .lesson-embed__content-column p {
    margin: 0 0 14px;
    font-size: 1.125rem;
    line-height: 1.8;
  }
  .lesson-embed__content-column p:last-child {
    margin-bottom: 0;
  }
  .lesson-embed__content-column ul,
  .lesson-embed__content-column ol {
    margin: 0 0 14px;
    padding-inline-start: 26px;
    display: grid;
    gap: 10px;
  }
  .lesson-embed__content-column li {
    font-size: 1.125rem;
    line-height: 1.8;
  }
  .lesson-embed__questions-column {
    grid-area: questions;
    min-width: 0;
    direction: rtl;
    text-align: right;
    font-family: "Assistant", "Segoe UI", Arial, sans-serif;
    font-size: 1.125rem;
    line-height: 1.7;
  }
  .lesson-embed__questions-column--full {
    width: min(100%, 980px);
    margin: 0 auto;
  }
  .lesson-embed__column-title {
    margin: 0 0 12px;
    font-size: 20px;
  }
  .lesson-embed__content-block {
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 10px 12px;
    margin-bottom: 10px;
    background: #f9fcff;
  }
  .lesson-embed__content-block--title { background: var(--accent-soft); }
  .lesson-embed__content-block--instructions { background: var(--warn-soft); }
  .lesson-embed__content-block--body { background: #f7fbff; }
  .lesson-embed__content-block--unknown { background: #f4f4f4; }
  .lesson-embed__content-block--video {
    background: #f7fbff;
    padding-top: 24px;
    position: relative;
  }
  .lesson-embed__content-icon {
    position: absolute;
    top: -20px;
    right: 12px;
    width: 44px;
    height: 44px;
    border-radius: 999px;
    background: #fff;
    border: 1px solid #f0f0f0;
    box-shadow: 0 3px 8px rgba(0, 0, 0, 0.15);
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .lesson-embed__content-icon img {
    width: 24px;
    height: 24px;
    object-fit: contain;
    display: block;
  }
  .lesson-embed__content-block-label {
    display: inline-flex;
    margin-bottom: 8px;
    padding: 2px 10px;
    border-radius: 999px;
    background: #e8effe;
    color: #1e4f9a;
    font-size: 12px;
    font-weight: 700;
  }
  .lesson-embed__media-link {
    display: inline-block;
    margin-top: 6px;
    color: var(--accent);
    text-decoration: none;
    word-break: break-all;
  }
  .lesson-embed__media-link:hover { text-decoration: underline; }
  .lesson-embed__media-image {
    max-width: 100%;
    height: auto;
    border: 1px solid var(--line);
    border-radius: 10px;
    margin-top: 8px;
    display: block;
  }
  .lesson-embed__media-video-wrap {
    width: 560px;
    max-width: 100%;
    min-width: 0;
    margin: 8px auto 0;
    border: 1px solid var(--line);
    border-radius: 12px;
    overflow: hidden;
    background: #fff;
    box-shadow: 0 4px 15px rgba(0,0,0,0.1);
  }
  .lesson-embed__media-video {
    width: 560px;
    max-width: 100%;
    height: 315px;
    border: 0;
    display: block;
  }
  .lesson-embed__tooltip {
    position: relative;
    display: inline;
    border-bottom: 1px dotted #0f67be;
    color: inherit;
    cursor: help;
  }
  .lesson-embed__tooltip::after {
    content: attr(data-tooltip);
    display: none;
    position: fixed;
    right: auto;
    left: 50%;
    bottom: 24px;
    z-index: 20;
    width: max-content;
    max-width: min(320px, calc(100vw - 32px));
    padding: 8px 10px;
    border-radius: 8px;
    background: #1f2937;
    color: #fff;
    font-family: "Assistant", "Segoe UI", Arial, sans-serif;
    font-size: 0.95rem;
    line-height: 1.45;
    text-align: right;
    white-space: normal;
    box-shadow: 0 8px 22px rgba(15, 23, 42, 0.22);
    opacity: 0;
    pointer-events: none;
    transform: translate(-50%, 4px);
    transition: opacity 0.15s ease, transform 0.15s ease;
  }
  .lesson-embed__tooltip:hover::after,
  .lesson-embed__tooltip:focus::after,
  .lesson-embed__tooltip:focus-visible::after {
    display: block;
    opacity: 1;
    transform: translate(-50%, 0);
  }
  .lesson-embed__question {
    margin-bottom: 12px;
    background: transparent;
    border: 0;
    padding: 0;
  }
  .lesson-embed__question-shell {
    position: relative;
    padding-top: 24px;
  }
  .lesson-embed__question-icon {
    position: absolute;
    top: 0;
    right: 14px;
    z-index: 2;
    width: 54px;
    height: 54px;
    border-radius: 999px;
    background: #fff;
    box-shadow: 0 4px 10px rgba(0, 0, 0, 0.15);
    border: 1px solid #f0f0f0;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .lesson-embed__question-icon img {
    width: 30px;
    height: 30px;
    object-fit: contain;
    display: block;
  }
  .lesson-embed__question-frame {
    border-radius: 20px;
    padding: 2px;
    background: linear-gradient(to left, #d1d5db 0%, #f3f4f6 100%);
  }
  .lesson-embed__question-inner {
    background: #f8f9fa;
    border-radius: 18px;
    padding: 34px 20px 16px;
    box-sizing: border-box;
    font-family: "Assistant", "Segoe UI", Arial, sans-serif;
    font-size: 1.125rem;
    line-height: 1.7;
    color: #374151;
  }
  .lesson-embed__question-head {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    margin-bottom: 10px;
  }
  .lesson-embed__question--survey .lesson-embed__question-frame {
    background: linear-gradient(to left, #d1d5db 0%, #f3f4f6 100%);
  }
  .lesson-embed__question--fill .lesson-embed__question-frame,
  .lesson-embed__question--fit .lesson-embed__question-frame,
  .lesson-embed__question--marker .lesson-embed__question-frame {
    background: linear-gradient(to left, #d7e6ee 0%, #eef7fb 100%);
  }
  .lesson-embed__question-body--boxed {
    border: 2px solid #b8d4e5;
    border-radius: 20px;
    padding: 18px;
    background: transparent;
  }
  .lesson-embed__question-supplementary {
    margin-top: 10px;
    border: 2px solid #b8d4e5;
    border-radius: 20px;
    padding: 14px;
    background: transparent;
  }
  .lesson-embed__pill {
    display: inline-flex;
    align-items: center;
    padding: 2px 10px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: #0f4f97;
    font-size: 12px;
    font-weight: 700;
  }
  .lesson-embed__question-body p {
    margin: 0 0 8px;
    font-size: 1.125rem;
    line-height: 1.55;
  }
  .lesson-embed__question-body ul,
  .lesson-embed__question-body ol {
    margin: 0 0 8px;
    padding-inline-start: 22px;
  }
  .lesson-embed__question-body li {
    font-size: 1.125rem;
    line-height: 1.55;
  }
  .lesson-embed__question-body table {
    border-collapse: collapse;
    width: 100%;
    margin-top: 8px;
  }
  .lesson-embed__question-body td,
  .lesson-embed__question-body th {
    border: 1px solid var(--line);
    padding: 6px 8px;
    text-align: start;
    vertical-align: top;
  }
  .lesson-embed__answer {
    border: 1px solid var(--line);
    border-radius: 10px;
    padding: 8px 10px;
    margin-bottom: 8px;
    display: grid;
    gap: 6px;
  }
  .lesson-embed__answer--correct {
    border-color: #8bc89f;
    background: var(--ok-soft);
  }
  .lesson-embed__answer-tag {
    display: inline-flex;
    width: fit-content;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 700;
    background: #eef4ff;
    color: #204a8f;
  }
  .lesson-embed__answer-tag--correct {
    background: #d8f0df;
    color: #1f6b36;
  }
  .lesson-embed__word-bank {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 8px;
  }
  .lesson-embed__word-chip {
    display: inline-flex;
    padding: 2px 8px;
    border-radius: 999px;
    border: 1px solid #d0def6;
    background: #f5f9ff;
    font-size: 12px;
    font-family: "Consolas", "Courier New", monospace;
  }
  .lesson-embed__open-answer {
    margin-top: 8px;
    padding: 8px 10px;
    border: 1px dashed #bfd0ef;
    border-radius: 10px;
    background: #f8fbff;
    color: #38557f;
    font-size: 13px;
  }
  @media (max-width: 980px) {
    body { padding: 12px; }
    .lesson-embed__question-icon {
      right: 10px;
      width: 48px;
      height: 48px;
    }
    .lesson-embed__question-icon img {
      width: 26px;
      height: 26px;
    }
  }
  /* The preview frame is narrower than the desktop app, especially beside review notes. */
  @media (max-width: 640px) {
    .lesson-embed__split:not(.lesson-embed__split--single) {
      grid-template-columns: minmax(0, 1fr);
      grid-template-areas: "content" "questions";
    }
  }
`;

type QuestionBuildContext = {
  questionId: string;
  questionName: string;
  pageNumber: number;
  questionDisplayNumber: number;
};

type PagePreviewQuestion = {
  source: ParsedQuestion;
  quizItem: QuizItem;
  exportOrder: number;
};

type QuestionAdjacentContentPlan = {
  questionPageNumberBySourcePage: Map<number, number>;
  inPageDescriptions: Array<{
    html: string;
    name: string;
    pageNumber: number;
    position: "beforeQuestions" | "afterQuestions";
    sourcePageNumber: number;
  }>;
  splitPageEmbeds: Array<{
    contentHtml: string;
    pageNumber: number;
    sourcePageNumbers: number[];
  }>;
  terminalDescriptions: Array<{
    html: string;
    pageNumber: number;
    sourcePageNumbers: number[];
  }>;
};

function buildCompanionAwareSplitPageEmbeds(
  plan: QuestionAdjacentContentPlan | null,
  pageEmbeds: PageEmbedArtifact[],
  companionSource?: LessonCompanionSource | null,
): LessonModuleArtifacts["splitPageEmbeds"] {
  const basePages = plan?.splitPageEmbeds.map((page) => ({ ...page })) ??
    pageEmbeds
      .filter((page) => (page.contentHtml?.trim() ?? "") !== "")
      .map((page, index) => ({
        pageNumber: index + 1,
        sourcePageNumbers: [page.pageNumber],
        contentHtml: page.contentHtml?.trim() ?? "",
      }));

  if (!companionSource?.enabled) {
    return basePages;
  }

  const pagesByNumber = new Map(
    basePages.map((page) => [
      page.pageNumber,
      {
        ...page,
        contentHtml: prependLessonCompanionSourceHtml(page.contentHtml, companionSource),
      },
    ]),
  );
  const sourcePageNumbersByTarget = new Map<number, number[]>();

  if (plan) {
    for (const [sourcePageNumber, targetPageNumber] of plan.questionPageNumberBySourcePage) {
      const sourcePageNumbers = sourcePageNumbersByTarget.get(targetPageNumber) ?? [];
      if (!sourcePageNumbers.includes(sourcePageNumber)) {
        sourcePageNumbers.push(sourcePageNumber);
      }
      sourcePageNumbersByTarget.set(targetPageNumber, sourcePageNumbers);
    }
  } else {
    pageEmbeds.forEach((page, index) => {
      sourcePageNumbersByTarget.set(index + 1, [page.pageNumber]);
    });
  }

  for (const [pageNumber, sourcePageNumbers] of sourcePageNumbersByTarget) {
    if (pagesByNumber.has(pageNumber)) {
      continue;
    }
    pagesByNumber.set(pageNumber, {
      contentHtml: prependLessonCompanionSourceHtml("", companionSource),
      pageNumber,
      sourcePageNumbers,
    });
  }

  return [...pagesByNumber.values()].sort((left, right) => left.pageNumber - right.pageNumber);
}

type UrlCheckResult = {
  type: "image" | "html" | "other";
  finalUrl: string;
  contentType: string | null;
  embeddable: boolean;
  iframeDisplayUrl?: string | null;
  imageDisplayUrl?: string | null;
  linkTitle?: string | null;
  linkDescription?: string | null;
};

type UrlTypeLookup = Map<string, UrlCheckResult>;
type UrlMatch = { url: string; start: number; end: number };
type ContentMediaRenderOptions = {
  preserveRawUrls?: boolean;
};

const URL_DETECT_TIMEOUT_MS = 4500;
const URL_METADATA_TIMEOUT_MS = 4500;
const URL_START_PATTERN = /https?:\/\//gi;
const URL_SAFE_CHAR_PATTERN = /[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]/;
const GOOGLE_DRIVE_THUMBNAIL_SIZE = "w2000";
const DEFAULT_LINK_MEDIA_TEMPLATES = createDefaultTemplateSettings().templates.content.link;
const PREVIEW_PAGE_CACHE_LIMIT = 160;
const previewPageEmbedCache = new Map<string, PageEmbedArtifact>();

export async function parseLessonDocxToModuleArtifacts(
  input: string | Buffer,
  options: BuildModuleArtifactsOptions = {},
): Promise<LessonModuleArtifacts> {
  const parsed = await parseLessonDocx(input);
  return buildModuleArtifactsFromParsedLessonAsync(parsed, options);
}

export async function buildModuleArtifactsFromParsedLessonAsync(
  parsed: ParsedLesson,
  options: BuildModuleArtifactsOptions = {},
): Promise<LessonModuleArtifacts> {
  const urlTypeLookup = options.resolveRemoteUrls === false
    ? new Map(collectContentUrls(parsed).map((url) => [url, detectUrlTypeFallback(url)]))
    : await resolveContentUrlTypeLookup(parsed);
  return buildModuleArtifactsFromParsedLesson(parsed, options, urlTypeLookup);
}

function resolveTemplateSettings(
  input?: TemplateSettings,
  requestedProfile?: TemplateDesignProfile,
): TemplateSettings {
  const profile = requestedProfile ?? input?.profile ?? "literature";
  const fallback = createTemplateSettings(profile);
  const normalized = normalizeTemplateSettings(input ?? fallback, fallback);
  normalized.profile = profile;
  const errors = validateTemplateSettings(normalized, fallback);
  if (errors.length > 0) {
    throw new Error(`Invalid template settings: ${errors.map((error) => `${error.path}: ${error.message}`).join(" | ")}`);
  }
  return normalized;
}

function normalizeConfiguredKeyword(value: string): string {
  return value.replace(/\s+/gu, " ").trim().toLocaleLowerCase("he");
}

function contentKindForTemplateKey(key: TemplateContentKey): ContentBlockKind {
  if (key === "pageTitle" || key === "segmentTitle" || key === "sectionTitle") {
    return "title";
  }
  if (key === "instructions" || key === "practiceExam" || key === "thought" || key === "concept") {
    return "instructions";
  }
  if (
    key === "scripture" ||
    key === "mishnaSource" ||
    key === "commentary" ||
    key === "mishnaCommentary" ||
    key === "earlyCommentary" ||
    key === "lateCommentary"
  ) {
    return "source";
  }
  return "body";
}

function applyConfiguredKeywordsToPage(
  page: ParsedPage,
  keywordMap: ReadonlyMap<string, TemplateContentKey>,
): ParsedPage {
  const contentBlocks: ContentBlock[] = [];
  for (let index = 0; index < page.contentBlocks.length; index += 1) {
    const block = page.contentBlocks[index];
    const configuredKey = keywordMap.get(normalizeConfiguredKeyword(block.text));
    const nextBlock = page.contentBlocks[index + 1];
    if (!configuredKey || !nextBlock) {
      contentBlocks.push(block);
      continue;
    }

    const nextIsConfiguredMarker = keywordMap.has(normalizeConfiguredKeyword(nextBlock.text));
    if (nextIsConfiguredMarker) {
      contentBlocks.push(block);
      continue;
    }

    contentBlocks.push({
      ...nextBlock,
      kind: contentKindForTemplateKey(configuredKey),
      presentation: configuredKey as ContentBlockPresentation,
    });
    index += 1;
  }

  return { ...page, contentBlocks };
}

export function applyTemplateComponentKeywords(
  parsed: ParsedLesson,
  settings: TemplateSettings,
): ParsedLesson {
  const keywordMap = new Map<string, TemplateContentKey>();
  for (const component of settings.components.content) {
    if (!component.enabled) continue;
    for (const keyword of component.keywords) {
      keywordMap.set(normalizeConfiguredKeyword(keyword), component.key);
    }
  }
  if (keywordMap.size === 0) {
    return parsed;
  }

  return {
    ...parsed,
    pages: parsed.pages.map((page) => applyConfiguredKeywordsToPage(page, keywordMap)),
    ...(parsed.lessons
      ? {
          lessons: parsed.lessons.map((lesson) => ({
            ...lesson,
            pages: lesson.pages.map((page) => applyConfiguredKeywordsToPage(page, keywordMap)),
          })),
        }
      : {}),
  };
}

function joinHtmlFragments(...parts: Array<string | null | undefined>): string {
  return parts
    .map((part) => String(part ?? "").trim())
    .filter(Boolean)
    .join("\n");
}

function shellTemplateIncludesSupplementaryToken(shellTemplate: string): boolean {
  return /\[\[\s*supplementaryHtml\s*\]\]/u.test(shellTemplate);
}

function composeRenderedSectionHtml(
  shellTemplate: string,
  rendered: { shellHtml: string; supplementaryHtml: string },
): string {
  if (shellTemplateIncludesSupplementaryToken(shellTemplate)) {
    return rendered.shellHtml;
  }
  return joinHtmlFragments(rendered.shellHtml, rendered.supplementaryHtml);
}

function buildQuestionTemplateContext(
  parsed: ParsedLesson,
  page: ParsedPage,
  question: ParsedQuestion,
  questionDisplayNumber: number,
  promptHtml: string,
): TemplatePreviewContext {
  return {
    meta: {
      unitName: parsed.meta.unitName,
      cluster: parsed.meta.cluster,
      pair: parsed.meta.pair,
      lessonNumber: parsed.meta.lessonNumber,
      lessonName: parsed.meta.lessonName,
      lessonType: parsed.meta.lessonType,
      description: parsed.meta.description ?? null,
      mishnaReference: parsed.meta.mishnaReference ?? null,
    },
    page: {
      number: page.pageNumber,
      title: page.pageTitle,
    },
    question: {
      number: questionDisplayNumber,
      type: question.questionType,
      sourceLink: question.sourceLink,
      promptHtml,
    },
  };
}

function renderQuestionTemplateSection(
  parsed: ParsedLesson,
  page: ParsedPage,
  question: ParsedQuestion,
  templateSettings: TemplateSettings,
  templateKey: TemplateQuestionKey,
  questionDisplayNumber: number,
  promptHtml: string,
  includeQuestionNumber = true,
  includeQuestionAssets = true,
) {
  const designProfile = templateSettings.profile ?? "literature";
  const normalizedBasePromptHtml = applyTemplateTableStyles(
    designProfile !== "literature"
      ? removeInlineTypographyStyles(promptHtml)
      : promptHtml, templateSettings);
  const normalizedPromptHtml = includeQuestionAssets
    ? appendQuestionSourceResource(
        appendEmbeddedQuestionImages(normalizedBasePromptHtml, question),
        question,
        page,
        designProfile,
        templateSettings.stylePolicy === "configured-only",
      )
    : normalizedBasePromptHtml;
  const context = buildQuestionTemplateContext(
    parsed,
    page,
    question,
    questionDisplayNumber,
    includeQuestionNumber
      ? wrapQuestionPromptWithNumber(
          questionDisplayNumber,
          normalizedPromptHtml,
          designProfile,
        )
      : normalizedPromptHtml,
  );
  const baseSection = templateSettings.templates.questions[templateKey];
  const sectionWithoutAnswers = {
    ...baseSection,
    supplementaryHtml: "",
    itemHtml: "",
  };
  const rendered = renderTemplateSection(sectionWithoutAnswers, context, []);
  if (designProfile !== "toshba" || templateSettings.stylePolicy === "configured-only") {
    return rendered;
  }

  const theme = resolveToshbaTheme([
    parsed.meta.unitName,
    parsed.meta.cluster,
    parsed.meta.lessonName,
    parsed.meta.lessonType,
    parsed.meta.mishnaReference,
    page.pageTitle,
    ...page.contentBlocks.map((block) => block.text),
  ]);
  return {
    ...rendered,
    shellHtml: applyToshbaThemeHtml(rendered.shellHtml, theme),
    promptHtml: applyToshbaThemeHtml(rendered.promptHtml, theme),
    supplementaryHtml: applyToshbaThemeHtml(rendered.supplementaryHtml, theme),
    itemsHtml: rendered.itemsHtml.map((html) => applyToshbaThemeHtml(html, theme)),
  };
}

function appendEmbeddedQuestionImages(
  promptHtml: string,
  question: ParsedQuestion,
): string {
  const images = question.raw.embeddedImages ?? [];
  if (images.length === 0) {
    return promptHtml;
  }

  const imageHtml = images
    .map((image, index) => {
      const dataUri = `data:${image.mimeType};base64,${image.base64}`;
      if (promptHtml.includes(dataUri)) {
        return "";
      }
      const altText = image.altText?.trim() || `תמונה לשאלה ${question.questionNumber}-${index + 1}`;
      return [
        '<figure class="word-embedded-image" style="margin:18px 0;text-align:center;">',
        `  <img src="${dataUri}" alt="${escapeAttribute(altText)}" style="display:block;width:auto;max-width:100%;height:auto;margin:0 auto;border-radius:6px;"/>`,
        "</figure>",
      ].join("\n");
    })
    .filter(Boolean)
    .join("\n");

  return joinHtmlFragments(promptHtml, imageHtml);
}

function renderEmbeddedContentImages(block: ContentBlock): string {
  return (block.embeddedImages ?? [])
    .map((image, index) => {
      const dataUri = `data:${image.mimeType};base64,${image.base64}`;
      const altText = image.altText?.trim() || `תוכן חזותי ${index + 1}`;
      return [
        '<figure class="word-embedded-content-image" style="margin:18px 0;text-align:center;">',
        `  <img src="${dataUri}" alt="${escapeAttribute(altText)}" style="display:block;width:auto;max-width:100%;height:auto;margin:0 auto;border-radius:8px;"/>`,
        "</figure>",
      ].join("\n");
    })
    .join("\n");
}

function wrapQuestionPromptWithNumber(
  questionDisplayNumber: number,
  promptHtml: string,
  designProfile: TemplateDesignProfile = "literature",
): string {
  const contentHtml = String(promptHtml ?? "").trim() || plainTextToParagraphHtml(DEFAULT_QUESTION_TEXT);
  const typographyStyle =
    designProfile === "bible"
      ? "font-family:Tahoma,Arial,sans-serif;font-size:18px;line-height:1.7;color:#2D3436;font-weight:400;overflow-wrap:anywhere;word-break:normal;"
      : DEFAULT_INLINE_TYPOGRAPHY_STYLE;
  return [
    `<div style="${escapeAttribute(typographyStyle)}display:flex;align-items:flex-start;gap:6px;">`,
    `  <strong style="${escapeAttribute(typographyStyle)}color:#111827;font-size:18px;font-weight:700;margin-left:5px;line-height:1.7;flex:0 0 auto;">${questionDisplayNumber}.</strong>`,
    '  <div style="flex:1;min-width:0;">',
    contentHtml,
    "  </div>",
    "</div>",
  ].join("\n");
}

function previewPageCacheContextKey(
  parsed: ParsedLesson,
  templateSettings: TemplateSettings,
  urlTypeLookup: UrlTypeLookup,
  companionSource?: LessonCompanionSource | null,
): string {
  const resolvedUrls = [...urlTypeLookup.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  );
  return createHash("sha256")
    .update(JSON.stringify({ companionSource, meta: parsed.meta, resolvedUrls, templateSettings }))
    .digest("hex");
}

function buildPageEmbedArtifact(
  parsed: ParsedLesson,
  page: ParsedPage,
  templateSettings: TemplateSettings,
  urlTypeLookup: UrlTypeLookup,
  companionSource?: LessonCompanionSource | null,
): PageEmbedArtifact {
  const { contentHtml: sourceContentHtml, questionsHtml, singleColumn } = buildPageEmbedSections(
    parsed,
    page,
    templateSettings,
    urlTypeLookup,
  );
  const contentHtml = prependLessonCompanionSourceHtml(sourceContentHtml, companionSource);

  return {
    pageNumber: page.pageNumber,
    pageTitle: page.pageTitle,
    fileName: `page-${page.pageNumber}.embedded.html`,
    html: buildEmbeddedPageHtmlFromSections(
      page.pageNumber,
      contentHtml,
      questionsHtml,
      singleColumn,
    ),
    contentHtml,
    questionsHtml,
  };
}

function buildCachedPreviewPageEmbedArtifact(
  parsed: ParsedLesson,
  page: ParsedPage,
  templateSettings: TemplateSettings,
  urlTypeLookup: UrlTypeLookup,
  contextKey: string,
  companionSource?: LessonCompanionSource | null,
): PageEmbedArtifact {
  const questionOffset = parsed.pages
    .filter((candidate) => candidate.pageNumber < page.pageNumber)
    .reduce((total, candidate) => total + candidate.questions.length, 0);
  const cacheKey = createHash("sha256")
    .update(`${contextKey}:${questionOffset}:`)
    .update(JSON.stringify(page))
    .digest("hex");
  const cached = previewPageEmbedCache.get(cacheKey);
  if (cached) {
    previewPageEmbedCache.delete(cacheKey);
    previewPageEmbedCache.set(cacheKey, cached);
    return cached;
  }

  const artifact = buildPageEmbedArtifact(
    parsed,
    page,
    templateSettings,
    urlTypeLookup,
    companionSource,
  );
  previewPageEmbedCache.set(cacheKey, artifact);
  while (previewPageEmbedCache.size > PREVIEW_PAGE_CACHE_LIMIT) {
    const oldestKey = previewPageEmbedCache.keys().next().value as string | undefined;
    if (!oldestKey) {
      break;
    }
    previewPageEmbedCache.delete(oldestKey);
  }
  return artifact;
}

function isMoeMarkerQuestion(question: ParsedQuestion): boolean {
  const type = normalize(question.questionType);
  return (
    /moe\s*marker/iu.test(type) ||
    /(?:כאמד|קמד)\s*["״׳']?\s*ט/u.test(type)
  );
}

function buildMoeMarkerPublicationLesson(parsed: ParsedLesson): ParsedLesson {
  if (!parsed.pages.some((page) => page.questions.some(isMoeMarkerQuestion))) {
    return parsed;
  }

  const pages: ParsedPage[] = [];
  let nextPageNumber = 1;

  for (const sourcePage of parsed.pages) {
    if (!sourcePage.questions.some(isMoeMarkerQuestion)) {
      pages.push({ ...sourcePage, pageNumber: nextPageNumber });
      nextPageNumber += 1;
      continue;
    }

    let regularQuestions: ParsedQuestion[] = [];
    const flushRegularQuestions = (): void => {
      if (regularQuestions.length === 0) {
        return;
      }
      pages.push({
        ...sourcePage,
        pageNumber: nextPageNumber,
        contentBlocks: sourcePage.contentBlocks,
        questions: regularQuestions,
      });
      nextPageNumber += 1;
      regularQuestions = [];
    };

    for (const question of sourcePage.questions) {
      if (!isMoeMarkerQuestion(question)) {
        regularQuestions.push(question);
        continue;
      }

      flushRegularQuestions();
      pages.push({
        ...sourcePage,
        pageNumber: nextPageNumber,
        contentBlocks: [],
        questions: [question],
      });
      nextPageNumber += 1;
    }

    flushRegularQuestions();
  }

  return { ...parsed, pages };
}

export function buildModuleArtifactsFromParsedLesson(
  parsed: ParsedLesson,
  options: BuildModuleArtifactsOptions = {},
  urlTypeLookup: UrlTypeLookup = new Map(),
): LessonModuleArtifacts {
  const previewOnly = options.previewOnly === true;
  const categoryPath = options.categoryPath ?? DEFAULT_CATEGORY_PATH;
  const includeCategoryHeader = options.includeCategoryHeader ?? true;
  const templateSettings = resolveTemplateSettings(options.templateSettings, options.designProfile);
  parsed = applyTemplateComponentKeywords(parsed, templateSettings);
  parsed = normalizeCompanionLessonContent(parsed, options.companionSource);
  if (templateSettings.profile === "toshba") {
    const markerSources: MarkerReadingSource[] = parsed.pages.flatMap((page) =>
      page.questions.filter(isMoeMarkerQuestion).flatMap((question) => {
        const parts = buildMoeMarkerPromptParts(question);
        if (!parts.instructionHtml || !parts.sourceHtml) return [];
        const sourceDom = new JSDOM(parts.sourceHtml);
        const text = sourceDom.window.document.body.textContent?.trim() ?? "";
        sourceDom.window.close();
        if (text.length < 40) return [];
        const isMishna = page.contentBlocks.some((block) =>
          ["pageTitle", "segmentTitle", "sectionTitle"].includes(block.presentation ?? "")
          && /^(?:משנה(?!\s+תורה)|משניות|מסכת|ברכות\s+[א-ת])/u.test(block.text.trim()));
        return [{ pageNumber: page.pageNumber, isMishna,
        block: { kind: "source" as const, presentation: "mishnaSource" as const,
          text, formattedHtml: parts.sourceHtml, mergeBehavior: "separate" as const } }];
      }),
    );
    parsed = withMishnaReadingContext(parsed, markerSources);
  }
  parsed = buildMoeMarkerPublicationLesson(parsed);
  const contentPlacementMode = options.contentPlacementMode ?? "pageDescriptions";
  const questionAdjacentPlan =
    previewOnly
      ? null
      : contentPlacementMode === "questionAdjacent"
      ? buildQuestionAdjacentContentPlan(parsed, templateSettings, urlTypeLookup)
      : contentPlacementMode === "sourcePages"
        ? buildSourcePageContentPlan(parsed, templateSettings, urlTypeLookup)
      : null;
  const quizItems = previewOnly
    ? []
    : buildQuizItems(
        parsed,
        options,
        templateSettings,
        urlTypeLookup,
        questionAdjacentPlan,
      );
  const cacheContextKey = previewOnly
    ? previewPageCacheContextKey(parsed, templateSettings, urlTypeLookup, options.companionSource)
    : null;
  const pageEmbeds = parsed.pages.map((page) =>
    cacheContextKey
      ? buildCachedPreviewPageEmbedArtifact(
          parsed,
          page,
          templateSettings,
          urlTypeLookup,
          cacheContextKey,
          options.companionSource,
        )
      : buildPageEmbedArtifact(
          parsed,
          page,
          templateSettings,
          urlTypeLookup,
          options.companionSource,
        ),
  );
  const rawModuleXml = previewOnly
    ? ""
    : createModuleXml(quizItems, { categoryPath, includeCategoryHeader });

  return {
    moduleXml:
      (templateSettings.profile ?? "literature") === "toshba"
        ? applyToshbaInteractiveQuestionFeedback(rawModuleXml)
        : rawModuleXml,
    pageEmbeds,
    quizItemCount: quizItems.length,
    splitPageEmbeds: previewOnly
      ? []
      : buildCompanionAwareSplitPageEmbeds(
          questionAdjacentPlan,
          pageEmbeds,
          options.companionSource,
        ),
    terminalDescriptions:
      previewOnly
        ? []
        : questionAdjacentPlan?.terminalDescriptions.map((page) => ({ ...page })) ?? [],
  };
}

const TOSHBA_CLOSED_QUESTION_TYPES = new Set([
  "ddmatch",
  "ddwtos",
  "gapfill",
  "matching",
  "multichoice",
  "moemarker",
  "ordering",
  "wordselect",
]);

function directXmlChildren(element: Element, tagName: string): Element[] {
  const children: Element[] = [];
  for (let index = 0; index < element.childNodes.length; index += 1) {
    const child = element.childNodes.item(index);
    if (child?.nodeType === 1 && (child as Element).tagName === tagName) {
      children.push(child as Element);
    }
  }
  return children;
}

function setDirectFeedbackXml(
  documentValue: Document,
  question: Element,
  tagName: "correctfeedback" | "partiallycorrectfeedback" | "incorrectfeedback",
  html: string,
): void {
  let feedback = directXmlChildren(question, tagName)[0];
  if (!feedback) {
    feedback = documentValue.createElement(tagName);
    question.appendChild(feedback);
  }
  feedback.setAttribute("format", "html");
  let textNode = directXmlChildren(feedback, "text")[0];
  if (!textNode) {
    textNode = documentValue.createElement("text");
    feedback.appendChild(textNode);
  }
  textNode.textContent = html;
}

function applyToshbaInteractiveQuestionFeedback(moduleXml: string): string {
  if (!moduleXml.trim()) return moduleXml;
  const documentValue = new DOMParser().parseFromString(moduleXml, "application/xml");
  const questions = Array.from(documentValue.getElementsByTagName("question"));

  for (const question of questions) {
    const questionType = question.getAttribute("type") ?? "";
    if (!TOSHBA_CLOSED_QUESTION_TYPES.has(questionType)) continue;
    const defaultGrade = Number(directXmlChildren(question, "defaultgrade")[0]?.textContent ?? "0");
    if (!(defaultGrade > 0)) continue;

    setDirectFeedbackXml(documentValue, question, "correctfeedback", "<p>תשובתכם נכונה.</p>");
    setDirectFeedbackXml(
      documentValue,
      question,
      "partiallycorrectfeedback",
      "<p>התשובה נכונה חלקית.</p>",
    );
    setDirectFeedbackXml(documentValue, question, "incorrectfeedback", "<p>לא נורא, תצליח יותר בשאלה הבאה.</p>");

    for (const hint of directXmlChildren(question, "hint")) {
      question.removeChild(hint);
    }
    const hint = documentValue.createElement("hint");
    hint.setAttribute("format", "html");
    const hintText = documentValue.createElement("text");
    hintText.textContent = "<p>נסו שוב.</p>";
    hint.appendChild(hintText);
    hint.appendChild(documentValue.createElement("shownumcorrect"));
    hint.appendChild(documentValue.createElement("clearwrong"));
    question.appendChild(hint);
  }

  return new XMLSerializer().serializeToString(documentValue);
}

export async function writeLessonArtifactsToDirectory(
  artifacts: LessonModuleArtifacts,
  outputDir: string,
): Promise<WrittenLessonArtifacts> {
  await fs.mkdir(outputDir, { recursive: true });

  const moduleXmlPath = path.join(outputDir, "module.xml");
  await fs.writeFile(moduleXmlPath, artifacts.moduleXml, "utf8");

  const pageEmbedPaths: string[] = [];
  for (const page of artifacts.pageEmbeds) {
    const targetPath = path.join(outputDir, page.fileName);
    await fs.writeFile(targetPath, page.html, "utf8");
    pageEmbedPaths.push(targetPath);
  }

  const manifestPath = path.join(outputDir, "manifest.json");
  await fs.writeFile(
    manifestPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        quizItemCount: artifacts.quizItemCount,
        moduleXmlPath: path.basename(moduleXmlPath),
        pageEmbeds: artifacts.pageEmbeds.map((page) => ({
          pageNumber: page.pageNumber,
          pageTitle: page.pageTitle,
          fileName: page.fileName,
        })),
      },
      null,
      2,
    ),
    "utf8",
  );

  return {
    outputDir,
    moduleXmlPath,
    pageEmbedPaths,
    manifestPath,
  };
}

function buildQuizItems(
  parsed: ParsedLesson,
  options: BuildModuleArtifactsOptions,
  templateSettings: TemplateSettings,
  urlTypeLookup: UrlTypeLookup,
  questionAdjacentPlan: QuestionAdjacentContentPlan | null = null,
): QuizItem[] {
  const includePageDescriptions =
    questionAdjacentPlan === null && (options.includePageDescriptionQuestions ?? true);
  const quizItems: QuizItem[] = [];
  const sourceQuestionItems: Array<{
    item: QuizItem;
    page: ParsedPage;
    question: ParsedQuestion;
  }> = [];
  const ids = new Set<string>();
  let questionDisplayNumber = 1;

  for (const page of parsed.pages) {
    if (!includePageDescriptions && options.contentPlacementMode === "sourcePages"
      && page.questions.length === 0
      && page.contentBlocks.some(block => block.text.trim() || block.embeddedImages?.length)) {
      // Moodle derives navigable pages from question slots, not content associations.
      // This ungraded description keeps a content-only page reachable. Toshba
      // students also need a visible cue explaining why the question pane is empty.
      const contentPageAnchorHtml = templateSettings.profile === "toshba"
        ? [
            '<div data-word-content-page-anchor="true" dir="rtl" style="font-family:\'Assistant\',Arial,sans-serif;direction:rtl;text-align:right;background:#FCF8F2;border:1px solid #DFC2AA;border-radius:8px;padding:14px 16px;color:#604735;font-size:1.05rem;line-height:1.6;box-sizing:border-box;">',
            '  <strong style="display:block;margin-bottom:4px;color:#7C3D12;">עמוד לימוד</strong>',
            '  <span>קראו את ההסבר המופיע לצד דף הגמרא. בסיום המשיכו לעמוד הבא.</span>',
            '</div>',
          ].join("\n")
        : '<span data-word-content-page-anchor="true" hidden="hidden">תוכן העמוד</span>';
      quizItems.push(createDescriptionQuestion(
        uniqueQuestionId(ids, `page_${page.pageNumber}_content_anchor`),
        `עמוד ${page.pageNumber} | תוכן העמוד`,
        contentPageAnchorHtml,
      ));
    }
    if (includePageDescriptions) {
      const pageContentHtml = renderPageContentBlocksHtmlForModule(
        parsed,
        page,
        page.contentBlocks,
        templateSettings,
        urlTypeLookup,
      );
      if (pageContentHtml) {
        const id = uniqueQuestionId(ids, `page_${page.pageNumber}_content`);
        const pageName = `\u05e2\u05de\u05d5\u05d3 ${page.pageNumber}: ${page.pageTitle ?? DEFAULT_PAGE_TITLE}`;
        quizItems.push(createDescriptionQuestion(id, pageName, pageContentHtml));
      }
    }

    if (questionAdjacentPlan) {
      const descriptions = questionAdjacentPlan.inPageDescriptions.filter(
        (description) =>
          description.sourcePageNumber === page.pageNumber &&
          description.position === "beforeQuestions",
      );
      descriptions.forEach((description, index) => {
        const id = uniqueQuestionId(
          ids,
          `page_${description.pageNumber}_intro_${index + 1}`,
        );
        quizItems.push(createDescriptionQuestion(id, description.name, description.html));
      });
    }

    let localIndex = 1;
    for (const question of page.questions) {
      const id = uniqueQuestionId(
        ids,
        `page_${page.pageNumber}_q_${question.questionNumber}_${localIndex}`,
      );
      localIndex += 1;

      const context: QuestionBuildContext = {
        questionId: id,
        questionName: buildQuestionName(
          questionAdjacentPlan?.questionPageNumberBySourcePage.get(page.pageNumber) ?? page.pageNumber,
          question,
          questionDisplayNumber,
        ),
        pageNumber:
          questionAdjacentPlan?.questionPageNumberBySourcePage.get(page.pageNumber) ??
          page.pageNumber,
        questionDisplayNumber,
      };
      questionDisplayNumber += 1;
      const item = buildQuestionItem(parsed, page, question, context, templateSettings);
      quizItems.push(item);
      sourceQuestionItems.push({ item, page, question });
    }

    if (questionAdjacentPlan) {
      const descriptions = questionAdjacentPlan.inPageDescriptions.filter(
        (description) =>
          description.sourcePageNumber === page.pageNumber &&
          description.position === "afterQuestions",
      );
      descriptions.forEach((description, index) => {
        const id = uniqueQuestionId(
          ids,
          `page_${description.pageNumber}_summary_${index + 1}`,
        );
        quizItems.push(
          createDescriptionQuestion(
            id,
            description.name,
            description.html,
          ),
        );
      });
    }
  }

  if (questionAdjacentPlan) {
    questionAdjacentPlan.terminalDescriptions.forEach((description, index) => {
      const id = uniqueQuestionId(
        ids,
        `page_${description.pageNumber}_terminal_content_${index + 1}`,
      );
      quizItems.push(
        createDescriptionQuestion(
          id,
          `עמוד ${description.pageNumber} | תוכן ${index + 1}`,
          description.html,
        ),
      );
    });
  }

  if ((templateSettings.profile ?? "literature") === "toshba"
    && templateSettings.gradingPolicy !== "equal-all-questions") {
    applyToshbaLessonGrading(sourceQuestionItems);
  } else {
    // Equal grading for all non-description questions.
    const gradableItems = quizItems.filter((item) => item.kind !== "description");
    if (gradableItems.length > 0) {
      // Unit weights also work when Moodle rounds question marks to integers;
      // the worksheet's maximum grade performs the final normalization to 100.
      const perQuestionGrade = templateSettings.gradingPolicy === "equal-all-questions"
        ? 1 : 100 / gradableItems.length;
      for (const item of gradableItems) {
        if ("defaultgrade" in item) {
          item.defaultgrade = perQuestionGrade;
        }
      }
    }
  }

  return quizItems;
}

function buildQuestionAdjacentContentPlan(
  parsed: ParsedLesson,
  templateSettings: TemplateSettings,
  urlTypeLookup: UrlTypeLookup,
): QuestionAdjacentContentPlan {
  const questionPages = parsed.pages.filter((page) => page.questions.length > 0);
  const questionPageNumberBySourcePage = new Map<number, number>();
  const inPageDescriptions: QuestionAdjacentContentPlan["inPageDescriptions"] = [];

  questionPages.forEach((page, index) => {
    questionPageNumberBySourcePage.set(page.pageNumber, index + 1);
  });

  const renderedContentPages = parsed.pages.map((page) => {
    const { contentBlocks, introBlocks, summaryBlocks } = splitQuestionColumnContentBlocks(
      page,
      templateSettings,
    );
    const mappedPageNumber = questionPageNumberBySourcePage.get(page.pageNumber);
    if (mappedPageNumber && introBlocks.length > 0) {
      const html = renderPageContentBlocksHtmlForModule(
        parsed,
        page,
        introBlocks,
        templateSettings,
        urlTypeLookup,
      ).trim();
      if (html) {
        inPageDescriptions.push({
          html,
          name: `עמוד ${mappedPageNumber} | שאלת בגרות`,
          pageNumber: mappedPageNumber,
          position: "beforeQuestions",
          sourcePageNumber: page.pageNumber,
        });
      }
    }
    if (mappedPageNumber && summaryBlocks.length > 0) {
      const html = renderPageContentBlocksHtmlForModule(
        parsed,
        page,
        summaryBlocks,
        templateSettings,
        urlTypeLookup,
      ).trim();
      if (html) {
        inPageDescriptions.push({
          html,
          name: `עמוד ${mappedPageNumber} | סיכום העמוד`,
          pageNumber: mappedPageNumber,
          position: "afterQuestions",
          sourcePageNumber: page.pageNumber,
        });
      }
    }
    return {
      sourcePageNumber: page.pageNumber,
      contentHtml: renderPageContentBlocksHtmlForModule(
        parsed,
        page,
        contentBlocks,
        templateSettings,
        urlTypeLookup,
      ).trim(),
      hasQuestions: page.questions.length > 0,
      acceptsContent:
        page.questions.length > 0 && !page.questions.every(isMoeMarkerQuestion),
    };
  });

  if (questionPages.length === 0) {
    return {
      questionPageNumberBySourcePage,
      inPageDescriptions,
      splitPageEmbeds: renderedContentPages
        .filter((page) => page.contentHtml !== "")
        .map((page, index) => ({
          pageNumber: index + 1,
          sourcePageNumbers: [page.sourcePageNumber],
          contentHtml: page.contentHtml,
        })),
      terminalDescriptions: [],
    };
  }

  const nextQuestionPageNumberByIndex = new Array<number | null>(renderedContentPages.length).fill(null);
  let nextQuestionPageNumber: number | null = null;
  for (let index = renderedContentPages.length - 1; index >= 0; index -= 1) {
    nextQuestionPageNumberByIndex[index] = nextQuestionPageNumber;
    const page = renderedContentPages[index];
    if (page?.acceptsContent) {
      nextQuestionPageNumber =
        questionPageNumberBySourcePage.get(page.sourcePageNumber) ?? nextQuestionPageNumber;
    }
  }

  const splitPageEmbeds: QuestionAdjacentContentPlan["splitPageEmbeds"] = [];
  const terminalDescriptions: QuestionAdjacentContentPlan["terminalDescriptions"] = [];
  let pendingContentPages: Array<{ contentHtml: string; sourcePageNumber: number }> = [];
  let nextTerminalPageNumber = questionPages.length + 1;

  renderedContentPages.forEach((page, index) => {
    const hasContent = page.contentHtml !== "";

    if (hasContent && !page.hasQuestions) {
      if (nextQuestionPageNumberByIndex[index] !== null) {
        pendingContentPages.push({
          sourcePageNumber: page.sourcePageNumber,
          contentHtml: page.contentHtml,
        });
      } else {
        terminalDescriptions.push({
          pageNumber: nextTerminalPageNumber,
          sourcePageNumbers: [page.sourcePageNumber],
          html: page.contentHtml,
        });
        nextTerminalPageNumber += 1;
      }
      return;
    }

    if (!page.hasQuestions) {
      return;
    }

    if (!page.acceptsContent) {
      return;
    }

    const questionPageNumber =
      questionPageNumberBySourcePage.get(page.sourcePageNumber) ?? null;
    if (questionPageNumber === null) {
      pendingContentPages = [];
      return;
    }

    const mergedPages = [...pendingContentPages];
    if (hasContent) {
      mergedPages.push({
        sourcePageNumber: page.sourcePageNumber,
        contentHtml: page.contentHtml,
      });
    }

    if (mergedPages.length > 0) {
      splitPageEmbeds.push({
        pageNumber: questionPageNumber,
        sourcePageNumbers: mergedPages.map((entry) => entry.sourcePageNumber),
        contentHtml: mergedPages.map((entry) => entry.contentHtml).join("\n").trim(),
      });
    }

    pendingContentPages = [];
  });

  return {
    questionPageNumberBySourcePage,
    inPageDescriptions,
    splitPageEmbeds,
    terminalDescriptions,
  };
}

function buildSourcePageContentPlan(
  parsed: ParsedLesson,
  templateSettings: TemplateSettings,
  urlTypeLookup: UrlTypeLookup,
): QuestionAdjacentContentPlan {
  const questionPageNumberBySourcePage = new Map<number, number>();
  const splitPageEmbeds: QuestionAdjacentContentPlan["splitPageEmbeds"] = [];

  parsed.pages.forEach((page) => {
    questionPageNumberBySourcePage.set(page.pageNumber, page.pageNumber);

    const contentHtml = renderPageContentBlocksHtmlForModule(
      parsed,
      page,
      page.contentBlocks,
      templateSettings,
      urlTypeLookup,
    ).trim();

    if (!contentHtml) {
      return;
    }

    splitPageEmbeds.push({
      pageNumber: page.pageNumber,
      sourcePageNumbers: [page.pageNumber],
      contentHtml,
    });
  });

  return {
    questionPageNumberBySourcePage,
    inPageDescriptions: [],
    splitPageEmbeds,
    terminalDescriptions: [],
  };
}

function uniqueQuestionId(existing: Set<string>, candidate: string): string {
  let next = candidate;
  let suffix = 2;

  while (existing.has(next)) {
    next = `${candidate}_${suffix}`;
    suffix += 1;
  }

  existing.add(next);
  return next;
}

function buildQuestionName(
  pageNumber: number,
  question: ParsedQuestion,
  questionDisplayNumber = question.questionNumber,
): string {
  const type = question.questionType ? ` (${question.questionType})` : "";
  return `\u05e2\u05de\u05d5\u05d3 ${pageNumber} | \u05e9\u05d0\u05dc\u05d4 ${questionDisplayNumber}${type}`;
}

type WordExternalActivityType = "choice" | "forum" | "stickynotes" | "wordcloud";

type WordExternalActivityConfig = {
  activityType: WordExternalActivityType;
  buttonColor: string;
  buttonIcon: string;
  buttonText: string;
  label: string;
  noticeText: string;
  templateKey: TemplateQuestionKey;
};

function resolveWordExternalActivityConfig(
  question: ParsedQuestion,
): WordExternalActivityConfig | null {
  const activityKind = question.parsed.activityKind;
  const questionType = normalize(question.questionType);

  if (activityKind === "survey" || /(?:^|\s)\u05e1\u05e7\u05e8(?:\s|$)/u.test(questionType)) {
    return {
      activityType: "choice",
      buttonColor: "#268731",
      buttonIcon: "\ud83d\udcca",
      buttonText: "\u05de\u05e2\u05d1\u05e8 \u05dc\u05e1\u05e7\u05e8",
      label: "\u05e1\u05e7\u05e8",
      noticeText: "\u05d4\u05e1\u05e7\u05e8 \u05d9\u05d9\u05e4\u05ea\u05d7 \u05d1\u05dc\u05e9\u05d5\u05e0\u05d9\u05ea \u05d7\u05d3\u05e9\u05d4. \u05dc\u05d0\u05d7\u05e8 \u05e9\u05de\u05d9\u05e8\u05ea \u05d4\u05d1\u05d7\u05d9\u05e8\u05d4 \u05d9\u05e9 \u05dc\u05d7\u05d6\u05d5\u05e8 \u05dc\u05dc\u05e9\u05d5\u05e0\u05d9\u05ea \u05d6\u05d0\u05ea.",
      templateKey: "survey",
    };
  }
  if (activityKind === "stickyNotes" || /\u05dc\u05d5\u05d7\s*\u05e4\u05ea\u05e7\u05d9\u05dd/u.test(questionType)) {
    return {
      activityType: "stickynotes",
      buttonColor: "#2522C3",
      buttonIcon: "\ud83d\udcc4",
      buttonText: "\u05de\u05e2\u05d1\u05e8 \u05dc\u05dc\u05d5\u05d7 \u05d4\u05e4\u05ea\u05e7\u05d9\u05dd",
      label: "\u05dc\u05d5\u05d7 \u05e4\u05ea\u05e7\u05d9\u05dd",
      noticeText: "\u05dc\u05d5\u05d7 \u05d4\u05e4\u05ea\u05e7\u05d9\u05dd \u05d9\u05d9\u05e4\u05ea\u05d7 \u05d1\u05dc\u05e9\u05d5\u05e0\u05d9\u05ea \u05d7\u05d3\u05e9\u05d4. \u05dc\u05d0\u05d7\u05e8 \u05d4\u05d5\u05e1\u05e4\u05ea \u05d4\u05e4\u05ea\u05e7 \u05d9\u05e9 \u05dc\u05d7\u05d6\u05d5\u05e8 \u05dc\u05dc\u05e9\u05d5\u05e0\u05d9\u05ea \u05d6\u05d0\u05ea.",
      templateKey: "open",
    };
  }
  if (activityKind === "wordCloud" || /\u05e2\u05e0\u05df\s*\u05de\u05d9\u05dc\u05d9\u05dd/u.test(questionType)) {
    return {
      activityType: "wordcloud",
      buttonColor: "#832BAB",
      buttonIcon: "\u2601\ufe0f",
      buttonText: "\u05de\u05e2\u05d1\u05e8 \u05dc\u05e2\u05e0\u05df \u05d4\u05de\u05d9\u05dc\u05d9\u05dd",
      label: "\u05e2\u05e0\u05df \u05de\u05d9\u05dc\u05d9\u05dd",
      noticeText: "\u05e2\u05e0\u05df \u05d4\u05de\u05d9\u05dc\u05d9\u05dd \u05d9\u05d9\u05e4\u05ea\u05d7 \u05d1\u05dc\u05e9\u05d5\u05e0\u05d9\u05ea \u05d7\u05d3\u05e9\u05d4. \u05dc\u05d0\u05d7\u05e8 \u05d4\u05d5\u05e1\u05e4\u05ea \u05d4\u05de\u05d9\u05dc\u05d9\u05dd \u05d9\u05e9 \u05dc\u05d7\u05d6\u05d5\u05e8 \u05dc\u05dc\u05e9\u05d5\u05e0\u05d9\u05ea \u05d6\u05d0\u05ea.",
      templateKey: "open",
    };
  }
  if (activityKind === "forum" || /^\u05e4\u05d5\u05e8\u05d5\u05dd$/u.test(questionType)) {
    return {
      activityType: "forum",
      buttonColor: "#AE641E",
      buttonIcon: "\ud83d\udcac",
      buttonText: "\u05de\u05e2\u05d1\u05e8 \u05dc\u05e4\u05d5\u05e8\u05d5\u05dd",
      label: "\u05e4\u05d5\u05e8\u05d5\u05dd",
      noticeText: "\u05d4\u05e4\u05d5\u05e8\u05d5\u05dd \u05d9\u05d9\u05e4\u05ea\u05d7 \u05d1\u05dc\u05e9\u05d5\u05e0\u05d9\u05ea \u05d7\u05d3\u05e9\u05d4. \u05dc\u05d0\u05d7\u05e8 \u05db\u05ea\u05d9\u05d1\u05ea \u05d4\u05ea\u05e9\u05d5\u05d1\u05d4 \u05d9\u05e9 \u05dc\u05d7\u05d6\u05d5\u05e8 \u05dc\u05dc\u05e9\u05d5\u05e0\u05d9\u05ea \u05d6\u05d0\u05ea.",
      templateKey: "open",
    };
  }

  return null;
}

function buildWordExternalActivityQuestion(
  parsed: ParsedLesson,
  page: ParsedPage,
  question: ParsedQuestion,
  context: QuestionBuildContext,
  templateSettings: TemplateSettings,
  config: WordExternalActivityConfig,
): QuizItem {
  const promptHtml = buildPromptHtml(question, { preserveSemanticBold: true });
  const rendered = renderQuestionTemplateSection(
    parsed,
    page,
    question,
    templateSettings,
    config.templateKey,
    context.questionDisplayNumber,
    promptHtml,
  );
  const visiblePromptHtml = composeRenderedSectionHtml(
    templateSettings.templates.questions[config.templateKey].shellHtml,
    rendered,
  );
  const sourceItemId = `page_${page.pageNumber}_q_${question.questionNumber}`;
  const placeholder = `__WORD_EXTERNAL_ACTIVITY_URL_${createHash("sha256")
    .update(`${sourceItemId}:${config.activityType}:${context.questionName}`)
    .digest("hex")
    .slice(0, 20)}__`;
  const lessonName = normalize(parsed.meta.lessonName) || normalize(page.pageTitle) || "\u05e9\u05d9\u05e2\u05d5\u05e8";
  const workName = normalize(parsed.meta.unitName) || normalize(parsed.meta.cluster);
  const activityName = [
    `${context.questionDisplayNumber}. ${config.label}: ${lessonName}`,
    workName ? `(${workName})` : "",
  ].filter(Boolean).join(" ").slice(0, 120);
  const optionsAttribute = config.activityType === "choice" && (question.parsed.options?.length ?? 0) > 0
    ? ` data-word-external-options="${escapeAttribute(JSON.stringify(question.parsed.options))}"`
    : "";

  const html = [
    `<div dir="rtl" data-word-external-activity="${config.activityType}" data-word-external-kind="${escapeAttribute(question.parsed.activityKind ?? config.activityType)}" data-word-external-label="${escapeAttribute(config.label)}" data-word-external-name="${escapeAttribute(activityName)}" data-word-external-placeholder="${placeholder}" data-word-source-item-id="${escapeAttribute(sourceItemId)}"${optionsAttribute} style="font-family:'Assistant','Segoe UI',Arial,sans-serif;max-width:800px;margin:20px 0 26px auto;direction:rtl;text-align:right;color:#1e293b;">`,
    `  <div data-word-external-prompt="1">${visiblePromptHtml}</div>`,
    `  <div data-word-external-activity-prompt="1" style="display:none !important;">${visiblePromptHtml}</div>`,
    '  <div style="background-color:#f8fafc;border:1px solid #e2e8f0;padding:15px 20px;border-radius:12px;margin:18px 0 22px;box-shadow:0 2px 8px rgba(0,0,0,0.02);">',
    `    <div style="display:flex;align-items:flex-start;gap:10px;"><span style="font-size:1.25rem;">\ud83d\udc48</span><div style="font-size:1.125rem;line-height:1.5;"><strong>\u05e9\u05d9\u05de\u05d5 \u05dc\u05d1:</strong><br>${config.noticeText}</div></div>`,
    "  </div>",
    '  <div style="text-align:right;">',
    `    <a href="${placeholder}" target="_blank" rel="noopener noreferrer" title="${escapeAttribute(config.buttonText)}" style="display:inline-flex;align-items:center;justify-content:center;padding:14px 32px;background-color:${config.buttonColor};color:#ffffff !important;text-decoration:none !important;border-radius:50px;font-size:1.125rem;font-weight:700;box-shadow:0 4px 12px rgba(0,0,0,0.18);cursor:pointer;"><span style="margin-left:12px;font-size:1.25rem;">${config.buttonIcon}</span>${config.buttonText}</a>`,
    "  </div>",
    "</div>",
  ].join("\n");
  if (templateSettings.stylePolicy === "configured-only") {
    const key: TemplateQuestionKey = config.activityType === "choice" ? "survey"
      : config.activityType === "wordcloud" ? "marker" : "open";
    const linkContext = buildQuestionTemplateContext(parsed, page, question, context.questionDisplayNumber, promptHtml);
    linkContext.media = { kind: "link", url: placeholder, displayUrl: placeholder, hostLabel: "",
      title: escapeHtml(config.buttonText), description: config.buttonIcon };
    const link = renderTemplateString(templateSettings.templates.questions[key].linkCardHtml, linkContext);
    const document = new JSDOM(html).window.document;
    const wrapper = document.querySelector("[data-word-external-activity]")!;
    wrapper.removeAttribute("style");
    wrapper.innerHTML = `<div data-word-external-prompt="1">${visiblePromptHtml}</div>`
      + `<div data-word-external-activity-prompt="1" style="display:none !important;">${visiblePromptHtml}</div>${link}`;
    const configuredHtml = wrapper.outerHTML;
    document.defaultView?.close();
    return createDescriptionQuestion(context.questionId, context.questionName, configuredHtml);
  }
  return createDescriptionQuestion(context.questionId, context.questionName, html);
}

function buildQuestionItem(
  parsed: ParsedLesson,
  page: ParsedPage,
  question: ParsedQuestion,
  context: QuestionBuildContext,
  templateSettings: TemplateSettings,
): QuizItem {
  const externalActivity = resolveWordExternalActivityConfig(question);
  if (externalActivity) {
    return buildWordExternalActivityQuestion(
      parsed,
      page,
      question,
      context,
      templateSettings,
      externalActivity,
    );
  }

  const kind = detectQuestionKind(question);

  try {
    if (kind === "choice") {
      const item = buildAmericanQuestion(parsed, page, question, context, templateSettings);
      if (item) {
        return item;
      }
    }

    if (kind === "matching") {
      const item = buildMatchingQuestion(parsed, page, question, context, templateSettings);
      if (item) {
        return item;
      }
    }

    if (kind === "ordering") {
      const item = buildOrderingQuestion(parsed, page, question, context, templateSettings);
      if (item) {
        return item;
      }
    }

    if (kind === "gapfill") {
      const item = buildGapfillQuestion(parsed, page, question, context, templateSettings);
      if (item) {
        return item;
      }
    }

    if (kind === "wordselect") {
      const item = buildWordSelectQuestion(parsed, page, question, context, templateSettings);
      if (item) {
        return item;
      }
    }

    if (kind === "moemarker") {
      return buildMoeMarkerQuestion(parsed, page, question, context, templateSettings);
    }
  } catch {
    // Fall back to essay when specific mapping fails.
  }

  return buildEssayQuestion(parsed, page, question, context, templateSettings);
}

function splitQuestionColumnContentBlocks(
  page: ParsedPage,
  templateSettings: TemplateSettings,
): {
  contentBlocks: ContentBlock[];
  introBlocks: ContentBlock[];
  summaryBlocks: ContentBlock[];
} {
  if ((templateSettings.profile ?? "literature") !== "toshba" || page.questions.length === 0) {
    return { contentBlocks: page.contentBlocks, introBlocks: [], summaryBlocks: [] };
  }

  const introBlocks = page.contentBlocks.filter(
    (block) => block.presentation === "practiceExam",
  );
  const hasPracticeExam = introBlocks.length > 0;
  const summaryBlocks = page.contentBlocks.filter(
    (block) =>
      block.presentation === "pageSummary" ||
      (hasPracticeExam && block.presentation === "summary"),
  );
  if (introBlocks.length === 0 && summaryBlocks.length === 0) {
    return { contentBlocks: page.contentBlocks, introBlocks: [], summaryBlocks: [] };
  }
  const questionColumnSet = new Set([...introBlocks, ...summaryBlocks]);
  return {
    contentBlocks: page.contentBlocks.filter((block) => !questionColumnSet.has(block)),
    introBlocks,
    summaryBlocks,
  };
}

function isToshbaActivityWithoutGrade(question: ParsedQuestion): boolean {
  const type = normalize(question.questionType);
  return question.parsed.activityKind != null
    || /(סקר|פורום|ענן\s*מילים|לוח\s*פתקים)/u.test(type);
}

function isToshbaPracticeExamPage(page: ParsedPage): boolean {
  return page.contentBlocks.some(
    (block) =>
      block.presentation === "practiceExam"
      || /^שאלת\s+בגרות(?:\s+לתרגול)?(?:\s|:|$)/u.test(normalize(block.text)),
  );
}

function applyToshbaLessonGrading(
  entries: Array<{ item: QuizItem; page: ParsedPage; question: ParsedQuestion }>,
): void {
  for (const { item } of entries) {
    if ("defaultgrade" in item) item.defaultgrade = 0;
  }

  const closed = entries.filter(
    ({ item, question }) =>
      item.kind !== "essay"
      && item.kind !== "description"
      && !isToshbaActivityWithoutGrade(question),
  );
  const finalOpen = entries.filter(
    ({ item, page }) => item.kind === "essay" && isToshbaPracticeExamPage(page),
  );
  const closedBudget = finalOpen.length > 0 ? 70 : 100;
  const openBudget = closed.length > 0 ? 30 : 100;

  for (const { item } of closed) {
    if ("defaultgrade" in item) item.defaultgrade = closedBudget / closed.length;
  }
  for (const { item } of finalOpen) {
    if ("defaultgrade" in item) item.defaultgrade = openBudget / finalOpen.length;
  }
}

function normalizeTableCellText(value: string | null | undefined): string {
  return String(value ?? "")
    .replace(/\u00a0/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function inferMatchingPairsFromPromptTable(
  question: ParsedQuestion,
): Array<{ right: string; left: string }> {
  const typeKey = normalize(question.questionType);
  const promptHtml = question.raw.promptHtml?.trim() ?? "";
  const instructionText = normalizeTableCellText(question.questionText);
  if (
    !/מילוי\s*טבלה|טבלת\s*מיון/u.test(typeKey)
    || !/(?:מיינו|סווגו|שייכו).*(?:לפי|מתאים)/u.test(instructionText)
    || !/<table\b/iu.test(promptHtml)
  ) {
    return [];
  }

  const documentValue = new JSDOM(`<body>${promptHtml}</body>`).window.document;
  const pairs: Array<{ right: string; left: string }> = [];
  const seen = new Set<string>();

  for (const table of Array.from(documentValue.querySelectorAll("table"))) {
    const rows = Array.from(table.querySelectorAll("tr"));
    const headers = Array.from(rows[0]?.querySelectorAll(":scope > th, :scope > td") ?? [])
      .map((cell) => normalizeTableCellText(cell.textContent));
    if (headers.filter(Boolean).length < 2) {
      continue;
    }

    for (const row of rows.slice(1)) {
      const cells = Array.from(row.querySelectorAll(":scope > th, :scope > td"));
      cells.forEach((cell, cellIndex) => {
        const item = normalizeTableCellText(cell.textContent);
        const category = headers[cellIndex] ?? "";
        const key = `${item}\u0000${category}`;
        if (!item || !category || seen.has(key)) {
          return;
        }
        seen.add(key);
        pairs.push({ right: item, left: category });
      });
    }
  }

  return pairs.length >= 2 ? pairs : [];
}

function resolveMatchingPairs(question: ParsedQuestion): Array<{ right: string; left: string }> {
  const parsedPairs = question.parsed.pairs ?? [];
  const pairs = parsedPairs.length > 0 ? parsedPairs : inferMatchingPairsFromPromptTable(question);
  const usedAnswers = new Set(
    pairs.map((pair) => normalize(pair.left).replace(/[\s.:：;,!?؟\-–—"'״”“‘’()[\]{}]+/gu, "")),
  );
  const distractors = uniqueNonEmpty(question.parsed.matchingDistractors ?? [])
    .filter((value) => {
      const key = normalize(value).replace(/[\s.:：;,!?؟\-–—"'״”“‘’()[\]{}]+/gu, "");
      return key && !usedAnswers.has(key);
    })
    .map((left) => ({ right: "", left }));

  return [...pairs, ...distractors];
}

function orientMatchingPairsForMoodle(
  pairs: Array<{ right: string; left: string }>,
  isTrueFalse: boolean,
): Array<{ right: string; left: string }> {
  if (
    isTrueFalse
    || pairs.length < 2
    || pairs.some((pair) => !normalize(pair.right) || !normalize(pair.left))
  ) {
    return pairs;
  }

  const promptLengths = pairs.map((pair) => normalizeTableCellText(pair.right).length);
  const answerLengths = pairs.map((pair) => normalizeTableCellText(pair.left).length);
  const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const averagePromptLength = average(promptLengths);
  const averageAnswerLength = average(answerLengths);
  const uniquePrompts = new Set(pairs.map((pair) => normalize(pair.right))).size === pairs.length;

  // Moodle sizes a matching dropdown from its longest answer. Long prose in that
  // dropdown can collapse the prompt column to a few pixels, so keep prose on the
  // page and use the shorter, unique labels as the selectable answers.
  const shouldSwap = uniquePrompts
    && Math.max(...answerLengths) >= 80
    && averageAnswerLength >= averagePromptLength * 2
    && averageAnswerLength - averagePromptLength >= 40;

  return shouldSwap
    ? pairs.map((pair) => ({ right: pair.left, left: pair.right }))
    : pairs;
}

function matchingNeedsConstrainedDropdown(
  pairs: Array<{ right: string; left: string }>,
): boolean {
  return pairs.some((pair) => normalizeTableCellText(pair.left).length >= 55);
}

const CONSTRAINED_MATCHING_LAYOUT_STYLE = [
  '<span data-word-constrained-matching="true" style="display:none;"></span>',
  '<style data-word-constrained-matching-style="true">',
  '.que.match table.answer{width:100% !important;table-layout:fixed !important;}',
  '.que.match table.answer td.text{width:58% !important;min-width:0 !important;overflow-wrap:anywhere !important;word-break:normal !important;}',
  '.que.match table.answer td.control{width:42% !important;min-width:0 !important;}',
  '.que.match table.answer td.control select{display:block !important;width:100% !important;max-width:100% !important;min-width:0 !important;}',
  '</style>',
].join("");

function buildMatchingPromptHtml(question: ParsedQuestion): string {
  const promptHtml = question.raw.promptHtml?.trim() ?? "";
  if (!/<table\b/iu.test(promptHtml) || inferMatchingPairsFromPromptTable(question).length === 0) {
    return buildPromptHtml(question);
  }

  const documentValue = new JSDOM(`<body>${promptHtml}</body>`).window.document;
  documentValue.querySelectorAll("table").forEach((table) => table.remove());
  const textOnlyPromptHtml = documentValue.body.innerHTML.trim();
  return textOnlyPromptHtml
    ? applyDefaultTypographyToBlockHtml(textOnlyPromptHtml)
    : plainTextToParagraphHtml(question.questionText ?? DEFAULT_QUESTION_TEXT);
}

function detectQuestionKind(question: ParsedQuestion): ExportQuestionKind {
  if (isMoeMarkerQuestion(question)) {
    return "moemarker";
  }
  if (resolveMatchingPairs(question).length > 0) {
    return "matching";
  }
  if ((question.parsed.items ?? []).length > 0) {
    return "ordering";
  }
  if ((question.parsed.options ?? []).length > 0) {
    return "choice";
  }
  if ((question.parsed.missingWords ?? []).length > 0) {
    return "gapfill";
  }
  if ((question.parsed.markedWords ?? []).length > 0) {
    return "wordselect";
  }

  const normalizedType = normalize(question.questionType);
  if (/(ענן\s*מילים|לוח\s*פתקים|פורום|h5p|hp5|גרירה\s*לתוך\s*תמונה)/u.test(normalizedType)) {
    return "essay";
  }
  if (/(matching|\u05d4\u05ea\u05d0\u05de\u05d4)/u.test(normalizedType)) {
    return "matching";
  }
  if (/(ordering|\u05e1\u05d9\u05d3\u05d5\u05e8)/u.test(normalizedType)) {
    return "ordering";
  }
  if (/(choice|\u05d0\u05de\u05e8\u05d9\u05e7|\u05d1\u05e8\u05d9\u05e8\u05d4|\u05e1\u05e7\u05e8)/u.test(normalizedType)) {
    return "choice";
  }
  if (/(gapfill|\u05d4\u05e9\u05dc\u05de\u05d4)/u.test(normalizedType)) {
    return "gapfill";
  }
  if (/(wordselect|word select|\u05e1\u05d9\u05de\u05d5\u05df\s*\u05de\u05d9\u05dc\u05d9\u05dd|\u05e1\u05d9\u05de\u05d5\u05df\s*\u05d8\u05e7\u05e1\u05d8)/u.test(normalizedType)) {
    return "wordselect";
  }
  return "essay";
}

function buildAmericanQuestion(
  parsed: ParsedLesson,
  page: ParsedPage,
  question: ParsedQuestion,
  context: QuestionBuildContext,
  templateSettings: TemplateSettings,
): QuizItem | null {
  const isSurvey = /(survey|\u05e1\u05e7\u05e8)/u.test(normalize(question.questionType));
  const { promptHtml, optionHtml, correctOptionIndexes } = extractChoicePromptAndOptions(
    question,
    templateSettings.profile ?? "literature",
    !isSurvey,
  );
  if (optionHtml.length < 2) {
    return null;
  }

  const correct = new Set(isSurvey ? [] : correctOptionIndexes);
  const correctAnswerFraction = correct.size > 0 ? Number((100 / correct.size).toFixed(7)) : 0;
  const rendered = renderQuestionTemplateSection(
    parsed,
    page,
    question,
    templateSettings,
    isSurvey ? "survey" : "american",
    context.questionDisplayNumber,
    promptHtml,
  );

  const answers = optionHtml.map((html, index) => ({
    html,
    previewHtml: html,
    fraction: isSurvey ? 0 : correct.has(index) ? correctAnswerFraction : 0,
  }));

  return createAmericanQuestion(
    context.questionId,
    context.questionName,
    rendered.shellHtml,
    answers,
    {
      single: isSurvey ? true : correct.size <= 1,
      shuffleanswers: isSurvey ? false : true,
      answernumbering: "none",
    },
  );
}

function buildMatchingQuestion(
  parsed: ParsedLesson,
  page: ParsedPage,
  question: ParsedQuestion,
  context: QuestionBuildContext,
  templateSettings: TemplateSettings,
): QuizItem | null {
  const pairs = resolveMatchingPairs(question);
  if (pairs.length === 0) {
    return null;
  }
  const prompts = pairs.filter((pair) => normalize(pair.right));
  const isTrueFalse = prompts.length > 0 && pairs.every(
    (pair) => /^(?:נכון|לא\s*נכון)$/u.test(normalize(pair.left)),
  );
  const singleTrueFalse = isTrueFalse && prompts.length === 1 ? prompts[0] : null;

  const promptHtml = [
    buildMatchingPromptHtml(question),
    singleTrueFalse
      ? `<p>${plainTextToProfileInlineHtml(singleTrueFalse.right, templateSettings.profile ?? "literature")}</p>`
      : "",
  ].filter(Boolean).join("\n");
  const rendered = renderQuestionTemplateSection(
    parsed,
    page,
    question,
    templateSettings,
    "fit",
    context.questionDisplayNumber,
    promptHtml,
  );

  let questionHtml = composeRenderedSectionHtml(templateSettings.templates.questions.fit.shellHtml, rendered);
  // One statement is a binary choice, not a matching question with an invalid single row.
  if (singleTrueFalse) {
    return createAmericanQuestion(
      context.questionId,
      context.questionName,
      questionHtml,
      ["נכון", "לא נכון"].map((answer) => ({
        html: plainTextToProfileInlineHtml(answer, templateSettings.profile ?? "literature"),
        previewHtml: plainTextToProfileInlineHtml(
          answer,
          templateSettings.profile ?? "literature",
        ),
        fraction: normalize(singleTrueFalse.left).replace(/\s+/gu, " ") === answer ? 100 : 0,
      })),
      { single: true, shuffleanswers: false, answernumbering: "none" },
    );
  }
  const answerPairs = orientMatchingPairsForMoodle([...pairs], isTrueFalse);
  if (isTrueFalse) {
    // Both options must be available even when all source statements have the same truth value.
    for (const answer of ["נכון", "לא נכון"]) {
      if (!answerPairs.some(pair => normalize(pair.left).replace(/\s+/gu, " ") === answer)) {
        answerPairs.push({ right: "", left: answer });
      }
    }
  }
  if (!isTrueFalse && matchingNeedsConstrainedDropdown(answerPairs)) {
    questionHtml += CONSTRAINED_MATCHING_LAYOUT_STYLE;
  }
  return createMatchingQuestion(
    false,
    context.questionId,
    context.questionName,
    questionHtml,
    answerPairs.map((pair, index) => ({
      leftHtml: plainTextToProfileInlineHtml(
        isTrueFalse && pair.right
          ? `${hebrewListLabel(index)}. ${pair.right}`
          : pair.right,
        templateSettings.profile ?? "literature",
      ),
      rightHtml: plainTextToProfileInlineHtml(
        pair.left,
        templateSettings.profile ?? "literature",
      ),
    })),
  );
}

function buildOrderingQuestion(
  parsed: ParsedLesson,
  page: ParsedPage,
  question: ParsedQuestion,
  context: QuestionBuildContext,
  templateSettings: TemplateSettings,
): QuizItem | null {
  const items = question.parsed.items ?? [];
  if (items.length < 2) {
    return null;
  }

  const promptHtml = buildPromptHtml(question);
  const rendered = renderQuestionTemplateSection(
    parsed,
    page,
    question,
    templateSettings,
    "fit",
    context.questionDisplayNumber,
    promptHtml,
  );

  return createMatchingQuestion(
    true,
    context.questionId,
    context.questionName,
    composeRenderedSectionHtml(templateSettings.templates.questions.fit.shellHtml, rendered),
    items.map((item, index) => ({
      leftHtml: String(index + 1),
      rightHtml: plainTextToProfileInlineHtml(
        item,
        templateSettings.profile ?? "literature",
      ),
    })),
  );
}

function buildGapfillQuestion(
  parsed: ParsedLesson,
  page: ParsedPage,
  question: ParsedQuestion,
  context: QuestionBuildContext,
  templateSettings: TemplateSettings,
): QuizItem | null {
  const answers = uniqueNonEmpty(question.parsed.missingWords ?? []);
  const distractors = uniqueNonEmpty(question.parsed.missingWordDistractors ?? []);
  if (answers.length === 0) {
    return null;
  }

  const promptParts = buildGapfillPromptParts(question, answers);
  const hasSeparateTask = Boolean(promptParts.instructionHtml && promptParts.taskHtml);
  const rendered = renderQuestionTemplateSection(
    parsed,
    page,
    question,
    templateSettings,
    "fill",
    context.questionDisplayNumber,
    hasSeparateTask
      ? promptParts.instructionHtml
      : buildGapfillIndexedPromptHtml(question, answers),
  );
  const questionHtml = [
    composeRenderedSectionHtml(templateSettings.templates.questions.fill.shellHtml, rendered),
    hasSeparateTask
      ? templateSettings.stylePolicy === "configured-only"
        ? replaceDelimitedAnswersWithIndexedPlaceholders(promptParts.taskHtml, answers)
        : buildGapfillCompletionBoxHtml(promptParts.taskHtml, answers)
      : "",
  ].filter(Boolean).join("\n");

  return createGapfillQuestionFromInlineText(
    context.questionId,
    context.questionName,
    {
      questionHtml,
      dragitems: answers.map((answer, index) => ({
        no: index + 1,
        html: answer,
        group: 1,
      })),
      distractors,
    },
    {
      answerdisplay: "dragdrop",
      fixedgapsize: 1,
      optionsaftertext: 1,
      singleuse: 1,
    },
  );
}

function buildWordSelectQuestion(
  parsed: ParsedLesson,
  page: ParsedPage,
  question: ParsedQuestion,
  context: QuestionBuildContext,
  templateSettings: TemplateSettings,
): QuizItem | null {
  const answers = uniqueNonEmpty([...(question.parsed.missingWords ?? []), ...(question.parsed.markedWords ?? [])]);
  if (answers.length === 0) {
    return null;
  }

  const templateKey: TemplateQuestionKey = (question.parsed.markedWords ?? []).length > 0 ? "marker" : "fill";
  const promptParts = buildWordSelectPromptParts(question, answers);
  const hasSeparateInstruction = Boolean(promptParts.instructionHtml && promptParts.selectableHtml);
  const designProfile = templateSettings.profile ?? "literature";
  const usesConfiguredTemplate = designProfile !== "literature";
  const instructionTemplateKey: TemplateQuestionKey =
    designProfile === "toshba" ? "open" : templateKey;
  const configuredInstruction = hasSeparateInstruction
    ? renderQuestionTemplateSection(
        parsed,
        page,
        question,
        templateSettings,
        instructionTemplateKey,
        context.questionDisplayNumber,
        promptParts.instructionHtml,
      )
    : null;
  const configuredCombined = !hasSeparateInstruction
    ? renderQuestionTemplateSection(
        parsed,
        page,
        question,
        templateSettings,
        templateKey,
        context.questionDisplayNumber,
        promptParts.selectableHtml,
      )
    : null;
  const introductionHtml = usesConfiguredTemplate
    ? configuredInstruction
      ? composeRenderedSectionHtml(
          templateSettings.templates.questions[instructionTemplateKey].shellHtml,
          configuredInstruction,
        )
      : templateSettings.stylePolicy === "configured-only" ? "" : buildWordSelectIntroductionHtml()
    : hasSeparateInstruction
      ? wrapWordSelectPromptForMoodle(
          wrapQuestionPromptWithNumber(context.questionDisplayNumber, promptParts.instructionHtml),
          templateKey === "marker" ? "marker" : "fill",
        )
      : buildWordSelectIntroductionHtml();
  const questionHtml = usesConfiguredTemplate
    ? hasSeparateInstruction
      ? designProfile === "bible"
        ? [
            '<div class="word-bible-wordselect-text" dir="rtl" style="direction:rtl;text-align:right;font-family:Tahoma,Arial,sans-serif;font-size:18px;line-height:1.7;color:#2D3436;background:#ffffff;border-right:4px solid #16818D;border-radius:12px;padding:18px 20px;margin:14px 0;box-sizing:border-box;">',
            removeInlineTypographyStyles(promptParts.selectableHtml),
            "</div>",
          ].join("\n")
        : minimizeWordSelectSelectableHtml(promptParts.selectableHtml)
      : composeRenderedSectionHtml(
          templateSettings.templates.questions[templateKey].shellHtml,
          configuredCombined!,
        )
    : wrapWordSelectPromptForMoodle(
        hasSeparateInstruction
          ? promptParts.selectableHtml
          : wrapQuestionPromptWithNumber(context.questionDisplayNumber, promptParts.selectableHtml),
        templateKey === "marker" ? "marker" : "fill",
      );

  return createWordSelectQuestion(
    context.questionId,
    context.questionName,
    questionHtml,
    introductionHtml,
    {
      answers,
      delimitchars: "[]",
      skipValidation: true,
    },
  );
}

function buildMoeMarkerQuestion(
  parsed: ParsedLesson,
  page: ParsedPage,
  question: ParsedQuestion,
  context: QuestionBuildContext,
  templateSettings: TemplateSettings,
): QuizItem {
  const promptParts = buildMoeMarkerPromptParts(question);
  const hasSeparateSource = Boolean(promptParts.instructionHtml && promptParts.sourceHtml);
  const promptHtml = hasSeparateSource
    ? buildSeparatedMoeMarkerHtml(
        parsed,
        page,
        question,
        context,
        templateSettings,
        promptParts,
      )
    : composeRenderedSectionHtml(
        templateSettings.templates.questions.marker.shellHtml,
        renderQuestionTemplateSection(
          parsed,
          page,
          question,
          templateSettings,
          "marker",
          context.questionDisplayNumber,
          promptParts.sourceHtml,
        ),
      );

  return createMoeMarkerQuestion(
    context.questionId,
    context.questionName,
    promptHtml,
  );
}

function buildSeparatedMoeMarkerHtml(
  parsed: ParsedLesson,
  page: ParsedPage,
  question: ParsedQuestion,
  context: QuestionBuildContext,
  templateSettings: TemplateSettings,
  promptParts: { instructionHtml: string; sourceHtml: string },
): string {
  const instructionTemplateKey: TemplateQuestionKey = "open";
  const instruction = renderQuestionTemplateSection(
    parsed,
    page,
    question,
    templateSettings,
    instructionTemplateKey,
    context.questionDisplayNumber,
    promptParts.instructionHtml,
    true,
    false,
  );
  const source = renderQuestionTemplateSection(
    parsed,
    page,
    question,
    templateSettings,
    "marker",
    context.questionDisplayNumber,
    promptParts.sourceHtml,
    false,
  );
  const instructionStyle = templateSettings.profile === "toshba" && templateSettings.stylePolicy !== "configured-only"
    ? "direction:rtl;text-align:right;width:100%;max-width:700px;margin:0 auto 22px;padding:18px 22px;background-color:#FBF4EE;border-right:4px solid #B26224;border-radius:10px;box-sizing:border-box;"
    : "direction:rtl;text-align:right;width:100%;margin:0 0 22px;box-sizing:border-box;";

  return [
    '<div class="word-moemarker-separated" dir="rtl" style="direction:rtl;text-align:right;width:100%;box-sizing:border-box;">',
    `  <div class="word-moemarker-instruction" style="${instructionStyle}">`,
    composeRenderedSectionHtml(
      templateSettings.templates.questions[instructionTemplateKey].shellHtml,
      instruction,
    ),
    "  </div>",
    '  <div class="word-moemarker-source" dir="rtl" style="direction:rtl;text-align:right;width:100%;box-sizing:border-box;">',
    composeRenderedSectionHtml(
      templateSettings.templates.questions.marker.shellHtml,
      source,
    ),
    "  </div>",
    "</div>",
  ].join("\n");
}

const MOE_MARKER_CONTENT_LABEL_PATTERN = /^(?:תוכן|מקור)\s*:?\s*$/u;
const MOE_MARKER_INSTRUCTION_PATTERN = /(?:הנחיה|קראו|עיינו|סמנו|לסמן|הדגישו|צבעו|בצבע|מצאו|אתרו)/u;

function buildMoeMarkerPromptParts(
  question: ParsedQuestion,
): { instructionHtml: string; sourceHtml: string } {
  const paragraphs = question.raw.paragraphs ?? [];
  if (paragraphs.length < 2) {
    return {
      instructionHtml: "",
      sourceHtml: buildCompleteMoeMarkerPromptHtml(question),
    };
  }

  const explicitBoundaryIndex = paragraphs.findIndex((paragraph) =>
    MOE_MARKER_CONTENT_LABEL_PATTERN.test(String(paragraph.text ?? "").trim()),
  );
  const inferredBoundaryIndex = paragraphs.reduce(
    (lastIndex, paragraph, index) =>
      MOE_MARKER_INSTRUCTION_PATTERN.test(String(paragraph.text ?? ""))
        ? index + 1
        : lastIndex,
    -1,
  );
  const sourceStartIndex = explicitBoundaryIndex >= 0
    ? explicitBoundaryIndex + 1
    : inferredBoundaryIndex;
  const instructionEndIndex = explicitBoundaryIndex >= 0
    ? explicitBoundaryIndex
    : inferredBoundaryIndex;

  if (sourceStartIndex <= 0 || sourceStartIndex >= paragraphs.length) {
    return {
      instructionHtml: "",
      sourceHtml: buildCompleteMoeMarkerPromptHtml(question),
    };
  }

  const instructionParagraphs = paragraphs
    .slice(0, instructionEndIndex)
    .filter((paragraph) => String(paragraph.text ?? "").trim());
  const sourceParagraphs = paragraphs
    .slice(sourceStartIndex)
    .filter((paragraph) => String(paragraph.text ?? "").trim());
  if (instructionParagraphs.length === 0 || sourceParagraphs.length === 0) {
    return {
      instructionHtml: "",
      sourceHtml: buildCompleteMoeMarkerPromptHtml(question),
    };
  }

  return {
    instructionHtml: renderParagraphGroupHtml(instructionParagraphs, {
      preserveLists: true,
      stripAnswerMarkerStyles: true,
      preserveSemanticBold: true,
    }),
    sourceHtml: renderParagraphGroupHtml(sourceParagraphs, {
      preserveLists: false,
      stripAnswerMarkerStyles: true,
      preserveSemanticBold: true,
    }),
  };
}

function buildCompleteMoeMarkerPromptHtml(question: ParsedQuestion): string {
  const promptHtml = question.raw.promptHtml?.trim() ?? "";
  const paragraphs = question.raw.paragraphs ?? [];
  if (paragraphs.length === 0) {
    return buildPromptHtml(question, { preserveSemanticBold: true });
  }

  const paragraphHtml = applyDefaultTypographyToBlockHtml(
    renderParagraphGroupHtml(paragraphs, {
      preserveLists: false,
      stripAnswerMarkerStyles: true,
      preserveSemanticBold: true,
    }),
  );
  if (!promptHtml) {
    return paragraphHtml;
  }

  const promptText = normalizeWhitespaceForPreview(
    new JSDOM(`<body>${promptHtml}</body>`).window.document.body.textContent ?? "",
  );
  const paragraphText = normalizeWhitespaceForPreview(
    new JSDOM(`<body>${paragraphHtml}</body>`).window.document.body.textContent ?? "",
  );

  // Some legacy tables store only the first visual block in promptHtml while
  // raw.paragraphs contains the complete instruction and selectable source.
  return paragraphText.length > promptText.length + 20
    ? paragraphHtml
    : applyDefaultTypographyToBlockHtml(promptHtml);
}

const WORD_BANK_LABEL_PATTERN = /מחסן(?:\s+ה?מיל(?:ה|ים))?\s*:/u;

function isWordBankParagraph(text: string): boolean {
  return new RegExp(`^${WORD_BANK_LABEL_PATTERN.source}`, "u").test(String(text ?? "").trim());
}

function trimParagraphWordBank(paragraph: ParsedRawParagraph): ParsedRawParagraph | null {
  const sourceText = String(paragraph.text ?? "");
  const wordBankMatch = WORD_BANK_LABEL_PATTERN.exec(sourceText);
  if (!wordBankMatch) {
    return paragraph;
  }

  const text = sourceText.slice(0, wordBankMatch.index).trimEnd();
  if (!text) {
    return null;
  }

  let remainingLength = text.length;
  const runs = paragraph.runs.flatMap((run) => {
    if (remainingLength <= 0) {
      return [];
    }
    const retainedText = String(run.text ?? "").slice(0, remainingLength);
    remainingLength -= retainedText.length;
    return retainedText ? [{ ...run, text: retainedText }] : [];
  });

  return { ...paragraph, text, runs };
}

function stripWordBankText(text: string | null | undefined): string {
  const sourceText = String(text ?? "");
  const wordBankMatch = WORD_BANK_LABEL_PATTERN.exec(sourceText);
  return (wordBankMatch ? sourceText.slice(0, wordBankMatch.index) : sourceText).trim();
}

function buildWordSelectPromptHtml(question: ParsedQuestion, answers: string[]): string {
  return buildWordSelectPromptHtmlFromParagraphs(question.raw.paragraphs ?? [], question.questionText, answers);
}

function buildWordSelectPromptHtmlFromParagraphs(
  paragraphs: ParsedRawParagraph[],
  fallbackText: string | null | undefined,
  answers: string[],
): string {
  if (paragraphs.length === 0) {
    const baseText = fallbackText?.trim() || DEFAULT_QUESTION_TEXT;
    return plainTextToParagraphHtml(markWordsWithDelimiters(baseText, answers));
  }

  return renderWordSelectParagraphGroupHtml(paragraphs, answers);
}

function buildWordSelectPromptParts(
  question: ParsedQuestion,
  answers: string[],
): { instructionHtml: string; selectableHtml: string } {
  const tablePromptParts = buildWordSelectTablePromptParts(question.raw.promptHtml, answers);
  if (tablePromptParts) {
    return tablePromptParts;
  }

  const paragraphs = question.raw.paragraphs ?? [];
  const firstSelectableIndex = paragraphs.findIndex((paragraph) =>
    wordSelectParagraphContainsAnswer(paragraph, answers),
  );

  if (firstSelectableIndex <= 0) {
    return {
      instructionHtml: "",
      selectableHtml: buildWordSelectPromptHtmlFromParagraphs(paragraphs, question.questionText, answers),
    };
  }

  const instructionParagraphs = paragraphs.slice(0, firstSelectableIndex);
  const selectableParagraphs = paragraphs.slice(firstSelectableIndex);

  return {
    instructionHtml: renderParagraphGroupHtml(instructionParagraphs, {
      preserveLists: true,
      stripAnswerMarkerStyles: true,
    }),
    selectableHtml: buildWordSelectPromptHtmlFromParagraphs(selectableParagraphs, question.questionText, answers),
  };
}

function buildWordSelectTablePromptParts(
  promptHtmlValue: string | null | undefined,
  answers: string[],
): { instructionHtml: string; selectableHtml: string } | null {
  const promptHtmlValueNormalized = String(promptHtmlValue ?? "").trim();
  if (!/<table\b/iu.test(promptHtmlValueNormalized)) {
    return null;
  }

  const documentValue = new JSDOM(`<body>${promptHtmlValueNormalized}</body>`).window.document;
  const table = documentValue.body.querySelector("table");
  if (!table) {
    return null;
  }

  const bodyChildren = Array.from(documentValue.body.children);
  const tableContainerIndex = bodyChildren.findIndex(
    (element) => element === table || element.contains(table),
  );
  const instructionElements = tableContainerIndex >= 0
    ? bodyChildren.slice(0, tableContainerIndex)
    : [];
  const trailingElements = tableContainerIndex >= 0
    ? bodyChildren.slice(tableContainerIndex + 1)
    : [];

  const rows = Array.from(table.querySelectorAll("tr"));
  const rowCells = rows.map((row) =>
    Array.from(row.children)
      .filter((cell) => /^(?:TD|TH)$/u.test(cell.tagName))
      .map((cell) => normalizeWordSelectElementText(cell)),
  ).filter((cells) => cells.some(Boolean));
  if (rowCells.length === 0) {
    return null;
  }

  const firstRow = rows[0];
  const hasHeaderRow = Boolean(firstRow?.querySelector("th")) && rowCells.length > 1;
  const headers = hasHeaderRow ? rowCells[0] : [];
  const dataRows = hasHeaderRow ? rowCells.slice(1) : rowCells;
  const selectableLines = dataRows
    .map((cells) => cells
      .map((cell, index) => {
        if (!cell) {
          return "";
        }
        const label = headers[index]?.trim();
        return label ? `${label}: ${cell}` : cell;
      })
      .filter(Boolean)
      .join(" — "))
    .filter(Boolean);
  selectableLines.push(
    ...trailingElements
      .map((element) => normalizeWordSelectElementText(element))
      .filter(Boolean),
  );
  if (selectableLines.length === 0) {
    return null;
  }

  return {
    instructionHtml: removeSourceAuthoringStyles(
      instructionElements.map((element) => element.outerHTML).join("\n"),
    ),
    selectableHtml: selectableLines
      .map((line) => `<p>${escapeHtml(markWordsWithDelimiters(line, answers))}</p>`)
      .join("\n"),
  };
}

function normalizeWordSelectElementText(element: Element): string {
  const clone = element.cloneNode(true) as Element;
  clone.querySelectorAll("br").forEach((lineBreak) => lineBreak.replaceWith("\n"));
  return String(clone.textContent ?? "")
    .replace(/\u00a0/gu, " ")
    .replace(/[\t ]+/gu, " ")
    .replace(/\s*\n\s*/gu, "\n")
    .trim();
}

function minimizeWordSelectSelectableHtml(html: string): string {
  const documentValue = new JSDOM(`<body>${String(html ?? "")}</body>`).window.document;
  const preferredBlocks = Array.from(documentValue.body.querySelectorAll("p, li"));
  const sourceBlocks = preferredBlocks.length > 0
    ? preferredBlocks
    : Array.from(documentValue.body.children);
  const lines = sourceBlocks
    .flatMap((element) => normalizeWordSelectElementText(element).split("\n"))
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    const fallback = normalizeWordSelectElementText(documentValue.body);
    if (fallback) {
      lines.push(fallback);
    }
  }
  return lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("\n");
}

function buildGapfillIndexedPromptHtml(question: ParsedQuestion, answers: string[]): string {
  if (/\[\[\d+\]\]/u.test(question.raw.promptHtml ?? "")) {
    return question.raw.promptHtml!;
  }
  const paragraphs = (question.raw.paragraphs ?? [])
    .map(trimParagraphWordBank)
    .filter((paragraph): paragraph is ParsedRawParagraph => paragraph !== null);
  const markedHtml =
    paragraphs.length > 0
      ? renderWordSelectParagraphGroupHtml(paragraphs, answers, {
          allowEmbeddedMatches: true,
        })
      : plainTextToParagraphHtml(
          markWordsWithDelimiters(
            stripWordBankText(question.questionText) || DEFAULT_QUESTION_TEXT,
            answers,
          ),
        );

  const indexedMarkedHtml = replaceDelimitedAnswersWithIndexedPlaceholders(markedHtml, answers);
  if (/\[\[\d+\]\]/u.test(indexedMarkedHtml)) {
    return indexedMarkedHtml;
  }

  const blankMatches = [...indexedMarkedHtml.matchAll(/_{2,}/gu)];
  if (blankMatches.length !== answers.length) {
    return indexedMarkedHtml;
  }

  let answerIndex = 0;
  return indexedMarkedHtml.replace(/_{2,}/gu, () => `[[${++answerIndex}]]`);
}

function buildGapfillPromptParts(
  question: ParsedQuestion,
  answers: string[],
): { instructionHtml: string; taskHtml: string } {
  if (/\[\[\d+\]\]/u.test(question.raw.promptHtml ?? "")) {
    const documentValue = new JSDOM(`<body>${question.raw.promptHtml}</body>`).window.document;
    const blocks = Array.from(documentValue.body.children);
    const firstTaskIndex = blocks.findIndex(block => /\[\[\d+\]\]/u.test(block.textContent ?? ""));
    return firstTaskIndex > 0
      ? {
          instructionHtml: blocks.slice(0, firstTaskIndex).map(block => block.outerHTML).join("\n"),
          taskHtml: blocks.slice(firstTaskIndex).map(block => block.outerHTML).join("\n"),
        }
      : { instructionHtml: "", taskHtml: "" };
  }
  const paragraphs = (question.raw.paragraphs ?? [])
    .map(trimParagraphWordBank)
    .filter((paragraph): paragraph is ParsedRawParagraph => paragraph !== null);
  const firstTaskIndex = paragraphs.findIndex((paragraph) =>
    wordSelectParagraphContainsAnswer(paragraph, answers, true),
  );
  if (firstTaskIndex <= 0) {
    return { instructionHtml: "", taskHtml: "" };
  }

  return {
    instructionHtml: renderParagraphGroupHtml(paragraphs.slice(0, firstTaskIndex), {
      preserveLists: true,
      stripAnswerMarkerStyles: true,
    }),
    taskHtml: renderWordSelectParagraphGroupHtml(
      paragraphs.slice(firstTaskIndex),
      answers,
      { allowEmbeddedMatches: true },
    ),
  };
}

function buildGapfillCompletionBoxHtml(taskHtml: string, answers: string[]): string {
  const indexedHtml = replaceDelimitedAnswersWithIndexedPlaceholders(taskHtml, answers);
  const documentValue = new JSDOM(`<body>${removeInlineTypographyStyles(indexedHtml)}</body>`).window.document;
  const blocks = Array.from(documentValue.body.children);
  const contentHtml = blocks.length > 0
    ? blocks.map((block, index) => [
        `<div style="font-size:19px;color:#1e3a8a;margin:0;line-height:1.8;font-weight:400;">${block.outerHTML}</div>`,
        index < blocks.length - 1
          ? '<div style="width:60px;border-top:1px solid #b8d4e5;margin:20px 0;"></div>'
          : "",
      ].join("\n")).join("\n")
    : indexedHtml;

  return [
    '<div class="word-gapfill-completion-box" dir="rtl" style="font-family:\'Assistant\',sans-serif;width:100%;margin:20px 0;text-align:right;box-sizing:border-box;">',
    '<div style="background-color:transparent;border:2px solid #b8d4e5;border-radius:20px;padding:30px;width:100%;box-sizing:border-box;position:relative;">',
    contentHtml,
    "</div>",
    "</div>",
  ].join("\n");
}

function replaceDelimitedAnswersWithIndexedPlaceholders(html: string, answers: string[]): string {
  let nextHtml = html;

  answers.forEach((answer, index) => {
    const placeholder = `[[${index + 1}]]`;
    const tokens = Array.from(new Set([
      `[${escapeHtml(answer)}]`,
      `[${escapeHtmlText(answer)}]`,
    ]));
    for (const token of tokens) {
      if (nextHtml.includes(token)) {
        nextHtml = nextHtml.split(token).join(placeholder);
      }
    }
  });

  return nextHtml;
}

function buildEssayQuestion(
  parsed: ParsedLesson,
  page: ParsedPage,
  question: ParsedQuestion,
  context: QuestionBuildContext,
  templateSettings: TemplateSettings,
): QuizItem {
  const isToshba = (templateSettings.profile ?? "literature") === "toshba";
  const isAudioRecording = /הקלטה|audio\s*record|recording/iu.test(
    normalize(question.questionType),
  );
  const isFileSubmission = isAudioRecording || /צירוף\s+קובץ/u.test(normalize(question.questionType));
  const basePromptHtml = buildPromptHtml(question, { preserveSemanticBold: true });
  const promptHtml = isToshba && templateSettings.stylePolicy !== "configured-only"
    ? styleToshbaQuestionSourceQuotes(basePromptHtml)
    : basePromptHtml;
  const plainResponseTemplate = buildResponseTemplateText(question);
  const tableResponseTemplate = buildTableResponseTemplate(question.raw.responseTemplateHtml)
    || (isToshba && !isAudioRecording ? buildLabeledResponseTable(plainResponseTemplate) : "");
  const responseTemplateText = applyTemplateTableStyles(tableResponseTemplate || plainResponseTemplate, templateSettings);
  const teacherAnswerHtml = buildTeacherAnswerHtml(
    question,
    templateSettings.profile ?? "literature",
  );
  const rendered = renderQuestionTemplateSection(
    parsed,
    page,
    question,
    templateSettings,
    "open",
    context.questionDisplayNumber,
    promptHtml,
  );
  return createEssayQuestion(
    context.questionId,
    context.questionName,
    composeRenderedSectionHtml(templateSettings.templates.questions.open.shellHtml, rendered),
    {
      responseformat: isFileSubmission ? "editorfilepicker" : tableResponseTemplate ? "editor" : "plain",
      ...(isFileSubmission
        ? {
            responserequired: false,
            attachments: 1,
            attachmentsrequired: 1,
            filetypeslist: isAudioRecording ? ".mp3,.m4a,.wav,.ogg,.webm" : "",
          }
        : {}),
      ...(isToshba
        ? {
            enableautograde: 0 as const,
            correctfeedback: "",
            partiallycorrectfeedback: "",
            incorrectfeedback: "",
            showtextstats: 0 as const,
            minwordlimit: 0,
            maxwordlimit: 0,
          }
        : {}),
      ...(responseTemplateText ? { responsetemplate: responseTemplateText } : {}),
      ...(teacherAnswerHtml ? { graderinfo: teacherAnswerHtml } : {}),
    },
  );
}

function styleToshbaQuestionSourceQuotes(html: string): string {
  const documentValue = new JSDOM(`<body>${html}</body>`).window.document;
  for (const paragraph of Array.from(documentValue.body.querySelectorAll("p"))) {
    const text = normalizeWhitespaceForPreview(paragraph.textContent ?? "");
    const hasQuotedSource = /^["“״]/u.test(text) && /["”״][.)]?$/u.test(text);
    if (!hasQuotedSource || !paragraph.querySelector("strong, b, [style*='font-weight:700']")) {
      continue;
    }
    paragraph.setAttribute(
      "style",
      "margin:18px 0;padding:18px 22px;background-color:#FBF4EE;border-top:3px solid #B26224;color:#2D3436;font-family:'Assistant','Segoe UI',Arial,sans-serif;font-size:1.125rem;line-height:1.7;box-sizing:border-box;",
    );
  }
  return documentValue.body.innerHTML.trim();
}

function hebrewListLabel(index: number): string {
  const letters = ["א", "ב", "ג", "ד", "ה", "ו", "ז", "ח", "ט", "י", "יא", "יב"];
  return letters[index] ?? String(index + 1);
}

function buildPromptHtml(
  question: ParsedQuestion,
  options: { preserveSemanticBold?: boolean } = {},
): string {
  if (question.raw.promptHtml?.trim()) {
    return applyDefaultTypographyToBlockHtml(question.raw.promptHtml);
  }

  const paragraphs = question.raw.paragraphs ?? [];
  if (paragraphs.length > 0) {
    return applyDefaultTypographyToBlockHtml(
      renderParagraphGroupHtml(paragraphs, {
        preserveLists: false,
        stripAnswerMarkerStyles: true,
        preserveSemanticBold: options.preserveSemanticBold === true,
      }),
    );
  }

  const text = question.questionText?.trim() ? question.questionText : DEFAULT_QUESTION_TEXT;
  return plainTextToParagraphHtml(text);
}

function buildTableResponseTemplate(html: string | null | undefined): string {
  if (!html?.trim()) return "";
  const doc = new JSDOM(`<body>${applyDefaultTypographyToBlockHtml(html)}</body>`).window.document;
  const tables = Array.from(doc.body.querySelectorAll("table"));
  if (!tables.length) return "";
  // Keep the author's row labels, empty cells and spans editable in Moodle's rich-text editor.
  for (const table of tables) {
    table.setAttribute("dir", "rtl");
    table.setAttribute("style", "width:100%;border-collapse:collapse;table-layout:fixed;margin:1rem 0;text-align:right;");
    for (const cell of Array.from(table.querySelectorAll("td,th"))) {
      cell.setAttribute("style", `${DEFAULT_INLINE_TYPOGRAPHY_STYLE}border:1px solid #94a3b8;padding:0.75rem;vertical-align:top;overflow-wrap:anywhere;`);
      if (!cell.textContent?.trim() && !cell.querySelector("img")) cell.innerHTML = "<p><br></p>";
    }
  }
  return doc.body.innerHTML;
}

function buildLabeledResponseTable(text: string): string {
  const labels = text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  if (!labels.length) return "";
  const doc = new JSDOM("<body><table><colgroup><col style='width:35%'><col style='width:65%'></colgroup><tbody></tbody></table></body>").window.document;
  const body = doc.querySelector("tbody")!;
  const numberedBlanks = labels.every(label => /^(?:[•●▪]|\d+)[.:]?$/u.test(label));
  for (const [index, label] of labels.entries()) {
    const row = doc.createElement("tr");
    const heading = doc.createElement("th");
    // A heading followed by lettered blanks is a section title, not an extra answer field.
    const isSection = /[:：]$/u.test(label) && /^[א-ת][.)]$/u.test(labels[index + 1] ?? "");
    heading.textContent = numberedBlanks ? `${index + 1}.` : label;
    heading.setAttribute("scope", isSection ? "colgroup" : "row");
    if (isSection) heading.setAttribute("colspan", "2");
    row.append(heading);
    if (!isSection) {
      const answer = doc.createElement("td");
      answer.innerHTML = "<p><br></p>";
      row.append(answer);
    }
    body.append(row);
  }
  return buildTableResponseTemplate(doc.body.innerHTML);
}

function buildResponseTemplateText(question: ParsedQuestion): string {
  const responseHtml = question.raw.responseTemplateHtml?.trim();
  if (!responseHtml) {
    return "";
  }

  const documentValue = new JSDOM(`<body>${responseHtml}</body>`).window.document;
  const blockTags = new Set([
    "address",
    "article",
    "aside",
    "blockquote",
    "div",
    "figcaption",
    "figure",
    "footer",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "main",
    "p",
    "section",
  ]);

  const normalizeCellText = (value: string): string =>
    value
      .replace(/\u00a0/gu, " ")
      .replace(/\s+/gu, " ")
      .trim();

  const renderTable = (table: Element): string => {
    const rows = Array.from(table.querySelectorAll("tr")).filter(
      (row) => row.closest("table") === table,
    );
    const values = rows.map((row) =>
      Array.from(row.children)
        .filter((cell) => /^(?:td|th)$/iu.test(cell.tagName))
        .map((cell) => normalizeCellText(cell.textContent ?? "")),
    );
    if (values.length === 0) {
      return "";
    }

    const firstRowHasHeaders = Array.from(rows[0]?.children ?? []).some(
      (cell) => cell.tagName.toLowerCase() === "th",
    );
    const inferredHeaders =
      values.length > 1 &&
      values[0].every(Boolean) &&
      values.slice(1).some((row) => row.some((value) => !value));
    const hasHeaders = firstRowHasHeaders || inferredHeaders;
    const headers = hasHeaders ? values[0] : [];
    const dataRows = hasHeaders ? values.slice(1) : values;

    if (dataRows.length === 0) {
      return headers.map((header) => `${header}:`).join("\n");
    }

    return dataRows
      .flatMap((row, rowIndex) => [
        ...(dataRows.length > 1 ? [`שורה ${rowIndex + 1}:`] : []),
        ...row.map((value, cellIndex) => {
          const label = headers[cellIndex] || `עמודה ${cellIndex + 1}`;
          return value ? `${label}: ${value}` : `${label}:`;
        }),
      ])
      .join("\n");
  };

  const renderNode = (node: Node): string => {
    if (node.nodeType === 3) {
      return node.textContent ?? "";
    }
    if (node.nodeType !== 1) {
      return "";
    }

    const tagName = node.nodeName.toLowerCase();
    if (tagName === "br") {
      return "\n";
    }
    if (tagName === "table") {
      return `${renderTable(node as Element)}\n`;
    }

    const childText = Array.from(node.childNodes).map(renderNode).join("");
    if (tagName === "li") {
      return `• ${childText.trim()}\n`;
    }
    return blockTags.has(tagName) ? `${childText}\n` : childText;
  };

  const plainText = renderNode(documentValue.body)
    .replace(/\u00a0/gu, " ")
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    .map((line) =>
      line
        .replace(/[ ]+/gu, " ")
        .replace(/\t+/gu, "\t")
        .replace(/[ \t]+$/gu, "")
        .trimStart(),
    )
    .join("\n")
    .replace(/\n{2,}/gu, "\n")
    .trim();

  return plainText
    .split("\n")
    .flatMap((line) => {
      if (!/_{2,}/u.test(line)) {
        return [line];
      }

      return line
        .split(/_{2,}/u)
        .map((part) => part.trim())
        .filter((part) => part && !/^[.,;:!?\u2026]+$/u.test(part))
        .map((part) => {
          if (/^[\u05d0-\u05ea][.)]$/u.test(part) || /[:：!?]$/u.test(part)) {
            return part;
          }
          const label = part
            .replace(/\s+ש$/u, "")
            .replace(/[.,;\u2026]+$/u, "")
            .trim();
          return label ? `${label}:` : "";
        })
        .filter(Boolean);
    })
    .join("\n")
    .replace(/\n{2,}/gu, "\n")
    .trim();
}

function buildTeacherAnswerHtml(
  question: ParsedQuestion,
  designProfile: TemplateDesignProfile = "literature",
): string {
  if (!question.raw.teacherAnswerHtml?.trim()) {
    return "";
  }

  const answerHtml = applyDefaultTypographyToBlockHtml(question.raw.teacherAnswerHtml);
  return designProfile !== "literature"
    ? removeInlineTypographyStyles(answerHtml)
    : answerHtml;
}

function extractChoicePromptAndOptions(
  question: ParsedQuestion,
  designProfile: TemplateDesignProfile = "literature",
  appendMultiSelectInstruction = true,
): { promptHtml: string; optionHtml: string[]; correctOptionIndexes: number[] } {
  const rawParagraphs = question.raw.paragraphs ?? [];
  const plainOptions = question.parsed.options ?? [];
  const optionMetadata = question.raw.optionMetadata ?? [];
  const firstExplicitOptionIndex = optionMetadata.findIndex((entry) => entry.marker != null);
  const optionOffset =
    firstExplicitOptionIndex > 0 && plainOptions.length - firstExplicitOptionIndex >= 2
      ? firstExplicitOptionIndex
      : 0;
  const retainedOptions = plainOptions.slice(optionOffset);
  const correctOptionIndexes = (question.parsed.correctOptionIndexes ?? [])
    .filter((index) => index >= optionOffset)
    .map((index) => index - optionOffset)
    .filter((index) => index >= 0 && index < retainedOptions.length);
  const optionHtml = retainedOptions.map((value) =>
    plainTextToProfileInlineHtml(value, designProfile),
  );
  const firstOptionParagraphIndex = rawParagraphs.findIndex((paragraph) =>
    /(?:^|\s)[א-תA-Za-z0-9]{1,3}[.)]\s+/u.test(paragraph.text),
  );
  const promptParagraphs = firstOptionParagraphIndex > 0
    ? rawParagraphs.slice(0, firstOptionParagraphIndex)
    : rawParagraphs;
  let promptHtml = question.raw.promptHtml?.trim()
    ? applyDefaultTypographyToBlockHtml(question.raw.promptHtml)
    : promptParagraphs.length > 0
      ? applyDefaultTypographyToBlockHtml(
          renderParagraphGroupHtml(promptParagraphs, {
            preserveLists: false,
            stripAnswerMarkerStyles: true,
          }),
        )
      : plainTextToParagraphHtml(question.questionText ?? DEFAULT_QUESTION_TEXT);

  const promptText = new JSDOM(`<body>${promptHtml}</body>`).window.document.body.textContent ?? "";
  for (const prelude of plainOptions.slice(0, optionOffset)) {
    if (!promptText.includes(prelude)) {
      promptHtml = `${promptHtml}\n${plainTextToParagraphHtml(prelude)}`;
    }
  }

  if (
    appendMultiSelectInstruction
    && correctOptionIndexes.length > 1
    && !/(?:סמנו|יש\s+לסמן)\s+את\s+כל\s+התשובות\s+הנכונות/u.test(
      new JSDOM(`<body>${promptHtml}</body>`).window.document.body.textContent ?? "",
    )
  ) {
    promptHtml = `${promptHtml}\n${plainTextToParagraphHtml("סמנו את כל התשובות הנכונות.")}`;
  }

  return {
    promptHtml,
    optionHtml,
    correctOptionIndexes,
  };
}

function buildEmbeddedPageHtmlLegacy(parsed: ParsedLesson, page: ParsedPage): string {
  return buildEmbeddedPageHtml(parsed, page, createDefaultTemplateSettings());
}

function renderQuestionPreviewLegacy(question: ParsedQuestion): string {
  const fakeParsed: ParsedLesson = {
    meta: {
      unitName: null,
      cluster: null,
      pair: null,
      lessonNumber: null,
      lessonName: null,
      lessonType: null,
    },
    pages: [],
  };
  const fakePage: ParsedPage = {
    pageNumber: 0,
    pageTitle: null,
    contentBlocks: [],
    questions: [],
  };
  return renderQuestionPreview({
    source: question,
    quizItem: buildEssayQuestion(fakeParsed, fakePage, question, {
      questionId: `legacy_preview_${question.questionNumber}`,
      questionName: `legacy_preview_${question.questionNumber}`,
      pageNumber: 0,
      questionDisplayNumber: question.questionNumber,
    }, createDefaultTemplateSettings()),
    exportOrder: question.questionNumber,
  });
}

function shouldPreserveRawUrlsForParsedLesson(parsed: ParsedLesson): boolean {
  return parsed.pages.every((page) => page.questions.length === 0);
}

function appendQuestionSourceResource(
  promptHtml: string,
  question: ParsedQuestion,
  page: ParsedPage,
  designProfile: TemplateDesignProfile,
  configuredOnly = false,
): string {
  const sourceUrl = question.sourceLink?.trim() ?? "";
  if (
    !/^https?:\/\//iu.test(sourceUrl)
    || promptHtml.includes(sourceUrl)
    || pageContainsSourceResource(page, sourceUrl)
  ) {
    return promptHtml;
  }

  const escapedUrl = escapeAttribute(sourceUrl);
  const videoEmbedUrl = toYouTubeEmbedUrl(sourceUrl);
  if (configuredOnly) {
    const iframe = videoEmbedUrl
      ? `<iframe src="${escapeAttribute(videoEmbedUrl)}" title="סרטון למשימה" allowfullscreen loading="lazy" style="width:100%;aspect-ratio:16/9;border:0;"></iframe>`
      : "";
    return joinHtmlFragments(promptHtml, `${iframe}<p><a href="${escapedUrl}" target="_blank" rel="noopener noreferrer">פתיחת המקור בחלון חדש</a></p>`);
  }
  const sourceLinkColor =
    designProfile === "bible"
      ? "#16818D"
      : designProfile === "toshba"
        ? "#B26224"
        : "#007BFF";
  const isVisualDragSource =
    designProfile === "bible" &&
    /(?:מפה|תמונה)/u.test(question.questionText ?? "") &&
    /(?:גררו|גרירה|התבוננו)/u.test(question.questionText ?? "");

  const resourceHtml = videoEmbedUrl
    ? [
        '<section class="word-question-video-source" dir="rtl" style="direction:rtl;text-align:right;margin:16px 0 4px;">',
        '  <div style="position:relative;width:100%;padding-top:56.25%;overflow:hidden;border:1px solid #dbe4ee;border-radius:8px;background:#f8fafc;box-sizing:border-box;">',
        `    <iframe src="${escapeAttribute(videoEmbedUrl)}" title="סרטון למשימה" loading="lazy" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen style="position:absolute;inset:0;width:100%;height:100%;border:0;"></iframe>`,
        "  </div>",
        `  <p style="margin:10px 0 0;"><a href="${escapedUrl}" target="_blank" rel="noopener noreferrer" style="color:${sourceLinkColor};font-weight:700;text-decoration:underline;">פתיחת הסרטון בחלון חדש</a></p>`,
        "</section>",
      ].join("\n")
    : isVisualDragSource
    ? [
        '<section class="word-bible-question-source" dir="rtl" style="direction:rtl;text-align:right;margin:16px 0 4px;">',
        '  <div style="color:#16818D;font-family:Tahoma,Arial,sans-serif;font-size:18px;font-weight:700;margin-bottom:10px;">מקור למשימה</div>',
        '  <div style="position:relative;width:100%;padding-top:62.5%;overflow:hidden;border:1px solid #16818D;border-radius:12px;background:#F0FBFC;box-sizing:border-box;">',
        `    <iframe src="${escapedUrl}" title="מקור למשימה" loading="lazy" style="position:absolute;inset:0;width:100%;height:100%;border:0;" referrerpolicy="no-referrer-when-downgrade"></iframe>`,
        "  </div>",
        `  <p style="margin:10px 0 0;"><a href="${escapedUrl}" target="_blank" rel="noopener noreferrer" style="color:#16818D;font-family:Tahoma,Arial,sans-serif;font-size:16px;font-weight:700;text-decoration:underline;">פתיחת המקור בחלון חדש</a></p>`,
        "</section>",
      ].join("\n")
    : [
        '<p class="word-question-source-link" dir="rtl" style="direction:rtl;text-align:right;margin:14px 0 2px;">',
        `  <a href="${escapedUrl}" target="_blank" rel="noopener noreferrer" style="color:${sourceLinkColor};font-weight:700;text-decoration:underline;">פתיחת המקור בחלון חדש</a>`,
        "</p>",
      ].join("\n");

  return joinHtmlFragments(promptHtml, resourceHtml);
}

function normalizeComparableResourceUrl(value: string): string {
  try {
    const url = new URL(value.trim());
    url.hash = "";
    return url.toString().replace(/\/$/u, "");
  } catch {
    return value.trim().replace(/\/$/u, "");
  }
}

function pageContainsSourceResource(page: ParsedPage, sourceUrl: string): boolean {
  const normalizedSourceUrl = normalizeComparableResourceUrl(sourceUrl);
  return page.contentBlocks.some((block) => {
    const blockText = String(block.text ?? "");
    if (blockText.includes(sourceUrl)) {
      return true;
    }
    return Array.from(blockText.matchAll(/https?:\/\/[^\s<>"']+/giu)).some(
      (match) => normalizeComparableResourceUrl(match[0]) === normalizedSourceUrl,
    );
  });
}

function resolveContentTemplateKey(
  page: ParsedPage,
  blocks: ContentBlock[],
  blockIndex: number,
  block: ContentBlock,
  designProfile: TemplateDesignProfile,
  urlTypeLookup: UrlTypeLookup,
  options: ContentMediaRenderOptions = {},
): TemplateContentKey {
  if (block.presentation) {
    return inferContentBlockPresentation(page, blocks, blockIndex, designProfile);
  }

  const urls = extractUrls(block.text);
  if (options.preserveRawUrls && urls.length > 0) {
    return inferContentBlockPresentation(page, blocks, blockIndex, designProfile);
  }

  if (
    !options.preserveRawUrls &&
    urls.some((url) => isVideoContentUrl(url, urlTypeLookup.get(url)))
  ) {
    return "video";
  }
  if (
    !options.preserveRawUrls &&
    designProfile === "bible" &&
    urls.some((url) => isAudioContentUrl(url, urlTypeLookup.get(url)))
  ) {
    return "audio";
  }
  if (urls.length === 0) {
    return inferContentBlockPresentation(page, blocks, blockIndex, designProfile);
  }

  // Link and image content are rendered with the same configurable template section (content.link).
  return "link";
}

function renderContentBlockWithTemplate(
  parsed: ParsedLesson,
  page: ParsedPage,
  blocks: ContentBlock[],
  blockIndex: number,
  block: ContentBlock,
  templateSettings: TemplateSettings,
  urlTypeLookup: UrlTypeLookup,
): string {
  const urls = extractUrls(block.text);
  const contentMediaOptions = {
    preserveRawUrls: shouldPreserveRawUrlsForParsedLesson(parsed),
  };
  const resolvedTemplateKey = resolveContentTemplateKey(
    page,
    blocks,
    blockIndex,
    block,
    templateSettings.profile ?? "literature",
    urlTypeLookup,
    contentMediaOptions,
  );
  const firstPageNumber = Math.min(
    ...(parsed.lessons?.flatMap((lesson) => lesson.pages) ?? parsed.pages)
      .map((candidate) => candidate.pageNumber)
      .filter(Number.isFinite),
  );
  const templateKey =
    (templateSettings.profile ?? "literature") === "toshba"
    && resolvedTemplateKey === "pageTitle"
    && Number.isFinite(firstPageNumber)
    && page.pageNumber !== firstPageNumber
      ? "sectionTitle"
      : resolvedTemplateKey;
  const firstVideoUrl = contentMediaOptions.preserveRawUrls
    ? ""
    : urls.find((url) => isVideoContentUrl(url, urlTypeLookup.get(url))) ??
      (templateKey === "video" ? urls[0] ?? "" : "");
  const firstVideoEmbedUrl = firstVideoUrl
    ? toYouTubeEmbedUrl(resolveContentUrlForTemplate(firstVideoUrl, urlTypeLookup.get(firstVideoUrl))) ??
      toYouTubeEmbedUrl(firstVideoUrl) ??
      toEmbeddableIframeUrl(firstVideoUrl) ??
      toEmbeddableIframeUrl(
        resolveContentUrlForTemplate(firstVideoUrl, urlTypeLookup.get(firstVideoUrl)),
      ) ??
      firstVideoUrl
    : "";
  const firstAudioUrl = contentMediaOptions.preserveRawUrls
    ? ""
    : urls.find((url) => isAudioContentUrl(url, urlTypeLookup.get(url))) ?? "";
  const firstLinkUrl = contentMediaOptions.preserveRawUrls
    ? ""
    : urls.find((url) => !isVideoContentUrl(url, urlTypeLookup.get(url)) && !isImageContentUrl(url, urlTypeLookup.get(url))) ?? "";
  const firstImageUrl = contentMediaOptions.preserveRawUrls
    ? ""
    : urls.find((url) => isImageContentUrl(url, urlTypeLookup.get(url))) ?? "";
  const plainText = normalizeWhitespaceForPreview(
    contentMediaOptions.preserveRawUrls ? block.text : stripUrlsFromText(block.text),
  );
  // Video templates render the main embed in supplementaryHtml, so mediaHtml should not repeat video URLs.
  const mediaUrls =
    contentMediaOptions.preserveRawUrls
      ? []
      : templateKey === "video"
      ? urls.filter(
          (url) =>
            url !== firstVideoUrl &&
            !isVideoContentUrl(url, urlTypeLookup.get(url)),
        )
      : templateKey === "audio"
      ? urls.filter((url) => url !== firstAudioUrl)
      : urls;
  const mediaHtml = mediaUrls
    .map((url) =>
      renderContentMedia(
        url,
        urlTypeLookup.get(url),
        templateSettings.templates.content.link,
        contentMediaOptions,
      ),
    )
    .join("\n");
  const embeddedMediaHtml = renderEmbeddedContentImages(block);
  const combinedMediaHtml = joinHtmlFragments(mediaHtml, embeddedMediaHtml);

  const usesBibleTypography = (templateSettings.profile ?? "literature") === "bible";
  const usesTemplateHeadingTypography =
    templateKey === "pageTitle" ||
    templateKey === "segmentTitle" ||
    templateKey === "sectionTitle";
  const rawSemanticWordHtml = urls.length === 0
    ? String(block.formattedHtml ?? "").trim()
    : "";
  const semanticWordHtml =
    rawSemanticWordHtml && (templateSettings.profile ?? "literature") === "toshba"
      ? removeSourceAuthoringStyles(rawSemanticWordHtml)
      : rawSemanticWordHtml;
  const baseContentTextHtml = semanticWordHtml
    ? semanticWordHtml
    : usesTemplateHeadingTypography
      ? plainTextToBibleInlineHtml(plainText)
      : usesBibleTypography
        ? plainTextToBibleParagraphHtml(plainText)
        : plainTextToParagraphHtml(plainText);
  const contentTextHtml = templateSettings.stylePolicy === "configured-only" && usesTemplateHeadingTypography
    ? removeInlineTypographyStyles(baseContentTextHtml).replace(/<p\b[^>]*>/giu, '<span style="font-size:inherit;font-family:inherit;">').replace(/<\/p>/giu, "</span>")
    : baseContentTextHtml;
  const contentTextHtmlWithTooltips = applyContentTooltipsToHtml(
    contentTextHtml,
    block.tooltips,
  );
  const renderedContentTextHtml = (() => {
    if ((templateSettings.profile ?? "literature") !== "toshba") {
      return contentTextHtmlWithTooltips;
    }
    if (templateKey === "thought") {
      return contentTextHtmlWithTooltips.replace(/color\s*:\s*#374151\s*;?/giu, "");
    }
    if (templateKey === "concept") {
      const conceptMatch = plainText.match(/^(.{1,80}?)(\s*[-–—]\s*)([\s\S]+)$/u);
      if (conceptMatch) {
        return `<p><strong>${escapeHtml(conceptMatch[1].trim())}</strong>${escapeHtml(`${conceptMatch[2]}${conceptMatch[3]}`).replace(/\n/gu, "<br/>")}</p>`;
      }
    }
    return contentTextHtmlWithTooltips;
  })();
  const context: TemplatePreviewContext = {
    meta: {
      unitName: parsed.meta.unitName,
      cluster: parsed.meta.cluster,
      pair: parsed.meta.pair,
      lessonNumber: parsed.meta.lessonNumber,
      lessonName: parsed.meta.lessonName,
      lessonType: parsed.meta.lessonType,
      description: parsed.meta.description ?? null,
      mishnaReference: parsed.meta.mishnaReference ?? null,
    },
    page: {
      number: page.pageNumber,
      title: page.pageTitle,
    },
    content: {
      kind: block.kind,
      textHtml: plainText ? renderedContentTextHtml : "",
      mediaHtml: combinedMediaHtml,
      videoUrl: firstVideoUrl,
      videoEmbedUrl: firstVideoEmbedUrl,
      linkUrl: firstAudioUrl
        ? resolveContentUrlForTemplate(firstAudioUrl, urlTypeLookup.get(firstAudioUrl))
        : firstLinkUrl
          ? resolveContentUrlForTemplate(firstLinkUrl, urlTypeLookup.get(firstLinkUrl))
          : "",
      imageUrl: firstImageUrl
        ? resolveRenderableImageUrl(firstImageUrl, urlTypeLookup.get(firstImageUrl)) ?? ""
        : "",
    },
  };

  const renderTemplateKey =
    templateKey === "video" && !firstVideoEmbedUrl ? "pageBody" : templateKey;
  const section = templateSettings.templates.content[renderTemplateKey];
  const rendered = renderTemplateSection(section, context, []);
  const composedHtml = composeRenderedSectionHtml(section.shellHtml, rendered);
  const html = !plainText && embeddedMediaHtml
    ? embeddedMediaHtml
    : embeddedMediaHtml && !composedHtml.includes(embeddedMediaHtml)
      ? joinHtmlFragments(composedHtml, embeddedMediaHtml)
      : composedHtml;
  if ((templateSettings.profile ?? "literature") !== "toshba" || templateSettings.stylePolicy === "configured-only") {
    return applyTemplateTableStyles(html, templateSettings);
  }
  const theme = resolveToshbaTheme([
    parsed.meta.unitName,
    parsed.meta.cluster,
    parsed.meta.lessonName,
    parsed.meta.lessonType,
    parsed.meta.mishnaReference,
    page.pageTitle,
    ...blocks.map((candidate) => candidate.text),
  ]);
  return applyToshbaThemeHtml(html, theme);
}


function renderPageContentBlocksHtmlForModule(
  parsed: ParsedLesson,
  page: ParsedPage,
  contentBlocks: ContentBlock[],
  templateSettings: TemplateSettings,
  urlTypeLookup: UrlTypeLookup,
): string {
  const mergedBlocks = mergeContentBlocksForRendering(
    contentBlocks,
    templateSettings.profile ?? "literature",
  );
  if (mergedBlocks.length === 0) {
    return "";
  }

  return mergedBlocks
    .map((block, index) =>
      renderContentBlockWithTemplate(
        parsed,
        page,
        mergedBlocks,
        index,
        block,
        templateSettings,
        urlTypeLookup,
      ),
    )
    .filter(Boolean)
    .join("\n");
}

function buildPagePreviewQuestions(
  parsed: ParsedLesson,
  page: ParsedPage,
  templateSettings: TemplateSettings,
): PagePreviewQuestion[] {
  const questionsBeforePage = parsed.pages
    .filter((candidate) => candidate.pageNumber < page.pageNumber)
    .reduce((total, candidate) => total + candidate.questions.length, 0);

  return page.questions.map((question, index) => {
    const questionDisplayNumber = questionsBeforePage + index + 1;
    const context: QuestionBuildContext = {
      questionId: `preview_page_${page.pageNumber}_q_${question.questionNumber}_${index + 1}`,
      questionName: buildQuestionName(page.pageNumber, question, questionDisplayNumber),
      pageNumber: page.pageNumber,
      questionDisplayNumber,
    };

    return {
      source: question,
      quizItem: buildQuestionItem(parsed, page, question, context, templateSettings),
      exportOrder: index + 1,
    };
  });
}

function buildEmbeddedPageHtml(
  parsed: ParsedLesson,
  page: ParsedPage,
  templateSettings: TemplateSettings,
  urlTypeLookup: UrlTypeLookup = new Map(),
): string {
  const { contentHtml, questionsHtml, singleColumn } = buildPageEmbedSections(
    parsed,
    page,
    templateSettings,
    urlTypeLookup,
  );

  return buildEmbeddedPageHtmlFromSections(
    page.pageNumber,
    contentHtml,
    questionsHtml,
    singleColumn,
  );
}

function buildPageEmbedSections(
  parsed: ParsedLesson,
  page: ParsedPage,
  templateSettings: TemplateSettings,
  urlTypeLookup: UrlTypeLookup = new Map(),
): PageEmbedSections {
  const previewQuestions = buildPagePreviewQuestions(parsed, page, templateSettings);
  const { contentBlocks, introBlocks, summaryBlocks } = splitQuestionColumnContentBlocks(
    page,
    templateSettings,
  );
  const markerOnlyPage =
    page.questions.length === 1 && page.questions.every(isMoeMarkerQuestion);
  const contentOnlyPage = page.questions.length === 0;
  const singleColumn =
    contentOnlyPage || markerOnlyPage || (introBlocks.length > 0 && contentBlocks.length === 0);
  const renderedContentHtml = renderPageContentBlocksHtmlForPreview(
    parsed,
    page,
    templateSettings,
    urlTypeLookup,
    contentBlocks,
  );
  const contentHtml = renderedContentHtml || (singleColumn ? "" : `<p>${DEFAULT_QUESTION_TEXT}</p>`);
  const introHtml = introBlocks.length > 0
    ? renderPageContentBlocksHtmlForModule(
        parsed,
        page,
        introBlocks,
        templateSettings,
        urlTypeLookup,
      )
    : "";
  const summaryHtml = summaryBlocks.length > 0
    ? renderPageContentBlocksHtmlForModule(
        parsed,
        page,
        summaryBlocks,
        templateSettings,
        urlTypeLookup,
      )
    : "";
  const questionsHtml = contentOnlyPage
    ? ""
    : [
        introHtml,
        previewQuestions.length > 0
          ? previewQuestions.map((preview) => renderQuestionPreview(preview)).join("\n")
          : `<p>${escapeHtml("\u05d0\u05d9\u05df \u05e9\u05d0\u05dc\u05d5\u05ea \u05d1\u05e2\u05de\u05d5\u05d3 \u05d6\u05d4.")}</p>`,
        summaryHtml,
      ].filter(Boolean).join("\n");

  return {
    contentHtml,
    questionsHtml,
    singleColumn,
  };
}

function buildEmbeddedPageHtmlFromSections(
  pageNumber: number,
  contentHtml: string,
  questionsHtml: string,
  singleColumn = false,
): string {

  return [
    "<!doctype html>",
    '<html lang="he" dir="rtl">',
    "<head>",
    '  <meta charset="utf-8" />',
    '  <meta name="viewport" content="width=device-width, initial-scale=1" />',
    `  <title>\u05ea\u05e6\u05d5\u05d2\u05ea \u05e2\u05de\u05d5\u05d3 ${pageNumber}</title>`,
    `  <style>${EMBED_STYLES}</style>`,
    "</head>",
    "<body>",
    '  <main class="lesson-embed">',
    `    <section class="lesson-embed__split${singleColumn ? " lesson-embed__split--single" : ""}">`,
    singleColumn && contentHtml
      ? '      <section class="lesson-embed__card lesson-embed__content-column lesson-embed__content-column--full">'
      : singleColumn
        ? ""
        : '      <section class="lesson-embed__card lesson-embed__content-column">',
    singleColumn && !contentHtml ? "" : contentHtml,
    singleColumn && !contentHtml ? "" : "      </section>",
    questionsHtml
      ? `      <section class="lesson-embed__card lesson-embed__questions-column${singleColumn ? " lesson-embed__questions-column--full" : ""}">`
      : "",
    questionsHtml,
    questionsHtml ? "      </section>" : "",
    "    </section>",
    "  </main>",
    "</body>",
    "</html>",
  ]
    .filter(Boolean)
    .join("\n");
}

function renderQuestionPreview(preview: PagePreviewQuestion): string {
  const sections = renderQuestionSectionsFromQuizItem(preview);
  const templateKind = resolveQuestionTemplateKind(preview);
  const typeValue = preview.source.questionType?.trim() || preview.quizItem.kind;
  const sourceLinkValue = preview.source.sourceLink?.trim() ?? "";

  return [
    `<article class="lesson-embed__question lesson-embed__question--${templateKind}" data-export-order="${preview.exportOrder}" data-question-number="${preview.source.questionNumber}" data-question-type="${escapeAttribute(typeValue)}"${sourceLinkValue ? ` data-source-link="${escapeAttribute(sourceLinkValue)}"` : ""}>`,
    `  <div class="lesson-embed__question-shell">${sections.promptHtml}</div>`,
    sections.supplementaryHtml
      ? `  <div class="lesson-embed__question-supplementary">${sections.supplementaryHtml}</div>`
      : "",
    "</article>",
  ].join("\n");
}

function resolveQuestionTemplateKind(preview: PagePreviewQuestion): TemplateQuestionKey {
  const normalizedType = normalize(preview.source.questionType);
  if (preview.quizItem.kind === "multichoice") {
    if (/(survey|\u05e1\u05e7\u05e8)/u.test(normalizedType)) {
      return "survey";
    }
    return "american";
  }

  if (preview.quizItem.kind === "matching") {
    return "fit";
  }

  if (preview.quizItem.kind === "wordselect") {
    if ((preview.source.parsed.markedWords ?? []).length > 0) {
      return "marker";
    }
    return "fill";
  }

  if (preview.quizItem.kind === "moemarker") {
    return "marker";
  }

  if (preview.quizItem.kind === "gapfill") {
    return "fill";
  }

  if (preview.quizItem.kind === "ddwtos" || preview.quizItem.kind === "ddmarker") {
    return "marker";
  }

  return "open";
}

function shouldRenderBodyInBox(templateKind: TemplateQuestionKey): boolean {
  return templateKind === "fill" || templateKind === "fit" || templateKind === "marker";
}

type RenderedQuestionSections = {
  promptHtml: string;
  supplementaryHtml: string;
};

type PageEmbedSections = {
  contentHtml: string;
  questionsHtml: string;
  singleColumn: boolean;
};

function renderQuestionSectionsFromQuizItem(preview: PagePreviewQuestion): RenderedQuestionSections {
  const item = preview.quizItem;

  if (item.kind === "multichoice") {
    return {
      promptHtml: item.questionHtml,
      supplementaryHtml: renderMultichoiceAnswersForPreview(item),
    };
  }

  if (item.kind === "matching") {
    const supplementaryHtml = isMatchingOrdering(item.pairs)
      ? renderOrderingAnswersForPreview(item.pairs)
      : renderMatchingAnswersForPreview(item.pairs);
    return {
      promptHtml: item.promptHtml,
      supplementaryHtml,
    };
  }

  if (item.kind === "wordselect") {
    const answers = uniqueNonEmpty(item.answers ?? []);
    const drags = answers
      .map((answer) => `<span class="lesson-embed__word-chip">[${escapeHtml(answer)}]</span>`)
      .join("");
    return {
      promptHtml: joinHtmlFragments(item.introductionHtml, item.questionHtml),
      supplementaryHtml: drags ? `<div class="lesson-embed__word-bank">${drags}</div>` : "",
    };
  }

  if (item.kind === "moemarker") {
    return {
      promptHtml: item.promptHtml,
      supplementaryHtml: "",
    };
  }

  if (item.kind === "gapfill") {
    const answers = uniqueNonEmpty([
      ...(item.answers ?? []),
      ...(item.distractors ?? []),
    ]);
    const drags = answers
      .map((answer) => `<span class="lesson-embed__word-chip">[${escapeHtml(answer)}]</span>`)
      .join("");
    return {
      promptHtml: item.questionHtml,
      supplementaryHtml: drags ? `<div class="lesson-embed__word-bank">${drags}</div>` : "",
    };
  }

  if (item.kind === "essay") {
    return {
      promptHtml: item.promptHtml,
      supplementaryHtml: item.responsetemplate?.trim()
        ? `<div class="lesson-embed__question-body lesson-embed__question-body--boxed">${item.responseformat !== "plain" && /<table\b/iu.test(item.responsetemplate) ? sanitizeTrustedHtmlFragment(item.responsetemplate) : plainTextToParagraphHtml(item.responsetemplate)}</div>`
        : "",
    };
  }

  if (item.kind === "ddwtos") {
    const drags = item.dragitems
      .map((drag) => `<span class="lesson-embed__word-chip">[${escapeHtml(stripHtmlTags(drag.html))}]</span>`)
      .join("");
    return {
      promptHtml: item.questionHtml,
      supplementaryHtml: drags ? `<div class="lesson-embed__word-bank">${drags}</div>` : "",
    };
  }

  if (item.kind === "ddmarker") {
    const drags = item.dragitems
      .map((drag) => `<span class="lesson-embed__word-chip">[${escapeHtml(stripHtmlTags(drag.html))}]</span>`)
      .join("");
    return {
      promptHtml: item.questionHtml,
      supplementaryHtml: drags ? `<div class="lesson-embed__word-bank">${drags}</div>` : "",
    };
  }

  if (item.kind === "description") {
    return {
      promptHtml: item.html,
      supplementaryHtml: "",
    };
  }

  return {
    promptHtml: buildPromptHtml(preview.source),
    supplementaryHtml: "",
  };
}

function renderMultichoiceAnswersForPreview(
  item: Extract<QuizItem, { kind: "multichoice" }>,
): string {
  return item.answers
    .map((answer, index) => {
      const isCorrect = Number(answer.fraction) > 0;
      const answerHtml = answer.previewHtml?.trim()
        ? answer.previewHtml
        : plainTextToParagraphHtml(answer.html);
      return [
        `    <div class="lesson-embed__answer${isCorrect ? " lesson-embed__answer--correct" : ""}" data-answer-index="${index + 1}">`,
        `      <span class="lesson-embed__answer-tag${isCorrect ? " lesson-embed__answer-tag--correct" : ""}">${isCorrect ? "נכונה" : "תשובה"}</span>`,
        `      <div class="lesson-embed__question-body">${answerHtml}</div>`,
        "    </div>",
      ].join("\n");
    })
    .join("\n");
}

function renderMatchingAnswersForPreview(
  pairs: Array<{ leftHtml: string; rightHtml: string }>,
): string {
  return pairs
    .filter(pair => pair.leftHtml.trim())
    .map((pair, index) =>
      [
        '    <div class="lesson-embed__answer">',
        `      <span class="lesson-embed__answer-tag">זוג ${index + 1}</span>`,
        `      <div class="lesson-embed__question-body"><p>${pair.leftHtml} ⇄ ${pair.rightHtml}</p></div>`,
        "    </div>",
      ].join("\n"),
    )
    .join("\n");
}

function renderOrderingAnswersForPreview(
  pairs: Array<{ leftHtml: string; rightHtml: string }>,
): string {
  return [...pairs]
    .sort((a, b) => {
      const leftA = matchingPairOrderValue(a.leftHtml) ?? Number.MAX_SAFE_INTEGER;
      const leftB = matchingPairOrderValue(b.leftHtml) ?? Number.MAX_SAFE_INTEGER;
      return leftA - leftB;
    })
    .map((pair, index) =>
      [
        '    <div class="lesson-embed__answer">',
        `      <span class="lesson-embed__answer-tag">פריט ${index + 1}</span>`,
        `      <div class="lesson-embed__question-body"><p>${pair.rightHtml}</p></div>`,
        "    </div>",
      ].join("\n"),
    )
    .join("\n");
}

function isMatchingOrdering(pairs: Array<{ leftHtml: string; rightHtml: string }>): boolean {
  if (pairs.length === 0) {
    return false;
  }

  return pairs.every((pair) => matchingPairOrderValue(pair.leftHtml) != null);
}

function matchingPairOrderValue(value: string): number | null {
  const match = stripHtmlTags(value).trim().match(/^(\d+)/);
  if (!match) {
    return null;
  }

  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function renderPageContentBlocksHtmlForPreview(
  parsed: ParsedLesson,
  page: ParsedPage,
  templateSettings: TemplateSettings,
  urlTypeLookup: UrlTypeLookup,
  contentBlocks: ContentBlock[] = page.contentBlocks,
): string {
  const mergedBlocks = mergeContentBlocksForRendering(
    contentBlocks,
    templateSettings.profile ?? "literature",
  );
  if (mergedBlocks.length === 0) {
    return "";
  }

  return mergedBlocks
    .map((block, index) =>
      renderContentBlockWithTemplate(
        parsed,
        page,
        mergedBlocks,
        index,
        block,
        templateSettings,
        urlTypeLookup,
      ),
    )
    .filter(Boolean)
    .join("\n");
}

function mergeContentBlocksForRendering(
  contentBlocks: ContentBlock[],
  designProfile: TemplateDesignProfile = "literature",
): ContentBlock[] {
  if (contentBlocks.length === 0) {
    return [];
  }

  const merged: ContentBlock[] = [];
  const sourceBlocks =
    designProfile !== "literature"
      ? mergeBibleContentBlocks(contentBlocks)
      : mergeAdjacentContentBlocks(contentBlocks);
  for (const block of sourceBlocks) {
    const previous = merged.length > 0 ? merged[merged.length - 1] : null;
    if (shouldMergeVideoUrlOnlyBlock(previous, block)) {
      merged[merged.length - 1] = {
        ...previous!,
        presentation: block.presentation ?? previous!.presentation,
        text: `${previous!.text}\n${block.text}`,
        formattedHtml: mergeContentBlockHtml(previous!, block),
        tooltips: mergeContentTooltipEntries(previous!.tooltips, block.tooltips),
        embeddedImages: mergeContentEmbeddedImages(
          previous!.embeddedImages,
          block.embeddedImages,
        ),
      };
      continue;
    }

    merged.push(block);
  }

  return merged;
}

function mergeBibleContentBlocks(contentBlocks: ContentBlock[]): ContentBlock[] {
  const merged: ContentBlock[] = [];
  let hasAdjacentRenderableBlock = false;

  for (const block of contentBlocks) {
    const text = String(block.text ?? "").trim();
    if (!text && (block.embeddedImages?.length ?? 0) === 0 && !block.renderWhenEmpty) {
      hasAdjacentRenderableBlock = false;
      continue;
    }

    const previous = hasAdjacentRenderableBlock && merged.length > 0
      ? merged[merged.length - 1]
      : null;
    const explicitlyMerged = block.mergeBehavior === "merge";
    const explicitlySeparated = block.mergeBehavior === "separate";
    const sameMergeableKind =
      previous &&
      previous.kind === block.kind &&
      previous.presentation === block.presentation &&
      (block.kind === "body" || block.kind === "instructions" || block.kind === "source");
    const continuesInstructions =
      previous?.kind === "instructions" &&
      block.kind === "body" &&
      previous.presentation === block.presentation;

    if (previous && (explicitlyMerged || (!explicitlySeparated && (sameMergeableKind || continuesInstructions)))) {
      merged[merged.length - 1] = {
        ...previous!,
        kind: !explicitlyMerged && continuesInstructions ? "instructions" : previous!.kind,
        text: `${previous!.text}\n${text}`,
        formattedHtml: mergeContentBlockHtml(previous!, block),
        renderWhenEmpty: previous!.renderWhenEmpty || block.renderWhenEmpty,
        tooltips: mergeContentTooltipEntries(previous!.tooltips, block.tooltips),
        embeddedImages: mergeContentEmbeddedImages(
          previous!.embeddedImages,
          block.embeddedImages,
        ),
      };
      hasAdjacentRenderableBlock = true;
      continue;
    }

    merged.push({ ...block, text });
    hasAdjacentRenderableBlock = true;
  }

  return merged;
}

function mergeContentTooltipEntries(
  ...groups: Array<ContentBlock["tooltips"]>
): ContentBlock["tooltips"] {
  const merged: NonNullable<ContentBlock["tooltips"]> = [];
  const seen = new Set<string>();

  for (const tooltip of groups.flatMap((group) => group ?? [])) {
    const text = normalizeWhitespaceForPreview(tooltip.text);
    const value = normalizeWhitespaceForPreview(tooltip.tooltip);
    const key = `${text}\u0000${value}`;
    if (!text || !value || seen.has(key)) {
      continue;
    }
    seen.add(key);
    merged.push({ text, tooltip: value });
  }

  return merged.length > 0 ? merged : undefined;
}

function mergeContentEmbeddedImages(
  ...groups: Array<ContentBlock["embeddedImages"]>
): ContentBlock["embeddedImages"] {
  const merged: NonNullable<ContentBlock["embeddedImages"]> = [];
  const seen = new Set<string>();

  for (const image of groups.flatMap((group) => group ?? [])) {
    const key = `${image.relationshipId}\u0000${image.fileName}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    merged.push({ ...image });
  }

  return merged.length > 0 ? merged : undefined;
}

function applyContentTooltipsToHtml(
  html: string,
  tooltips: ContentBlock["tooltips"],
): string {
  const dom = new JSDOM(`<body>${html}</body>`);
  const { document, NodeFilter } = dom.window;
  const body = document.body;
  const sortedTooltips = [...(tooltips ?? [])].sort(
    (left, right) => right.text.length - left.text.length,
  );

  for (const tooltip of sortedTooltips) {
    const text = normalizeWhitespaceForPreview(tooltip.text);
    const value = normalizeWhitespaceForPreview(tooltip.tooltip);
    if (!text || !value) {
      continue;
    }

    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    let textNode = walker.nextNode();
    while (textNode) {
      const parent = textNode.parentElement;
      const nodeValue = textNode.nodeValue ?? "";
      const matchIndex = nodeValue.indexOf(text);
      if (
        matchIndex >= 0
        && !parent?.closest(".lesson-embed__tooltip, script, style")
      ) {
        const fragment = document.createDocumentFragment();
        fragment.append(nodeValue.slice(0, matchIndex));

        const span = document.createElement("span");
        span.className = "lesson-embed__tooltip";
        span.tabIndex = 0;
        span.title = value;
        span.dataset.tooltip = value;
        span.textContent = text;
        fragment.append(span, nodeValue.slice(matchIndex + text.length));
        textNode.parentNode?.replaceChild(fragment, textNode);
        break;
      }
      textNode = walker.nextNode();
    }
  }

  return body.innerHTML;
}

function shouldMergeVideoUrlOnlyBlock(previous: ContentBlock | null, current: ContentBlock): boolean {
  if (!previous) {
    return false;
  }

  if (current.mergeBehavior === "separate") {
    return false;
  }

  if (
    current.presentation &&
    current.presentation !== "video"
  ) {
    return false;
  }

  if (
    previous.presentation &&
    previous.presentation !== "pageBody" &&
    previous.presentation !== "instructions" &&
    previous.presentation !== "video"
  ) {
    return false;
  }

  const currentUrls = extractUrls(current.text);
  if (currentUrls.length === 0) {
    return false;
  }

  const currentHasVideo = currentUrls.some((url) => toYouTubeEmbedUrl(url) != null);
  if (!currentHasVideo) {
    return false;
  }

  const currentPlainText = normalizeWhitespaceForPreview(stripUrlsFromText(current.text));
  if (currentPlainText.length > 0) {
    return false;
  }

  if (previous.kind === "title") {
    return false;
  }

  const previousUrls = extractUrls(previous.text);
  return previousUrls.length === 0;
}

function resolvePreviewContentBlockKind(block: ContentBlock): ContentBlock["kind"] | "video" {
  const urls = extractUrls(block.text);
  if (urls.some((url) => toYouTubeEmbedUrl(url) != null)) {
    return "video";
  }

  return block.kind;
}

function renderContentBlockBody(
  rawText: string,
  urlTypeLookup: UrlTypeLookup = new Map(),
  options: ContentMediaRenderOptions = {},
): string {
  const urls = extractUrls(rawText);
  const plainText = normalizeWhitespaceForPreview(
    options.preserveRawUrls ? rawText : stripUrlsFromText(rawText),
  );
  const textHtml = plainText ? plainTextToParagraphHtml(plainText) : "";
  const mediaHtml = (options.preserveRawUrls ? [] : urls)
    .map((url) =>
      renderContentMedia(url, urlTypeLookup.get(url), DEFAULT_LINK_MEDIA_TEMPLATES, options),
    )
    .join("\n");
  return [textHtml, mediaHtml].filter(Boolean).join("\n");
}

function extractUrls(text: string): string[] {
  const matches = extractUrlMatches(text).map((match) => match.url);
  const output: string[] = [];
  const seen = new Set<string>();

  for (const match of matches) {
    if (seen.has(match)) {
      continue;
    }
    seen.add(match);
    output.push(match);
  }

  return output;
}

type LinkMediaKind = "image" | "iframe" | "link";
type LinkMediaTemplateContext = NonNullable<TemplatePreviewContext["media"]>;

function renderContentMedia(
  url: string,
  urlCheck?: UrlCheckResult,
  linkTemplates: TemplateSettings["templates"]["content"]["link"] = DEFAULT_LINK_MEDIA_TEMPLATES,
  options: ContentMediaRenderOptions = {},
): string {
  const mediaUrl = resolveContentUrlForTemplate(url, urlCheck);
  if (options.preserveRawUrls) {
    return "";
  }

  const youtubeEmbed = toYouTubeEmbedUrl(url) ?? toYouTubeEmbedUrl(mediaUrl);
  const isImageCandidate = isImageContentCandidate(url, urlCheck);
  const renderableImageUrl = resolveRenderableImageUrl(url, urlCheck);
  if (renderableImageUrl) {
    return renderLinkMediaTemplate("image", mediaUrl, renderableImageUrl, linkTemplates, urlCheck);
  }

  if (isImageCandidate) {
    return renderLinkMediaTemplate("link", mediaUrl, mediaUrl, linkTemplates, urlCheck);
  }

  if (youtubeEmbed) {
    return renderLinkMediaTemplate("iframe", mediaUrl, youtubeEmbed, linkTemplates, urlCheck);
  }

  const iframeUrl = resolveRenderableIframeUrl(url, urlCheck);
  if (iframeUrl && isIframeEmbeddable(urlCheck)) {
    return renderLinkMediaTemplate(
      "iframe",
      mediaUrl,
      iframeUrl,
      linkTemplates,
      urlCheck,
    );
  }

  return renderLinkMediaTemplate("link", mediaUrl, mediaUrl, linkTemplates, urlCheck);
}

function resolveContentUrlForTemplate(url: string, urlCheck?: UrlCheckResult): string {
  return urlCheck?.finalUrl?.trim() || transformDriveUrl(url);
}

function isVideoContentUrl(url: string, urlCheck?: UrlCheckResult): boolean {
  const mediaUrl = resolveContentUrlForTemplate(url, urlCheck);
  return toYouTubeEmbedUrl(url) != null || toYouTubeEmbedUrl(mediaUrl) != null;
}

function isImageContentUrl(url: string, urlCheck?: UrlCheckResult): boolean {
  return resolveRenderableImageUrl(url, urlCheck) != null;
}

function resolveRenderableImageUrl(url: string, urlCheck?: UrlCheckResult): string | null {
  if (urlCheck?.imageDisplayUrl && urlCheck.imageDisplayUrl.trim()) {
    return urlCheck.imageDisplayUrl.trim();
  }

  if (!isImageContentCandidate(url, urlCheck)) {
    return null;
  }

  if (isDirectImageEmbeddable(urlCheck)) {
    const mediaUrl = resolveContentUrlForTemplate(url, urlCheck);
    const driveFileId = extractGoogleDriveFileId(url) ?? extractGoogleDriveFileId(mediaUrl);
    if (driveFileId) {
      return buildGoogleDriveThumbnailUrl(driveFileId);
    }
    return mediaUrl;
  }

  return null;
}

function isImageContentCandidate(url: string, urlCheck?: UrlCheckResult): boolean {
  if (urlCheck?.type === "image") {
    return true;
  }
  if (!urlCheck) {
    return isGoogleDriveImageCandidate(url);
  }
  const mediaUrl = resolveContentUrlForTemplate(url, urlCheck);
  if (isLikelyImageUrl(mediaUrl)) {
    return true;
  }
  if (isGoogleDriveImageCandidate(url) || isGoogleDriveImageCandidate(mediaUrl)) {
    if (urlCheck?.contentType) {
      return urlCheck.contentType.toLowerCase().startsWith("image/");
    }
    return true;
  }
  return false;
}

function isDirectImageEmbeddable(urlCheck?: UrlCheckResult): boolean {
  return urlCheck?.embeddable === true;
}

function isIframeEmbeddable(urlCheck?: UrlCheckResult): boolean {
  return urlCheck?.embeddable === true;
}

function isAudioContentUrl(url: string, urlCheck?: UrlCheckResult): boolean {
  const contentType = urlCheck?.contentType?.toLowerCase() ?? "";
  if (contentType.startsWith("audio/")) {
    return true;
  }
  const mediaUrl = resolveContentUrlForTemplate(url, urlCheck);
  return /\.(?:aac|m4a|mp3|oga|ogg|wav)(?:[?#]|$)/iu.test(url)
    || /\.(?:aac|m4a|mp3|oga|ogg|wav)(?:[?#]|$)/iu.test(mediaUrl);
}

function resolveRenderableIframeUrl(url: string, urlCheck?: UrlCheckResult): string | null {
  const explicitIframeUrl = urlCheck?.iframeDisplayUrl?.trim();
  if (explicitIframeUrl) {
    return explicitIframeUrl;
  }

  const transformedOriginal = toEmbeddableIframeUrl(url);
  if (transformedOriginal) {
    return transformedOriginal;
  }

  const transformedFinal = toEmbeddableIframeUrl(resolveContentUrlForTemplate(url, urlCheck));
  if (transformedFinal) {
    return transformedFinal;
  }

  return null;
}

function isGoogleDriveImageCandidate(rawUrl: string): boolean {
  return extractGoogleDriveFileId(rawUrl) != null;
}

function extractGoogleDriveFileId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (host.includes("drive.google.com")) {
      const pathMatch = parsed.pathname.match(/\/file\/d\/([^/]+)/i);
      if (pathMatch?.[1]) {
        return pathMatch[1];
      }
      const idParam = parsed.searchParams.get("id");
      if (idParam) {
        return idParam;
      }
      return null;
    }

    if (host.includes("drive.usercontent.google.com")) {
      return parsed.searchParams.get("id");
    }
  } catch {
    return null;
  }

  return null;
}

function buildGoogleDriveThumbnailUrl(fileId: string): string {
  return `https://drive.google.com/thumbnail?id=${encodeURIComponent(fileId)}&sz=${encodeURIComponent(
    GOOGLE_DRIVE_THUMBNAIL_SIZE,
  )}`;
}

function renderLinkMediaTemplate(
  kind: LinkMediaKind,
  url: string,
  displayUrl: string,
  linkTemplates: TemplateSettings["templates"]["content"]["link"],
  urlCheck?: UrlCheckResult,
): string {
  const templateByKind: Record<LinkMediaKind, string> = {
    image: linkTemplates.imageHtml || DEFAULT_LINK_MEDIA_TEMPLATES.imageHtml,
    iframe: linkTemplates.iframeHtml || DEFAULT_LINK_MEDIA_TEMPLATES.iframeHtml,
    link: linkTemplates.linkCardHtml || DEFAULT_LINK_MEDIA_TEMPLATES.linkCardHtml,
  };

  const template = templateByKind[kind];
  const context: LinkMediaTemplateContext = {
    kind,
    url,
    displayUrl,
    hostLabel: extractHostLabel(url),
    title: resolveLinkCardTitle(url, urlCheck),
    description: resolveLinkCardDescription(url, urlCheck),
  };
  return applyLinkMediaTemplate(template, context);
}

function applyLinkMediaTemplate(template: string, context: LinkMediaTemplateContext): string {
  const replacements: Record<string, string> = {
    "media.kind": escapeHtml(context.kind),
    "media.url": escapeAttribute(context.url),
    "media.displayUrl": escapeAttribute(context.displayUrl),
    "media.hostLabel": escapeHtml(context.hostLabel),
    "media.title": escapeHtml(context.title),
    "media.description": escapeHtml(context.description),
  };

  return template.replace(/\[\[\s*([a-zA-Z0-9.]+)\s*\]\]/gu, (_fullMatch, token: string) => {
    if (token in replacements) {
      return replacements[token];
    }
    return "";
  });
}

function extractHostLabel(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    return url.hostname.replace(/^www\./i, "");
  } catch {
    return rawUrl;
  }
}

function resolveLinkCardTitle(url: string, urlCheck?: UrlCheckResult): string {
  return sanitizeLinkPreviewText(urlCheck?.linkTitle, 140) ?? "צפייה במקור";
}

function resolveLinkCardDescription(url: string, urlCheck?: UrlCheckResult): string {
  return (
    sanitizeLinkPreviewText(urlCheck?.linkDescription, 240) ??
    `פתיחת הקישור מאתר ${extractHostLabel(url)} בחלון חדש.`
  );
}

function collectContentUrls(parsed: ParsedLesson): string[] {
  const output: string[] = [];
  const seen = new Set<string>();

  for (const page of parsed.pages) {
    for (const block of page.contentBlocks) {
      for (const url of extractUrls(block.text)) {
        if (seen.has(url)) {
          continue;
        }
        seen.add(url);
        output.push(url);
      }
    }
  }

  return output;
}

function stripUrlsFromText(text: string): string {
  const matches = extractUrlMatches(text);
  if (matches.length === 0) {
    return text;
  }

  let cursor = 0;
  const parts: string[] = [];
  for (const match of matches) {
    if (match.start > cursor) {
      parts.push(text.slice(cursor, match.start));
    }
    parts.push(" ");
    cursor = Math.max(cursor, match.end);
  }
  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }

  return parts.join("");
}

function extractUrlMatches(text: string): UrlMatch[] {
  const matches: UrlMatch[] = [];
  URL_START_PATTERN.lastIndex = 0;

  let startMatch: RegExpExecArray | null;
  while ((startMatch = URL_START_PATTERN.exec(text)) !== null) {
    const start = startMatch.index;
    let index = start + startMatch[0].length;
    let end = index;

    while (index < text.length) {
      const char = text[index];
      if (URL_SAFE_CHAR_PATTERN.test(char)) {
        end = index + 1;
        index += 1;
        continue;
      }

      if (/\s/u.test(char)) {
        let next = index;
        while (next < text.length && /\s/u.test(text[next])) {
          next += 1;
        }
        if (next < text.length && URL_SAFE_CHAR_PATTERN.test(text[next])) {
          index = next;
          end = next;
          continue;
        }
      }

      break;
    }

    const rawCandidate = text.slice(start, end);
    const normalized = normalizeExtractedUrl(rawCandidate);
    if (!normalized) {
      URL_START_PATTERN.lastIndex = Math.max(index, start + 1);
      continue;
    }

    matches.push({ url: normalized, start, end });
    URL_START_PATTERN.lastIndex = Math.max(index, end);
  }

  return matches;
}

function normalizeExtractedUrl(raw: string): string | null {
  const noWhitespace = raw.replace(/\s+/g, "");
  const candidate = trimTrailingUrlPunctuation(noWhitespace);
  if (!candidate) {
    return null;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return candidate;
  } catch {
    return null;
  }
}

function trimTrailingUrlPunctuation(url: string): string {
  return url.replace(/[.,;:!?)}\]]+$/u, "");
}

async function resolveContentUrlTypeLookup(parsed: ParsedLesson): Promise<UrlTypeLookup> {
  const urls = collectContentUrls(parsed);
  if (urls.length === 0) {
    return new Map();
  }

  if (process.env.NODE_ENV === "test") {
    return new Map(urls.map((url) => [url, detectUrlTypeFallback(url)]));
  }

  const checks = await Promise.all(urls.map(async (url) => [url, await detectUrlType(url)] as const));
  return new Map(checks);
}

function transformDriveUrl(url: string): string {
  const driveMatch = url.match(/drive\.google\.com\/file\/d\/([^/]+)/i);
  if (!driveMatch?.[1]) {
    return url;
  }

  return `https://drive.google.com/uc?export=view&id=${driveMatch[1]}`;
}

function toEmbeddableIframeUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname;

    const videoEmbedUrl = toYouTubeEmbedUrl(rawUrl);
    if (videoEmbedUrl) {
      return videoEmbedUrl;
    }

    if (path.toLowerCase().endsWith(".pdf")) {
      return parsed.toString();
    }

    if (host === "drive.google.com") {
      const parts = path.split("/").filter(Boolean);
      const fileIndex = parts.indexOf("file");
      const docId = fileIndex >= 0 ? parts[fileIndex + 2] : null;
      if (parts[fileIndex + 1] === "d" && docId) {
        return `https://drive.google.com/file/d/${encodeURIComponent(docId)}/preview`;
      }
    }

    if (host === "docs.google.com") {
      if (path.includes("/document/d/")) {
        return rawUrl.replace(/\/(?:edit|view)(?:\?.*)?$/i, "/preview");
      }

      if (path.includes("/presentation/d/")) {
        return rawUrl.replace(/\/(?:edit|present|view)(?:\?.*)?$/i, "/embed");
      }

      if (path.includes("/spreadsheets/d/")) {
        const embedUrl = new URL(rawUrl);
        embedUrl.pathname = embedUrl.pathname.replace(/\/(?:edit|view)$/i, "/pubhtml");
        embedUrl.searchParams.set("widget", "true");
        embedUrl.searchParams.set("headers", "false");
        return embedUrl.toString();
      }

      if (path.includes("/forms/d/e/")) {
        return rawUrl.replace(/\/viewform(?:\?.*)?$/i, "/viewform?embedded=true");
      }
    }
  } catch {
    return null;
  }

  return null;
}

function detectUrlTypeFallback(rawUrl: string): UrlCheckResult {
  const finalUrl = transformDriveUrl(rawUrl);
  const iframeDisplayUrl = toEmbeddableIframeUrl(rawUrl) ?? toEmbeddableIframeUrl(finalUrl);
  const driveFileId = extractGoogleDriveFileId(rawUrl) ?? extractGoogleDriveFileId(finalUrl);
  if (isLikelyImageUrl(finalUrl) || driveFileId != null) {
    return {
      type: "image",
      finalUrl,
      contentType: null,
      embeddable: true,
      iframeDisplayUrl: null,
      imageDisplayUrl: driveFileId ? buildGoogleDriveThumbnailUrl(driveFileId) : finalUrl,
      linkTitle: null,
      linkDescription: null,
    };
  }
  if (isLikelyHtmlUrl(finalUrl)) {
    return {
      type: "html",
      finalUrl,
      contentType: null,
      embeddable: iframeDisplayUrl != null,
      iframeDisplayUrl,
      linkTitle: null,
      linkDescription: null,
    };
  }
  return {
    type: "other",
    finalUrl,
    contentType: null,
    embeddable: iframeDisplayUrl != null,
    iframeDisplayUrl,
    linkTitle: null,
    linkDescription: null,
  };
}

async function detectUrlType(inputUrl: string): Promise<UrlCheckResult> {
  const url = transformDriveUrl(inputUrl);
  if (!/^https?:\/\//i.test(url)) {
    return {
      type: "other",
      finalUrl: url,
      contentType: null,
      embeddable: false,
      iframeDisplayUrl: null,
      linkTitle: null,
      linkDescription: null,
    };
  }

  if (typeof fetch !== "function") {
    return detectUrlTypeFallback(url);
  }

  try {
    const probe = await probeUrlHead(url);
    if (!probe || !probe.contentType) {
      return detectUrlTypeFallback(url);
    }

    const { contentType, finalUrl, blocksFraming, blocksImageEmbedding, status } = probe;
    const iframeDisplayUrl =
      toEmbeddableIframeUrl(inputUrl) ??
      toEmbeddableIframeUrl(url) ??
      toEmbeddableIframeUrl(finalUrl);
    const normalizedContentType = contentType.toLowerCase();
    if (normalizedContentType.startsWith("image/")) {
      const driveFileId = extractGoogleDriveFileId(inputUrl) ?? extractGoogleDriveFileId(finalUrl);
      if (driveFileId) {
        const thumbnailUrl = buildGoogleDriveThumbnailUrl(driveFileId);
        const thumbnailProbe = await probeUrlHead(thumbnailUrl);
        if (
          thumbnailProbe?.contentType?.toLowerCase().startsWith("image/") &&
          !thumbnailProbe.blocksImageEmbedding
        ) {
          return {
            type: "image",
            finalUrl,
            contentType,
            embeddable: true,
            iframeDisplayUrl: null,
            imageDisplayUrl: thumbnailProbe.finalUrl,
            linkTitle: null,
            linkDescription: null,
          };
        }
      }

      if (!blocksImageEmbedding) {
        return {
          type: "image",
          finalUrl,
          contentType,
          embeddable: true,
          iframeDisplayUrl: null,
          imageDisplayUrl: finalUrl,
          linkTitle: null,
          linkDescription: null,
        };
      }

      return {
        type: "image",
        finalUrl,
        contentType,
        embeddable: false,
        iframeDisplayUrl: null,
        imageDisplayUrl: null,
        linkTitle: null,
        linkDescription: null,
      };
    }

    if (normalizedContentType.includes("text/html")) {
      const linkMetadata =
        blocksFraming && !iframeDisplayUrl && status < 400 ? await probeHtmlMetadata(finalUrl) : null;
      if (iframeDisplayUrl) {
        return {
          type: "html",
          finalUrl,
          contentType,
          embeddable: true,
          iframeDisplayUrl,
          linkTitle: null,
          linkDescription: null,
        };
      }

      if (blocksFraming) {
        return {
          type: "html",
          finalUrl,
          contentType,
          embeddable: false,
          iframeDisplayUrl: null,
          linkTitle: linkMetadata?.title ?? null,
          linkDescription: linkMetadata?.description ?? null,
        };
      }
      return {
        type: "html",
        finalUrl,
        contentType,
        embeddable: false,
        iframeDisplayUrl: null,
        linkTitle: null,
        linkDescription: null,
      };
    }

    return {
      type: "other",
      finalUrl,
      contentType,
      embeddable: iframeDisplayUrl != null,
      iframeDisplayUrl,
      linkTitle: null,
      linkDescription: null,
    };
  } catch {
    return detectUrlTypeFallback(url);
  }
}

type UrlHeadProbeResult = {
  status: number;
  finalUrl: string;
  contentType: string | null;
  blocksFraming: boolean;
  blocksImageEmbedding: boolean;
};

async function probeUrlHead(url: string): Promise<UrlHeadProbeResult | null> {
  if (typeof fetch !== "function") {
    return null;
  }

  const response = await fetch(url, {
    method: "HEAD",
    redirect: "follow",
    signal: AbortSignal.timeout(URL_DETECT_TIMEOUT_MS),
  });

  const finalUrl = response.url || url;
  const contentType = response.headers.get("content-type");
  const xFrameOptions = response.headers.get("x-frame-options")?.toLowerCase() ?? "";
  const contentSecurityPolicy = response.headers.get("content-security-policy")?.toLowerCase() ?? "";
  const crossOriginResourcePolicy = response.headers.get("cross-origin-resource-policy")?.toLowerCase() ?? "";
  const contentDisposition = response.headers.get("content-disposition")?.toLowerCase() ?? "";

  const blocksFraming =
    xFrameOptions.includes("deny") ||
    xFrameOptions.includes("sameorigin") ||
    /frame-ancestors\s+'none'/u.test(contentSecurityPolicy) ||
    /frame-ancestors\s+'self'/u.test(contentSecurityPolicy);
  const blocksImageEmbedding =
    crossOriginResourcePolicy.includes("same-origin") ||
    crossOriginResourcePolicy.includes("same-site") ||
    contentDisposition.includes("attachment");

  return {
    status: response.status,
    finalUrl,
    contentType,
    blocksFraming,
    blocksImageEmbedding,
  };
}

type HtmlLinkMetadata = {
  title: string | null;
  description: string | null;
};

async function probeHtmlMetadata(url: string): Promise<HtmlLinkMetadata | null> {
  if (typeof fetch !== "function") {
    return null;
  }

  const response = await fetch(url, {
    method: "GET",
    headers: {
      accept: "text/html,application/xhtml+xml",
    },
    redirect: "follow",
    signal: AbortSignal.timeout(URL_METADATA_TIMEOUT_MS),
  });

  if (!response.ok) {
    return null;
  }

  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("text/html")) {
    return null;
  }

  const html = await response.text();
  return extractHtmlLinkMetadata(html);
}

function extractHtmlLinkMetadata(html: string): HtmlLinkMetadata | null {
  const source = String(html ?? "");
  if (!source.trim()) {
    return null;
  }

  const title =
    extractMetaValue(source, ["og:title", "twitter:title", "title"]) ?? extractTitleTagValue(source);
  const description = extractMetaValue(source, ["og:description", "description", "twitter:description"]);

  if (!title && !description) {
    return null;
  }

  return {
    title: sanitizeLinkPreviewText(title, 140),
    description: sanitizeLinkPreviewText(description, 240),
  };
}

function extractMetaValue(html: string, keys: string[]): string | null {
  const lowerKeys = new Set(keys.map((key) => key.toLowerCase()));
  const tags = html.match(/<meta\b[^>]*>/giu) ?? [];
  for (const tag of tags) {
    const attributes = parseHtmlAttributes(tag);
    const lookupKeys = [
      attributes.property,
      attributes.name,
      attributes.itemprop,
    ]
      .map((value) => value?.toLowerCase().trim())
      .filter(Boolean);
    if (!lookupKeys.some((key) => lowerKeys.has(key!))) {
      continue;
    }

    const content = attributes.content;
    if (content) {
      return content;
    }
  }
  return null;
}

function extractTitleTagValue(html: string): string | null {
  const match = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/iu);
  return match?.[1] ? decodeHtmlText(match[1]) : null;
}

function parseHtmlAttributes(tag: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const attributePattern =
    /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gu;

  let match: RegExpExecArray | null = attributePattern.exec(tag);
  while (match) {
    const [, rawName, doubleQuoted, singleQuoted, bareValue] = match;
    const rawValue = doubleQuoted ?? singleQuoted ?? bareValue ?? "";
    attributes[rawName.toLowerCase()] = decodeHtmlText(rawValue);
    match = attributePattern.exec(tag);
  }

  return attributes;
}

function decodeHtmlText(value: string): string {
  return String(value ?? "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function sanitizeLinkPreviewText(value: string | null | undefined, maxLength: number): string | null {
  const normalized = decodeHtmlText(String(value ?? ""))
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) {
    return null;
  }

  if (/^(just a moment|attention required|access denied|403 forbidden)$/iu.test(normalized)) {
    return null;
  }

  if (normalized.length <= maxLength) {
    return normalized;
  }

  return `${normalized.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

function normalizeWhitespaceForPreview(value: string): string {
  return String(value ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function stripHtmlTags(html: string): string {
  return String(html ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&apos;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function toYouTubeEmbedUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl);
    const host = url.hostname.toLowerCase();

    const embedUrl = (id: string): string => {
      const embed = new URL(`https://www.youtube.com/embed/${id}`);
      for (const name of ["start", "end"]) {
        const value = url.searchParams.get(name);
        if (value && /^\d+$/u.test(value)) embed.searchParams.set(name, value);
      }
      return embed.href;
    };
    if (host.includes("youtu.be")) {
      const id = url.pathname.replace(/^\/+/, "").split("/")[0];
      return id ? embedUrl(id) : null;
    }

    if (host.includes("youtube.com")) {
      if (url.pathname.startsWith("/watch")) {
        const id = url.searchParams.get("v");
        return id ? embedUrl(id) : null;
      }
      const embedMatch = url.pathname.match(/^\/embed\/([^/?#]+)/);
      if (embedMatch?.[1]) {
        return embedUrl(embedMatch[1]);
      }
      const shortsMatch = url.pathname.match(/^\/shorts\/([^/?#]+)/);
      if (shortsMatch?.[1]) {
        return embedUrl(shortsMatch[1]);
      }
    }
  } catch {
    return null;
  }

  return null;
}

function isLikelyImageUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return /\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(url.pathname);
  } catch {
    return false;
  }
}

function isLikelyHtmlUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    const pathname = url.pathname.toLowerCase();
    if (pathname === "" || pathname === "/" || pathname.endsWith("/")) {
      return true;
    }
    if (/\.(png|jpe?g|gif|webp|svg|bmp|pdf|docx?|pptx?|xlsx?|zip|rar|7z|mp4|mp3|avi|mov|mkv)$/i.test(pathname)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function contentKindLabel(kind: ContentBlock["kind"] | "video"): string {
  if (kind === "video") {
    return "\u05d5\u05d9\u05d3\u05d0\u05d5";
  }
  if (kind === "title") {
    return "\u05db\u05d5\u05ea\u05e8\u05ea";
  }
  if (kind === "instructions") {
    return "\u05d4\u05e0\u05d7\u05d9\u05d5\u05ea";
  }
  if (kind === "source") {
    return "\u05de\u05e7\u05d5\u05e8";
  }
  if (kind === "body") {
    return "\u05ea\u05d5\u05db\u05df";
  }
  return "\u05dc\u05d0 \u05de\u05d6\u05d5\u05d4\u05d4";
}

type RenderParagraphGroupOptions = {
  preserveLists?: boolean;
  stripAnswerMarkerStyles?: boolean;
  preserveSemanticBold?: boolean;
};

function isPartOfMultiItemList(
  paragraphs: ParsedRawParagraph[],
  paragraphIndex: number,
): boolean {
  if (!paragraphs[paragraphIndex]?.isListItem) {
    return false;
  }

  return (
    paragraphs[paragraphIndex - 1]?.isListItem === true
    || paragraphs[paragraphIndex + 1]?.isListItem === true
  );
}

function renderParagraphGroupHtml(
  paragraphs: ParsedRawParagraph[],
  options: RenderParagraphGroupOptions = {},
): string {
  const htmlParts: string[] = [];
  let listOpen = false;
  const preserveLists = options.preserveLists !== false;

  for (const [paragraphIndex, paragraph] of paragraphs.entries()) {
    const body = renderParagraphInlineHtml(paragraph, {
      stripAnswerMarkerStyles: options.stripAnswerMarkerStyles === true,
      preserveSemanticBold: options.preserveSemanticBold === true,
    });
    if (!body) {
      continue;
    }

    if (preserveLists && isPartOfMultiItemList(paragraphs, paragraphIndex)) {
      if (!listOpen) {
        htmlParts.push("<ul>");
        listOpen = true;
      }
      htmlParts.push(`<li>${body}</li>`);
      continue;
    }

    if (listOpen) {
      htmlParts.push("</ul>");
      listOpen = false;
    }
    htmlParts.push(`<p>${body}</p>`);
  }

  if (listOpen) {
    htmlParts.push("</ul>");
  }

  return htmlParts.join("\n");
}

function renderWordSelectParagraphGroupHtml(
  paragraphs: ParsedRawParagraph[],
  answers: string[],
  options: { allowEmbeddedMatches?: boolean } = {},
): string {
  const htmlParts: string[] = [];
  let listOpen = false;

  for (const [paragraphIndex, paragraph] of paragraphs.entries()) {
    const textValue = String(paragraph.text ?? "").trim();
    if (isWordBankParagraph(textValue)) {
      continue;
    }
    let body = renderWordSelectParagraphInlineHtml(paragraph);
    if (!body) {
      continue;
    }

    body = markCorrectWordsWithDelimiters(body, answers, {
      allowEmbeddedMatches: options.allowEmbeddedMatches === true,
      removeMarkerSpans: true,
      delimitchars: "[]",
    });

    if (isPartOfMultiItemList(paragraphs, paragraphIndex)) {
      if (!listOpen) {
        htmlParts.push("<ul>");
        listOpen = true;
      }
      htmlParts.push(`<li>${body}</li>`);
      continue;
    }

    if (listOpen) {
      htmlParts.push("</ul>");
      listOpen = false;
    }
    htmlParts.push(`<p>${body}</p>`);
  }

  if (listOpen) {
    htmlParts.push("</ul>");
  }

  return htmlParts.join("\n");
}

function wordSelectParagraphContainsAnswer(
  paragraph: ParsedRawParagraph,
  answers: string[],
  allowEmbeddedMatches = false,
): boolean {
  const textValue = String(paragraph.text ?? "").trim();
  if (!textValue || isWordBankParagraph(textValue)) {
    return false;
  }

  const body = renderWordSelectParagraphInlineHtml(paragraph);
  if (!body) {
    return false;
  }

  const markedBody = markCorrectWordsWithDelimiters(body, answers, {
    allowEmbeddedMatches,
    removeMarkerSpans: true,
    delimitchars: "[]",
  });

  return /\[[^\]]+\]/u.test(markedBody);
}

type RenderRunOptions = {
  stripAnswerMarkerStyles?: boolean;
  preserveSemanticBold?: boolean;
};

function renderParagraphInlineHtml(paragraph: ParsedRawParagraph, options: RenderRunOptions = {}): string {
  if (paragraph.runs.length === 0) {
    return escapeHtml(paragraph.text).replace(/\n/g, "<br/>");
  }

  return paragraph.runs.map((run) => renderRunHtml(run, options)).join("");
}

function renderWordSelectParagraphInlineHtml(paragraph: ParsedRawParagraph): string {
  if (paragraph.runs.length === 0) {
    return escapeHtml(paragraph.text).replace(/\n/g, "<br/>");
  }

  return paragraph.runs.map((run) => renderWordSelectRunHtml(run)).join("");
}

function renderRunHtml(run: RunInfo, options: RenderRunOptions = {}): string {
  const text = escapeHtml(run.text).replace(/\t/g, "&emsp;").replace(/\n/g, "<br/>");
  if (!text) {
    return "";
  }

  const style = buildInlineStyle(run.style, options);
  const styledText = style ? `<span style="${escapeAttribute(style)}">${text}</span>` : text;
  const tooltip = String(run.tooltip ?? "").trim();
  if (!tooltip) {
    return styledText;
  }

  return `<span class="lesson-embed__tooltip" tabindex="0" title="${escapeAttribute(tooltip)}" data-tooltip="${escapeAttribute(tooltip)}">${styledText}</span>`;
}

function renderWordSelectRunHtml(run: RunInfo): string {
  // qtype_wordselect tokenizes the question body aggressively. Inline markup
  // like <strong>/<u>/<a> causes empty selectable spans and broken bracket
  // rendering, so keep the stem text-only inside each paragraph/list item.
  return escapeHtml(run.text).replace(/\t/g, "&emsp;").replace(/\n/g, "<br/>");
}

function buildInlineStyle(style: RunStyle, options: RenderRunOptions = {}): string {
  const css: string[] = [];
  const stripAnswerMarkerStyles = options.stripAnswerMarkerStyles === true;

  if (!stripAnswerMarkerStyles) {
    const foreground = normalizeColor(style.color);
    if (foreground) {
      css.push(`color:${foreground}`);
    }

    const background = normalizeColor(style.highlight) ?? normalizeColor(style.shading);
    if (background) {
      css.push(`background-color:${background}`);
    }
  }

  if (style.bold && (!stripAnswerMarkerStyles || options.preserveSemanticBold)) {
    css.push("font-weight:700");
  }
  if (style.italic) {
    css.push("font-style:italic");
  }

  const decorations: string[] = [];
  if (style.underline && style.underline.toLowerCase() !== "none" && !stripAnswerMarkerStyles) {
    decorations.push("underline");
  }
  if (style.strike) {
    decorations.push("line-through");
  }
  if (decorations.length > 0) {
    css.push(`text-decoration:${decorations.join(" ")}`);
  }

  // Paragraph containers already define RTL direction. Applying bidi
  // isolation to every Word run (often every word and every space) removes
  // normal line-break opportunities and can force the whole sentence wider
  // than the Moodle column.

  return css.join(";");
}

function normalizeColor(value: string | null): string | null {
  if (!value) {
    return null;
  }

  const normalized = value.trim().toLowerCase();
  if (!normalized || normalized === "auto" || normalized === "none" || normalized === "clear") {
    return null;
  }

  if (/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(normalized)) {
    return normalized;
  }
  if (/^[0-9a-f]{3}([0-9a-f]{3})?$/i.test(normalized)) {
    return `#${normalized}`;
  }
  if (normalized in COLOR_NAME_MAP) {
    return COLOR_NAME_MAP[normalized] || null;
  }
  return null;
}

function stripInlineTypographyStyles(html: string): string {
  return String(html ?? "").replace(/style="([^"]*)"/giu, (_match, cssValue: string) => {
    const cleanedStyle = String(cssValue ?? "")
      .replace(/(?:^|;)\s*font-family\s*:\s*[^;]+/giu, "")
      .replace(/(?:^|;)\s*font-size\s*:\s*[^;]+/giu, "")
      .replace(/;;+/g, ";")
      .replace(/^\s*;\s*|\s*;\s*$/g, "")
      .trim();

    return cleanedStyle ? `style="${escapeAttribute(cleanedStyle)}"` : "";
  });
}

function applyDefaultTypographyToBlockHtml(html: string): string {
  const cleaned = stripInlineTypographyStyles(sanitizeTrustedHtmlFragment(html));
  return cleaned.replace(/<(p|li|td|th|blockquote)(\s[^>]*)?>/giu, (_match, tagName: string, rawAttributes = "") => {
    const nextAttributes = appendStyleAttribute(rawAttributes, DEFAULT_INLINE_TYPOGRAPHY_STYLE);
    return `<${tagName}${nextAttributes}>`;
  });
}

function applyDefaultTypographyToInlineHtml(html: string): string {
  const cleaned = stripInlineTypographyStyles(sanitizeTrustedHtmlFragment(html)).trim();
  if (!cleaned) {
    return "";
  }

  return `<span style="${escapeAttribute(DEFAULT_INLINE_TYPOGRAPHY_STYLE)}">${cleaned}</span>`;
}

function appendStyleAttribute(rawAttributes: string, styleValue: string): string {
  const attributes = rawAttributes ?? "";
  const stylePattern = /\sstyle="([^"]*)"/iu;
  const styleMatch = attributes.match(stylePattern);
  if (styleMatch) {
    const existingStyle = styleMatch[1] ?? "";
    const combinedStyle = `${existingStyle.trim().replace(/\s*;\s*$/u, "")};${styleValue}`
      .replace(/^\s*;\s*/u, "")
      .trim();
    return attributes.replace(stylePattern, ` style="${escapeAttribute(combinedStyle)}"`);
  }

  return `${attributes} style="${escapeAttribute(styleValue)}"`;
}

function sanitizeTrustedHtmlFragment(html: string): string {
  return String(html ?? "")
    .replace(/<\s*(script|style|iframe|object|embed|form|input|button|textarea|select|option|link|meta|base)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/giu, "")
    .replace(/<\s*(script|style|iframe|object|embed|form|input|button|textarea|select|option|link|meta|base)\b[^>]*\/?\s*>/giu, "")
    .replace(/\s(?:on[a-z]+|id)\s*=\s*"[^"]*"/giu, "")
    .replace(/\s(?:on[a-z]+|id)\s*=\s*'[^']*'/giu, "")
    .replace(/\s(?:on[a-z]+|id)\s*=\s*[^\s>]+/giu, "")
    .replace(/\s(?:href|src)\s*=\s*"javascript:[^"]*"/giu, "")
    .replace(/\s(?:href|src)\s*=\s*'javascript:[^']*'/giu, "")
    .replace(/\s(?:href|src)\s*=\s*javascript:[^\s>]+/giu, "");
}

function removeInlineTypographyStyles(html: string): string {
  return String(html ?? "").replace(
    /\sstyle=(['"])([\s\S]*?)\1/giu,
    (_match, quote: string, styleValue: string) => {
      const cleaned = styleValue
        .split(";")
        .map((declaration) => declaration.trim())
        .filter(Boolean)
        .filter(
          (declaration) =>
            !/^(?:font-family|font-size|line-height|color)\s*:/iu.test(declaration),
        )
        .join(";");
      return cleaned ? ` style=${quote}${cleaned};${quote}` : "";
    },
  );
}

function removeSourceAuthoringStyles(html: string): string {
  return removeInlineTypographyStyles(html)
    .replace(/<\/?u\b[^>]*>/giu, "")
    .replace(
      /\sstyle=(['"])([\s\S]*?)\1/giu,
      (_match, quote: string, styleValue: string) => {
        const cleaned = styleValue
          .split(";")
          .map((declaration) => declaration.trim())
          .filter(Boolean)
          .filter(
            (declaration) =>
              !/^(?:background(?:-color)?|text-decoration|text-decoration-color)\s*:/iu.test(
                declaration,
              ),
          )
          .join(";");
        return cleaned ? ` style=${quote}${cleaned};${quote}` : "";
      },
    );
}

function markWordsWithDelimiters(text: string, words: string[]): string {
  let output = text;
  for (const word of uniqueNonEmpty(words).sort((a, b) => b.length - a.length)) {
    const escaped = escapeRegExp(word);
    const expression = new RegExp(`(^|[\\s"'.,;:!?()\\[\\]{}-])(${escaped})(?=$|[\\s"'.,;:!?()\\[\\]{}-])`, "giu");
    output = output.replace(expression, (_match, leading: string, value: string) => `${leading}[${value}]`);
  }
  return output;
}

function plainTextToParagraphHtml(value: string): string {
  const lines = String(value ?? "")
    .replace(/([^\r\n])[^\S\r\n]+(?=[•●○▪▫◦‣⁃]\s*)/gu, "$1\n")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return `<p style="${escapeAttribute(DEFAULT_INLINE_TYPOGRAPHY_STYLE)}">${escapeHtml(DEFAULT_QUESTION_TEXT)}</p>`;
  }

  return lines
    .map((line) => `<p style="${escapeAttribute(DEFAULT_INLINE_TYPOGRAPHY_STYLE)}">${escapeHtml(line)}</p>`)
    .join("\n");
}

function plainTextToInlineHtml(value: string): string {
  const text = escapeHtml(value ?? "");
  if (!text) {
    return "";
  }

  return `<span style="${escapeAttribute(DEFAULT_INLINE_TYPOGRAPHY_STYLE)}">${text}</span>`;
}

function plainTextToProfileInlineHtml(
  value: string,
  designProfile: TemplateDesignProfile,
): string {
  return designProfile === "bible"
    ? plainTextToBibleInlineHtml(value)
    : plainTextToInlineHtml(value);
}

function plainTextToBibleParagraphHtml(value: string): string {
  const lines = String(value ?? "")
    .replace(/([^\r\n])[^\S\r\n]+(?=[•●○▪▫◦‣⁃]\s*)/gu, "$1\n")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return `<p style="margin:0;">${escapeHtml(DEFAULT_QUESTION_TEXT)}</p>`;
  }

  return lines
    .map((line) => `<p style="margin:0 0 10px;">${escapeHtml(line)}</p>`)
    .join("\n");
}

function plainTextToBibleInlineHtml(value: string): string {
  const text = escapeHtml(value ?? "");
  return text ? `<span>${text}</span>` : "";
}

function uniqueNonEmpty(values: string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();

  for (const value of values) {
    const normalized = normalize(value);
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    result.push(value.trim());
  }
  return result;
}

function normalize(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function escapeCssString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeHtml(value: string): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeHtmlText(value: string): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
