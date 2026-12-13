import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { JSDOM } from "jsdom";

const root=path.resolve("output/qa/live/berakhot-design-sample-2026-10-12");
const sync=JSON.parse(fs.readFileSync(path.join(root,"live/sync.json")));
const content=JSON.parse(fs.readFileSync(path.join(root,"prepared/content.json")));
const expectedCounts=[1,1,1,1,1,2,1,1,3,3,1,1];
const expectedLabels=new Map(content.map(p=>[p.pageNumber,[...new JSDOM(p.contentHtml).window.document.querySelectorAll("[data-design-sample]")].map(n=>n.getAttribute("data-design-sample"))]));
const dir=path.join(root,"visual");fs.mkdirSync(dir,{recursive:true});
const report={desktop:[],mobile:[],activities:[]};
const browser=await chromium.launch({channel:"chrome",headless:true});
try{
 const c=await browser.newContext({storageState:"output/qa/live/moodle-storage-state.json",viewport:{width:1440,height:1050},locale:"he-IL"});
 const p=await c.newPage();p.setDefaultTimeout(20000);
 await p.goto(sync.worksheetCreatedUrl,{waitUntil:"domcontentloaded"});
 const continuation=p.getByRole("button",{name:"המשך בצפיה המוקדמת האחרונה",exact:true});
 if(await continuation.count()){
   await continuation.click();await p.waitForURL("**/mod/moeworksheets/attempt.php?**");
   await p.getByRole("button",{name:"צפיה־מקדימה חדשה",exact:true}).click();
 }else await p.getByRole("button",{name:"תצוגה מקדימה",exact:true}).click();
 await p.waitForURL("**/mod/moeworksheets/attempt.php?**");
 const attempt=new URL(p.url());
 fs.writeFileSync(path.join(root,"live/final-attempt.json"),JSON.stringify({url:p.url()}));
 for(let i=1;i<=12;i++){
   const url=new URL(attempt);url.searchParams.set("page",String(i-1));
   await p.goto(url.href,{waitUntil:"domcontentloaded"});await p.locator(".que").first().waitFor({state:"visible"});
   await p.evaluate(()=>document.fonts.ready);
   await p.locator("#region-main img").evaluateAll(async es=>Promise.all(es.map(e=>e.complete?null:new Promise(resolve=>{e.addEventListener("load",resolve,{once:true});e.addEventListener("error",resolve,{once:true});setTimeout(resolve,10000)}))));
   const info=await p.locator("#region-main").evaluate(e=>({
     questions:e.querySelectorAll(".que").length,
     labels:[...e.querySelectorAll("[data-design-sample]")].map(n=>n.dataset.designSample),
     brokenImages:[...e.querySelectorAll("img")].filter(n=>n.getBoundingClientRect().width>0&&(!n.complete||!n.naturalWidth)).map(n=>n.alt),
     videos:[...e.querySelectorAll("iframe[src*='youtube']")].map(n=>n.src),
     buttonLinks:[...e.querySelectorAll(".que a[target='_blank']")].filter(n=>/\/mod\/(choice|stickynotes|wordcloud)\//.test(n.href)).map(n=>({href:n.href,color:getComputedStyle(n).color,border:getComputedStyle(n).borderTopColor,text:n.innerText})),
     sourcePresent:!!e.querySelector(".word-moemarker-source"),
     questionText:e.querySelector(".que.wordselect .qtext")?.innerText,
     overflow:[...e.querySelectorAll("[data-design-sample],.qtext")].filter(n=>n.scrollWidth>n.clientWidth+3).map(n=>n.dataset.designSample??n.className),
   }));
   assert.equal(info.questions,expectedCounts[i-1],`Wrong question count on page ${i}`);
   assert.deepEqual(info.labels,expectedLabels.get(i)??[],`Missing content on page ${i}`);
   assert.deepEqual(info.brokenImages,[],`Broken images on page ${i}`);
   if(i===2)assert.ok(info.videos.length===1);
   if(i===10){assert.equal(info.buttonLinks.length,3);for(const link of info.buttonLinks){assert.equal(link.color,"rgb(178, 98, 36)");assert.equal(link.border,"rgb(178, 98, 36)");assert.ok(sync.createdExternalActivities.some(a=>new URL(a.viewUrl).searchParams.get("id")===new URL(link.href).searchParams.get("id")));}}
   if(i===11)assert.ok(info.sourcePresent,"MOE Marker source absent");
   if(i===12){assert.ok((await p.locator(".que").innerText()).includes("סמנו את שם הברכה"));assert.ok(!(info.questionText??"").includes("סמנו את שם הברכה"));}
   if(i===6){const frames=p.locator(".que .tox-edit-area iframe");await frames.first().waitFor({state:"visible"});assert.equal(await frames.count(),2);for(const el of await frames.elementHandles()){const f=await el.contentFrame();assert.ok(await f.locator("table").count()>0,"Response table missing");}}
   if(i===9)assert.ok(await p.locator("input.droptarget").count()>4);
   if(i===8)assert.ok(await p.locator(".que input[type=file],.que .filemanager,.que .fp-btn-add").count()>0);
   const file=`desktop-${String(i).padStart(2,"0")}.png`;await p.screenshot({path:path.join(dir,file),fullPage:true});
   await p.locator("#region-main").evaluate(e=>{for(const n of e.querySelectorAll("div")){if(n.scrollHeight>n.clientHeight+100&&/auto|scroll/.test(getComputedStyle(n).overflowY))n.scrollTop=n.scrollHeight;}});
   await p.screenshot({path:path.join(dir,`desktop-${String(i).padStart(2,"0")}-bottom.png`),fullPage:true});
   report.desktop.push({page:i,file,...info});console.log(JSON.stringify({page:i,questions:info.questions,contentVerified:true,overflow:info.overflow}));
   fs.writeFileSync(path.join(dir,"report.json"),JSON.stringify(report,null,2));
 }
 for(const activity of sync.createdExternalActivities){
   await p.goto(activity.viewUrl,{waitUntil:"domcontentloaded"});
   assert.ok(!/GeneralError|nidp/.test(p.url()));
   const headings=await p.locator("h1,h2").allTextContents();
   assert.ok(headings.some(t=>t.trim()===activity.activityName));
   await p.screenshot({path:path.join(dir,`activity-${activity.activityType}.png`),fullPage:true});
   report.activities.push({type:activity.activityType,url:p.url(),titlePresent:true});
 }
 await p.setViewportSize({width:390,height:844});
 for(const i of [1,4,10,12]){
   const url=new URL(attempt);url.searchParams.set("page",String(i-1));await p.goto(url.href,{waitUntil:"domcontentloaded"});await p.locator(".que").first().waitFor();
   await p.screenshot({path:path.join(dir,`mobile-${i}.png`),fullPage:true});
   const overflow=await p.locator("#region-main").evaluate(e=>[...e.querySelectorAll("[data-design-sample],.qtext")].filter(n=>n.clientWidth>0&&n.scrollWidth>n.clientWidth+3).map(n=>n.dataset.designSample??n.className));
   report.mobile.push({page:i,overflow});
 }
}finally{fs.writeFileSync(path.join(dir,"report.json"),JSON.stringify(report,null,2));await browser.close();}
assert.equal(report.desktop.length,12);assert.equal(report.activities.length,3);
console.log(JSON.stringify({pages:12,activities:3,mobile:report.mobile}));
