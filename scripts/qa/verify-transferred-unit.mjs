import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { chromium, request } from "playwright";

const root = process.env.WORD_TRANSFER_OUTPUT_DIR;
const origin = process.env.MOODLE_ORIGIN;
assert.ok(root && origin);
const dir = path.join(root, "live");
const read = name => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
const prepared = name => JSON.parse(fs.readFileSync(path.join(root, "prepared", name), "utf8"));
const write = (name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value, null, 2));
const context = await request.newContext({ storageState: process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json", timeout: 120000 });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const tabContext = await browser.newContext({ storageState: await context.storageState(), viewport: { width: 1440, height: 1000 } });
const tab = await tabContext.newPage();
const parse = (html, url = origin) => new JSDOM(html, { url }).window.document;
const key = text => (text ?? "").normalize("NFD").replace(/[\u0591-\u05c7]/gu, "").replace(/[^\p{L}\p{N}]/gu, "");
const plain = html => {
  const doc = parse(html);
  doc.querySelectorAll("[data-word-external-activity-prompt]").forEach(n => n.remove());
  return doc.body.textContent;
};
const verified = [];
try {
  for (const lesson of prepared("preparation-report.json").filter(l => !process.env.WORD_ONLY_LESSON || l.lessonNumber === Number(process.env.WORD_ONLY_LESSON))) {
    const n = lesson.lessonNumber;
    const ledger = read(`lesson-${n}.ledger.json`);
    assert.equal(ledger.status, "verified");
    const cmid = ledger.cmid;
    const render = prepared(`lesson-${n}.render.json`);
    const xml = new JSDOM(render.moduleXml, { contentType: "text/xml" }).window.document;
    const expectedQuestions = [...xml.querySelectorAll("question")].filter(q => q.getAttribute("type") !== "category");
    const questionMap = new Map(expectedQuestions.map(q => [q.querySelector("name > text").textContent, q]));
    const liveQuestions = read(`lesson-${n}.questions.json`).questions;
    const forms = [];
    for (const q of liveQuestions) {
      const expected = questionMap.get(q.questionName);
      assert.ok(expected, `Unexpected question ${q.questionName}`);
      const type = expected.getAttribute("type");
      assert.equal(q.questionType, `qtype_${type === "matching" ? "match" : type}`);
      const response = await context.get(`${origin}/question/bank/editquestion/question.php?cmid=${cmid}&id=${q.questionId}`);
      const doc = parse(await response.text(), response.url());
      const form = doc.querySelector("textarea[name='questiontext[text]']")?.form;
      assert.ok(form, `Question form missing ${q.questionId}`);
      const fields = [...form.querySelectorAll("input[name],select[name],textarea[name]")].filter(e => !["hidden", "password", "submit"].includes(e.type)).map(e => ({ name: e.name, value: e.value, ...(["checkbox", "radio"].includes(e.type) ? { checked: e.checked } : {}) }));
      const expectedMark=Number(expected.querySelector('defaultgrade')?.textContent??0);
      const mark=fields.find(f=>f.name==='defaultmark');
      if(mark)assert.ok(Math.abs(Number(mark.value)-expectedMark)<0.000001,`Question grade differs: ${q.questionName}`);
      const actualText = fields.find(f => f.name === "questiontext[text]").value;
      const expectedHtml = expected.querySelector("questiontext > text").textContent;
      assert.equal(key(plain(actualText)), key(plain(expectedHtml)), `Prompt content changed: ${q.questionName}`);
      if (expected.getAttribute("type") === "matching") {
        const answers = [...expected.querySelectorAll("subquestion > answer > text")].map(t => key(t.textContent));
        const actual = fields.filter(f => /^subanswers\[\d+\]$/u.test(f.name) && f.value.trim()).map(f => key(f.value));
        assert.deepEqual(actual, answers, `Matching key changed: ${q.questionName}`);
      }
      const expectedTemplate = expected.querySelector("responsetemplate > text")?.textContent;
      if (expectedTemplate?.includes("<table")) {
        assert.ok(fields.find(f => f.name === "responsetemplate[text]")?.value.includes("<table"), `Missing response table: ${q.questionName}`);
      }
      forms.push({ ...q, fields });
    }
    write(`lesson-${n}.question-forms.json`, forms);
    const contents = read(`lesson-${n}.content.json`).contentPages;
    const expectedContents = prepared(`lesson-${n}.content.json`);
    for (const content of contents) {
      const expected = expectedContents.find(p => p.contentName === content.contentName);
      assert.ok(expected);
      assert.equal(key(plain(content.contentHtml)), key(plain(expected.contentHtml)), `Content changed: ${content.contentName}`);
    }
    const associations = [];
    for (const p of render.previewPages) {
      const response = await context.get(`${origin}/mod/moeworksheets/connect.php?cmid=${cmid}&page=${p.pageNumber}`);
      const doc = parse(await response.text(), response.url());
      const select = doc.querySelector("select[name=contents]");
      assert.ok(select);
      const expected = contents.find(c => c.contentName === `עמוד ${p.pageNumber}`);
      assert.equal(Number(select.value), expected?.contentId ?? 0, `Wrong content association page ${p.pageNumber}`);
      associations.push({ page: p.pageNumber, contentId: Number(select.value) });
    }
    let response = await context.get(ledger.url);
    let doc = parse(await response.text(), response.url());
    const previewPost = async form => {
      assert.equal(new URL(form.action).origin, origin);
      assert.equal(new URL(form.action).pathname, "/mod/moeworksheets/startattempt.php");
      const data = Object.fromEntries([...form.querySelectorAll("input[name]")].map(e => [e.name, e.value]));
      assert.equal(data.cmid, String(cmid));
      return context.post(form.action, { form: data });
    };
    const start = [...doc.forms].find(f => new URL(f.action).pathname === "/mod/moeworksheets/startattempt.php");
    assert.ok(start, "Teacher preview form absent");
    response = await previewPost(start);
    doc = parse(await response.text(), response.url());
    const forceNew = [...doc.forms].find(f => f.querySelector("input[name=forcenew][value='1']"));
    if (forceNew) response = await previewPost(forceNew);
    const attempt = new URL(response.url());
    assert.equal(attempt.pathname, "/mod/moeworksheets/attempt.php");
    const pages = [];
    for (const preview of render.previewPages) {
      const url = new URL(attempt); url.searchParams.set("page", String(preview.pageNumber - 1));
      await tab.goto(url.href, { waitUntil: "domcontentloaded", timeout: 60000 });
      await tab.locator("#moeworksheets_question, [data-rel='fatalerror']").first().waitFor({ state: "attached", timeout: 15000 });
      const fatal = await tab.locator("[data-rel='fatalerror'] .errormessage").allTextContents();
      if (fatal.length) {
        fs.writeFileSync(path.join(dir, `lesson-${n}-native-page-${preview.pageNumber}-error.html`), await tab.content());
        await tab.screenshot({ path: path.join(dir, `lesson-${n}-native-page-${preview.pageNumber}-error.png`), fullPage: true });
      }
      assert.deepEqual(fatal, [], `Moodle renderer error on page ${preview.pageNumber}`);
      await tab.evaluate(() => document.fonts.ready);
      const metrics = await tab.evaluate(async () => {
        const area = document.querySelector("#questions") ?? document.querySelector("#region-main");
        const images = [...area.querySelectorAll("img")];
        await Promise.all(images.map(i => i.decode().catch(() => {})));
        return { text: area.textContent, questionNodes: area.querySelectorAll(".que").length, brokenImages: images.filter(i => !i.naturalWidth).map(i => ({ alt: i.alt, src: i.src.slice(0,140) })), scrollWidth: document.documentElement.scrollWidth, viewport: innerWidth, iframes: [...area.querySelectorAll("iframe")].map(i => i.src) };
      });
      const expected = expectedQuestions.filter(q => q.querySelector("name > text").textContent.startsWith(`עמוד ${preview.pageNumber} |`));
      assert.ok(metrics.questionNodes >= expected.length, `Native preview missing questions: page ${preview.pageNumber}`);
      const content = expectedContents.find(c => c.pageNumber === preview.pageNumber);
      if (content && !expected.some(q => q.getAttribute("type") === "moemarker")) assert.ok(key(metrics.text).includes(key(plain(content.contentHtml))), `Native content not displayed: page ${preview.pageNumber}`);
      assert.equal(metrics.brokenImages.length, 0);
      assert.ok(metrics.scrollWidth <= metrics.viewport + 2, "Page overflow");
      const { text, ...rest } = metrics;
      pages.push({ page: preview.pageNumber, ...rest });
      await tab.screenshot({ path: path.join(dir, `lesson-${n}-native-page-${preview.pageNumber}.png`), fullPage: true });
      fs.writeFileSync(path.join(dir, `lesson-${n}-native-page-${preview.pageNumber}.html`), await tab.content());
    }
    const result = { lesson: n, cmid, url: ledger.url, formsChecked: forms.length, associations, pages, previewUrl: attempt.href };
    write(`lesson-${n}.native-verified.json`, result);
    verified.push(result);
    write("native-verification.json", verified);
    console.log(JSON.stringify({ lesson: n, forms: forms.length, content: contents.length, previewPages: pages.length, status: "native-verified" }));
  }
} finally { await browser.close(); await context.dispose(); }
