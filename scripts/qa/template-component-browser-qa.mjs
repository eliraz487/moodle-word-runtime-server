import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "../..");
const outputDir = path.join(repoRoot, "output", "qa", "template-component-browser-qa");
const baseUrl = process.env.WORD_FLOW_WEB_URL || "http://127.0.0.1:5174";

await mkdir(outputDir, { recursive: true });

const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
  locale: "he-IL",
});
const page = await context.newPage();
const consoleErrors = [];
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text());
});
page.on("pageerror", (error) => consoleErrors.push(error.message));

try {
  await page.goto(`${baseUrl}/settings/templates`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "תבניות עיצוב" }).waitFor();
  await page.getByRole("button", { name: /תנ״ך/ }).click();

  const sidebar = page.locator(".template-settings-page__sidebar");
  await sidebar.locator(".template-settings-page__group-tabs").getByRole("button", { name: /^תוכן/ }).click();
  const bibleBodyButton = sidebar
    .locator(".template-settings-page__template-list button")
    .filter({ hasText: "תוכן" })
    .first();
  await bibleBodyButton.waitFor();

  assert.equal(await sidebar.getByText("פירוש משנת רפאל", { exact: true }).count(), 0);
  assert.equal(await sidebar.getByText("פרשנות ראשונים", { exact: true }).count(), 0);
  assert.equal(await sidebar.getByText("פרשנות אחרונים", { exact: true }).count(), 0);
  assert.equal(await sidebar.getByText("[מקור משנה]", { exact: true }).count(), 0);
  assert.equal(await sidebar.getByText("טקסט מעוצב", { exact: true }).count(), 1);
  assert.equal(await sidebar.getByText("האזנה", { exact: true }).count(), 1);
  assert.equal(await sidebar.getByText("טבלה", { exact: true }).count(), 1);

  await bibleBodyButton.click();
  await page.getByText("כך הכותב מסמן את הרכיב ב־Word", { exact: true }).waitFor();
  await page.getByRole("button", { name: "[תוכן]", exact: true }).waitFor();
  await page.getByRole("button", { name: "פתיחת עורך חזותי" }).waitFor();

  await sidebar.getByRole("button", { name: /ניהול רכיבי התוכן/ }).click();
  const componentDialog = page.getByRole("dialog", { name: /רכיבי התוכן בפרופיל/ });
  await componentDialog.waitFor();
  assert.equal(await componentDialog.getByText("פירוש משנת רפאל", { exact: true }).count(), 0);
  assert.equal(await componentDialog.getByText("פרשנות ראשונים", { exact: true }).count(), 0);
  assert.equal(await componentDialog.getByText("פרשנות אחרונים", { exact: true }).count(), 0);
  assert.equal(await componentDialog.getByText("[מקור משנה]", { exact: true }).count(), 0);
  assert.equal(await componentDialog.getByText("אסיף", { exact: true }).count(), 0);
  assert.equal(await componentDialog.getByText("[אסיף]", { exact: true }).count(), 0);
  await componentDialog.screenshot({
    path: path.join(outputDir, "template-component-manager-bible.png"),
  });

  await componentDialog.getByRole("button", { name: "סיום" }).click();

  await page.getByRole("button", { name: /תושב״ע/ }).click();
  await sidebar.getByText("מקור משנה", { exact: true }).waitFor();
  assert.equal(await sidebar.getByText("[פסוק]", { exact: true }).count(), 0);
  assert.equal(await sidebar.getByText("מקור משנה", { exact: true }).count(), 1);
  assert.equal(await sidebar.getByText("פרשנות ראשונים", { exact: true }).count(), 1);
  assert.equal(await sidebar.getByText("פרשנות אחרונים", { exact: true }).count(), 1);
  assert.equal(await sidebar.getByText("סיכום בסוף עמוד", { exact: true }).count(), 1);

  await sidebar.getByRole("button", { name: /ניהול רכיבי התוכן/ }).click();
  await componentDialog.waitFor();
  const gatherCard = componentDialog.locator("li").filter({ hasText: "אסיף" }).first();
  await gatherCard.getByRole("button", { name: "עריכת אסיף" }).click();
  await gatherCard.getByLabel("שם הרכיב gather").fill("אסיף מותאם");
  await gatherCard.getByLabel("תיאור הרכיב gather").fill("תיאור מותאם לפרופיל תושב״ע בלבד");
  await gatherCard.getByLabel(/מילת מפתח 1 של/).fill("אסיף מותאם");
  await gatherCard.getByLabel(/מילת מפתח חדשה עבור/).fill("איסוף");
  await gatherCard.getByRole("button", { name: "הוספה", exact: true }).click();
  assert.equal(await gatherCard.getByLabel(/מילת מפתח 1 של/).inputValue(), "אסיף מותאם");
  assert.equal(await gatherCard.getByLabel(/מילת מפתח 2 של/).inputValue(), "איסוף");
  await componentDialog.screenshot({
    path: path.join(outputDir, "template-component-manager-toshba-editing.png"),
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await gatherCard.scrollIntoViewIfNeeded();
  const mobileComponentManagerSize = await componentDialog.evaluate((element) => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
  }));
  assert.ok(mobileComponentManagerSize.scrollWidth <= mobileComponentManagerSize.clientWidth + 1);
  await componentDialog.screenshot({
    path: path.join(outputDir, "template-component-manager-toshba-editing-mobile.png"),
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await componentDialog.getByRole("button", { name: "סיום" }).click();
  await sidebar.getByText("אסיף מותאם", { exact: true }).waitFor();
  await sidebar.getByText("[אסיף מותאם]", { exact: true }).waitFor();

  await page.getByRole("button", { name: /תנ״ך/ }).click();
  assert.equal(await sidebar.getByText("אסיף מותאם", { exact: true }).count(), 0);
  assert.equal(await sidebar.getByText("[איסוף]", { exact: true }).count(), 0);
  await sidebar.locator(".template-settings-page__group-tabs").getByRole("button", { name: /^תוכן/ }).click();
  await sidebar
    .locator(".template-settings-page__template-list button")
    .filter({ hasText: "תוכן" })
    .first()
    .click();

  await page.getByRole("button", { name: "פתיחת עורך חזותי" }).click();
  const builder = page.locator(".visual-template-builder");
  await builder.waitFor();
  await builder.locator("h1").waitFor();
  await builder.getByText("שדות דינמיים", { exact: true }).first().waitFor();
  await builder.getByText("מאפייני עיצוב", { exact: true }).waitFor();

  const editorFrame = builder.frameLocator(".tox-edit-area__iframe");
  const promptField = editorFrame.locator('[data-template-token="promptHtml"]').first();
  const firstClickBefore = await promptField.evaluate((element) => {
    const design = element.closest(".word-bible-body");
    if (!(design instanceof HTMLElement)) return null;
    const style = getComputedStyle(design);
    return {
      backgroundColor: style.backgroundColor,
      borderRightColor: style.borderRightColor,
      borderRightWidth: style.borderRightWidth,
      childCount: design.ownerDocument.body.children.length,
      padding: style.padding,
    };
  });
  await promptField.click();
  const firstClickAfter = await promptField.evaluate((element) => {
    const design = element.closest(".word-bible-body");
    if (!(design instanceof HTMLElement)) return null;
    const style = getComputedStyle(design);
    return {
      backgroundColor: style.backgroundColor,
      borderRightColor: style.borderRightColor,
      borderRightWidth: style.borderRightWidth,
      childCount: design.ownerDocument.body.children.length,
      offscreenSelections: design.ownerDocument.body.querySelectorAll(".mce-offscreen-selection").length,
      padding: style.padding,
      selected: design.getAttribute("data-template-editor-selected"),
    };
  });
  assert.deepEqual(firstClickAfter, {
    ...firstClickBefore,
    offscreenSelections: 0,
    selected: "true",
  });
  const fontSize = builder.getByRole("spinbutton", { name: "גודל" });
  await fontSize.waitFor();
  await fontSize.fill("1.375");
  const fontPicker = builder.locator(".google-font-picker");
  await fontPicker.getByRole("combobox").click();
  await fontPicker.getByRole("button", { name: "כל הגופנים", exact: true }).click();
  await fontPicker.getByPlaceholder("חיפוש מתוך Google Fonts").fill("Figtree");
  await page.screenshot({
    path: path.join(outputDir, "template-settings-google-font-picker.png"),
    fullPage: false,
  });
  await fontPicker.getByRole("option", { name: /Figtree/ }).click();
  await builder.getByRole("button", { name: "יישור למרכז" }).click();
  assert.equal(await builder.getByRole("button", { name: "יישור לשמאל" }).count(), 1);

  const typographyState = await editorFrame.locator('[data-template-editor-selected="true"]').evaluate((element) => ({
    fontFamily: element.style.fontFamily,
    fontSize: element.style.fontSize,
    googleFont: element.getAttribute("data-template-google-font-family"),
    stylesheet: element.ownerDocument.body.querySelector('link[data-template-google-fonts="true"]')?.getAttribute("href") ?? "",
  }));
  assert.match(typographyState.fontFamily, /Figtree/u);
  assert.equal(typographyState.fontSize, "1.375rem");
  assert.equal(typographyState.googleFont, "Figtree");
  assert.match(typographyState.stylesheet, /family=Figtree/u);

  await builder.getByRole("button", { name: "מספר השיעור", exact: true }).click();
  const tokenCounts = await editorFrame.locator("body").evaluate((body) => ({
    lessonNumber: body.querySelectorAll('[data-template-token="meta.lessonNumber"]').length,
    prompt: body.querySelectorAll('[data-template-token="promptHtml"]').length,
  }));
  assert.deepEqual(tokenCounts, { lessonNumber: 1, prompt: 1 });

  await builder.getByRole("button", { name: "מתקדם", exact: true }).click();
  const codeEditor = builder.locator(".cm-content");
  await codeEditor.waitFor();
  const savedHtml = await codeEditor.innerText();
  assert.match(savedHtml, /\[\[promptHtml\]\]/u);
  assert.match(savedHtml, /\[\[meta\.lessonNumber\]\]/u);
  assert.match(savedHtml, /font-size:\s*1\.375rem/u);
  assert.match(savedHtml, /fonts\.googleapis\.com\/css2/u);
  assert.match(savedHtml, /data-template-google-font-family="Figtree"/u);
  assert.doesNotMatch(savedHtml, /data-mce|data-template-editor-selected|\uFEFF/u);

  await builder.getByRole("button", { name: "חזותי", exact: true }).click();
  await editorFrame.locator('[data-template-token="promptHtml"]').waitFor();

  await page.screenshot({
    path: path.join(outputDir, "template-settings-bible-desktop.png"),
    fullPage: false,
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await builder.getByRole("button", { name: "שדות", exact: true }).click();
  await builder.getByRole("button", { name: "תוכן השיעור", exact: true }).waitFor();
  await page.screenshot({
    path: path.join(outputDir, "template-settings-bible-mobile.png"),
    fullPage: false,
  });

  await builder.getByRole("button", { name: "קנבס", exact: true }).click();
  await editorFrame.locator('[data-template-token="promptHtml"]').first().click();
  await builder.getByRole("button", { name: "עיצוב", exact: true }).click();
  await builder.getByRole("spinbutton", { name: "גודל" }).waitFor();

  await builder.getByRole("button", { name: "סגירת העורך" }).click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`${baseUrl}/settings/worksheet-template`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "תבניות רכיבי Moodle" }).waitFor();

  const worksheetInstructionCard = page.getByRole("article", {
    name: "עריכת הנחיית דף העבודה",
  });
  await worksheetInstructionCard.waitFor();
  await worksheetInstructionCard.getByText("תצוגת Moodle", { exact: true }).waitFor();
  const worksheetPreviewFrame = worksheetInstructionCard.frameLocator("iframe");
  await worksheetPreviewFrame.getByText("פגישות ראשונות", { exact: true }).waitFor();
  await page.waitForTimeout(500);
  await worksheetInstructionCard.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: path.join(outputDir, "worksheet-template-settings-desktop.png"),
    fullPage: false,
  });

  await worksheetInstructionCard.getByRole("button", { name: "פתיחת העורך החזותי" }).click();
  const worksheetBuilder = page.locator(".visual-template-builder");
  await worksheetBuilder.waitFor();
  await worksheetBuilder.getByText("זיהוי השיעור", { exact: true }).waitFor();
  await worksheetBuilder.getByText("הקשר לימודי", { exact: true }).waitFor();
  await worksheetBuilder.getByText("מדיה", { exact: true }).waitFor();

  const worksheetEditorFrame = worksheetBuilder.frameLocator(".tox-edit-area__iframe");
  const referenceFieldButton = worksheetBuilder.getByRole("button", {
    name: "מראה מקום",
    exact: true,
  });
  for (let attempt = 0; attempt < 30 && !(await referenceFieldButton.isEnabled()); attempt += 1) {
    await page.waitForTimeout(100);
  }
  assert.equal(await referenceFieldButton.isEnabled(), true);
  await referenceFieldButton.click();
  const worksheetTokenCounts = await worksheetEditorFrame.locator("body").evaluate((body) => ({
    lessonTitle: body.querySelectorAll('[data-template-token="worksheet.lessonTitle"]').length,
    reference: body.querySelectorAll('[data-template-token="worksheet.reference"]').length,
  }));
  assert.ok(worksheetTokenCounts.lessonTitle >= 1);
  assert.ok(worksheetTokenCounts.reference >= 1);
  await worksheetBuilder.getByText("שינויים שלא נשמרו", { exact: true }).waitFor();

  await worksheetBuilder.getByRole("button", { name: "מתקדם", exact: true }).click();
  const worksheetCodeEditor = worksheetBuilder.locator(".cm-content");
  await worksheetCodeEditor.waitFor();
  const worksheetHtml = await worksheetCodeEditor.innerText();
  assert.match(worksheetHtml, /\[\[worksheet\.lessonTitle\]\]/u);
  assert.match(worksheetHtml, /\[\[worksheet\.reference\]\]/u);
  assert.doesNotMatch(worksheetHtml, /data-mce|data-template-editor-selected|\uFEFF/u);

  await worksheetBuilder.getByRole("button", { name: "חזותי", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await worksheetBuilder.getByRole("button", { name: "שדות", exact: true }).click();
  await worksheetBuilder.getByRole("button", { name: "שם השיעור", exact: true }).waitFor();
  await page.screenshot({
    path: path.join(outputDir, "worksheet-template-settings-mobile.png"),
    fullPage: false,
  });

  await worksheetBuilder.getByRole("button", { name: "קנבס", exact: true }).click();
  await worksheetEditorFrame.locator('[data-template-token="worksheet.lessonTitle"]').first().click();
  await worksheetBuilder.getByRole("button", { name: "עיצוב", exact: true }).click();
  await worksheetBuilder.getByRole("spinbutton", { name: "גודל" }).waitFor();

  const relevantErrors = consoleErrors.filter(
    (message) => !/favicon|Failed to load resource.*404/i.test(message),
  );
  assert.deepEqual(relevantErrors, []);

  await writeFile(
    path.join(outputDir, "result.json"),
    `${JSON.stringify({ passed: true, consoleErrors, tokenCounts, typographyState, worksheetTokenCounts }, null, 2)}\n`,
    "utf8",
  );
  console.log("template component browser QA passed");
} finally {
  await context.close();
  await browser.close();
}
