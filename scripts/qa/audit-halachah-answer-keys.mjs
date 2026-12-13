import fs from 'node:fs';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {JSDOM} from 'jsdom';
import {downloadGoogleDriveWordFile} from '../../src/word-lesson/parse/googleDriveFolder.ts';

const base='output/qa/live/halacha-transfer-2026-10-19';
const targets=[
 {unit:'unit-1',id:'1PyvSImGufSL2i_wWPBNSkNfDUAeu8bCYpgECP5lqK90',needle:'האם נעשתה',options:2,native:true},
 {unit:'unit-2',id:'17YaAOuXUqkdKLGpzZm8lg-6qUX5PlRZe',needle:'מה עמדתו',options:4,native:false},
];
const reports=[];
for(const t of targets){
 const buffer=await downloadGoogleDriveWordFile({fileId:t.id,fileName:t.id+'.docx',downloadUrl:t.native?`https://docs.google.com/document/d/${t.id}/export?format=docx`:`https://drive.google.com/uc?export=download&id=${t.id}`});
 fs.writeFileSync(`${base}/${t.unit}/${t.id}.key-review-current.docx`,buffer);
 const zip=await JSZip.loadAsync(buffer);
 const dom=new JSDOM(await zip.file('word/document.xml').async('string'),{contentType:'text/xml'});
 const ps=[...dom.window.document.getElementsByTagName('w:p')];
 const text=p=>[...p.getElementsByTagName('w:t')].map(t=>t.textContent).join('');
 const index=ps.findIndex(p=>text(p).includes(t.needle));assert.ok(index>0);
 const options=ps.slice(index+1,index+1+t.options).map(p=>({text:text(p),styles:[...new Set([...p.getElementsByTagName('w:rPr')].map(n=>n.outerHTML))],highlightedText:[...p.getElementsByTagName('w:r')].filter(r=>r.querySelector('highlight')||r.getElementsByTagName('w:highlight').length||r.getElementsByTagName('w:shd').length).map(text)}));
 const commentDom=zip.file('word/comments.xml')?new JSDOM(await zip.file('word/comments.xml').async('string'),{contentType:'text/xml'}):null;
 const comments=commentDom?[...commentDom.window.document.getElementsByTagName('w:comment')].map(c=>({id:c.getAttribute('w:id'),text:text(c)})):[];
 const sourcePassage=ps.map(text).filter(s=>/ועושים שבת כחול|זלזול שבת|מחלוקת בשאלה האם.*אינו מתכוון/u.test(s));
 reports.push({unit:t.unit,fileId:t.id,sourceUrl:`https://docs.google.com/document/d/${t.id}/edit`,checkedAt:new Date().toISOString(),marker:text(ps[index-1]),question:text(ps[index]),options,sourcePassage,comments});
 console.log(JSON.stringify({unit:t.unit,question:text(ps[index]),marker:text(ps[index-1]),options:options.map(({text,highlightedText})=>({text,highlightedText})),sourcePassage}));
 commentDom?.window.close();dom.window.close();
}
fs.writeFileSync(`${base}/answer-key-source-review.json`,JSON.stringify(reports,null,2));
