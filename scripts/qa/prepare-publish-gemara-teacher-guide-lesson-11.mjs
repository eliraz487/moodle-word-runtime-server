import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { request } from "playwright";
import { buildTeacherGuideBookChapters } from "../../src/render/moodle-teacher-guide-book.ts";

const ROOT = path.resolve("output/qa/live/gemara-unit-sections/prepared-lesson-11");
const PREPARED = path.join(ROOT, "prepared");
const LIVE = path.join(ROOT, "teacher-guide-live");
const ORIGIN = "https://artzi.lms.education.gov.il";
const COURSE_ID = "16855";
const SECTION_NUMBER = "4";
const WORKSHEET_CMID = "1855566";
const WORKSHEET_URL = `${ORIGIN}/mod/moeworksheets/view.php?id=${WORKSHEET_CMID}`;
const WORK_TITLE = "יחידה 4 - היזק ראייה";
const BOOK_NAME = `מדריך למורה - ${WORK_TITLE} (ספר)`;
const STORAGE_STATE = process.env.MOODLE_STORAGE_STATE_PATH
  ?? "output/qa/live/moodle-storage-state.json";

const lessonName = "11. השלכת דין אבן גזית במשנה על אמה טרקסין בבית המקדש (חלק א)";
const guideContentHtml = `
  <h2>היקף המדריך</h2>
  <p>המדריך מלווה את שיעורים 11–12 בסוגיית אמה טרקסין. החלוקה לשני שיעורים נועדה לאפשר לימוד מדורג של הסוגיה; שיעור 11 ארוך משיעור 12. אפשר ללמד את השיעורים בנפרד או במסגרת שיעור כפול, בהתאם לאופי הכיתה ולזמן העומד לרשות המורה.</p>

  <h2>א. נושא השיעור</h2>
  <p>השיעור עוסק בעימות ההנדסי־הלכתי בין מידות כותל גזית שנלמדו במשנה, ובייחוד היחס בין רוחב הכותל לגובהו, לבין מבנה אמה טרקסין שהפריד בין הקודש לקודש הקודשים בבית המקדש הראשון. בהמשך מתבררת הסיבה לכך שבבית המקדש השני הוחלף הקיר בפרוכות.</p>

  <h2>ב. תקציר הסוגיה</h2>
  <ul>
    <li>בעקבות זיהוי סוגי הכתלים וחומרי הבנייה במשנה, הגמרא משווה בין מידות כותל גזית במשנה לבין מידות אמה טרקסין.</li>
    <li>תוספת הטפח באמה טרקסין, שרוחבה היה שישה טפחים, אפשרה לבנות את הקיר עד לגובה של שלושים אמה.</li>
    <li>הגמרא מבררת מדוע בבית המקדש השני לא נבנתה אמה טרקסין. בית המקדש השני היה גבוה יותר, ולכן רוחב של אמה לא הספיק ליציבות הכותל.</li>
    <li>אי אפשר היה לבנות קיר נמוך ולהשלים את המחיצה בפרוכת, משום שאין משלבים קיר ופרוכת באותה מחיצה. לכן בבית המקדש השני השתמשו בפרוכות בלבד.</li>
  </ul>

  <h2>ג. מיומנויות נדרשות</h2>
  <ul>
    <li><strong>חשיבה הנדסית־מתמטית:</strong> חישוב היחס בין עובי הכותל לגובהו והמרה בין אמות לטפחים.</li>
    <li><strong>ניתוח מבנה הסוגיה:</strong> זיהוי שרשרת של חמש שאלות בירור, שבה כל תשובה מעוררת את השאלה הבאה.</li>
    <li><strong>פרשנות חז״ל לפסוקים:</strong> הבנת דרשת הפסוק „גדול יהיה כבוד הבית הזה האחרון מן הראשון” והסקת נתונים היסטוריים ואדריכליים.</li>
    <li><strong>הצלבת מקורות:</strong> קישור בין משניות במסכת בבא בתרא ובין מקורות במסכתות מידות ויומא.</li>
  </ul>

  <h2>ד. מושגים מרכזיים</h2>
  <ul>
    <li><strong>אמה טרקסין:</strong> קיר אבני גזית ברוחב אמה שהפריד בבית הראשון בין ההיכל לקודש הקודשים.</li>
    <li><strong>פרוכת:</strong> מסך בד שהפריד בין הקודש לקודש הקודשים במשכן ובבית המקדש השני.</li>
    <li><strong>מעזיבה ותקרה:</strong> קורות התקרה ושכבת הטיט, הסיד והאבנים הקטנות שמעליהן, שסייעו לייצוב הקירות.</li>
  </ul>

  <h2>ה. מונחי דיון</h2>
  <ul>
    <li><strong>למימרא:</strong> פתיחה להצעת מסקנה או דיוק הלכתי מן המקור הקודם.</li>
    <li><strong>מאי טעמא (מ״ט):</strong> שאלה המבקשת את הטעם או הנימוק.</li>
    <li><strong>ומנלן... דכתיב:</strong> שאלת מקור והבאת פסוק כראיה.</li>
    <li><strong>חד אמר... וחד אמר:</strong> מחלוקת שבה לא מצוין במפורש איזה חכם אמר כל פירוש.</li>
    <li><strong>איכא דאמרי / ואמרי לה:</strong> גרסה חלופית של הדיון או של זהות החכמים.</li>
    <li><strong>וניעבדו / וליעביד:</strong> קושיה המציעה פתרון מעשי חלופי.</li>
  </ul>

  <h2>ו. דמויות בסוגיה</h2>
  <ul>
    <li><strong>רב ושמואל:</strong> מאמוראי בבל בדור הראשון ומייסדי ישיבות סורא ונהרדעא.</li>
    <li><strong>רבי יוחנן ורבי אלעזר:</strong> מאמוראי ארץ ישראל וממנהיגי בית המדרש בטבריה.</li>
    <li><strong>אביי:</strong> מאמוראי בבל בדור הרביעי וראש ישיבת פומבדיתא.</li>
    <li><strong>חגי הנביא:</strong> מנביאי ראשית ימי הבית השני, שניבא על בניין הבית וכבודו.</li>
  </ul>

  <h2>ז. דגשים פדגוגיים</h2>
  <ol>
    <li><strong>המחשה חזותית:</strong> מומלץ להיעזר בתסריט הפתיחה ובתרשימים כדי להבהיר את מבנה בית המקדש ואת היחס בין רוחב הכותל לגובהו.</li>
    <li><strong>מבנה השרשרת:</strong> חשוב להראות כיצד כל אחת מחמש התשובות מולידה שאלת בירור נוספת.</li>
    <li><strong>חיבור בין תחומים:</strong> יש להדגיש את החיבור שבין דיני בנייה ממוניים, חשיבה הנדסית ומבנה בית המקדש.</li>
    <li><strong>למידה מדורגת:</strong> סיכומי הביניים נועדו לעצור בין שלבי הסוגיה ולוודא שהתלמידים מבינים את מהלך הדיון.</li>
  </ol>

  <h2>ח. חומרי עזר</h2>
  <ul>
    <li>דף הגמרא: בבא בתרא ג ע״א–ג ע״ב, המשולב בכל עמוד בדף העבודה.</li>
    <li>תרשים מבנה הסוגיה וחלוקתה לחמש שאלות בירור.</li>
    <li>משנה, מסכת מידות, פרק ד משנה ו, להעמקה בשאלת גובה ההיכל.</li>
  </ul>`;

