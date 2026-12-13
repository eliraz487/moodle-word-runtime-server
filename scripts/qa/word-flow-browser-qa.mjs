import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "../..");
const outputDir = path.join(repoRoot, "output", "qa", "word-flow-browser-qa");
const baseUrl = process.env.WORD_FLOW_URL || "http://127.0.0.1:5174/word-flow";
const driveUrl =
  process.env.DRIVE_FOLDER_URL ||
  "https://drive.google.com/drive/u/0/folders/1zM2vjZR_m80K1fG6HF_eoPfYwZPZEKCN";

async function launchBrowser() {
  try {
    return await chromium.launch({ channel: "chrome", headless: true });
  } catch {
    return chromium.launch({ headless: true });
  }
}

function record(results, name, passed, details = "") {
  results.push({ name, passed, details });
}

async function waitForText(page, text, timeout = 30000) {
  await page.getByText(text, { exact: false }).first().waitFor({ timeout });
}

await mkdir(outputDir, { recursive: true });

const browser = await launchBrowser();
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
  locale: "he-IL",
  acceptDownloads: true,
});
const page = await context.newPage();
const results = [];
const consoleErrors = [];

page.on("console", (message) => {
  if (message.type() === "error") {
    consoleErrors.push(message.text());
  }
});
page.on("pageerror", (error) => {
  consoleErrors.push(error.message);
});
page.on("download", async (download) => {
  try {
    await download.delete();
  } catch {
    // Download cleanup is best-effort in QA.
  }
});

