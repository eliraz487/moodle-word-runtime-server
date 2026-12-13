import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import { contextForMoodle, readForm, fields, serialize, editQuestionUrl } from "./audit-berakhot-review.mjs";

export const ids = [1843923, 1843919, 1843920, 1843921, 1843922, 1844144];
export const root = path.resolve("output/qa/live/berakhot-design-update-2026-10-12");
const references = JSON.parse(fs.readFileSync("output/qa/live/berakhot-design-sample-2026-10-12/prepared/document-snippets.json"));
const snippets = Object.values(references);
export const norm = s => String(s).replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//g, "$1{draft}/");
const save = (name, value) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), JSON.stringify(value, null, 2)); };
const load = name => JSON.parse(fs.readFileSync(path.join(root, name)));
const dom = html => new JSDOM(html).window.document;
const clean = s => String(s).replace(/\s+/gu, " ").trim();
const fieldMap = ff => Object.fromEntries(ff.map(f => [f.name, f.checked ?? norm(f.value)]));
const selected = ".word-toshba-segment-title,.word-toshba-instructions,.word-toshba-gather,.word-toshba-practice-exam,.word-toshba-page-summary,.word-toshba-summary-pill,.word-toshba-concept,a[href*='/mod/choice/'],a[href*='/mod/wordcloud/'],a[href*='/mod/stickynotes/'],a[href^='__WORD_EXTERNAL_ACTIVITY_URL_']";
const referenceNode = i => dom(snippets[i]).body.firstElementChild;
const css = style => {
  const e = dom("<div></div>").querySelector("div"); e.setAttribute("style", style ?? "");
  return Array.from({ length: e.style.length }, (_, i) => e.style.item(i)).sort().map(k => [k, e.style.getPropertyValue(k), e.style.getPropertyPriority(k)]);
};
function styleLike(e, r) {
  if (JSON.stringify(css(e.getAttribute("style"))) !== JSON.stringify(css(r.getAttribute("style")))) e.setAttribute("style", r.getAttribute("style"));
}

