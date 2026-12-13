import assert from 'node:assert/strict';
import { planLessonFirstSectionOrder } from '../../src/render/moodle-section-order.ts';

const items=(...kinds)=>kinds.map((kind,i)=>({cmid:String(i+1),kind}));
const interleaved=items('moeworksheets','choice','stickynotes','moeworksheets','wordcloud','moeworksheets');
assert.deepEqual(planLessonFirstSectionOrder(interleaved),{orderedIds:['1','4','6','2','3','5'],moves:[{cmid:'4',beforeCmid:'2'},{cmid:'6',beforeCmid:'2'}]});
const alreadyOrdered=items('book','moeworksheets','moeworksheets','choice','forum','wordcloud','stickynotes');
assert.deepEqual(planLessonFirstSectionOrder(alreadyOrdered).moves,[]);
assert.deepEqual(planLessonFirstSectionOrder(alreadyOrdered).orderedIds,alreadyOrdered.map(i=>i.cmid));
assert.deepEqual(planLessonFirstSectionOrder(items('choice','forum')).moves,[]);
assert.deepEqual(planLessonFirstSectionOrder(items('moeworksheets','book')).moves,[]);
assert.deepEqual(planLessonFirstSectionOrder([]),{orderedIds:[],moves:[]});
const reordered=planLessonFirstSectionOrder(interleaved).orderedIds.map(id=>interleaved.find(i=>i.cmid===id));
assert.deepEqual(planLessonFirstSectionOrder(reordered).moves,[]);
assert.throws(()=>planLessonFirstSectionOrder([{cmid:'1',kind:'choice'},{cmid:'1',kind:'moeworksheets'}]),/duplicate/u);
assert.deepEqual(interleaved,items('moeworksheets','choice','stickynotes','moeworksheets','wordcloud','moeworksheets'));
const partial=[
 {cmid:'1',kind:'moeworksheets',name:'1. First'},
 {cmid:'3',kind:'moeworksheets',name:'3. Third'},
 {cmid:'4',kind:'moeworksheets',name:'4. Fourth'},
 {cmid:'5',kind:'choice'},
 {cmid:'2',kind:'moeworksheets',name:'2. Second'},
 {cmid:'6',kind:'forum'},
];
assert.deepEqual(planLessonFirstSectionOrder(partial),{orderedIds:['1','2','3','4','5','6'],moves:[{cmid:'2',beforeCmid:'3'}]});
const mixed=[{cmid:'book',kind:'book'},...partial,{cmid:'10',kind:'moeworksheets',name:'10. Tenth'}];
assert.deepEqual(planLessonFirstSectionOrder(mixed).orderedIds,['book','1','2','3','4','10','5','6']);
const simulate=(input)=>{
 const result=planLessonFirstSectionOrder(input),ids=input.map(i=>i.cmid);
 for(const move of result.moves){ids.splice(ids.indexOf(move.cmid),1);ids.splice(ids.indexOf(move.beforeCmid),0,move.cmid);}
 assert.deepEqual(ids,result.orderedIds);
 assert.deepEqual(planLessonFirstSectionOrder(ids.map(id=>input.find(i=>i.cmid===id))).moves,[]);
};
for(const input of [interleaved,alreadyOrdered,partial,mixed,[]])simulate(input);
console.log('Lesson-first Moodle section order contract passed.');
