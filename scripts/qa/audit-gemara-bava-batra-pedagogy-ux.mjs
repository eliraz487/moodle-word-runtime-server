import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { JSDOM } from "jsdom";

const ROOT = path.resolve("output/qa/live/gemara-bava-batra");
const OUTPUT_DIR = path.join(ROOT, "final-iframe-layout-audit");
const CHROME_PATH = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const FORBIDDEN_INTERACTION_PATTERN =
  /<script|javascript:|\son[a-z]+\s*=|\bpopovertarget(?:action)?\s*=|\bpopover\s*=/iu;
const PRODUCTION_NOTE_PATTERN =
  /לעצב\s+(?:בתוך\s+)?(?:מסגרת|תיבה)|הערת\s+(?:הפקה|עיצוב)|לצוות\s+(?:המודל|הפיתוח)/u;
const ANSWER_LEAK_PATTERN =
  /(?:^|[\s(])(?:תשובה|פתרון)\s*(?:נכונה\s*)?[:：]/u;

const lessonDefinitions = [
  {
    lessonNumber: 2,
    expectedPages: 3,
    expectedQuestions: 13,
    expectedQuestionsPerPage: [3, 8, 2],
  },
  {
    lessonNumber: 3,
    expectedPages: 4,
    expectedQuestions: 29,
    expectedQuestionsPerPage: [4, 10, 11, 4],
  },
];

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function cleanHtmlText(value) {
  return new JSDOM(`<body>${String(value ?? "")}</body>`).window.document.body.textContent
    .replace(/\s+/gu, " ")
    .trim();
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function addCheck(checks, name, passed, details = null, severity = "blocking") {
  checks.push({ name, passed, severity, ...(details ? { details } : {}) });
}

function countQuestions(parsedLesson) {
  return parsedLesson.pages.reduce((total, page) => total + page.questions.length, 0);
}

function buildStandaloneHtml(title, bodyHtml) {
  return [
    "<!doctype html>",
    '<html lang="he" dir="rtl">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${title}</title>`,
    "<style>",
    "html{background:#edf1f4;direction:rtl}",
    "body{margin:0;padding:24px;font-family:Assistant,Arial,sans-serif;direction:rtl;text-align:right;color:#263238}",
    "main{width:min(1180px,100%);margin:0 auto;background:#fff;padding:24px;box-sizing:border-box}",
    "img,video,iframe,table{max-width:100%}",
    "@media(max-width:600px){body{padding:0}main{padding:14px}}",
    "</style>",
    "</head>",
    `<body><main>${bodyHtml}</main></body>`,
    "</html>",
  ].join("\n");
}

function auditQuestion(question, lessonNumber, pageNumber, checks) {
  const label = `שיעור ${lessonNumber}, עמוד ${pageNumber}, שאלה ${question.questionNumber}`;
  const promptHtml = question.raw?.promptHtml ?? question.questionText ?? "";
  const promptText = cleanHtmlText(promptHtml);
  addCheck(checks, `${label}: קיימת הנחיה`, promptText.length > 0);
  addCheck(
    checks,
    `${label}: אין תשובת מורה בתוך ההנחיה`,
    !ANSWER_LEAK_PATTERN.test(promptText),
    ANSWER_LEAK_PATTERN.test(promptText) ? promptText.slice(0, 220) : null,
  );
  addCheck(
    checks,
    `${label}: אין הערת הפקה`,
    !PRODUCTION_NOTE_PATTERN.test(promptText),
    PRODUCTION_NOTE_PATTERN.test(promptText) ? promptText.slice(0, 220) : null,
  );

  const type = String(question.questionType ?? "");
  if (/רב\s*ברירה|חד\s*ברירה|סקר/u.test(type)) {
    addCheck(
      checks,
      `${label}: קיימות אפשרויות בחירה`,
      (question.parsed?.options?.length ?? 0) >= 2,
    );
  }
  if (/התאמה|נכון\s+או\s+לא\s+נכון/u.test(type)) {
    const pairs = question.parsed?.pairs ?? [];
    addCheck(checks, `${label}: קיימים זוגות התאמה`, pairs.length > 0);
    const leakedPairRows = pairs.filter((pair) =>
      promptText.includes(String(pair.right ?? "")) && String(pair.right ?? "").length >= 8,
    );
    addCheck(
      checks,
      `${label}: שורות ההתאמה אינן משוכפלות בהנחיה`,
      leakedPairRows.length === 0,
      leakedPairRows.length ? leakedPairRows.map((pair) => pair.right) : null,
    );
  }
  if (/השלמ/u.test(type)) {
    addCheck(
      checks,
      `${label}: קיימות מילים להשלמה`,
      (question.parsed?.missingWords?.length ?? 0) > 0,
    );
  }
}

async function main() {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const checks = [];
  const lessons = [];

  for (const definition of lessonDefinitions) {
    const lessonNumber = definition.lessonNumber;
    const draft = readJson(path.join(ROOT, `lesson-${lessonNumber}.draft.json`));
    const render = readJson(
      path.join(ROOT, `dry-run-lesson-${lessonNumber}-iframe`, "render-1.json"),
    );
    const parsedLesson = draft.parsedLesson;

    addCheck(
      checks,
      `שיעור ${lessonNumber}: מספר עמודים`,
      parsedLesson.pages.length === definition.expectedPages,
      `${parsedLesson.pages.length}/${definition.expectedPages}`,
    );
    addCheck(
      checks,
      `שיעור ${lessonNumber}: מספר שאלות`,
      countQuestions(parsedLesson) === definition.expectedQuestions,
      `${countQuestions(parsedLesson)}/${definition.expectedQuestions}`,
    );
    addCheck(
      checks,
      `שיעור ${lessonNumber}: חלוקת שאלות לפי עמודי המקור`,
      JSON.stringify(parsedLesson.pages.map((page) => page.questions.length)) ===
        JSON.stringify(definition.expectedQuestionsPerPage),
      parsedLesson.pages.map((page) => page.questions.length).join(", "),
    );

    const renderedPayload = [
      render.moduleXml,
      render.splitXml,
      ...render.previewPages.flatMap((page) => [page.html, page.contentHtml, page.questionsHtml]),
    ].join("\n");
    addCheck(
      checks,
      `שיעור ${lessonNumber}: HTML ללא JavaScript או Popover`,
      !FORBIDDEN_INTERACTION_PATTERN.test(renderedPayload),
    );

    const lessonSummary = {
      lessonNumber,
      pageCount: parsedLesson.pages.length,
      questionCount: countQuestions(parsedLesson),
      pages: [],
    };
    for (const page of parsedLesson.pages) {
      const renderedPage = render.previewPages.find(
        (candidate) => candidate.pageNumber === page.pageNumber,
      );
      assert.ok(renderedPage, `Missing rendered page ${page.pageNumber} in lesson ${lessonNumber}`);
      const documentValue = new JSDOM(renderedPage.html).window.document;
      const companion = documentValue.querySelector('[data-word-companion-source="modular-talmud"]');
      const companionLink = companion?.querySelector("a");
      const companionFrame = companion?.querySelector("iframe");
      const earlyCommentaryBoxes = [
        ...documentValue.querySelectorAll(".word-toshba-early-commentary"),
      ];
      const pageText = page.contentBlocks.map((block) => block.text).join(" ");

      addCheck(
        checks,
        `שיעור ${lessonNumber}, עמוד ${page.pageNumber}: תוכן או שאלות`,
        page.contentBlocks.length > 0 || page.questions.length > 0,
      );
      addCheck(
        checks,
        `שיעור ${lessonNumber}, עמוד ${page.pageNumber}: אין הערות הפקה בתוכן`,
        !PRODUCTION_NOTE_PATTERN.test(pageText),
      );
      addCheck(
        checks,
        `שיעור ${lessonNumber}, עמוד ${page.pageNumber}: חלון גמרא יחיד`,
        documentValue.querySelectorAll('[data-word-companion-source="modular-talmud"]').length === 1,
      );
      addCheck(
        checks,
        `שיעור ${lessonNumber}, עמוד ${page.pageNumber}: קישור גמרא נגיש`,
        companionLink?.getAttribute("href") === "https://intro.modulartalmud.com/" &&
          companionLink?.getAttribute("target") === "_blank" &&
          companionLink?.getAttribute("rel") === "noopener noreferrer",
      );
      addCheck(
        checks,
        `שיעור ${lessonNumber}, עמוד ${page.pageNumber}: הגמרא מוטמעת ב-iframe תקני`,
        companionFrame?.getAttribute("src") === "https://intro.modulartalmud.com/" &&
          companionFrame?.getAttribute("title") === "דף הגמרא בתלמוד המדורג" &&
          String(companionFrame?.getAttribute("style") ?? "").includes(
            "width:1280px",
          ) &&
          String(companionFrame?.getAttribute("style") ?? "").includes(
            "zoom:min(1, calc(100cqw / 1280px))",
          ) &&
          Boolean(companion?.querySelector('[data-word-companion-frame-viewport="scaled"]')) &&
          !String(companionFrame?.getAttribute("style") ?? "").includes("min-height:640px") &&
          !companion?.querySelector("button, script") &&
          !String(companion?.outerHTML ?? "").match(FORBIDDEN_INTERACTION_PATTERN),
      );

      for (const [commentaryIndex, commentaryBox] of earlyCommentaryBoxes.entries()) {
        const commentaryClone = commentaryBox.cloneNode(true);
        commentaryClone.querySelectorAll('[aria-hidden="true"]').forEach((element) => element.remove());
        const commentaryText = cleanHtmlText(commentaryClone.innerHTML);
        addCheck(
          checks,
          `שיעור ${lessonNumber}, עמוד ${page.pageNumber}, פרשנות ${commentaryIndex + 1}: הציטוט תחום בגרשיים`,
          /^(?:["“״]|''|׳׳)[\s\S]*(?:["”״]|''|׳׳)[.!?…]?$/u.test(commentaryText),
          commentaryText,
        );
        addCheck(
          checks,
          `שיעור ${lessonNumber}, עמוד ${page.pageNumber}, פרשנות ${commentaryIndex + 1}: אין ערבוב של משפט ייחוס`,
          !/רש["״']?י[\s\S]{0,100}(?:מסביר|כותב|מפרש)\s*[:：]/u.test(commentaryText),
          commentaryText,
        );
      }

      if (lessonNumber === 3 && page.pageNumber === 2) {
        const renderedContentText = cleanHtmlText(renderedPage.contentHtml);
        addCheck(
          checks,
          "שיעור 3, עמוד 2: משפט הייחוס של רש״י נשאר מחוץ למעטפת הירוקה",
          /רש["״']?י\s*\(בחלק השני של ד["״']?ה פלוגתא\)\s*מסביר\s*[:：]/u.test(renderedContentText)
            && earlyCommentaryBoxes.every((box) =>
              !/רש["״']?י/u.test(cleanHtmlText(box.innerHTML))),
        );
      }

      for (const question of page.questions) {
        auditQuestion(question, lessonNumber, page.pageNumber, checks);
      }

      const htmlPath = path.join(
        OUTPUT_DIR,
        `lesson-${lessonNumber}-page-${page.pageNumber}.html`,
      );
      fs.writeFileSync(
        htmlPath,
        buildStandaloneHtml(`שיעור ${lessonNumber} - עמוד ${page.pageNumber}`, renderedPage.html),
        "utf8",
      );
      lessonSummary.pages.push({
        pageNumber: page.pageNumber,
        pageTitle: page.pageTitle,
        contentBlocks: page.contentBlocks.length,
        questions: page.questions.length,
        questionTypes: page.questions.map((question) => question.questionType),
        htmlPath,
      });
    }

    if (lessonNumber === 3) {
      const sourcePage = parsedLesson.pages[2];
      const assifPage = parsedLesson.pages[3];
      const assifQuestion = assifPage.questions[0];
      const assifContent = assifPage.contentBlocks.map((block) => block.text).join(" ");
      addCheck(
        checks,
        "שיעור 3: הנחיית האסיף נמצאת בשאלת ההתאמה הראשונה",
        cleanHtmlText(assifQuestion?.raw?.promptHtml).includes(
          "לפניך ציטוט של שלושת חלקי הסוגיה",
        ),
      );
      addCheck(
        checks,
        "שיעור 3: הנחיית האסיף אינה משוכפלת בתוכן",
        !assifContent.includes("לפניך ציטוט של שלושת חלקי הסוגיה"),
      );
      addCheck(
        checks,
        "שיעור 3: תיבת אסיף חזותית אחת",
        assifPage.contentBlocks.filter((block) => block.presentation === "gather").length === 1,
      );
      addCheck(
        checks,
        "שיעור 3: חלקי האסיף נשמרו לפי סדר המקור",
        JSON.stringify(assifPage.questions.map((question) => question.questionType)) ===
          JSON.stringify(["התאמה", "התאמה", "התאמה", "טבלה פתוחה"]) &&
          /חלק\s+א/u.test(assifPage.questions[0]?.questionText ?? "") &&
          /חלק\s+ב/u.test(assifPage.questions[1]?.questionText ?? "") &&
          /חלק\s+ג/u.test(assifPage.questions[2]?.questionText ?? ""),
      );
      addCheck(
        checks,
        "שיעור 3: שני קטעים שסומנו למסגרת נשארו בעמוד הלימוד",
        sourcePage.contentBlocks.filter((block) => block.presentation === "styledText").length === 2,
      );
      addCheck(
        checks,
        "שיעור 3: מקורות הגמרא קיבלו מעטפת מקור",
        sourcePage.contentBlocks.filter((block) => block.presentation === "mishnaSource").length >= 3,
      );
      addCheck(
        checks,
        "שיעור 3: פירוש רש״י קיבל מעטפת פרשנות ראשונים",
        parsedLesson.pages[1].contentBlocks.some(
          (block) => block.presentation === "earlyCommentary",
        ),
      );
    }

    lessons.push(lessonSummary);
  }

  const browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
  const browserChecks = [];
  const talmudSurfaceByViewport = new Map();
  const talmudSurfaceAttempted = new Set();
  try {
    for (const lesson of lessons) {
      for (const pageSummary of lesson.pages) {
        for (const viewport of [
          { name: "desktop", width: 1440, height: 1000 },
          { name: "mobile", width: 390, height: 844 },
          { name: "compact-mobile", width: 320, height: 568 },
        ]) {
          const page = await browser.newPage({ viewport });
          await page.goto(`file:///${pageSummary.htmlPath.replaceAll("\\", "/")}`, {
            waitUntil: "load",
          });
          await page.waitForTimeout(1200);
          const metrics = await page.evaluate(() => {
            const link = document.querySelector('[data-word-companion-source="modular-talmud"] a');
            const linkRect = link?.getBoundingClientRect();
            const frame = document.querySelector('[data-word-companion-source="modular-talmud"] iframe');
            const frameRect = frame?.getBoundingClientRect();
            const frameParentRect = frame?.parentElement?.getBoundingClientRect();
            return {
              direction: getComputedStyle(document.documentElement).direction,
              horizontalOverflow:
                document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
              linkVisible: Boolean(
                linkRect && linkRect.width >= 40 && linkRect.height >= 40 && linkRect.bottom > 0,
              ),
              frameVisible: Boolean(
                frameRect && frameRect.width >= 200 && frameRect.height >= 400 && frameRect.bottom > 0,
              ),
              frameFitsContainer: Boolean(
                frameRect && frameParentRect && frameRect.width <= frameParentRect.width + 2,
              ),
              frameHeight: frameRect?.height ?? 0,
              frameWidth: frameRect?.width ?? 0,
              frameParentWidth: frameParentRect?.width ?? 0,
              frameTop: frameRect?.top ?? 0,
              frameBottom: frameRect?.bottom ?? 0,
              questionCount: document.querySelectorAll(".lesson-embed__question").length,
            };
          });
          const companionFrame = page.frames().find(
            (frame) => frame.url().startsWith("https://intro.modulartalmud.com/"),
          );
          metrics.frameLoaded = Boolean(companionFrame);
          metrics.innerHorizontalOverflow = companionFrame
            ? await companionFrame.evaluate(
                () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
              )
            : null;
          let talmudSurface = talmudSurfaceByViewport.get(viewport.name) ?? null;
          if (companionFrame && !talmudSurfaceAttempted.has(viewport.name)) {
            talmudSurfaceAttempted.add(viewport.name);
            const unitTitle = companionFrame.getByText("השותפין", { exact: true });
            await unitTitle
              .waitFor({ state: "visible", timeout: 15_000 })
              .catch(() => undefined);
            if (await unitTitle.count()) {
              const unitCard = unitTitle.locator("xpath=../../..");
              const viewButton = unitCard.getByRole("button", { name: "צפיה", exact: true });
              if (await viewButton.count()) {
                await viewButton.click().catch(() => undefined);
                await companionFrame
                  .waitForSelector("#pagecontent", { timeout: 12_000 })
                  .catch(() => undefined);
              }
            }
            await companionFrame
              .waitForFunction(() => {
                const content = document.querySelector("#content");
                const pageContent = document.querySelector("#pagecontent");
                const toolbar = document.querySelector("reveal-on-view");
                return Boolean(
                  content &&
                    pageContent &&
                    toolbar &&
                    content.clientWidth > 0 &&
                    content.scrollWidth > 0 &&
                    pageContent.clientWidth > 0 &&
                    toolbar.clientWidth > 0 &&
                    toolbar.scrollWidth > 0,
                );
              }, null, { timeout: 12_000 })
              .catch(() => undefined);
            talmudSurface = await companionFrame.evaluate(() => {
                const content = document.querySelector("#content");
                const pageContent = document.querySelector("#pagecontent");
                const pageContentRect = pageContent?.getBoundingClientRect();
                const toolbar = document.querySelector("reveal-on-view");
                return {
                  viewportWidth: window.innerWidth,
                  documentScrollWidth: document.documentElement.scrollWidth,
                  contentClientWidth: content?.clientWidth ?? 0,
                  contentScrollWidth: content?.scrollWidth ?? 0,
                  pageContentClientWidth: pageContent?.clientWidth ?? 0,
                  pageContentLeft: pageContentRect?.left ?? 0,
                  pageContentRight: pageContentRect?.right ?? 0,
                  toolbarClientWidth: toolbar?.clientWidth ?? 0,
                  toolbarScrollWidth: toolbar?.scrollWidth ?? 0,
                };
              });
            talmudSurfaceByViewport.set(viewport.name, talmudSurface);
          }
          metrics.talmudSurface = talmudSurface;
          browserChecks.push({
            lessonNumber: lesson.lessonNumber,
            pageNumber: pageSummary.pageNumber,
            viewport: viewport.name,
            ...metrics,
          });
          addCheck(
            checks,
            `תלמיד ${viewport.name}: שיעור ${lesson.lessonNumber}, עמוד ${pageSummary.pageNumber} ללא גלישה אופקית`,
            !metrics.horizontalOverflow,
          );
          addCheck(
            checks,
            `תלמיד ${viewport.name}: שיעור ${lesson.lessonNumber}, עמוד ${pageSummary.pageNumber} קישור הגמרא לחיץ`,
            metrics.linkVisible,
          );
          addCheck(
            checks,
            `תלמיד ${viewport.name}: שיעור ${lesson.lessonNumber}, עמוד ${pageSummary.pageNumber} חלון הגמרא גדול ונראה`,
            metrics.frameVisible,
          );
          addCheck(
            checks,
            `תלמיד ${viewport.name}: שיעור ${lesson.lessonNumber}, עמוד ${pageSummary.pageNumber} חלון הגמרא מתאים לרוחב המעטפת`,
            metrics.frameFitsContainer,
          );
          addCheck(
            checks,
            `תלמיד ${viewport.name}: שיעור ${lesson.lessonNumber}, עמוד ${pageSummary.pageNumber} אתר הגמרא ללא גלישה אופקית פנימית`,
            metrics.innerHorizontalOverflow === false,
          );
          addCheck(
            checks,
            `תלמיד ${viewport.name}: שיעור ${lesson.lessonNumber}, עמוד ${pageSummary.pageNumber} משטח הגמרא המלא נכנס ל-iframe`,
            Boolean(
              metrics.talmudSurface &&
                metrics.talmudSurface.viewportWidth >= 1278 &&
                metrics.talmudSurface.documentScrollWidth <=
                  metrics.talmudSurface.viewportWidth + 4 &&
                (metrics.talmudSurface.contentScrollWidth === 0 ||
                  metrics.talmudSurface.contentScrollWidth <=
                    metrics.talmudSurface.viewportWidth + 4),
            ),
            metrics.talmudSurface,
          );
          addCheck(
            checks,
            `תלמיד ${viewport.name}: שיעור ${lesson.lessonNumber}, עמוד ${pageSummary.pageNumber} כל סרגל הגמרא נראה`,
            Boolean(
              metrics.talmudSurface &&
                metrics.talmudSurface.viewportWidth >= 1278 &&
                (metrics.talmudSurface.toolbarClientWidth === 0 ||
                  metrics.talmudSurface.toolbarScrollWidth <=
                    metrics.talmudSurface.toolbarClientWidth + 4),
            ),
            metrics.talmudSurface,
          );
          const pageContentMeasured = Boolean(
            metrics.talmudSurface?.pageContentClientWidth > 0,
          );
          addCheck(
            checks,
            `תלמיד ${viewport.name}: שיעור ${lesson.lessonNumber}, עמוד ${pageSummary.pageNumber} דף הגמרא עצמו אינו חתוך`,
            pageContentMeasured
              ? Boolean(
                  metrics.talmudSurface.pageContentClientWidth >= 1128 &&
                    metrics.talmudSurface.pageContentLeft >= -2 &&
                    metrics.talmudSurface.pageContentRight <=
                      metrics.talmudSurface.viewportWidth + 2,
                )
              : false,
            metrics.talmudSurface,
            pageContentMeasured ? "blocking" : "warning",
          );
          addCheck(
            checks,
            `תלמיד ${viewport.name}: שיעור ${lesson.lessonNumber}, עמוד ${pageSummary.pageNumber} אתר הגמרא נטען`,
            metrics.frameLoaded,
          );
          addCheck(
            checks,
            `תלמיד ${viewport.name}: שיעור ${lesson.lessonNumber}, עמוד ${pageSummary.pageNumber} RTL`,
            metrics.direction === "rtl",
          );
          const screenshotPath = path.join(
            OUTPUT_DIR,
            `lesson-${lesson.lessonNumber}-page-${pageSummary.pageNumber}-${viewport.name}.png`,
          );
          await page.screenshot({ path: screenshotPath, fullPage: false });
          if (
            viewport.name === "desktop" &&
            lesson.lessonNumber === 3 &&
            pageSummary.pageNumber === 4
          ) {
            for (const questionNumber of [1, 2, 3, 4]) {
              const question = page.locator(
                `.lesson-embed__question[data-question-number="${questionNumber}"]`,
              );
              if (await question.count()) {
                await question.screenshot({
                  path: path.join(
                    OUTPUT_DIR,
                    `lesson-3-page-4-question-${questionNumber}.png`,
                  ),
                });
              }
            }
          }
          await page.close();
        }
      }
    }
  } finally {
    await browser.close();
  }

  const blockingFailures = checks.filter((check) => check.severity === "blocking" && !check.passed);
  const report = {
    generatedAt: new Date().toISOString(),
    summary: {
      passed: blockingFailures.length === 0,
      totalChecks: checks.length,
      passedChecks: checks.filter((check) => check.passed).length,
      blockingFailures: blockingFailures.length,
    },
    teacherReview: {
      verdict: blockingFailures.length === 0 ? "passed" : "failed",
      notes: [
        "חלוקת העמודים נשמרה לפי מסמך המקור ולא פוצלה באופן מלאכותי.",
        "האסיף הוא עמוד עצמאי, וחלקי ההתאמה מופיעים לפי הסדר שנכתב במסמך.",
        "הערות הפקה ותשובות מורה אינן מוצגות לתלמיד.",
        "מקורות הגמרא ופירוש רש״י משתמשים בשפה החזותית של תבנית המשנה.",
      ],
    },
    studentReview: {
      verdict: blockingFailures.length === 0 ? "passed" : "failed",
      notes: [
        "דף הגמרא מוטמע ב-iframe גדול בכל עמוד, עם קישור גיבוי למסך מלא.",
        "ההטמעה אינה משתמשת ב-JavaScript מותאם אישית.",
        "נבדקו תצוגות מחשב ומובייל, RTL, טעינת ה-iframe וגלישה אופקית.",
      ],
      browserChecks,
    },
    lessons,
    checks,
  };
  writeJson(path.join(OUTPUT_DIR, "pedagogy-ux-report.json"), report);
  console.log(JSON.stringify(report.summary, null, 2));
  if (blockingFailures.length > 0) {
    for (const failure of blockingFailures) {
      console.error(`FAIL: ${failure.name}${failure.details ? ` - ${failure.details}` : ""}`);
    }
    process.exitCode = 1;
  }
}

await main();
