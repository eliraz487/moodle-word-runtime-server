import type { ContentBlock, ParsedLesson } from "./types";

export type MarkerReadingSource = {
  pageNumber: number;
  block: ContentBlock;
  isMishna: boolean;
};

const key = (text: string) => text.normalize("NFD")
  .replace(/[\u0591-\u05c7]/gu, "")
  .replace(/[^\p{L}\p{N}]/gu, "");
const isHeading = (block: ContentBlock) => block.kind === "title"
  || ["pageTitle", "segmentTitle", "sectionTitle"].includes(block.presentation ?? "");

// Reading and recording tasks need their source on the current page, not only
// on an earlier marker page. Reuse source content, never answer/feedback fields.
export function withMishnaReadingContext(
  lesson: ParsedLesson,
  markerSources: MarkerReadingSource[] = [],
): ParsedLesson {
  const candidates: Array<{ pageNumber: number; title: string; block: ContentBlock }> = [];
  for (const page of lesson.pages) {
    const title = page.contentBlocks.filter(isHeading).map((block) => block.text).join(" ")
      || page.pageTitle || "";
    const blocks = page.contentBlocks.filter((block) => block.presentation === "mishnaSource");
    if (blocks.some((block) => key(block.text).length > 0)) {
      candidates.push({ pageNumber: page.pageNumber, title, block: {
        kind: "source", presentation: "mishnaSource", mergeBehavior: "separate",
        text: blocks.map((block) => block.text).join("\n"),
        formattedHtml: blocks.every((block) => block.formattedHtml?.trim())
          ? blocks.map((block) => block.formattedHtml).join("\n") : undefined,
        tooltips: blocks.flatMap((block) => block.tooltips ?? []),
        embeddedImages: blocks.flatMap((block) => block.embeddedImages ?? []),
      } });
    } else {
      for (const source of markerSources.filter((source) => source.pageNumber === page.pageNumber && source.isMishna)) {
        candidates.push({ pageNumber: page.pageNumber, title, block: source.block });
      }
    }
  }
  if (candidates.length === 0) return lesson;
  return { ...lesson, pages: lesson.pages.map((page) => {
    if (page.contentBlocks.some((block) => block.presentation === "mishnaSource" && key(block.text).length > 40)) return page;
    const prompts = page.questions.map((question) => question.questionText ?? "").join("\n")
      .replace(/משנה\s+תורה/gu, "");
    const title = page.contentBlocks.filter(isHeading).map((block) => block.text).join(" ")
      || page.pageTitle || "";
    const content = key(page.contentBlocks.map((block) => block.text).join(" "));
    const available = candidates.filter((candidate) => candidate.pageNumber <= page.pageNumber);
    const titleMatches = available.filter((candidate) => key(title) && key(candidate.title) === key(title));
    const quoted = available.filter((candidate) => (prompts.match(/["״“]([^"״”\n]{18,})/gu) ?? [])
      .some((quote) => key(quote).length > 15
        && key(candidate.block.text).includes(key(quote).slice(0, 24))));
    if (!/משנ[היות]/u.test(prompts) && !/משנה/u.test(title) && quoted.length === 0) return page;
    const selected = titleMatches.length > 0 ? titleMatches.slice(-1)
      : quoted.length > 0 ? quoted
        : available.slice(-1);
    const seen = new Set<string>();
    const missing = selected.filter((candidate) => {
      const sourceKey = key(candidate.block.text);
      if (content.includes(sourceKey) || seen.has(sourceKey)) return false;
      seen.add(sourceKey);
      return true;
    });
    if (missing.length === 0) return page;
    let index = 0;
    while (index < page.contentBlocks.length && isHeading(page.contentBlocks[index])) index += 1;
    for (const [blockIndex, block] of page.contentBlocks.entries()) {
      if (["earlyCommentary", "lateCommentary", "mishnaCommentary"].includes(block.presentation ?? "")
        && key(block.text).length > 20) index = blockIndex + 1;
    }
    return { ...page, contentBlocks: [
      ...page.contentBlocks.slice(0, index),
      ...missing.map((candidate) => ({ ...candidate.block, mergeBehavior: "separate" as const })),
      ...page.contentBlocks.slice(index),
    ] };
  }) };
}
