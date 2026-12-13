import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { withMishnaReadingContext } from '../../src/word-lesson/readingSourceContext.ts';
import { buildModuleArtifactsFromParsedLesson } from '../../src/word-lesson/lessonModuleArtifacts.ts';

const source='רבי נחוניא בן הקנה היה מתפלל בכניסתו לבית המדרש וביציאתו תפילה קצרה. בכניסתי אני מתפלל שלא תארע תקלה על ידי וביציאתי אני נותן הודיה על חלקי.';
const title={kind:'title',presentation:'segmentTitle',text:'משנה ברכות ד ב'};
const question=text=>({questionNumber:1,questionType:'שאלה פתוחה',questionText:text,sourceLink:null,parsed:{},raw:{cellsText:[],tableIndex:-1,rowIndex:-1}});
const lesson={meta:{unitName:'תפילה',lessonNumber:'1',lessonName:'מבוא',cluster:null,pair:null,lessonType:null},pages:[
 {pageNumber:1,pageTitle:null,contentBlocks:[title,{kind:'source',presentation:'mishnaSource',text:source}],questions:[question('קראו את המשנה.')]},
 {pageNumber:2,pageTitle:null,contentBlocks:[title],questions:[question('הקליטו את עצמכם קוראים את המשנה.')]},
 {pageNumber:3,pageTitle:null,contentBlocks:[],questions:[question('מה דעתכם על הסיפור?')]},
]};
const saved=JSON.stringify(lesson),result=withMishnaReadingContext(lesson);
assert.equal(result.pages[1].contentBlocks[1].text,source);
assert.deepEqual(result.pages[2],lesson.pages[2]);
assert.equal(JSON.stringify(lesson),saved);
assert.deepEqual(withMishnaReadingContext(result),result);
const quoted={...lesson,pages:[lesson.pages[0],{...lesson.pages[2],questionNumber:4,questions:[question('"רבי נחוניא בן הקנה היה מתפלל בכניסתו לבית המדרש" מהי משמעות הדברים?')]}]};
assert.ok(withMishnaReadingContext(quoted).pages[1].contentBlocks.some(b=>b.text===source),'Recognize an explicit source quote even without the word Mishna.');
assert.deepEqual(withMishnaReadingContext({...lesson,pages:[lesson.pages[2]]}),{...lesson,pages:[lesson.pages[2]]});
const marker={...question('קראו את המשנה וסמנו את האומר.\n'+source),questionType:'MOE Marker',raw:{...question('').raw,paragraphs:[{text:'קראו את המשנה וסמנו את האומר.',runs:[],isListItem:false},{text:source,runs:[],isListItem:false}]}};
const split={...lesson,pages:[{pageNumber:1,pageTitle:null,contentBlocks:[title],questions:[marker,question('הקליטו את עצמכם קוראים את המשנה.')] }]};
const artifact=buildModuleArtifactsFromParsedLesson(split,{designProfile:'toshba',contentPlacementMode:'sourcePages',resolveRemoteUrls:false});
assert.equal(artifact.pageEmbeds.length,2);
const text=new JSDOM(artifact.splitPageEmbeds[0].contentHtml).window.document.body.textContent;
assert.ok(text.includes(source),'Recording page must show the full Mishna, not just its title.');
const repeated={...lesson,pages:[{...lesson.pages[0],questions:[question('שאלה לפני הסימון'),marker,question('שאלה לאחר הסימון')]}]};
const multi=buildModuleArtifactsFromParsedLesson(repeated,{designProfile:'toshba',contentPlacementMode:'sourcePages',resolveRemoteUrls:false});
assert.equal(multi.splitPageEmbeds.length,2);
assert.ok(multi.splitPageEmbeds.every(p=>new JSDOM(p.contentHtml).window.document.body.textContent.includes(source)));
const literature=buildModuleArtifactsFromParsedLesson(lesson,{designProfile:'literature',contentPlacementMode:'sourcePages',resolveRemoteUrls:false});
assert.ok(!literature.splitPageEmbeds.find(p=>p.pageNumber===2).contentHtml.includes(source),'Do not change literature context rules.');
const commentary='הרב קוק מסביר שהקשר עם התורה נשמר גם בעת קושי. אין זו מצווה לחפש קושי אלא הדרכה להמשיך ללמוד בכל מצב.';
const commentaryMarker={...marker,questionText:'סמנו את ההסבר לדין שבמשנה.\n'+commentary,raw:{...marker.raw,paragraphs:[{text:'סמנו את ההסבר לדין שבמשנה.',runs:[],isListItem:false},{text:commentary,runs:[],isListItem:false}]}};
const commentaryLesson={...lesson,pages:[{pageNumber:1,pageTitle:null,contentBlocks:[{kind:'title',presentation:'segmentTitle',text:'פירוש הרב קוק'},{kind:'source',presentation:'lateCommentary',text:commentary}],questions:[question('שאלה לפני הסימון'),commentaryMarker,question('עיינו בדברי הרב קוק.')] }]};
const commentaryArtifact=buildModuleArtifactsFromParsedLesson(commentaryLesson,{designProfile:'toshba',contentPlacementMode:'sourcePages',resolveRemoteUrls:false});
assert.equal(commentaryArtifact.splitPageEmbeds.length,2);
assert.ok(commentaryArtifact.splitPageEmbeds.every(p=>new JSDOM(p.contentHtml).window.document.body.textContent.includes(commentary)),'Commentary must stay with questions following a marker.');
assert.ok(commentaryArtifact.splitPageEmbeds.every(p=>!p.contentHtml.includes('word-toshba-mishna-source')),'A commentary mentioning the Mishna is not itself a Mishna.');
const commentaryWithMishna=withMishnaReadingContext({...lesson,pages:[lesson.pages[0],{pageNumber:2,pageTitle:null,contentBlocks:[{kind:'title',presentation:'segmentTitle',text:'פירוש הרב קוק'},{kind:'source',presentation:'lateCommentary',text:commentary}],questions:[question('מה מלמד הפירוש על המשנה?')]}]});
assert.equal(commentaryWithMishna.pages[1].contentBlocks[1].text,commentary,'Keep the primary commentary first under its own heading.');
assert.equal(commentaryWithMishna.pages[1].contentBlocks[2].text,source);
console.log('Reading source context contract passed.');
