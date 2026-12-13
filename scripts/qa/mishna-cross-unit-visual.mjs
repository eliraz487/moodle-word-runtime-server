import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {root,read,save,origin,value,digest} from './mishna-cross-unit-review.mjs';
import {headingSelector,textOf} from './mishna-cross-unit-format.mjs';

const stage=process.argv[2];assert.ok(['before','after'].includes(stage));
const selected=new Set((process.env.MISHNA_CROSS_VISUAL_CMIDS??'').split(',').filter(Boolean).map(Number));
const width=Number(process.env.MISHNA_CROSS_VISUAL_WIDTH??1440);
const tablesOnly=process.env.MISHNA_CROSS_TABLES_ONLY==='1';
const tag=process.env.MISHNA_CROSS_VISUAL_TAG??'';
const focus=new Set((process.env.MISHNA_CROSS_VISUAL_PAGES??'').split(',').filter(Boolean));
const force=process.env.MISHNA_CROSS_VISUAL_FORCE==='1';
assert.ok(!force||focus.size,'Forced rechecks require an explicit page allowlist');
assert.match(tag,/^[a-z0-9-]*$/u);
const targets=read('audit.json').filter(m=>!m.protected&&m.type==='moeworksheets'&&(!selected.size||selected.has(m.cmid)));
const filename=`visual-${stage}-${width}${tag?`-${tag}`:''}.json`,results=fs.existsSync(path.join(root,filename))?read(filename):[];
const key=s=>String(s??'').replace(/\s+/gu,'').trim();
const b=await chromium.launch({channel:'chrome',headless:true});
try{
 const context=await b.newContext({storageState:process.env.MOODLE_STORAGE_STATE_PATH??'output/qa/live/moodle-storage-state.json',viewport:{width,height:1000},locale:'he-IL'}),p=await context.newPage();
 for(const target of targets){
  const baseline=read(`before/module-${target.cmid}.json`),pages=[...new Set(baseline.questions.filter(q=>!tablesOnly||/<table\b/iu.test(value(q.fields,'responsetemplate[text]')??'')).map(s=>s.page))].filter(page=>!focus.size||focus.has(`${target.cmid}:${page}`));
  const fingerprint=stage==='after'?digest({headingSelector,patches:read('plan.json').filter(p=>p.cmid===target.cmid)}):'before';
  const completed=page=>!force&&results.some(r=>r.cmid===target.cmid&&r.page===page&&(stage==='before'||r.fingerprint===fingerprint));
  if(pages.every(completed))continue;
  await p.goto(`${origin}/mod/moeworksheets/view.php?id=${target.cmid}`,{waitUntil:'domcontentloaded',timeout:60000});
  const cont=p.getByRole('button',{name:'המשך בצפיה המוקדמת האחרונה',exact:true});
  if(await cont.count()){await cont.click();await p.waitForLoadState('domcontentloaded');await p.getByRole('button',{name:'צפיה־מקדימה חדשה',exact:true}).click();}
  else await p.getByRole('button',{name:'תצוגה מקדימה',exact:true}).click();
  await p.waitForURL('**/mod/moeworksheets/attempt.php?**',{timeout:60000});assert.ok(await p.getByRole('button',{name:'צפיה־מקדימה חדשה',exact:true}).count(),'Teacher preview only');const base=new URL(p.url());
  for(const page of pages){
   if(completed(page))continue;
   const url=new URL(base);url.searchParams.set('page',String(page-1));await p.goto(url.href,{waitUntil:'domcontentloaded',timeout:60000});await p.locator('#region-main .que').first().waitFor();
   await p.evaluate(()=>Promise.race([document.fonts.ready,new Promise(resolve=>setTimeout(resolve,5000))]));
   const expected=baseline.questions.filter(q=>q.page===page),editors=[];
   for(const q of await p.locator('#region-main .que').all()){
    const text=await q.locator('.qtext').innerText();const source=expected.find(s=>{const original=textOf(value(s.fields,'questiontext[text]'));return original&&key(text).includes(key(original));});
    if(!source||!/<table\b/iu.test(value(source.fields,'responsetemplate[text]')??''))continue;
    if(value(source.fields,'responseformat')!=='editor')continue;
    await q.locator('.tox-tinymce').first().waitFor({timeout:30000});
    const iframe=q.locator('.tox-edit-area iframe').first();await iframe.waitFor({timeout:30000});const frame=await(await iframe.elementHandle()).contentFrame();assert.ok(frame,'Response editor frame missing');
    await frame.locator('body table').first().waitFor({timeout:15000});
    editors.push({slot:source.slot,lines:Number(value(source.fields,'responsefieldlines')),...await frame.evaluate(()=>({height:innerHeight,bodyHeight:document.body.scrollHeight,tables:[...document.querySelectorAll('table')].map(t=>({height:t.getBoundingClientRect().height,top:t.getBoundingClientRect().top}))}))});
   }
   const metrics=await p.evaluate(async selector=>{
    const r=document.querySelector('#region-main'),content=document.querySelector('#additional_content'),images=[...r.querySelectorAll('img')];await Promise.race([Promise.all(images.map(i=>i.decode().catch(()=>{}))),new Promise(resolve=>setTimeout(resolve,15000))]);
    const titles=[...r.querySelectorAll(selector)];for(const s of r.querySelectorAll('.word-toshba-summary')){const first=s.firstElementChild;if(first&&first.textContent.length<100&&/לסיכום|סיכום העמוד/u.test(first.textContent))titles.push(first);}
    return{viewport:innerWidth,documentWidth:document.documentElement.scrollWidth,sourceText:content?.innerText??'',sourceMedia:content?.querySelectorAll('img,iframe,video,audio').length??0,
     questions:[...r.querySelectorAll('.que')].map(q=>({text:q.querySelector('.qtext')?.innerText,width:q.clientWidth,scrollWidth:q.scrollWidth,submitButtons:q.querySelectorAll('[name$="-submit"]').length})),
     titles:titles.filter(t=>t.textContent.trim()&&t.textContent.length<=300).map(t=>({text:t.textContent.trim(),font:getComputedStyle(t).fontFamily,size:getComputedStyle(t).fontSize,textSizes:[...t.querySelectorAll('h1,h2,h3,h4,h5,h6,p,div,span,strong,font')].filter(e=>/[א-תA-Za-z0-9]/u.test(e.textContent)).map(e=>getComputedStyle(e).fontSize)})),
     brokenImages:images.filter(i=>!i.naturalWidth).map(i=>({alt:i.alt,src:i.src})),
    };
   },headingSelector);
   const contentId=baseline.connections.find(c=>c.page===page)?.contentId;const bound=baseline.content.find(c=>c.id===contentId);
   if(bound&&(textOf(value(bound.fields,'html_editor[text]'))||/<(?:img|iframe|video|audio)\b/u.test(value(bound.fields,'html_editor[text]'))))assert.ok(metrics.sourceText.trim()||metrics.sourceMedia,'Attached source disappeared');
   if(stage==='after')for(const title of metrics.titles){assert.equal(title.size,'24px',`Title size: ${target.cmid} page ${page}`);assert.ok(title.textSizes.every(size=>size==='24px'),`Nested title size: ${target.cmid} page ${page}`);}
   const file=`screenshots-${stage}-${width}${tag?`-${tag}`:''}/${target.cmid}-page-${page}.png`;fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});await p.screenshot({path:path.join(root,file),fullPage:true,animations:'disabled'});
   const result={cmid:target.cmid,unit:baseline.unit,page,contentId,editors,...metrics,screenshot:file,fingerprint},previous=results.findIndex(r=>r.cmid===target.cmid&&r.page===page);if(previous<0)results.push(result);else results[previous]=result;save(filename,results);console.log(JSON.stringify({cmid:target.cmid,page,titles:metrics.titles.length,editors:editors.length,badImages:metrics.brokenImages.length,questions:metrics.questions.length}));
  }
 }
}finally{await b.close();}
