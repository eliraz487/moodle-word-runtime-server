import assert from 'node:assert/strict';
import fs from 'node:fs';
import {contextForMoodle} from './audit-berakhot-review.mjs';
import {doc,parse,slots,origin} from './mishna-cross-unit-review.mjs';
import {root,read,save} from './mishna-recording-editor.mjs';

function objectAfter(text,marker){
 const at=text.indexOf(marker);assert.ok(at>=0,`Missing native configuration: ${marker}`);const start=text.indexOf('{',at);let depth=0,quoted=false,escape=false;
 for(let i=start;i<text.length;i++){const ch=text[i];if(escape){escape=false;continue;}if(quoted&&ch==='\\'){escape=true;continue;}if(ch==='"'){quoted=!quoted;continue;}if(!quoted){if(ch==='{')depth++;else if(ch==='}'&&--depth===0)return JSON.parse(text.slice(start,i+1));}}assert.fail('Unterminated native configuration');
}
async function upload(c,d){
 const html=d.documentElement.innerHTML,cfg=objectAfter(html,'M.cfg ='),repos=objectAfter(html,'"repositories":'),repo=Object.values(repos).find(r=>r.type==='upload'),input=d.querySelector('.que input[name$="answer:itemid"]'),answer=d.querySelector('.que textarea[name$="_answer"]');assert.ok(repo&&input&&answer&&cfg.contextid&&cfg.sesskey);
 const limit=html.match(/"maxbytes"\s*:\s*("[-\d]+"|[-\d]+)/u);assert.ok(limit,'Use the live editor upload limit');const maxbytes=Number(JSON.parse(limit[1]));assert.ok(Number.isFinite(maxbytes)&&maxbytes>=-1);
 const buffer=fs.readFileSync(`${root}/fixtures/qa-inline-recording.mp4`);if(maxbytes>0)assert.ok(buffer.length<maxbytes);
 const r=await c.post(`${origin}/repository/repository_ajax.php?action=upload`,{multipart:{repo_upload_file:{name:'qa-inline-recording.mp4',mimeType:'video/mp4',buffer},repo_id:String(repo.id),env:'editor',sesskey:cfg.sesskey,client_id:answer.id,itemid:input.value,ctx_id:String(cfg.contextid),maxbytes:String(maxbytes),areamaxbytes:'-1',savepath:'/',license:'allrightsreserved',author:'',title:'qa-inline-recording.mp4','accepted_types[]':'.mp4'},timeout:60000});assert.ok(r.ok());const data=await r.json();assert.ok(!data.error&&data.url,'Inline video upload must succeed');return data.url;
}
async function finish(c,d){
 const button=d.querySelector('button[name=finish],input[name=finish]');assert.ok(button?.form);const f=button.form;assert.equal(new URL(f.action).pathname,'/question/bank/previewquestion/preview.php','Teacher question preview only');
 const data=new URLSearchParams();for(const e of f.querySelectorAll('input[name],textarea[name],select[name]')){if(e.disabled||['submit','button','reset','file'].includes(e.type)||(['checkbox','radio'].includes(e.type)&&!e.checked))continue;data.append(e.name,e.value);}data.set(button.name,button.value||'1');
 const r=await c.post(f.action,{data:data.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'},timeout:60000});assert.ok(r.ok());assert.equal(new URL(r.url()).pathname,'/question/bank/previewquestion/preview.php');return parse(await r.text(),r.url());
}
const limit=Number(process.env.MISHNA_RECORDING_QA_LIMIT??0),results=(fs.existsSync(`${root}/native-media-qa.json`)?read('native-media-qa.json'):[]).map(({awaitsTeacherGrade,...record})=>record),c=await contextForMoodle();let done=0;
try{
 for(const patch of read('field-plan.json')){
  if(!read('field-receipts.json').some(r=>r.cmid===patch.cmid&&r.slot===patch.slot))continue;
  if(results.some(r=>r.cmid===patch.cmid&&r.slot===patch.slot&&r.passed))continue;
  const d=await doc(c,`${origin}/mod/moeworksheets/edit.php?cmid=${patch.cmid}`),q=slots(d).find(q=>q.slot===patch.slot);d.defaultView.close();assert.ok(q);
  let p=await doc(c,q.previewUrl);assert.equal(new URL(p.URL).pathname,'/question/bank/previewquestion/preview.php');assert.ok(p.querySelector('.que').classList.contains('manualgraded'),'The recording uses ordinary teacher grading');assert.equal(p.querySelectorAll('.que input[name$="_attachments"],.que .filemanager').length,0,'No separate attachment requirement');
  const mediaUrl=await upload(c,p),textarea=p.querySelector('.que textarea[name$="_answer"]');textarea.value=`<p><video controls="controls" width="160" height="90"><source src="${mediaUrl.replaceAll('&','&amp;')}" type="video/mp4"></video></p>`;
  const submitted=await finish(c,p);p.defaultView.close();p=submitted;
  assert.equal((p.querySelector('.que .validationerror')?.textContent??'').trim(),'','No word/file validation should reject an inline video');
  const video=p.querySelector('.que video source,.que video[src]'),url=video?.getAttribute('src');assert.ok(url&&url.includes('pluginfile.php')&&!url.includes('draftfile.php'),'The video must be saved as part of the answer');const que=p.querySelector('.que'),state=que.querySelector('.state')?.textContent.trim()??'';assert.ok(que.classList.contains('manualgraded'),'Ordinary teacher-grading behavior');assert.ok(!['correct','incorrect','partiallycorrect'].some(name=>que.classList.contains(name)),'Do not assign an automatic correctness verdict to a recording');
  const media=await c.get(new URL(url,origin).href);assert.ok(media.ok());assert.match(media.headers()['content-type'],/video\/mp4/u);assert.ok((await media.body()).length>1000);
  const result={cmid:patch.cmid,slot:q.slot,qid:q.qid,teacherPreviewOnly:true,inlineVideoSaved:true,noTypedWords:true,noSeparateFileInput:true,teacherGrading:true,state,scoreWeight:Number(q.maxmark),mediaReadable:true,passed:true};results.push(result);save('native-media-qa.json',results);p.defaultView.close();console.log(JSON.stringify(result));if(limit&&++done>=limit)break;
 }
}catch(e){console.error(JSON.stringify({error:e.name,message:e.message.split('\n')[0]}));process.exitCode=1;}finally{await c.dispose();}
