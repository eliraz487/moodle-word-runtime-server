import assert from 'node:assert/strict';

export const approvedHalachaAnswerKeys = [
 {unit:'unit-1',lesson:5,fileId:'1PyvSImGufSL2i_wWPBNSkNfDUAeu8bCYpgECP5lqK90',cmid:'1854187',page:4,sourceItemId:'page_4_q_2',displayNumber:12,activityCmid:'1854190',
  question:'עיינו באיור שבצד ימין. האם נעשתה כאן פעולה שאסורה בשבת?',
  options:['ברור, אסור לפוצץ בתים בשבת.','לא, הוא בסך הכול הוסיף תמצית טעם לכוס.'],correctOptionIndexes:[1],approvedAt:'2026-10-19'},
 {unit:'unit-2',lesson:2,fileId:'17YaAOuXUqkdKLGpzZm8lg-6qUX5PlRZe',cmid:'1854340',page:5,sourceItemId:'page_5_q_3',displayNumber:18,activityCmid:'1854342',
  question:'מה עמדתו של הרב ואזנר בנוגע לעסק שפועל בעצמו בשבת?',
  options:['זה מותר, כי האדם לא עושה שום מלאכה אסורה בשבת','זה מותר, כי אחרת בעל העסק יפסיד הרבה כסף, וזה צורך גדול','זה אסור, כי זה זלזול בשבת','זה אסור, כי האדם מצווה על שביתת כליו'],correctOptionIndexes:[2],approvedAt:'2026-10-19'},
];
const normalize=text=>String(text??'').replace(/\s+/gu,' ').trim();

/** Explicit human approvals, guarded by source identity and unchanged options. */
export function applyApprovedHalachaAnswerKeys(lesson,fileId){
 const applied=[];
 for(const key of approvedHalachaAnswerKeys.filter(k=>k.fileId===fileId)){
  const matches=lesson.pages.flatMap(p=>p.questions.filter(q=>normalize(q.questionText)===key.question).map(q=>({p,q})));
  assert.equal(matches.length,1,`Approved question no longer uniquely matches ${fileId}`);
  const {p,q}=matches[0];assert.equal(p.pageNumber,key.page);
  assert.deepEqual(q.parsed.options.map(normalize),key.options);
  if(q.parsed.correctOptionIndexes?.length)assert.deepEqual(q.parsed.correctOptionIndexes,key.correctOptionIndexes,'Source key conflicts with the approved key');
  q.questionType='חד ברירה';q.parsed.correctOptionIndexes=[...key.correctOptionIndexes];delete q.parsed.activityKind;
  applied.push({page:p.pageNumber,question:q.questionNumber,reason:'מפתח תשובה אושר במפורש על ידי המשתמש',correctOptionIndexes:[...key.correctOptionIndexes],approvedAt:key.approvedAt});
 }
 return applied;
}
