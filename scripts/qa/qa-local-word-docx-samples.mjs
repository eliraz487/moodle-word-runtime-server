import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseLessonDocx } from "../../src/word-lesson/parseLessonDocx.ts";
import { buildNewTemplateDocx } from "../../src/word-lesson/newTemplateDocx.ts";
import { ParsedLessonRenderService } from "../../src/render/parsed-lesson-render.service.ts";
import { TemplateSettingsService } from "../../src/render/template-settings.service.ts";

const inputDir = path.resolve(
  process.env.WORD_SAMPLE_QA_DIR ?? "output/qa/live/word-sample-source",
);
const outputDir = path.resolve(
  process.env.WORD_SAMPLE_QA_OUTPUT ?? path.join(inputDir, "qa-output"),
);
const designProfile = process.env.WORD_SAMPLE_DESIGN_PROFILE ?? "toshba";
const previewOnly = process.env.WORD_SAMPLE_PREVIEW_ONLY !== "false";

const files = (await readdir(inputDir))
  .filter((fileName) => /\.docx$/iu.test(fileName))
  .sort((left, right) => left.localeCompare(right, "he", { numeric: true }));

await mkdir(outputDir, { recursive: true });

const templateSettingsService = new TemplateSettingsService();
const renderService = new ParsedLessonRenderService(templateSettingsService);
const results = [];

function countEmbeddedImages(parsedLesson) {
  return parsedLesson.pages.reduce(
    (sum, page) =>
      sum +
      page.contentBlocks.reduce(
        (contentSum, block) => contentSum + (block.embeddedImages?.length ?? 0),
        0,
      ) +
      page.questions.reduce(
        (questionSum, question) =>
          questionSum + (question.raw?.embeddedImages?.length ?? 0),
        0,
      ),
    0,
  );
}

for (const [index, fileName] of files.entries()) {
  const buffer = await readFile(path.join(inputDir, fileName));
  const parsedLesson = await parseLessonDocx(buffer);
  const render = await renderService.render({
    designProfile,
    parsedLesson,
    previewOnly,
    resolveRemoteUrls: false,
  });
  const converted = await buildNewTemplateDocx(parsedLesson, fileName);
  const convertedParsedLesson = await parseLessonDocx(converted.buffer);
  const outputIndex = index + 1;

  await writeFile(
    path.join(outputDir, `parsed-${outputIndex}.json`),
    `${JSON.stringify(parsedLesson, null, 2)}\n`,
    "utf8",
  );
  await writeFile(
    path.join(outputDir, `render-${outputIndex}.json`),
    `${JSON.stringify(render, null, 2)}\n`,
    "utf8",
  );
  await writeFile(path.join(outputDir, `converted-${outputIndex}.docx`), converted.buffer);
  await writeFile(
    path.join(outputDir, `converted-parsed-${outputIndex}.json`),
    `${JSON.stringify(convertedParsedLesson, null, 2)}\n`,
    "utf8",
  );

  results.push({
    fileName,
    sourceFormat: parsedLesson.sourceFormat ?? "legacy-table",
    pageCount: parsedLesson.pages.length,
    questionCount: parsedLesson.pages.reduce(
      (sum, page) => sum + page.questions.length,
      0,
    ),
    contentBlockCount: parsedLesson.pages.reduce(
      (sum, page) => sum + page.contentBlocks.length,
      0,
    ),
    previewPageCount: render.previewPages.length,
    embeddedImageCount: countEmbeddedImages(parsedLesson),
    convertedEmbeddedImageCount: countEmbeddedImages(convertedParsedLesson),
    convertedIssueCount: converted.issueCount,
    diagnostics: render.diagnostics,
  });
}

const report = {
  generatedAt: new Date().toISOString(),
  inputDir,
  outputDir,
  designProfile,
  previewOnly,
  results,
};

await writeFile(
  path.join(outputDir, "sample-qa-summary.json"),
  `${JSON.stringify(report, null, 2)}\n`,
  "utf8",
);

console.log(JSON.stringify(report, null, 2));
