import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
  buildLessonCompanionSourceHtml,
  MODULAR_TALMUD_URL,
  normalizeCompanionLessonContent,
  normalizeLessonCompanionSource,
} from "../../src/word-lesson/companionSource.ts";
import { buildModuleArtifactsFromParsedLesson } from "../../src/word-lesson/lessonModuleArtifacts.ts";

const companionSource = {
  enabled: true,
  kind: "modularTalmud",
  reference: "בבא בתרא ב.–ב:",
  title: "התלמוד המדורג",
  url: MODULAR_TALMUD_URL,
};

const parsedLesson = {
  meta: {
    cluster: null,
    lessonName: "מאי מחיצה",
    lessonNumber: "2",
    lessonType: null,
    mishnaReference: null,
    pair: null,
    unitName: "בבא בתרא: השותפים",
  },
  pages: [
    {
      contentBlocks: [
        { kind: "title", presentation: "pageTitle", text: "צוללים לגמרא" },
        { kind: "instructions", presentation: "instructions", text: "משמעות המילה מחיצה" },
        { kind: "body", presentation: "pageBody", text: "תוכן עמוד ראשון" },
      ],
      pageNumber: 1,
      pageTitle: "פתיחה",
      questions: [],
    },
    {
      contentBlocks: [],
      pageNumber: 2,
      pageTitle: "עיון",
      questions: [],
    },
  ],
  sourceFormat: "bracket",
};

function markerCount(value) {
  return (String(value).match(/data-word-companion-source="modular-talmud"/gu) ?? []).length;
}

const previewArtifacts = buildModuleArtifactsFromParsedLesson(parsedLesson, {
  companionSource,
  designProfile: "toshba",
  previewOnly: true,
});
assert.equal(previewArtifacts.pageEmbeds.length, 2);
for (const page of previewArtifacts.pageEmbeds) {
  assert.equal(markerCount(page.contentHtml), 1, `preview content page ${page.pageNumber}`);
  assert.equal(markerCount(page.html), 1, `preview document page ${page.pageNumber}`);
  assert.match(page.html, /בבא בתרא ב.–ב:/u);
  assert.match(page.html, /intro\.modulartalmud\.com/u);
}
assert.doesNotMatch(previewArtifacts.pageEmbeds[0].html, /word-toshba-page-title/u);
assert.match(previewArtifacts.pageEmbeds[0].html, /word-toshba-segment-title/u);
assert.match(previewArtifacts.pageEmbeds[0].html, /word-toshba-section-title/u);

const publishArtifacts = buildModuleArtifactsFromParsedLesson(parsedLesson, {
  companionSource,
  contentPlacementMode: "sourcePages",
  designProfile: "toshba",
});
assert.deepEqual(
  publishArtifacts.splitPageEmbeds.map((page) => page.pageNumber),
  [1, 2],
);
for (const page of publishArtifacts.splitPageEmbeds) {
  assert.equal(markerCount(page.contentHtml), 1, `published content page ${page.pageNumber}`);
}

const disabledArtifacts = buildModuleArtifactsFromParsedLesson(parsedLesson, {
  companionSource: null,
  contentPlacementMode: "sourcePages",
  designProfile: "toshba",
});
assert.equal(
  disabledArtifacts.pageEmbeds.reduce((count, page) => count + markerCount(page.html), 0),
  0,
);
assert.equal(
  disabledArtifacts.splitPageEmbeds.reduce(
    (count, page) => count + markerCount(page.contentHtml),
    0,
  ),
  0,
);

