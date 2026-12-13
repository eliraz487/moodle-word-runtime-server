import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import { chromium } from "playwright";

const root = process.env.WORD_TRANSFER_OUTPUT_DIR;
if (!root) throw new Error("WORD_TRANSFER_OUTPUT_DIR is required");
const output = path.join(root, "prepared");
const coverageOnly = process.env.WORD_SOURCE_COVERAGE_ONLY === "true";
const report = JSON.parse(fs.readFileSync(path.join(output, "preparation-report.json")));
const plain = value => new JSDOM(value ?? "").window.document.body.textContent ?? "";
const key = text => text.normalize("NFD").replace(/[\u0591-\u05c7]/gu, "").replace(/[^\p{L}\p{N}]/gu, "");
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const results = [];
try {
  for (const lesson of report) {
    const n = lesson.lessonNumber;
    const rendered = JSON.parse(fs.readFileSync(path.join(output, `lesson-${n}.render.json`)));
    const parsed = JSON.parse(fs.readFileSync(path.join(output, `lesson-${n}.parsed.json`)));
    const source = JSON.parse(fs.readFileSync(path.join(root, `${lesson.sourceId}.source.json`)));
    const xml = new JSDOM(rendered.moduleXml, { contentType: "text/xml" }).window.document;
    const questions = [...xml.querySelectorAll("question")].filter(q => q.getAttribute("type") !== "category");
    const externalOptions = [...xml.querySelectorAll("questiontext > text")].flatMap(q => [...new JSDOM(q.textContent).window.document.querySelectorAll("[data-word-external-options]")].flatMap(node => JSON.parse(node.getAttribute("data-word-external-options"))));
    const wholeText = rendered.previewPages.map(p => plain(p.html)).join("\n") + "\n" + [...xml.querySelectorAll("text, responsetemplate, graderinfo")].map(t => plain(t.textContent)).join("\n") + "\n" + externalOptions.join("\n");
    const corpus = key(wholeText);
    const sourceText = value => value.replace(/^\[[^\]]+\]/u, "").replace(/^[א-ת]\.\s*/u, "").replace(/(?:נכון\s*\/\s*לא\s*נכון|כן\s*\/\s*לא)\s*\.?$/u, "");
    const sourceGaps = source.filter(p => p.index > 4 && p.text.length > 35 && !corpus.includes(key(sourceText(p.text)))).map(p => ({ index: p.index, text: p.text }));
    const structural = [];
    for (const q of questions) {
      const name = q.querySelector("name > text")?.textContent;
      const text = plain(q.querySelector("questiontext > text")?.textContent);
      assert.ok(text.trim().length > 2, `${name}: empty prompt`);
      if (q.getAttribute("type") === "moemarker") {
        const p = Number(name.match(/עמוד (\d+)/u)?.[1]);
        assert.equal(questions.filter(q => Number(q.querySelector("name > text")?.textContent.match(/עמוד (\d+)/u)?.[1]) === p).length, 1);
      }
      if (q.getAttribute("type") === "gapfill") {
        const gaps = [...text.matchAll(/\[([^\[\]]+)\]/gu)].map(m => m[1]);
        const answers = [...q.querySelectorAll("answer > text")].map(a => a.textContent);
        assert.deepEqual(gaps, answers, `${name}: gap occurrence mismatch`);
        structural.push({ name, gaps });
      }
      assert.doesNotMatch(text, /הוראה למתכנת|הדגשתי בקטע את התשובה/u);
    }
    const visuals = [];
    for (const preview of coverageOnly ? [] : rendered.previewPages) {
      await page.goto(pathToFileURL(path.resolve(output, `lesson-${n}-preview-${preview.pageNumber}.html`)).href, { waitUntil: "load", timeout: 45000 });
      await page.evaluate(() => document.fonts.ready);
      const metrics = await page.evaluate(() => ({
        title: document.title,
        width: document.documentElement.scrollWidth,
        viewport: innerWidth,
        brokenImages: [...document.images].filter(i => !i.complete || !i.naturalWidth).map(i => ({ src: i.src.startsWith("data:") ? "data-image" : i.src, alt: i.alt })),
        images: document.images.length,
        text: document.body.innerText.length,
      }));
      await page.screenshot({ path: path.join(output, `lesson-${n}-page-${preview.pageNumber}.png`), fullPage: true });
      visuals.push({ page: preview.pageNumber, ...metrics });
    }
    results.push({ lesson: n, sourcePages: parsed.pages.length, renderedPages: rendered.previewPages.length, sourceGaps, structural, visuals });
    fs.writeFileSync(path.join(output, coverageOnly ? "source-coverage.json" : "qa-report.json"), JSON.stringify(results, null, 2));
    console.log(JSON.stringify({ lesson: n, sourceGaps, visualIssues: visuals.filter(v => v.brokenImages.length || v.width > v.viewport) }));
  }
} finally { await browser.close(); }
