import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { contextForMoodle, post, worksheetUrl, fields, readForm, editQuestionUrl, serialize } from "./audit-berakhot-review.mjs";
import { output, cmid, origin, read, save } from "./audit-berakhot-lesson-6-review.mjs";

const baseline = read("before.json");
const body = html => new JSDOM(html).window.document.body;
const page = id => baseline.content.contentPages.find(p => p.contentId === id);
const get = (entries, name) => entries.find(f => f.name === name)?.value ?? "";
const compact = value => value.replace(/\s+/gu, " ").trim();
const descriptions = [];
const updates = [];
const wrap = (key, html) => `<div dir="rtl" data-berakhot-review="${key}" style="font-family:'Assistant',Arial,sans-serif;font-size:1.125rem;line-height:1.7;direction:rtl;text-align:right;width:100%;box-sizing:border-box;">${html}</div>`;
function description(key, pageNumber, title, html, position) {
  descriptions.push({ key, pageNumber, name: `עמוד ${pageNumber} | ${title} (תוכן)`, html: wrap(key, html), ...position });
}
function update(id, dom) { updates.push({ contentId: id, contentHtml: dom.innerHTML }); }
function take(dom, selector) {
  const nodes = [...dom.querySelectorAll(selector)];
  assert.equal(nodes.length, 1, `Ambiguous content selector: ${selector}`);
  const node = nodes[0]; node.remove(); return node;
}
function tooltip(dom, selector, text, explanation) {
  const container = dom.querySelector(selector);
  assert.ok(container);
  const doc = dom.ownerDocument;
  const walker = doc.createTreeWalker(container, 4);
  let node;
  while ((node = walker.nextNode())) {
    const index = node.nodeValue.indexOf(text);
    if (index < 0) continue;
    const span = doc.createElement("span");
    span.className = "lesson-embed__tooltip";
    span.tabIndex = 0;
    span.title = explanation;
    span.setAttribute("aria-label", `${text}: ${explanation}`);
    span.dataset.tooltip = explanation;
    span.style.cssText = "text-decoration:underline dotted;text-underline-offset:4px;cursor:help;";
    span.textContent = text;
    node.replaceWith(doc.createTextNode(node.nodeValue.slice(0, index)), span, doc.createTextNode(node.nodeValue.slice(index + text.length)));
    return;
  }
  throw new Error(`Tooltip text not found: ${text}`);
}

const p1 = body(page(71091).contentHtml);
const title1 = take(p1, ".word-toshba-segment-title");
const titleM = take(p1, ".word-toshba-section-title");
const bodies1 = [...p1.querySelectorAll(".word-toshba-body")];
assert.equal(bodies1.length, 2);
const summary1 = bodies1[1]; summary1.remove();
description("p1-title", 1, "משימת 5 הממים", title1.outerHTML + titleM.outerHTML, { beforeSlot: 188600 });
const summaryStyle = body(page(71097).contentHtml).querySelector(".word-toshba-summary");
summaryStyle.lastElementChild.innerHTML = summary1.innerHTML;
description("p1-summary", 1, "לקראת לימוד המשנה", summaryStyle.outerHTML, { afterSlot: 188602 });
update(71091, p1);

const p4 = body(page(71093).contentHtml);
const title4 = take(p4, ".word-toshba-section-title");
const fingers = take(p4, ".word-toshba-body");
description("p4-title", 4, "ריישא של המשנה", title4.outerHTML, { beforeSlot: 188606 });
description("p4-fingers", 4, "האצבעות בברכת כוהנים", fingers.outerHTML, { beforeSlot: 188611 });
update(71093, p4);
const newContent = { contentName: "עמוד 3", contentHtml: p4.innerHTML, contentType: "0", pageNumber: 3 };
const marker3 = read("question-3379742-before.json");
// Moodle renders MOE Marker in place of additional_content, even when a page is connected.
// Keep the reference and marking task in distinct responsive columns inside that native component.
const marker3Html = `<div class="word-moemarker-reference-layout" data-berakhot-review="p3-marker-split" dir="rtl" style="display:flex;flex-wrap:wrap;gap:24px;align-items:flex-start;direction:rtl;width:100%;box-sizing:border-box;">
  <div class="word-moemarker-reference" aria-label="המשנה ופירוש משנת רפאל" style="flex:1 1 360px;min-width:0;user-select:none;-webkit-user-select:none;">${newContent.contentHtml}</div>
  <div class="word-moemarker-task" aria-label="משימת סימון המשנה" style="flex:1 1 360px;min-width:0;">${get(marker3.fields,"questiontext[text]")}</div>
</div>`;

