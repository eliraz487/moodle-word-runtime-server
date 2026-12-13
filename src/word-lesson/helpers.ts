import type {
  ContentBlock,
  LessonMeta,
  ParsedLesson,
  ParsedLessonFile,
  ParsedPage,
  ParsedQuestion,
} from "./types";

function normalizeContentBlockText(value: string): string {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

export function mergeContentBlockHtml(...blocks: ContentBlock[]): string | undefined {
  if (!blocks.some(block => block.formattedHtml?.trim())) return undefined;
  // Mixed formatted/plain blocks must retain both texts when the renderer prefers HTML.
  return blocks.map(block => block.formattedHtml?.trim() || String(block.text ?? "")
    .split(/\n/u).map(line => `<p>${line.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</p>`).join("\n"))
    .filter(Boolean).join("\n");
}

function isMergeablePageTextBlock(block: ContentBlock): boolean {
  return block.kind === "body" || block.kind === "instructions";
}

function shouldMergeContentBlock(
  previous: ContentBlock,
  current: ContentBlock,
): boolean {
  if (current.mergeBehavior === "separate") {
    return false;
  }
  if (current.mergeBehavior === "merge") {
    return true;
  }

  const hasSamePresentation = previous.presentation === current.presentation;
  if (!hasSamePresentation) {
    return false;
  }

  const isExactRepeat =
    previous.kind === current.kind &&
    normalizeContentBlockText(previous.text) === normalizeContentBlockText(current.text);
  return isExactRepeat || (
    isMergeablePageTextBlock(previous) &&
    isMergeablePageTextBlock(current)
  );
}

function mergeContentTooltips(
  ...groups: Array<ContentBlock["tooltips"]>
): NonNullable<ContentBlock["tooltips"]> | undefined {
  const merged: NonNullable<ContentBlock["tooltips"]> = [];
  const seen = new Set<string>();

  for (const tooltip of groups.flatMap((group) => group ?? [])) {
    const text = String(tooltip.text ?? "").replace(/\s+/g, " ").trim();
    const value = String(tooltip.tooltip ?? "").replace(/\s+/g, " ").trim();
    const key = `${text}\u0000${value}`;
    if (!text || !value || seen.has(key)) {
      continue;
    }
    seen.add(key);
    merged.push({ text, tooltip: value });
  }

  return merged.length > 0 ? merged : undefined;
}

function mergeEmbeddedImages(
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

export function mergeAdjacentContentBlocks(contentBlocks: ContentBlock[]): ContentBlock[] {
  const merged: ContentBlock[] = [];
  let hasAdjacentRenderableBlock = false;

  for (const block of contentBlocks) {
    const text = String(block.text ?? "").trim();
    if (!text && (block.embeddedImages?.length ?? 0) === 0 && !block.renderWhenEmpty) {
      hasAdjacentRenderableBlock = false;
      continue;
    }

    const current: ContentBlock = { ...block, text };
    const previous = hasAdjacentRenderableBlock ? merged.at(-1) : undefined;
    if (previous && shouldMergeContentBlock(previous, current)) {
      const isAutomaticExactRepeat =
        current.mergeBehavior !== "merge" &&
        previous.kind === current.kind &&
        previous.presentation === current.presentation &&
        normalizeContentBlockText(previous.text) === normalizeContentBlockText(current.text);
      previous.kind =
        current.mergeBehavior === "merge"
          ? previous.kind
          : previous.kind === "instructions" && current.kind === "instructions"
          ? "instructions"
          : "body";
      const formattedHtml = isAutomaticExactRepeat
        ? previous.formattedHtml || current.formattedHtml
        : mergeContentBlockHtml(previous, current);
      if (!isAutomaticExactRepeat) {
        previous.text = `${previous.text}\n\n${current.text}`;
      }
      previous.formattedHtml = formattedHtml;
      previous.renderWhenEmpty = previous.renderWhenEmpty || current.renderWhenEmpty;
      previous.tooltips = mergeContentTooltips(previous.tooltips, current.tooltips);
      previous.embeddedImages = mergeEmbeddedImages(
        previous.embeddedImages,
        current.embeddedImages,
      );
      hasAdjacentRenderableBlock = true;
      continue;
    }

    merged.push(current);
    hasAdjacentRenderableBlock = true;
  }

  return merged;
}

export type ParsedQuestionSummary = {
  id: string;
  index: number;
  pageNumber: number;
  pageTitle: string | null;
  questionIndex: number;
  questionNumber: number;
  questionText: string | null;
  questionType: string | null;
  sourceLink: string | null;
};

function normalizeLabel(value: string | null | undefined, fallback: string): string {
  const normalized = String(value ?? "").replace(/\s+/g, " ").trim();
  return normalized || fallback;
}

function buildQuestionSummaryTitle(question: ParsedQuestion): string {
  return normalizeLabel(question.questionText, `שאלה ${question.questionNumber}`);
}

export function toStandaloneParsedLesson(lesson: ParsedLessonFile): ParsedLesson {
  return {
    meta: lesson.meta,
    pages: lesson.pages,
    sourceFormat: lesson.sourceFormat,
  };
}

export function countLessonQuestions(parsedLesson: ParsedLesson): number {
  return parsedLesson.pages.reduce((total, page) => total + page.questions.length, 0);
}

export function buildParsedQuestionId(
  lessonId: string,
  pageNumber: number,
  questionIndex: number,
  questionNumber: number,
): string {
  return `${lessonId}:question:${pageNumber}:${questionIndex}:${questionNumber}`;
}

export function summarizeParsedLessonQuestions(
  lessonId: string,
  parsedLesson: ParsedLesson,
): ParsedQuestionSummary[] {
  const summaries: ParsedQuestionSummary[] = [];

  parsedLesson.pages.forEach((page) => {
    page.questions.forEach((question, questionIndex) => {
      summaries.push({
        id: buildParsedQuestionId(
          lessonId,
          page.pageNumber,
          questionIndex,
          question.questionNumber,
        ),
        index: summaries.length,
        pageNumber: page.pageNumber,
        pageTitle: page.pageTitle,
        questionIndex,
        questionNumber: question.questionNumber,
        questionText: question.questionText,
        questionType: question.questionType,
        sourceLink: question.sourceLink,
      });
    });
  });

  return summaries;
}

export function filterParsedLessonQuestions(
  parsedLesson: ParsedLesson,
  selectedQuestionIds: string[],
  lessonId: string,
): ParsedLesson {
  const selectedIds = new Set(selectedQuestionIds.map((entry) => entry.trim()).filter(Boolean));
  if (selectedIds.size === 0) {
    return parsedLesson;
  }

  const pages = parsedLesson.pages
    .map((page): ParsedPage | null => {
      const questions = page.questions.filter((question, questionIndex) =>
        selectedIds.has(
          buildParsedQuestionId(
            lessonId,
            page.pageNumber,
            questionIndex,
            question.questionNumber,
          ),
        ),
      );

      if (questions.length === 0) {
        return null;
      }

      return {
        ...page,
        questions,
      };
    })
    .filter((page): page is ParsedPage => page !== null);

  return {
    meta: parsedLesson.meta,
    pages,
    sourceFormat: parsedLesson.sourceFormat,
  };
}

export function buildParsedLessonLabel(meta: LessonMeta, fallback: string): string {
  const parts = [
    meta.lessonNumber ? `שיעור ${meta.lessonNumber}` : "",
    normalizeLabel(meta.lessonName, ""),
    normalizeLabel(meta.lessonType, ""),
  ].filter(Boolean);

  return parts.join(" | ") || fallback;
}
