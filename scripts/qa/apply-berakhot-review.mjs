import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { JSDOM } from "jsdom";
import { buildModuleArtifactsFromParsedLesson } from "../../src/word-lesson/lessonModuleArtifacts.ts";
import { targets, output, save, post, worksheetUrl, contextForMoodle, readForm, fields, serialize, editQuestionUrl } from "./audit-berakhot-review.mjs";

const apply = process.argv.includes("--apply");
const read = name => JSON.parse(fs.readFileSync(path.join(output, name), "utf8"));
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const clean = html => new JSDOM(html).window.document.body.textContent.replace(/\s+/gu, " ").trim();
const valueOf = (q, name) => q.fields.find(f => f.name === name)?.value;
const plans = [];
const checks = [];

// Borrow the live video shell so these edits preserve the course's current design.
const videoDoc = new JSDOM(read("lesson-2-content-current.json").contentPages[0].contentHtml).window.document;
const videoShell = videoDoc.querySelector(".word-toshba-video");
assert.ok(videoShell?.querySelector("iframe"));
function video(id) {
  const clone = videoShell.cloneNode(true);
  clone.querySelector("p")?.remove();
  clone.querySelector("iframe").src = `https://www.youtube.com/embed/${id}`;
  return clone;
}

for (const [i, cmid] of targets.entries()) {
  const n = i + 1;
  const questions = read(`lesson-${n}-questions-current.json`);
  const content = read(`lesson-${n}-content-current.json`);
  assert.equal(questions.questions.length, questions.questionCount);
  const contentUpdates = [];
  for (const page of content.contentPages) {
    const doc = new JSDOM(page.contentHtml).window.document;
    let changed = false;
    if (n === 1 && page.contentName === "עמוד 1") {
      const images = [...doc.querySelectorAll("img")];
      assert.equal(images.length, 1, "The inspected boy image must be unambiguous");
      assert.ok(images[0].src.startsWith("data:image/png;base64,"));
      images[0].replaceWith(doc.importNode(video("YaJoE4iE2Go"), true));
      changed = true;
    }
    if (n === 2) {
      for (const el of doc.querySelectorAll("iframe[src],a[href]")) {
        const attr = el.tagName === "A" ? "href" : "src";
        if (el.getAttribute(attr).includes("i14Y7AQE790")) {
          el.setAttribute(attr, el.getAttribute(attr).replaceAll("i14Y7AQE790", "d51UIYGaxzw"));
          changed = true;
        }
      }
      if (page.contentName === "עמוד 3") {
        const concept = doc.querySelector(".word-toshba-concept");
        assert.ok(concept?.textContent.includes("בדיעבד"));
        const definition = doc.createElement("p");
        definition.setAttribute("data-word-review", "lechatchila-definition");
        definition.innerHTML = '<strong>"לכתחילה"</strong> - הדרך שבה נכון לפעול מראש, לפני עשיית המעשה.';
        concept.querySelector("p").parentElement.append(definition);
        changed = true;
      }
    }
    if (n === 4 && page.contentName === "עמוד 1") {
      const bodies = [...doc.querySelectorAll(".word-toshba-body")].filter(e => e.textContent.includes("צפו בסרטון"));
      assert.equal(bodies.length, 1);
      bodies[0].classList.replace("word-toshba-body", "word-toshba-video");
      const embed = video("1gUox4ZaXuI").querySelector("iframe").parentElement;
      bodies[0].append(doc.importNode(embed, true));
      changed = true;
    }
    if (changed) {
      const html = doc.body.innerHTML;
      doc.querySelector('[data-word-review="lechatchila-definition"]')?.remove();
      assert.equal(clean(doc.body.innerHTML), clean(page.contentHtml), "Preserve all existing page text");
      contentUpdates.push({ ...page, contentHtml: html });
    }
  }

  const source = JSON.parse(fs.readFileSync(`output/qa/live/berakhot-moe-marker-separated-2026-09-02/live/lesson-${n}-migrated.json`, "utf8"));
  const hasTables = source.pages.some(p => p.questions.some(q => /<table\b/iu.test(q.raw?.responseTemplateHtml ?? "")));
  const tableByName = new Map();
  if (hasTables) {
    const rendered = buildModuleArtifactsFromParsedLesson(source, { designProfile: "toshba", contentPlacementMode: "questionAdjacent" });
    const xml = new JSDOM(rendered.moduleXml, { contentType: "text/xml" }).window.document;
    for (const q of xml.querySelectorAll('question[type="essayautograde"]')) {
      const template = q.querySelector("responsetemplate text")?.textContent ?? "";
      if (/<table\b/iu.test(template)) tableByName.set(q.querySelector("name text").textContent, template);
    }
  }
  const updates = [];
  for (const meta of questions.questions) {
    const q = read(`question-${meta.questionId}-current.json`);
    const changes = {};
    const set = (name, value) => {
      const field = q.fields.find(f => f.name === name);
      assert.ok(field, `${q.questionId}: missing ${name}`);
      if ((typeof value === "boolean" ? field.checked : field.value) !== value) changes[name] = value;
    };
    if (/^qtype_(multichoice|match|gapfill|ordering|wordselect|ddwtos|truefalse)$/.test(q.questionType)) {
      const hints = q.fields.filter(f => /^hint\[\d+\]\[text\]$/.test(f.name));
      checks.push({ id: q.questionId, kind: "two-tries", ok: hints.filter(f => clean(f.value)).length === 1 });
      const matchingRows = q.fields.filter(f => /^subquestions\[\d+\]\[text\]$/.test(f.name) && clean(f.value));
      const matchingAnswers = q.fields.filter(f => /^subanswers\[\d+\]$/.test(f.name) && f.value.trim());
      if (q.questionType === "qtype_match" && (matchingRows.length < 2 || matchingAnswers.length < 3)) {
        checks.push({ id: q.questionId, kind: "feedback-edit-blocked-by-existing-matching-validation", supported: false });
      } else set("incorrectfeedback[text]", "<p>לא נורא, תצליח יותר בשאלה הבאה.</p>");
    }
    if (q.questionType === "qtype_moemarker") checks.push({ id: q.questionId, kind: "marker-no-retry-fields", supported: false });
    if (q.questionType === "qtype_essayautograde") {
      for (const field of ["enableautograde", "showfeedback", "showcalculation", "showtextstats", "showgradebands", "showtargetphrases", "minwordlimit", "maxwordlimit"]) set(field, "0");
      for (const field of ["correctfeedback[text]", "partiallycorrectfeedback[text]", "incorrectfeedback[text]"]) set(field, "");
      for (const field of ["minwordenabled", "maxwordenabled"]) set(field, false);
      if (tableByName.has(q.questionName)) {
        assert.ok(valueOf(q, "responsetemplate[text]").includes("שורה 1:"), "Do not overwrite a manually edited answer template");
        set("responsetemplate[text]", tableByName.get(q.questionName));
        set("responseformat", "editor");
        tableByName.delete(q.questionName);
      }
    }
    if (n === 2 && q.questionName === "עמוד 3 | שאלה 5 (התאמה)") {
      assert.ok(valueOf(q, "subquestions[0][text]").includes("שירה בירכה"));
      assert.ok(valueOf(q, "subquestions[2][text]").includes("רחל בירכה"));
      set("subquestions[0][text]", valueOf(q, "subquestions[0][text]").replace("שירה בירכה", "שחר בירך"));
      set("subquestions[2][text]", valueOf(q, "subquestions[2][text]").replace("רחל בירכה", "רועי בירך"));
      set("subanswers[0]", "יצא");
      set("subanswers[2]", "יצא");
    }
    if (n === 2 && q.questionName === "עמוד 3 | שאלה 7 (חד ברירה)") {
      const correct = q.fields.filter(f => /^fraction\[\d+\]$/.test(f.name) && Number(f.value) > 0);
      assert.equal(correct.length, 1);
      assert.ok(valueOf(q, `answer[${correct[0].name.match(/\d+/)[0]}][text]`).includes("כי פרי העץ יונק מהאדמה"));
      checks.push({ id: q.questionId, kind: "correct-choice-preserved", ok: true });
    }
    if (Object.keys(changes).length) updates.push({ questionId: q.questionId, questionName: q.questionName, cmid, changes });
  }
  assert.equal(tableByName.size, 0, "Every source table must be mapped to an existing question");
  const settings = read(`lesson-${n}-settings-current.json`);
  checks.push({ cmid, kind: "interactive-behaviour", ok: settings.find(f => f.name === "preferredbehaviour")?.value === "interactive" });
  checks.push({ cmid, kind: "correct-answers-after-submission", ok: settings.find(f => f.name === "rightanswerimmediately")?.checked === true });
  plans.push({ lessonNumber: n, cmid, contentUpdates, updates });
}
assert.ok(checks.every(c => c.ok !== false), "Resolve the failing audit checks before writes");
save("review-plan.json", { plans, checks });
console.log(JSON.stringify(plans.map(p => ({ lesson: p.lessonNumber, contentPages: p.contentUpdates.length, questions: p.updates.length })), null, 2));