assert.equal(
  normalizeLessonCompanionSource({ ...companionSource, url: "https://example.com/" }),
  null,
);
assert.equal(buildLessonCompanionSourceHtml(null), "");
const companionHtml = buildLessonCompanionSourceHtml(companionSource);
assert.match(companionHtml, /<a href="https:\/\/intro\.modulartalmud\.com\/"/u);
assert.match(companionHtml, /target="_blank"/u);
assert.match(companionHtml, /rel="noopener noreferrer"/u);
assert.match(companionHtml, /<iframe[^>]+src="https:\/\/intro\.modulartalmud\.com\/"/u);
assert.match(companionHtml, /title="דף הגמרא בתלמוד המדורג"/u);
assert.match(companionHtml, /height:clamp\(420px,72dvh,900px\)/u);
assert.match(companionHtml, /max-width:100%/u);
assert.match(companionHtml, /data-word-companion-frame-viewport="scaled"/u);
assert.match(companionHtml, /width:1280px/u);
assert.match(companionHtml, /zoom:min\(1, calc\(100cqw \/ 1280px\)\)/u);
assert.doesNotMatch(companionHtml, /min-height:640px/u);
assert.match(companionHtml, /פתיחה במסך מלא/u);
assert.doesNotMatch(
  companionHtml,
  /<script|javascript:|\son[a-z]+\s*=|popover|<button/iu,
);
assert.match(previewArtifacts.pageEmbeds[0].html, /data-word-companion-layout="embedded-source"/u);
assert.doesNotMatch(
  previewArtifacts.pageEmbeds[0].html,
  /<section class="lesson-embed__card lesson-embed__questions-column/u,
);
assert.match(previewArtifacts.pageEmbeds[0].html, /lesson-embed__content-column--full/u);

const normalizedPedagogy = normalizeCompanionLessonContent({
  ...parsedLesson,
  pages: [{
    pageNumber: 1,
    pageTitle: "בדיקה",
    contentBlocks: [
      { kind: "instructions", presentation: "instructions", text: "הזמנה ללמידה" },
      { kind: "body", presentation: "pageBody", text: "בשיעור היום נלמד מהי מחיצה" },
      { kind: "body", presentation: "pageBody", text: "יעד א" },
      { kind: "instructions", presentation: "instructions", text: "צוללים לגמרא" },
      { kind: "body", presentation: "pageBody", text: "תוכן לתלמיד" },
    ],
    questions: [
      {
        questionNumber: 1,
        questionType: "רב ברירה",
        sourceLink: null,
        questionText: "הביטו בתמונות הבאות של המחיצות, איזו מחיצה היא גודה?",
        parsed: { options: [], correctOptionIndexes: [] },
        raw: { cellsText: [], tableIndex: 0, rowIndex: 0, embeddedImages: [] },
      },
      {
        questionNumber: 2,
        questionType: "רב ברירה",
        sourceLink: null,
        questionText: "מהן שתי הדעות שמסבירות מה זה היזק ראייה?",
        parsed: {
          options: ["שמיא היזק - נחשב/אינו נחשב", "לאו שמיא היזק - נחשב/אינו נחשב"],
          correctOptionIndexes: [0, 1],
        },
        raw: { cellsText: [], tableIndex: 0, rowIndex: 0 },
      },
    ],
  }],
}, companionSource);
assert.deepEqual(normalizedPedagogy.pages[0].contentBlocks.map((block) => block.text), [
  "צוללים לגמרא",
  "תוכן לתלמיד",
]);
assert.equal(normalizedPedagogy.meta.description, "מהי מחיצה יעד א");
assert.equal(normalizedPedagogy.pages[0].questions[0].questionType, "חד ברירה");
assert.deepEqual(normalizedPedagogy.pages[0].questions[0].parsed.correctOptionIndexes, [0]);
assert.equal(normalizedPedagogy.pages[0].questions[1].questionType, "התאמה");
assert.deepEqual(normalizedPedagogy.pages[0].questions[1].parsed.pairs, [
  { right: "שמיה היזק", left: "היזק ראייה נחשב נזק" },
  { right: "לאו שמיה היזק", left: "היזק ראייה אינו נחשב נזק" },
]);