// Exclude only decorative symbols; all letters, numbers, punctuation and media must survive.
export function semantic(html) {
  const d = dom(norm(html));
  d.querySelectorAll("svg,[data-design-decoration]").forEach(e => e.remove());
  return {
    text: d.body.textContent.replace(/[\s\u00a0\uFE0F\u200D]|\p{Extended_Pictographic}/gu, ""),
    media: [...d.querySelectorAll("img,iframe,video,audio,source,object")].map(e => [e.tagName, e.getAttribute("src"), e.getAttribute("data"), e.getAttribute("alt")]),
    links: [...d.querySelectorAll("a[href]")].map(e => [e.getAttribute("href"), clean(e.textContent), e.getAttribute("target")]),
    tooltips: [...d.querySelectorAll("[data-tooltip]")].map(e => [e.getAttribute("data-tooltip"), e.getAttribute("title"), clean(e.textContent)]),
    tables: [...d.querySelectorAll("table")].map(e => e.outerHTML),
  };
}
export function transform(html) {
  const document = new JSDOM(html, { includeNodeLocations: true });
  const replacements = [], matches = [], changes = [];
  for (const e of document.window.document.querySelectorAll(selected)) {
    assert.ok(!e.parentElement.closest(selected), "Nested target requires explicit review");
    const before = e.outerHTML;
    let replacement = e, kind = e.className;
    if (e.matches("a")) {
      const activityKind = e.getAttribute("href").match(/\/mod\/(choice|wordcloud|stickynotes)\//)?.[1]
        ?? e.closest("[data-word-external-activity]")?.getAttribute("data-word-external-activity");
      if (!["choice", "wordcloud", "stickynotes"].includes(activityKind) || !/מעבר/.test(e.textContent)) continue;
      kind = activityKind;
      const r = referenceNode({ stickynotes: 2, choice: 3, wordcloud: 4 }[kind]).querySelector("a");
      styleLike(e, r);
      const icon = [...e.children].find(n => /^\p{Extended_Pictographic}/u.test(n.textContent.trim()));
      if (icon) styleLike(icon, r.querySelector("span"));
    } else if (e.matches(".word-toshba-segment-title")) {
      if (e.style.backgroundColor === "rgb(252, 248, 242)" && e.children.length === 2) {
        matches.push({ kind, changed: false }); continue;
      }
      const box = e.firstElementChild;
      assert.ok(box && e.children.length === 1, "Unexpected segment-title layout");
      const titleNodes = [...box.childNodes].filter(n => !(n.nodeType === 1 && n.getAttribute("aria-hidden") === "true"));
      assert.ok(titleNodes.some(n => clean(n.textContent)), "Empty segment title");
      const r = referenceNode(0);
      r.className = "word-toshba-segment-title";
      for (const attribute of e.attributes) if (!["class", "style", "dir"].includes(attribute.name)) r.setAttribute(attribute.name, attribute.value);
      const title = r.querySelector("div > div > div > div");
      assert.ok(title && title.style.fontSize === "46px");
      title.replaceChildren(...titleNodes);
      // Retain original title markup/tooltips; only remove the legacy wrapper and decorative SVG.
      for (const child of title.querySelectorAll("*")) {
        if (/^(P|H[1-6])$/.test(child.tagName)) child.style.margin = "0";
        child.style.fontSize = "inherit";
        child.style.fontFamily = "inherit";
        child.style.color = "inherit";
      }
      replacement = r;
    } else if (e.matches(".word-toshba-instructions,.word-toshba-gather,.word-toshba-practice-exam")) {
      const header = e.firstElementChild;
      const expected = e.matches(".word-toshba-instructions") ? "הזמנה ללמידה" : e.matches(".word-toshba-gather") ? "אסיף" : "שאלת בגרות";
      if (clean(header?.textContent).replace(/\p{Extended_Pictographic}|\uFE0F/gu, "").trim() !== expected) {
        // A manually removed heading is intentional. Never invent one over author content.
        matches.push({ kind, changed: false, reason: "no-header-preserve-author-content" }); continue;
      }
      const r = referenceNode(expected === "הזמנה ללמידה" ? 7 : expected === "אסיף" ? 8 : 9);
      if (header.style.background === r.style.background && header.style.padding === r.style.padding && !header.querySelector("svg")) continue;
      const label = r.querySelector("span");
      label.textContent = label.textContent.match(/\p{Extended_Pictographic}/u)[0] + " " + expected;
      header.replaceWith(r);
    } else if (e.matches(".word-toshba-page-summary,.word-toshba-summary-pill")) {
      assert.equal(e.children.length, 2, "Unexpected summary layout");
      const r = referenceNode(6);
      styleLike(e, r); styleLike(e.children[0], r.children[0]); styleLike(e.children[1], r.children[1]);
      // Keep the existing heading wording and body, including all paragraph breaks.
      if (!e.children[0].textContent.includes("🎯")) {
        const icon = e.ownerDocument.createElement("span"); icon.setAttribute("aria-hidden", "true"); icon.setAttribute("data-design-decoration", "true"); icon.textContent = "🎯 ";
        e.children[0].prepend(icon);
      }
    } else if (e.matches(".word-toshba-concept")) {
      assert.equal(e.children.length, 3, "Unexpected concept layout");
      const r = referenceNode(5); styleLike(e, r);
      [...e.children].forEach((child, i) => styleLike(child, r.children[i]));
    }
    const changed = replacement.outerHTML !== before;
    matches.push({ kind, changed });
    if (changed) {
      const loc = document.nodeLocation(e); assert.ok(loc?.startOffset != null && loc?.endOffset);
      replacements.push({ start: loc.startOffset, end: loc.endOffset, html: replacement.outerHTML });
      changes.push(kind);
    }
  }
  let next = html, upper = html.length;
  for (const p of replacements.sort((a, b) => b.start - a.start)) {
    assert.ok(p.end <= upper); upper = p.start;
    next = next.slice(0, p.start) + p.html + next.slice(p.end);
  }
  assert.deepEqual(semantic(next), semantic(html), "Design update changed content");
  return { html: next, changes, matches };
}

function normalizedSettings(ff) {
  const out = fieldMap(ff);
  for (const p of ["timeopen", "timeclose", "completionexpected"]) if (out[`${p}[enabled]`] === false) for (const k of ["day", "month", "year", "hour", "minute"]) delete out[`${p}[${k}]`];
  return out;
}
export async function getDoc(c, url, origin) {
  const r = await c.get(url, { timeout: 120000 });
  assert.ok(r.ok() && new URL(r.url()).origin === origin, "Authenticated Moodle GET failed");
  return new JSDOM(await r.text(), { url: r.url() }).window.document;
}
export function slots(d) {
  let page;
  return [...d.querySelectorAll("li.page,li.slot")].flatMap(e => {
    if (e.classList.contains("page")) { page = e.id; return []; }
    const a = e.querySelector(".activityinstance a"); assert.ok(a);
    return [{ slot: e.id, qid: new URL(a.href).searchParams.get("id"), url: a.href, page,
      name: e.querySelector(".questionname")?.textContent, type: [...e.classList].find(k => k.startsWith("qtype_")),
      maxmark: new URL(e.querySelector("a.preview").href).searchParams.get("maxmark") }];
  });
}
export async function snapshot(c, origin, cmid) {
  const settings = await readForm(c, `${origin}/course/modedit.php?update=${cmid}&return=1`);
  assert.equal(settings.querySelector("[name='course']").value, "16845");
  const d = await getDoc(c, `${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`, origin);
  const result = { cmid, settings: fields(settings), slots: slots(d), content: [], connections: [] };
  for (const q of result.slots) {
    const form = await readForm(c, q.url); q.fields = fields(form);
  }
  const list = await getDoc(c, `${origin}/mod/moeworksheets/additionalcontentlist.php?cmid=${cmid}`, origin);
  for (const a of list.querySelectorAll(".content a[href*='editcontent.php'][href*='id=']")) {
    const id = new URL(a.href).searchParams.get("id");
    if (result.content.some(p => p.id === id)) continue;
    const doc = await getDoc(c, a.href, origin), form = doc.querySelector("[name='html_editor[text]']")?.closest("form"); assert.ok(form);
    result.content.push({ id, url: a.href, name: form.querySelector("[name='additionalcontentname']").value, html: form.querySelector("[name='html_editor[text]']").value, fields: fields(form) });
  }
  for (const a of d.querySelectorAll("a[href*='connect.php']")) {
    const page = new URL(a.href).searchParams.get("page");
    if (result.connections.some(p => p.page === page)) continue;
    const doc = await getDoc(c, a.href, origin);
    result.connections.push({ page, contentId: doc.querySelector("[name='contents']").value });
  }
  return result;
}
function plan(before) {
  const list = [], coverage = [];
  for (const s of before) for (const [kind, items, name] of [["content", s.content, "html_editor[text]"], ["question", s.slots, "questiontext[text]"]]) for (const item of items) {
    const original = kind === "content" ? item.html : item.fields.find(f => f.name === name)?.value;
    if (!original) continue;
    const result = transform(original);
    coverage.push({ cmid: s.cmid, kind, id: item.id ?? item.qid, matches: result.matches });
    if (result.changes.length) list.push({ cmid: s.cmid, kind, id: item.id ?? item.qid, slot: item.slot, url: item.url, field: name, before: original, after: result.html, components: result.changes });
  }
  return { list, coverage };
}
function assertFields(actual, expected, htmlField, expectedHtml) {
  const a = fieldMap(actual), b = fieldMap(expected);
  if (htmlField) { assert.deepEqual(semantic(a[htmlField]), semantic(expectedHtml)); assert.equal(norm(a[htmlField]), norm(expectedHtml), "Saved HTML differs from approved transformation"); delete a[htmlField]; delete b[htmlField]; }
  assert.deepEqual(a, b, "Non-design field changed");
}
async function main() {
  const origin = process.env.MOODLE_ORIGIN; assert.ok(origin, "MOODLE_ORIGIN required");
  const command = process.argv[2]; assert.ok(["before", "plan", "apply", "after", "verify"].includes(command));
  if (command === "plan") {
    assert.ok(!fs.existsSync(path.join(root, "applied.json")), "Do not replace approved plan after writing");
    const result = plan(ids.map(id => load(`${id}/before.json`))); save("plan.json", result);
    console.log(JSON.stringify({ changes: result.list.map(({ cmid, kind, id, components }) => ({ cmid, kind, id, components })), total: result.list.length })); return;
  }
  if (command === "verify") {
    const plans = load("plan.json").list, result = [];
    for (const cmid of ids) {
      const b = load(`${cmid}/before.json`), a = load(`${cmid}/after.json`);
      assert.deepEqual(normalizedSettings(a.settings), normalizedSettings(b.settings)); assert.deepEqual(a.connections, b.connections);
      assert.equal(a.slots.length, b.slots.length); assert.equal(a.content.length, b.content.length);
      for (const [i, q] of b.slots.entries()) {
        const current = a.slots[i], p = plans.find(p => p.cmid === cmid && p.slot === q.slot);
        for (const k of ["slot", "page", "name", "type", "maxmark"]) assert.equal(current[k], q[k]);
        if (!p) assert.equal(current.qid, q.qid);
        assertFields(current.fields, q.fields, p?.field, p?.after);
      }
      for (const old of b.content) {
        const current = a.content.find(p => p.id === old.id), p = plans.find(p => p.cmid === cmid && p.kind === "content" && p.id === old.id); assert.ok(current);
        assert.equal(current.name, old.name); assertFields(current.fields, old.fields, p?.field, p?.after);
      }
      result.push({ cmid, questions: a.slots.length, contentPages: a.content.length, updated: plans.filter(p => p.cmid === cmid).length, textAndAnswersPreserved: true, settingsAndConnectionsPreserved: true });
    }
    save("verified.json", result); console.log(JSON.stringify(result)); return;
  }
  const c = await contextForMoodle();
  try {
    const course = await getDoc(c, `${origin}/course/view.php?id=16845&section=1`, origin);
    const section = course.querySelector("#section-1"); assert.ok(section);
    const actualIds = [...section.querySelectorAll("a[href*='/mod/moeworksheets/view.php']")].map(a => Number(new URL(a.href).searchParams.get("id")));
    for (const id of ids) assert.ok(actualIds.includes(id), `Worksheet ${id} is not in Berakhot`);
    if (command === "before" || command === "after") {
      for (const cmid of ids) {
        assert.ok(!fs.existsSync(path.join(root, `${cmid}/${command}.json`)), "Never overwrite snapshot");
        const s = await snapshot(c, origin, cmid); save(`${cmid}/${command}.json`, s);
        console.log(JSON.stringify({ snapshot: command, cmid, questions: s.slots.length, content: s.content.length }));
      }
      return;
    }
    assert.ok(process.argv.includes("--apply"), "Explicit --apply required");
    const plans = load("plan.json").list;
    const journal = fs.existsSync(path.join(root, "applied.json")) ? load("applied.json") : [];
    for (const p of plans) {
      if (journal.some(j => j.cmid === p.cmid && j.kind === p.kind && j.id === p.id)) continue;
      const before = load(`${p.cmid}/before.json`), baseline = p.kind === "question" ? before.slots.find(q => q.slot === p.slot) : before.content.find(q => q.id === p.id);
      let form;
      if (p.kind === "question") {
        const latest = slots(await getDoc(c, `${origin}/mod/moeworksheets/edit.php?cmid=${p.cmid}`, origin)).find(q => q.slot === p.slot);
        assert.ok(latest); form = await readForm(c, latest.url);
      }
      else form = (await getDoc(c, p.url, origin)).querySelector("[name='html_editor[text]']")?.closest("form");
      assert.ok(form);
      if (norm(form.querySelector(`[name='${p.field}']`).value) === norm(p.after)) {
        assertFields(fields(form), baseline.fields, p.field, p.after);
        journal.push({ cmid: p.cmid, kind: p.kind, id: p.id, components: p.components, recoveredVerifiedSave: true, savedAndVerifiedAt: new Date().toISOString() }); save("applied.json", journal);
        continue;
      }
      assert.deepEqual(fieldMap(fields(form)), fieldMap(baseline.fields), "Concurrent change; stop instead of overwriting");
      const params = serialize(form), current = params.get(p.field); assert.equal(norm(current), norm(p.before));
      const patch = transform(current); assert.equal(norm(patch.html), norm(p.after)); params.set(p.field, patch.html);
      assert.equal(new URL(form.action).origin, origin);
      const r = await c.post(form.action, { data: params.toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 120000 });
      assert.ok(r.ok() && new URL(r.url()).origin === origin);
      const d = dom(await r.text());
      assert.deepEqual([...d.querySelectorAll(".invalid-feedback,.error,.alert-danger")].map(e => clean(e.textContent)).filter(Boolean), []);
      assert.ok(!d.querySelector("textarea[name='questiontext[text]'],textarea[name='html_editor[text]']"), "Save did not leave editor");
      let saved;
      if (p.kind === "question") {
        const currentSlots = slots(await getDoc(c, `${origin}/mod/moeworksheets/edit.php?cmid=${p.cmid}`, origin));
        const q = currentSlots.find(q => q.slot === p.slot); assert.ok(q); saved = await readForm(c, q.url);
      } else saved = (await getDoc(c, p.url, origin)).querySelector("[name='html_editor[text]']").closest("form");
      assertFields(fields(saved), baseline.fields, p.field, patch.html);
      journal.push({ cmid: p.cmid, kind: p.kind, id: p.id, components: p.components, savedAndVerifiedAt: new Date().toISOString() }); save("applied.json", journal);
      console.log(JSON.stringify(journal.at(-1)));
    }
  } finally { await c.dispose(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
