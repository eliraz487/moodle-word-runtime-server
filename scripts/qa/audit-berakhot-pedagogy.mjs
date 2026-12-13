import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { contextForMoodle, fields, readForm, editQuestionUrl, worksheetUrl, targets } from "./audit-berakhot-review.mjs";

const origin = process.env.MOODLE_ORIGIN ?? "https://artzi.lms.education.gov.il";
const output = path.resolve("output/qa/live/berakhot-pedagogical-review-2026-09-10");
fs.mkdirSync(output, { recursive: true });
const save = (name, value) => fs.writeFileSync(path.join(output,name), JSON.stringify(value,null,2));
const plain = html => {
  const doc=new JSDOM(html).window.document;
  for(const e of doc.querySelectorAll("script,style,svg"))e.remove();
  for(const br of doc.querySelectorAll("br"))br.replaceWith(doc.createTextNode("\n"));
  for(const e of doc.querySelectorAll("p,div,li,tr,h1,h2,h3,section"))e.append(doc.createTextNode("\n"));
  for(const e of doc.querySelectorAll("td,th"))e.append(doc.createTextNode(" | "));
  return doc.body.textContent.replace(/[ \t]+/g," ").replace(/ *\n */g,"\n").replace(/\n{3,}/g,"\n\n").trim();
};
const media = html => {
  const d=new JSDOM(html).window.document;
  return [...d.querySelectorAll("img,iframe,a")].map(e=>({tag:e.tagName,url:e.getAttribute("href")??(e.getAttribute("src")?.startsWith("data:")?"embedded image":e.getAttribute("src")),alt:e.getAttribute("alt"),text:e.textContent.trim()}));
};
const selectFields = f => f.map(({options,...f})=>f);

if(process.argv.includes("--collect-related")) {
  const context=await contextForMoodle();
  const readonly={get:context.get.bind(context)};
  const activities=new Map();
  try {
    for(let number=1;number<=6;number++) {
      const lesson=JSON.parse(fs.readFileSync(path.join(output,`lesson-${number}.json`)));
      for(const q of lesson.questions) {
        const html=q.fields.find(f=>f.name==="questiontext[text]")?.value??"";
        for(const m of media(html).filter(m=>m.tag==="A")) {
          let url;try{url=new URL(m.url);}catch{continue;}
          if(url.origin!==origin||!/^\/mod\/(choice|forum|stickynotes|wordcloud)\/view\.php$/.test(url.pathname))continue;
          const cmid=Number(url.searchParams.get("id"));if(!Number.isInteger(cmid)||cmid<=0)continue;
          if(!activities.has(cmid)) {
            const form=await readForm(readonly,`${origin}/course/modedit.php?update=${cmid}&return=1`);
            activities.set(cmid,{cmid,type:url.pathname.split("/")[2],fields:selectFields(fields(form)),references:[]});
          }
          activities.get(cmid).references.push({lesson:number,question:q.questionName,questionId:q.questionId});
        }
      }
    }
    save("linked-activities.json",[...activities.values()]);
    console.log(`Read-only audit: ${activities.size} linked activities`);
  } finally {await context.dispose();}
}

if(process.argv.includes("--summarize")) {
  const stats=[];const images=[];
  for(let number=1;number<=6;number++) {
    const lesson=JSON.parse(fs.readFileSync(path.join(output,`lesson-${number}.json`)));
    const get=(q,name)=>q.fields.find(f=>f.name===name)?.value??"";
    const types={};for(const q of lesson.questions)types[q.questionType]=(types[q.questionType]??0)+1;
    const essays=lesson.questions.filter(q=>/essay/.test(q.questionType));
    const row={lesson:number,name:lesson.name,cmid:lesson.cmid,pages:lesson.associations.length,items:lesson.questions.length,types,open:essays.length,openZero:essays.filter(q=>q.slotGrade===0).length,openNoRubric:essays.filter(q=>!plain(get(q,"graderinfo[text]"))).length,openNoSample:essays.filter(q=>!plain(get(q,"responsesample[text]"))).length,openAutograded:essays.filter(q=>get(q,"enableautograde")!=="0").length,tables:essays.filter(q=>get(q,"responsetemplate[text]").includes("<table")).length,totalGrade:lesson.questions.reduce((s,q)=>s+q.slotGrade,0)};
    stats.push(row);
    const htmlItems=[...lesson.content.map(c=>({key:`content-${c.contentId}`,html:c.html})),...lesson.questions.map(q=>({key:`question-${q.questionId}`,html:get(q,"questiontext[text]")}))];
    for(const item of htmlItems) {
      const doc=new JSDOM(item.html).window.document;
      for(const [i,img] of [...doc.querySelectorAll("img")].entries()) {
        const src=img.getAttribute("src")??"";
        const m=src.match(/^data:image\/(png|jpeg|webp);base64,([a-zA-Z0-9+/=\s]+)$/);
        if(!m)continue;
        const name=`lesson-${number}-${item.key}-image-${i+1}.${m[1]==="jpeg"?"jpg":m[1]}`;
        fs.writeFileSync(path.join(output,name),Buffer.from(m[2],"base64"));
        images.push({lesson:number,key:item.key,file:name,alt:img.getAttribute("alt")});
      }
    }
  }
  save("coverage.json",stats);save("images.json",images);
  console.log(JSON.stringify({stats,images},null,2));
}

