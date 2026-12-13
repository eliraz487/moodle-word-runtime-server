import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { contextForMoodle, serialize } from "./audit-berakhot-review.mjs";

const origin = process.env.MOODLE_ORIGIN;
const worksheetUrl = process.env.MOODLE_WORKSHEET_URL;
const contentId = process.env.MOODLE_CONTENT_ID;
const videoUrl = process.env.OPENING_VIDEO_URL;
const output = path.resolve(process.env.MOODLE_VIDEO_AUDIT_DIR ?? "output/qa/live/berakhot-lesson-6-opening-video");
assert.ok(origin && worksheetUrl && contentId && videoUrl, "Moodle and video environment variables are required");
const worksheet = new URL(worksheetUrl);
const video = new URL(videoUrl);
assert.equal(worksheet.origin, origin);
assert.equal(worksheet.pathname, "/mod/moeworksheets/view.php");
assert.ok(/^www\.youtube\.com$|^youtu\.be$/.test(video.hostname), "Only a YouTube opening video is allowed");
const cmid = worksheet.searchParams.get("id");
assert.ok(cmid);
const videoId = video.hostname === "youtu.be" ? video.pathname.slice(1) : video.searchParams.get("v");
assert.match(videoId ?? "", /^[A-Za-z0-9_-]{11}$/);
fs.mkdirSync(output, { recursive: true });
const save = (name, value) => fs.writeFileSync(path.join(output, name), JSON.stringify(value, null, 2));
const text = node => node?.textContent?.replace(/\s+/gu, " ").trim() ?? "";
const normalize = html => html.replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//g, "$1{draft}/");

const context = await contextForMoodle();
async function getDoc(url) {
  const response = await context.get(url, { timeout: 120000 });
  assert.ok(response.ok() && new URL(response.url()).origin === origin, `Read failed: ${new URL(url).pathname}`);
  return new JSDOM(await response.text(), { url: response.url() }).window.document;
}
async function readContent(id) {
  const url = `${origin}/mod/moeworksheets/editcontent.php?id=${id}&action=edit&cmid=${cmid}`;
  const doc = await getDoc(url);
  const form = doc.querySelector("textarea[name='html_editor[text]']")?.closest("form");
  assert.ok(form, `Content form missing for ${id}`);
  return {
    id: String(id),
    name: form.querySelector("[name='additionalcontentname']")?.value ?? "",
    type: form.querySelector("[name='contenttype']:checked")?.value ?? "",
    html: form.querySelector("textarea[name='html_editor[text]']").value,
    form,
  };
}
async function allContent() {
  const list = await getDoc(`${origin}/mod/moeworksheets/additionalcontentlist.php?cmid=${cmid}`);
  const ids = [...new Set([...list.querySelectorAll("a[href*='editcontent.php'][href*='id=']")]
    .map(a => new URL(a.href).searchParams.get("id")).filter(Boolean))];
  const pages = [];
  for (const id of ids) {
    const page = await readContent(id);
    pages.push({ id: page.id, name: page.name, type: page.type, html: normalize(page.html) });
  }
  return pages;
}
async function worksheetLayout() {
  const doc = await getDoc(`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`);
  let page = null;
  return [...doc.querySelectorAll("li.page,li.slot")].flatMap(node => {
    if (node.classList.contains("page")) {
      page = node.id;
      return [];
    }
    const anchor = node.querySelector(".activityinstance a[href]");
    return [{ slot: node.id, page, questionId: new URL(anchor.href).searchParams.get("id"),
      type: [...node.classList].find(name => name.startsWith("qtype_")), name: text(node.querySelector(".questionname")) }];
  });
}
async function selectedContent(pageNumber) {
  const doc = await getDoc(`${origin}/mod/moeworksheets/connect.php?cmid=${cmid}&page=${pageNumber}`);
  const select = doc.querySelector("select[name='contents']");
  assert.ok(select);
  return select.value;
}

