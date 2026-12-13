import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { JSDOM } from "jsdom";
const origin = process.env.MOODLE_ORIGIN;
assert.equal(origin, "https://artzi.lms.education.gov.il");
const root = path.resolve("output/qa/live/berakhot-slides-2026-09-22");
const report = { questions: [], worksheetPages: [] };
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const c = await browser.newContext({ storageState: "output/qa/live/moodle-storage-state.json", viewport: { width: 1440, height: 1050 }, locale: "he-IL" });
  const p = await c.newPage();
  p.setDefaultTimeout(20000);
  for (const cmid of [1843923, 1843919, 1843920, 1843921, 1843922, 1844144]) {
    const r = await c.request.get(`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`);
    const d = new JSDOM(await r.text(), { url: r.url() }).window.document;
    const targets = [...d.querySelectorAll("li.slot")].filter(e => e.classList.contains("qtype_moemarker") || ["slot-188473", "slot-188471", "slot-188490", "slot-188519", "slot-188528"].includes(e.id));
    for (const el of targets) {
      await p.goto(el.querySelector("a.preview").href, { waitUntil: "networkidle" });
      await p.locator(".que").waitFor({ state: "visible" });
      if (["slot-188473", "slot-188519"].includes(el.id)) {
        const editor = p.locator(".que .tox-edit-area iframe");
        await editor.waitFor({ state: "visible" });
        const frame = await (await editor.elementHandle()).contentFrame();
        const value = await frame.locator("body").innerText();
        assert.doesNotMatch(value, /<\/?(?:div|p|strong)[ >]/);
        assert.ok(value.includes(el.id === "slot-188473" ? "ברכות הנאה" : "מ="));
      }
      const facts = await p.locator(".que").evaluate(q => ({
        title: [...q.querySelectorAll("h2,h3")].map(e => e.textContent.trim()),
        gaps: q.querySelectorAll("input.droptarget").length,
        brokenImages: [...q.querySelectorAll("img")].filter(i => !i.complete || !i.naturalWidth).map(i => i.alt),
        sourcePresent: !!q.querySelector(".word-moemarker-source"),
        editorHeights: [...q.querySelectorAll(".tox-edit-area iframe, .editor_atto_content, textarea:not([hidden])")].filter(e => e.getBoundingClientRect().height > 0).map(e => Math.round(e.getBoundingClientRect().height)),
      }));
      assert.deepEqual(facts.brokenImages, []);
      if (el.classList.contains("qtype_moemarker")) assert.ok(facts.sourcePresent && facts.title.some(t => /משנה/.test(t)));
      if (el.id === "slot-188490") {
        assert.ok(facts.gaps > 5);
        assert.equal(await p.locator("#gapfill_singleuse").count(), 0);
        assert.equal(await p.locator(".qtext p").first().locator("input").count(), 0);
      }
      const file = `preview-${cmid}-${el.id}.png`;
      await p.locator(".que").screenshot({ path: path.join(root, file) });
      report.questions.push({ cmid, slot: el.id, file, ...facts });
      console.log(JSON.stringify({ cmid, slot: el.id, checked: true }));
    }
  }
  for (const [cmid, pages] of [[1843923, [3, 4, 5, 6, 8, 9, 11]], [1843920, [1, 2, 3, 4, 5, 9]]]) {
    await p.goto(`${origin}/mod/moeworksheets/view.php?id=${cmid}`, { waitUntil: "networkidle" });
    const continuation = p.getByRole("button", { name: "המשך בצפיה המוקדמת האחרונה", exact: true });
    if (await continuation.count()) {
      await continuation.click();
      await p.waitForLoadState("domcontentloaded");
      await p.getByRole("button", { name: "צפיה־מקדימה חדשה", exact: true }).click();
    } else await p.getByRole("button", { name: "תצוגה מקדימה", exact: true }).click();
    await p.waitForURL("**/mod/moeworksheets/attempt.php?**");
    const attempt = new URL(p.url());
    for (const page of pages) {
      const url = new URL(attempt);
      url.searchParams.set("page", String(page - 1));
      await p.goto(url.href, { waitUntil: "networkidle" });
      await p.locator(".que").first().waitFor({ state: "visible" });
      const info = await p.locator("#region-main").evaluate(e => ({
        questions: e.querySelectorAll(".que").length,
        titles: [...e.querySelectorAll("h2,h3")].map(t => t.textContent.trim()),
        videos: [...e.querySelectorAll("iframe[src*='youtube']")].map(i => i.src),
        charts: [...e.querySelectorAll("img[alt='תוכן חזותי 1']")].map(i => ({ visible: i.getBoundingClientRect().width > 0, loaded: i.complete && i.naturalWidth > 0 })),
        brokenImages: [...e.querySelectorAll("img")].filter(i => i.getBoundingClientRect().width > 0 && (!i.complete || !i.naturalWidth)).map(i => i.alt),
      }));
      if (cmid === 1843923 && page === 9) assert.ok(info.videos.some(src => src.includes("YaJoE4iE2Go")));
      if (page === (cmid === 1843923 ? 11 : 9)) assert.ok(info.charts.some(i => i.visible && i.loaded));
      assert.deepEqual(info.brokenImages, []);
      const file = `worksheet-${cmid}-page-${page}.png`;
      await p.screenshot({ path: path.join(root, file), fullPage: true });
      report.worksheetPages.push({ cmid, page, file, ...info });
      fs.writeFileSync(path.join(root, "visual-verification.json"), JSON.stringify(report, null, 2));
      console.log(JSON.stringify({ cmid, page, checked: true }));
    }
  }
} finally {
  fs.writeFileSync(path.join(root, "visual-verification.json"), JSON.stringify(report, null, 2));
  await browser.close();
}
