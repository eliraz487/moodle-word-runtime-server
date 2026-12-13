import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {JSDOM} from 'jsdom';
import {contextForMoodle,readForm} from './audit-berakhot-review.mjs';
const base='output/qa/live/halacha-transfer-2026-10-19',reports=JSON.parse(fs.readFileSync(path.join(base,'preparation-report.json')));
const origin=process.env.MOODLE_ORIGIN;assert.equal(origin,'https://artzi.lms.education.gov.il');
const context=await contextForMoodle(),results=[];
try{
 for(const unit of ['unit-1','unit-2'].filter(u=>!process.env.HALACHA_UNIT||u===process.env.HALACHA_UNIT)){
  const root=path.join(base,unit),rows=reports.filter(r=>r.unit===unit);
  fs.writeFileSync(path.join(root,'prepared','preparation-report.json'),JSON.stringify(rows,null,2));
  for(const row of rows.filter(r=>!process.env.HALACHA_LESSON||r.lessonNumber===Number(process.env.HALACHA_LESSON))){
   const n=row.lessonNumber,ledgerFile=path.join(root,'live',`lesson-${n}.ledger.json`);
   if(process.argv.includes('--after-alignment')){
    const alignmentFile=path.join(base,'final-qa-alignment.json'),deadline=Date.now()+20*60*1000;
    while(true){
     const complete=fs.existsSync(alignmentFile)&&JSON.parse(fs.readFileSync(alignmentFile)).some(r=>r.unit===unit&&r.lesson===n&&r.apply);
     if(complete)break;assert.ok(Date.now()<deadline,`Timed out waiting for ${unit} lesson ${n} alignment`);
     await new Promise(resolve=>setTimeout(resolve,1000));
    }
   }
   if(process.argv.includes('--available')&&(!fs.existsSync(ledgerFile)||JSON.parse(fs.readFileSync(ledgerFile)).status!=='verified'))continue;
   const ledger=JSON.parse(fs.readFileSync(ledgerFile));assert.equal(ledger.status,'verified');
   const nativeFile=path.join(root,'live',`lesson-${n}.native-verified.json`),renderFile=path.join(root,'prepared',`lesson-${n}.render.json`);
   if(process.argv.includes('--skip-verified')&&fs.existsSync(nativeFile)&&fs.statSync(nativeFile).mtimeMs>=fs.statSync(renderFile).mtimeMs){
    const native=JSON.parse(fs.readFileSync(nativeFile));assert.equal(native.formsChecked,row.renderedQuestions);assert.equal(native.pages.length,row.previewPages);
    results.push({unit,lesson:n,cmid:ledger.cmid,url:ledger.url,questions:native.formsChecked,pages:native.pages.length,status:'native-verified'});
    fs.writeFileSync(path.join(base,'native-verification.json'),JSON.stringify(results,null,2));console.log(JSON.stringify({unit,lesson:n,status:'native-verified',reusedCurrentVerification:true}));continue;
   }
   const form=await readForm(context,`${origin}/course/modedit.php?update=${ledger.cmid}&return=1`);
   assert.equal(form.querySelector('[name=course]').value,'16856');assert.equal(form.querySelector('[name=name]').value,row.name);
   const intro=form.querySelector('[name="introeditor[text]"]').value;assert.match(intro,/shabat\.png/u);assert.match(intro,/#1565c0/iu);assert.doesNotMatch(intro,/themed\d|tenlamilim|#B26224/iu);
   const d=new JSDOM(intro);assert.ok(d.window.document.body.textContent.includes(row.name.replace(/^\d+\. /u,'')));d.window.close();
   fs.writeFileSync(path.join(root,'live',`lesson-${n}.intro.html`),intro);
   const child=spawnSync(process.execPath,[...process.execArgv,'scripts/qa/verify-transferred-unit.mjs'],{stdio:'inherit',env:{...process.env,WORD_TRANSFER_OUTPUT_DIR:root,WORD_ONLY_LESSON:String(n)},maxBuffer:10*1024*1024});
   assert.equal(child.status,0,`${unit} lesson ${n} native QA`);
   const native=JSON.parse(fs.readFileSync(path.join(root,'live',`lesson-${n}.native-verified.json`)));
   results.push({unit,lesson:n,cmid:ledger.cmid,url:ledger.url,questions:native.formsChecked,pages:native.pages.length,status:'native-verified'});
   fs.writeFileSync(path.join(base,'native-verification.json'),JSON.stringify(results,null,2));
  }
 }
}finally{await context.dispose();}
