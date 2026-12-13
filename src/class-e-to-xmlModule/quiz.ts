// quiz.ts
export type CategoryPath = string;

export type HtmlString = string;

import type { AmericanQuestion } from "./americanQuestion";
import { DescriptionQuestion } from "./description";
import { EssayQuestion } from "./essay";
import { GapfillQuestion } from "./gapfill";
import { MatchingQuestion } from "./matching";
import { WordSelectQuestion } from "./wordselect";
import { DdwtosQuestion } from "./groupMatch";
import { DdmarkerQuestion } from "./ddmarker";
import type { MoeMarkerQuestion } from "./moemarker";

export type QuizItem =
  | AmericanQuestion
  | MatchingQuestion
  | DescriptionQuestion
  | EssayQuestion
  | WordSelectQuestion
  | GapfillQuestion
  | DdmarkerQuestion
  | DdwtosQuestion
  | MoeMarkerQuestion;

export type BuildQuizOptions = {
  categoryPath: CategoryPath; // קבוע אצלך
  includeCategoryHeader?: boolean; // default true
  appendedDescriptions?: Array<{
    html: string;
    idnumber: string;
    name: string;
  }>;
};

/**
 * Escapes characters that would otherwise break XML text nodes or attributes.
 * @param s Raw string value that should be made safe for XML output.
 * @returns The escaped XML-safe string.
 */
export function xmlEscapeText(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/**
 * Wraps HTML content in CDATA while safely splitting embedded `]]>` sequences.
 * @param s Raw HTML or text to include inside a CDATA section.
 * @returns A CDATA wrapper string ready for XML output.
 */
export function cdata(s: string): string {
  return `<![CDATA[${s.replaceAll("]]>", "]]]]><![CDATA[>")}]]>`;
}

/**
 * Formats a numeric value with a fixed number of decimal digits for Moodle XML fields.
 * @param n Numeric value to format.
 * @param digits Amount of fractional digits to keep in the output.
 * @returns The number rendered as a fixed-point string.
 */
export function num(n: number, digits = 7): string {
  return n.toFixed(digits);
}

/**
 * Renders the XML block that switches the current question category.
 * @param categoryPath Moodle category path to inject into the export.
 * @returns The category header XML fragment.
 */
export function renderCategoryHeader(categoryPath: string): string {
  return [
    `  <question type="category">`,
    `    <category><text>${xmlEscapeText(categoryPath)}</text></category>`,
    `  </question>`,
  ].join("\n");
}

/**
 * Serializes all quiz items into a single XML string without the outer `<quiz>` wrapper.
 * @param categoryPath Moodle category path passed into each item's serializer.
 * @param items Question models to render.
 * @returns The concatenated XML for all provided items.
 */
export function renderQuestionsXml(
  categoryPath: string,
  items: QuizItem[],
): string {
  return items.map((q) => q.toXml(categoryPath)).join("\n");
}

function fileExtensionForImageMimeType(mimeType: string): string {
  const extensions: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/bmp": "bmp",
    "image/svg+xml": "svg",
  };
  return extensions[mimeType.toLowerCase()] ?? "bin";
}

function embedDataUriImagesInQuestionXml(questionXml: string, questionIndex: number): string {
    if (!/<questiontext\b/iu.test(questionXml) || !/data:image\//iu.test(questionXml)) {
      return questionXml;
    }

    const files = new Map<string, { fileName: string; base64: string }>();
    const rewritten = questionXml.replace(
      /data:(image\/(?:png|jpeg|gif|webp|bmp|svg\+xml));base64,([A-Za-z0-9+/=\s]+)/giu,
      (dataUri, mimeType, rawBase64) => {
        const normalizedBase64 = String(rawBase64).replace(/\s+/gu, "");
        const existing = files.get(dataUri);
        if (existing) {
          return `@@PLUGINFILE@@/${existing.fileName}`;
        }
        const fileName = `word-image-${questionIndex}-${files.size + 1}.${fileExtensionForImageMimeType(mimeType)}`;
        files.set(dataUri, { fileName, base64: normalizedBase64 });
        return `@@PLUGINFILE@@/${fileName}`;
      },
    );

    if (files.size === 0) {
      return rewritten;
    }

    const fileXml = Array.from(files.values())
      .map(
        ({ fileName, base64 }) =>
          `      <file name="${xmlEscapeText(fileName)}" path="/" encoding="base64">${base64}</file>`,
      )
      .join("\n");
    const questionTextStart = rewritten.indexOf("<questiontext");
    const textEnd = rewritten.indexOf("</text>", questionTextStart);
    if (textEnd === -1) return rewritten;
    const insertion = textEnd + "</text>".length;
    return rewritten.slice(0, insertion) + `\n${fileXml}\n` + rewritten.slice(insertion);
}

/**
 * Builds the full Moodle XML document for the provided quiz items.
 * @param items Question models to include in the export.
 * @param opts XML generation options such as category path and category header inclusion.
 * @returns A complete XML document string ready to save as a Moodle import file.
 */
export function createModuleXml(
  items: QuizItem[],
  opts: BuildQuizOptions,
): string {
  const includeCategoryHeader = opts.includeCategoryHeader ?? true;

  const parts: string[] = [];
  parts.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  parts.push(`<quiz>`);

  if (includeCategoryHeader) {
    parts.push(renderCategoryHeader(opts.categoryPath));
  }

  // Process each model directly: matching a multi-megabyte image with a whole-XML
  // regular expression can exhaust V8's regexp stack.
  parts.push(items.map((item, index) =>
    embedDataUriImagesInQuestionXml(item.toXml(opts.categoryPath), index + 1),
  ).join("\n"));

  parts.push(`</quiz>`);
  return parts.join("\n");
}
