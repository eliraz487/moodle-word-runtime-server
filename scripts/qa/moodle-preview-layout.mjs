import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { buildModuleArtifactsFromParsedLesson } from "../../src/word-lesson/lessonModuleArtifacts.ts";

const output = new URL("../../output/qa/moodle-preview-layout/", import.meta.url);
await mkdir(output, { recursive: true });
const parsed = {
  sourceFormat: "bracket",
  meta: { unitName: "בדיקת פריסה", lessonName: "תוכן לצד שאלות", lessonNumber: "1", lessonType: null, cluster: null, pair: null },
  pages: [{
    pageNumber: 1, pageTitle: "עמוד משולב",
    contentBlocks: [{ kind: "body", presentation: "pageBody", text: "מקור הקריאה נשאר לצד השאלות בחלון מחשב." }],
    questions: [{ questionNumber: 1, questionType: "שאלה פתוחה", questionText: "מהי הטענה המרכזית של המקור?", sourceLink: null, parsed: {}, raw: { cellsText: [], tableIndex: 0, rowIndex: 0 } }],
  }],
};
const cases = [
  { name: "content-and-questions", parsed, split: true },
  { name: "content-only", parsed: { ...parsed, pages: [{ ...parsed.pages[0], questions: [] }] }, split: false },
];
const browser = await chromium.launch({ headless: true, ...(process.env.QA_BROWSER_PATH ? { executablePath: process.env.QA_BROWSER_PATH } : {}) });
const page = await browser.newPage();
const checks = [];
try {
  for (const testCase of cases) {
    const artifacts = buildModuleArtifactsFromParsedLesson(testCase.parsed, { designProfile: "literature", previewOnly: true });
    for (const width of [390, 640, 641, 768, 900, 980, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      await page.setContent(artifacts.pageEmbeds[0].html);
      const geometry = await page.evaluate(() => {
        const box = selector => document.querySelector(selector)?.getBoundingClientRect().toJSON() ?? null;
        return { content: box(".lesson-embed__content-column"), questions: box(".lesson-embed__questions-column"), scrollWidth: document.documentElement.scrollWidth };
      });
      assert(geometry.content, `${testCase.name} ${width}: content is present`);
      assert(geometry.scrollWidth <= width + 1, `${testCase.name} ${width}: no horizontal overflow`);
      if (testCase.split) {
        assert(geometry.questions, `${width}: questions are present`);
        if (width > 640) {
          assert(Math.abs(geometry.content.top - geometry.questions.top) < 1, `${width}: content and questions must start side by side`);
          assert(geometry.content.left >= geometry.questions.right, `${width}: RTL content belongs on the right`);
        } else {
          assert(geometry.questions.top >= geometry.content.bottom, `${width}: mobile stacks without overlap`);
        }
      } else {
        assert.equal(geometry.questions, null, `${width}: no empty questions column`);
      }
      checks.push({ name: testCase.name, width, geometry });
      if ([390, 900, 1280].includes(width)) await page.screenshot({ path: new URL(`${testCase.name}-${width}.png`, output).pathname.replace(/^\/(.:)/, "$1") });
    }
  }
} finally {
  await writeFile(new URL("report.json", output), JSON.stringify(checks, null, 2));
  await browser.close();
}
console.log(`PASS: ${checks.length} Moodle preview layout cases`);
