import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { contextForMoodle,readForm,serialize } from './audit-berakhot-review.mjs';
import { units,root,load,save,parse,plain,value,compact,origin,documentAt,slots } from './tzedaka-tefila-review.mjs';
const runId=process.env.UNIT_REVIEW_RUN_ID??'20261029';

const key=t=>String(t??'').normalize('NFKD').replace(/[\u0591-\u05c7]/gu,'').replace(/[^\p{L}\p{N}]/gu,'');
const escape=t=>String(t).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
function prompt(q,text){
  const d=parse(value(q.fields,'questiontext[text]'));const body=[...d.querySelectorAll('div[style]')].find(e=>e.style.flexGrow==='1'&&e.style.minWidth==='0');
  assert.ok(body,`Prompt body required: ${q.slot}`);body.innerHTML=text.map(t=>`<p style="margin:0 0 0.75rem;">${escape(t)}</p>`).join('');
  const result=d.body.firstElementChild.outerHTML;d.defaultView.close();return result;
}
function marker(r){const s=r.style?.shading?.toLowerCase();return Boolean(r.style?.highlight&&!['none','white'].includes(r.style.highlight))||Boolean(s&&!['auto','ffffff','fff','000000'].includes(s));}
function segments(p){
  const out=[];for(const r of p.runs){const marked=marker(r);if(out.at(-1)?.marked===marked)out.at(-1).text+=r.text;else out.push({text:r.text,marked});}
  assert.equal(key(out.map(r=>r.text).join('')),key(p.text));
  // A highlight ending inside a word must not leave its final letter outside the blank.
  for(let i=0;i<out.length-1;i++)if(out[i].marked&&!out[i+1].marked&&/[\p{L}\p{M}]$/u.test(out[i].text)){
    const tail=out[i+1].text.match(/^[\p{L}\p{M}]+/u)?.[0];if(tail){out[i].text+=tail;out[i+1].text=out[i+1].text.slice(tail.length);}
  }
  return out;
}
function markedHtml(p){return segments(p).map(r=>{
  if(!r.marked||!r.text.trim())return escape(r.text);
  const leading=r.text.match(/^[\s"'״׳.,;:!?()–—]*/u)[0];
  const rest=r.text.slice(leading.length),trailing=rest.match(/[\s"'״׳.,;:!?()–—]*$/u)[0];
  const answer=rest.slice(0,rest.length-trailing.length);
  return answer?`${escape(leading)}[${escape(answer)}]${escape(trailing)}`:escape(r.text);
}).join('');}
const gapList=html=>[...plain(html).matchAll(/\[([^\]]+)\]/gu)].map(m=>m[1]);
function gapHtml(q,source){
  const paras=source.raw.paragraphs,first=paras.findIndex(p=>p.runs.some(marker));assert.ok(first>=0);
  const instructions=first?paras.slice(0,first).map(p=>p.text):['השלימו את המילים החסרות בעזרת מחסן המילים.'];
  return prompt(q,instructions)+`<div class="word-gapfill-completion-box" dir="rtl" style="font-family:'Assistant',Arial,sans-serif;font-size:1.125rem;line-height:1.8;color:#1e3a8a;border:2px solid #b8d4e5;border-radius:20px;padding:24px;margin:20px 0;box-sizing:border-box;">${paras.slice(first).map(p=>`<p style="margin:0 0 0.75rem;">${markedHtml(p)}</p>`).join('')}</div>`;
}
function heading(html,title){const d=parse(html);if(key(plain(html)).includes(key(title))&&d.querySelector('.word-toshba-segment-title'))return html;
  const template=parse(value(load('before/tzedaka-3.json').questions.find(q=>q.slot==='slot-190563').fields,'questiontext[text]'));
  const section=template.querySelector('.word-toshba-segment-title').cloneNode(true);const p=section.querySelector('p');assert.ok(p);p.textContent=title;d.body.prepend(d.importNode(section,true));
  const out=d.body.innerHTML.trim();d.defaultView.close();template.defaultView.close();return out;
}
function plan(){
  const questionPlan=[],contentPlan=[],summaries=[],gapReport=[];
  const visual=load('before-visual-1440.json');
  const add=(r,q,values,reason)=>{let entry=questionPlan.find(c=>c.slot===q.slot);if(!entry){entry={unit:r.unit,lesson:r.lesson,cmid:r.cmid,slot:q.slot,qid:q.qid,page:q.page,values:{},reasons:[]};questionPlan.push(entry);}Object.assign(entry.values,values);entry.reasons.push(reason);};
  for(const [unit,config]of Object.entries(units))for(let lesson=1;lesson<=config.cmids.length;lesson++){
    const r=load(`before/${unit}-${lesson}.json`),source=load(`source/${unit}-${lesson}.parsed.json`),sourceQuestions=source.pages.flatMap(p=>p.questions);
    for(const q of r.questions){
      if(q.type==='qtype_match'){
        const values={};
        for(const field of q.fields.filter(f=>/^subquestions\[\d+\]\[text\]$/u.test(f.name))){
          const d=parse(field.value),walker=d.createTreeWalker(d.body,d.defaultView.NodeFilter.SHOW_TEXT);let node;
          while((node=walker.nextNode()))if(node.textContent.trim()){node.textContent=node.textContent.replace(/^(\s*[א-ת]\.\s*)(?:[א-ת]\.|\d+\.)\s*/u,'$1');break;}
          if(plain(d.body.innerHTML)!==plain(field.value))values[field.name]=d.body.innerHTML;d.defaultView.close();
        }
        const d=parse(value(q.fields,'questiontext[text]')),body=[...d.querySelectorAll('div[style]')].find(e=>e.style.flexGrow==='1'&&e.style.minWidth==='0');
        if(body&&/^\s*\d+\.\s/u.test(body.textContent)){
          const walker=d.createTreeWalker(body,d.defaultView.NodeFilter.SHOW_TEXT);let node;while((node=walker.nextNode()))if(node.textContent.trim()){node.textContent=node.textContent.replace(/^\s*\d+\.\s*/u,'');break;}
          values['questiontext[text]']=d.body.innerHTML;
        }
        d.defaultView.close();if(Object.keys(values).length)add(r,q,values,'remove-duplicated-source-numbering-in-native-question');
      }
      if(/^qtype_essay/u.test(q.type)&&plain(value(q.fields,'responsetemplate[text]'))){
        const p=visual.find(p=>p.unit===unit&&p.lesson===lesson&&p.page===q.page);const actual=p.questions.find(a=>key(a.text)===key(plain(value(q.fields,'questiontext[text]'))));assert.ok(actual,q.slot);
        const editor=p.editors.find(e=>e.qid===actual.id);assert.ok(editor,`Missing response editor: ${q.slot}`);
        if(editor.bodyHeight>editor.height-24){const height=editor.bodyHeight*1.18+32;const rows=q.lineOptions.find(rows=>rows>=15&&(rows*26.4-105)>=height)??q.lineOptions.at(-1);assert.ok(rows>Number(value(q.fields,'responsefieldlines')));add(r,q,{responsefieldlines:String(rows)},'fit-prepared-response-at-worksheet-width');}
      }
      if(q.type==='qtype_gapfill'){
        const text=plain(value(q.fields,'questiontext[text]')).replace(/^\d+\.\s*/u,'');
        const matches=sourceQuestions.filter(s=>key(s.raw.paragraphs.map(p=>p.text).join(' '))===key(text));
        if(matches.length===1){const s=matches[0];if(s.raw.paragraphs.some(p=>p.runs.some(marker))){
          const html=gapHtml(q,s);const old=gapList(value(q.fields,'questiontext[text]')),next=gapList(html);const changed=JSON.stringify(old.map(key))!==JSON.stringify(next.map(key));
          gapReport.push({unit,lesson,slot:q.slot,old,next,changed});
          if(changed){assert.equal(key(plain(html).replace('השלימו את המילים החסרות בעזרת מחסן המילים.','')),key(plain(value(q.fields,'questiontext[text]'))));add(r,q,{'questiontext[text]':html},'gaps-follow-source-highlight-positions-not-global-replacement');}
        }}else gapReport.push({unit,lesson,slot:q.slot,manualWordingPreserved:true});
      }
      const titles={'slot-190517':'תוספתא פאה פרק ד הלכה יח','slot-199771':'מסכת ברכות פרק ד משנה ג','slot-199832':'מסכת ברכות פרק ד משניות ה–ו'};
      if(titles[q.slot])add(r,q,{'questiontext[text]':heading(value(q.fields,'questiontext[text]'),titles[q.slot])},'source-heading-on-coloring-task');
      if(q.slot==='slot-190593'){
        const d=parse(value(q.fields,'questiontext[text]'));
        for(const strong of d.querySelectorAll('.word-moemarker-instruction strong[style]'))if(strong.textContent.length>8){strong.style.flex='0 1 auto';strong.style.minWidth='0';strong.style.maxWidth='100%';}
        const label=d.querySelector('.word-moemarker-instruction strong');if(label&&label.textContent.includes('(כותרת')&&!label.textContent.includes(')'))label.append(d.createTextNode(')'));
        add(r,q,{'questiontext[text]':d.body.innerHTML.trim()},'long-coloring-instruction-wraps-at-narrow-worksheet-width');d.defaultView.close();
      }
      if(q.slot==='slot-204066')add(r,q,{'questiontext[text]':value(q.fields,'questiontext[text]').replace('משיחת הפתיחה','מסרטון הפתיחה')},'opening-reference-is-a-video-not-a-conversation');
      if(q.slot==='slot-190616'){
        const original=questionPlan.find(c=>c.slot===q.slot)?.values['questiontext[text]']??value(q.fields,'questiontext[text]');
        const d=parse(original);const walker=d.createTreeWalker(d.body,d.defaultView.NodeFilter.SHOW_TEXT);const nodes=[];while(walker.nextNode())nodes.push(walker.currentNode);
        for(const node of nodes)if(/\[[^\]]+\]/u.test(node.textContent)){
          const parts=node.textContent.split(/(\[[^\]]+\])/u);const fragment=d.createDocumentFragment();for(const part of parts){if(/^\[[^\]]+\]$/u.test(part)){const span=d.createElement('span');const chars=[...part.normalize('NFKD').replace(/[\u0591-\u05c7]/gu,'')].length;span.setAttribute('style',`display:inline-grid;grid-template-columns:minmax(0,1fr);max-width:100%;width:${Math.min(40,Math.max(6,chars+1))}ch;vertical-align:middle;`);span.textContent=part;fragment.append(span);}else fragment.append(d.createTextNode(part));}node.replaceWith(fragment);
        }
        add(r,q,{'questiontext[text]':d.body.innerHTML},'long-diacritic-gap-inputs-fit-without-changing-answers');d.defaultView.close();
      }
    }
    for(const c of r.content){const pages=r.connections.filter(p=>p.contentId===c.id).map(p=>p.page);if(!pages.length)continue;
      const d=parse(c.html);const moved=[...d.querySelectorAll('section.word-toshba-summary')];
      for(const section of moved){assert.equal(pages.length,1,'Shared content requires a summary per attached page');summaries.push({unit,lesson,cmid:r.cmid,page:pages[0],contentId:c.id,html:section.outerHTML,name:`עמוד ${pages[0]} | סיכום העמוד`});section.remove();}
      if(moved.length){contentPlan.push({unit,lesson,cmid:r.cmid,id:c.id,url:c.url,before:c.html,after:d.body.innerHTML.trim(),reason:'page-summary-belongs-at-bottom-of-left-question-column'});}d.defaultView.close();
    }
  }
  save('question-plan.json',questionPlan);save('content-plan.json',contentPlan);save('summary-plan.json',summaries);save('source/gap-position-review.json',gapReport);
  console.log(JSON.stringify({questions:questionPlan.map(({values,...q})=>({...q,fields:Object.keys(values)})),summaries:summaries.map(({html,...s})=>s),gapChanges:gapReport.filter(g=>g.changed)}));
}
const norm=t=>String(t).replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//gu,'$1{draft}/');
function canonical(fields){
  const map=Object.fromEntries(fields.filter(f=>f.type!=='radio'||f.checked).map(f=>[f.name,f.checked??norm(f.value)]));
  for(const name of Object.keys(map)){const match=name.match(/^subquestions\[(\d+)\]\[text\]$/u);if(match&&!plain(map[name])&&!map[`subanswers[${match[1]}]`]){delete map[name];delete map[`subanswers[${match[1]}]`];}}
  return map;
}
async function post(context,form,params){const r=await context.post(form.action,{data:params.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'},timeout:120000});assert.ok(r.ok()&&new URL(r.url()).origin===origin);const d=parse(await r.text(),r.url());assert.ok(!d.querySelector('form.mform'),'Native validation failed');d.defaultView.close();}
async function applyQuestions(context){const receipts=fs.existsSync(path.join(root,'question-receipts.json'))?load('question-receipts.json'):[];
  for(const c of load('question-plan.json')){if(receipts.some(r=>r.slot===c.slot))continue;
    const before=load(`before/${c.unit}-${c.lesson}.json`).questions.find(q=>q.slot===c.slot);const edit=await documentAt(context,`${origin}/mod/moeworksheets/edit.php?cmid=${c.cmid}`);const q=slots(edit).find(q=>q.slot===c.slot);assert.ok(q);edit.defaultView.close();
    const form=await readForm(context,q.url);assert.deepEqual(canonical(compact(form)),canonical(before.fields),'Question changed since baseline');const params=serialize(form);
    for(const[name,v]of Object.entries(c.values)){if(typeof v==='boolean'){if(v)params.set(name,'1');else params.delete(name);}else params.set(name,v);}
    await post(context,form,params);form.ownerDocument.defaultView.close();
    const afterEdit=await documentAt(context,`${origin}/mod/moeworksheets/edit.php?cmid=${c.cmid}`);const after=slots(afterEdit).find(q=>q.slot===c.slot);afterEdit.defaultView.close();assert.equal(after.maxmark,before.maxmark);
    const check=await readForm(context,after.url);const current=canonical(compact(check)),expected=canonical(before.fields);for(const[name,v]of Object.entries(c.values))expected[name]=typeof v==='boolean'?v:norm(v);
    assert.deepEqual(current,expected,'Unplanned question field change');check.ownerDocument.defaultView.close();receipts.push({...c,qid:after.qid});save('question-receipts.json',receipts);console.log(JSON.stringify({updated:c.slot,reasons:c.reasons}));
  }
}
async function createSummaries(context){const receipts=fs.existsSync(path.join(root,'summary-receipts.json'))?load('summary-receipts.json'):[];
  for(const s of load('summary-plan.json')){if(receipts.some(r=>r.contentId===s.contentId))continue;
    const d=await documentAt(context,`${origin}/mod/moeworksheets/edit.php?cmid=${s.cmid}`);const before=slots(d);const a=d.querySelector('a.addquestion[href*="category="]');assert.ok(a);const category=new URL(a.href).searchParams.get('category');d.defaultView.close();
    const url=new URL('/question/bank/editquestion/question.php',origin);for(const[k,v]of Object.entries({cmid:String(s.cmid),courseid:'16845',category,qtype:'description',returnurl:`/mod/moeworksheets/edit.php?cmid=${s.cmid}&addonpage=${s.page}`,appendqnumstring:'addquestion'}))url.searchParams.set(k,v);
    const form=await readForm(context,url.href),params=serialize(form);params.set('name',s.name);params.set('questiontext[text]',s.html);params.set('idnumber',`review-${runId}-${s.unit}-${s.lesson}-summary-${s.page}`);await post(context,form,params);form.ownerDocument.defaultView.close();
    const after=await documentAt(context,`${origin}/mod/moeworksheets/edit.php?cmid=${s.cmid}`);const created=slots(after).filter(q=>!before.some(old=>old.slot===q.slot));assert.equal(created.length,1);assert.equal(created[0].page,s.page);after.defaultView.close();
    const check=await readForm(context,created[0].url);assert.equal(plain(value(compact(check),'questiontext[text]')),plain(s.html));check.ownerDocument.defaultView.close();receipts.push({...s,...created[0]});save('summary-receipts.json',receipts);console.log(JSON.stringify({createdSummary:created[0].slot,unit:s.unit,lesson:s.lesson,page:s.page}));
  }
}
async function applyContent(context){const summaries=load('summary-receipts.json');const receipts=fs.existsSync(path.join(root,'content-receipts.json'))?load('content-receipts.json'):[];
  for(const c of load('content-plan.json')){if(receipts.some(r=>r.id===c.id))continue;assert.ok(summaries.some(s=>s.contentId===c.id),'Verify summary in question column before removing its old copy');
    const d=await documentAt(context,c.url),form=d.querySelector('[name="html_editor[text]"]').form;assert.equal(form.querySelector('[name="html_editor[text]"]').value,c.before,'Content changed since baseline');const params=serialize(form);params.set('html_editor[text]',c.after);await post(context,form,params);d.defaultView.close();
    const check=await documentAt(context,c.url);assert.equal(check.querySelector('[name="html_editor[text]"]').value.trim(),c.after.trim());check.defaultView.close();receipts.push(c);save('content-receipts.json',receipts);console.log(JSON.stringify({updatedContent:c.id}));
  }
}
function selfTest(){
  const p=(...runs)=>({text:runs.map(r=>r.text).join(''),runs});
  const marked=text=>({text,style:{highlight:'yellow'}}),unmarked=text=>({text,style:{}});
  assert.equal(markedHtml(p(unmarked('אבות '),marked('אבות'))),'אבות [אבות]');
  assert.equal(markedHtml(p(marked('רבן '),marked('גמליאל'))),'[רבן גמליאל]');
  assert.equal(markedHtml(p(marked('דבר אמ'),unmarked('ת הבא'))),'[דבר אמת] הבא');
  assert.equal(markedHtml(p(unmarked('ה'),marked('אבות'),unmarked(' תיקנו'))),'ה[אבות] תיקנו');
  assert.equal(markedHtml(p(marked(' שמונה עשרה, '))),' [שמונה עשרה], ');
  assert.equal(markedHtml(p(unmarked('ללא סימון'))),'ללא סימון');
  assert.equal(markedHtml(p(marked('<מקור>'))),'[&lt;מקור&gt;]');
  assert.equal(markedHtml(p({text:'מילה',style:{shading:'cccccc'}})),'[מילה]');
  assert.throws(()=>markedHtml({text:'מילה אחרת',runs:[marked('מילה')]}));
  console.log(JSON.stringify({sourcePositionContracts:9,passed:true,networkRequests:0}));
}
const mode=process.argv[2];if(mode==='plan')plan();else if(mode==='self-test')selfTest();else{const context=await contextForMoodle();try{if(mode==='questions')await applyQuestions(context);else if(mode==='summaries')await createSummaries(context);else if(mode==='content')await applyContent(context);else throw new Error('Modes: plan, questions, summaries, content, self-test');}finally{await context.dispose();}}
