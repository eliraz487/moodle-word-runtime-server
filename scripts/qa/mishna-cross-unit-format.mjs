import assert from 'node:assert/strict';
import {JSDOM,VirtualConsole} from 'jsdom';

export const recordingHelp='להקלטה לחצו על סמל המיקרופון בסרגל הכלים. בסיום ההקלטה אשרו את צירופה לתשובה.';
export const headingSelector='.word-toshba-segment-title,.word-toshba-page-title,.word-toshba-section-title';
export function documentFor(html){
 const d=new JSDOM('<!doctype html><html><head></head><body></body></html>',{virtualConsole:new VirtualConsole()}).window.document;
 // Setting a fragment in body keeps font links and styles in their original content position.
 d.body.innerHTML=html??'';return d;
}
export function textOf(html){const d=documentFor(html);d.querySelectorAll('script,style').forEach(e=>e.remove());const text=d.body.textContent.replace(/\s+/gu,' ').trim();d.defaultView.close();return text;}
export function resourceSignature(html){const d=documentFor(html);const result=[...d.querySelectorAll('a,img,iframe,video,audio,source,link')].map(el=>({tag:el.tagName,src:el.getAttribute('src'),href:el.getAttribute('href'),alt:el.getAttribute('alt'),poster:el.getAttribute('poster')}));d.defaultView.close();return result;}
export function normalizeHeadings(html){
 if(!/word-toshba-(?:segment-title|page-title|section-title|summary)/u.test(html??''))return{html,changed:0,headings:0};
 const d=documentFor(html);let changed=0;const titles=[...d.querySelectorAll(headingSelector)];
 for(const s of d.querySelectorAll('.word-toshba-summary')){const caption=s.firstElementChild;if(caption&&caption.textContent.length<100&&/לסיכום|סיכום העמוד/u.test(caption.textContent))titles.push(caption);}
 for(const title of titles){
  if(!title.textContent.trim()||title.textContent.length>300)continue;
  const set=(el,name,value)=>{if(el.style[name]!==value){el.style[name]=value;changed++;}};
  set(title,'fontSize','1.5rem');set(title,'fontFamily',"'Assistant','Segoe UI',Arial,sans-serif");set(title,'lineHeight','1.4');set(title,'letterSpacing','0');
  for(const el of title.querySelectorAll('div,p,h1,h2,h3,h4,h5,h6,span,strong,b,font,em,i')){
   if(!/[א-תA-Za-z0-9]/u.test(el.textContent))continue;
   set(el,'fontSize','inherit');set(el,'fontFamily','inherit');set(el,'lineHeight','inherit');
   if(el.tagName==='FONT'&&el.hasAttribute('size')){el.removeAttribute('size');changed++;}
   if(el.tagName==='FONT'&&el.hasAttribute('face')){el.removeAttribute('face');changed++;}
  }
 }
 const result=changed?d.body.innerHTML:html;d.defaultView.close();assert.equal(textOf(result),textOf(html),'Heading changes must preserve text');assert.deepEqual(resourceSignature(result),resourceSignature(html),'Heading changes must preserve all resources');
 return{html:result,changed,headings:titles.length};
}
export function addRecordingHelp(html){
 const d=documentFor(html),text=d.body.textContent;
 if(!/הקליטו|הקלטה של עצמכם/u.test(text)||/מיקרופון/u.test(text)){d.defaultView.close();return{html,changed:false};}
 const p=d.createElement('p');p.className='mishna-recording-help';p.setAttribute('dir','rtl');p.setAttribute('style',"font-family:'Assistant',Arial,sans-serif;font-size:1.125rem;line-height:1.7;margin:12px 0;font-weight:700;");p.textContent=recordingHelp;d.body.append(d.createTextNode(' '),p);
 const result=d.body.innerHTML;d.defaultView.close();assert.deepEqual(resourceSignature(result),resourceSignature(html));assert.equal(textOf(result),`${textOf(html)} ${recordingHelp}`.trim());return{html:result,changed:true};
}
export function addTemplateHelp(html,minimumNewWords){
 if(!Number.isInteger(minimumNewWords)||minimumNewWords<1||minimumNewWords>10)return{html,changed:false};
 const d=documentFor(html);if(d.querySelector('.mishna-template-help')){d.defaultView.close();return{html,changed:false};}
 const p=d.createElement('p');p.className='mishna-template-help';p.setAttribute('dir','rtl');p.setAttribute('style',"font-family:'Assistant',Arial,sans-serif;font-size:1.125rem;line-height:1.7;margin:12px 0;");
 p.textContent=`השלימו את התאים הריקים. יש להוסיף לפחות ${minimumNewWords} מילים משלכם מעבר לטקסט המוכן בטבלה.`;
 d.body.append(d.createTextNode(' '),p);const result=d.body.innerHTML;d.defaultView.close();assert.deepEqual(resourceSignature(result),resourceSignature(html));return{html:result,changed:true};
}
export function moodleWordCount(html){
 const d=documentFor(html),inline=new Set(['A','B','DEL','EM','I','INS','S','SMALL','SPAN','STRONG','SUB','SUP','U']),voidTags=new Set(['AREA','BASE','BR','COL','EMBED','HR','IMG','INPUT','LINK','META','PARAM','SOURCE','TRACK','WBR']);
 d.querySelectorAll('script,style').forEach(el=>el.remove());
 for(const e of d.body.querySelectorAll('*'))if(e.tagName==='BR'||(!inline.has(e.tagName)&&!voidTags.has(e.tagName)))e.append(d.createTextNode(' '));
 const count=d.body.textContent.split(/[\p{Z}\p{Cc}\u2013\u2014]+/u).filter(Boolean).length;d.defaultView.close();return count;
}