try {
  const beforePages = await allContent();
  const beforeLayout = await worksheetLayout();
  assert.equal(beforePages.length, 8, "Unexpected content-page count; stop before writing");
  assert.equal(await selectedContent(1), contentId, "The target content is not assigned to worksheet page 1");
  const before = await readContent(contentId);
  assert.equal(before.name, "עמוד 1");
  const body = new JSDOM(before.html).window.document.body;
  const wrapper = body.querySelector(".word-toshba-body,.word-toshba-video");
  assert.ok(wrapper);
  const placeholder = [...wrapper.querySelectorAll("p")].find(p => text(p) === "לינק לסרטון שעוד לא מוכן");
  const existing = wrapper.querySelector(`iframe[src*='${videoId}']`);
  assert.ok(placeholder || existing, "Expected the exact opening-video placeholder or the requested video");
  let desiredHtml = before.html;
  if (!existing) {
    assert.equal(wrapper.querySelectorAll("iframe").length, 0, "Do not replace an existing video implicitly");
    wrapper.classList.remove("word-toshba-body");
    wrapper.classList.add("word-toshba-video");
    const shell = body.ownerDocument.createElement("div");
    shell.setAttribute("style", "position:relative;width:100%;padding-top:56.25%;margin:16px 0;overflow:hidden;box-sizing:border-box;");
    const iframe = body.ownerDocument.createElement("iframe");
    iframe.setAttribute("src", `https://www.youtube.com/embed/${videoId}`);
    iframe.setAttribute("title", "סרטון פתיחה: ברכת כוהנים");
    iframe.setAttribute("style", "position:absolute;inset:0;width:100%;height:100%;border:0;");
    iframe.setAttribute("allow", "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share");
    iframe.setAttribute("allowfullscreen", "allowfullscreen");
    shell.append(iframe);
    placeholder.replaceWith(shell);
    desiredHtml = body.innerHTML;
  }
  save("before.json", { worksheetUrl, cmid, contentId, videoUrl, pages: beforePages, layout: beforeLayout,
    pageOneConnection: await selectedContent(1) });
  if (!existing) {
    before.form.querySelector("textarea[name='html_editor[text]']").value = desiredHtml;
    const action = new URL(before.form.action);
    assert.equal(action.origin, origin);
    assert.equal(action.pathname, "/mod/moeworksheets/editcontent.php");
    const response = await context.post(action.href, {
      data: serialize(before.form).toString(),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      timeout: 120000,
    });
    assert.ok(response.ok() && new URL(response.url()).origin === origin);
    const responseDoc = new JSDOM(await response.text()).window.document;
    const errors = [...responseDoc.querySelectorAll(".alert-danger,.invalid-feedback,.error")].map(text).filter(Boolean);
    assert.deepEqual(errors, []);
    assert.ok(!responseDoc.querySelector("textarea[name='html_editor[text]']"), "Moodle returned the unsaved content form");
  }
  const afterPages = await allContent();
  const afterLayout = await worksheetLayout();
  const after = afterPages.find(page => page.id === contentId);
  assert.ok(after);
  const afterDoc = new JSDOM(after.html).window.document;
  const iframe = afterDoc.querySelector(`iframe[src='https://www.youtube.com/embed/${videoId}']`);
  assert.ok(iframe);
  assert.equal(iframe.getAttribute("title"), "סרטון פתיחה: ברכת כוהנים");
  assert.ok(iframe.hasAttribute("allowfullscreen"));
  assert.ok(!text(afterDoc.body).includes("לינק לסרטון שעוד לא מוכן"));
  assert.match(text(afterDoc.body), /ברכת כוהנים היא ברכה שנאמרת בבית הכנסת/u);
  assert.match(text(afterDoc.body), /צפו בסרטון וענו על השאלות בעקבותיו/u);
  assert.deepEqual(afterLayout, beforeLayout, "Question order or page placement changed");
  assert.equal(await selectedContent(1), contentId, "Page 1 content assignment changed");
  for (const page of beforePages.filter(page => page.id !== contentId)) {
    assert.deepEqual(afterPages.find(candidate => candidate.id === page.id), page, `Unrelated content page ${page.id} changed`);
  }
  save("after.json", { pages: afterPages, layout: afterLayout, pageOneConnection: await selectedContent(1),
    verification: { embeddedVideoId: videoId, accessibleTitle: iframe.getAttribute("title"), unrelatedPagesPreserved: 7,
      questionsPreserved: beforeLayout.length, alreadyApplied: Boolean(existing) } });
  console.log(JSON.stringify({ cmid, contentId, videoId, contentPages: afterPages.length,
    questionsPreserved: beforeLayout.length, unrelatedPagesPreserved: 7, alreadyApplied: Boolean(existing) }));
} finally {
  await context.dispose();
}
