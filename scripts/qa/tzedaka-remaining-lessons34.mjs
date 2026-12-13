import assert from 'node:assert/strict';
import {documentFor,textOf} from './mishna-cross-unit-format.mjs';

const casePrompt='האם לדעתכם אדם זה נחשב עני וראוי לתת לו צדקה, או לא:';
const cases=new Map([
 ['slot-202833',{number:2,description:'אדם מובטל, שאין לו עבודה, אבל יש לו מה לאכול ביום יום.'}],
 ['slot-202834',{number:3,description:"אדם שיש לו עבודה ומשכורת קבועה, יש לו מה לאכול, אבל הוא נמצא ב'מינוס' (משיכת יתר/אוברדרפט) של 100,000 ₪ בבנק."}],
 ['slot-202835',{number:4,description:'אדם מובטל, שיש לו חסכונות בבנק שיספיקו לו לפרנסה של 9 חודשים.'}],
]);
const yeshivaUrl='https://www.yeshiva.org.il/wiki/index.php/%D7%A2%D7%9D_%D7%94%D7%90%D7%A8%D7%A5';
const yeshivaQuestion='מהו פירוש הביטוי \'עם הארץ\' (בימי בית שני) עפ"י אתר ישיבה ';
const imageQuestion="התבוננו בתמונה, האם לדעתך אפשר לומר על אדם כזה שזו 'מידה בינונית' או שזו 'מידת סדום'? נמק!";
const visiblePersonQuestion='התבוננו באיש היושב במרכז התמונה ואומר: "לא תודה! אני לא רוצה שום דבר". '+
 "האם לדעתכם אפשר לומר עליו שזו 'מידה בינונית' או שזו 'מידת סדום'? נמקו!";

// Public-domain cached Tanach with Nikkud, Leviticus 25:35; keep omissions and punctuation.
const verseWords=new Map([
 ['וכי','וְכִי'],['כי','כִּי'],['ימוך','יָמוּךְ'],['אחיך','אָחִיךָ'],
 ['והחזקת','וְהֶחֱזַקְתָּ'],['בו','בּוֹ'],
]);
const letters=text=>text.normalize('NFD').replace(/\p{M}/gu,'').replace(/[^א-ת]/gu,'');
const closeDOM=d=>d.defaultView.close();

function rewriteText(root,replace){
 const walker=root.ownerDocument.createTreeWalker(root,4);let node,changed=false;
 while(node=walker.nextNode()){
  if(node.parentElement.closest('script,style,code,pre,textarea,svg'))continue;
  const next=replace(node.data);
  if(next!==node.data){node.data=next;changed=true;}
 }
 return changed;
}

function unifyCases(d,slot){
 const item=cases.get(slot);
 if(!item||slot!=='slot-202834')return false;
 const expected=`${item.number}. עני / לא עני ${casePrompt} ${item.description}`;
 if(textOf(d.body.innerHTML).replace(/\s/gu,'')!==expected.replace(/\s/gu,''))return false;
 const paragraphs=[...d.body.querySelectorAll('p')];
 const heading=paragraphs.find(p=>textOf(p.innerHTML)===`${item.number}. עני / לא עני`);
 const prompt=paragraphs.find(p=>textOf(p.innerHTML)===casePrompt);
 const number=heading?.querySelector('strong');
 if(!heading||!prompt||!number||number.textContent!==`${item.number}. `)return false;
 // Keep the number node, prompt markup and complete case description.
 heading.replaceChildren(number,...prompt.childNodes);
 prompt.remove();
 return true;
}

function shortenYeshivaLink(d){
 const paragraph=[...d.body.querySelectorAll('p')].find(p=>{
  const text=textOf(p.innerHTML);
  return text===`${yeshivaQuestion}${yeshivaUrl}?`||text===`25. ${yeshivaQuestion}${yeshivaUrl}?`;
 });
 if(!paragraph)return false;
 const anchor=[...paragraph.querySelectorAll('a')].find(a=>
  a.getAttribute('href')===yeshivaUrl&&textOf(a.innerHTML)===yeshivaUrl);
 if(anchor){
  const previous=anchor.previousSibling;
  if(previous?.nodeType!==3||!previous.data.endsWith('ישיבה '))return false;
  previous.data=previous.data.slice(0,-'ישיבה '.length);
  rewriteText(anchor,text=>text.replace(yeshivaUrl,'ישיבה'));
  return true;
 }
 const walker=d.createTreeWalker(paragraph,4);let node;
 while(node=walker.nextNode()){
  if(node.parentElement.closest('a,script,style,code,pre,textarea,svg'))continue;
  const literal=`ישיבה ${yeshivaUrl}`,at=node.data.indexOf(literal);
  if(at<0)continue;
  const link=d.createElement('a');link.setAttribute('href',yeshivaUrl);
  link.target='_blank';link.rel='noopener noreferrer';link.textContent='ישיבה';
  node.replaceWith(d.createTextNode(node.data.slice(0,at)),link,
   d.createTextNode(node.data.slice(at+literal.length)));
  return true;
 }
 return false;
}

export function transform(html,{cmid,slot,contentId,field}={}){
 const lesson=String(cmid),question=field==='questiontext[text]'&&!contentId;
 const content=field==='html_editor[text]'&&!slot;
 const caseScope=lesson==='1847730'&&question&&cases.has(slot);
 const nameScope=lesson==='1847730'&&(
  (question&&['slot-190566','slot-190567'].includes(slot))||
  (content&&['72181','72182'].includes(String(contentId))));
 const verseScope=lesson==='1847730'&&content&&String(contentId)==='72183';
 const linkScope=lesson==='1847736'&&question&&slot==='slot-190614';
 const imageScope=lesson==='1847736'&&question&&slot==='slot-204995';
 if(!caseScope&&!nameScope&&!verseScope&&!linkScope&&!imageScope)return{html,reasons:[]};
 const d=documentFor(html),reasons=[];
 try{
  if(caseScope&&unifyCases(d,slot))reasons.push('lesson3-consistent-case-wording');
  if(nameScope&&rewriteText(d.body,text=>text.replace(
   /(?<![א-ת])(?:שמשון משאנז|שמעון משאנז|שמעון משאנץ)(?![א-ת])/gu,'שמשון משאנץ'
  )))reasons.push('verified-commentator-name-spelling');
  if(verseScope){
   const before=textOf(d.body.innerHTML);
   const changed=rewriteText(d.body,text=>text.replace(
    /(?<![א-ת])ו?כי ימוך אחיך(?:(?:\.\.\.|…) )? ?והחזקת בו(?![א-ת])/gu,
    quote=>quote.replace(/[א-ת]+/gu,word=>verseWords.get(word)??word)
   ));
   assert.equal(letters(textOf(d.body.innerHTML)),letters(before),'Vocalization must preserve consonants');
   if(changed)reasons.push('leviticus-25-35-short-quote-vocalization');
   if(rewriteText(d.body,text=>text.replace('(ויקרא פרק כה פסוק כה)','(ויקרא פרק כה פסוק לה)')))
    reasons.push('leviticus-25-35-correct-verse-reference');
  }
  // Describe only the inspected image position and speech bubble, not identity or motives.
  if(imageScope&&rewriteText(d.body,text=>text.replace(imageQuestion,visiblePersonQuestion)))
   reasons.push('visible-image-person-reference');
  if(linkScope&&shortenYeshivaLink(d))reasons.push('yeshiva-link-label-preserving-url');
  return{html:reasons.length?d.body.innerHTML:html,reasons};
 }finally{closeDOM(d);}
}
