import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {contextForMoodle,readForm,serialize} from './audit-berakhot-review.mjs';
import {root,load,save,parse,plain,value,compact,documentAt,slots,origin,cmid,courseId} from './halacha-lesson-1-review.mjs';

const plan=load('plan.json'),before=load('before.json'),mode=process.argv[2];
assert.equal(plan.cmid,cmid);assert.equal(plan.courseId,courseId);
const receiptFile='apply-receipts.json';
const completed=key=>fs.existsSync(path.join(root,'receipts',`${key}.json`))?load(`receipts/${key}.json`):(fs.existsSync(path.join(root,receiptFile))?load(receiptFile):[]).find(r=>r.key===key);
// One receipt per operation keeps independently resumable phases from overwriting each other.
const receipt=(key,data)=>{assert.ok(!completed(key));save(`receipts/${key}.json`,{key,...data,at:new Date().toISOString()});console.log(JSON.stringify({applied:key}));};
const normalize=t=>String(t??'').replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//gu,'$1{draft}/');
const same=(fields,updates)=>Object.entries(updates).every(([name,v])=>{
 const f=fields.find(f=>f.name===name);
 if(!f){if(v===''&&/^(?:answer|subanswers|subquestions)\[/u.test(name))return true;const index=name.match(/^fraction\[(\d+)\]$/u)?.[1];return index!==undefined&&Number(v)===0&&updates[`answer[${index}][text]`]==='';}
 return typeof v==='boolean'?f.checked===v:normalize(f.value)===normalize(v);
});
async function post(context,form,params){
 const r=await context.post(form.action,{data:params.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'},timeout:120000});assert.ok(r.ok()&&new URL(r.url()).origin===origin,'Native save unavailable');
 const d=parse(await r.text(),r.url()),errors=[...d.querySelectorAll('.invalid-feedback,.errormessage,.alert-danger,.errorbox')].map(e=>e.textContent.trim()).filter(Boolean);
 if(errors.length||d.querySelector('form.mform')){save('native-save-error.json',{path:new URL(r.url()).pathname,errors,html:d.documentElement.outerHTML});d.defaultView.close();throw new Error('Native form did not save; inspect the private error artifact before retrying');}d.defaultView.close();
}
function setValues(params,updates){for(const[name,v]of Object.entries(updates))params.set(name,typeof v==='boolean'?(v?'1':'0'):String(v));}
async function editListing(context){const d=await documentAt(context,`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`);return{d,items:slots(d)};}
async function noAttempts(context){const d=await documentAt(context,`${origin}/mod/moeworksheets/report.php?id=${cmid}&mode=overview`);assert.ok(/ניסיונות מענה:\s*0/u.test(d.querySelector('#region-main').textContent),'Existing student attempts require an explicit migration policy');d.defaultView.close();}
async function editQuestion(context,item){
 if(completed(item.slot))return;
 const listing=await editListing(context),current=listing.items.find(q=>q.slot===item.slot);assert.ok(current);listing.d.defaultView.close();
 const form=await readForm(context,current.url),fields=compact(form);
 if(!same(fields,item.values)){
   const original=before.questions.find(q=>q.slot===item.slot);assert.ok([normalize(value(original.fields,'questiontext[text]')),normalize(item.values['questiontext[text]']??value(original.fields,'questiontext[text]'))].includes(normalize(value(fields,'questiontext[text]'))),'Concurrent question edit; inspect instead of overwriting');
   const params=serialize(form);setValues(params,item.values);await post(context,form,params);
 }
 form.ownerDocument.defaultView.close();
 const after=await editListing(context),updated=after.items.find(q=>q.slot===item.slot);after.d.defaultView.close();const check=await readForm(context,updated.url);assert.ok(same(compact(check),item.values),`Question readback failed: ${item.slot}`);check.ownerDocument.defaultView.close();
 assert.equal(updated.maxmark,current.maxmark,'Keep original slot grade');receipt(item.slot,{...updated,fields:item.values});
}
async function editContent(context,item){
 const key=`content-${item.id}`;if(completed(key))return;
 const d=await documentAt(context,item.url),textarea=d.querySelector('[name="html_editor[text]"]'),form=textarea.form;
 assert.ok([normalize(item.before),normalize(item.after)].includes(normalize(textarea.value)),'Concurrent content edit');
 if(normalize(textarea.value)!==normalize(item.after)){const params=serialize(form);params.set('html_editor[text]',item.after);await post(context,form,params);}d.defaultView.close();
 const check=await documentAt(context,item.url);assert.equal(normalize(check.querySelector('[name="html_editor[text]"]').value),normalize(item.after));check.defaultView.close();receipt(key,{id:item.id,reason:item.reason});
}
async function createQuestions(context){
 for(const item of plan.additions){
  const key=`new-${item.key}`;if(completed(key))continue;
  const list=await editListing(context),add=list.d.querySelector('a.addquestion[href*="category="]');assert.ok(add);
  const category=new URL(add.href).searchParams.get('category');assert.equal(category,'306879');list.d.defaultView.close();
  const url=new URL('/question/bank/editquestion/question.php',origin);
  for(const[name,v]of Object.entries({courseid:String(courseId),cmid:String(cmid),category,returnurl:`/mod/moeworksheets/edit.php?cmid=${cmid}&addonpage=${item.page}`,appendqnumstring:'addquestion',qtype:item.kind}))url.searchParams.set(name,v);
  const form=await readForm(context,url.href),params=serialize(form);
  for(const f of item.sourceFields??[]){
   if(f.type==='select-multiple'||['name','questiontext[text]','idnumber'].includes(f.name)||/category/u.test(f.name))continue;
   if(![...form.elements].some(e=>e.name===f.name))continue;
   if(f.type==='checkbox'){if(f.checked)params.set(f.name,f.value);else params.delete(f.name);}else if(f.type!=='radio'||f.checked)params.set(f.name,f.value);
  }
  params.set('name',item.name??`עמוד ${item.page} | ${item.key}`);params.set('questiontext[text]',item.html);params.set('defaultmark',item.mark);params.set('idnumber',`review-20261030-halachah-1-${item.key}`);setValues(params,item.values??{});
  await post(context,form,params);form.ownerDocument.defaultView.close();
  const after=await editListing(context),created=after.items.filter(q=>!list.items.some(old=>q.slot===old.slot));assert.equal(created.length,1,'Inspect partially created question before retrying');after.d.defaultView.close();
  const check=await readForm(context,created[0].url);assert.equal(plain(value(compact(check),'questiontext[text]')),plain(item.html));assert.equal(value(compact(check),'idnumber'),`review-20261030-halachah-1-${item.key}`);check.ownerDocument.defaultView.close();
  assert.equal(Number(created[0].maxmark),Number(item.mark));receipt(key,{...created[0],kind:item.kind});
 }
}
async function createContent(context){
 if(completed('new-content'))return;
 const list=await documentAt(context,`${origin}/mod/moeworksheets/additionalcontentlist.php?cmid=${cmid}`);
 const links=[...list.querySelectorAll('a[href*="editcontent.php"]')],add=links.find(a=>!new URL(a.href).searchParams.has('id'));assert.ok(add,'Native new content form required');
 if(list.body.textContent.includes(plan.newContent.name)){
  const existing=links.filter(a=>new URL(a.href).searchParams.has('id')&&!before.content.some(c=>c.id===new URL(a.href).searchParams.get('id')));
  const candidates=[...new Map(existing.map(a=>[new URL(a.href).searchParams.get('id'),a.href]))];assert.equal(candidates.length,1,'Inspect unexpected new content before adopting it');
  const[id,url]=candidates[0],check=await documentAt(context,url);assert.equal(check.querySelector('[name=additionalcontentname]').value,plan.newContent.name);assert.equal(normalize(check.querySelector('[name="html_editor[text]"]').value),normalize(plan.newContent.html));check.defaultView.close();list.defaultView.close();receipt('new-content',{id,url,adoptedVerifiedCreation:true});return;
 }
 const url=add.href;list.defaultView.close();const d=await documentAt(context,url),form=d.querySelector('[name="html_editor[text]"]').form,params=serialize(form);
 params.set('additionalcontentname',plan.newContent.name);params.set('html_editor[text]',plan.newContent.html);await post(context,form,params);d.defaultView.close();
 const after=await documentAt(context,`${origin}/mod/moeworksheets/additionalcontentlist.php?cmid=${cmid}`);
 const candidates=[...after.querySelectorAll('.content a[href*="editcontent.php"][href*="id="]')].filter(a=>!before.content.some(c=>c.id===new URL(a.href).searchParams.get('id')));assert.equal(candidates.length,1);
 const created={id:new URL(candidates[0].href).searchParams.get('id'),url:candidates[0].href};after.defaultView.close();
 const check=await documentAt(context,created.url);assert.equal(normalize(check.querySelector('[name="html_editor[text]"]').value),normalize(plan.newContent.html));check.defaultView.close();receipt('new-content',created);
}
function nativeConfig(d){const html=d.documentElement.outerHTML,match=html.match(/init_resource_toolbox\((\{.*?\})\);/u);assert.ok(match);const config=JSON.parse(match[1]);
 const ajax=new URL(config.ajaxurl,origin);assert.equal(ajax.origin,origin);assert.equal(ajax.pathname,'/mod/moeworksheets/edit_rest.php');
 const sesskey=d.querySelector('input[name=sesskey]')?.value??html.match(/[?&]sesskey=([a-zA-Z0-9]+)/u)?.[1];assert.ok(sesskey);return{ajax:ajax.href,sesskey,courseid:String(courseId),moeworksheetsid:String(config.moeworksheetsid)};
}
async function action(context,config,payload){const{ajax,...base}=config,r=await context.post(ajax,{form:{...base,class:'resource',...payload},timeout:120000});assert.ok(r.ok());const body=await r.json();assert.ok(!body.error,'Native worksheet action failed');return body;}
async function structure(context){
 await noAttempts(context);assert.ok(plan.additions.every(q=>completed(`new-${q.key}`))&&completed('new-content'));
 const resolve=key=>key.startsWith('slot-')?key:completed(`new-${key}`).slot;
 const expected=plan.pages.map(items=>items.map(resolve));
 if(!completed('structure')){
  let current=await editListing(context);const config=nativeConfig(current.d);current.d.defaultView.close();
  for(const slot of plan.removeSlots)if(current.items.some(q=>q.slot===slot))await action(context,config,{field:'deletemultiple',ids:slot.replace('slot-','')});
  // Order within the original ten pages first, then add exactly one page break.
  let previous='0';
  for(const [i,items]of expected.entries())for(const slot of items){
   current=await editListing(context);const q=current.items.find(q=>q.slot===slot),index=current.items.indexOf(q),prev=current.items[index-1]?.slot.replace('slot-','')??'0';assert.ok(q);
   const alreadySplit=current.items.at(-1).page===11,page=alreadySplit?i+1:(i>=8?i:i+1);
   if(prev!==previous||q.page!==page){const node=current.d.getElementById(slot),sectionId=node.closest('li.section')?.id.replace('section-','');assert.ok(sectionId);
    await action(context,nativeConfig(current.d),{field:'move',id:slot.replace('slot-',''),previousid:previous,page:String(page),sectionId});
   }
   current.d.defaultView.close();previous=slot.replace('slot-','');
  }
  current=await editListing(context);assert.deepEqual(current.items.map(q=>q.slot),expected.flat());
  if(current.items.at(-1).page===10){const end=resolve('summary8'),link=current.d.getElementById(end).querySelector('a[data-action=addpagebreak]');assert.ok(link);const target=new URL(link.href);assert.equal(target.origin,origin);assert.equal(target.pathname,'/mod/moeworksheets/repaginate.php');const result=await documentAt(context,target.href);result.defaultView.close();}
  current.d.defaultView.close();current=await editListing(context);assert.deepEqual(current.items.map(q=>[q.slot,q.page]),expected.flatMap((items,i)=>items.map(slot=>[slot,i+1])));current.d.defaultView.close();receipt('structure',{slots:current.items,removedWorksheetSlots:plan.removeSlots,originalBankQuestionsDeleted:0,studentAttempts:0});
 }
 for(const con of plan.connections){
  const key=`connection-${con.page}`;if(completed(key))continue;
  const target=con.contentKey?completed('new-content').id:con.contentId,url=`${origin}/mod/moeworksheets/connect.php?cmid=${cmid}&page=${con.page}`;
  const d=await documentAt(context,url),select=d.querySelector('[name=contents]'),form=select.form;
  if(select.value!==target){const params=serialize(form);params.set('contents',target);await post(context,form,params);}d.defaultView.close();
  const check=await documentAt(context,url);assert.equal(check.querySelector('[name=contents]').value,target);check.defaultView.close();receipt(key,{page:con.page,contentId:target});
 }
}
const context=await contextForMoodle();try{
 if(mode==='questions'){await noAttempts(context);for(const q of plan.questions)await editQuestion(context,q);}
 else if(mode==='content'){for(const c of plan.contents)await editContent(context,c);await createContent(context);}
 else if(mode==='create')await createQuestions(context);
 else if(mode==='structure')await structure(context);
 else if(mode==='response-layout'){
  const item=plan.additions.find(a=>a.key==='four-preparations'),state=completed('new-four-preparations');assert.ok(item&&state);const listing=await editListing(context),q=listing.items.find(q=>q.slot===state.slot);assert.ok(q);listing.d.defaultView.close();
  const form=await readForm(context,q.url);assert.equal(form.querySelector('[name=idnumber]').value,'review-20261030-halachah-1-four-preparations');const params=serialize(form);params.set('responsefieldlines',item.values.responsefieldlines);await post(context,form,params);form.ownerDocument.defaultView.close();
  const after=await editListing(context),updated=after.items.find(p=>p.slot===q.slot);after.d.defaultView.close();const check=await readForm(context,updated.url);assert.equal(value(compact(check),'responsefieldlines'),'10');check.ownerDocument.defaultView.close();if(!completed('response-layout'))receipt('response-layout',{slot:q.slot,responsefieldlines:10});
 }
 else if(mode==='settings'){
  if(!completed('settings')){const form=await readForm(context,`${origin}/course/modedit.php?update=${cmid}&return=1`);assert.equal(form.querySelector('[name=course]').value,String(courseId));const params=serialize(form);setValues(params,plan.settings);await post(context,form,params);form.ownerDocument.defaultView.close();const check=await readForm(context,`${origin}/course/modedit.php?update=${cmid}&return=1`);assert.ok(same(compact(check),plan.settings));check.ownerDocument.defaultView.close();receipt('settings',{fields:Object.keys(plan.settings)});}
 }else throw new Error('Modes: questions, content, create, structure, settings, response-layout');
}finally{await context.dispose();}