const normalizeDraftUrl = value => value.replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//g, "$1{draft}/");
const protectedValues = (formFields, except = []) => formFields.filter(f => !except.includes(f.name)).map(f => ({ name: f.name, value: f.type === "checkbox" || f.type === "radio" ? f.checked : normalizeDraftUrl(f.value) })).sort((a,b) => a.name.localeCompare(b.name));
async function verifyDraftAssets(context, before, after) {
  const collect = entries => entries.flatMap(f => [...f.value.matchAll(/https:\/\/[^\s"'<>]+\/draftfile\.php\/\d+\/user\/draft\/\d+\/[^\s"'<>]+/g)].map(m => m[0]));
  const originals = [...new Set(collect(before))];
  const current = [...new Set(collect(after))];
  for (const url of originals) {
    const next = current.find(u => normalizeDraftUrl(u) === normalizeDraftUrl(url));
    assert.ok(next, "A question attachment disappeared");
    if (next === url) continue;
    assert.equal(new URL(url).origin, new URL(worksheetUrl(1)).origin);
    assert.equal(new URL(next).origin, new URL(url).origin);
    const a = await context.get(url);
    const b = await context.get(next);
    assert.ok(a.ok() && b.ok(), "Cannot verify a question attachment");
    assert.ok(!a.headers()["content-type"]?.includes("text/html") && !b.headers()["content-type"]?.includes("text/html"), "Attachment request returned an HTML page");
    assert.equal(createHash("sha256").update(await a.body()).digest("hex"), createHash("sha256").update(await b.body()).digest("hex"), "Question attachment bytes changed");
  }
}
const assignments = questions => questions.questions.map(q => ({ order: q.order, slot: q.slotId, page: q.pageLabel, name: q.questionName, type: q.questionType }));
const contentOnly = process.argv.includes("--content-only");
const results = process.argv.includes("--resume") && fs.existsSync(path.join(output, "review-apply-progress.json"))
  ? read("review-apply-progress.json")
  : contentOnly && fs.existsSync(path.join(output, "review-apply-verified.json"))
    ? read("review-apply-verified.json").results.filter(r => r.questionId) : [];
if (apply) {
  const context = await contextForMoodle();
  try {
    for (const plan of plans) {
      const initialQuestions = await post("moodle-worksheet-questions", { worksheetUrl: worksheetUrl(plan.cmid) });
      for (const update of contentOnly ? [] : plan.updates) {
        if (results.some(r => r.questionId === update.questionId && r.protectedFieldsPreserved)) continue;
        const matches = initialQuestions.questions.filter(q => q.questionName === update.questionName);
        assert.equal(matches.length, 1);
        const form = await readForm(context, editQuestionUrl(plan.cmid, matches[0].questionId));
        const before = fields(form);
        const original = read(`question-${update.questionId}-current.json`);
        const names = Object.keys(update.changes);
        assert.deepEqual(protectedValues(before, names), protectedValues(original.fields, names), `Question ${update.questionId} changed since audit`);
        await verifyDraftAssets(context, original.fields, before);
        for (const [name, expected] of Object.entries(update.changes)) {
          const field = before.find(f => f.name === name);
          const baseline = original.fields.find(f => f.name === name);
          const actual = typeof expected === "boolean" ? field.checked : field.value;
          assert.ok(actual === expected || actual === (typeof expected === "boolean" ? baseline.checked : baseline.value), `Concurrent edit to ${name}`);
        }
        if (names.every(name => { const f = before.find(f => f.name === name); return (typeof update.changes[name] === "boolean" ? f.checked : f.value) === update.changes[name]; })) {
          results.push({ cmid: plan.cmid, questionId: update.questionId, currentQuestionId: matches[0].questionId, fields: names, protectedFieldsPreserved: true, alreadyApplied: true });
          save(`question-${update.questionId}-after-edit.json`, before);
          continue;
        }
        if (!fs.existsSync(path.join(output, `question-${update.questionId}-before-edit.json`))) save(`question-${update.questionId}-before-edit.json`, before);
        for (const [name, value] of Object.entries(update.changes)) {
          const control = [...form.elements].find(e => e.name === name && e.type !== "hidden");
          assert.ok(control, `Missing control ${name}`);
          if (typeof value === "boolean") control.checked = value;
          else control.value = value;
        }
        const response = await context.post(form.action, { data: serialize(form).toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 120_000 });
        if (!response.ok()) throw new Error(`Question update HTTP ${response.status()}`);
        const responseDoc = new JSDOM(await response.text(), { url: response.url() }).window.document;
        if (responseDoc.querySelector("textarea[name='questiontext[text]']")) {
          save(`question-${update.questionId}-submission-errors.json`, {
            url: new URL(response.url()).pathname,
            messages: [...responseDoc.querySelectorAll("[id^='id_error_'],[role='alert'],.alert,.error,.invalid-feedback")].map(e => ({ id: e.id, text: e.textContent.trim(), html: e.innerHTML.slice(0,900) })),
            text: responseDoc.querySelector("#region-main")?.textContent.replace(/\s+/g," ").slice(-9000),
          });
        }
        const validation = [...responseDoc.querySelectorAll(".invalid-feedback,.error")].find(e => e.textContent.trim());
        if (validation) throw new Error(`Question ${update.questionId} validation: ${validation.textContent.trim().slice(0,200)}`);
        // Moodle creates a new question version; verify the version now used by this worksheet.
        const currentQuestions = await post("moodle-worksheet-questions", { worksheetUrl: worksheetUrl(plan.cmid) });
        const current = currentQuestions.questions.filter(q => q.questionName === update.questionName);
        assert.equal(current.length, 1);
        assert.equal(current[0].slotId, matches[0].slotId);
        const afterForm = await readForm(context, editQuestionUrl(plan.cmid, current[0].questionId));
        const after = fields(afterForm);
        for (const [name, expected] of Object.entries(update.changes)) {
          const f = after.find(f => f.name === name);
          assert.equal(typeof expected === "boolean" ? f?.checked : f?.value, expected, `${update.questionId}: ${name} readback`);
        }
        assert.deepEqual(protectedValues(after, names), protectedValues(before, names), `${update.questionId}: unrelated fields changed`);
        await verifyDraftAssets(context, before, after);
        save(`question-${update.questionId}-after-edit.json`, after);
        results.push({ cmid: plan.cmid, questionId: update.questionId, currentQuestionId: current[0].questionId, fields: names, protectedFieldsPreserved: true });
        save("review-apply-progress.json", results);
        console.log(`lesson ${plan.lessonNumber}: updated question ${update.questionId}`);
      }
      if (plan.contentUpdates.length) {
        const current = await post("moodle-worksheet-content-pages", { worksheetUrl: worksheetUrl(plan.cmid) });
        const original = read(`lesson-${plan.lessonNumber}-content-current.json`);
        const pending = plan.contentUpdates.filter(p => current.contentPages.find(c => c.contentId === p.contentId)?.contentHtml !== p.contentHtml);
        for (const p of pending) assert.equal(current.contentPages.find(c => c.contentId === p.contentId)?.contentHtml, original.contentPages.find(c => c.contentId === p.contentId).contentHtml);
        if (pending.length) await post("moodle-worksheet-content-pages/update-batch", { worksheetUrl: worksheetUrl(plan.cmid), contentPages: pending.map(p => ({ contentId: p.contentId, contentName: p.contentName, contentHtml: p.contentHtml, contentType: p.contentType })) });
      }
      const afterContent = await post("moodle-worksheet-content-pages", { worksheetUrl: worksheetUrl(plan.cmid) });
      const beforeContent = read(`lesson-${plan.lessonNumber}-content-current.json`);
      assert.equal(afterContent.contentCount, beforeContent.contentCount);
      for (const page of beforeContent.contentPages) {
        const expected = plan.contentUpdates.find(p => p.contentId === page.contentId) ?? page;
        const actual = afterContent.contentPages.find(p => p.contentId === page.contentId);
        assert.ok(actual, `Content ID ${page.contentId} disappeared`);
        assert.equal(actual.contentHtml, expected.contentHtml);
        assert.equal(actual.contentName, page.contentName);
      }
      const afterQuestions = await post("moodle-worksheet-questions", { worksheetUrl: worksheetUrl(plan.cmid) });
      assert.deepEqual(assignments(afterQuestions), assignments(read(`lesson-${plan.lessonNumber}-questions-current.json`)));
      save(`lesson-${plan.lessonNumber}-questions-verified.json`, afterQuestions);
      save(`lesson-${plan.lessonNumber}-content-verified.json`, afterContent);
      const previousResult = results.findIndex(r => r.cmid === plan.cmid && r.assignmentsPreserved);
      if (previousResult >= 0) results.splice(previousResult, 1);
      results.push({ cmid: plan.cmid, contentPagesChanged: plan.contentUpdates.length, assignmentsPreserved: true, questions: afterQuestions.questionCount, contentPages: afterContent.contentCount, assignmentHash: hash(assignments(afterQuestions)) });
      save("review-apply-progress.json", results);
    }
  } finally { await context.dispose(); }
  save("review-apply-verified.json", { results, checks });
}

if (process.argv.includes("--report")) {
  const verified = read("review-apply-verified.json");
  const worksheets = verified.results.filter(r => r.assignmentsPreserved);
  assert.equal(worksheets.length, 6);
  const questionEdits = verified.results.filter(r => r.questionId);
  const tableEdits = questionEdits.filter(r => r.fields.includes("responsetemplate[text]"));
  const blocked = verified.checks.filter(c => c.kind === "feedback-edit-blocked-by-existing-matching-validation");
  const lines = [
    "# ברכות: תיקונים ובדיקות, 10.09.2026", "",
    "קורס 16845. העדכון בוצע בטפסים הקיימים, ללא ייבוא מחדש של דפי העבודה.", "",
    "## בוצע בקורס", "",
    "- שיעור 1: תמונת הנער הוחלפה בסרטון YaJoE4iE2Go.",
    "- שיעור 2: סרטון הפתיחה וההפניה החוזרת באסיף עודכנו ל-d51UIYGaxzw.",
    "- שיעור 4: נוסף הסרטון 1gUox4ZaXuI לעמוד הראשון, לצד ההנחיה הקיימת.",
    `- ${tableEdits.length} תבניות תשובה הוחזרו לטבלאות אמיתיות במצב עורך עשיר. תאי המילוי ריקים; כותרות ונתונים שהכותב סיפק נשמרו.`,
    "- שיעור 2, שאלה 5: שחר, נועם ורועי, כולם בלשון זכר; התשובות הן יצא / לא יצא.",
    "- נוסף הסבר מודגש למושג לכתחילה בתיבת המושגים, לצד בדיעבד.",
    `- הודעת התשובה השגויה עודכנה ב-${questionEdits.filter(r => r.fields.includes("incorrectfeedback[text]")).length} שאלות בהתאם לתגובת העורכת במצגת.`, "",
    "## אומת ונשמר", "",
    `- ${worksheets.reduce((sum,r) => sum + r.questions, 0)} פריטי שאלות ו-${worksheets.reduce((sum,r) => sum + r.contentPages, 0)} דפי תוכן: מספרם, סדרם ושיוכי העמודים נשארו ללא שינוי.`,
    "- בשאלה 7 רק האפשרות המתחילה 'כי פרי העץ יונק מהאדמה' נכונה. המסיחים לא הוחלפו, בהתאם להחלטה בתגובות.",
    "- קטע הרב מלמד קיים ונשמר.",
    "- כל 59 השאלות הפתוחות: בדיקה אוטומטית, משוב אוטומטי וספירת מילים כבויים. הסקרים נשארו פעילויות נפרדות, ללא תשובה נכונה.",
    "- 57 שאלות סגורות רגילות: רמז אחד, התנהגות אינטראקטיבית וללא איפוס שאלות. התשובה הנכונה זמינה בסקירה אחרי הגשת דף העבודה.",
    "- הניווט בדפי העבודה חופשי. לא שונו מגבלות הניסיונות הכוללות של דף העבודה.",
    "- שדות שלא נועדו לשינוי הושוו לפני ואחרי; תמונות בשאלות נבדקו גם באמצעות השוואת תוכן הקבצים כאשר כתובות הטיוטה התחלפו.", "",
    "## נותר לבדיקה", "",
    "ארבע שאלות התאמה מכילות פחות זוגות/אפשרויות מהמינימום שטופס העריכה של Moodle דורש. הודעת המשוב הישנה הושארה בהן. לא נוספו מסיחים ולא הוחלף סוג השאלה רק כדי לאפשר שמירה:", "",
    ...blocked.map(c => { const q = read(`question-${c.id}-current.json`); return `- שיעור ${q.lessonNumber}, ${q.questionName}: ${editQuestionUrl(q.cmid,c.id)}`; }), "",
    "בשאלות אלו נדרשת גם בדיקת מבנה האפשרויות: בחלק משאלות נכון/לא נכון שנשמרו כהתאמה יש רק סוג תשובה אחד. יש להחליט על תיקון המבנה לפני שמירה מחדש.",
    "ל-8 שאלות MOE Marker אין בטופס את שדות הרמזים/ניסיונות המענה של שאלות סגורות רגילות. לא שונתה התנהגות הרכיב ולא נטען שאומתה בו הגבלת שני ניסיונות.",
    "הבדיקה החזותית בתצוגת Moodle בדפדפן לא הושלמה: הדפדפן ממתין להתחברות. קריאה חוזרת דרך החיבור המאומת של האוטומציה בוצעה.", "",
    "## קוד ובדיקות", "",
    "- האוטומציה משמרת טבלאות בתבנית התשובה ומייצאת responseformat=editor במקום טקסט שטוח; התצוגה המקדימה מציגה HTML של טבלה.",
    "- נוסף כיסוי לתאים ריקים, כותרות, איחוד תאים, הפרדת תשובת המורה וסינון סקריפטים.",
    "- npm test עבר, כולל build, בדיקות החוזים ו-134/134 מקרי קצה.",
    "- קוד האוטומציה תוקן מקומית בלבד. לא בוצעה פריסה לפרודקשן ולא שונו מסמכי המקור ב-Drive.",
    "- Moodle יצר גרסאות חדשות לשאלות שנערכו. לצפייה בעדכונים יש לפתוח תצוגה מקדימה חדשה; ניסיון קיים עשוי לשמור גרסה קודמת.", "",
    "## ראיות", "",
    "- review-source.json: המצגת והתגובות שנקראו.",
    "- review-plan.json: רשימת השינויים המתוכננים והחריגים.",
    "- review-apply-verified.json: תוצאות הקריאה החוזרת ושמירת השיוכים.",
    "- question-*-current/before-edit/after-edit.json: גיבויים והשוואות שדות ללא פרטי התחברות.",
    "- lesson-*-content-verified.json: תוכן דפי העבודה אחרי השינוי.",
    "",
  ];
  fs.writeFileSync(path.join(output, "REPORT_HE.md"), lines.join("\n"), "utf8");
  console.log(`Report: ${path.join(output, "REPORT_HE.md")}`);
}
