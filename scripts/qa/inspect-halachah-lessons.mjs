import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { JSDOM } from 'jsdom';
import { parseLessonDocx } from '../../src/word-lesson/parseLessonDocx.ts';
import { downloadGoogleDriveWordFile } from '../../src/word-lesson/parse/googleDriveFolder.ts';

const base='output/qa/live/halacha-transfer-2026-10-19';
const units=JSON.parse(fs.readFileSync(path.join(base,'manifest.json')));
const save=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value,null,2));};
if(!process.env.HALACHA_FILE_ID){
 for(const unit of units)for(const lesson of unit.lessons.filter(l=>l.fileId)){
  const result=spawnSync(process.execPath,[...process.execArgv,fileURLToPath(import.meta.url)],{stdio:'inherit',env:{...process.env,HALACHA_FILE_ID:lesson.fileId}});
  assert.equal(result.status,0,lesson.name);
 }
 process.exit(0);
}
for(const unit of units)for(const lesson of unit.lessons.filter(l=>l.fileId===process.env.HALACHA_FILE_ID)){
 const root=path.join(base,unit.key),file=path.join(root,`${lesson.fileId}.docx`);
 if(!fs.existsSync(file)){
  const native=lesson.mimeType==='application/vnd.google-apps.document';
  const buffer=await downloadGoogleDriveWordFile({fileId:lesson.fileId,fileName:lesson.selected.text+'.docx',downloadUrl:native?`https://docs.google.com/document/d/${lesson.fileId}/export?format=docx`:`https://drive.google.com/uc?export=download&id=${lesson.fileId}`});
  save(file,buffer);
 }
 const buffer=fs.readFileSync(file),zip=await JSZip.loadAsync(buffer),xml=await zip.file('word/document.xml').async('string');
 const dom=new JSDOM(xml,{contentType:'text/xml'}),ns='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
 const source=[...dom.window.document.getElementsByTagNameNS(ns,'p')].map((p,index)=>({index,text:[...p.getElementsByTagNameNS(ns,'t')].map(t=>t.textContent).join(''),highlights:[...p.getElementsByTagNameNS(ns,'r')].map(r=>({text:[...r.getElementsByTagNameNS(ns,'t')].map(t=>t.textContent).join(''),highlight:r.getElementsByTagNameNS(ns,'highlight')[0]?.getAttributeNS(ns,'val'),color:r.getElementsByTagNameNS(ns,'color')[0]?.getAttributeNS(ns,'val')})).filter(r=>r.highlight||r.color)}));
 dom.window.close();save(path.join(root,`${lesson.fileId}.source.json`),source);save(path.join(root,`${lesson.fileId}.source.txt`),source.map(p=>`${p.index}: ${p.text}`).join('\n'));
 if(zip.file('word/comments.xml'))save(path.join(root,`${lesson.fileId}.comments.xml`),await zip.file('word/comments.xml').async('string'));
 const parsed=await parseLessonDocx(buffer);save(path.join(root,`${lesson.fileId}.parsed.json`),parsed);
 const questions=parsed.pages.flatMap(p=>p.questions);
 const result={unit:unit.key,number:lesson.number,name:lesson.name,fileId:lesson.fileId,bytes:buffer.length,meta:parsed.meta,pages:parsed.pages.length,questions:questions.length,types:Object.fromEntries([...new Set(questions.map(q=>q.questionType))].map(type=>[type,questions.filter(q=>q.questionType===type).length]))};
 save(path.join(root,`lesson-${lesson.number}.inspection.json`),result);console.log(JSON.stringify(result));
}
