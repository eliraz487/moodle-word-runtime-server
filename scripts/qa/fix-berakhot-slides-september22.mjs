import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { contextForMoodle, readForm, fields, serialize, editQuestionUrl } from "./audit-berakhot-review.mjs";

const origin = process.env.MOODLE_ORIGIN;
assert.equal(origin, "https://artzi.lms.education.gov.il");
const root = path.resolve("output/qa/live/berakhot-slides-2026-09-22");
const ids = [1843923, 1843919, 1843920, 1843921, 1843922, 1844144];
const snapshots = ids.map(id => JSON.parse(fs.readFileSync(path.join(root, String(id), "before.json"))));
const plans = new Map();
const val = (q, name) => q.fields.find(f => f.name === name)?.value;
const norm = s => String(s).replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//g, "$1{draft}/");
const flat = s => new JSDOM(s).window.document.body.textContent.replace(/\s+/gu, " ").trim();
const map = values => Object.fromEntries(values.map(f => [f.name, f.checked ?? norm(f.value)]));
const bodyStyle = "font-family:'Assistant','Segoe UI',Arial,sans-serif;font-size:1.125rem;line-height:1.7;text-align:right;direction:rtl;";
function patch(html, edits) {
  let upper = html.length;
  for (const e of edits.sort((a, b) => b.start - a.start)) {
    assert.ok(e.end <= upper && e.start <= e.end, "Overlapping HTML edits");
    html = html.slice(0, e.start) + e.value + html.slice(e.end);
    upper = e.start;
  }
  return html;
}
function editNodes(html, selector, transform) {
  const dom = new JSDOM(html, { includeNodeLocations: true });
  const edits = [];
  for (const el of dom.window.document.querySelectorAll(selector)) {
    const value = transform(el, dom.window.document);
    if (value == null) continue;
    const loc = dom.nodeLocation(el);
    assert.ok(loc);
    edits.push({ start: loc.startOffset, end: loc.endOffset, value });
  }
  return patch(html, edits);
}
function replaceOnce(html, oldValue, newValue) {
  assert.equal(html.split(oldValue).length, 2, `Expected exactly one occurrence: ${oldValue}`);
  return html.replace(oldValue, newValue);
}
function update(cmid, kind, item, changes, reason) {
  const id = kind === "question" ? item.qid : item.id;
  const key = `${cmid}:${kind}:${id}`;
  const plan = plans.get(key) ?? { cmid, kind, id, slot: item.slot, url: item.url, changes: {}, reasons: [] };
  for (const [name, value] of Object.entries(changes)) plan.changes[name] = value;
  plan.reasons.push(reason);
  plans.set(key, plan);
}
function transformQuestion(cmid, qid, fn, reason) {
  const b = snapshots.find(b => b.cmid === cmid);
  const q = b.slots.find(q => q.qid === String(qid));
  assert.ok(q, `Missing question ${qid}`);
  const old = plans.get(`${cmid}:question:${qid}`)?.changes["questiontext[text]"] ?? val(q, "questiontext[text]");
  const html = fn(old);
  if (html !== old) update(cmid, "question", q, { "questiontext[text]": html }, reason);
  return q;
}
function transformContent(cmid, id, fn, reason) {
  const b = snapshots.find(b => b.cmid === cmid), p = b.content.find(p => p.id === String(id));
  assert.ok(p);
  const old = plans.get(`${cmid}:content:${id}`)?.changes["html_editor[text]"] ?? p.html;
  const html = fn(old);
  if (html !== old) update(cmid, "content", p, { "html_editor[text]": html }, reason);
}
function unlinkLogo(html) {
  return editNodes(html, "a", a => {
    if (!a.querySelector("img[alt='משנת רפאל']") && !/mishnayot\.co\.il/.test(a.getAttribute("href") ?? "")) return null;
    const el = a.ownerDocument.createElement("div");
    for (const attr of a.attributes) if (!["href", "target", "rel"].includes(attr.name)) el.setAttribute(attr.name, attr.value);
    el.innerHTML = a.innerHTML;
    return el.outerHTML;
  });
}
const titles = {
  3379614: "משנה ברכות פרק ו, משנה א", 3379658: "משנה ברכות פרק ו, משנה ג",
  3379687: "משנה ברכות פרק ו, משנה ד", 3379688: "משנה ברכות פרק ו, משנה ז",
  3379717: "משנה ברכות פרק ו, משנה ח", 3421376: "משנה סוטה פרק ז, משנה ו",
};
for (const b of snapshots) {
  for (const p of b.content) transformContent(b.cmid, p.id, unlinkLogo, "Keep Mishnat Rafael logo without broken external link");
  for (const q of b.slots) {
    transformQuestion(b.cmid, q.qid, unlinkLogo, "Keep logo without broken external link");
    if (q.type === "qtype_essayautograde" && val(q, "responsefieldlines") === "10") {
      const rows = (val(q, "responsetemplate[text]") ?? "").includes("<table") ? "25" : "15";
      update(b.cmid, "question", q, { responsefieldlines: rows }, "Increase writing space; preserve scoring and response contents");
    }
    if (titles[q.qid]) transformQuestion(b.cmid, q.qid, html => {
      const dom = new JSDOM(html, { includeNodeLocations: true });
      const source = dom.window.document.querySelector(".word-moemarker-source");
      assert.ok(source && !flat(html).includes(titles[q.qid]));
      const at = dom.nodeLocation(source).startOffset;
      const heading = `<h3 dir="rtl" style="${bodyStyle}font-size:1.5rem;color:#B26224;max-width:700px;margin:0 auto 16px;">${titles[q.qid]}</h3>`;
      const updated = html.slice(0, at) + heading + html.slice(at);
      assert.equal(new JSDOM(updated).window.document.querySelector(".word-moemarker-source").outerHTML, source.outerHTML);
      return updated;
    }, "Full Mishna title outside selectable source; source markers unchanged");
  }
}

