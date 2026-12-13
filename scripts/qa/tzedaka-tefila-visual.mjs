import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { root, units, load, save, origin } from './tzedaka-tefila-review.mjs';

const stage=process.argv[2]??'before';
assert.ok(['before','after'].includes(stage));
const width=Number(process.env.UNIT_VIEWPORT_WIDTH??1440);
const focus=(process.env.UNIT_FOCUS??'').split(',').filter(Boolean);
const browser=await chromium.launch({channel:'msedge',headless:true});
const report=focus.length&&fs.existsSync(path.join(root,`${stage}-visual-${width}.json`))?load(`${stage}-visual-${width}.json`):[];
try {
  const context=await browser.newContext({storageState:process.env.MOODLE_STORAGE_STATE_PATH??'output/qa/live/moodle-storage-state.json',viewport:{width,height:1050},locale:'he-IL'});
  const tab=await context.newPage();
  for(const [unit,config]of Object.entries(units))for(const [i,cmid]of config.cmids.entries()){
    const lesson=i+1;if(focus.length&&!focus.some(s=>s.startsWith(`${unit}:${lesson}:`)))continue;
    const baseline=load(`${stage}/${unit}-${lesson}.json`);
    await tab.goto(`${origin}/mod/moeworksheets/view.php?id=${cmid}`,{waitUntil:'networkidle',timeout:90000});
    const cont=tab.getByRole('button',{name:'המשך בצפיה המוקדמת האחרונה',exact:true});
    if(await cont.count()){
      await cont.click();await tab.waitForLoadState('domcontentloaded');
      await tab.getByRole('button',{name:'צפיה־מקדימה חדשה',exact:true}).click();
    }else await tab.getByRole('button',{name:'תצוגה מקדימה',exact:true}).click();
    await tab.waitForURL('**/mod/moeworksheets/attempt.php?**',{timeout:60000});
    assert.ok(await tab.getByRole('button',{name:'צפיה־מקדימה חדשה',exact:true}).count(),'Teacher preview only');
    const base=new URL(tab.url());
    for(const page of [...new Set(baseline.slots.map(q=>q.page))]){
      if(focus.length&&!focus.includes(`${unit}:${lesson}:${page}`))continue;
      const url=new URL(base);url.searchParams.set('page',String(page-1));
      await tab.goto(url.href,{waitUntil:'networkidle',timeout:90000});
      await tab.evaluate(()=>document.fonts.ready);
      const metrics=await tab.evaluate(()=>{
        const region=document.querySelector('#region-main');const content=document.querySelector('#additional_content');
        return {contentText:content?.innerText??'',contentHtml:content?.innerHTML??'',viewport:innerWidth,documentWidth:document.documentElement.scrollWidth,
          questions:[...region.querySelectorAll('.que')].map(q=>({id:q.id,type:q.className,text:q.querySelector('.qtext')?.innerText,html:q.querySelector('.qtext')?.innerHTML,width:q.clientWidth,scrollWidth:q.scrollWidth,
            rect:{x:q.getBoundingClientRect().x,y:q.getBoundingClientRect().y}})),
          images:[...region.querySelectorAll('img')].map(e=>({src:e.src.startsWith('data:')?'data-image':e.src,alt:e.alt,loaded:e.naturalWidth>0})),
          iframes:[...region.querySelectorAll('iframe')].map(e=>({src:e.src,width:e.clientWidth,height:e.clientHeight})),
        };
      });
      const editors=[];
      for(const q of await tab.locator('.que').all())for(const iframe of await q.locator('.tox-edit-area iframe').all()){
        const f=await(await iframe.elementHandle()).contentFrame();
        if(f)editors.push({qid:await q.getAttribute('id'),...await f.evaluate(()=>({height:innerHeight,bodyHeight:document.body.scrollHeight,html:document.body.innerHTML,tableHeights:[...document.querySelectorAll('table')].map(e=>e.getBoundingClientRect().height)}))});
      }
      const file=`${stage}-visual-${width}/${unit}-${lesson}-page-${page}.png`;
      fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});
      await tab.screenshot({path:path.join(root,file),fullPage:true,animations:'disabled'});
      const index=report.findIndex(p=>p.unit===unit&&p.lesson===lesson&&p.page===page);if(index>=0)report.splice(index,1);
      report.push({unit,lesson,page,cmid,...metrics,editors,screenshot:file});save(`${stage}-visual-${width}.json`,report);
      console.log(JSON.stringify({unit,lesson,page,questions:metrics.questions.length,overflow:metrics.questions.filter(q=>q.scrollWidth>q.width+2).length,badImages:metrics.images.filter(i=>!i.loaded).length}));
    }
  }
}finally{await browser.close();}
