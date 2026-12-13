import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { JSDOM,VirtualConsole } from 'jsdom';
import { contextForMoodle,readForm,fields } from './audit-berakhot-review.mjs';

export const root=path.resolve('output/qa/live/halacha-lesson-1-review-2026-10-30');
export const origin=process.env.MOODLE_ORIGIN??'https://artzi.lms.education.gov.il',cmid=1854174,courseId=16856;
assert.equal(origin,'https://artzi.lms.education.gov.il','This review is scoped to the approved Moodle course');
export const load=file=>JSON.parse(fs.readFileSync(path.join(root,file),'utf8'));
export const save=(file,data)=>{const target=path.join(root,file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,JSON.stringify(data,null,2));};
export const parse=(html,url=origin)=>new JSDOM(html??'',{url,virtualConsole:new VirtualConsole()}).window.document;
export const plain=html=>{const d=parse(html);d.querySelectorAll('style,script').forEach(e=>e.remove());const s=d.body.textContent.replace(/\s+/gu,' ').trim();d.defaultView.close();return s;};
export const value=(items,name)=>items.find(f=>f.name===name)?.value;
export const compact=form=>fields(form).map(({options,...field})=>field);
export async function documentAt(context,url){const r=await context.get(url,{timeout:120000});assert.ok(r.ok()&&new URL(r.url()).origin===origin,'Authenticated Moodle read required');return parse(await r.text(),r.url());}
export function slots(d){let page=0;return [...d.querySelectorAll('li.page,li.slot')].flatMap(e=>{
  if(e.classList.contains('page')){page++;return [];}
  const a=e.querySelector('.activityinstance a[href*="question.php"]');assert.ok(a);
  return [{slot:e.id,page,qid:new URL(a.href).searchParams.get('id'),url:a.href,name:e.querySelector('.questionname')?.textContent,type:[...e.classList].find(c=>c.startsWith('qtype_')),maxmark:new URL(e.querySelector('a.preview').href).searchParams.get('maxmark')}];
});}
export async function snapshot(context,stage){
  if(stage==='before')assert.ok(!fs.existsSync(path.join(root,'before.json')),'Do not replace the original baseline');
  const form=await readForm(context,`${origin}/course/modedit.php?update=${cmid}&return=1`);assert.equal(form.querySelector('[name=course]').value,String(courseId));
  assert.ok(form.querySelector('[name=name]').value.includes('ארבעת יסודות השבת'),'Wrong lesson');
  const result={cmid,courseId,name:form.querySelector('[name=name]').value,settings:compact(form),questions:[],content:[],connections:[],activities:[]};form.ownerDocument.defaultView.close();
  const edit=await documentAt(context,`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`);result.slots=slots(edit);
  const links=[...new Set([...edit.querySelectorAll('a[href*="connect.php"]')].map(a=>a.href))];save(`${stage}-edit.json`,{html:edit.documentElement.outerHTML});edit.defaultView.close();
  for(const q of result.slots){const f=await readForm(context,q.url);result.questions.push({...q,fields:compact(f)});f.ownerDocument.defaultView.close();}
  for(const url of links){const d=await documentAt(context,url);result.connections.push({page:Number(new URL(url).searchParams.get('page')),contentId:d.querySelector('[name=contents]').value});d.defaultView.close();}
  const list=await documentAt(context,`${origin}/mod/moeworksheets/additionalcontentlist.php?cmid=${cmid}`);
  for(const a of list.querySelectorAll('.content a[href*="editcontent.php"][href*="id="]')){
    const id=new URL(a.href).searchParams.get('id');if(result.content.some(c=>c.id===id))continue;
    const d=await documentAt(context,a.href);result.content.push({id,url:a.href,name:d.querySelector('[name=additionalcontentname]').value,html:d.querySelector('[name="html_editor[text]"]').value});d.defaultView.close();
  }
  list.defaultView.close();
  for(const id of [1854175,1854176]){const f=await readForm(context,`${origin}/course/modedit.php?update=${id}&return=1`);assert.equal(f.querySelector('[name=course]').value,String(courseId));result.activities.push({cmid:id,fields:compact(f)});f.ownerDocument.defaultView.close();}
  const section=await documentAt(context,`${origin}/course/view.php?id=${courseId}&section=2`);save(`${stage}-section.json`,{html:section.documentElement.outerHTML});section.defaultView.close();
  save(`${stage}.json`,result);console.log(JSON.stringify({stage,cmid,questions:result.questions.length,pages:result.connections.length,content:result.content.length}));return result;
}
async function images(){
  const doc=load('corrections-document.json'),tab=doc.tabs[0],order=[];
  function walk(content){for(const el of content??[]){if(el.paragraph)for(const e of el.paragraph.elements??[])if(e.inlineObjectElement)order.push(e.inlineObjectElement.inlineObjectId);for(const row of el.table?.tableRows??[])for(const cell of row.tableCells??[])walk(cell.content);}}
  walk(tab.body.content);const manifest=[];
  for(const [i,id]of order.entries()){
    const source=tab.inlineObjects[id].inlineObjectProperties.embeddedObject.imageProperties.contentUri;
    assert.equal(new URL(source).hostname,'docs.google.com');const r=await fetch(source,{signal:AbortSignal.timeout(60000)});assert.ok(r.ok,'Correction screenshot unavailable');
    const file=`corrections-images/${String(i+1).padStart(2,'0')}.png`,target=path.join(root,file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,Buffer.from(await r.arrayBuffer()));manifest.push({number:i+1,id,file});
  }
  save('corrections-images.json',manifest);console.log(JSON.stringify({downloaded:manifest.length}));
}
function outline(){const current=load('before.json');console.log('SETTINGS',plain(value(current.settings,'introeditor[text]')));
  for(const con of current.connections){console.log('PAGE',con.page,'CONTENT',con.contentId,plain(current.content.find(c=>c.id===con.contentId)?.html));for(const q of current.questions.filter(q=>q.page===con.page))console.log(JSON.stringify({slot:q.slot,type:q.type,mark:q.maxmark,name:q.name,text:plain(value(q.fields,'questiontext[text]')),template:plain(value(q.fields,'responsetemplate[text]'))}));}
}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(import.meta.filename)){
  const mode=process.argv[2];
  if(mode==='images')await images();
  else if(mode==='outline')outline();
  else if(['audit','after'].includes(mode)){const c=await contextForMoodle();try{await snapshot(c,mode==='audit'?'before':'after');}finally{await c.dispose();}}
  else throw new Error('Modes: audit, after, images, outline');
}