const normalizedRashiQuotation = normalizeCompanionLessonContent({
  ...parsedLesson,
  pages: [{
    pageNumber: 1,
    pageTitle: "פירוש רש״י",
    contentBlocks: [
      { kind: "body", presentation: "pageBody", text: "הקדמה לפירוש." },
      {
        kind: "body",
        presentation: "commentary",
        text: "רש״י (ד״ה פלוגתא) מסביר: ולהכי תני שרצו, שכיון שרצו לחולקה בונין כותל אבנים על כרחם",
      },
      { kind: "body", presentation: "pageBody", text: "מסקנת הפירוש." },
    ],
    questions: [],
  }],
}, companionSource);
assert.deepEqual(
  normalizedRashiQuotation.pages[0].contentBlocks.map((block) => ({
    presentation: block.presentation,
    text: block.text,
    mergeBehavior: block.mergeBehavior,
  })),
  [
    { presentation: "pageBody", text: "הקדמה לפירוש.", mergeBehavior: undefined },
    {
      presentation: "pageBody",
      text: "רש״י (ד״ה פלוגתא) מסביר:",
      mergeBehavior: "separate",
    },
    {
      presentation: "earlyCommentary",
      text: "“ולהכי תני שרצו, שכיון שרצו לחולקה בונין כותל אבנים על כרחם”",
      mergeBehavior: "separate",
    },
    { presentation: "pageBody", text: "מסקנת הפירוש.", mergeBehavior: undefined },
  ],
);
const rashiArtifacts = buildModuleArtifactsFromParsedLesson(normalizedRashiQuotation, {
  companionSource,
  designProfile: "toshba",
  previewOnly: true,
});
const rashiDocument = new JSDOM(rashiArtifacts.pageEmbeds[0].contentHtml).window.document;
const rashiBox = rashiDocument.querySelector(".word-toshba-early-commentary");
assert.ok(rashiBox, "Rashi quotation must use the early-commentary design");
assert.match(rashiBox.textContent, /“ולהכי תני שרצו/u);
assert.doesNotMatch(rashiBox.textContent, /רש״י|הקדמה לפירוש|מסקנת הפירוש/u);

const rawStyle = {
  highlight: null,
  color: null,
  underline: null,
  bold: false,
  shading: null,
  italic: false,
  strike: false,
  rtl: true,
  font: null,
  size: null,
};
const advancedPedagogy = normalizeCompanionLessonContent({
  ...parsedLesson,
  pages: [
    {
      pageNumber: 1,
      pageTitle: "תרגול",
      contentBlocks: [],
      questions: [
        {
          questionNumber: 1,
          questionType: "סימון מילים",
          sourceLink: null,
          questionText: "סמנו את המילים הפותחות כל חלק",
          parsed: { markedWords: ["ואימא מחיצה פלוגתא כדכתיב ותהי מחצת העדה אלמא היזק ראיה"] },
          raw: {
            cellsText: [],
            tableIndex: 0,
            rowIndex: 0,
            paragraphs: [{
              text: "ואימא מחיצה פלוגתא כדכתיב ותהי מחצת העדה אלמא היזק ראיה",
              isListItem: false,
              runs: [
                { text: "ואימא", style: { ...rawStyle, highlight: "yellow" } },
                { text: " מחיצה פלוגתא ", style: rawStyle },
                { text: "כדכתיב", style: { ...rawStyle, highlight: "yellow" } },
                { text: " ותהי מחצת העדה ", style: rawStyle },
                { text: "אלמא", style: { ...rawStyle, highlight: "yellow" } },
              ],
            }],
          },
        },
        {
          questionNumber: 2,
          questionType: "שאלה פתוחה",
          sourceLink: null,
          questionText: "עיינו במקור וענו:",
          parsed: {},
          raw: {
            cellsText: [],
            tableIndex: 0,
            rowIndex: 1,
            responseTemplateHtml: "<ul><li>מהו הפירוש הראשון?</li><li>מהו הפירוש השני?</li></ul>",
          },
        },
        {
          questionNumber: 3,
          questionType: "שאלה פתוחה",
          sourceLink: null,
          questionText: "מה הטעות ההלכתית אליה היינו מגיעים?",
          parsed: {},
          raw: {
            cellsText: [],
            tableIndex: 0,
            rowIndex: 2,
            responseTemplateHtml: "<p>מסיפס - גדר העשויה מ-________ ולא כותל העשוי מ-________.</p>",
          },
        },
      ],
    },
    {
      pageNumber: 2,
      pageTitle: "אסיף",
      contentBlocks: [],
      questions: [{
        questionNumber: 1,
        questionType: "התאמה",
        sourceLink: null,
        questionText: "חלק א של הסוגיה - מחיצה=כותל",
        parsed: { pairs: [{ right: "סברוה", left: "כותרת" }] },
        raw: { cellsText: [], tableIndex: 1, rowIndex: 0 },
      }],
    },
    {
      pageNumber: 3,
      pageTitle: "סיכום",
      contentBlocks: [
        { kind: "title", presentation: "segmentTitle", text: "חלק ב של הסוגיה -מחיצה=חלוקה" },
        { kind: "body", presentation: "commentary", text: "טבלת פתרונות חלק ב" },
        { kind: "title", presentation: "segmentTitle", text: "חלק ג של הסוגיה- קשיים לשוניים במשנה" },
        { kind: "body", presentation: "commentary", text: "טבלת פתרונות חלק ג" },
      ],
      questions: [],
    },
  ],
}, companionSource);

