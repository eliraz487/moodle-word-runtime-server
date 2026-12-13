import assert from "node:assert/strict";
import {
  buildTeacherGuideBookChapters,
  parseTeacherGuideQuestions,
} from "../../src/render/moodle-teacher-guide-book.ts";
import { MoodleQuestionSyncService } from "../../src/render/moodle-question-sync.service.ts";
import { buildToshbaTeacherGuideChapters } from "../../src/render/toshba-teacher-guide.ts";
import { JSDOM } from "jsdom";

const moduleXml = `<?xml version="1.0" encoding="UTF-8"?>
<quiz>
  <question type="category"><category><text>demo</text></category></question>
  <question type="description">
    <name><text>תוכן</text></name>
    <questiontext format="html"><text><![CDATA[<p>תוכן בלבד</p>]]></text></questiontext>
  </question>
  <question type="multichoice">
    <name><text>Page 1 - Question 1</text></name>
    <questiontext format="html"><text><![CDATA[<div class="legacy" style="color:red"><strong>1.</strong><div style="flex:1;min-width:0">מהי התשובה?</div></div>]]></text></questiontext>
    <answer fraction="100"><text><![CDATA[נכון]]></text></answer>
    <answer fraction="0"><text><![CDATA[מסיח]]></text></answer>
  </question>
  <question type="matching">
    <name><text>Page 1 - Question 2</text></name>
    <questiontext format="html"><text><![CDATA[התאימו בין הפריטים.]]></text></questiontext>
    <subquestion><text><![CDATA[א]]></text><answer><text><![CDATA[1]]></text></answer></subquestion>
    <subquestion><text><![CDATA[ב]]></text><answer><text><![CDATA[2]]></text></answer></subquestion>
  </question>
  <question type="essayautograde">
    <name><text>Page 2 - Question 1</text></name>
    <questiontext format="html"><text><![CDATA[הסבירו את הטענה.]]></text></questiontext>
    <graderinfo format="html"><text><![CDATA[תשובה לדוגמה למורה]]></text></graderinfo>
  </question>
</quiz>`;

const questions = parseTeacherGuideQuestions(moduleXml);
assert.equal(questions.length, 3, "description items must not become teacher-answer questions");
assert.deepEqual(questions[0].answers, ["נכון"]);
assert.equal(questions[0].prompt, "מהי התשובה?");
assert.match(questions[1].answers.join(" "), /<strong>א<\/strong> – 1/u);
assert.deepEqual(questions[2].answers, ["תשובה לדוגמה למורה"]);

const chapters = buildTeacherGuideBookChapters({
  guideContentHtml: '<div class="old" style="border:10px solid red"><p>הנחיות למורה</p></div>',
  lessons: [
    {
      lessonName: "1. פתיחה ומבוא",
      moduleXml,
      worksheetUrl: "https://artzi.lms.education.gov.il/mod/moeworksheets/view.php?id=123",
    },
  ],
  workTitle: "יצירה לדוגמה",
});
assert.equal(chapters.length, 2);
assert.equal(chapters[0].title, "מדריך למורה");
assert.equal(chapters[1].title, "תשובות למורה - 1. פתיחה ומבוא");
assert.equal(chapters[1].questionCount, 3);
assert.match(chapters[1].contentHtml, />פתיחת השיעור<\/a>/u);
assert.match(chapters[1].contentHtml, />1\.<\/strong>/u);
assert.doesNotMatch(chapters[1].contentHtml, />0\.<\/strong>/u);
assert.match(chapters[1].contentHtml, /תשובה לדוגמה למורה/u);
assert.doesNotMatch(chapters[0].contentHtml, /class="old"|border:10px/u);

