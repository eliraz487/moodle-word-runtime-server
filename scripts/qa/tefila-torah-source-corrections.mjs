import assert from 'node:assert/strict';
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const html=s=>s.split('\n').map(t=>`<p>${esc(t)}</p>`).join('');
const norm=s=>s.replace(/\s+/gu,' ').trim();
function text(q,s){q.questionText=s;q.raw={...q.raw,promptHtml:html(s),paragraphs:[]};}
function make(type,s,parsed={}){return {questionNumber:0,questionType:type,questionText:s,sourceLink:null,parsed,raw:{cellsText:[],tableIndex:0,rowIndex:-1,promptHtml:html(s),paragraphs:[]}};}
export function correctUnitLesson({unit,n,lesson,source,changes,notes}) {
 const page=pn=>{const p=lesson.pages.find(p=>p.pageNumber===pn);assert.ok(p);return p;};
 const find=(pn,pattern)=>{const found=page(pn).questions.filter(q=>pattern.test(q.questionText));assert.equal(found.length,1,`${unit}/${n}/${pn}: ${pattern}`);return found[0];};
 const src=i=>{assert.ok(source[i]?.index===i);return source[i].text.trim();};
 const add=(pn,type,s,parsed)=>{page(pn).questions.push(make(type,s,parsed));};
 const remove=(pn,q)=>page(pn).questions.splice(page(pn).questions.indexOf(q),1);
 const block=(pn,s,presentation='pageBody')=>page(pn).contentBlocks.push({kind:'body',presentation,text:s,html:html(s)});
 const headerPairs=new Set(['מקרים|דינים','ציטוט|מקור','דוגמה|המצווה','תיאור|כותרת','תשובת רבי חנניה בן עקשיא|שאלה']);
 for(const p of lesson.pages) {
  for(const q of p.questions) {
   if(q.parsed.pairs?.length && headerPairs.has(`${q.parsed.pairs[0].right}|${q.parsed.pairs[0].left}`)) {changes.push({page:p.pageNumber,removedHeader:q.parsed.pairs.shift()});}
   const a=q.parsed;
   if(a.activityKind==='survey' && a.options?.length===1 && /^כן\s*\/\s*לא$/u.test(a.options[0])) a.options=a.options[0].split(/\s*\/\s*/u);
   if(a.options?.length && /\?$/.test(a.options[0]) && !a.correctOptionIndexes?.includes(0) && (q.questionText==='בחרו את התשובה הנכונה.' || /^(עיינו בחלק|"כי כשינהג)/.test(q.questionText))) {
    const prompt=a.options.shift();a.correctOptionIndexes=a.correctOptionIndexes.map(i=>i-1);text(q,q.questionText==='בחרו את התשובה הנכונה.'?prompt:`${q.questionText}\n${prompt}`);changes.push({page:p.pageNumber,question:q.questionNumber,fix:'prompt-removed-from-options'});
   }
  }
 }
 if(unit==='tefila' && n===2) {
  const p=page(1);
  for(const q of [...p.questions]) if(q.questionText.startsWith('בדקו את עצמכם:')) {
   const prev=p.questions[p.questions.indexOf(q)-1];assert.ok(prev.parsed.options?.length);prev.teacherAnswerHtml=html(q.questionText);remove(1,q);
  }
  const q=find(3,/^(?:בחרו את התשובה הנכונה|מי אומר שאפשר להתפלל תפילת מנחה עד פלג)/);remove(3,q);
  const additions=[];
  for(const i of [101,102,105,106]) {
   const s=src(i).replace(/^\d+\.\s*/,''), match=s.match(/^(.*?\?)\s*א\.\s*(.*?)\s*ב\.\s*(.*)$/u);assert.ok(match,s);
   const highlighted=source[i].highlights.filter(h=>h.highlight==='yellow').map(h=>h.text).join('');
   const options=[match[2].trim(),match[3].trim()], correct=options.map((o,j)=>highlighted.includes(o)?j:-1).filter(j=>j>=0);assert.equal(correct.length,1,`Source answer not explicit: ${i}`);
   additions.push(make('חד ברירה',match[1],{options,correctOptionIndexes:correct}));
  }
  additions.push(make('חד ברירה',`${src(110)}\n${src(111)}`,{options:[112,113,114,115].map(i=>src(i).replace(/^[א-ת]\.\s*/,'')),correctOptionIndexes:[1]}));
  page(3).questions.push(...additions);
  for(const b of page(3).contentBlocks) if([101,102,105,106,110,111].some(i=>norm(b.text??'')===norm(src(i)))) {b.text='';b.html='';}
  const tf=find(7,/לגבי דברי הרב/);if(!tf.parsed.pairs.some(p=>p.right.startsWith('חכמים תיקנו'))) {assert.ok(source[314].highlights.filter(h=>h.highlight==='yellow').map(h=>h.text).join('').startsWith('לא נכ'));tf.parsed.pairs.push({right:src(314).replace(/\s*[-–]?\s*נכון\/לא נכון$/u,''),left:'לא נכון'});text(tf,src(309));}
 }
 if(unit==='tefila' && n===3) {
  const q=find(6,/^בחרו את התשובה הנכונה/), at=page(6).questions.indexOf(q);
  const qs=[219,220].map(i=>{const s=src(i).replace(/^[א-ת]\.\s*/,''), cut=s.indexOf('?'), options=s.slice(cut+1).split('/').map(s=>s.trim()), marked=source[i].highlights.filter(h=>h.highlight==='yellow').map(h=>h.text).join('');const correct=options.map((s,i)=>norm(marked).includes(s)?i:-1).filter(i=>i>=0);assert.equal(correct.length,1);return make('חד ברירה',s.slice(0,cut+1),{options,correctOptionIndexes:correct});});
  page(6).questions.splice(at,1,...qs);
  if(!page(5).questions.some(q=>q.parsed.pairs?.length>=10)) {
   const pairs=source.slice(170,180).map(p=>{const [right,left]=p.text.split(' – ');assert.ok(left);return {right:right.trim(),left:left.trim()};});
   page(5).questions.unshift(make('מיון',src(168),{pairs}));
   page(5).contentBlocks=page(5).contentBlocks.filter(b=>![167,168,...Array.from({length:10},(_,i)=>170+i)].some(i=>norm(src(i).replace(/[\[\]]/g,''))===norm(b.text??'')));
  }
 }
 if(unit==='torah-mitzvot' && n===1) {
  const p=page(7);assert.equal(p.questions[0].questionText,'"רצה הקב״ה לזכות את ישראל, לפיכך הרבה להם תורה ומצוות"');text(p.questions[1],p.questions[0].questionText+'\n'+p.questions[1].questionText);p.questions.shift();
 }
 if(unit==='torah-mitzvot' && n===2) {
  if(!page(2).questions.length){add(2,'מיון',src(37),{pairs:[40,42,44].map(i=>({right:src(i),left:src(i+1)}))});page(2).contentBlocks=page(2).contentBlocks.filter(b=>!source.slice(37,46).some(p=>norm(p.text)===norm(b.text??'')));}
  const q=find(5,/סמנו את התשובה הנכונה/);q.questionType='התאמה';text(q,src(155));q.parsed={pairs:[156,157].map(i=>{const s=src(i),m=s.match(/^(.*?הוא מתכוון)\s*ל?\s*(מצוות.*)$/u);assert.ok(m);return {right:m[1],left:m[2]};})};
  const p=page(9);for(let i=p.questions.length-2;i>=0;i--) if(/^“.*["״]?[.]?$/u.test(p.questions[i].questionText) && !/[?!]/.test(p.questions[i].questionText)){text(p.questions[i+1],p.questions[i].questionText+'\n'+p.questions[i+1].questionText);p.questions.splice(i,1);}
 }
 if(unit==='torah-mitzvot' && n===3) lesson.meta.description=src(5).replace(/^מה נלמד:\s*/u,'')+'\n'+src(6);
 if(unit==='torah-mitzvot' && n===4) {
  const q=find(6,/על פי פירוש המאירי:/);q.questionType='התאמה';text(q,'על פי פירוש המאירי:');q.parsed={pairs:[161,162,163].map(i=>{const [right,left]=src(i).replace(/^[א-ת]\.\s*/,'').split(' - ');assert.ok(left);return {right,left};})};
  const opinion=find(7,/במשנה הקודמת למדנו שאדם/);opinion.questionType='סקר';opinion.parsed.correctOptionIndexes=[];opinion.parsed.activityKind='survey';
  const p=page(8);for(const q of [...p.questions]) if(q.questionText==='התשובה:'){remove(8,q);changes.push({page:8,fix:'teacher-answer-is-not-a-question'});}
  const pairs=[268,270,272,274,276,278].map(i=>({right:src(i+1),left:src(i)}));
  page(9).questions.unshift(make('מיון',src(266),{pairs}));page(9).contentBlocks=page(9).contentBlocks.filter(b=>!source.slice(266,280).some(s=>norm(s.text)===norm(b.text??'')));
 }
 if(unit==='torah-mitzvot' && n===5) {const q=find(1,/דמיינו שאתם מגיעים/);q.questionType='סקר';q.parsed.activityKind='survey';}
 for(const p of lesson.pages){
  p.questions.forEach((q,i)=>q.questionNumber=i+1);
  for(const q of p.questions){
   if(/ברירה/.test(q.questionType)) {assert.ok(q.parsed.options?.length>1,`${unit}/${n}/${p.pageNumber} missing options`);assert.ok(q.parsed.correctOptionIndexes?.length,`${unit}/${n}/${p.pageNumber} missing correct choice`);}
   if(/התאמה|מיון|נכון או לא נכון/.test(q.questionType)) assert.ok(q.parsed.pairs?.length,`${unit}/${n}/${p.pageNumber} missing pairs`);
  }
 }
 changes.push({fix:'reviewed-source-question-boundaries-and-answer-markings'});
}
