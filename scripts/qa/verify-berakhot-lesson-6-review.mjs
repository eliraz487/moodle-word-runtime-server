import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { JSDOM } from "jsdom";
import { contextForMoodle, fields, readForm, editQuestionUrl, post, worksheetUrl } from "./audit-berakhot-review.mjs";
import { output, cmid, origin, read, save } from "./audit-berakhot-lesson-6-review.mjs";

const context = await contextForMoodle();
const parse = (html,url) => new JSDOM(html, { url }).window.document;
const safePost = async form => {
  const url = new URL(form.action);
  assert.equal(url.origin,origin);
  assert.equal(url.pathname,"/mod/moeworksheets/startattempt.php","Only teacher previews may be started, never submitted student answers");
  const data=Object.fromEntries([...form.querySelectorAll("input[name]")].map(e=>[e.name,e.value]));
  assert.equal(data.cmid,String(cmid));
  return context.post(url.href,{form:data});
};
const hash=html=>createHash("sha256").update(html).digest("hex");
try {
  const after=read("after.json");
  const before=read("before.json");
  const applied=read("applied.json");
  const plan=read("plan.json");
  const live=await post("moodle-worksheet-questions",{worksheetUrl:worksheetUrl(cmid)});
  assert.deepEqual(live,after.questions);
  const associations=[];
  for(let n=1;n<=9;n++) {
    const r=await context.get(`${origin}/mod/moeworksheets/connect.php?cmid=${cmid}&page=${n}`);
    const doc=parse(await r.text(),r.url());
    const selected=doc.querySelector("select[name='contents']"); assert.ok(selected);
    const expected=n===3?String(applied.page3):n===9?"0":read("associations-before.json").find(p=>p.page===n).fields[0].value;
    assert.equal(selected.value,expected);
    associations.push({page:n,contentId:Number(selected.value)});
  }
  const beforeEdit=parse(fs.readFileSync(path.join(output,"edit-before.html"),"utf8"),worksheetUrl(cmid));
  const currentEditResponse=await context.get(worksheetUrl(cmid));
  const currentEdit=parse(await currentEditResponse.text(),currentEditResponse.url());
  const grade=(doc,slot)=>new URL(doc.getElementById(`slot-${slot}`).querySelector("a.preview").href).searchParams.get("maxmark");
  for (const q of before.questions.questions) assert.equal(grade(currentEdit,q.slotId),grade(beforeEdit,q.slotId),`Slot grade changed: ${q.slotId}`);

  let response=await context.get(`${origin}/mod/moeworksheets/view.php?id=${cmid}`);
  let doc=parse(await response.text(),response.url());
  const resume=[...doc.forms].find(f=>new URL(f.action).pathname==="/mod/moeworksheets/startattempt.php");
  assert.ok(resume); response=await safePost(resume);
  doc=parse(await response.text(),response.url());
  const newPreview=[...doc.forms].find(f=>f.querySelector("input[name='forcenew']"));
  assert.ok(newPreview,"Moodle must offer a teacher-only new preview");
  assert.equal(newPreview.querySelector("input[name='forcenew']").value,"1");
  response=await safePost(newPreview);
  const attemptUrl=new URL(response.url());
  assert.equal(attemptUrl.pathname,"/mod/moeworksheets/attempt.php");
  assert.equal(attemptUrl.searchParams.get("cmid"),String(cmid));
  const pages=[];
  for(let n=1;n<=9;n++) {
    const url=new URL(attemptUrl);url.searchParams.set("page",String(n-1));
    const r=await context.get(url.href);assert.ok(r.ok());assert.equal(new URL(r.url()).pathname,attemptUrl.pathname);
    const html=await r.text();
    fs.writeFileSync(path.join(output,`native-preview-page-${n}.html`),html);
    const doc=parse(html,r.url());
    const left=doc.querySelector("#moeworksheets_question");
    const right=doc.querySelector("#additional_content");
    const split=doc.querySelector("#questions")?.classList.contains("is-split-view");
    assert.ok(left);
    assert.equal(Boolean(split),![3,5,9].includes(n),`Unexpected native split layout on page ${n}`);
    const workArea=[3,5].includes(n)?right:left;
    const expected=plan.descriptions.filter(d=>d.pageNumber===n);
    for(const item of expected) assert.ok(left.querySelector(`[data-berakhot-review='${item.key}']`),`Missing moved content ${item.key}`);
    if(n===1) {
      assert.ok(!right.querySelector(".word-toshba-section-title,.word-toshba-summary,.word-toshba-segment-title"));
      assert.ok(left.querySelector(".word-toshba-summary"));
    }
    if(n===3||n===4) {
      const reference=n===3?workArea.querySelector(".word-moemarker-reference"):right;
      assert.ok(reference?.querySelector(".word-toshba-mishna"));
      assert.ok(reference.querySelector(".word-toshba-mishna-commentary"));
      assert.ok(!reference.textContent.includes("בזמן הברכה הכוהנים נושאים"));
      if(n===3) {
        const columns=workArea.querySelector(".word-moemarker-reference-layout");
        assert.equal(columns.style.display,"flex");assert.equal(columns.style.flexWrap,"wrap");
        const task=columns.querySelector(".word-moemarker-task");
        assert.ok(task.querySelector(".word-moemarker-instruction"));
        assert.ok(task.querySelector(".word-moemarker-source"));
        assert.equal(reference.style.userSelect,"none");
      }
    }
    if(n===4) {
      const teaching=left.querySelector("[data-berakhot-review='p4-fingers']");
      assert.ok(teaching.querySelector("img"));
      const qs=[...left.querySelectorAll(".que")];
      const index=qs.findIndex(q=>q.contains(teaching));
      assert.ok(qs[index-1].textContent.includes("לאיזה מן המנהגים"));
      assert.ok(qs[index+1].textContent.includes("איזה מסר מתחזק"));
    }
    if(n===5) assert.ok(workArea.querySelector("[data-berakhot-review='p5-title']"));
    if(n===6||n===7) {
      const tip=right.querySelector(".lesson-embed__tooltip");assert.ok(tip);
      assert.ok(tip.title.length>100);assert.equal(tip.tabIndex,0);
    }
    if(n===7) {
      assert.ok(!right.textContent.includes("קישור לברכת כוהנים בכותל"));
      assert.ok(right.querySelector("iframe[src*='aynlBUfaHMo']"));
    }
    if(n===9) {
      assert.ok(!right||!right.textContent.trim());
      const qs=[...left.querySelectorAll(".que")];
      assert.ok(qs[0].querySelector("[data-berakhot-review='p9-title']"));
      assert.ok(qs.at(-1).querySelector("[data-berakhot-review='p9-summary']"));
    }
    const tables=[];
    for(const textarea of left.querySelectorAll("textarea[name$='_answer']")) {
      if(!textarea.value.includes("<table"))continue;
      const table=parse(textarea.value).querySelector("table");
      tables.push({rows:table.rows.length,columns:table.rows[0].cells.length,htmlHash:hash(textarea.value)});
    }
    const media=[...left.querySelectorAll("img"),...(right?.querySelectorAll("img")??[])].filter(i=>!i.closest(".info,.questionflag")).map(i=>({alt:i.alt,sourceHash:hash(i.getAttribute("src")??"")}));
    pages.push({page:n,split:Boolean(split)||n===3,nativeSplit:Boolean(split),questionItems:workArea.querySelectorAll(".que").length,contentItems:expected.map(d=>d.key),tables,images:media.length});
    console.log(`Native Moodle preview page ${n}: layout and content checked`);
  }
  assert.deepEqual(pages.filter(p=>p.tables.length).map(p=>[p.page,p.tables[0].rows,p.tables[0].columns]),[[1,6,2],[4,4,3],[7,4,2]]);
  for(const id of [3421346,3421350,3421355]) {
    const current=fields(await readForm(context,editQuestionUrl(cmid,id)));
    const original=read(`question-${id}-before.json`).fields;
    for(const name of ["responsetemplate[text]","responseformat","graderinfo[text]","defaultmark"]) assert.equal(current.find(f=>f.name===name)?.value,original.find(f=>f.name===name)?.value);
  }
  save("native-preview-verified.json",{cmid,attemptUrl:attemptUrl.href,pages,associations,originalGradesPreserved:true,tablesPreserved:true,missingOpeningVideo:true,screenshotVerification:false});
} finally { await context.dispose(); }
