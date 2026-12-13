import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { JSDOM, VirtualConsole } from 'jsdom';
import { contextForMoodle, readForm, fields, serialize } from './audit-berakhot-review.mjs';

export const origin = process.env.MOODLE_ORIGIN ?? 'https://artzi.lms.education.gov.il';
export const root = path.resolve(process.env.UNIT_REVIEW_OUTPUT ?? 'output/qa/live/mishna-units-review-2026-10-29');
const defaultUnits = {
  tzedaka: { name: 'צדקה וחסד', section: 2, cmids: [1847723,1847726,1847730,1847736,1847741,1847745], source: 'output/qa/live/tzedaka-rebuild-2026-09-22' },
  tefila: { name: 'תפילה', section: 4, cmids: [1852736,1852749,1852756,1852761], source: 'output/qa/live/tefila-torah-transfer-2026-10-14/tefila' },
};
export const units = process.env.UNIT_REVIEW_CONFIG
  ? JSON.parse(fs.readFileSync(path.resolve(process.env.UNIT_REVIEW_CONFIG),'utf8')).units
  : defaultUnits;
assert.ok(units&&Object.keys(units).length,'Review units are required');
for(const config of Object.values(units)){
  assert.ok(config.name&&Number.isInteger(config.section)&&config.section>0&&config.source);
  assert.ok(Array.isArray(config.cmids)&&config.cmids.length&&config.cmids.every(cmid=>Number.isSafeInteger(cmid)&&cmid>0));
}
export const parse = (html, url = origin) => new JSDOM(html ?? '', { url, virtualConsole: new VirtualConsole() }).window.document;
export const load = name => JSON.parse(fs.readFileSync(path.join(root,name),'utf8'));
export const save = (name,data) => { const file=path.join(root,name); fs.mkdirSync(path.dirname(file),{recursive:true}); fs.writeFileSync(file,JSON.stringify(data,null,2)); };
export const value = (fields,name) => fields.find(f=>f.name===name)?.value;
export const plain = html => { const d=parse(html);d.querySelectorAll('script,style').forEach(e=>e.remove()); const text=d.body.textContent.replace(/\s+/gu,' ').trim();d.defaultView.close();return text; };
export const digest = html => createHash('sha256').update(html).digest('hex');
export const compact = form => fields(form).map(({options,...field})=>field);
export async function documentAt(context,url) {
  const r=await context.get(url,{timeout:120000});assert.ok(r.ok()&&new URL(r.url()).origin===origin,'Authenticated Moodle session required');
  return parse(await r.text(),r.url());
}
export function slots(d) {
  let page=0;
  return [...d.querySelectorAll('li.page,li.slot')].flatMap(e=>{
    if(e.classList.contains('page')) {page++;return [];}
    const a=e.querySelector('.activityinstance a');assert.ok(a);
    return [{slot:e.id,page,qid:new URL(a.href).searchParams.get('id'),url:a.href,name:e.querySelector('.questionname')?.textContent,
      type:[...e.classList].find(c=>c.startsWith('qtype_')),maxmark:new URL(e.querySelector('a.preview').href).searchParams.get('maxmark')}];
  });
}
export async function snapshot(context,unit,lesson,stage='before') {
  const config=units[unit];assert.ok(config);const cmid=config.cmids[lesson-1];assert.ok(cmid);
  const filename=`${stage}/${unit}-${lesson}.json`;
  if(stage==='before'&&fs.existsSync(path.join(root,filename)))return load(filename);
  const settings=await readForm(context,`${origin}/course/modedit.php?update=${cmid}&return=1`);
  assert.equal(settings.querySelector('[name=course]').value,'16845');
  const result={unit,lesson,cmid,name:settings.querySelector('[name=name]').value,settings:compact(settings),questions:[],content:[],connections:[],activities:[]};
  settings.ownerDocument.defaultView.close();
  const edit=await documentAt(context,`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`);
  result.slots=slots(edit);
  const links=[...new Set([...edit.querySelectorAll('a[href*="connect.php"]')].map(a=>a.href))];
  edit.defaultView.close();
  for(const q of result.slots){
    const form=await readForm(context,q.url);result.questions.push({...q,fields:compact(form),lineOptions:[...form.querySelectorAll('[name=responsefieldlines] option')].map(o=>Number(o.value))});form.ownerDocument.defaultView.close();
  }
  for(const url of links){const d=await documentAt(context,url);result.connections.push({page:Number(new URL(url).searchParams.get('page')),contentId:d.querySelector('[name=contents]')?.value});d.defaultView.close();}
  const list=await documentAt(context,`${origin}/mod/moeworksheets/additionalcontentlist.php?cmid=${cmid}`);
  for(const a of list.querySelectorAll('.content a[href*="editcontent.php"][href*="id="]')){
    const id=new URL(a.href).searchParams.get('id');if(result.content.some(c=>c.id===id))continue;
    const d=await documentAt(context,a.href);const html=d.querySelector('[name="html_editor[text]"]').value;
    result.content.push({id,url:a.href,name:d.querySelector('[name=additionalcontentname]').value,html,hash:digest(html)});d.defaultView.close();
  }
  list.defaultView.close();
  const ledger=JSON.parse(fs.readFileSync(`${config.source}/live/lesson-${lesson}.ledger.json`));
  for(const activity of ledger.externalActivities??[]){
    const id=new URL(activity.viewUrl).searchParams.get('id');const form=await readForm(context,`${origin}/course/modedit.php?update=${id}&return=1`);
    assert.equal(form.querySelector('[name=course]').value,'16845');result.activities.push({...activity,cmid:id,fields:compact(form)});form.ownerDocument.defaultView.close();
  }
  save(filename,result);return result;
}
async function audit(context,stage='before') {
  if(stage==='before')assert.ok(!fs.existsSync(path.join(root,'audit.json')),'Preserve immutable baseline');
  const report=[];
  for(const [unit,config]of Object.entries(units))for(const [i]of config.cmids.entries()){
    const r=await snapshot(context,unit,i+1,stage);const item={unit,lesson:i+1,cmid:r.cmid,name:r.name,questions:r.questions.length,pages:r.connections.length,content:r.content.length,activities:r.activities.length};
    report.push(item);console.log(JSON.stringify(item));
  }
  save(stage==='before'?'audit.json':'after-audit.json',report);
}
function outline(){
  for(const entry of load('audit.json')){
    const r=load(`before/${entry.unit}-${entry.lesson}.json`);console.log('\nUNIT',entry.unit,entry.lesson,r.name);
    for(const c of r.connections){const content=r.content.find(p=>p.id===c.contentId);console.log('PAGE',c.page,'CONTENT',content?.id,plain(content?.html).slice(0,220));
      for(const q of r.questions.filter(q=>q.page===c.page))console.log(JSON.stringify({slot:q.slot,page:q.page,type:q.type,name:q.name,text:plain(value(q.fields,'questiontext[text]')).slice(0,500),template:plain(value(q.fields,'responsetemplate[text]')).slice(0,140)}));
    }
  }
}
export async function submit(context,form){
  const response=await context.post(form.action,{data:serialize(form).toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'},timeout:120000});
  assert.ok(response.ok()&&new URL(response.url()).origin===origin,'Native save failed');return documentAtResponse(response);
}
async function documentAtResponse(response){return parse(await response.text(),response.url());}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(import.meta.filename)){
  const mode=process.argv[2];
  if(mode==='outline')outline();
  else if(['audit','after'].includes(mode)){
    const context=await contextForMoodle();try{await audit(context,mode==='audit'?'before':'after');}finally{await context.dispose();}
  }else throw new Error('Modes: audit, after, outline');
}