if(process.argv.includes("--read-related")) {
  const activities=JSON.parse(fs.readFileSync(path.join(output,"linked-activities.json")));
  for(const a of activities) {
    console.log(JSON.stringify({cmid:a.cmid,type:a.type,references:a.references,fields:a.fields.filter(f=>/^(name|intro(?:editor)?\[text\]|option\[\d+\]|column\[|title|description|question)/.test(f.name)).map(f=>({...f,value:plain(f.value)}))}));
  }
}

if(process.argv.includes("--collect")) {
  const context=await contextForMoodle();
  // The audit exposes GET only. It never submits a form, starts an attempt or edits Moodle.
  const readonly={get:context.get.bind(context)};
  try {
    for(const [index,cmid] of targets.entries()) {
      const lesson=index+1;
      const file=lesson===6?"output/qa/live/berakhot-lesson-6-review-2026-09-10/after.json":`output/qa/live/berakhot-answer-tables-2026-09-10/lesson-${lesson}-after.json`;
      const baseline=JSON.parse(fs.readFileSync(file));
      const edit=await readonly.get(worksheetUrl(cmid));
      assert.equal(new URL(edit.url()).origin,origin);
      const doc=new JSDOM(await edit.text(),{url:edit.url()}).window.document;
      const slots=[...doc.querySelectorAll("li.slot[id^='slot-']")];
      assert.equal(slots.length,baseline.questions.questionCount);
      const settings=fields(await readForm(readonly,`${origin}/course/modedit.php?update=${cmid}&return=1`));
      const result={lesson,cmid,name:settings.find(f=>f.name==="name")?.value,settings,questions:[],content:[],associations:[]};
      for(const slot of slots) {
        const slotId=Number(slot.id.slice(5));
        const known=baseline.questions.questions.find(q=>q.slotId===slotId);assert.ok(known);
        const link=slot.querySelector("a.preview");assert.ok(link);
        const url=new URL(link.href);const questionId=Number(url.searchParams.get("id"));
        const form=await readForm(readonly,editQuestionUrl(cmid,questionId));
        const q={...known,questionId,slotGrade:Number(url.searchParams.get("maxmark")),fields:fields(form)};
        save(`lesson-${lesson}-question-${questionId}.json`,q);
        result.questions.push(q);
      }
      const list=await readonly.get(`${origin}/mod/moeworksheets/additionalcontentlist.php?cmid=${cmid}`);
      const listDoc=new JSDOM(await list.text(),{url:list.url()}).window.document;
      const links=[...listDoc.querySelectorAll(".content a[href*='editcontent.php'][href*='id=']")];
      const seen=new Set();
      for(const link of links) {
        const id=Number(new URL(link.href).searchParams.get("id"));if(seen.has(id))continue;seen.add(id);
        const r=await readonly.get(link.href);const d=new JSDOM(await r.text()).window.document;
        const html=d.querySelector("textarea[name='html_editor[text]']")?.value;assert.equal(typeof html,"string");
        result.content.push({contentId:id,name:d.querySelector("input[name='additionalcontentname']").value,html});
      }
      const pages=[...doc.querySelectorAll("li.page[id^='page-']")].map(e=>Number(e.id.slice(5)));
      for(const n of pages) {
        const r=await readonly.get(`${origin}/mod/moeworksheets/connect.php?cmid=${cmid}&page=${n}`);
        const selected=new JSDOM(await r.text()).window.document.querySelector("select[name='contents']");assert.ok(selected);
        result.associations.push({page:n,contentId:Number(selected.value)});
      }
      const end=await readonly.get(worksheetUrl(cmid));
      const endDoc=new JSDOM(await end.text(),{url:end.url()}).window.document;
      const fingerprint=d=>[...d.querySelectorAll("li.slot[id^='slot-']")].map(e=>({slot:e.id,id:new URL(e.querySelector("a.preview").href).searchParams.get("id")}));
      assert.deepEqual(fingerprint(endDoc),fingerprint(doc),"Lesson changed during read-only audit");
      save(`lesson-${lesson}.json`,result);
      console.log(`Read-only audit: lesson ${lesson}, ${slots.length} items, ${result.content.length} content records, ${pages.length} pages`);
    }
  }finally{await context.dispose();}
}

if(process.argv.includes("--read-lesson")) {
  const number=Number(process.argv[process.argv.indexOf("--read-lesson")+1]);
  const lesson=JSON.parse(fs.readFileSync(path.join(output,`lesson-${number}.json`)));
  console.log(`LESSON ${number}: ${lesson.name}`);
  console.log("SETTINGS",JSON.stringify(selectFields(lesson.settings.filter(f=>/intro\[|^attempts$|preferredbehaviour|canredo|grade$|timelimit|navmethod/.test(f.name))).map(f=>({...f,value:plain(f.value)}))));
  for(const a of lesson.associations) {
    console.log(`\nPAGE ${a.page} CONTENT ${a.contentId}`);
    const p=lesson.content.find(p=>p.contentId===a.contentId);
    if(p){console.log(plain(p.html));console.log("MEDIA",JSON.stringify(media(p.html)));}
    for(const q of lesson.questions.filter(q=>q.pageLabel===`עמוד ${a.page}`)) {
      const f=name=>q.fields.find(f=>f.name===name)?.value??"";
      console.log(`\nQUESTION ${q.questionName} ID ${q.questionId} SLOT_GRADE ${q.slotGrade}`);
      console.log(plain(f("questiontext[text]")));
      console.log("OPTIONS_AND_ANSWERS",JSON.stringify(q.fields.filter(f=>/^answer\[|^fraction\[|^subquestions?\[|^subanswers?\[|^correctanswer$|^single$|^responsetemplate\[text\]|^graderinfo\[text\]|^responsesample\[text\]|^generalfeedback\[text\]|^feedback\[/.test(f.name)&&f.value).map(f=>({name:f.name,text:plain(f.value)}))));
      const m=media(f("questiontext[text]"));if(m.length)console.log("MEDIA",JSON.stringify(m));
    }
  }
}
