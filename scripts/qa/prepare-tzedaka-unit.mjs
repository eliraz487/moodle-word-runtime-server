import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { parseLessonDocx } from "../../src/word-lesson/parseLessonDocx.ts";

const root = process.env.WORD_TRANSFER_OUTPUT_DIR;
const api = process.env.QA_BASE_API;
if (!root || !api) throw new Error("WORD_TRANSFER_OUTPUT_DIR and QA_BASE_API are required");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "inspection-summary.json"), "utf8"));
const output = path.join(root, "prepared");
fs.mkdirSync(output, { recursive: true });
const write = (name, data) => fs.writeFileSync(path.join(output, name), typeof data === "string" ? data : JSON.stringify(data, null, 2));
const escape = s => String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const html = text => text.split("\n").map(t => `<p>${escape(t)}</p>`).join("");
const setText = (q, text) => { q.questionText = text; q.raw.promptHtml = html(text); };
const makeQuestion = (text, type = "שאלה פתוחה", parsed = {}) => ({ questionNumber: 1, questionType: type, questionText: text, sourceLink: null, parsed, raw: { tableIndex: -1, rowIndex: -1, cellsText: [], promptHtml: html(text) } });
const block = (text, presentation = "pageBody") => ({ kind: "body", presentation, text, formattedHtml: html(text), mergeBehavior: "separate" });
const summary = [];
for (const entry of manifest) {
  const lesson = await parseLessonDocx(fs.readFileSync(path.join(root, `${entry.fileId}.docx`)));
  const source = JSON.parse(fs.readFileSync(path.join(root, `${entry.fileId}.source.json`), "utf8"));
  const sourceText = (a, b = a) => source.filter(p => p.index >= a && p.index <= b).map(p => p.text).filter(Boolean).join("\n");
  const page = n => lesson.pages.find(p => p.pageNumber === n);
  const question = (p, number, expectedType) => {
    const q = page(p).questions.find(q => q.questionNumber === number);
    assert.equal(q?.questionType, expectedType, `lesson ${lesson.meta.lessonNumber} page ${p} question ${number}`);
    return q;
  };
  const changes = [];
  const notes = [];
  const number = Number(lesson.meta.lessonNumber);
  if (number === 1) {
    const ranking = question(1, 3, "סידור פריטים");
    ranking.raw.responseTemplateHtml = `<table border="1"><thead><tr><th>המצווה</th><th>דירוג אישי (1–7)</th></tr></thead><tbody>${ranking.parsed.items.map(item => `<tr><td>${escape(item)}</td><td><br></td></tr>`).join("")}</tbody></table>`;
    ranking.questionType = "שאלה פתוחה";
    ranking.parsed = {};
    changes.push("הדירוג האישי נשמר כטבלת מענה לבדיקה ידנית, ולא כסדר נכון שהומצא לפי סדר הרשימה.");
    for (const [p, n] of [[3, 1], [4, 6]]) {
      const q = question(p, n, "סימון מילים");
      q.questionType = "MOE Marker";
      q.parsed = {};
    }
    notes.push("בשאלת סימון אמירת הרמבם אין סימון תשובה במקור; נשמרה משימת סימון חופשי ולא מפתח תשובות שגוי המבוסס על שם המקור.");
    assert.equal(page(5).questions.length, 0);
    const blocks = page(5).contentBlocks;
    const firstCase = blocks.findIndex(b => /^מקרה 1/u.test(b.text));
    assert.ok(firstCase > 0);
    const shared = blocks.slice(0, firstCase).filter(b => b.text !== "שאלות פתוחות");
    page(5).contentBlocks = shared;
    const groups = [];
    for (const b of blocks.slice(firstCase)) {
      if (/^מקרה [123]/u.test(b.text)) groups.push([]);
      assert.ok(groups.length);
      groups.at(-1).push(b.text);
    }
    assert.equal(groups.length, 3);
    page(5).questions = groups.map(g => makeQuestion(g.join("\n")));
    changes.push("שלושת מקרי הסיכום הופרדו לשלוש שאלות שלמות, כל מקרה עם כל סעיפיו.");
  } else if (number === 2) {
    lesson.meta.lessonName = "צדקה וגמילות חסדים";
    const select = question(3, 2, "סימון מילים");
    select.questionType = "MOE Marker";
    select.parsed = {};
    const mc = question(3, 1, "רב ברירה");
    assert.deepEqual(mc.parsed.correctOptionIndexes, []);
    assert.match(mc.parsed.options[2], /דמיון מילולי/u);
    mc.parsed.correctOptionIndexes = [2];
    notes.push("מפתח שאלה על גזרה שווה אינו מסומן במקור. אפשרות 3 נקבעה על סמך ההסבר הצמוד; מומלץ אישור פדגוגי.");
    const tf = question(5, 4, "נכון או לא נכון");
    assert.equal(tf.parsed.pairs.length, 1);
    setText(tf, "קבעו אם ההיגד נכון או לא נכון.");
    const forum = question(5, 5, "לוח פתקים");
    assert.match(forum.questionText, /בפורום/u);
    forum.questionType = "פורום";
    forum.parsed = { activityKind: "forum" };
    changes.push("הלוח המבקש במפורש תשובה בפורום הוגדר כפורום; ההיגד נכון/לא נכון נשמר עם המענה המסומן.");
  } else if (number === 3) {
    lesson.meta.lessonName = "מי יטול ומי לא יטול צדקה";
    const survey = question(1, 2, "סקר");
    assert.equal(survey.parsed.options.length, 4);
    const surveys = survey.parsed.options.map(text => makeQuestion(
      `${survey.questionText}\n${text.replace(/\s*כן\s*\/\s*לא\s*$/u, "")}`,
      "סקר", { activityKind: "survey", options: ["כן", "לא"], correctOptionIndexes: [] },
    ));
    page(1).questions.splice(1, 1, ...surveys);
    const matching = question(3, 3, "התאמה");
    assert.deepEqual(matching.parsed.pairs[0], { right: "סוג האנשים", left: "חלק במשנה" });
    matching.parsed.pairs.shift();
    const select = question(5, 3, "סימון מילים");
    select.questionType = "MOE Marker";
    select.parsed = {};
    setText(select, select.questionText.replace(/\s*\(הדגשתי בקטע את התשובה\)\./u, ""));
    delete select.raw.paragraphs;
    notes.push("במקור נכתב שהתשובה בדברי הרב קוק מודגשת, אך לא נמצא סימון שלה. השאלה נשמרה כסימון חופשי לבדיקה ידנית.");
    const poverty = question(7, 1, "התאמה");
    setText(poverty, "בחרו לגבי כל שיטה מה השם המתאים לה");
    poverty.sourceLink = null;
    assert.equal(poverty.parsed.pairs.length, 2);
    poverty.parsed.pairs[0].left = source[220].highlights.filter(r => r.highlight === "yellow").map(r => r.text).join("").trim();
    poverty.parsed.pairs[1].left = source[222].highlights.filter(r => r.highlight === "yellow").map(r => r.text).join("").trim();
    assert.equal(poverty.parsed.pairs[0].left, "גישת העוני המוחלט");
    assert.equal(poverty.parsed.pairs[1].left, "גישת העוני היחסי");
    const intro = sourceText(216).split("הוראה למתכנת:")[0];
    const video = page(7).contentBlocks.find(b => b.presentation === "video");
    assert.ok(video);
    const url = video.text.match(/https:\/\/\S+/u)?.[0];
    assert.ok(url);
    video.text = `${intro}\n${url}&end=148`;
    delete video.formattedHtml;
    const finalMatch = question(8, 1, "התאמה");
    const lines = finalMatch.questionText.split("\n");
    finalMatch.parsed.pairs = lines.slice(1).map(text => {
      const m = text.match(/^(.*?)\s+(לא רשאי|רשאי)\s*$/u);
      assert.ok(m);
      return { right: m[1], left: m[2] };
    });
    assert.equal(finalMatch.parsed.pairs.length, 3);
    setText(finalMatch, lines[0]);
    changes.push("הסקר פוצל לארבע בחירות כן/לא, אחת לכל היגד; כותרת טבלת התאמה הוצאה מהתשובות; הזוגות שוחזרו מהסימון במקור.");
    changes.push("הסרטון והפתיח הוחזרו לעמוד התוכן; הנחיית ההפקה הוסרה מתצוגת תלמיד ונקבע סיום ב-2:28.");
  } else if (number === 4) {
    const opening = question(1, 1, "שאלה פתוחה");
    setText(opening, "בטיול איציק גילה שלא הביא מספיק אוכל, וליוסי יש אוכל. מה לדעתכם יוסי צריך לעשות? האם הוא צריך לחלוק את האוכל שלו עם איציק או לא? האם יש ליוסי אחריות על כך שאיציק לא הביא מספיק אוכל לטיול? כתבו את עמדתכם. התחילו במילים: אני חושב ש…");

    const benefitCases = question(5, 1, "נכון או לא נכון");
    setText(benefitCases, "קבעו לגבי כל מקרה אם מתקיים בו העיקרון 'זה נהנה וזה אינו חסר'.");
    benefitCases.parsed.pairs = [
      { right: "אדם חונה בחניה פרטית של שכן שנמצא בחופשה ארוכה בחו\"ל, כשהחניה עומדת ריקה בלאו הכי.", left: "נכון" },
      { right: "אדם נכנס לגור בדירה שעומדת למכירה או להשכרה מיידית, ובכך מונע מבעל הבית להראות אותה ללקוחות ולהרוויח כסף.", left: "לא נכון" },
      { right: "אדם גולש ברשת ה-Wi-Fi של שכנו, בחבילה ללא הגבלה, בזמן שהשכן כלל אינו משתמש במחשב.", left: "נכון" },
      { right: "אדם נכנס לגור בבית נטוש שאינו עומד למכירה או להשכרה, מבלי לפגוע במבנה.", left: "נכון" },
    ];

    const lossCase = question(5, 3, "נכון או לא נכון");
    setText(lossCase, "קבעו אם ההיגד נכון או לא נכון.");
    lossCase.parsed.pairs = [{
      right: "על פי הרע\"ב, אדם שאינו נותן חפץ או ממון לחברו מפני שהוא מפסיד מכך נחשב כבעל 'מידת סדום'.",
      left: "לא נכון",
    }];

    const gatherPage = page(9);
    gatherPage.contentBlocks = [
      gatherPage.contentBlocks[0],
      block("חזרו למקרה הפתיחה ולארבע המידות שלמדנו במשנה, ובצעו את משימות הסיכום.", "pageBody"),
    ].filter(Boolean);
    const memoryGame = makeQuestion(
      "התאימו בין הציטוט מן המשנה לבין ההתנהגות שמשקפת אותו.",
      "התאמה",
      { pairs: [
        { right: "שלי שלי ושלך שלך (בינונית או מידת סדום)", left: "אדם שמסרב להשאיל לשכן כף סוכר כי 'לכל אחד יש את המטבח שלו', אך גם לעולם לא יבקש דבר מהשכן." },
        { right: "שלי שלך ושלך שלי (עם הארץ)", left: "חברים שמתנהלים ללא גבולות: 'מה זה משנה של מי המעיל? היום אני לובש את שלך ומחר אתה את שלי'." },
        { right: "שלי שלך ושלך שלך (חסיד)", left: "אדם שרואה חבר שזקוק למחשב ללימודים, ונותן לו את המחשב האישי שלו במתנה או לשימוש ממושך, מבלי לבקש דבר בתמורה ומבלי לגעת ברכושו של החבר." },
        { right: "שלי שלי ושלך שלי (רשע)", left: "אדם שמזמין חברים לפיצה, אוכל מהמגש שכולם שילמו עליו, אבל כשמגיע תורו לכבד אחרים הוא מחביא את האוכל שלו וטוען שזה 'פרטי'." },
      ] },
    );
    gatherPage.questions.unshift(memoryGame);
    setText(gatherPage.questions[1], gatherPage.questions[1].questionText.replace("צפו שוב בסרטון הפתיחה", "חזרו למקרה הפתיחה"));
    changes.push("ארבעת מקרי 'זה נהנה וזה אינו חסר' ושאלת רע\"ב שוחזרו כשאלות נכון/לא נכון עם מפתח מלא.");
    changes.push("משחק הזיכרון בעמוד האסיף הומר להתאמה מלאה; מצייני סרטון חסר הוסרו והפתיח נוסח כמקרה קריא ועצמאי.");
  } else if (number === 5) {
    lesson.meta.lessonName = "איסור אונאת דברים";
    const victimMatching = question(3, 2, "התאמה");
    assert.deepEqual(victimMatching.parsed.pairs[0], { right: "האמירה", left: "האיש הנפגע" });
    victimMatching.parsed.pairs.shift();

    const classification = question(5, 3, "התאמה");
    classification.parsed.pairs = [
      { right: "נאמר בו 'ויראת מא-להיך'", left: "אונאת דברים" },
      { right: "בגופו", left: "אונאת דברים" },
      { right: "לא ניתן להישבון", left: "אונאת דברים" },
      { right: "לא נאמר בו 'ויראת מא-להיך'", left: "אונאת ממון" },
      { right: "בממונו", left: "אונאת ממון" },
      { right: "ניתן להישבון", left: "אונאת ממון" },
    ];
    changes.push("כותרת טבלת ההתאמה הוצאה מהאפשרויות ומיון אונאת דברים/ממון שוחזר לשישה זוגות מלאים.");
  } else if (number === 6) {
    lesson.meta.lessonName = "אונאה במסחר וגניבת דעת";
    const survey = question(1, 2, "סקר");
    assert.equal(survey.parsed.options.length, 5);
    const surveys = survey.parsed.options.map(text => makeQuestion(
      `${survey.questionText}\n${text.replace(/\s*כן\s*\/\s*לא\.?\s*$/u, "")}`,
      "סקר",
      { activityKind: "survey", options: ["כן", "לא"], correctOptionIndexes: [] },
    ));
    page(1).questions.splice(1, 1, ...surveys);

    const select = question(2, 1, "סימון מילים");
    select.questionType = "MOE Marker";
    select.parsed = {};

    const imageMatching = question(4, 6, "התאמה");
    setText(imageMatching, "לפניכם שתי תמונות, תמונה 1 ולאחריה תמונה 2. התאימו לכל תמונה את המקרה שהיא מתארת.");
    imageMatching.parsed.pairs = [
      { right: "תמונה 1", left: "לבור את הגריסין" },
      { right: "תמונה 2", left: "לבור מעל פי מגורה" },
    ];

    const rambamMatching = question(6, 3, "התאמה");
    assert.deepEqual(rambamMatching.parsed.pairs[0], { right: "הציטוט מדברי הרמב\"ם", left: "מדוע זו גניבת דעת?" });
    rambamMatching.parsed.pairs.shift();
    changes.push("סקר הפתיחה פוצל לחמש בחירות כן/לא; שאלת הסימון הוגדרה כ-MOE Marker.");
    changes.push("התאמת התמונות שוחזרה לפי סדר התמונות במקור, וכותרת טבלת התאמת הרמב\"ם הוצאה מהאפשרויות.");
  } else throw new Error("Unexpected lesson");

  if ([2, 3, 4].includes(number)) {
    notes.push("סרטון הפתיחה אינו מצורף למסמך; התסריט נשמר זמנית כקטע קריאה, ללא המצאת סרטון.");
    page(1).contentBlocks = page(1).contentBlocks.filter(b => !/^(?:אינו קיים בינתיים|לינק לא מצורף)$/u.test(b.text));
    for (const b of page(1).contentBlocks) if (b.presentation === "video") {
      b.presentation = "pageBody";
      if (b.text === "צפו בסרטון הבא וענו על השאלות.") {
        b.text = number === 4
          ? "קראו את מקרה הפתיחה וענו על השאלות."
          : "קראו את השיחה הבאה וענו על השאלות.";
        b.formattedHtml = html(b.text);
      }
    }
    for (const p of lesson.pages) for (const q of p.questions) {
      if (number === 3 && p.pageNumber === 7) continue;
      if (/ס[יר]*טון|סרטון/u.test(q.questionText ?? "")) {
        const replacements = number === 4
          ? ["ממקרה הפתיחה", "במקרה", "המקרה", "מקרה שקראנו"]
          : ["משיחת הפתיחה", "בשיחה", "השיחה", "שיחה שקראנו"];
        setText(q, q.questionText.replace(/מסרטון הפתיחה/gu, replacements[0]).replace(/בסירטון|בסרטון/gu, replacements[1]).replace(/הסירטון|הסרטון/gu, replacements[2]).replace(/סירטון שראינו/gu, replacements[3]));
      }
    }
    for (const b of lesson.pages.flatMap(p => p.contentBlocks)) if (b.text.includes("האימא בסרטון")) {
      b.text = b.text.replace("האימא בסרטון", "האימא בשיחת הפתיחה");
      b.formattedHtml = html(b.text);
    }
  }
  for (const p of lesson.pages) {
    p.questions.forEach((q, index) => {
      q.questionNumber = index + 1;
      if (q.questionType === "צירוף קובץ" && /הקליטו/u.test(q.questionText ?? "")) q.questionType = "הקלטה";
      if ((q.parsed.correctOptionIndexes?.length ?? 0) > 1 && !q.questionText.includes("סמנו את כל התשובות הנכונות")) setText(q, `${q.questionText}\nסמנו את כל התשובות הנכונות.`);
      assert.ok(q.questionText?.trim());
      if (/התאמה|נכון או לא נכון/u.test(q.questionType)) assert.ok(q.parsed.pairs?.length, "Missing matching answers");
      if (/רב ברירה/u.test(q.questionType)) assert.ok(q.parsed.correctOptionIndexes?.length, "Missing MC answers");
      if (/השלמה/u.test(q.questionType)) assert.ok(q.parsed.missingWords?.length, "Missing gapfill answers");
      if (/השלמה/u.test(q.questionType)) {
        // Use exact author-highlighted occurrences, not every occurrence of the same word.
        const answers = [];
        let markedCount = 0;
        const markedHtml = (q.raw.paragraphs ?? []).map(paragraph => {
          const chunks = [];
          for (const run of paragraph.runs) {
            const marked = Boolean(run.style.highlight && !/^(none|auto|white)$/iu.test(run.style.highlight)) || /^(cccccc|d9d9d9)$/iu.test(run.style.shading ?? "");
            if (chunks.at(-1)?.marked === marked) chunks.at(-1).text += run.text;
            else chunks.push({ text: run.text, marked });
          }
          return `<p>${chunks.map(chunk => {
            if (!chunk.marked || !chunk.text.trim()) return escape(chunk.text);
            const answer = chunk.text.trim();
            if (!answers.includes(answer)) answers.push(answer);
            markedCount += 1;
            return `${escape(chunk.text.match(/^\s*/u)[0])}[[${answers.indexOf(answer) + 1}]]${escape(chunk.text.match(/\s*$/u)[0])}`;
          }).join("")}</p>`;
        }).join("");
        assert.ok(markedCount > 0, "Missing source-highlighted gap occurrences");
        q.raw.promptHtml = markedHtml;
        q.parsed.missingWords = answers;
      }
    });
  }
  write(`lesson-${number}.parsed.json`, lesson);
  const response = await fetch(`${api}/render/parsed-lesson`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ parsedLesson: lesson, category: `${lesson.meta.unitName}/${number}`, designProfile: "toshba", resolveRemoteUrls: false, splitOptions: { includeAreaOne: true, pageStartIndex: 1 } }), signal: AbortSignal.timeout(180000) });
  const rendered = await response.json();
  assert.ok(response.ok, JSON.stringify(rendered));
  write(`lesson-${number}.render.json`, rendered);
  write(`lesson-${number}.module.xml`, rendered.moduleXml);
  const doc = new JSDOM(rendered.moduleXml, { contentType: "text/xml" }).window.document;
  const qs = [...doc.querySelectorAll("question")].filter(q => q.getAttribute("type") !== "category");
  const split = new JSDOM(rendered.splitXml, { contentType: "text/xml" }).window.document;
  const contentPages = [...split.querySelectorAll("page")].map(p => ({pageNumber: Number(p.getAttribute("pageNumber")), contentName: `עמוד ${p.getAttribute("pageNumber")}`, contentHtml: [...p.querySelectorAll("item html")].map(n => n.textContent).join("\n")})).filter(p => p.contentHtml.trim());
  write(`lesson-${number}.content.json`, contentPages);
  const names = qs.map(q => ({ name: q.querySelector("name > text")?.textContent, type: q.getAttribute("type"), text: new JSDOM(q.querySelector("questiontext > text")?.textContent ?? "").window.document.body.textContent }));
  write(`lesson-${number}.questions.json`, names);
  for (const p of rendered.previewPages ?? []) write(`lesson-${number}-preview-${p.pageNumber}.html`, p.html ?? p.contentHtml ?? "");
  summary.push({ lessonNumber: number, name: `${number}. ${lesson.meta.lessonName}`, sourceId: entry.fileId, sourcePages: lesson.pages.length, parsedQuestions: lesson.pages.reduce((n,p) => n+p.questions.length,0), renderedQuestions: qs.length, previewPages: rendered.previewPages?.length, contentPages: contentPages.length, types: Object.fromEntries([...new Set(names.map(q=>q.type))].map(t=>[t,names.filter(q=>q.type===t).length])), changes, notes });
  write("preparation-report.json", summary);
  console.log(JSON.stringify(summary.at(-1)));
}
