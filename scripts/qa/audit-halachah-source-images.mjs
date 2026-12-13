import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {JSDOM} from 'jsdom';
const root='output/qa/live/halacha-transfer-2026-10-19',reports=[];
const w='http://schemas.openxmlformats.org/wordprocessingml/2006/main',a='http://schemas.openxmlformats.org/drawingml/2006/main',r='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
for(const unit of JSON.parse(fs.readFileSync(path.join(root,'manifest.json'))))for(const lesson of unit.lessons.filter(l=>l.fileId)){
 const dir=path.join(root,unit.key),zip=await JSZip.loadAsync(fs.readFileSync(path.join(dir,lesson.fileId+'.docx')));
 const dom=new JSDOM(await zip.file('word/document.xml').async('string'),{contentType:'text/xml'}),ids=new Set();let body=false;
 for(const p of dom.window.document.getElementsByTagNameNS(w,'p')){
  const text=[...p.getElementsByTagNameNS(w,'t')].map(t=>t.textContent).join('').trim();if(/^\[(?:עמוד|עמ[׳']|מקטע)\s*\d+/u.test(text))body=true;
  if(!body)continue;
  for(const image of p.getElementsByTagNameNS(a,'blip')){const id=image.getAttributeNS(r,'embed');if(id)ids.add(id);}
  for(const image of p.getElementsByTagName('v:imagedata')){const id=image.getAttributeNS(r,'id');if(id)ids.add(id);}
 }
 const parsed=JSON.parse(fs.readFileSync(path.join(dir,'prepared',`lesson-${lesson.number}.parsed.json`))),render=JSON.parse(fs.readFileSync(path.join(dir,'prepared',`lesson-${lesson.number}.render.json`)));
 const images=parsed.pages.flatMap(p=>[...p.contentBlocks.flatMap(b=>b.embeddedImages??[]),...p.questions.flatMap(q=>q.raw.embeddedImages??[])]);
 const missing=[...ids].filter(id=>!images.some(i=>i.relationshipId===id));
 const notRendered=[...new Map(images.map(i=>[i.relationshipId,i])).values()].filter(i=>!render.previewPages.some(p=>p.html.includes(i.base64))&&!render.moduleXml.includes(i.base64)).map(i=>i.relationshipId);
 const result={unit:unit.key,lesson:Number(lesson.number),sourceImages:ids.size,parsedImages:new Set(images.map(i=>i.relationshipId)).size,missing,notRendered};reports.push(result);console.log(JSON.stringify(result));dom.window.close();
}
fs.writeFileSync(path.join(root,'source-image-coverage.json'),JSON.stringify(reports,null,2));assert.ok(reports.every(r=>!r.missing.length&&!r.notRendered.length),'Source image coverage gap');
