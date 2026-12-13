import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseLessonDocx } from "../../src/word-lesson/parseLessonDocx.ts";
import { mergeAdjacentContentBlocks } from "../../src/word-lesson/helpers.ts";

const configuredRoots = String(process.env.WORD_CONTENT_QA_PATHS ?? "")
  .split(path.delimiter)
  .map((entry) => entry.trim())
  .filter(Boolean);

if (configuredRoots.length === 0) {
  throw new Error(
    `WORD_CONTENT_QA_PATHS must contain one or more files or directories separated by ${path.delimiter}`,
  );
}

const outputDir = path.resolve(
  process.env.WORD_CONTENT_QA_OUTPUT ?? "output/qa/local-word-content-boundary-audit",
);
const supportedExtension = /\.(?:docx|docm)$/iu;
const skippedDirectoryNames = new Set([".git", "node_modules", "qa-output"]);

async function collectWordFiles(inputPath) {
  const inputStat = await stat(inputPath);
  if (inputStat.isFile()) {
    return supportedExtension.test(inputPath) && !path.basename(inputPath).startsWith("~$")
      ? [path.resolve(inputPath)]
      : [];
  }

  const files = [];
  for (const entry of await readdir(inputPath, { withFileTypes: true })) {
    if (entry.name.startsWith("~$")) {
      continue;
    }
    const entryPath = path.join(inputPath, entry.name);
    if (entry.isDirectory()) {
      if (!skippedDirectoryNames.has(entry.name)) {
        files.push(...await collectWordFiles(entryPath));
      }
      continue;
    }
    if (entry.isFile() && supportedExtension.test(entry.name)) {
      files.push(path.resolve(entryPath));
    }
  }
  return files;
}

function parsedPages(parsedLesson) {
  if (Array.isArray(parsedLesson.lessons) && parsedLesson.lessons.length > 0) {
    return parsedLesson.lessons.flatMap((lesson) => lesson.pages ?? []);
  }
  return parsedLesson.pages ?? [];
}

function normalizeText(value) {
  return String(value ?? "").replace(/\s+/gu, " ").trim();
}

function repeatedAdjacentLineCount(value) {
  const lines = String(value ?? "")
    .split(/\r?\n/gu)
    .map(normalizeText)
    .filter(Boolean);
  let count = 0;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index] === lines[index - 1]) {
      count += 1;
    }
  }
  return count;
}

function isExpectedBrokenFixture(filePath) {
  return /(?:samples-broken|broken[_-](?:url[_-])?\d+)/iu.test(filePath);
}

const files = [
  ...new Set((await Promise.all(configuredRoots.map(collectWordFiles))).flat()),
].sort((left, right) => left.localeCompare(right, "he", { numeric: true }));

await mkdir(outputDir, { recursive: true });

const results = [];
for (const filePath of files) {
  try {
    const parsedLesson = await parseLessonDocx(await readFile(filePath));
    const pages = parsedPages(parsedLesson);
    const metrics = {
      adjacentMixedDesignPairs: 0,
      automaticCompositions: 0,
      contentBlockCount: 0,
      embeddedImageCount: 0,
      lostContentFragments: 0,
      pageCount: pages.length,
      questionCount: 0,
      repeatedAdjacentLines: 0,
      tooltipCount: 0,
    };

    for (const page of pages) {
      const blocks = (page.contentBlocks ?? []).filter(
        (block) => normalizeText(block.text) || (block.embeddedImages?.length ?? 0) > 0,
      );
      const composed = mergeAdjacentContentBlocks(blocks);
      const composedText = normalizeText(composed.map((block) => block.text).join("\n"));

      metrics.contentBlockCount += blocks.length;
      metrics.questionCount += page.questions?.length ?? 0;
      metrics.automaticCompositions += Math.max(0, blocks.length - composed.length);

      blocks.forEach((block, blockIndex) => {
        const fragment = normalizeText(block.text);
        if (fragment && !composedText.includes(fragment)) {
          metrics.lostContentFragments += 1;
        }
        metrics.repeatedAdjacentLines += repeatedAdjacentLineCount(block.text);
        metrics.embeddedImageCount += block.embeddedImages?.length ?? 0;
        metrics.tooltipCount += block.tooltips?.length ?? 0;

        const previous = blocks[blockIndex - 1];
        if (previous && (previous.presentation ?? null) !== (block.presentation ?? null)) {
          metrics.adjacentMixedDesignPairs += 1;
        }
      });
    }

    results.push({
      filePath,
      status: "parsed",
      sourceFormat: parsedLesson.sourceFormat ?? "legacy-table",
      ...metrics,
    });
  } catch (error) {
    results.push({
      error: error instanceof Error ? error.message : String(error),
      expectedBrokenFixture: isExpectedBrokenFixture(filePath),
      filePath,
      status: "failed",
    });
  }
}

const parsedResults = results.filter((entry) => entry.status === "parsed");
const failedResults = results.filter((entry) => entry.status === "failed");
const report = {
  generatedAt: new Date().toISOString(),
  roots: configuredRoots,
  totals: {
    files: files.length,
    parsed: parsedResults.length,
    failed: failedResults.length,
    unexpectedFailures: failedResults.filter((entry) => !entry.expectedBrokenFixture).length,
    integrityFailures: parsedResults.reduce(
      (sum, entry) => sum + entry.lostContentFragments,
      0,
    ),
    documentsWithMixedAdjacentDesigns: parsedResults.filter(
      (entry) => entry.adjacentMixedDesignPairs > 0,
    ).length,
    documentsWithRepeatedAdjacentLines: parsedResults.filter(
      (entry) => entry.repeatedAdjacentLines > 0,
    ).length,
  },
  results,
};

await writeFile(
  path.join(outputDir, "content-boundary-audit.json"),
  `${JSON.stringify(report, null, 2)}\n`,
  "utf8",
);

console.log(JSON.stringify(report.totals, null, 2));

if (report.totals.unexpectedFailures > 0 || report.totals.integrityFailures > 0) {
  process.exitCode = 1;
}