assert.deepEqual(advancedPedagogy.pages[0].questions[0].parsed.markedWords, [
  "ואימא",
  "כדכתיב",
  "אלמא",
]);
assert.match(advancedPedagogy.pages[0].questions[1].raw.promptHtml, /מהו הפירוש הראשון/u);
assert.doesNotMatch(advancedPedagogy.pages[0].questions[1].raw.responseTemplateHtml, /מהו הפירוש/u);
assert.equal(advancedPedagogy.pages[0].questions[2].questionType, "השלמה עם תרמילון");
assert.deepEqual(advancedPedagogy.pages[0].questions[2].parsed.missingWords, ["קנים", "אבנים"]);
assert.equal(advancedPedagogy.pages[1].questions.length, 1);
assert.deepEqual(advancedPedagogy.pages[1].questions.map((question) => question.questionType), [
  "התאמה",
]);
assert.deepEqual(advancedPedagogy.pages[2].contentBlocks.map((block) => block.text), [
  "חלק ב של הסוגיה -מחיצה=חלוקה",
  "טבלת פתרונות חלק ב",
  "חלק ג של הסוגיה- קשיים לשוניים במשנה",
  "טבלת פתרונות חלק ג",
]);
assert.deepEqual(
  normalizeCompanionLessonContent(advancedPedagogy, companionSource),
  advancedPedagogy,
  "Gemara normalization must be idempotent",
);

const trueFalseReview = normalizeCompanionLessonContent({
  ...parsedLesson,
  pages: [{
    pageNumber: 1,
    pageTitle: "בדיקת הבנה",
    contentBlocks: [],
    questions: [{
      questionNumber: 1,
      questionType: "נכון או לא נכון",
      sourceLink: null,
      questionText: "קבעו אם ההיגדים נכונים או לא נכונים.",
      parsed: {
        pairs: [
          { right: "היגד ראשון", left: "נכון" },
          { right: "היגד שני", left: "לא נכון" },
        ],
      },
      raw: { cellsText: [], tableIndex: -1, rowIndex: -1 },
    }],
  }],
}, companionSource);
assert.deepEqual(trueFalseReview.pages[0].contentBlocks.map((block) => block.text), [
  "בדיקת הבנה: סמנו אם כל אחד ממשפטי הסיכום נכון או לא נכון. חזרו לדף הגמרא במקרה הצורך.",
]);
assert.deepEqual(
  normalizeCompanionLessonContent(trueFalseReview, companionSource),
  trueFalseReview,
  "The question-only review transition must be idempotent",
);

console.log("Companion source contract passed.");