// Move only the empty answer labels, never teacher answers, into the response editor.
for (const [cmid, qid, labels] of [
  [1843923, 3379591, ["ברכות הנאה -", "ברכות המצוות -", "ברכות הודאה / שבח -"]],
  [1843920, 3379637, ["מ=", "ג=", "ע=", "א=", "ש="]],
]) {
  let count = 0;
  const q = transformQuestion(cmid, qid, html => editNodes(html, "p", p => {
    if (!labels.includes(p.textContent.trim())) return null;
    count++;
    return "";
  }), "Move answer labels into editable response template");
  assert.equal(count, labels.length);
  assert.equal(val(q, "responsetemplate[text]"), "");
  update(cmid, "question", q, {
    "responsetemplate[text]": `<div dir="rtl" style="${bodyStyle}">${labels.map(label => `<p><strong>${label}</strong></p><p><br></p>`).join("")}</div>`,
    responsefieldlines: "25",
  }, "Blank response template with labels, no supplied answers");
}
transformQuestion(1843923, 3379596, html => replaceOnce(html, "מיהו יוצא הדופן, ומהי ברכתו?", "ברישא של המשנה, העוסקת בפירות האילן, מיהו יוצא הדופן ומהי ברכתו?"), "Distinguish fruit-of-tree question from ground-fruit question");
transformQuestion(1843923, 3379600, html => replaceOnce(html, "מיהו יוצא הדופן, ומהי ברכתו?", "במציעתא של המשנה, העוסקת בפירות הארץ, מיהו יוצא הדופן ומהי ברכתו?"), "Clarify separate context of question 17");
const gap = transformQuestion(1843923, 3421307, html => {
  html = replaceOnce(html, "התבוננו בתרשים שבצד י[מין] והשלימו את הקטע בעזרת התרמילון.", "עיינו בדברי הרב קוק והשלימו את הקטע בעזרת מחסן המילים. אפשר להשתמש באותה מילה יותר מפעם אחת.");
  html = replaceOnce(html, "ל[פרטי] [פרטי]ם", "ל[פרטי] פרטים");
  return replaceOnce(html, "ל [פרטי] [פרטי]", "ל[פרטי] פרטים.");
}, "Remove accidental gap in instruction and malformed repeated-word fragments");
update(1843923, "question", gap, { singleuse: "0" }, "Allow repeated use of required identical drag tokens");
transformContent(1843923, 71036, html => {
  html = editNodes(html, ".word-toshba-segment-title h2", h => { h.innerHTML = "ברכות על פירות וירקות - משנה ברכות פרק ו, משנה א"; return h.outerHTML; });
  return editNodes(html, ".word-toshba-mishna", e => e.textContent.includes("נפתח בלימוד משנה")
    ? `<div class="word-toshba-body" dir="rtl" style="${bodyStyle}margin:16px 0;">${e.querySelector("div").innerHTML}</div>` : null);
}, "Full reference and ordinary opening instruction outside quotation design");
transformContent(1843923, 71037, html => replaceOnce(html, "<br/>ירקות -", "<br/><strong>ירקות</strong> -"), "Emphasize both defined terms equally");
transformContent(1843923, 71038, html => editNodes(html, ".word-toshba-segment-title h2", h => {
  h.textContent = "תלמוד בבלי - ברכות דף מ, עמוד א";
  return h.outerHTML;
}), "Spell out Talmud page-side reference");
transformContent(1843923, 71040, html => {
  const old = "צפו שוב בסרטון פתיחה על הוויכוח בין הנערים. נניח שהם החליטו לשלוח שאלה לרב לגבי הטענה שלו, מה היה הרב משיב?";
  html = replaceOnce(html, old, "צפו שוב בסרטון הפתיחה ובו הוויכוח בין הנערים על הברכות. בחרו אחת מהטענות שעלו בו, ציינו מהי וכתבו כיצד היה הרב משיב עליה, לאור מה שלמדתם בשיעור.");
  const source = new JSDOM(snapshots[0].content.find(p => p.id === "71033").html).window.document;
  const iframe = [...source.querySelectorAll("iframe")].find(e => e.src.includes("YaJoE4iE2Go"));
  assert.ok(iframe);
  const video = iframe.closest("section") ?? iframe.parentElement;
  return html + "\n" + video.outerHTML;
}, "Explicit reflection prompt and reuse the current opening video");
transformQuestion(1843919, 3426687, html => replaceOnce(html, '>."</span>', '>".</span>'), "Closing punctuation after quotation");
const choice = snapshots.find(b => b.cmid === 1843919).slots.find(q => q.qid === "3421312");
const distractors = {
  0: 'כי ברכת "בורא פרי האדמה" כוללת כל מזון, גם מזון שאין גידולו מן הארץ.',
  2: 'כי מי שטעה בברכה יצא ידי חובה בכל מקרה, ללא קשר לברכה שאמר.',
  3: 'כי לאחר הקטיף אין הבדל בין פרי העץ לפרי האדמה, ולכן שתי הברכות יכולות להחליף זו את זו.',
};
for (const [index, value] of Object.entries(distractors)) {
  assert.equal(Number(val(choice, `fraction[${index}]`)), 0);
  const html = editNodes(val(choice, `answer[${index}][text]`), "body > span", e => { e.textContent = value; return e.outerHTML; });
  update(1843919, "question", choice, { [`answer[${index}][text]`]: html }, "Replace irrelevant distractors with misconceptions about blessing scope; correct answer and weights unchanged");
}
transformContent(1843920, 71058, html => {
  let removed = 0;
  html = editNodes(html, ".word-toshba-section-title", e => {
    if (!/^מקרה (ראשון|שני|שלישי)$/.test(e.textContent.trim())) return null;
    removed++;
    return "";
  });
  assert.equal(removed, 3);
  return editNodes(html, ".word-toshba-body", (e, d) => {
    const sentence = e.textContent.trim().replace(/^"/, "");
    if (!sentence.startsWith("עַל הֶחָלָב")) return null;
    assert.ok(d.querySelector(".word-toshba-mishna").textContent.includes(sentence));
    return "";
  });
}, "Remove empty case headings and duplicate quotation; complete Mishna retained");

const transition = "בואו נלמד את המשנה, ונראה מה דעתם של חכמים בשאלה הזאת.";
transformQuestion(1843920, 3379641, html => {
  html = editNodes(html, "[data-word-external-options]", e => {
    const options = JSON.parse(e.getAttribute("data-word-external-options"));
    assert.equal(options.pop(), transition);
    e.setAttribute("data-word-external-options", JSON.stringify(options));
    return e.outerHTML;
  });
  return html + `<p dir="rtl" style="${bodyStyle}margin:20px 0;">${transition}</p>`;
}, "Transition belongs below activity link, not among poll choices");

// Reuse the existing last description item, preserving all graded slots and scores.
for (const [cmid, contentId, qid] of [[1843923, 71039, 3379613], [1843920, 71059, 3379657]]) {
  let figure;
  transformContent(cmid, contentId, html => editNodes(html, "figure", e => {
    if (!e.querySelector("img[alt='תוכן חזותי 1']")) return null;
    assert.ok(!figure);
    figure = e.outerHTML;
    return "";
  }), "Move existing infographic to final summary page, without adding answers");
  assert.ok(figure);
  transformQuestion(cmid, qid, html => html + `<h3 dir="rtl" style="${bodyStyle}font-size:1.5rem;">תרשים מסכם</h3>` + figure,
    "Existing infographic in final ungraded summary item");
}
transformQuestion(1843920, 3421360, html => editNodes(html, "p", p =>
  ["תמונה", "הביטו בתרשים המסכם את המחלוקת בין רבי יהודה לתנא קמא,"].includes(p.textContent.trim()) ? "" : null),
"Remove stray image label and stale location reference; retain matching instruction");

const list = [...plans.values()];
const planFile = path.join(root, "slide-fix-expected.json");
if (!process.argv.includes("--apply")) {
  fs.writeFileSync(planFile, JSON.stringify(list, null, 2));
  console.log(JSON.stringify({ plans: list.length, questions: list.filter(p => p.kind === "question").length, contents: list.filter(p => p.kind === "content").length }));
  for (const p of list) console.log(JSON.stringify({ cmid: p.cmid, id: p.id, fields: Object.keys(p.changes), reasons: p.reasons }));
} else {
  assert.ok(JSON.stringify(list) === JSON.stringify(JSON.parse(fs.readFileSync(planFile))), "Plan changed after review");
  const context = await contextForMoodle();
  const journalFile = path.join(root, "slide-fix-applied.json");
  const journal = fs.existsSync(journalFile) ? JSON.parse(fs.readFileSync(journalFile)) : [];
  try {
    for (const plan of list) {
      if (journal.some(r => r.cmid === plan.cmid && r.kind === plan.kind && r.id === plan.id)) continue;
      const b = snapshots.find(b => b.cmid === plan.cmid);
      const url = plan.kind === "content" ? plan.url : editQuestionUrl(plan.cmid, plan.id);
      let form;
      if (plan.kind === "question") form = await readForm(context, url);
      else {
        const r = await context.get(url, { timeout: 120000 });
        assert.ok(r.ok() && new URL(r.url()).origin === origin);
        form = new JSDOM(await r.text(), { url: r.url() }).window.document.querySelector("textarea[name='html_editor[text]']")?.closest("form");
      }
      assert.ok(form);
      const baseline = plan.kind === "question" ? b.slots.find(q => q.slot === plan.slot) : b.content.find(p => p.id === plan.id);
      const live = fields(form);
      if (plan.kind === "question") {
        const now = map(live), old = map(baseline.fields);
        const differences = [...new Set([...Object.keys(now), ...Object.keys(old)])].filter(k => now[k] !== old[k]);
        assert.deepEqual(differences, [], `Question ${plan.id} changed since snapshot`);
      }
      else assert.equal(norm(form.querySelector("[name='html_editor[text]']").value), norm(baseline.html));
      const params = serialize(form);
      for (const [name, planned] of Object.entries(plan.changes)) {
        let value = planned;
        const old = plan.kind === "question" ? val(baseline, name) ?? "" : baseline.html;
        const current = params.get(name) ?? "";
        // Fresh Moodle draft IDs are per form; never submit stale editor draft URLs.
        const urls = new Map([...current.matchAll(/https?:[^\s"'<>]*\/draftfile\.php\/[^\s"'<>]+/g)].map(m => [norm(m[0]), m[0]]));
        for (const m of old.matchAll(/https?:[^\s"'<>]*\/draftfile\.php\/[^\s"'<>]+/g)) {
          if (urls.has(norm(m[0]))) value = value.split(m[0]).join(urls.get(norm(m[0])));
        }
        params.set(name, value);
      }
      assert.equal(new URL(form.action).origin, origin);
      const r = await context.post(form.action, { data: params.toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 120000 });
      assert.ok(r.ok() && new URL(r.url()).origin === origin);
      const d = new JSDOM(await r.text()).window.document;
      const errors = [...d.querySelectorAll(".invalid-feedback,.error,.alert-danger")].map(e => e.textContent.trim()).filter(Boolean);
      assert.deepEqual(errors, []);
      assert.ok(!d.querySelector("textarea[name='questiontext[text]'],textarea[name='html_editor[text]']"), "Save returned editor");
      journal.push({ cmid: plan.cmid, kind: plan.kind, id: plan.id, slot: plan.slot, fields: Object.keys(plan.changes), appliedAt: new Date().toISOString() });
      fs.writeFileSync(journalFile, JSON.stringify(journal, null, 2));
      console.log(JSON.stringify(journal.at(-1)));
    }
  } finally { await context.dispose(); }
}
