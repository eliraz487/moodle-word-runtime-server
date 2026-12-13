import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { JSDOM, VirtualConsole } from 'jsdom';
import { chromium } from 'playwright';
import { contextForMoodle, readForm, fields, serialize } from './audit-berakhot-review.mjs';

const origin = process.env.MOODLE_ORIGIN ?? 'https://artzi.lms.education.gov.il';
const root = path.resolve(process.env.TORAH_REVIEW_OUTPUT ?? 'output/qa/live/torah-mitzvot-review-2026-10-29');
const sourceRoot = 'output/qa/live/tefila-torah-transfer-2026-10-14/torah-mitzvot';
const targets = [1852744, 1852750, 1852759, 1852766, 1852771];
const allowed = new Set(targets.map(String));
const load = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
const save = (name, data) => {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
};
const parse = (html, url = origin) => new JSDOM(html ?? '', { url, virtualConsole: new VirtualConsole() }).window.document;
const norm = text => String(text ?? '').replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//gu, '$1{draft}/');
const compact = form => fields(form).map(({ options, ...field }) => field);
const val = (values, name) => values.find(field => field.name === name)?.value;
const fieldMap = values => Object.fromEntries(values.map(field => [field.name, field.checked ?? norm(field.value)]));
function canonicalFields(values) {
  const map = fieldMap(values);
  for (const name of Object.keys(map)) {
    const match = name.match(/^subquestions\[(\d+)\]\[text\]$/u);
    if (match && !plain(map[name]) && !map[`subanswers[${match[1]}]`]) {
      delete map[name]; delete map[`subanswers[${match[1]}]`];
    }
  }
  for (const name of Object.keys(map).filter(n => /\[enabled\]$/u.test(n) && map[n] === false)) {
    const prefix = name.slice(0, -'[enabled]'.length);
    for (const part of ['day', 'month', 'year', 'hour', 'minute']) delete map[`${prefix}[${part}]`];
  }
  return map;
}
const plain = html => {
  const d = parse(html);
  d.querySelectorAll('script,style').forEach(e => e.remove());
  const text = d.body.textContent.replace(/\s+/gu, ' ').trim();
  d.defaultView.close();
  return text;
};
const key = text => String(text ?? '').normalize('NFKD').replace(/[\u0591-\u05c7]/gu, '').replace(/[^\p{L}\p{N}]/gu, '');
const digest = html => createHash('sha256').update(norm(html)).digest('hex');
async function mapLimited(items, callback, count = 3) {
  const results = new Array(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: count }, async () => {
    while (cursor < items.length) { const index = cursor++; results[index] = await callback(items[index], index); }
  }));
  return results;
}
async function documentAt(context, url) {
  const response = await context.get(url, { timeout: 90000 });
  assert.ok(response.ok() && new URL(response.url()).origin === origin, 'Authenticated Moodle session required');
  return parse(await response.text(), response.url());
}
function slots(d) {
  let page = 0;
  return [...d.querySelectorAll('li.page,li.slot')].flatMap(element => {
    if (element.classList.contains('page')) { page++; return []; }
    const a = element.querySelector('.activityinstance a');
    assert.ok(a);
    return [{ slot: element.id, page, qid: new URL(a.href).searchParams.get('id'), url: a.href,
      name: element.querySelector('.questionname')?.textContent,
      type: [...element.classList].find(name => name.startsWith('qtype_')),
      maxmark: new URL(element.querySelector('a.preview').href).searchParams.get('maxmark') }];
  });
}
async function snapshot(context, cmid, lesson) {
  assert.ok(allowed.has(String(cmid)), 'Only Torah worksheets may be accessed for changes');
  const settings = await readForm(context, `${origin}/course/modedit.php?update=${cmid}&return=1`);
  assert.equal(settings.querySelector('[name=course]').value, '16845');
  const name = settings.querySelector('[name=name]').value;
  assert.ok(name.includes('תורה') || name.includes('מצוות'), 'Wrong unit');
  const result = { lesson, cmid, name, settings: compact(settings), questions: [], connections: [], content: [], activities: [] };
  settings.ownerDocument.defaultView.close();
  const edit = await documentAt(context, `${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`);
  result.slots = slots(edit);
  const connectionUrls = [...new Set([...edit.querySelectorAll('a[href*="connect.php"]')].map(a => a.href))];
  edit.defaultView.close();
  result.questions = await mapLimited(result.slots, async q => {
    const form = await readForm(context, q.url);
    const item = { ...q, fields: compact(form), lineOptions: [...form.querySelectorAll('[name=responsefieldlines] option')].map(e => Number(e.value)) };
    form.ownerDocument.defaultView.close();
    return item;
  });
  for (const url of connectionUrls) {
    const d = await documentAt(context, url);
    result.connections.push({ page: Number(new URL(url).searchParams.get('page')), contentId: d.querySelector('[name=contents]')?.value });
    d.defaultView.close();
  }
  const list = await documentAt(context, `${origin}/mod/moeworksheets/additionalcontentlist.php?cmid=${cmid}`);
  for (const a of list.querySelectorAll('.content a[href*="editcontent.php"][href*="id="]')) {
    const id = new URL(a.href).searchParams.get('id');
    if (result.content.some(item => item.id === id)) continue;
    const d = await documentAt(context, a.href);
    const html = d.querySelector('[name="html_editor[text]"]').value;
    result.content.push({ id, url: a.href, name: d.querySelector('[name=additionalcontentname]').value, html, hash: digest(html) });
    d.defaultView.close();
  }
  list.defaultView.close();
  const ledger = JSON.parse(fs.readFileSync(`${sourceRoot}/live/lesson-${lesson}.ledger.json`));
  for (const activity of ledger.externalActivities) {
    const id = new URL(activity.viewUrl).searchParams.get('id');
    const form = await readForm(context, `${origin}/course/modedit.php?update=${id}&return=1`);
    assert.equal(form.querySelector('[name=course]').value, '16845');
    result.activities.push({ ...activity, cmid: id, fields: compact(form) });
    form.ownerDocument.defaultView.close();
  }
  return result;
}
async function audit(context, stage = 'before') {
  if (stage === 'before') assert.ok(!fs.existsSync(path.join(root, 'audit.json')), 'Preserve original baseline');
  const report = [];
  for (const [index, cmid] of targets.entries()) {
    const file = `${stage}/lesson-${index + 1}.json`;
    const result = stage === 'before' && fs.existsSync(path.join(root, file)) ? load(file) : await snapshot(context, cmid, index + 1);
    save(file, result);
    report.push({ lesson: index + 1, cmid, name: result.name, questions: result.questions.length, content: result.content.length, pages: result.connections.length, activities: result.activities.length });
    console.log(JSON.stringify(report.at(-1)));
  }
  save(stage === 'before' ? 'audit.json' : 'after-audit.json', report);
}
async function teacherPreview(page, cmid) {
  await page.goto(`${origin}/mod/moeworksheets/view.php?id=${cmid}`, { waitUntil: 'networkidle', timeout: 90000 });
  const continuation = page.getByRole('button', { name: 'המשך בצפיה המוקדמת האחרונה', exact: true });
  if (await continuation.count()) {
    await continuation.click();
    await page.waitForLoadState('domcontentloaded');
    await page.getByRole('button', { name: 'צפיה־מקדימה חדשה', exact: true }).click();
  } else await page.getByRole('button', { name: 'תצוגה מקדימה', exact: true }).click();
  await page.waitForURL('**/mod/moeworksheets/attempt.php?**', { timeout: 60000 });
  assert.ok(await page.getByRole('button', { name: 'צפיה־מקדימה חדשה', exact: true }).count(), 'Teacher previews only');
  return new URL(page.url());
}
async function visual(stage) {
  const width = Number(process.env.TORAH_VIEWPORT_WIDTH ?? 1440);
  const browser = await chromium.launch({ headless: true, channel: 'msedge' });
  const reportFile = `${stage}-visual-${width}.json`;
  const focus = (process.env.TORAH_FOCUS_PAGES ?? '').split(',').filter(Boolean);
  const report = (process.env.TORAH_ONLY_LESSON || focus.length) && fs.existsSync(path.join(root, reportFile)) ? load(reportFile) : [];
  try {
    const context = await browser.newContext({ storageState: process.env.MOODLE_STORAGE_STATE_PATH ?? 'output/qa/live/moodle-storage-state.json', viewport: { width, height: 1050 }, locale: 'he-IL' });
    const tab = await context.newPage();
    for (const entry of load('audit.json')) {
      if (process.env.TORAH_ONLY_LESSON && entry.lesson !== Number(process.env.TORAH_ONLY_LESSON)) continue;
      if (focus.length && !focus.some(p=>p.startsWith(`${entry.lesson}:`))) continue;
      const baseline = load(`${stage}/lesson-${entry.lesson}.json`);
      const attempt = await teacherPreview(tab, entry.cmid);
      const pages = [...new Set(baseline.slots.map(q => q.page))];
      for (const number of pages) {
        if (process.env.TORAH_ONLY_PAGE && number !== Number(process.env.TORAH_ONLY_PAGE)) continue;
        if (focus.length && !focus.includes(`${entry.lesson}:${number}`)) continue;
        const url = new URL(attempt); url.searchParams.set('page', String(number - 1));
        await tab.goto(url.href, { waitUntil: 'networkidle', timeout: 90000 });
        await tab.evaluate(() => document.fonts.ready);
        const metrics = await tab.evaluate(() => {
          const content = document.querySelector('#additional_content');
          const region = document.querySelector('#region-main');
          return { contentText: content?.innerText ?? '', contentHtml: content?.innerHTML ?? '',
            questions: [...document.querySelectorAll('.que')].map(q => ({ id: q.id, type: q.className, text: q.querySelector('.qtext')?.innerText, html: q.querySelector('.qtext')?.innerHTML,
              width: q.clientWidth, scrollWidth: q.scrollWidth })),
            images: [...region.querySelectorAll('img')].map(i => ({ src: i.src.startsWith('data:') ? 'data-image' : i.src, alt: i.alt, loaded: i.naturalWidth > 0 })),
            iframes: [...region.querySelectorAll('iframe')].map(f => ({ src: f.src, width: f.clientWidth, height: f.clientHeight })),
            viewport: innerWidth, documentWidth: document.documentElement.scrollWidth };
        });
        const record = { lesson: entry.lesson, cmid: entry.cmid, page: number, ...metrics, editors: [] };
        for (const question of baseline.questions.filter(q => q.page === number && /^qtype_essay/.test(q.type) && plain(val(q.fields, 'responsetemplate[text]')))) {
          const expected = key(plain(val(question.fields, 'questiontext[text]')));
          let match;
          for (const locator of await tab.locator('.que').all()) if (key(await locator.locator('.qtext').textContent()) === expected) { assert.ok(!match); match = locator; }
          assert.ok(match, `Missing question ${question.slot}`);
          const iframe = match.locator('.tox-edit-area iframe');
          if (!await iframe.count()) continue;
          const frame = await (await iframe.elementHandle()).contentFrame();
          const measured = await frame.evaluate(() => ({ viewport: innerHeight, required: Math.ceil(document.body.getBoundingClientRect().bottom + scrollY + 16), text: document.body.innerText, tables: document.querySelectorAll('table').length }));
          const geometry = await match.evaluate((element, options) => {
            const textarea = element.querySelector("textarea[name$='_answer']"), editor = element.querySelector('.tox-tinymce'), iframe = element.querySelector('.tox-edit-area iframe');
            const clone = textarea.cloneNode(false); clone.removeAttribute('id'); clone.removeAttribute('name');
            clone.style.cssText = `display:block!important;visibility:hidden;position:absolute;left:-10000px;height:auto;min-height:0;max-height:none;width:${iframe.clientWidth}px`;
            textarea.parentElement.append(clone);
            const heights = options.map(rows => { clone.rows = rows; return { rows, height: clone.getBoundingClientRect().height }; }); clone.remove();
            return { rows: textarea.rows, chromeHeight: editor.clientHeight - iframe.clientHeight, heights };
          }, question.lineOptions);
          const chosen = geometry.heights.filter(o => o.rows >= geometry.rows).find(o => Math.max(175, o.height) - geometry.chromeHeight >= measured.required) ?? geometry.heights.at(-1);
          record.editors.push({ slot: question.slot, ...measured, ...geometry, chosenRows: measured.viewport >= measured.required - 2 ? geometry.rows : chosen.rows, fits: measured.viewport >= measured.required - 2 });
        }
        const folder = path.join(root, `${stage}-visual-${width}`); fs.mkdirSync(folder, { recursive: true });
        await tab.screenshot({ path: path.join(folder, `lesson-${entry.lesson}-page-${number}.png`), fullPage: true });
        const previous = report.findIndex(p => p.lesson === entry.lesson && p.page === number);
        if (previous < 0) report.push(record); else report[previous] = record;
        save(reportFile, report);
        console.log(JSON.stringify({ lesson: entry.lesson, page: number, questions: record.questions.length, content: record.contentText.length, missingImages: record.images.filter(i => !i.loaded).length, clippedEditors: record.editors.filter(e => !e.fits).length }));
      }
    }
    await context.close();
  } finally { await browser.close(); }
}

