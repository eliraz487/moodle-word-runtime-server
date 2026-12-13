import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { request } from "playwright";

const root = process.env.WORD_TRANSFER_OUTPUT_DIR;
assert.ok(root);
const context = await request.newContext({ storageState: process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json", timeout: 120000 });
const key = text => text.replace(/\s+/gu, " ").trim();
const report = [];
try {
  const manifests = JSON.parse(fs.readFileSync(path.join(root, "prepared/preparation-report.json")));
  for (const lesson of manifests) {
    const n = lesson.lessonNumber;
    const ledger = JSON.parse(fs.readFileSync(path.join(root, "live", `lesson-${n}.ledger.json`)));
    const xml = new JSDOM(JSON.parse(fs.readFileSync(path.join(root, "prepared", `lesson-${n}.render.json`))).moduleXml, { contentType: "text/xml" }).window.document;
    const questionNodes = [...xml.querySelectorAll("questiontext > text")].map(n => new JSDOM(n.textContent).window.document);
    for (const activity of ledger.externalActivities) {
      const activityUrl = new URL(activity.viewUrl);
      const cmid = activityUrl.searchParams.get("id");
      const response = await context.get(new URL(`/course/modedit.php?update=${cmid}&return=1`, activityUrl.origin).href);
      const doc = new JSDOM(await response.text(), { url: response.url() }).window.document;
      const intro = doc.querySelector("textarea[name='introeditor[text]']")?.value;
      assert.ok(intro, `Missing activity prompt ${cmid}`);
      const original = questionNodes.map(d => d.querySelector(`[data-word-source-item-id='${activity.sourceItemId}']`)).find(Boolean);
      assert.ok(original);
      const expected = key(original.querySelector("[data-word-external-activity-prompt]").textContent);
      const actual = key(new JSDOM(intro).window.document.body.textContent);
      assert.equal(actual, expected, `Activity prompt changed ${cmid}`);
      if (activity.activityType === "choice") {
        const options = [...doc.querySelectorAll("textarea[name^='option['],input[name^='option[']")].map(e => e.value.trim()).filter(Boolean);
        const expectedOptions = activity.choiceOptions?.length === 1 && /^כן\s*\/\s*לא$/u.test(activity.choiceOptions[0])
          ? activity.choiceOptions[0].split(/\s*\/\s*/u)
          : activity.choiceOptions;
        assert.deepEqual(options, expectedOptions);
      }
      const liveResponse = await context.get(activity.viewUrl);
      const live = new JSDOM(await liveResponse.text(), { url: liveResponse.url() }).window.document;
      assert.equal(new URL(liveResponse.url()).origin, activityUrl.origin);
      assert.ok(key(live.body.textContent).includes(expected), `Activity prompt not visible ${cmid}`);
      report.push({ lesson: n, type: activity.activityType, url: activity.viewUrl, promptChecked: true, options: activity.choiceOptions?.length ?? null });
      console.log(JSON.stringify(report.at(-1)));
    }
  }
  fs.writeFileSync(path.join(root, "live/activities-verified.json"), JSON.stringify(report, null, 2));
} finally { await context.dispose(); }