function save(name, value) {
  fs.mkdirSync(PREPARED, { recursive: true });
  fs.writeFileSync(path.join(PREPARED, name), typeof value === "string" ? value : JSON.stringify(value, null, 2));
}

function serializeForm(form, overrides) {
  const params = new URLSearchParams();
  for (const element of form.querySelectorAll("input[name], textarea[name], select[name]")) {
    if (!element.name || element.disabled || ["button", "file", "reset"].includes(element.type)) continue;
    if (["checkbox", "radio"].includes(element.type) && !element.checked) continue;
    if (element.type === "submit" && element.name !== "submitbutton") continue;
    if (element.tagName === "SELECT" && element.multiple) {
      for (const option of element.selectedOptions) params.append(element.name, option.value);
    } else {
      params.append(element.name, element.value);
    }
  }
  for (const [name, value] of Object.entries(overrides)) {
    params.delete(name);
    params.set(name, String(value));
  }
  if (!params.has("submitbutton")) params.set("submitbutton", "שמירת שינויים וחזרה לקורס");
  return params;
}

async function getDocument(context, url) {
  const response = await context.get(url, { timeout: 120_000 });
  assert.ok(response.ok(), `${url}: HTTP ${response.status()}`);
  assert.equal(new URL(response.url()).origin, ORIGIN, "Moodle session expired");
  return { doc: new JSDOM(await response.text(), { url: response.url() }).window.document, url: response.url() };
}