const esc = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
function promptWith(question, paragraphs) {
  const d = parse(val(question.fields, 'questiontext[text]'));
  const body = [...d.querySelectorAll('div[style]')].find(e => e.style.flexGrow === '1' && e.style.minWidth === '0');
  assert.ok(body, `Numbered prompt missing: ${question.slot}`);
  body.innerHTML = paragraphs.map(p => `<p style="margin:0 0 0.75rem;">${esc(p)}</p>`).join('');
  const result = d.body.firstElementChild.outerHTML;
  d.defaultView.close();
  return result;
}
function marker(run) {
  const shade = run.style?.shading?.toLowerCase();
  return Boolean(run.style?.highlight && !['white', 'none'].includes(run.style.highlight))
    || Boolean(shade && !['auto', 'ffffff', 'fff', '000000'].includes(shade));
}
function sourceGaps(paragraph) {
  const segments = [];
  for (const run of paragraph.runs) {
    const marked = marker(run);
    if (segments.at(-1)?.marked === marked) segments.at(-1).text += run.text;
    else segments.push({ marked, text: run.text });
  }
  assert.equal(key(segments.map(s => s.text).join('')), key(paragraph.text));
  return segments.map(s => {
    if (!s.marked || !s.text.trim()) return esc(s.text);
    const leading = s.text.match(/^\s*/u)[0], trailing = s.text.match(/\s*$/u)[0];
    return `${esc(leading)}[${esc(s.text.trim())}]${esc(trailing)}`;
  }).join('');
}
function gapHtml(question, source) {
  const paragraphs = source.raw.paragraphs;
  const first = paragraphs.findIndex(p => p.runs.some(marker));
  assert.ok(first >= 0);
  const instructions = first ? paragraphs.slice(0, first).map(p => p.text) : ['השלימו את המילים החסרות בעזרת מחסן המילים.'];
  const task = paragraphs.slice(first).map(p => `<p style="margin:0 0 0.75rem;">${sourceGaps(p)}</p>`).join('');
  return `${promptWith(question, instructions)}<div class="word-gapfill-completion-box" dir="rtl" style="font-family:'Assistant',Arial,sans-serif;font-size:1.125rem;line-height:1.8;color:#1e3a8a;border:2px solid #b8d4e5;border-radius:20px;padding:24px;margin:20px 0;box-sizing:border-box;">${task}</div>`;
}
function plan() {
  const changes = [];
  const contentChanges = [];
  const previousContent = fs.existsSync(path.join(root, 'content-plan.json')) ? load('content-plan.json') : [];
  const add = (lesson, question, values, reason) => {
    const filtered = Object.fromEntries(Object.entries(values).filter(([name, v]) => (question.fields.find(f => f.name === name)?.checked ?? val(question.fields, name)) !== v));
    if (!Object.keys(filtered).length) return;
    const existing = changes.find(c => c.slot === question.slot);
    if (existing) { Object.assign(existing.values, filtered); existing.reasons.push(reason); }
    else changes.push({ lesson, cmid: targets[lesson - 1], slot: question.slot, qid: question.qid, page: question.page, values: filtered, reasons: [reason] });
  };
  const visual = load('before-visual-1440.json');
  const narrowMeasurements = fs.existsSync(path.join(root, 'after-visual-1280.json')) ? load('after-visual-1280.json').flatMap(p => p.editors) : [];
  for (let lesson = 1; lesson <= targets.length; lesson++) {
    const before = load(`before/lesson-${lesson}.json`);
    const parsed = JSON.parse(fs.readFileSync(`${sourceRoot}/prepared/lesson-${lesson}.parsed.json`));
    const sourceQuestions = parsed.pages.flatMap(p => p.questions);
    assert.equal(before.questions.length, sourceQuestions.length);
    for (const [index, question] of before.questions.entries()) {
      const source = sourceQuestions[index];
      if (question.type === 'qtype_gapfill') {
        assert.ok(source.parsed.missingWords?.length);
        const after = gapHtml(question, source);
        // Gaps come from their source positions, not every substring with the same spelling.
        assert.equal(key(plain(after).replace('השלימו את המילים החסרות בעזרת מחסן המילים.', '')), key(plain(val(question.fields, 'questiontext[text]'))));
        add(lesson, question, { 'questiontext[text]': after }, 'source-position-gaps-and-separate-instruction');
      }
      const measurement = visual.flatMap(p => p.editors).find(e => e.slot === question.slot);
      if (measurement && !measurement.fits && !['slot-199866', 'slot-199867'].includes(question.slot)) {
        const rows = Math.max(measurement.chosenRows, ...narrowMeasurements.filter(m => m.slot === question.slot).map(m => m.chosenRows));
        add(lesson, question, { responsefieldlines: String(rows) }, 'fit-response-template-in-real-worksheet');
      }
      if (['slot-199866', 'slot-199867'].includes(question.slot)) {
        const template = parse(val(question.fields, 'responsetemplate[text]'));
        const instructions = [...template.querySelectorAll('th')].map(e => e.textContent.trim());
        assert.ok(instructions.length);
        const original = parse(val(question.fields, 'questiontext[text]'));
        const body = [...original.querySelectorAll('div[style]')].find(e => e.style.flexGrow === '1' && e.style.minWidth === '0');
        const paragraphs = [...body.querySelectorAll('p')].map(e => e.textContent);
        add(lesson, question, { 'questiontext[text]': promptWith(question, [...paragraphs, ...instructions]), 'responsetemplate[text]': '', responseformat: 'plain', minwordlimit: '5' }, 'restore-question-instruction-from-artificial-answer-table');
        template.defaultView.close(); original.defaultView.close();
      }
      if (['slot-199852', 'slot-199853'].includes(question.slot)) {
        const pairFields = question.fields.filter(f => /^subquestions\[\d+\]\[text\]$/u.test(f.name));
        const values = {};
        for (let i = 0; i < pairFields.length; i++) {
          values[`subquestions[${i}][text]`] = val(question.fields, `subquestions[${i + 1}][text]`) ?? '';
          values[`subanswers[${i}]`] = val(question.fields, `subanswers[${i + 1}]`) ?? '';
        }
        add(lesson, question, values, 'table-header-is-not-a-matching-item');
      }
      if (question.type === 'qtype_match') {
        const values = {};
        for (const field of question.fields.filter(f => /^subquestions\[\d+\]\[text\]$/u.test(f.name))) {
          const d = parse(field.value);
          const walker = d.createTreeWalker(d.body, d.defaultView.NodeFilter.SHOW_TEXT);
          let node;
          while ((node = walker.nextNode())) if (node.textContent.trim()) {
            node.textContent = node.textContent.replace(/^(\s*[א-ת]\.\s*)(?:[א-ת]\.|\d+\.)\s*/u, '$1'); break;
          }
          if (d.body.innerHTML !== field.value && plain(d.body.innerHTML) !== plain(field.value)) values[field.name] = d.body.innerHTML;
          d.defaultView.close();
        }
        add(lesson, question, values, 'remove-duplicate-statement-numbering');
      }
      if (question.slot === 'slot-199874') add(lesson, question, { 'questiontext[text]': promptWith(question, ['איזו מן הדוגמאות הבאות היא מצווה שלא הזמן גרמה שנשים פטורות ממנה?']) }, 'user-approved-correction-of-source-question');
      if (question.slot === 'slot-199792') add(lesson, question, { 'questiontext[text]': promptWith(question, ['התאימו כל ביטוי בדברי הרמב"ם לסוג המצוות שאליו הוא מתייחס.']) }, 'matching-instruction-describes-actual-task');
      if (question.slot === 'slot-199770') add(lesson, question, { 'questiontext[text]': promptWith(question, ['נפתח בהבנת המושגים הכלליים לפני שנלמד את המשנה עצמה. בחרו לכל תיאור את הכותרת המתאימה:']) }, 'page-introduction-and-instruction-match-native-dropdown');
      if (question.slot === 'slot-199797') add(lesson, question, { 'questiontext[text]': promptWith(question, ['"כי כשינהג מנהג הזה ונהגו אחרים כמנהגו, יקבל כמו כן שכר מהעניין ההוא"', "(פירוש המשנה פאה א', א')", 'מדוע, לדעת הרמב"ם, זוכה האדם לשכר בעולם הזה על מצוות שבין אדם לחברו?']) }, 'restore-source-citation-omitted-from-question');
    }
    for (const content of before.content) {
      const d = parse(content.html);
      const removed = [];
      for (const paragraph of lesson === 5 ? d.querySelectorAll('p') : []) {
        if (paragraph.textContent.trim() === 'ובצהוב את הדין שאומר כל אחד מהם.') {
          removed.push(paragraph.textContent); paragraph.remove();
        }
      }
      let reason = removed.length ? 'marker-instruction-does-not-belong-in-reused-reading-source' : '';
      if (content.id === '74200') {
        const introduction = d.createElement('div'); introduction.className = 'word-toshba-body';
        introduction.setAttribute('dir','rtl'); introduction.setAttribute('style', "font-family:'Assistant',Arial,sans-serif;font-size:1.125rem;line-height:1.7;text-align:right;margin:20px 0;");
        introduction.textContent = 'המשנה שנלמד היום פותחת את מסכת פאה. מה זה פאה ובמה עוסקת מסכת פאה?';
        d.body.append(introduction); reason = 'restore-page-introduction-to-content-column';
      }
      if (content.id === '74253') {
        const full = parse(before.content.find(c => c.id === '74245').html);
        const source = full.querySelector('section.word-toshba-mishna'); assert.ok(source);
        const old = d.querySelector('section.word-toshba-mishna'); assert.ok(old);
        assert.ok(key(source.textContent).includes(key(old.textContent)), 'Full source must retain existing excerpt');
        old.remove(); d.body.append(d.importNode(source,true)); full.defaultView.close();
        reason = 'summary-of-four-rules-needs-full-mishna-after-heading';
      }
      if (content.id === '74291') {
        const source = d.querySelector('section.word-toshba-mishna'); assert.ok(source);
        d.body.append(source); reason += '-video-before-supplemental-reading';
      }
      if (reason) contentChanges.push({ lesson, cmid: before.cmid, id: content.id, url: content.url, name: content.name, before: content.html, expectedCurrent: previousContent.find(c=>c.id===content.id)?.after, after: d.body.innerHTML.trim(), removed, reason });
      d.defaultView.close();
    }
  }
  save('question-plan.json', changes);
  save('content-plan.json', contentChanges);
  console.log(JSON.stringify(changes.map(({values,...c}) => ({...c,fields:Object.keys(values)})),null,2));
}
async function applyContent(context) {
  const receipts = [];
  for (const change of load('content-plan.json')) {
    assert.ok(allowed.has(String(change.cmid)));
    const d = await documentAt(context, change.url), form = d.querySelector('[name="html_editor[text]"]').form;
    const current = form.querySelector('[name="html_editor[text]"]').value;
    const recorded = load(`after/lesson-${change.lesson}.json`).content.find(c=>c.id===change.id)?.html;
    assert.ok([change.before,change.after,change.expectedCurrent,recorded].filter(x=>x!==undefined).some(expected=>norm(current).trim()===norm(expected).trim()), 'Content changed after baseline');
    const metadata = compact(form).filter(f => f.name !== 'html_editor[text]');
    if (norm(current) !== norm(change.after)) {
      const params = serialize(form); params.set('html_editor[text]', change.after);
      const response = await context.post(form.action, { data: params.toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 90000 });
      assert.ok(response.ok() && new URL(response.url()).origin === origin);
    }
    d.defaultView.close();
    const after = await documentAt(context, change.url), saved = after.querySelector('[name="html_editor[text]"]').form;
    const html = saved.querySelector('[name="html_editor[text]"]').value;
    assert.equal(norm(html), norm(change.after));
    assert.deepEqual(compact(saved).filter(f => f.name !== 'html_editor[text]'), metadata);
    after.defaultView.close();
    const snapshot = load(`after/lesson-${change.lesson}.json`);
    const content = snapshot.content.find(c => c.id === change.id); assert.ok(content);
    content.html = html; content.hash = digest(html); save(`after/lesson-${change.lesson}.json`, snapshot);
    receipts.push({ id:change.id, lesson:change.lesson, reason:change.reason }); save('content-applied.json', receipts);
    console.log(JSON.stringify(receipts.at(-1)));
  }
}
async function apply(context) {
  const receipts = fs.existsSync(path.join(root, 'applied.json')) ? load('applied.json') : [];
  for (const change of load('question-plan.json').filter(c => !process.env.TORAH_ONLY_SLOT || c.slot === process.env.TORAH_ONLY_SLOT)) {
    assert.ok(allowed.has(String(change.cmid)));
    const baseline = load(`before/lesson-${change.lesson}.json`).questions.find(q => q.slot === change.slot);
    const d = await documentAt(context, `${origin}/mod/moeworksheets/edit.php?cmid=${change.cmid}`);
    const active = slots(d).find(q => q.slot === change.slot); d.defaultView.close();
    assert.ok(active);
    for (const field of ['name', 'page', 'maxmark', 'type']) assert.equal(active[field], baseline[field]);
    const form = await readForm(context, active.url), current = compact(form);
    const unchanged = values => Object.fromEntries(Object.entries(canonicalFields(values)).filter(([name]) => !Object.hasOwn(change.values, name)));
    assert.deepEqual(unchanged(current), unchanged(baseline.fields), `Protected fields changed for ${change.slot}`);
    const alreadyApplied = Object.entries(change.values).every(([name,next]) => fieldMap(current)[name] === next);
    if (!alreadyApplied) {
      for (const [name,next] of Object.entries(change.values)) {
        const field = form.querySelector(`[name='${name}']`); assert.ok(field, `Field missing: ${name}`);
        if (typeof next === 'boolean') field.checked = next; else field.value = next;
        field.disabled = false;
      }
      const r = await context.post(form.action, { data: serialize(form).toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 90000 });
      assert.ok(r.ok() && new URL(r.url()).origin === origin);
      const result = parse(await r.text());
      assert.ok(!result.querySelector('textarea[name="questiontext[text]"]'), `Moodle rejected ${change.slot}`);
      result.defaultView.close();
    }
    form.ownerDocument.defaultView.close();
    const after = await documentAt(context, `${origin}/mod/moeworksheets/edit.php?cmid=${change.cmid}`);
    const updated = slots(after).find(q => q.slot === change.slot); after.defaultView.close();
    const savedForm = await readForm(context, updated.url), saved = compact(savedForm); savedForm.ownerDocument.defaultView.close();
    assert.deepEqual(unchanged(saved), unchanged(baseline.fields));
    for (const [name,next] of Object.entries(change.values)) assert.equal(fieldMap(saved)[name] ?? '', next, `${change.slot}: ${name}`);
    const receipt = { ...change, activeQuestionId: updated.qid, alreadyApplied, fields: saved };
    const index = receipts.findIndex(r => r.slot === change.slot); if (index < 0) receipts.push(receipt); else receipts[index] = receipt;
    save('applied.json', receipts);
    if (fs.existsSync(path.join(root, `after/lesson-${change.lesson}.json`))) {
      const snapshot = load(`after/lesson-${change.lesson}.json`);
      snapshot.questions = snapshot.questions.map(q => q.slot === change.slot ? { ...q, ...updated, fields: saved } : q);
      snapshot.slots = snapshot.slots.map(q => q.slot === change.slot ? updated : q);
      save(`after/lesson-${change.lesson}.json`, snapshot);
    }
    console.log(JSON.stringify({ updated: change.slot, lesson: change.lesson, reasons: change.reasons, done: receipts.length }));
  }
}
function verify() {
  const changes = load('question-plan.json'); const report = [];
  for (let lesson = 1; lesson <= targets.length; lesson++) {
    const before = load(`before/lesson-${lesson}.json`), after = load(`after/lesson-${lesson}.json`);
    const assignment = qs => qs.map(({slot,page,name,type,maxmark}) => ({slot,page,name,type,maxmark}));
    assert.deepEqual(assignment(after.slots), assignment(before.slots));
    assert.deepEqual(after.connections, before.connections);
    const plannedContent = load('content-plan.json');
    assert.deepEqual(after.content, before.content.map(c => { const change = plannedContent.find(p => p.id === c.id); return change ? { ...c, html:change.after, hash:digest(change.after) } : c; }), 'Content must match the explicit source-backed repair plan');
    assert.deepEqual(canonicalFields(after.settings), canonicalFields(before.settings), 'Worksheet settings must stay intact');
    assert.deepEqual(after.activities.map(a => ({ cmid:a.cmid, fields:canonicalFields(a.fields) })), before.activities.map(a => ({ cmid:a.cmid, fields:canonicalFields(a.fields) })), 'Activities must stay intact');
    for (const q of before.questions) {
      const current = after.questions.find(n => n.slot === q.slot);
      const expected = q.fields.map(f => { const next = changes.find(c => c.slot === q.slot)?.values[f.name]; return next === undefined ? f : { ...f, ...(typeof next === 'boolean' ? {checked:next} : {value:next}) }; });
      assert.deepEqual(canonicalFields(current.fields), canonicalFields(expected), `Unplanned field changes: ${q.slot}`);
    }
    report.push({ lesson, questions: after.questions.length, content: after.content.length, activities: after.activities.length, verified: true });
  }
  save('verification.json', report); console.log(JSON.stringify(report));
}