try {
  await page.goto(`${baseUrl}?stage=export`, { waitUntil: "networkidle" });
  const stageTitle = await page.locator(".product-flow__section-head h2").innerText();
  record(results, "removed export URL is coerced to lesson selection", /בחירת שיעור/.test(stageTitle), stageTitle);

  const nextDisabled = await page.getByRole("button", { name: /המשך לשלב הבא/ }).isDisabled();
  record(results, "next is disabled before source", nextDisabled);

  const lockedStageDisabled = await page.getByRole("button", { name: /אישור/ }).first().isDisabled();
  record(results, "rail approval is disabled before source", lockedStageDisabled);

  await page.getByPlaceholder("https://drive.google.com/drive/folders/...").fill("https://example.com/not-drive");
  await page.getByRole("button", { name: /טעינת רשימת שיעורים/ }).click();
  await waitForText(page, "קישור Drive לא תקין");
  record(results, "non-drive https URL shows invalid-drive copy", true);

  let delayedDriveRequest = false;
  const driveRouteHandler = async (route) => {
    try {
      if (!delayedDriveRequest) {
        delayedDriveRequest = true;
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      await route.continue();
    } catch (error) {
      if (!/already handled/i.test(error instanceof Error ? error.message : String(error))) {
        throw error;
      }
    }
  };
  await page.route("**/api/google-drive-source/parsed-folder", driveRouteHandler);

  await page.getByPlaceholder("https://drive.google.com/drive/folders/...").fill(driveUrl);
  await page.getByRole("button", { name: /טעינת רשימת שיעורים/ }).click();
  const loadingPanel = page.locator(".product-flow__loading-panel");
  let loadingStateObserved = false;
  let loadingText = "המקור הוחזר מיד מהמטמון";
  try {
    await loadingPanel.waitFor({ state: "visible", timeout: 3000 });
    const capturedLoadingText = await loadingPanel.textContent({ timeout: 1000 });
    if (capturedLoadingText) {
      loadingStateObserved = true;
      loadingText = capturedLoadingText;
    }
  } catch {
    loadingStateObserved = false;
  }
  record(
    results,
    "loading state hides fake zero metrics",
    !loadingStateObserved || !/0\s+עמודים|0\s+שאלות|לא נמצאו חסימות/.test(loadingText),
    loadingText.slice(0, 240),
  );

  await page.unroute("**/api/google-drive-source/parsed-folder", driveRouteHandler);
  await page.waitForFunction(
    () => /(?:\d+)\s+שאלות/.test(document.querySelector(".product-flow__summary")?.textContent ?? ""),
    null,
    { timeout: 60000 },
  );
  const summaryText = await page.locator(".product-flow__summary").innerText();
  const lessonMatch = summaryText.match(/(\d+)\s+שיעורים/);
  const pagesMatch = summaryText.match(/(\d+)\s+עמודים/);
  const resolvedPositiveCounts =
    Number.parseInt(lessonMatch?.[1] ?? "0", 10) > 0 &&
    Number.parseInt(pagesMatch?.[1] ?? "0", 10) > 0;
  record(results, "drive folder resolves with real counts", resolvedPositiveCounts, summaryText);

  const stageTitles = await page
    .locator(".product-flow__stage-button strong")
    .evaluateAll((elements) => elements.map((element) => element.textContent?.trim()));
  const expectedStageTitles = ["בחירת שיעור", "קריאת מסמך", "עמודים", "תבנית חדשה", "אישור"];
  record(
    results,
    "workflow has one ordered path without decision or standalone preview stages",
    JSON.stringify(stageTitles) === JSON.stringify(expectedStageTitles),
    stageTitles.join(" -> "),
  );

  const templateStageButtonBeforePages = page
    .locator(".product-flow__stage-button")
    .filter({ hasText: "תבנית חדשה" })
    .first();
  record(
    results,
    "new-template stage is locked until the pages stage is visited",
    await templateStageButtonBeforePages.isDisabled(),
  );

  await page.locator(".product-flow__footer-actions .product-flow__primary-button").click();
  await waitForText(page, "תצוגת עמודים מלאה");
  const pagesStageTitle = await page.locator(".product-flow__section-head h2").innerText();
  record(results, "reading continues to pages before the new template", /עמודים/.test(pagesStageTitle), pagesStageTitle);

  await page.locator(".product-flow__footer-actions .product-flow__primary-button").click();
  await waitForText(page, "מקור מול תוצר חדש");
  const templateDesignSelector = page
    .locator(".product-flow__comparison-template-fields label")
    .filter({ hasText: "תבנית עיצוב" })
    .locator("select");
  const integratedMoodlePageSelector = page.getByLabel("עמוד בתצוגת Moodle");
  await integratedMoodlePageSelector.waitFor({ timeout: 30000 });
  record(
    results,
    "design selection and Moodle preview are integrated into the new-template stage",
    (await templateDesignSelector.count()) === 1 &&
      !stageTitles.includes("עיצוב") &&
      !stageTitles.includes("תצוגת Moodle") &&
      (await integratedMoodlePageSelector.count()) === 1,
    `selector: ${await templateDesignSelector.count()}, stages: ${stageTitles.join(", ")}`,
  );
  const compareHeadCount = await page.locator(".product-flow__comparison-column-heads > div").count();
  const comparePageCount = await page.locator(".product-flow__comparison-page").count();
  record(
    results,
    "comparison shows one aligned page with two columns",
    compareHeadCount === 2 && comparePageCount === 1,
    `heads: ${compareHeadCount}, page titles: ${comparePageCount}`,
  );
  const comparisonSideRail = await page.locator(".product-flow__comparison-layout").evaluate((layout) => {
    const issues = layout.querySelector(".product-flow__comparison-issues");
    const documentPanel = layout.querySelector(".product-flow__comparison-document");
    if (!issues || !documentPanel) {
      return { beside: false, position: "missing", tracks: "" };
    }
    const issuesBounds = issues.getBoundingClientRect();
    const documentBounds = documentPanel.getBoundingClientRect();
    return {
      beside:
        Math.abs(issuesBounds.top - documentBounds.top) <= 2 &&
        issuesBounds.left >= documentBounds.right - 2,
      position: window.getComputedStyle(issues).position,
      tracks: window.getComputedStyle(layout).gridTemplateColumns,
    };
  });
  record(
    results,
    "review points stay in a sticky side rail beside the comparison",
    comparisonSideRail.beside && comparisonSideRail.position === "sticky",
    `tracks: ${comparisonSideRail.tracks}, position: ${comparisonSideRail.position}`,
  );
  await page.setViewportSize({ width: 740, height: 900 });
  await page.waitForTimeout(150);
  const mobileComparisonLayout = await page.locator(".product-flow__comparison-layout").evaluate((layout) => {
    const issues = layout.querySelector(".product-flow__comparison-issues");
    const documentPanel = layout.querySelector(".product-flow__comparison-document");
    if (!issues || !documentPanel) {
      return { stacked: false, overflow: Number.POSITIVE_INFINITY };
    }
    const issuesBounds = issues.getBoundingClientRect();
    const documentBounds = documentPanel.getBoundingClientRect();
    return {
      stacked: documentBounds.top >= issuesBounds.bottom - 2,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
  record(
    results,
    "comparison review rail stacks cleanly above the document on mobile",
    mobileComparisonLayout.stacked && mobileComparisonLayout.overflow <= 2,
    `overflow: ${mobileComparisonLayout.overflow}`,
  );
  await page.locator(".product-flow__comparison-layout").scrollIntoViewIfNeeded();
  await page.screenshot({
    path: path.join(outputDir, "word-flow-comparison-mobile.png"),
    fullPage: false,
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.waitForTimeout(150);

  const pageSelector = page.getByLabel("עמוד להשוואה");
  const pageOptionCount = await pageSelector.locator("option").count();
  const initialComparisonPage = await pageSelector.inputValue();
  record(results, "page selector exposes every parsed page", pageOptionCount >= 1, `pages: ${pageOptionCount}`);

  if (pageOptionCount > 1) {
    const alternatePage = initialComparisonPage === "0" ? "1" : "0";
    await pageSelector.selectOption(alternatePage);
    record(
      results,
      "page navigation swaps the compared page without rendering the whole document",
      (await pageSelector.inputValue()) === alternatePage && (await page.locator(".product-flow__comparison-page").count()) === 1,
    );
    await pageSelector.selectOption(initialComparisonPage);
  }

  const comparisonRows = await page.locator(".product-flow__comparison-paired-row").count();
  record(results, "source and target are aligned by rows", comparisonRows >= 2, `rows: ${comparisonRows}`);

  const editableFields = await page.locator(".product-flow__comparison-target-cell textarea, .product-flow__comparison-target-cell input, .product-flow__comparison-target-cell select").count();
  record(results, "target column exposes inline editors", editableFields > 0, `fields: ${editableFields}`);

  const contentDesignSelectors = page.getByLabel(/עיצוב תוכן .* ב-Moodle/);
  const contentDesignSelectorCount = await contentDesignSelectors.count();
  const regularTextOptions = page.locator(
    '.product-flow__comparison-target-cell select option[value="pageBody"]',
  );
  const contentConnectionGroups = page.locator(
    '.product-flow__content-connection-options[role="group"]',
  );
  const exactPreviewFrame = page.locator(".product-flow__moodle-page-iframe").first();
  await exactPreviewFrame.waitFor({ timeout: 30000 });
  const exactPreviewHtml = (await exactPreviewFrame.getAttribute("srcdoc")) ?? "";
  record(
    results,
    "content blocks expose their Moodle presentation and the exact worksheet renderer",
    contentDesignSelectorCount > 0 && exactPreviewHtml.length > 100,
    `selectors: ${contentDesignSelectorCount}, rendered HTML length: ${exactPreviewHtml.length}`,
  );
  record(
    results,
    "ordinary content has an explicit regular-text design",
    (await regularTextOptions.count()) > 0 &&
      (await regularTextOptions.first().innerText()).includes("טקסט רגיל"),
    `regular-text options: ${await regularTextOptions.count()}`,
  );

  if ((await contentConnectionGroups.count()) > 0) {
    const firstConnection = contentConnectionGroups.first();
    const connectionRow = firstConnection.locator("xpath=ancestor::*[contains(@class, 'product-flow__comparison-target-cell')][1]");
    const sourceRowsBefore = await page.locator(".product-flow__comparison-source-cell").count();
    const targetRowsBefore = await page.locator(".product-flow__comparison-target-cell").count();

    await firstConnection.getByRole("button", { name: "נפרד", exact: true }).click();
    const separatedStatus = await connectionRow.getByText("מוצג כמקטע עצמאי", { exact: true }).count();
    const separatedPressed = await firstConnection
      .getByRole("button", { name: "נפרד", exact: true })
      .getAttribute("aria-pressed");
    record(
      results,
      "content can be explicitly separated without deleting source boundaries",
      separatedStatus === 1 && separatedPressed === "true" &&
        (await page.locator(".product-flow__comparison-source-cell").count()) === sourceRowsBefore &&
        (await page.locator(".product-flow__comparison-target-cell").count()) === targetRowsBefore,
    );

    const htmlBeforeMerge = (await exactPreviewFrame.getAttribute("srcdoc")) ?? "";
    await firstConnection.getByRole("button", { name: "שילוב", exact: true }).click();
    await page.waitForFunction(
      ({ selector, previousHtml }) => document.querySelector(selector)?.getAttribute("srcdoc") !== previousHtml,
      { selector: ".product-flow__moodle-page-iframe", previousHtml: htmlBeforeMerge },
      { timeout: 30000 },
    );
    const mergedStatus = await connectionRow.getByText("מוצג יחד עם המקטע הקודם", { exact: true }).count();
    const mergedPressed = await firstConnection
      .getByRole("button", { name: "שילוב", exact: true })
      .getAttribute("aria-pressed");
    record(
      results,
      "content composition is an explicit reversible display choice",
      mergedStatus === 1 && mergedPressed === "true" &&
        (await page.locator(".product-flow__comparison-source-cell").count()) === sourceRowsBefore &&
        (await page.locator(".product-flow__comparison-target-cell").count()) === targetRowsBefore,
    );
    await page.locator(".product-flow__comparison-page").screenshot({
      path: path.join(outputDir, "word-flow-content-composition.png"),
    });
    const childDesignSelector = connectionRow.getByLabel(/עיצוב תוכן .* ב-Moodle/);
    const originalChildPresentation = await childDesignSelector.inputValue();
    const alternateChildPresentation = originalChildPresentation === "thought" ? "pageBody" : "thought";
    await childDesignSelector.selectOption(alternateChildPresentation);
    record(
      results,
      "changing the design of a composed child separates it before applying the new design",
      (await firstConnection.getByRole("button", { name: "נפרד", exact: true }).getAttribute("aria-pressed")) === "true" &&
        (await connectionRow.getByText("מוצג כמקטע עצמאי", { exact: true }).count()) === 1,
    );
    await childDesignSelector.selectOption(originalChildPresentation);
    await firstConnection.getByRole("button", { name: "לפי העיצוב", exact: true }).click();
  } else {
    record(results, "content can be explicitly separated without deleting source boundaries", false, "no adjacent content blocks");
    record(results, "content composition is an explicit reversible display choice", false, "no adjacent content blocks");
    record(results, "changing the design of a composed child separates it before applying the new design", false, "no adjacent content blocks");
  }

  if (contentDesignSelectorCount > 0) {
    const firstDesignSelector = contentDesignSelectors.first();
    const originalTemplateDesign = await templateDesignSelector.inputValue();
    if (originalTemplateDesign !== "bible") {
      const htmlBeforeProfileChange = (await exactPreviewFrame.getAttribute("srcdoc")) ?? "";
      await templateDesignSelector.selectOption("bible");
      await page.waitForFunction(
        ({ selector, previousHtml }) => document.querySelector(selector)?.getAttribute("srcdoc") !== previousHtml,
        { selector: ".product-flow__moodle-page-iframe", previousHtml: htmlBeforeProfileChange },
        { timeout: 30000 },
      );
    }
    const bibleContentValues = await firstDesignSelector.locator("option").evaluateAll(
      (options) => options.map((option) => option.value),
    );
    record(
      results,
      "Bible profile exposes only its supported content components",
      JSON.stringify(bibleContentValues) === JSON.stringify([
        "pageTitle",
        "sectionTitle",
        "pageBody",
        "styledText",
        "thought",
        "summary",
        "video",
        "audio",
        "scripture",
        "deepening",
        "table",
      ]),
      bibleContentValues.join(", "),
    );
    record(
      results,
      "automation editor shows the Word keyword for the selected component",
      (await firstDesignSelector.locator("xpath=following-sibling::*[contains(@class, 'product-flow__component-keyword')]").count()) === 1,
    );
    const originalPresentation = await firstDesignSelector.inputValue();
    const changedPresentation = originalPresentation === "scripture" ? "styledText" : "scripture";
    const htmlBeforeChange = (await exactPreviewFrame.getAttribute("srcdoc")) ?? "";
    await firstDesignSelector.selectOption(changedPresentation);
    await page.waitForFunction(
      ({ selector, previousHtml }) => document.querySelector(selector)?.getAttribute("srcdoc") !== previousHtml,
      { selector: ".product-flow__moodle-page-iframe", previousHtml: htmlBeforeChange },
      { timeout: 30000 },
    );
    const updatedPreviewHtml = (await exactPreviewFrame.getAttribute("srcdoc")) ?? "";
    const expectedClass = changedPresentation === "scripture" ? "word-bible-scripture" : "word-bible-styled-text";
    const exactPreviewUpdated = updatedPreviewHtml !== htmlBeforeChange && updatedPreviewHtml.includes(expectedClass);
    record(
      results,
      "changing a content presentation reruns the exact worksheet renderer",
      exactPreviewUpdated,
      `expected class: ${expectedClass}`,
    );
    await page.locator(".product-flow__moodle-preview").screenshot({
      path: path.join(outputDir, "word-flow-content-design-preview.png"),
    });
    await firstDesignSelector.selectOption(originalPresentation);
    if ((await templateDesignSelector.inputValue()) !== originalTemplateDesign) {
      await templateDesignSelector.selectOption(originalTemplateDesign);
    }
  }

  const detectedPresentations = new Set();
  for (let pageIndex = 0; pageIndex < pageOptionCount; pageIndex += 1) {
    await pageSelector.selectOption(String(pageIndex));
    await page.waitForTimeout(30);
    const pagePresentations = await page.locator("[data-content-presentation]").evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("data-content-presentation")).filter(Boolean),
    );
    pagePresentations.forEach((presentation) => detectedPresentations.add(presentation));
  }
  await pageSelector.selectOption(initialComparisonPage);
  record(
    results,
    "lesson content is classified into supported semantic designs",
    detectedPresentations.size > 0 &&
      [...detectedPresentations].every((presentation) => [
        "pageTitle",
        "sectionTitle",
        "pageBody",
        "instructions",
        "thought",
        "scripture",
        "commentary",
        "summary",
        "video",
        "link",
      ].includes(presentation)),
    [...detectedPresentations].join(", "),
  );

  const explicitIgnoreActions = await page.getByRole("button", { name: /לא להעביר/ }).count();
  record(results, "ignore actions explicitly say the item will not transfer", explicitIgnoreActions > 0, `actions: ${explicitIgnoreActions}`);

  const ignoreContentButton = page.getByRole("button", { name: "לא להעביר את התוכן" }).first();
  if (await ignoreContentButton.count()) {
    await ignoreContentButton.click();
    const omittedVisible = await page.getByText("התוכן לא יועבר לתוצר", { exact: true }).first().isVisible();
    record(results, "content can be excluded with an explicit reversible state", omittedVisible);
    await page.getByRole("button", { name: "החזרה לתוצר" }).first().click();
    record(
      results,
      "excluded content can be restored",
      (await page.getByText("התוכן לא יועבר לתוצר", { exact: true }).count()) === 0,
    );
  }

  await page.getByRole("button", { name: "רק פערים" }).click();
  const issuesModeActive = await page.getByRole("button", { name: "רק פערים" }).evaluate((element) => element.classList.contains("is-active"));
  record(results, "issues-only filter is interactive", issuesModeActive);
  await page.getByRole("button", { name: "כל הרכיבים", exact: true }).click();

  await page.waitForTimeout(250);

  const issueJumpActions = await page.getByRole("button", { name: /מעבר לשדה/ }).count();
  const openIssueText = await page.locator(".product-flow__comparison-issues").innerText();
  record(
    results,
    "issues are attached to the current page and can jump to the field",
    issueJumpActions > 0 || /אין פערים פתוחים בעמוד/.test(openIssueText),
    `jump actions: ${issueJumpActions}`,
  );

  await page.screenshot({
    path: path.join(outputDir, "word-flow-comparison-desktop.png"),
    fullPage: true,
  });
  await page.screenshot({
    path: path.join(outputDir, "word-flow-comparison-viewport.png"),
  });

  const pagesStageButton = page
    .locator(".product-flow__stage-button")
    .filter({ hasText: "עמודים" })
    .first();
  await pagesStageButton.click();
  await waitForText(page, "תצוגת עמודים מלאה");

  const nextFromPages = page.getByRole("button", { name: /המשך לשלב הבא/ });
  record(
    results,
    "pages can continue to the new-template workbench while document issues remain visible",
    !(await nextFromPages.isDisabled()),
  );

  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await nextFromPages.click();
  await page.waitForFunction(() => window.scrollY <= 1, null, { timeout: 5000 });
  const templateStageTitle = await page.locator(".product-flow__section-head h2").innerText();
  record(
    results,
    "next from pages opens the new-template stage",
    /תבנית חדשה/.test(templateStageTitle),
    templateStageTitle,
  );
  record(
    results,
    "stage navigation returns the workspace to the top of the page",
    (await page.evaluate(() => window.scrollY)) <= 1,
  );

  const moodlePageSelector = page.getByLabel("עמוד בתצוגת Moodle");
  const comparisonPageSelector = page.getByLabel("עמוד להשוואה");
  await moodlePageSelector.waitFor({ timeout: 30000 });
  await comparisonPageSelector.waitFor({ timeout: 30000 });
  await page.locator(".product-flow__moodle-page-iframe").waitFor({ timeout: 30000 });
  const moodlePageOptionCount = await moodlePageSelector.locator("option").count();
  const initialMoodlePage = await moodlePageSelector.inputValue();
  record(
    results,
    "new-template stage includes Moodle page navigation and one active rendered page",
    moodlePageOptionCount >= 1 && (await page.locator(".product-flow__moodle-page-iframe").count()) === 1,
    `pages: ${moodlePageOptionCount}`,
  );

  if (moodlePageOptionCount > 1) {
    await page.getByRole("button", { name: "העמוד הבא בתצוגת Moodle" }).click();
    const previewSelectedPage = await moodlePageSelector.inputValue();
    await page.waitForFunction(
      (expectedPage) =>
        document.querySelector(".product-flow__comparison-page-navigation select")?.value ===
        expectedPage,
      previewSelectedPage,
      { timeout: 5000 },
    );
    record(
      results,
      "Moodle preview next-page control changes the active page",
      previewSelectedPage !== initialMoodlePage,
    );
    record(
      results,
      "Moodle preview navigation synchronizes the comparison page",
      (await comparisonPageSelector.inputValue()) === previewSelectedPage,
    );

    await comparisonPageSelector.selectOption(initialMoodlePage);
    await page.waitForFunction(
      (expectedPage) =>
        document.querySelector('[aria-label="עמוד בתצוגת Moodle"]')?.value === expectedPage,
      initialMoodlePage,
      { timeout: 5000 },
    );
    record(
      results,
      "comparison navigation synchronizes the Moodle preview page",
      (await moodlePageSelector.inputValue()) === initialMoodlePage,
    );
  }

  let previewReviewFixtureCreated = false;
  let previewReviewOriginalContent = null;
  if ((await page.locator(".product-flow__comparison-issue").count()) === 0) {
    const contentEditor = page.locator(".product-flow__comparison-content-editor textarea").first();
    if ((await contentEditor.count()) > 0) {
      previewReviewOriginalContent = await contentEditor.inputValue();
      await contentEditor.fill(`${previewReviewOriginalContent}\nא ב ג`);
      await page.locator(".product-flow__comparison-issue").first().waitFor({ timeout: 5000 });
      previewReviewFixtureCreated = true;
    }
  }
  const expectedPopupReviewPointCount = await page.locator(".product-flow__comparison-issue").count();
  const comparisonIssueListOverflow = await page
    .locator(".product-flow__comparison-issue-list")
    .first()
    .evaluate((element) => window.getComputedStyle(element).overflowY);
  record(
    results,
    "comparison review rail has independent vertical scrolling",
    comparisonIssueListOverflow === "auto" || comparisonIssueListOverflow === "scroll",
    comparisonIssueListOverflow,
  );

  const popupPromise = context.waitForEvent("page");
  await page.getByRole("button", { name: "פתיחה בחלון נפרד" }).click();
  const previewPopup = await popupPromise;
  await previewPopup.getByLabel("עמוד בתצוגת Moodle").waitFor({ timeout: 10000 });
  record(
    results,
    "Moodle preview opens in an independent navigable window",
    (await previewPopup.getByLabel("עמוד בתצוגת Moodle").locator("option").count()) === moodlePageOptionCount &&
      (await previewPopup.locator("iframe").count()) === 1,
  );

  record(
    results,
    "opening the independent window removes the entire duplicate preview from the main screen",
    (await page.locator(".product-flow__moodle-page-iframe").count()) === 0 &&
      (await page.locator("#moodle-preview-in-template").count()) === 0,
  );

  const popupReviewPanel = previewPopup.getByLabel("נקודות לבדיקה בעמוד");
  record(
    results,
    "independent Moodle preview includes page-specific review points",
    (await popupReviewPanel.count()) === 1 &&
      (await popupReviewPanel.getByText("נקודות לבדיקה", { exact: true }).count()) === 1 &&
      (expectedPopupReviewPointCount === 0 ||
        (await previewPopup.locator("[data-preview-issue-key]").count()) > 0),
    `expected review points: ${expectedPopupReviewPointCount}`,
  );

  const previewTargets = previewPopup
    .frameLocator('iframe[title="תצוגת עמוד Moodle"]')
    .locator("[data-word-flow-preview-target]");
  await previewTargets.first().waitFor({ timeout: 10000 });
  const firstPreviewTarget = previewTargets.first();
  const outlineBeforeHover = await firstPreviewTarget.evaluate(
    (element) => window.getComputedStyle(element).outlineStyle,
  );
  await firstPreviewTarget.hover();
  const outlineAfterHover = await firstPreviewTarget.evaluate(
    (element) => window.getComputedStyle(element).outlineStyle,
  );
  record(
    results,
    "preview components reveal their clickable state only on hover",
    outlineBeforeHover !== "solid" && outlineAfterHover === "solid",
    `before: ${outlineBeforeHover}, after: ${outlineAfterHover}`,
  );

  const previewQuestionTarget = previewPopup
    .frameLocator('iframe[title="תצוגת עמוד Moodle"]')
    .locator(".lesson-embed__question[data-word-flow-preview-target]")
    .first();
  const hasPreviewQuestionTarget = (await previewQuestionTarget.count()) > 0;
  const selectedPopupPageBeforeTargetClick = await previewPopup
    .getByLabel("עמוד בתצוגת Moodle")
    .inputValue();
  const selectedQuestionNumber = hasPreviewQuestionTarget
    ? await previewQuestionTarget.getAttribute("data-question-number")
    : null;
  await (hasPreviewQuestionTarget ? previewQuestionTarget : firstPreviewTarget).click({ position: { x: 8, y: 8 } });
  await page.waitForFunction(
    (expectedPage) =>
      document.querySelector(".product-flow__comparison-page-navigation select")?.value === expectedPage,
    selectedPopupPageBeforeTargetClick,
    { timeout: 5000 },
  );
  const selectedComponentIsVisible = await page.evaluate((questionNumber) => {
    const selector = questionNumber
      ? `[id$="-question-${questionNumber}"]`
      : ".product-flow__comparison-page";
    const element = document.querySelector(selector);
    if (!element) {
      return false;
    }
    const bounds = element.getBoundingClientRect();
    return bounds.bottom > 0 && bounds.top < window.innerHeight;
  }, selectedQuestionNumber);
  record(
    results,
    "clicking a preview component opens the matching component in comparison",
    selectedComponentIsVisible,
    selectedQuestionNumber ? `question: ${selectedQuestionNumber}` : "page content",
  );

  let popupIssueButtons = previewPopup.locator("[data-preview-issue-key]");
  if ((await popupIssueButtons.count()) === 0 && moodlePageOptionCount > 1) {
    const popupPageSelector = previewPopup.getByLabel("עמוד בתצוגת Moodle");
    for (let pageIndex = 0; pageIndex < moodlePageOptionCount; pageIndex += 1) {
      await popupPageSelector.selectOption(String(pageIndex));
      popupIssueButtons = previewPopup.locator("[data-preview-issue-key]");
      if ((await popupIssueButtons.count()) > 0) {
        break;
      }
    }
  }
  if ((await popupIssueButtons.count()) > 0) {
    await popupIssueButtons.first().click();
    await page.locator(".product-flow__comparison-issue.is-focused").first().waitFor({ timeout: 5000 });
  }
  record(
    results,
    "review points in the preview jump to and focus the matching comparison issue",
    (expectedPopupReviewPointCount === 0 && (await popupIssueButtons.count()) === 0) ||
      ((await popupIssueButtons.count()) > 0 &&
        (await page.locator(".product-flow__comparison-issue.is-focused").count()) > 0),
    `review points: ${await popupIssueButtons.count()}`,
  );

  if (moodlePageOptionCount > 1) {
    const popupPageSelector = previewPopup.getByLabel("עמוד בתצוגת Moodle");
    const popupCurrentPage = await popupPageSelector.inputValue();
    const popupNextPage = popupCurrentPage === "0" ? "1" : "0";
    await popupPageSelector.selectOption(popupNextPage);
    await page.waitForFunction(
      (expectedPage) =>
        document.querySelector(".product-flow__comparison-page-navigation select")?.value ===
        expectedPage,
      popupNextPage,
      { timeout: 5000 },
    );
    record(
      results,
      "page navigation in the independent window synchronizes the comparison page",
      (await popupPageSelector.inputValue()) === popupNextPage &&
        (await comparisonPageSelector.inputValue()) === popupNextPage,
    );
  }

  const templateBeforeLiveUpdate = await templateDesignSelector.inputValue();
  const alternateTemplate = templateBeforeLiveUpdate === "bible" ? "literature" : "bible";
  const popupHtmlBeforeLiveUpdate = (await previewPopup.locator("iframe").getAttribute("srcdoc")) ?? "";
  const livePreviewStartedAt = Date.now();
  await templateDesignSelector.selectOption(alternateTemplate);
  record(
    results,
    "independent preview remains visible while a live render is in progress",
    (await page.locator(".product-flow__moodle-page-iframe").count()) === 0 &&
      (await page.locator("#moodle-preview-in-template").count()) === 0 &&
      (await previewPopup.locator("iframe").isVisible()),
  );
  await previewPopup.waitForFunction(
    (previousHtml) => document.querySelector("iframe")?.getAttribute("srcdoc") !== previousHtml,
    popupHtmlBeforeLiveUpdate,
    { timeout: 30000 },
  );
  const livePreviewElapsedMs = Date.now() - livePreviewStartedAt;
  record(
    results,
    "live preview update completes without a noticeable multi-second delay",
    livePreviewElapsedMs < 2500,
    `${livePreviewElapsedMs}ms`,
  );
  const updatedPopupHtml = (await previewPopup.locator("iframe").getAttribute("srcdoc")) ?? "";
  record(
    results,
    "live render updates the independent preview without recreating a main-screen iframe",
    updatedPopupHtml !== popupHtmlBeforeLiveUpdate &&
      (await page.locator(".product-flow__moodle-page-iframe").count()) === 0,
  );
  await page.screenshot({
    path: path.join(outputDir, "word-flow-live-preview-main.png"),
  });
  await previewPopup.screenshot({
    path: path.join(outputDir, "word-flow-live-preview-window.png"),
  });
  await previewPopup.close();
  await page.locator(".product-flow__moodle-page-iframe").waitFor({ timeout: 5000 });
  record(
    results,
    "closing the independent window restores the latest preview on the main screen",
    ((await page.locator(".product-flow__moodle-page-iframe").getAttribute("srcdoc")) ?? "") === updatedPopupHtml,
  );
  if (previewReviewFixtureCreated && previewReviewOriginalContent !== null) {
    await page.locator(".product-flow__comparison-content-editor textarea").first().fill(
      previewReviewOriginalContent,
    );
  }
  await templateDesignSelector.selectOption(templateBeforeLiveUpdate);

  const fullscreenButton = page.getByRole("button", { name: "פתיחה במסך מלא" });
  await fullscreenButton.click();
  let fullscreenActive = false;
  try {
    await page.waitForFunction(() => Boolean(document.fullscreenElement), null, { timeout: 5000 });
    fullscreenActive = true;
  } catch {
    fullscreenActive = false;
  }
  record(results, "Moodle preview opens as a navigable fullscreen surface", fullscreenActive);
  if (fullscreenActive) {
    await page.screenshot({
      path: path.join(outputDir, "word-flow-moodle-fullscreen.png"),
    });
    await page.getByRole("button", { name: "יציאה ממסך מלא" }).click();
    await page.waitForFunction(() => !document.fullscreenElement, null, { timeout: 5000 });
  }

  const stageExitPopupPromise = context.waitForEvent("page");
  await page.getByRole("button", { name: "פתיחה בחלון נפרד" }).click();
  const stageExitPopup = await stageExitPopupPromise;
  await stageExitPopup.getByLabel("עמוד בתצוגת Moodle").waitFor({ timeout: 10000 });
  const stageExitPopupClosed = stageExitPopup.waitForEvent("close");
  await page.locator(".product-flow__footer-actions .product-flow__primary-button").click();
  let stageExitPopupWasClosed = false;
  try {
    await stageExitPopupClosed;
    stageExitPopupWasClosed = true;
  } catch {
    stageExitPopupWasClosed = false;
  }
  const approvalStageTitle = await page.locator(".product-flow__section-head h2").innerText();
  const approvalRepairActions = await page.getByRole("button", { name: "מעבר לתיקון" }).count();
  const approvalActionCount = await page.getByRole("button", { name: "אישור השיעור" }).count();
  record(
    results,
    "approval stage explains blockers or exposes the final lesson approval",
    /אישור/.test(approvalStageTitle) &&
      (approvalRepairActions > 0 || approvalActionCount > 0),
    `repair actions: ${approvalRepairActions}, approval actions: ${approvalActionCount}`,
  );
  record(
    results,
    "leaving the new-template stage closes the independent Moodle preview window",
    stageExitPopupWasClosed,
  );
  record(
    results,
    "approval is the final stage and has no obsolete export UI",
    (await page.getByRole("heading", { name: "ייצוא ופרסום" }).count()) === 0 &&
      (await page.locator(".product-flow__footer-actions").count()) === 0,
  );
  await page.screenshot({
    path: path.join(outputDir, "word-flow-approval-blocked.png"),
    fullPage: true,
  });

  const templateStageButton = page
    .locator(".product-flow__stage-button")
    .filter({ hasText: "תבנית חדשה" })
    .first();
  await templateStageButton.click();
  for (let pageIndex = 0; pageIndex < pageOptionCount; pageIndex += 1) {
    await pageSelector.selectOption(String(pageIndex));
    let resolveButtons = page.getByRole("button", { name: "סומן כטופל" });
    while ((await resolveButtons.count()) > 0) {
      await resolveButtons.first().click();
      resolveButtons = page.getByRole("button", { name: "סומן כטופל" });
    }
  }

  const approvalStageButton = page
    .locator(".product-flow__stage-button")
    .filter({ hasText: "אישור" })
    .first();
  await approvalStageButton.click();
  const approveContentButton = page.getByRole("button", { name: "אישור השיעור" });
  record(
    results,
    "approval becomes actionable after required issues are resolved",
    (await approveContentButton.count()) === 1,
  );
  if (await approveContentButton.count()) {
    await approveContentButton.click();
  }
  await page.screenshot({
    path: path.join(outputDir, "word-flow-approval-confirmed.png"),
    fullPage: true,
  });

  record(
    results,
    "explicit approval saves the lesson and completes the workflow",
    (await page.getByText("השיעור אושר ונשמר ביצירה", { exact: false }).count()) === 1 &&
      (await page.getByRole("link", { name: "חזרה ליצירה ולשיעורים" }).count()) === 1,
  );

  await templateStageButton.click();
  await templateDesignSelector.selectOption(alternateTemplate);
  await approvalStageButton.click();
  const reapproveContentButton = page.getByRole("button", {
    name: "אישור השיעור",
  });
  record(
    results,
    "changing approved content invalidates approval and requires reapproval",
    (await reapproveContentButton.count()) === 1 &&
      (await page.getByText("השיעור אושר ונשמר ביצירה", { exact: false }).count()) === 0,
  );
  if (await reapproveContentButton.count()) {
    await reapproveContentButton.click();
  }

  await page.setViewportSize({ width: 390, height: 900 });
  await page.waitForTimeout(300);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  record(results, "mobile viewport has no horizontal overflow", overflow <= 2, `overflow: ${overflow}`);

  await page.screenshot({ path: path.join(outputDir, "word-flow-browser-qa.png"), fullPage: true });

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`${new URL(baseUrl).origin}/settings/templates`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "תבניות עיצוב" }).waitFor({ timeout: 30000 });
  await page.locator('.template-settings-page__preview-canvas iframe').waitFor({ timeout: 30000 });
  const profileButtons = page.locator('.template-settings-page__profile-switch button');
  const colorInputs = page.locator('.template-settings-page__color-swatch input[type="color"]');
  record(
    results,
    "template settings load one atomic profile collection and a validated preview",
    (await profileButtons.count()) >= 1 && (await colorInputs.count()) >= 1,
  );

  if ((await profileButtons.count()) > 1 && (await colorInputs.count()) > 0) {
    const firstProfile = profileButtons.nth(0);
    const secondProfile = profileButtons.nth(1);
    await firstProfile.click();
    const firstColorInput = colorInputs.first();
    const originalColor = (await firstColorInput.inputValue()).toLowerCase();
    const draftColor = originalColor === "#123456" ? "#654321" : "#123456";
    await firstColorInput.fill(draftColor);
    const saveTemplateButton = page.getByRole("button", { name: "שמירת שינויים" });
    record(
      results,
      "template save stays locked while the current draft preview is being validated",
      await saveTemplateButton.isDisabled(),
    );
    await page.locator('.template-settings-page__preview-canvas iframe').waitFor({ timeout: 30000 });
    await secondProfile.click();
    await page.locator('.template-settings-page__preview-canvas iframe').waitFor({ timeout: 30000 });
    await firstProfile.click();
    await page.locator('.template-settings-page__preview-canvas iframe').waitFor({ timeout: 30000 });
    record(
      results,
      "switching design profiles preserves the unsaved draft in its owning profile",
      (await colorInputs.first().inputValue()).toLowerCase() === draftColor,
    );
  }
} finally {
  await browser.close();
}

const failed = results.filter((result) => !result.passed);
const unexpectedConsoleErrors = consoleErrors.filter(
  (entry) => !/Failed to load resource|400|Bad Request/i.test(entry),
);
const report = {
  generatedAt: new Date().toISOString(),
  baseUrl,
  summary: {
    checks: results.length,
    passed: results.length - failed.length,
    failed: failed.length,
    unexpectedConsoleErrors: unexpectedConsoleErrors.length,
  },
  failed,
  unexpectedConsoleErrors,
  results,
};

const reportPath = path.join(outputDir, "browser-qa-report.json");
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

console.log(JSON.stringify(report.summary, null, 2));
console.log(`Report written to ${reportPath}`);

if (failed.length > 0 || unexpectedConsoleErrors.length > 0) {
  process.exitCode = 1;
}
