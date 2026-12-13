import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { JSDOM } from 'jsdom';
import { parseLessonDocx } from '../../src/word-lesson/parseLessonDocx.ts';
import { root, units, save } from './tzedaka-tefila-review.mjs';

const ns='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const summary=[];
for(const [unit,config] of Object.entries(units)) for(let lesson=1;lesson<=config.cmids.length;lesson++) {
  const buffer=fs.readFileSync(path.join(root,`source/${unit}-${lesson}.docx`));
  const zip=await JSZip.loadAsync(buffer);
  const d=new JSDOM(await zip.file('word/document.xml').async('string'),{contentType:'text/xml'}).window.document;
  const paragraphs=[...d.getElementsByTagNameNS(ns,'p')].map((p,index)=>({index,text:[...p.getElementsByTagNameNS(ns,'t')].map(t=>t.textContent).join(''),
    runs:[...p.getElementsByTagNameNS(ns,'r')].map(r=>({text:[...r.getElementsByTagNameNS(ns,'t')].map(t=>t.textContent).join(''),
      highlight:r.getElementsByTagNameNS(ns,'highlight')[0]?.getAttributeNS(ns,'val'),shading:r.getElementsByTagNameNS(ns,'shd')[0]?.getAttributeNS(ns,'fill'),
      color:r.getElementsByTagNameNS(ns,'color')[0]?.getAttributeNS(ns,'val')}))}));
  d.defaultView.close();save(`source/${unit}-${lesson}.paragraphs.json`,paragraphs);
  const parsed=await parseLessonDocx(buffer);save(`source/${unit}-${lesson}.parsed.json`,parsed);
  const item={unit,lesson,pages:parsed.pages.length,questions:parsed.pages.reduce((n,p)=>n+p.questions.length,0),paragraphs:paragraphs.length,
    lastPages:parsed.pages.slice(-2).map(p=>({page:p.pageNumber,title:p.pageTitle,content:p.contentBlocks.map(b=>({type:b.presentation,text:b.text})),questions:p.questions.map(q=>({number:q.questionNumber,type:q.questionType,text:q.questionText}))}))};
  summary.push(item);console.log(JSON.stringify(item));
}
save('source/summary.json',summary);
