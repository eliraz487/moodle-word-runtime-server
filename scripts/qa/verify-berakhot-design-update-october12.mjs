import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { JSDOM } from "jsdom";
import { ids, root } from "./update-berakhot-design-october12.mjs";

const origin = process.env.MOODLE_ORIGIN; assert.ok(origin);
const dir = path.join(root, "visual"); fs.mkdirSync(dir, { recursive: true });
const report = process.argv.includes("--resume") ? JSON.parse(fs.readFileSync(path.join(dir, "report.json"))) : { pages: [], mobile: [], completed: false };
const save = () => fs.writeFileSync(path.join(dir, "report.json"), JSON.stringify(report, null, 2));
const selector = ".word-toshba-segment-title,.word-toshba-worksheet-intro,.word-toshba-concept,.word-toshba-page-summary,.word-toshba-summary-pill,.word-toshba-instructions,.word-toshba-gather,.word-toshba-practice-exam";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const attempts = new Map();
try {
  const context = await browser.newContext({ storageState: "output/qa/live/moodle-storage-state.json", locale: "he-IL", viewport: { width: 1440, height: 1050 } });
  const p = await context.newPage(); p.setDefaultTimeout(20000);
  for (const cmid of ids) {
    const data = JSON.parse(fs.readFileSync(path.join(root, String(cmid), "before.json")));
    await p.goto(`${origin}/mod/moeworksheets/view.php?id=${cmid}`, { waitUntil: "domcontentloaded" });
    const continuation = p.getByRole("button", { name: "המשך בצפיה המוקדמת האחרונה", exact: true });
    if (await continuation.count()) {
      await continuation.click(); await p.waitForURL("**/mod/moeworksheets/attempt.php?**");
      await p.getByRole("button", { name: "צפיה־מקדימה חדשה", exact: true }).click();
    } else await p.getByRole("button", { name: "תצוגה מקדימה", exact: true }).click();
    await p.waitForURL("**/mod/moeworksheets/attempt.php?**");
    const attempt = new URL(p.url()); attempts.set(cmid, attempt.href);
    for (const number of [...new Set(data.slots.map(q => Number(q.page.replace("page-", ""))))]) {
      if (report.pages.some(p => p.cmid === cmid && p.page === number)) continue;
      const url = new URL(attempt); url.searchParams.set("page", String(number - 1));
      await p.goto(url.href, { waitUntil: "domcontentloaded" }); await p.locator(".que").first().waitFor();
      await p.evaluate(() => document.fonts.ready);
      await p.locator("#region-main img").evaluateAll(async es => Promise.all(es.map(e => e.complete ? null : new Promise(resolve => { e.addEventListener("load", resolve, { once: true }); e.addEventListener("error", resolve, { once: true }); setTimeout(resolve, 10000); }))));
      const info = await p.locator("#region-main").evaluate((e, sel) => ({
        questions: e.querySelectorAll(".que").length,
        brokenImages: [...e.querySelectorAll("img")].filter(n => n.getBoundingClientRect().width > 0 && (!n.complete || !n.naturalWidth)).map(n => n.alt),
        overflow: [...e.querySelectorAll(sel)].filter(n => n.clientWidth > 0 && n.scrollWidth > n.clientWidth + 3).map(n => ({ className: n.className, width: n.clientWidth, scroll: n.scrollWidth })),
        titles: [...e.querySelectorAll(".word-toshba-segment-title")].map(n => ({ text: n.textContent.trim(), background: getComputedStyle(n).backgroundColor })),
        text: e.textContent,
        videos: [...e.querySelectorAll("iframe[src*='youtube']")].map(n => n.src),
      }), selector);
      const questions = data.slots.filter(q => q.page === `page-${number}`);
      assert.equal(info.questions, questions.length, `Question count changed on ${cmid}:${number}`);
      assert.deepEqual(info.overflow, [], `Design overflow on ${cmid}:${number}`);
      for (const title of info.titles) assert.equal(title.background, "rgb(252, 248, 242)");
      const contentId = data.connections.find(c => c.page === String(number))?.contentId;
      const markerOwnsContentPane = questions.some(q => q.type === "qtype_moemarker");
      if (markerOwnsContentPane) assert.ok(await p.locator(".word-moemarker-source").count(), "Marker source missing");
      const expectedHtml = [markerOwnsContentPane ? "" : data.content.find(c => c.id === contentId)?.html ?? "", ...questions.map(q => q.fields.find(f => f.name === "questiontext[text]")?.value ?? "")].join("\n");
      const expected = new JSDOM(expectedHtml).window.document;
      const normalize = s => s.replace(/\s+/gu, "");
      for (const element of expected.querySelectorAll(selector)) {
        const text = normalize(element.textContent); if (text) assert.ok(normalize(info.text).includes(text), `Missing component text: ${cmid}:${number}`);
      }
      const file = `${cmid}-page-${String(number).padStart(2, "0")}.png`;
      await p.screenshot({ path: path.join(dir, file), fullPage: true });
      await p.locator("#region-main").evaluate(e => { for (const n of e.querySelectorAll("div")) if (n.scrollHeight > n.clientHeight + 100 && /auto|scroll/.test(getComputedStyle(n).overflowY)) n.scrollTop = n.scrollHeight; });
      await p.screenshot({ path: path.join(dir, `${cmid}-page-${String(number).padStart(2, "0")}-bottom.png`), fullPage: true });
      delete info.text;
      report.pages.push({ cmid, page: number, file, markerOwnsContentPane, ...info }); save();
      console.log(JSON.stringify({ cmid, page: number, questions: info.questions, componentsPresent: true, overflow: info.overflow, brokenImages: info.brokenImages }));
    }
  }
  await p.setViewportSize({ width: 390, height: 844 });
  for (const [cmid, number] of [[1843919, 1], [1843920, 7], [1843921, 8], [1843922, 1], [1844144, 6]]) {
    const url = new URL(attempts.get(cmid)); url.searchParams.set("page", String(number - 1));
    await p.goto(url.href, { waitUntil: "domcontentloaded" }); await p.locator(".que").first().waitFor(); await p.evaluate(() => document.fonts.ready);
    const overflow = await p.locator(selector).evaluateAll(es => es.filter(n => n.clientWidth > 0 && n.scrollWidth > n.clientWidth + 3).map(n => n.className));
    assert.deepEqual(overflow, [], `Mobile overflow ${cmid}:${number}`);
    await p.screenshot({ path: path.join(dir, `mobile-${cmid}-${number}.png`), fullPage: true });
    report.mobile.push({ cmid, page: number, overflow }); save();
  }
  report.completed = true;
} finally { save(); await browser.close(); }
console.log(JSON.stringify({ completed: report.completed, pages: report.pages.length, mobile: report.mobile.length, imageWarnings: report.pages.flatMap(p => p.brokenImages.map(alt => ({ cmid: p.cmid, page: p.page, alt }))) }));
