import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { chromium } from "playwright";
import { contextForMoodle, readForm, fields } from "./audit-berakhot-review.mjs";
const origin = process.env.MOODLE_ORIGIN;
assert.equal(origin, "https://artzi.lms.education.gov.il");
const root = path.resolve("output/qa/live/berakhot-cross-lesson-review-2026-09-22");
const plans = JSON.parse(fs.readFileSync(path.join(root, "expected.json")));
const report = { gapfill: [], questions: [], pages: [], polls: [], passed: false };
const context = await contextForMoodle();
const previews = new Map();
async function getDocument(url) {
  const r = await context.get(url, { timeout: 120000 });
  assert.ok(r.ok() && new URL(r.url()).origin === origin);
  return new JSDOM(await r.text(), { url: r.url() }).window.document;
}
async function click(button) {
  assert.ok(button && !button.disabled);
  const form = button.closest("form"), params = new URLSearchParams();
  assert.equal(new URL(form.action).pathname, "/question/bank/previewquestion/preview.php");
  for (const e of form.querySelectorAll("input[name],select[name],textarea[name]")) {
    if (e.disabled || ["button", "submit", "reset", "file"].includes(e.type)) continue;
    if (["checkbox", "radio"].includes(e.type) && !e.checked) continue;
    params.append(e.name, e.value);
  }
  params.set(button.name, button.value);
  const r = await context.post(form.action, { data: params.toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" } });
  assert.ok(r.ok() && new URL(r.url()).origin === origin);
  assert.equal(new URL(r.url()).pathname, "/question/bank/previewquestion/preview.php");
  return new JSDOM(await r.text(), { url: r.url() }).window.document;
}
try {
  for (const cmid of [1843923, 1843919, 1843920, 1843921, 1843922, 1844144]) {
    const d = await getDocument(`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`);
    for (const p of plans.filter(p => p.cmid === cmid && p.kind === "question")) previews.set(p.slot, d.querySelector(`#${p.slot} a.preview`).href);
    const s = JSON.parse(fs.readFileSync(path.join(root, String(cmid), "before.json")));
    for (const q of s.slots) {
      const html = q.fields.find(f => f.name === "questiontext[text]")?.value ?? "";
      const dom = new JSDOM(html).window.document;
      const el = dom.querySelector("[data-word-external-options]");
      if (!el) continue;
      const link = dom.querySelector("a[href*='/mod/choice/view.php']");
      assert.ok(link);
      const id = new URL(link.href).searchParams.get("id");
      const f = await readForm(context, `${origin}/course/modedit.php?update=${id}&return=1`);
      const options = fields(f).filter(f => /^option\[\d+\]$/.test(f.name) && f.value).map(f => f.value);
      assert.deepEqual(options, JSON.parse(el.getAttribute("data-word-external-options")), `Poll options mismatch: ${id}`);
      report.polls.push({ cmid, activityId: id, options, preserved: true });
    }
  }
  for (const slot of ["slot-188560", "slot-188592"]) {
    const p = plans.find(p => p.slot === slot);
    const words = [...new JSDOM(p.changes["questiontext[text]"]).window.document.body.textContent.matchAll(/\[([^\]]+)\]/g)].map(m => m[1]);
    const fill = (d, values) => {
      const inputs = [...d.querySelectorAll(".que input.droptarget")];
      assert.equal(inputs.length, values.length);
      inputs.forEach((e, i) => { e.value = values[i]; });
    };
    let d = await getDocument(previews.get(slot));
    assert.match(d.querySelector(".que").textContent, /נסיונות מותרים\s*:\s*2/);
    assert.equal(d.querySelectorAll("#gapfill_singleuse").length, 0);
    fill(d, words);
    d = await click(d.querySelector("[name$='_-submit']"));
    assert.match(d.querySelector(".que").textContent, /תשובתכם נכונה/);
    d = await getDocument(previews.get(slot));
    for (let i = 0; i < 2; i++) {
      fill(d, words.map(() => "בדיקת שגיאה"));
      d = await click(d.querySelector("[name$='_-submit']"));
      if (!i) d = await click(d.querySelector("[name$='_-tryagain']"));
    }
    assert.equal(d.querySelectorAll("[name$='_-tryagain']:not([disabled]),[name$='_-submit']:not([disabled])").length, 0);
    report.gapfill.push({ cmid: p.cmid, slot, gaps: words.length, repeatedCorrectAnswersAccepted: true, twoAttemptsOnly: true });
  }
} finally { await context.dispose(); fs.writeFileSync(path.join(root, "preview-verification.json"), JSON.stringify(report, null, 2)); }

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const c = await browser.newContext({ storageState: "output/qa/live/moodle-storage-state.json", locale: "he-IL", viewport: { width: 1440, height: 1050 } });
  const page = await c.newPage();
  page.setDefaultTimeout(20000);
  for (const slot of ["slot-188560", "slot-188592", "slot-188613", "slot-188561"]) {
    await page.goto(previews.get(slot), { waitUntil: "networkidle" });
    const q = page.locator(".que");
    await q.waitFor({ state: "visible" });
    if (slot === "slot-188613") {
      const editor = q.locator(".tox-edit-area iframe");
      await editor.waitFor({ state: "visible" });
      const frame = await (await editor.elementHandle()).contentFrame();
      const text = await frame.locator("body").innerText();
      assert.ok(text.includes("לפי תנא קמא") && text.includes("לפי רבי יהודה"));
      assert.doesNotMatch(text, /<\/?(?:div|p|strong)[ >]/);
      assert.doesNotMatch(await q.locator(".qtext").innerText(), /לפי תנא קמא/);
    }
    if (slot === "slot-188561") assert.doesNotMatch(await q.locator(".qtext").innerText(), /קצפת עיקר|ביסקוויט טפל/);
    if (["slot-188560", "slot-188592"].includes(slot)) {
      const plan = plans.find(p => p.slot === slot);
      const words = [...new JSDOM(plan.changes["questiontext[text]"]).window.document.body.textContent.matchAll(/\[([^\]]+)\]/g)].map(m => m[1]);
      const repeat = slot === "slot-188560" ? "פת" : "טובה";
      const indexes = words.flatMap((word, i) => word === repeat ? [i] : []).slice(0, 2);
      assert.equal(indexes.length, 2);
      const option = q.locator(".answeroptions [draggable='true']").filter({ hasText: new RegExp(`^${repeat}\\s*$`) }).first();
      for (const i of indexes) {
        await option.dragTo(q.locator("input.droptarget").nth(i));
        assert.equal((await q.locator("input.droptarget").nth(i).inputValue()).trim(), repeat);
      }
      report.gapfill.find(g => g.slot === slot).realRepeatedDragPassed = true;
    }
    const file = `question-${slot}.png`;
    await q.screenshot({ path: path.join(root, file) });
    report.questions.push({ slot, file, passed: true });
    console.log(`Question preview verified: ${slot}`);
  }
  for (const [cmid, pages] of [[1843923, [2, 3, 8]], [1843921, [6, 7]], [1843922, [7, 10]], [1844144, [6, 7]]]) {
    await page.goto(`${origin}/mod/moeworksheets/view.php?id=${cmid}`, { waitUntil: "networkidle" });
    const continuation = page.getByRole("button", { name: "המשך בצפיה המוקדמת האחרונה", exact: true });
    if (await continuation.count()) {
      await continuation.click();
      await page.waitForLoadState("domcontentloaded");
      await page.getByRole("button", { name: "צפיה־מקדימה חדשה", exact: true }).click();
    } else await page.getByRole("button", { name: "תצוגה מקדימה", exact: true }).click();
    await page.waitForURL("**/mod/moeworksheets/attempt.php?**");
    const attempt = new URL(page.url());
    for (const number of pages) {
      const url = new URL(attempt); url.searchParams.set("page", String(number - 1));
      await page.goto(url.href, { waitUntil: "networkidle" });
      await page.locator(".que").first().waitFor({ state: "visible" });
      const facts = await page.locator("#region-main").evaluate(e => ({
        questionCount: e.querySelectorAll(".que").length,
        images: [...e.querySelectorAll("img[alt='תוכן חזותי 1']")].map(i => ({ visible: i.getBoundingClientRect().width > 0, loaded: i.complete && i.naturalWidth > 0 })),
        brokenImages: [...e.querySelectorAll("img")].filter(i => i.getBoundingClientRect().width > 0 && (!i.complete || !i.naturalWidth)).map(i => i.alt),
        quoteIntroductions: [...e.querySelectorAll(".word-toshba-early-commentary p,.word-toshba-late-commentary p")].map(p => p.textContent.trim()).filter(t => /^(?:קראו את דבריו|גם הראי"ה|הגמרא מתייחסת|את נוסח הברכות|רמב"ם הלכות ברכות א', ד'-ה' מפרט)/.test(t)),
      }));
      assert.deepEqual(facts.brokenImages, []);
      assert.deepEqual(facts.quoteIntroductions, []);
      if ((cmid === 1843922 && number === 10) || (cmid === 1844144 && number === 7)) assert.ok(facts.images.some(i => i.visible && i.loaded));
      if (cmid === 1843922 && number === 7) assert.equal(facts.images.length, 0);
      const file = `worksheet-${cmid}-page-${number}.png`;
      await page.screenshot({ path: path.join(root, file), fullPage: true });
      report.pages.push({ cmid, page: number, file, ...facts });
      fs.writeFileSync(path.join(root, "preview-verification.json"), JSON.stringify(report, null, 2));
      console.log(`Worksheet preview verified: ${cmid}, page ${number}`);
    }
  }
  report.passed = true;
} finally {
  await browser.close();
  fs.writeFileSync(path.join(root, "preview-verification.json"), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify({ passed: report.passed, questionPreviews: report.questions.length, worksheetPages: report.pages.length, polls: report.polls.length, gapfill: report.gapfill }));