const p6 = body(page(71094).contentHtml);
tooltip(p6, ".word-toshba-late-commentary", "רבנו עובדיה מברטנורא", 'רע"ב - רבי עובדיה מברטנורא - היה רב איטלקי ופרשן המשנה, רב העיר ירושלים בשלהי התקופה הממלוכית. נודע בעיקר בשל פירושו למשנה, שהפך לחיבור המרכזי ביותר בפרשנות המשנה.');
update(71094, p6);

const p7 = body(page(71095).contentHtml);
const linkLabel = [...p7.querySelectorAll("p")].filter(p => /^קישור לברכת כה?וה?נים בכותל$/u.test(p.textContent.trim()));
assert.equal(linkLabel.length, 1);
linkLabel[0].remove();
tooltip(p7, ".word-toshba-late-commentary", "ספר העיקרים", 'ספר העיקרים - ספרו של רבי יוסף אלבו בנושא עיקרי האמונה היהודית, ובו דן המחבר במניין העיקרים של קודמיו, ובפרט בשלושה עשר העיקרים שקבע הרמב"ם, ומציע את שיטתו.');
update(71095, p7);

const marker = read("question-3379743-before.json");
const markerTitle = body(page(71094).contentHtml).querySelector(".word-toshba-segment-title");
const markerLabel = title4.cloneNode(true);
markerLabel.textContent = 'משימת קאמד"ט';
const markerHtml = wrap("p5-title", markerTitle.outerHTML + markerLabel.outerHTML) + get(marker.fields, "questiontext[text]");

const p9 = body(page(71097).contentHtml);
description("p9-title", 9, "שאלת בגרות", p9.querySelector(".word-toshba-segment-title").outerHTML, { beforeSlot: 188622 });
description("p9-summary", 9, "לסיכום", p9.querySelector(".word-toshba-summary").outerHTML, { afterSlot: 188625 });

// Every moved fragment retains its source text and assets; no answer or grade is regenerated.
for (const [id, keys] of [[71091, ["p1-title", "p1-summary"]], [71093, ["p4-title", "p4-fingers"]]]) {
  const original = body(page(id).contentHtml);
  const combined = body(updates.find(p=>p.contentId===id).contentHtml + descriptions.filter(d=>keys.includes(d.key)).map(d=>d.html).join(""));
  for (const element of original.querySelectorAll("p,h2")) assert.ok(compact(combined.textContent).includes(compact(element.textContent)), "Source text lost during relocation");
  for (const image of original.querySelectorAll("img")) assert.ok([...combined.querySelectorAll("img")].some(e=>e.getAttribute("src")===image.getAttribute("src")), "Image lost during relocation");
}
save("plan.json", { updates, descriptions, newContent, markerHtml, marker3Html, disconnectPage: 9, missingOpeningVideo: true });
console.log(JSON.stringify({ contentUpdates: updates.map(p=>p.contentId), additions: descriptions.map(d=>({page:d.pageNumber,name:d.name})), newContentPage:3, fullWidthPage:9, markerHeadingPage:5 }));

const list = () => post("moodle-worksheet-questions", { worksheetUrl: worksheetUrl(cmid) });
const content = () => post("moodle-worksheet-content-pages", { worksheetUrl: worksheetUrl(cmid) });
const journalPath = path.join(output, "applied.json");
const journal = fs.existsSync(journalPath) ? read("applied.json") : { descriptions: [] };
const checkpoint = () => save("applied.json", journal);