async function submitForm(context, page, form, overrides) {
  const action = new URL(form.getAttribute("action") || page.url, page.url).href;
  const body = serializeForm(form, overrides);
  const response = await context.post(action, {
    data: body.toString(),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    timeout: 120_000,
  });
  assert.ok(response.ok(), `${action}: HTTP ${response.status()}`);
  assert.equal(new URL(response.url()).origin, ORIGIN, "Moodle session expired after submit");
  return { doc: new JSDOM(await response.text(), { url: response.url() }).window.document, url: response.url() };
}

function sectionActivities(documentValue) {
  const section = documentValue.querySelector(`#section-${SECTION_NUMBER}`);
  assert.ok(section, `Section ${SECTION_NUMBER} is missing`);
  return Array.from(section.querySelectorAll("[id^='module-']")).map((node) => {
    const link = node.querySelector("a[href*='/mod/'][href*='view.php?id=']");
    return {
      cmid: node.id.replace("module-", ""),
      name: (node.getAttribute("data-activityname") || node.querySelector(".activityname,.instancename")?.textContent || "").replace(/\s+/gu, " ").trim(),
      type: link?.href.match(/\/mod\/([^/]+)\/view\.php/u)?.[1] ?? null,
      url: link?.href ?? null,
    };
  });
}

function bookChapterRows(documentValue) {
  return Array.from(documentValue.querySelectorAll(".book_toc li"))
    .map((item) => {
      const viewLink = item.querySelector("a[href*='view.php'][href*='chapterid=']");
      const activeTitle = item.querySelector("strong");
      const title = (viewLink?.getAttribute("title") || viewLink?.textContent || activeTitle?.textContent || "")
        .replace(/^\s*\d+\.\s*/u, "")
        .trim();
      const moveUpUrl = Array.from(item.querySelectorAll("a[href]"))
        .find((link) => /^העברת פרק מעלה/u.test(link.getAttribute("title") ?? ""))?.href ?? null;
      const deleteUrl = Array.from(item.querySelectorAll("a[href]"))
        .find((link) => /^מחיקת פרק/u.test(link.getAttribute("title") ?? ""))?.href ?? null;
      const editUrl = Array.from(item.querySelectorAll("a[href]"))
        .find((link) => /\/mod\/book\/edit\.php/u.test(link.href)
          && /^עריכת פרק/u.test(link.getAttribute("title") ?? ""))?.href ?? null;
      return { deleteUrl, editUrl, moveUpUrl, title };
    })
    .filter((row) => row.title);
}

function bookChapterTitles(documentValue) {
  return bookChapterRows(documentValue).map((row) => row.title);
}

const moduleXml = fs.readFileSync(path.join(PREPARED, "lesson-11.module.xml"), "utf8");
const chapters = buildTeacherGuideBookChapters({
  designProfile: "gemara",
  guideContentHtml,
  lessons: [{ lessonName, moduleXml, worksheetUrl: WORKSHEET_URL }],
  workTitle: WORK_TITLE,
});

assert.equal(chapters.length, 2);
assert.equal(chapters[1].questionCount, 22);
assert.ok(chapters.every((chapter) => chapter.contentHtml.includes("#7C3D12")));
assert.ok(chapters.every((chapter) => !/<script\b/iu.test(chapter.contentHtml)));
assert.ok(chapters.every((chapter) => !/(?:בלי שימו לב|למחוק פסיק|צריך לדייק|מסתמא|הערת עריכה)/u.test(chapter.contentHtml)));
assert.doesNotMatch(chapters[1].contentHtml, /לא הוגדרה לשאלה תשובת מורה מפורשת/u);