const gemaraChapters = buildTeacherGuideBookChapters({
  designProfile: "gemara",
  guideContentHtml: "<h2>א. נושא השיעור</h2><p>לימוד סוגיית הגמרא.</p>",
  lessons: [
    {
      lessonName: "11. אמה טרקסין",
      moduleXml,
      worksheetUrl: "https://artzi.lms.education.gov.il/mod/moeworksheets/view.php?id=123",
    },
  ],
  workTitle: "יחידה 4 - היזק ראייה",
});
assert.match(gemaraChapters[0].contentHtml, /גמרא/u);
assert.match(gemaraChapters[0].contentHtml, /#7C3D12/u);
assert.match(gemaraChapters[0].contentHtml, /יחידה 4 - היזק ראייה/u);
assert.match(gemaraChapters[1].contentHtml, /גמרא \| תשובון למורה/u);
assert.match(gemaraChapters[1].contentHtml, /background:#7C3D12/u);
assert.doesNotMatch(gemaraChapters[1].contentHtml, /lomdot\.education\.gov\.il/u);

const service = new MoodleQuestionSyncService({});
await assert.rejects(
  service.publishTeacherGuideBook({
    credentials: { password: "", username: "" },
    lessons: [],
    targetCreateUrl:
      "https://artzi.lms.education.gov.il/course/modedit.php?add=moeworksheets&type&course=16861&section=45&return=0&beforemod=0",
    workTitle: "יצירה לדוגמה",
  }),
  /username and password are required/u,
);

console.log("Moodle teacher guide book contract QA passed.");

const toshbaInput = {
  discipline: "משנה", unitName: "יחידה לדוגמה", lessonName: "שיעור לדוגמה",
  worksheetUrl: "https://example.test/worksheet", durationMinutes: 20,
  sources: ["מקור לדוגמה"], overview: ["מה לומדים"], concepts: [], notes: [],
  pedagogyUrl: "https://example.test/pedagogy", mappingStatus: "proposed",
  achievements: [{ id: "structure", label: "מבנה", sourceUrl: "https://example.test/structure", objective: "לזהות מבנה", evidence: "חלוקה מנומקת", questionNumbers: [1] }],
  stages: [{ title: "קריאה", pages: "1", minutes: 20, action: "קוראים", evidence: "קוראים ברהיטות" }],
  pages: [{ number: 1, title: "כותרת העמוד", tasks: [{ number: 1, typeLabel: "שאלה פתוחה", prompt: '<script>alert("test")</script> & שאלה', answerKind: "example", answers: ["דוגמת תשובה"], evaluation: ["נימוק"], achievementIds: ["structure"] }] }],
};
const toshba = buildToshbaTeacherGuideChapters(toshbaInput);
assert.equal(toshba.length, 3);
assert.equal(toshba[2].questionCount, 1);
assert.match(toshba[1].contentHtml, /הצעת תכנון/u);
assert.match(toshba[2].contentHtml, /תשובה לדוגמה/u);
assert.match(toshba[2].contentHtml, /פתיחת השיעור/u);
assert.ok(toshba.every(c => c.contentHtml.includes("1.125rem") && c.contentHtml.includes("'Assistant'")));
assert.equal(new JSDOM(toshba[2].contentHtml).window.document.querySelectorAll("script").length, 0);
assert.throws(() => buildToshbaTeacherGuideChapters({ ...toshbaInput, worksheetUrl: "javascript:alert(1)" }), /HTTPS/u);
assert.throws(() => buildToshbaTeacherGuideChapters({ ...toshbaInput, accentColor: "red;display:none" }), /accent/u);
assert.throws(() => buildToshbaTeacherGuideChapters({ ...toshbaInput, durationMinutes: -20 }), /positive/u);
assert.throws(() => buildToshbaTeacherGuideChapters({ ...toshbaInput, durationMinutes: 30 }), /equal/u);
assert.throws(() => buildToshbaTeacherGuideChapters({ ...toshbaInput, mappingStatus: "guessed" }), /mapping/u);
assert.throws(() => buildToshbaTeacherGuideChapters({ ...toshbaInput, pages: [...toshbaInput.pages, ...toshbaInput.pages] }), /page/u);
assert.throws(() => buildToshbaTeacherGuideChapters({ ...toshbaInput, achievements: [{ ...toshbaInput.achievements[0], questionNumbers: [999] }] }), /absent/u);
const unanswered = structuredClone(toshbaInput); unanswered.pages[0].tasks[0].answers = [];
assert.throws(() => buildToshbaTeacherGuideChapters(unanswered), /answer/u);
console.log("Toshba teacher guide template contract QA passed.");
const untimed = structuredClone(toshbaInput);
delete untimed.durationMinutes;
untimed.stages.forEach(stage => delete stage.minutes);
untimed.mappingStatus = "mixed";
const untimedChapters = buildToshbaTeacherGuideChapters(untimed);
assert.doesNotMatch(untimedChapters[0].contentHtml, /undefined|משך השיעור/u);
assert.match(untimedChapters[1].contentHtml, /מופיעים במפורש/u);
const orderedGuide = structuredClone(toshbaInput);
orderedGuide.pages[0].tasks[0].orderedAnswers = true;
orderedGuide.pages[0].tasks[0].answers = ["ראשון", "שני"];
const orderedDoc = new JSDOM(buildToshbaTeacherGuideChapters(orderedGuide)[2].contentHtml).window.document;
assert.deepEqual([...orderedDoc.querySelectorAll("[data-guide-task] ol li")].map(e => e.textContent), ["ראשון", "שני"]);

const answerDoc = new JSDOM(toshba[2].contentHtml).window.document;
const answerTask = answerDoc.querySelector('details[data-guide-task="1"]');
assert.ok(answerTask?.querySelector("summary"));
assert.ok(answerTask.querySelector("summary").textContent.includes(toshbaInput.pages[0].tasks[0].prompt));
assert.equal(answerTask.querySelectorAll("[data-guide-answer]").length, 1);
assert.equal(answerDoc.querySelector('a[href="#guide-page-1"]').textContent, "עמוד 1");
assert.ok(answerDoc.querySelector('#guide-page-1'));
assert.equal(answerTask.querySelector('script'), null);
assert.equal(answerTask.querySelector('[data-guide-answer]').textContent.includes('דוגמת תשובה'), true);
const pedagogyDoc = new JSDOM(toshba[1].contentHtml).window.document;
assert.equal(pedagogyDoc.querySelectorAll('[data-guide-stage]').length, 1);
assert.equal(pedagogyDoc.querySelectorAll('[data-guide-achievement]').length, 1);
assert.equal(pedagogyDoc.querySelector('[data-guide-achievement] h3').textContent, 'מבנה');
const multiline = structuredClone(toshbaInput);
multiline.pages[0].tasks[0].prompt = 'הנחיה ראשונה\nהמשך המשימה';
const multilineTask = new JSDOM(buildToshbaTeacherGuideChapters(multiline)[2].contentHtml).window.document.querySelector('[data-guide-task]');
assert.equal(multilineTask.querySelector('summary').textContent.includes('הנחיה ראשונה'), true);
assert.equal(multilineTask.querySelector('summary').textContent.includes('המשך המשימה'), false);
assert.equal(multilineTask.textContent.match(/הנחיה ראשונה/g).length, 1);
assert.equal(multilineTask.textContent.match(/המשך המשימה/g).length, 1);
console.log('Toshba guide navigation and disclosure contracts passed.');