async function move(context, item, plan) {
  const current = await list();
  const without = current.questions.filter(q=>q.slotId!==item.slotId);
  const beforeIndex = plan.beforeSlot ? without.findIndex(q=>q.slotId===plan.beforeSlot) : -1;
  const previousId = plan.afterSlot ?? (beforeIndex>0 ? without[beforeIndex-1].slotId : null);
  const edit = await context.get(worksheetUrl(cmid));
  const html = await edit.text();
  const doc = new JSDOM(html, { url: edit.url() }).window.document;
  const node = doc.getElementById(`slot-${item.slotId}`);
  const deleteUrl = node.querySelector("a[data-action='delete']").href;
  const config = JSON.parse(html.match(/init_resource_toolbox\((\{.*?\})\);/)[1]);
  const form = {
    sesskey: new URL(deleteUrl).searchParams.get("sesskey"), courseid: config.courseid,
    moeworksheetsid: config.moeworksheetsid, class:"resource", field:"move", id:String(item.slotId),
    page:String(plan.pageNumber), sectionId: node.closest("li.section").id.replace("section-", ""),
    ...(previousId ? { previousid:String(previousId) } : {}),
  };
  const r = await context.post(new URL(config.ajaxurl, edit.url()).href, { form });
  assert.ok(r.ok()); assert.ok(!(await r.json()).error);
  const final = await list();
  const index = final.questions.findIndex(q=>q.slotId===item.slotId);
  assert.equal(final.questions[index].pageLabel, `עמוד ${plan.pageNumber}`);
  if (plan.beforeSlot) assert.equal(final.questions[index+1].slotId, plan.beforeSlot);
  if (plan.afterSlot) assert.equal(final.questions[index-1].slotId, plan.afterSlot);
}