save("teacher-guide-chapters.json", chapters);
chapters.forEach((chapter, index) => save(
  `teacher-guide-preview-${index + 1}.html`,
  `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${chapter.title}</title></head><body style="margin:0;padding:24px;background:#fff;">${chapter.contentHtml}</body></html>`,
));

if (!process.argv.includes("--publish")) {
  console.log(JSON.stringify({ chapters: chapters.map(({ questionCount, title }) => ({ questionCount, title })), status: "prepared" }, null, 2));
  process.exit(0);
}

fs.mkdirSync(LIVE, { recursive: true });
const context = await request.newContext({ storageState: STORAGE_STATE, timeout: 120_000 });
const ledgerPath = path.join(LIVE, "teacher-guide-ledger.json");
try {
  const courseUrl = `${ORIGIN}/course/view.php?id=${COURSE_ID}&section=${SECTION_NUMBER}`;
  const beforePage = await getDocument(context, courseUrl);
  const before = sectionActivities(beforePage.doc);
  assert.ok(before.some((item) => item.cmid === WORKSHEET_CMID), "Worksheet is missing before teacher-guide creation");
  const priorLedger = fs.existsSync(ledgerPath)
    ? JSON.parse(fs.readFileSync(ledgerPath, "utf8"))
    : null;
  const existingBook = before.find((item) => item.type === "book" && item.name.includes(BOOK_NAME));
  let bookCmid = existingBook?.cmid ?? null;
  const originalBefore = priorLedger?.before ?? before;
  if (existingBook) {
    assert.ok(priorLedger && ["started", "book-created", "verified"].includes(priorLedger.status), "Teacher guide already exists without a resumable ledger");
  } else {
    fs.writeFileSync(ledgerPath, JSON.stringify({ status: "started", before, startedAt: new Date().toISOString() }, null, 2));
    const createUrl = `${ORIGIN}/course/modedit.php?add=book&type&course=${COURSE_ID}&section=${SECTION_NUMBER}&return=0&beforemod=${WORKSHEET_CMID}`;
    const createPage = await getDocument(context, createUrl);
    const bookForm = Array.from(createPage.doc.querySelectorAll("form")).find((form) =>
      form.querySelector("input[name='modulename'][value='book']") && form.querySelector("input[name='name']"),
    );
    assert.ok(bookForm, "Book creation form is missing");
    const createdPage = await submitForm(context, createPage, bookForm, {
      name: BOOK_NAME,
      "introeditor[text]": `<p dir="rtl">מדריך למורה ותשובות עבור ${WORK_TITLE}.</p>`,
      "introeditor[format]": "1",
    });
    bookCmid = new URL(createdPage.url).pathname === "/mod/book/view.php"
      ? new URL(createdPage.url).searchParams.get("id")
      : null;
    if (!bookCmid) {
      const linkedBook = Array.from(createdPage.doc.querySelectorAll("a[href*='/mod/book/view.php?id=']")).find((link) =>
        link.textContent?.includes(BOOK_NAME),
      );
      bookCmid = linkedBook ? new URL(linkedBook.href).searchParams.get("id") : null;
    }
    if (!bookCmid) {
      const courseAfterCreate = await getDocument(context, courseUrl);
      bookCmid = sectionActivities(courseAfterCreate.doc).find((item) =>
        item.type === "book" && item.name.includes(BOOK_NAME),
      )?.cmid ?? null;
    }
  }
  assert.ok(bookCmid, "Created book cmid could not be resolved");
  const bookUrl = `${ORIGIN}/mod/book/view.php?id=${bookCmid}`;
  fs.writeFileSync(ledgerPath, JSON.stringify({ status: "book-created", before: originalBefore, bookCmid, bookUrl }, null, 2));

  const currentBookPage = await getDocument(context, bookUrl);
  let currentRows = bookChapterRows(currentBookPage.doc);
  const seenTitles = new Set();
  for (const row of currentRows) {
    if (!seenTitles.has(row.title)) {
      seenTitles.add(row.title);
      continue;
    }
    assert.ok(row.deleteUrl, `Duplicate chapter ${row.title} cannot be removed`);
    await getDocument(context, row.deleteUrl);
  }
  if (currentRows.length !== seenTitles.size) {
    currentRows = bookChapterRows((await getDocument(context, `${bookUrl}&dedupe=${Date.now()}`)).doc);
  }
  const currentTitles = currentRows.map((row) => row.title);

  const missingChapterIndexes = chapters
    .map((chapter, index) => currentTitles.includes(chapter.title) ? null : index)
    .filter((index) => index !== null);
  let createdChapterCount = 0;
  for (const index of missingChapterIndexes) {
    if (currentTitles.includes(chapters[index].title)) continue;
    const editUrl = new URL("/mod/book/edit.php", ORIGIN);
    editUrl.searchParams.set("cmid", bookCmid);
    if (currentTitles.length + createdChapterCount > 0) editUrl.searchParams.set("pagenum", "2");
    const editPage = await getDocument(context, editUrl.href);
    const chapterForm = Array.from(editPage.doc.querySelectorAll("form")).find((form) =>
      form.querySelector("input[name='title']") && form.querySelector("textarea[name='content_editor[text]']"),
    );
    assert.ok(chapterForm, `Chapter editor ${index + 1} is missing`);
    await submitForm(context, editPage, chapterForm, {
      title: chapters[index].title,
      "content_editor[text]": chapters[index].contentHtml,
      "content_editor[format]": "1",
      subchapter: "0",
    });
    createdChapterCount += 1;
  }

  const editableBookPage = await getDocument(context, `${bookUrl}&contentupdate=${Date.now()}`);
  const editableRows = bookChapterRows(editableBookPage.doc);
  let updatedChapterCount = 0;
  for (const chapter of chapters) {
    const row = editableRows.find((candidate) => candidate.title === chapter.title);
    assert.ok(row?.editUrl, `Chapter ${chapter.title} cannot be edited`);
    const editPage = await getDocument(context, row.editUrl);
    const chapterForm = Array.from(editPage.doc.querySelectorAll("form")).find((form) =>
      form.querySelector("input[name='title']") && form.querySelector("textarea[name='content_editor[text]']"),
    );
    assert.ok(chapterForm, `Chapter editor ${chapter.title} is missing`);
    await submitForm(context, editPage, chapterForm, {
      title: chapter.title,
      "content_editor[text]": chapter.contentHtml,
      "content_editor[format]": "1",
      subchapter: "0",
    });
    updatedChapterCount += 1;
  }

  for (let desiredIndex = 0; desiredIndex < chapters.length; desiredIndex += 1) {
    while (true) {
      const orderPage = await getDocument(context, `${bookUrl}&ordercheck=${Date.now()}`);
      const rows = bookChapterRows(orderPage.doc);
      const currentIndex = rows.findIndex((row) => row.title === chapters[desiredIndex].title);
      assert.ok(currentIndex >= 0, `Missing chapter ${chapters[desiredIndex].title}`);
      if (currentIndex <= desiredIndex) break;
      assert.ok(rows[currentIndex].moveUpUrl, `Chapter ${chapters[desiredIndex].title} cannot be moved up`);
      await getDocument(context, rows[currentIndex].moveUpUrl);
    }
  }

  const bookPage = await getDocument(context, `${bookUrl}&verify=${Date.now()}`);
  const actualTitles = bookChapterTitles(bookPage.doc);
  assert.deepEqual(actualTitles, chapters.map((chapter) => chapter.title), "Teacher-guide chapter order is incorrect");

  const afterPage = await getDocument(context, courseUrl);
  const after = sectionActivities(afterPage.doc);
  const bookIndex = after.findIndex((item) => item.cmid === bookCmid);
  const worksheetIndex = after.findIndex((item) => item.cmid === WORKSHEET_CMID);
  assert.ok(bookIndex >= 0 && worksheetIndex >= 0 && bookIndex < worksheetIndex, "Teacher guide must appear above the worksheet");
  originalBefore.forEach((item) => assert.ok(after.some((candidate) => candidate.cmid === item.cmid), `Existing activity ${item.cmid} was removed`));

  const report = {
    status: "verified",
    bookCmid,
    bookName: BOOK_NAME,
    bookUrl,
    chapters: chapters.map(({ questionCount, title }) => ({ questionCount, title })),
    updatedChapterCount,
    before: originalBefore,
    after,
    finishedAt: new Date().toISOString(),
  };
  fs.writeFileSync(ledgerPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await context.dispose();
}