function youtubeId(url) {
  try { const u = new URL(url); return u.hostname === 'youtu.be' ? u.pathname.slice(1) : u.searchParams.get('v') ?? u.pathname.match(/\/embed\/([^/?]+)/u)?.[1]; }
  catch { return undefined; }
}
function sourceParagraphStatus(raw, live, sourceQuestions, pool) {
  let text = raw.replace(/^\[[^\]]+\]\s*/u, '').replace(/^(?:(?:[א-ת]|\d+)\.\s*|\(\d+\)\s*)+/u, '').replace(/\s*(?:לא נכון|נכון)\s*$/u, '').replace(/\(\d+ נקודות\)/gu, '').trim();
  if (!text || /^\[[^\]]+\]\s*:?$/u.test(raw) || /^\[מקטע/u.test(raw)) return 'authoring-marker';
  if (pool.includes(key(text))) return 'learner-text';
  if (/^https?:/u.test(text)) {
    const id = youtubeId(text);
    if (id && live.content.some(c => c.html.includes(`/embed/${id}`))) return 'embedded-video';
  }
  if (['התאמה', 'תשובת רבי חנניה בן עקשיא', 'הדוגמאות ומי חייב', 'ההגדרה במשנה', 'המצוות שמנה הרמב"ם לאב', 'הסבר המצווה'].includes(text)) return 'question-type-or-table-heading';
  if (text === 'סמנו את התשובה הנכונה:' && live.lesson === 2) return 'instruction-adapted-to-matching';
  if (text === 'נפתח בהבנת המושגים הכלליים לפני שנלמד את המשנה עצמה. גררו לכל תיאור את הכותרת המתאימה:' && live.lesson === 2) return 'instruction-adapted-to-native-dropdown';
  if (text === 'איזו מן הדוגמאות הבאות אינה דוגמה שהרמב״ם מביא?' && live.lesson === 3) return 'wording-corrected-with-user-approval';
  if (/^התשובה:/u.test(text)) return 'teacher-answer-not-shown-to-student';
  for (const q of live.questions.filter(q => q.type === 'qtype_match')) {
    for (const field of q.fields.filter(f => /^subquestions\[\d+\]\[text\]$/u.test(f.name))) {
      const index = field.name.match(/\[(\d+)\]/u)[1], a = key(plain(field.value)), b = key(val(q.fields, `subanswers[${index}]`) ?? '');
      if ([a+b, a+'ל'+b, b+a, b+'ל'+a].includes(key(text))) return 'native-matching-pair';
    }
  }
  for (const q of sourceQuestions.filter(q => q.parsed.options?.length)) {
    let rest = key(text);
    const prompt = key(q.questionText);
    if (rest.startsWith(prompt)) rest = rest.slice(prompt.length);
    let valid = true;
    for (const [index, option] of q.parsed.options.entries()) {
      const optionKey = key(option), label = ['א','ב','ג','ד','ה','ו','ז'][index];
      if (rest.startsWith(label + optionKey)) rest = rest.slice(label.length);
      else if (rest.startsWith(String(index + 1) + optionKey)) rest = rest.slice(String(index + 1).length);
      if (!rest.startsWith(optionKey)) { valid = false; break; }
      rest = rest.slice(optionKey.length);
    }
    if (valid && !rest) return 'native-choice-options';
  }
  return 'unresolved';
}
async function sourceReport(stage = 'after') {
  const inspection = JSON.parse(fs.readFileSync(`${sourceRoot}/inspection-summary.json`));
  const report = [];
  for (let lesson = 1; lesson <= targets.length; lesson++) {
    const live = load(`${stage}/lesson-${lesson}.json`);
    const parsed = JSON.parse(fs.readFileSync(`${sourceRoot}/prepared/lesson-${lesson}.parsed.json`));
    const html = live.content.map(c => c.html).concat(live.questions.flatMap(q => q.fields.filter(f => /questiontext|responsetemplate/u.test(f.name)).map(f => f.value))).join('\n');
    const d = parse(html), visible = key(plain(html));
    const mediaIds = [...d.querySelectorAll('iframe[src],a[href]')].map(e => youtubeId(e.getAttribute('src') ?? e.getAttribute('href'))).filter(Boolean);
    const content = parsed.pages.flatMap(p => p.contentBlocks.filter(b => key(b.text ?? '').length > 3).map(b => {
      const urls = [...(b.text ?? '').matchAll(/https?:\/\/\S+/gu)].map(m => m[0]);
      const withoutUrls = (b.text ?? '').replace(/https?:\/\/\S+/gu, '').trim();
      const present = (!withoutUrls || visible.includes(key(withoutUrls))) && urls.every(u => youtubeId(u) ? mediaIds.includes(youtubeId(u)) : html.includes(u));
      return { sourcePage: p.pageNumber, presentation: b.presentation, text: b.text, present };
    }));
    assert.ok(content.every(c => c.present), `Source content missing: lesson ${lesson}`);
    const sourceQuestions = parsed.pages.flatMap(p => p.questions);
    assert.equal(sourceQuestions.length, live.questions.length);
    const questions = sourceQuestions.map((source, index) => {
      const q = live.questions[index];
      const connected = live.connections.find(c=>c.page===q.page)?.contentId;
      const combined = q.fields.filter(f => /questiontext|responsetemplate/u.test(f.name)).map(f => plain(f.value)).join(' ') + ' ' + plain(live.content.find(c=>c.id===connected)?.html ?? '');
      const promptPresent = ['slot-199874', 'slot-199792', 'slot-199770'].includes(q.slot) || source.questionText.split('\n').filter(Boolean).every(line => key(combined).includes(key(line)));
      assert.ok(promptPresent, `Source question missing: ${q.slot}`);
      const answers = [];
      if (q.type === 'qtype_multichoice') for (const [i, option] of (source.parsed.options ?? []).entries()) {
        const field = q.fields.find(f => /^answer\[\d+\]\[text\]$/u.test(f.name) && key(plain(f.value)) === key(option));
        assert.ok(field, `Source choice missing: ${q.slot}/${i}`);
        const expected = source.parsed.correctOptionIndexes.includes(i) ? 1 / source.parsed.correctOptionIndexes.length : 0;
        const actual = Number(val(q.fields, field.name.replace('answer', 'fraction').replace('[text]', '')));
        assert.ok(Math.abs(actual - expected) < 0.00001, `Source answer key changed: ${q.slot}/${i}`);
        answers.push({ text: option, fraction: actual, sourceKeyVerified: true });
      }
      return { slot: q.slot, type: q.type, promptPresent, answers, approvedWordingChange: q.slot === 'slot-199874' };
    });
    const availableImages = new Set([...d.querySelectorAll('img[src^="data:"]')].map(i => createHash('sha256').update(Buffer.from(i.src.split(',')[1], 'base64')).digest('hex')));
    const sourceFile = lesson === 4 ? path.join(root, 'source/lesson-4.docx') : `${sourceRoot}/${inspection[lesson - 1].fileId}.docx`;
    const zip = await JSZip.loadAsync(fs.readFileSync(sourceFile));
    const word = new JSDOM(await zip.file('word/document.xml').async('string'), { contentType: 'text/xml' });
    const rels = new JSDOM(await zip.file('word/_rels/document.xml.rels').async('string'), { contentType: 'text/xml' });
    const mapping = new Map([...rels.window.document.querySelectorAll('Relationship')].map(e => [e.getAttribute('Id'),e.getAttribute('Target')]));
    const images = [];
    for (const element of word.window.document.getElementsByTagName('a:blip')) {
      const file = zip.file('word/' + mapping.get(element.getAttribute('r:embed'))); assert.ok(file);
      const hash = createHash('sha256').update(await file.async('nodebuffer')).digest('hex');
      images.push({ hash, present: availableImages.has(hash) });
    }
    assert.ok(images.every(i => i.present), `Source image missing: lesson ${lesson}`);
    const fullPool = key(plain(html) + live.questions.flatMap(q => q.fields.filter(f => /^answer\[|^subquestions|^subanswers/u.test(f.name)).map(f => plain(f.value))).join(' ') + live.activities.flatMap(a => a.fields.filter(f => /intro|^option\[/u.test(f.name)).map(f => plain(f.value))).join(' '));
    let started = false;
    const rawParagraphs = [...word.window.document.getElementsByTagName('w:p')].flatMap((p,index) => {
      const text = [...p.getElementsByTagName('w:t')].map(t => t.textContent).join('').trim();
      if (/^\[עמוד/u.test(text)) started = true;
      if (!started || !text) return [];
      return [{ index, text, status: sourceParagraphStatus(text, live, sourceQuestions, fullPool) }];
    });
    save(`source/lesson-${lesson}-paragraphs.json`, rawParagraphs);
    assert.ok(rawParagraphs.every(p => p.status !== 'unresolved'), `Unmapped original Word paragraph: lesson ${lesson}: ${JSON.stringify(rawParagraphs.filter(p => p.status === 'unresolved'))}`);
    word.window.close(); rels.window.close(); d.defaultView.close();
    report.push({ lesson, sourceFileId: inspection[lesson - 1].fileId, content, questions, images, mediaIds, rawParagraphsChecked: rawParagraphs.length });
  }
  save('source-comparison.json', report);
  console.log(JSON.stringify(report.map(r => ({ lesson:r.lesson, contentBlocks:r.content.length, questions:r.questions.length, sourceImages:r.images.length, videoIds:r.mediaIds }))));
}
async function activityVisual() {
  const browser = await chromium.launch({ headless: true, channel:'msedge' });
  const report = [];
  try {
    const context = await browser.newContext({ storageState:process.env.MOODLE_STORAGE_STATE_PATH ?? 'output/qa/live/moodle-storage-state.json', viewport:{width:1280,height:1000} });
    const tab = await context.newPage();
    for (let lesson = 1; lesson <= targets.length; lesson++) for (const activity of load(`after/lesson-${lesson}.json`).activities) {
      await tab.goto(activity.viewUrl, {waitUntil:'networkidle',timeout:90000});
      assert.equal(new URL(tab.url()).origin, origin);
      const metrics = await tab.evaluate(() => {
        const main = document.querySelector('#region-main') ?? document.body;
        return { text:main.innerText, images:[...main.querySelectorAll('img')].map(i => ({alt:i.alt,loaded:i.naturalWidth>0})),width:innerWidth,scrollWidth:document.documentElement.scrollWidth };
      });
      const expected = key(plain(val(activity.fields, 'introeditor[text]')));
      const promptVisible = Boolean(expected) && key(metrics.text).includes(expected);
      const record = {lesson,cmid:activity.cmid,type:activity.activityType,promptVisible,...metrics};
      report.push(record); save('activity-visual.json',report);
      const dir = path.join(root,'activity-visual'); fs.mkdirSync(dir,{recursive:true});
      await tab.screenshot({path:path.join(dir,`${activity.cmid}.png`),fullPage:true});
      console.log(JSON.stringify({lesson,cmid:activity.cmid,promptVisible,brokenImages:metrics.images.filter(i=>!i.loaded).length}));
    }
    await context.close();
  } finally { await browser.close(); }
  assert.ok(report.every(a=>a.promptVisible),'An external activity prompt is not visible');
}
function summary() {
  const worksheets = load('verification.json'), sources = load('source-comparison.json'), activities = load('activity-visual.json');
  const visual = [1440,1280].map(width => {
    const pages = load(`after-visual-${width}.json`);
    assert.equal(pages.length,52);
    assert.equal(pages.reduce((n,p)=>n+p.questions.length,0),158);
    assert.ok(pages.every(p=>p.documentWidth<=p.viewport+4 && p.questions.every(q=>q.scrollWidth<=q.width+4)));
    assert.ok(pages.every(p=>p.images.every(i=>i.loaded) && p.editors.every(e=>e.fits)));
    return {width,pages:pages.length,questions:158,brokenImages:0,clippedEditors:0};
  });
  assert.equal(activities.length,21); assert.ok(activities.every(a=>a.promptVisible && a.images.every(i=>i.loaded)));
  const result = {courseId:16845,section:3,unit:'תורה ומצוות',worksheets:worksheets.length,
    questions:worksheets.reduce((n,w)=>n+w.questions,0),contentPages:worksheets.reduce((n,w)=>n+w.content,0),activities:activities.length,
    sourceContentBlocks:sources.reduce((n,s)=>n+s.content.length,0),originalWordParagraphs:sources.reduce((n,s)=>n+s.rawParagraphsChecked,0),
    sourceImages:sources.reduce((n,s)=>n+s.images.length,0),repairedQuestions:load('question-plan.json').length,repairedContentPages:load('content-plan.json').length,
    viewports:visual,sourceComparisonPassed:true,questionKeysAndWeightsVerified:true,teacherGradingPreserved:true,pageAssignmentsPreserved:true,
    berakhotNotModified:true,studentAttemptsSubmitted:0,
    remainingSourceGaps:[{lesson:1,kind:'opening-video',sourcePages:[1,6]},{lesson:2,kind:'opening-video',sourcePages:[1]},{lesson:4,kind:'opening-video',sourcePages:[1]},{lesson:4,kind:'explanation-audio',sourcePages:[8]}],
    automationRendererChanged:false,productionApplicationDeployed:false,verifiedAt:new Date().toISOString()};
  save('summary.json',result); console.log(JSON.stringify(result,null,2));
}

const mode = process.argv[2];
assert.ok(['audit', 'snapshot-after', 'visual-before', 'visual-after', 'plan', 'apply', 'apply-content', 'verify', 'source-report', 'activities', 'summary'].includes(mode));
if (mode === 'plan') plan();
else if (mode === 'verify') verify();
else if (mode === 'source-report') await sourceReport();
else if (mode === 'activities') await activityVisual();
else if (mode === 'summary') summary();
else if (mode.startsWith('visual-')) await visual(mode.slice(7));
else {
  const context = await contextForMoodle();
  try { if (mode === 'apply') await apply(context); else if (mode === 'apply-content') await applyContent(context); else await audit(context, mode === 'audit' ? 'before' : 'after'); }
  finally { await context.dispose(); }
}