if (process.argv.includes("--apply") || process.argv.includes("--verify-only") || process.argv.includes("--marker-layout-only")) {
  const context = await contextForMoodle();
  try {
    if (process.argv.includes("--apply")) {
    for (const plan of descriptions) {
      const current = await list();
      const matches = current.questions.filter(q=>q.questionName===plan.name);
      assert.ok(matches.length<=1);
      let item = matches[0];
      if (!item) {
        const created = await post("moodle-worksheet-questions/create", { worksheetUrl:worksheetUrl(cmid), addonPage:plan.pageNumber, questionType:"description", questionName:plan.name, questionText:plan.html, defaultMark:0 });
        assert.equal(created.createdQuestions.length,1);
        item = created.createdQuestions[0];
        journal.descriptions.push({ key:plan.key, ...item }); checkpoint();
      }
      const form = fields(await readForm(context, editQuestionUrl(cmid,item.questionId)));
      assert.equal(get(form,"questiontext[text]"),plan.html,"Moodle changed the moved fragment");
      await move(context,item,plan);
      console.log(`Positioned ${plan.key}`);
    }

    const activeMarker = (await list()).questions.find(q=>q.slotId===marker.slotId);
    const markerForm = await readForm(context,editQuestionUrl(cmid,activeMarker.questionId));
    const beforeMarker = fields(markerForm);
    const markerText = get(beforeMarker,"questiontext[text]");
    assert.ok([get(marker.fields,"questiontext[text]"),markerHtml].includes(markerText));
    if (markerText !== markerHtml) {
      markerForm.querySelector("[name='questiontext[text]']").value=markerHtml;
      const response=await context.post(markerForm.action,{data:serialize(markerForm).toString(),headers:{"Content-Type":"application/x-www-form-urlencoded"}});
      assert.ok(response.ok());
      assert.ok(!new JSDOM(await response.text()).window.document.querySelector("textarea[name='questiontext[text]']"));
    }
    journal.marker=(await list()).questions.find(q=>q.slotId===marker.slotId); checkpoint();
    const afterMarker=fields(await readForm(context,editQuestionUrl(cmid,journal.marker.questionId)));
    const protectedFields = f=>f.filter(f=>f.name!=="questiontext[text]");
    assert.deepEqual(protectedFields(afterMarker),protectedFields(marker.fields));
    assert.equal(get(afterMarker,"questiontext[text]"),markerHtml);

    const currentContent=await content();
    for (const change of updates) {
      const actual=currentContent.contentPages.find(p=>p.contentId===change.contentId);
      assert.ok([page(change.contentId).contentHtml,change.contentHtml].some(html=>html.trim()===actual.contentHtml.trim()),`Unreviewed content changes in ${change.contentId}`);
    }
    await post("moodle-worksheet-content-pages/update-batch",{worksheetUrl:worksheetUrl(cmid),contentPages:updates});
    journal.contentUpdated=true; checkpoint();
    const updatedContent=await content();
    let p3=updatedContent.contentPages.find(p=>p.contentName===newContent.contentName);
    if (!p3) {
      const created=await post("moodle-worksheet-content-pages/create",{worksheetUrl:worksheetUrl(cmid),...newContent});
      assert.equal(created.createdContentPages.length,1); p3=created.createdContentPages[0];
    }
    assert.equal(p3.contentHtml.trim(),newContent.contentHtml.trim());
    journal.page3=p3.contentId; checkpoint();

    for (const [pageNumber,id] of [[3,p3.contentId],[9,0]]) {
      const url=`${origin}/mod/moeworksheets/connect.php?cmid=${cmid}&page=${pageNumber}`;
      const r=await context.get(url);
      const doc=new JSDOM(await r.text(),{url:r.url()}).window.document;
      const form=doc.querySelector("select[name='contents']")?.closest("form"); assert.ok(form);
      assert.ok([...form.querySelector("select[name='contents']").options].some(o=>o.value===String(id)));
      form.querySelector("select[name='contents']").value=String(id);
      const response=await context.post(form.action,{data:serialize(form).toString(),headers:{"Content-Type":"application/x-www-form-urlencoded"}});
      assert.ok(response.ok());
      const check=await context.get(url);
      assert.equal(new JSDOM(await check.text()).window.document.querySelector("select[name='contents']").value,String(id));
    }
    }
    if (!process.argv.includes("--verify-only")) {
      const active=(await list()).questions.find(q=>q.slotId===marker3.slotId);
      const form=await readForm(context,editQuestionUrl(cmid,active.questionId));
      const current=fields(form);
      const currentText=get(current,"questiontext[text]");
      assert.ok([get(marker3.fields,"questiontext[text]"),marker3Html].includes(currentText));
      if(currentText!==marker3Html) {
        form.querySelector("[name='questiontext[text]']").value=marker3Html;
        const r=await context.post(form.action,{data:serialize(form).toString(),headers:{"Content-Type":"application/x-www-form-urlencoded"}});
        assert.ok(r.ok());
        assert.ok(!body(await r.text()).querySelector("textarea[name='questiontext[text]']"));
      }
      journal.marker3=(await list()).questions.find(q=>q.slotId===marker3.slotId);checkpoint();
      const actual=fields(await readForm(context,editQuestionUrl(cmid,journal.marker3.questionId)));
      assert.equal(get(actual,"questiontext[text]"),marker3Html);
      assert.deepEqual(actual.filter(f=>f.name!=="questiontext[text]"),marker3.fields.filter(f=>f.name!=="questiontext[text]"));
      console.log("MOE Marker page 3: separate reference and marking columns saved");
    }
    const questions=await list(); const finalContent=await content();
    assert.equal(questions.questionCount,32);
    const originalSlots=new Set(baseline.questions.questions.map(q=>q.slotId));
    const unchanged = q=>({slotId:q.slotId,pageLabel:q.pageLabel,questionName:q.questionName,questionType:q.questionType});
    assert.deepEqual(questions.questions.filter(q=>originalSlots.has(q.slotId)).map(unchanged),baseline.questions.questions.map(unchanged));
    for (const original of baseline.questions.questions) {
      const current=questions.questions.find(q=>q.slotId===original.slotId);
      if (![marker.slotId,marker3.slotId].includes(original.slotId)) assert.equal(current.questionId,original.questionId);
    }
    for (const original of baseline.content.contentPages) {
      const actual=finalContent.contentPages.find(p=>p.contentId===original.contentId).contentHtml;
      const change=updates.find(p=>p.contentId===original.contentId);
      assert.equal(change?actual.trim():actual,change?change.contentHtml.trim():original.contentHtml);
    }
    save("after.json",{questions,content:finalContent});
    journal.verified=true; checkpoint();
    console.log("Lesson 6 verified: 26 original items preserved, 6 content items added, 9 worksheet pages preserved.");
  } finally { await context.dispose(); }
}
