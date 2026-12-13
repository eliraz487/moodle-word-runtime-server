import fs from 'node:fs';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const web=process.env.QA_BASE_WEB??'http://127.0.0.1:5178',api=process.env.QA_BASE_API??'http://127.0.0.1:3019';
const output='output/qa/production-diagnostics-ui';fs.mkdirSync(output,{recursive:true});
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
 const context=await browser.newContext({viewport:{width:1440,height:1000},permissions:['clipboard-read','clipboard-write']});
 const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(`${web}/settings/system`,{waitUntil:'networkidle'});await page.getByRole('heading',{name:'מצב המערכת',exact:true}).waitFor();
 await page.evaluate(()=>window.dispatchEvent(new ErrorEvent('error',{message:'DO_NOT_STORE_PRIVATE_LESSON_TEXT'})));
 await page.waitForTimeout(500);await page.getByRole('button',{name:'רענון',exact:true}).click();
 await page.getByRole('cell',{name:'שגיאה במסך',exact:true}).first().waitFor();
 const data=await(await fetch(`${api}/diagnostics`)).json();assert.ok(!JSON.stringify(data).includes('DO_NOT_STORE'));assert.ok(data.incidents.some(i=>i.source==='browser'));
 await page.getByRole('button',{name:'העתקת קוד התקלה',exact:true}).first().click();
 const copied=await page.evaluate(()=>navigator.clipboard.readText());assert.match(copied,/^[a-f0-9-]{36}$/u);
 const downloadPromise=page.waitForEvent('download');await page.getByRole('button',{name:'הורדת דוח',exact:true}).click();const download=await downloadPromise;assert.match(download.suggestedFilename(),/^system-diagnostics-.*\.json$/u);
 for(const width of [1440,390]){
  await page.setViewportSize({width,height:1000});await page.evaluate(()=>document.fonts.ready);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.screenshot({path:`${output}/status-${width}.png`,fullPage:true});
 }
 await page.setViewportSize({width:1440,height:1000});await page.getByRole('button',{name:'סימון כטופל',exact:true}).first().click();await page.waitForTimeout(500);
 const after=await(await fetch(`${api}/diagnostics`)).json();assert.ok(after.incidents.some(i=>i.resolved));
 await page.route('**/diagnostics',r=>r.abort());await page.getByRole('button',{name:'רענון',exact:true}).click();await page.getByText('לא ניתן לקבל את מצב השרת',{exact:true}).waitFor({timeout:20000});
 await page.screenshot({path:`${output}/status-offline.png`,fullPage:true});
 assert.deepEqual(errors,[]);console.log(JSON.stringify({status:'passed',checks:['browser-error-captured','no-private-content','copy-reference','download-report','desktop','mobile','resolve-incident','offline-state']}));
 await context.close();
}finally{await browser.close();}
