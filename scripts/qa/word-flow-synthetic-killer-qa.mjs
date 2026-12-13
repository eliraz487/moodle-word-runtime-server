import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { parseLessonDocx } from "../../src/word-lesson/parseLessonDocx.ts";
import { buildNewTemplateDocx } from "../../src/word-lesson/newTemplateDocx.ts";
import { buildModuleArtifactsFromParsedLessonAsync } from "../../src/word-lesson/lessonModuleArtifacts.ts";
import { mergeAdjacentContentBlocks } from "../../src/word-lesson/helpers.ts";
import { createToshbaTemplateSettings } from "../../src/word-lesson/template-settings/defaults.ts";
import {
  inferDriveFolderUnitName,
  inferLessonMetaFromFileName,
} from "../../src/word-lesson/parse/googleDriveFolder.ts";
import { analyzeWordFlow } from "../../src/word-flow/wordFlowEngine.ts";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "../..");
const outputDir = path.join(repoRoot, "output", "qa", "word-flow-synthetic-killer-qa");

function escapeXml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function run(text, style = {}) {
  const props = [];
  if (style.highlight) {
    props.push(`<w:highlight w:val="${escapeXml(style.highlight)}"/>`);
  }
  if (style.color) {
    props.push(`<w:color w:val="${escapeXml(style.color)}"/>`);
  }
  if (style.bold) {
    props.push("<w:b/>");
  }

  const rPr = props.length ? `<w:rPr>${props.join("")}</w:rPr>` : "";
  return `<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
}

function commentedRun(text, commentId) {
  return [
    `<w:commentRangeStart w:id="${escapeXml(commentId)}"/>`,
    run(text),
    `<w:commentRangeEnd w:id="${escapeXml(commentId)}"/>`,
    `<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="${escapeXml(commentId)}"/></w:r>`,
  ].join("");
}

function p(textOrRuns, options = {}) {
  const body = Array.isArray(textOrRuns) ? textOrRuns.join("") : run(textOrRuns);
  const props = options.list ? "<w:pPr><w:numPr><w:ilvl w:val=\"0\"/><w:numId w:val=\"1\"/></w:numPr></w:pPr>" : "";
  return `<w:p>${props}${body}</w:p>`;
}

function lineBreak() {
  return "<w:r><w:br/></w:r>";
}

function hyperlink(text, rid) {
  return `<w:p><w:hyperlink r:id="${rid}">${run(text)}</w:hyperlink></w:p>`;
}

function inlineHyperlinkParagraph(prefix, linkText, suffix, rid) {
  return `<w:p>${run(prefix)}<w:hyperlink r:id="${rid}">${run(linkText)}</w:hyperlink>${run(suffix)}</w:p>`;
}

function imageParagraph(rid, alt = "תמונה") {
  return [
    "<w:p><w:r><w:drawing>",
    `<wp:docPr id="1" name="${escapeXml(alt)}" descr="${escapeXml(alt)}"/>`,
    `<a:blip r:embed="${escapeXml(rid)}"/>`,
    "</w:drawing></w:r></w:p>",
  ].join("");
}

function tc(blocks) {
  const content = Array.isArray(blocks) ? blocks.join("") : p(blocks);
  return `<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
}

function tr(cells) {
  return `<w:tr>${cells.join("")}</w:tr>`;
}

function tbl(rows) {
  return `<w:tbl>${rows.join("")}</w:tbl>`;
}

function sdt(blocks) {
  return `<w:sdt><w:sdtPr/><w:sdtContent>${blocks.join("")}</w:sdtContent></w:sdt>`;
}

function labelRow(label, valueBlocks) {
  return tr([tc(label), tc(Array.isArray(valueBlocks) ? valueBlocks : [p(valueBlocks)])]);
}

function inlineLabelRow(label, value, separator = ":") {
  return tr([tc(`${label}${separator} ${value}`)]);
}

function questionRows(number, type, questionBlocks, extraRows = []) {
  return [
    tr([tc("מספר שאלה"), tc(String(number)), tc("סוג שאלה"), tc(type)]),
    labelRow("תוכן השאלה", Array.isArray(questionBlocks) ? questionBlocks : [p(questionBlocks)]),
    ...extraRows,
  ];
}

function pageTable(rows) {
  return tbl(rows);
}

function optionParagraph(text, marked = false) {
  return p([run(text, marked ? { highlight: "yellow" } : {})]);
}

function markedParagraph(parts) {
  return p(
    parts.map((part) =>
      typeof part === "string" ? run(part) : run(part.text, { highlight: "yellow" }),
    ),
  );
}

function nestedPairs(rows) {
  return tbl(rows.map(([right, left]) => tr([tc(right), tc(left)])));
}

function documentXml(bodyBlocks) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
  <w:body>
    ${bodyBlocks.join("\n")}
    <w:sectPr/>
  </w:body>
</w:document>`;
}

function relsXml(rels = {}, includeComments = false, images = {}) {
  const rows = Object.entries(rels)
    .map(
      ([id, target]) =>
        `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escapeXml(target)}" TargetMode="External"/>`,
    )
    .join("");
  const commentsRel = includeComments
    ? '<Relationship Id="rIdComments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>'
    : "";
  const imageRows = Object.entries(images)
    .map(
      ([id, image]) =>
        `<Relationship Id="${escapeXml(id)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${escapeXml(image.target)}"/>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rows}${imageRows}${commentsRel}</Relationships>`;
}

function commentsXml(comments = {}) {
  const rows = Object.entries(comments)
    .map(
      ([id, text]) =>
        `<w:comment w:id="${escapeXml(id)}" w:author="QA" w:date="2026-01-01T00:00:00Z"><w:p>${run(text)}</w:p></w:comment>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${rows}</w:comments>`;
}

async function makeDocxBuffer({ blocks, rels = {}, comments = {}, images = {} }) {
  const hasComments = Object.keys(comments).length > 0;
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>${hasComments ? '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>' : ""}</Types>`,
  );
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdOfficeDoc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file("word/document.xml", documentXml(blocks));
  zip.file("word/_rels/document.xml.rels", relsXml(rels, hasComments, images));
  for (const image of Object.values(images)) {
    zip.file(`word/${image.target}`, image.base64, { base64: true });
  }
  if (hasComments) {
    zip.file("word/comments.xml", commentsXml(comments));
  }
  return zip.generateAsync({ type: "nodebuffer" });
}

const cases = [
  {
    name: "01-simple-open",
    blocks: [pageTable([labelRow("כותרת", "עמוד 1"), labelRow("גוף תוכן", "פתיח קצר"), ...questionRows(1, "שאלה פתוחה", "מה הרעיון המרכזי?")])],
    expect: {
      questions: 1,
      issuePrefixesAbsent: ["question-text-missing"],
      moduleXmlIncludes: ["<responseformat>plain</responseformat>"],
    },
  },
  {
    name: "02-inline-labels",
    blocks: [pageTable([inlineLabelRow("כותרת", "עמוד inline", "："), inlineLabelRow("גוף תוכן", "תוכן inline", "-"), ...questionRows(1, "שאלה פתוחה", "הסבירו בקצרה.")])],
    expect: { questions: 1, contentBlocksAtLeast: 2 },
  },
  {
    name: "03-content-only-page",
    blocks: [pageTable([labelRow("כותרת", "עמוד תוכן"), labelRow("גוף תוכן", "אין שאלות בעמוד הזה")])],
    expect: { questions: 0, contentBlocksAtLeast: 2 },
  },
  {
    name: "04-question-only-page",
    blocks: [pageTable([...questionRows(1, "שאלה פתוחה", "שאלה בלי תוכן עמוד")])],
    expect: { issuePrefixesPresent: ["question-only-page"] },
  },
  {
    name: "05-matching-good",
    blocks: [pageTable([labelRow("גוף תוכן", "התאימו בין המושגים."), ...questionRows(1, "התאמה", [p("התאימו."), nestedPairs([["א", "1"], ["ב", "2"]])])])],
    expect: { questions: 1, parsedPath: "pairs" },
  },
  {
    name: "06-matching-missing-pairs",
    blocks: [pageTable([labelRow("גוף תוכן", "התאמה חסרה."), ...questionRows(1, "התאמה", "אין כאן זוגות")])],
    expect: { issuePrefixesPresent: ["matching-pairs-missing"] },
  },
  {
    name: "07-ordering-good",
    blocks: [pageTable([labelRow("גוף תוכן", "סדרו את האירועים."), ...questionRows(1, "סידור פריטים", [p("סדרו."), p("אירוע ראשון"), p("אירוע שני"), p("אירוע שלישי")])])],
    expect: { questions: 1, parsedPath: "items" },
  },
  {
    name: "08-ordering-missing-items",
    blocks: [pageTable([labelRow("גוף תוכן", "סדר חסר."), ...questionRows(1, "סידור פריטים", "אין פריטים")])],
    expect: { issuePrefixesPresent: ["ordering-items-missing"] },
  },
  {
    name: "09-choice-good",
    blocks: [pageTable([labelRow("גוף תוכן", "בחרו תשובה."), ...questionRows(1, "שאלה אמריקאית", [p("מה נכון?"), optionParagraph("א. תשובה שגויה"), optionParagraph("ב. תשובה נכונה", true)])])],
    expect: {
      questions: 1,
      parsedPath: "options",
      moduleXmlIncludes: ["questionmark.png"],
      moduleXmlExcludes: ["book.png"],
    },
  },
  {
    name: "10-choice-missing-options",
    blocks: [pageTable([labelRow("גוף תוכן", "בחירה חסרה."), ...questionRows(1, "שאלה אמריקאית", "מה נכון?")])],
    expect: { issuePrefixesPresent: ["choice-options-missing"] },
  },
  {
    name: "11-survey-good",
    blocks: [pageTable([labelRow("גוף תוכן", "סקר."), ...questionRows(1, "סקר", [p("מה דעתכם?"), optionParagraph("1. מסכים"), optionParagraph("2. לא מסכים")])])],
    expect: { questions: 1, parsedPath: "options" },
  },
  {
    name: "12-gapfill-good",
    blocks: [pageTable([labelRow("גוף תוכן", "השלימו."), ...questionRows(1, "השלמת מילים חסרות", [markedParagraph(["הדמות ", { text: "משתנה" }, " לאורך הסיפור."])])])],
    expect: {
      questions: 1,
      parsedPath: "missingWords",
      moduleXmlIncludes: [
        "<fixedgapsize>1</fixedgapsize>",
        "<optionsaftertext>1</optionsaftertext>",
        "<singleuse>1</singleuse>",
      ],
    },
  },
  {
    name: "12a-gapfill-preserves-distractors",
    blocks: [
      pageTable([
        labelRow("גוף תוכן", "השלימו את המשפט."),
        ...questionRows(1, "השלמת מילים חסרות", [
          markedParagraph([
            "במרחק ",
            { text: "שחור" },
            " נשמעות ",
            { text: "דהרות" },
            " של ",
            { text: "סוסים" },
            " שאינם ",
            { text: "עוצרים" },
            " אלא ",
            { text: "נמסים" },
            ", ",
            { text: "נעלמים" },
            " מן ה",
            { text: "עין" },
            ".",
          ]),
          p("מחסן מילים: עין, נמסים, אופל, עוצרים, נעלמים, סוסים, דהרות, רעד, מרחק, שחור"),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      missingWordCounts: [7],
      missingWordDistractorCounts: [3],
      roundTripMissingWordCounts: [7],
      roundTripMissingWordDistractorCounts: [3],
      questionTextExcludes: ["מחסן מילים"],
      moduleXmlIncludes: [
        "<answer fraction=\"0\" format=\"moodle_auto_format\">",
        "<text>אופל</text>",
        "<text>רעד</text>",
        "<text>מרחק</text>",
      ],
    },
  },
  {
    name: "12b-gapfill-keeps-prefixed-and-quoted-highlighted-answers",
    blocks: [
      pageTable([
        labelRow("גוף תוכן", "השלימו את פסקת הסיכום."),
        ...questionRows(1, "השלמה עם תרמילון", [
          p("מלאו את פסקת הסיכום באמצעות המילים המסומנות."),
          markedParagraph([
            "הכוהנים נושאים כנגד ",
            { text: "כתפיהם" },
            ", משתמשים ב",
            { text: "כינויו" },
            ", מקיימים את ה",
            { text: "מצווה" },
            " והמברך הוא ",
            { text: 'הקב"ה' },
            ".",
          ]),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      missingWordCounts: [4],
      moduleXmlIncludes: [
        "ב[כינויו]",
        "ה[מצווה]",
        '<text>הקב&quot;ה</text>',
        '<text>כינויו</text>',
        '<text>מצווה</text>',
      ],
    },
  },
  {
    name: "13-gapfill-missing",
    blocks: [pageTable([labelRow("גוף תוכן", "השלמה חסרה."), ...questionRows(1, "השלמת מילים חסרות", "אין סימון חסר")])],
    expect: { issuePrefixesPresent: ["gapfill-answers-missing"] },
  },
  {
    name: "14-wordselect-good",
    blocks: [pageTable([labelRow("גוף תוכן", "סמנו."), ...questionRows(1, "סימון מילים", [markedParagraph(["סמנו את ", { text: "המילה" }, " המרכזית."])])])],
    expect: { questions: 1, parsedPath: "markedWords" },
  },
  {
    name: "15-wordselect-missing",
    blocks: [pageTable([labelRow("גוף תוכן", "סימון חסר."), ...questionRows(1, "סימון מילים", "אין מילים מסומנות")])],
    expect: { issuePrefixesPresent: ["wordselect-answers-missing"] },
  },
  {
    name: "16-duplicate-question-number",
    blocks: [pageTable([labelRow("גוף תוכן", "מספור."), ...questionRows(1, "שאלה פתוחה", "שאלה א"), ...questionRows(1, "שאלה פתוחה", "שאלה ב")])],
    expect: { issuePrefixesPresent: ["duplicate-question-number"] },
  },
  {
    name: "16b-question-number-may-restart-on-each-page",
    blocks: [
      pageTable([labelRow("כותרת", "עמוד א"), labelRow("גוף תוכן", "פתיח א"), ...questionRows(1, "שאלה פתוחה", "שאלה ראשונה בעמוד א")]),
      pageTable([labelRow("כותרת", "עמוד ב"), labelRow("גוף תוכן", "פתיח ב"), ...questionRows(1, "שאלה פתוחה", "שאלה ראשונה בעמוד ב")]),
    ],
    expect: { questions: 2, issuePrefixesAbsent: ["duplicate-question-number"] },
  },
  {
    name: "17-hyperlink-source",
    rels: { rId1: "https://example.com/source" },
    blocks: [pageTable([labelRow("גוף תוכן", "מקור עם קישור."), ...questionRows(1, "שאלה פתוחה", [p("פתחו מקור"), hyperlink("מקור", "rId1")])])],
    expect: { questions: 1, serializedIncludes: "https://example.com/source" },
  },
  {
    name: "17a-question-source-is-not-page-content",
    rels: { rId1: "https://example.com/question-source" },
    blocks: [
      pageTable([
        labelRow("גוף תוכן", "תוכן העמוד נשאר במקום."),
        ...questionRows(1, "שאלה פתוחה", "מה למדתם?", [
          labelRow("קישור למקור", [p("מקור לשאלה בלבד"), hyperlink("פתיחת המקור", "rId1")]),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      serializedIncludes: "https://example.com/question-source",
      contentTextIncludes: ["תוכן העמוד נשאר במקום"],
      contentTextExcludes: ["מקור לשאלה בלבד", "https://example.com/question-source"],
    },
  },
  {
    name: "17a2-parallel-content-source-stays-out-of-question",
    rels: { rId1: "https://example.com/parallel-page-source" },
    blocks: [
      pageTable([
        tr([tc("כותרת"), tc("כותרת התוכן"), tc("מספר שאלה"), tc("1")]),
        tr([tc("גוף תוכן"), tc("הסבר לימודי"), tc("סוג שאלה"), tc("שאלה פתוחה")]),
        tr([
          tc("קישור למקור"),
          tc([p("מקור השייך לתוכן"), hyperlink("פתיחת המקור", "rId1")]),
          tc("תוכן השאלה"),
          tc("מה למדתם מן התוכן?"),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      contentTextIncludes: [
        "מקור השייך לתוכן",
        "https://example.com/parallel-page-source",
      ],
      questionSourceLinksExclude: ["parallel-page-source"],
      moduleXmlExcludes: ["word-question-source-link"],
    },
  },
  {
    name: "17b-standalone-page-source-is-preserved",
    rels: { rId1: "https://example.com/page-source" },
    blocks: [
      pageTable([
        labelRow("גוף תוכן", "תוכן העמוד."),
        labelRow("קישור למקור", [p("מקור של דף התוכן"), hyperlink("פתיחת המקור", "rId1")]),
        ...questionRows(1, "שאלה פתוחה", "מה למדתם?"),
      ]),
    ],
    expect: {
      questions: 1,
      contentTextIncludes: ["מקור של דף התוכן", "https://example.com/page-source"],
    },
  },
  {
    name: "17c-incidental-search-link-does-not-become-content-card",
    rels: {
      rId1: "https://www.google.com/search?q=%D7%93%D7%95%D7%93+%D7%A4%D7%95%D7%92%D7%9C",
    },
    blocks: [
      pageTable([
        labelRow("גוף תוכן", [
          inlineHyperlinkParagraph(
            "השיר נכתב בידי ",
            "דוד פוגל",
            " והוא מתאר מרחב סתווי חשוך ומסתורי.",
            "rId1",
          ),
        ]),
        ...questionRows(1, "שאלה פתוחה", "מהי האווירה בשיר?"),
      ]),
    ],
    expect: {
      questions: 1,
      contentTextIncludes: ["השיר נכתב בידי דוד פוגל"],
      contentTextExcludes: ["google.com/search"],
      contentPresentations: ["pageBody"],
    },
  },
  {
    name: "17d-production-note-is-not-student-content",
    blocks: [
      pageTable([
        labelRow("גוף תוכן", "לצוות המודל: תמונת AI (לטובת עיצוב הדף)"),
        labelRow("גוף תוכן", "תוכן לימודי שמוצג לתלמידים."),
        ...questionRows(1, "שאלה פתוחה", "מה למדתם?"),
      ]),
    ],
    expect: {
      questions: 1,
      contentTextIncludes: ["תוכן לימודי שמוצג לתלמידים"],
      contentTextExcludes: ["לצוות המודל", "לטובת עיצוב הדף"],
    },
  },
  {
    name: "17e-poem-words-label-is-section-title",
    blocks: [
      pageTable([
        labelRow("גוף תוכן", "מילות השיר"),
        ...questionRows(1, "שאלה פתוחה", "מה למדתם מן השיר?"),
      ]),
    ],
    expect: { questions: 1, contentPresentations: ["sectionTitle"] },
  },
  {
    name: "17f-embedded-word-image-is-packaged-for-moodle",
    images: {
      rIdImage1: {
        target: "media/image1.png",
        base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      },
    },
    blocks: [
      pageTable([
        labelRow("גוף תוכן", "פתיח לתלמידים."),
        ...questionRows(1, "סקר", "איזו תחושה התמונה מעוררת?", [
          labelRow("קישור למקור", [
            p("לצוות המודל: תמונת AI (לטובת עיצוב הדף)"),
            imageParagraph("rIdImage1", "שביל סתווי"),
          ]),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      contentTextExcludes: ["לצוות המודל", "לטובת עיצוב הדף"],
      renderedIncludes: ["data:image/png;base64,", "שביל סתווי"],
      moduleXmlIncludes: ["@@PLUGINFILE@@/word-image-", "encoding=\"base64\""],
      moduleXmlExcludes: ["data:image/png;base64,"],
    },
  },
  {
    name: "17g-youtube-question-source-moves-to-fallback-content",
    rels: { rId1: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" },
    blocks: [
      pageTable([
        labelRow("גוף תוכן", "רקע כללי לשאלה."),
        ...questionRows(1, "שאלה פתוחה", "צפו בסרטון וענו.", [
          labelRow("קישור למקור", [hyperlink("הסרטון", "rId1")]),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      contentPresentations: ["video"],
      contentTextIncludes: ["צפו בסרטון המצורף.", "youtube.com/watch?v=dQw4w9WgXcQ"],
      renderedIncludes: ["youtube.com/embed/dQw4w9WgXcQ", "<iframe"],
      moduleXmlExcludes: ["word-question-video-source"],
    },
  },
  {
    name: "17ga-youtube-question-source-moves-to-contextual-content",
    rels: { rId1: "https://www.youtube.com/watch?v=aqz-KE-bpKQ" },
    blocks: [
      pageTable([
        labelRow("גוף תוכן", "האזנה לביצוע השיר שלפניכם."),
        ...questionRows(1, "חד ברירה", "כיצד הביצוע תורם להבנת השיר?", [
          labelRow("קישור למקור", [hyperlink("הביצוע", "rId1")]),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      contentPresentations: ["video"],
      contentTextIncludes: [
        "האזנה לביצוע השיר",
        "youtube.com/watch?v=aqz-KE-bpKQ",
      ],
      renderedIncludes: ["youtube.com/embed/aqz-KE-bpKQ", "<iframe"],
      moduleXmlExcludes: ["word-question-video-source"],
    },
  },
  {
    name: "17gb-hidden-word-video-link-and-label-move-to-content",
    rels: { rId1: "https://youtu.be/M7lc1UVf-VE" },
    blocks: [
      pageTable([
        labelRow("גוף תוכן", "רקע קצר לקראת המשימה."),
        ...questionRows(1, "שאלה פתוחה", [
          hyperlink("צפו בסרטון על חיי המשורר.", "rId1"),
          p("מה למדתם מן הסרטון על עולמו של המשורר?"),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      contentPresentations: ["video"],
      contentTextIncludes: [
        "צפו בסרטון על חיי המשורר.",
        "https://youtu.be/M7lc1UVf-VE",
      ],
      questionTextIncludes: ["מה למדתם מן הסרטון"],
      questionTextExcludes: ["צפו בסרטון על חיי המשורר"],
      renderedIncludes: ["youtube.com/embed/M7lc1UVf-VE", "<iframe"],
      moduleXmlExcludes: ["word-question-video-source", "youtu.be/M7lc1UVf-VE"],
    },
  },
  {
    name: "17gc-pasted-video-iframe-code-moves-to-content",
    blocks: [
      pageTable([
        labelRow("גוף תוכן", "פתיח למשימה."),
        ...questionRows(1, "שאלה פתוחה", [
          p('<iframe src="https://www.youtube.com/embed/ysz5S6PUM-U"></iframe>'),
          p("איזו תחושה מעורר הסרטון?"),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      contentPresentations: ["video"],
      contentTextIncludes: [
        "צפו בסרטון המצורף.",
        "https://www.youtube.com/embed/ysz5S6PUM-U",
      ],
      contentTextExcludes: ["<iframe"],
      questionTextIncludes: ["איזו תחושה מעורר הסרטון?"],
      questionTextExcludes: ["youtube.com/embed", "<iframe"],
      renderedIncludes: ["youtube.com/embed/ysz5S6PUM-U", "<iframe"],
      moduleXmlExcludes: ["word-question-video-source"],
    },
  },
  {
    name: "17h-video-source-and-leading-instruction-move-to-page-content",
    rels: { rId1: "https://www.youtube.com/watch?v=aqz-KE-bpKQ" },
    blocks: [
      pageTable([
        labelRow("גוף תוכן", "לפניכם סרטון קצר המציג את חיי המשורר בעיר."),
        ...questionRows(1, "חד ברירה", [
          p("צפו בסרטון בין הדקות 00:40-01:40 ושימו לב לתחושת הזרות."),
          p("כיצד מתוארת חווייתו של המשורר בעיר?"),
          optionParagraph("א. תחושת שייכות מלאה."),
          optionParagraph("ב. תחושת בדידות וזרות.", { highlight: "yellow" }),
        ], [
          labelRow("קישור למקור", [hyperlink("הסרטון", "rId1")]),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      contentPresentations: ["video"],
      contentTextIncludes: [
        "לפניכם סרטון קצר",
        "צפו בסרטון בין הדקות 00:40-01:40",
        "youtube.com/watch?v=aqz-KE-bpKQ",
      ],
      questionTextIncludes: ["כיצד מתוארת חווייתו של המשורר בעיר?"],
      questionTextExcludes: ["צפו בסרטון בין הדקות"],
      renderedIncludes: ["video.png", "youtube.com/embed/aqz-KE-bpKQ", "<iframe"],
      moduleXmlExcludes: ["word-question-video-source"],
    },
  },
  {
    name: "17i-inline-bullets-break-into-separate-lines",
    blocks: [
      pageTable([
        labelRow("גוף תוכן", "● אברהם יצא לדרך ● קין נע ונד ● עם ישראל הלך במדבר"),
        ...questionRows(1, "שאלה פתוחה", "מה משותף לדמויות?"),
      ]),
    ],
    expect: {
      questions: 1,
      contentTextIncludes: [
        "● אברהם יצא לדרך\n● קין נע ונד\n● עם ישראל הלך במדבר",
      ],
      renderedIncludes: [
        "● אברהם יצא לדרך</p>",
        "● קין נע ונד</p>",
        "● עם ישראל הלך במדבר</p>",
      ],
    },
  },
  {
    name: "17j-parenthesized-production-note-is-removed-from-question",
    blocks: [
      pageTable([
        labelRow("גוף תוכן", "קראו את הבית הראשון."),
        ...questionRows(1, "סימון מילים", [
          p("סמנו את האנאפורות המופיעות בבית הראשון:"),
          p('(לצוות המודל: מילה חמה על "אנאפורות" - המילים החוזרות בתחילת שורה)'),
          markedParagraph([{ text: "כולנו זקוקים" }, " לחסד, ", { text: "כולנו זקוקים" }, " למגע."]),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      questionTextIncludes: ["סמנו את האנאפורות", "כולנו זקוקים"],
      questionTextExcludes: ["לצוות המודל", "מילה חמה"],
      renderedExcludes: ["לצוות המודל", "מילה חמה"],
    },
  },
  {
    name: "18-text-url",
    blocks: [pageTable([labelRow("גוף תוכן", "קישור בטקסט https://example.org/a/b?x=1"), ...questionRows(1, "שאלה פתוחה", "מה מופיע בקישור?")])],
    expect: { serializedIncludes: "https://example.org/a/b?x=1" },
  },
  {
    name: "19-long-word",
    blocks: [pageTable([labelRow("גוף תוכן", `מילהארוכהמאודמאודמאודמאודמאודמאודמאודמאודמאודמאודמאודמאוד`), ...questionRows(1, "שאלה פתוחה", "האם הטקסט נשאר קריא?")])],
    expect: { questions: 1 },
  },
  {
    name: "20-broken-hebrew-spacing",
    blocks: [pageTable([labelRow("גוף תוכן", "ז ה ט ק ס ט ש ב ו ר"), ...questionRows(1, "שאלה פתוחה", "מה נשבר?")])],
    expect: { issuePrefixesPresent: ["broken-spacing-page"] },
  },
  {
    name: "21-ai-disclosure",
    blocks: [pageTable([labelRow("גוף תוכן", "שימוש AI."), ...questionRows(1, "שאלה פתוחה", "סמנו: לא השתמשתי בבינה מלאכותית")])],
    expect: { issuePrefixesPresent: ["ai-disclosure-review"] },
  },
  {
    name: "22-inline-response-template",
    blocks: [pageTable([labelRow("גוף תוכן", "תבנית תשובה."), ...questionRows(1, "שאלה פתוחה עם תבנית", "ענו על השאלה. תשובה: ______ נימוק: ______")])],
    expect: { responseTemplate: true },
  },
  {
    name: "23-open-no-template",
    blocks: [pageTable([labelRow("גוף תוכן", "פתוחה רגילה."), ...questionRows(1, "שאלה פתוחה", "ענו במילים שלכם.")])],
    expect: { questions: 1 },
  },
  {
    name: "24-body-content-label-like-text",
    blocks: [pageTable([labelRow("גוף תוכן", "תוספת גוף תוכן לשאלה 4 בלי שזה יהפוך לתווית"), ...questionRows(4, "סימון מילים", [markedParagraph(["סמנו ", { text: "מילה" }])])])],
    expect: { questions: 1, contentBlocksAtLeast: 1 },
  },
  {
    name: "25-empty-page",
    blocks: [pageTable([tr([tc(" "), tc(" ")])])],
    expect: { issuePrefixesPresent: ["no-pages"] },
  },
  {
    name: "26-multiple-page-tables",
    blocks: [
      pageTable([labelRow("כותרת", "עמוד 1"), labelRow("גוף תוכן", "פתיח"), ...questionRows(1, "שאלה פתוחה", "שאלה 1")]),
      pageTable([labelRow("כותרת", "עמוד 2"), labelRow("גוף תוכן", "המשך"), ...questionRows(2, "שאלה פתוחה", "שאלה 2")]),
    ],
    expect: { pages: 2, questions: 2 },
  },
  {
    name: "26b-legacy-question-only-page-merges-back",
    blocks: [
      pageTable([labelRow("כותרת", "עמוד תוכן"), labelRow("גוף תוכן", "פתיח"), ...questionRows(1, "שאלה פתוחה", "שאלה 1")]),
      pageTable([...questionRows(2, "שאלה פתוחה", "שאלה 2 ללא תוכן עמוד נפרד")]),
    ],
    expect: { pages: 1, questions: 2 },
  },
  {
    name: "27-open-table-template",
    blocks: [pageTable([labelRow("גוף תוכן", "טבלה פתוחה."), ...questionRows(1, "טבלה פתוחה", [p("מלאו בטבלה."), nestedPairs([["עמודה א", "עמודה ב"], ["תשובה", "______"]])])])],
    expect: { questions: 1 },
  },
  {
    name: "28-nested-table-unsupported-prompt",
    blocks: [pageTable([labelRow("גוף תוכן", "גרירה לתמונה."), ...questionRows(1, "גרירה לתוך תמונה", [p("הביטו בטבלה."), nestedPairs([["אזור", "טקסט"]])])])],
    expect: { questions: 1, promptHtmlIncludesTable: true, issuePrefixesPresent: ["unsupported-question-type"] },
  },
  {
    name: "29-placeholder-question-type",
    blocks: [pageTable([labelRow("גוף תוכן", "סוג חסר."), ...questionRows(1, "בחר פריט.", "מה הסוג?")])],
    expect: { issuePrefixesPresent: ["question-type-missing"] },
  },
  {
    name: "30-inline-dash-number-and-type",
    blocks: [pageTable([labelRow("גוף תוכן", "שורה inline"), inlineLabelRow("מספר שאלה", "1", "-"), inlineLabelRow("סוג שאלה", "שאלה פתוחה", "："), inlineLabelRow("תוכן השאלה", "שאלה בתווית inline", "-")])],
    expect: { questions: 1, issuePrefixesAbsent: ["question-text-missing"] },
  },
  {
    name: "31-word-comment-tooltip",
    comments: { 0: "הסבר שיוצג כ-tooltip במודל" },
    blocks: [
      pageTable([
        labelRow("גוף תוכן", "בדיקת הערות Word"),
        ...questionRows(1, "שאלה פתוחה", [p([run("הסבירו את המושג "), commentedRun("כורש", 0), run(".")])]),
      ]),
    ],
    expect: {
      questions: 1,
      serializedIncludes: "הסבר שיוצג כ-tooltip במודל",
      renderedIncludes: ["lesson-embed__tooltip", "data-tooltip="],
    },
  },
  {
    name: "31b-internal-production-comment-is-not-tooltip",
    comments: { 0: "ניקול איקון קבוע" },
    blocks: [
      pageTable([
        labelRow("גוף תוכן", "בדיקת הערת הפקה"),
        ...questionRows(1, "שאלה פתוחה", [
          p([run("ענו על "), commentedRun("שאלת הבגרות", 0), run(".")]),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      serializedExcludes: ["ניקול איקון קבוע"],
      renderedExcludes: ["data-tooltip=\"ניקול איקון קבוע\""],
    },
  },
  {
    name: "32-bracket-template",
    blocks: [
      p("שם היחידה: עזרא ונחמיה"),
      p("שם השיעור: הצהרת כורש"),
      p("סוג שיעור: עיון וניתוח"),
      p("[עמוד 1]"),
      p("[טקסט]"),
      p("הצהרת כורש"),
      p("בשיעור זה נכיר את הרקע לשיבת ציון ואת משמעות ההצהרה."),
      p("[שאלה פתוחה]"),
      p("מה לדעתכם הייתה המשמעות של הצהרת כורש עבור העם היושב בגלות?"),
      p("[עמוד 2]"),
      p("[רב ברירה]"),
      p("מי פרסם את ההצהרה?"),
      optionParagraph("א. נבוכדנצר"),
      optionParagraph("ב. כורש", true),
      optionParagraph("ג. דריווש"),
    ],
    expect: {
      sourceFormat: "bracket",
      pages: 2,
      questions: 2,
      contentBlocksAtLeast: 2,
      serializedIncludes: "הצהרת כורש",
    },
  },
  {
    name: "33-bracket-source-link",
    blocks: [
      p("שם היחידה: מקורות מידע"),
      p("שם השיעור: קריאת מקור"),
      p("[עמוד 1]"),
      p("[מקור]"),
      p("קראו את המקור המצורף."),
      p("https://example.com/source-page"),
      p("[שאלה פתוחה]"),
      p("מה הטענה המרכזית במקור?"),
    ],
    expect: {
      sourceFormat: "bracket",
      pages: 1,
      questions: 1,
      contentBlockKinds: ["source"],
      serializedIncludes: "https://example.com/source-page",
    },
  },
  {
    name: "34-bracket-all-template-question-types",
    blocks: [
      p("שם היחידה: בדיקת סוגי שאלות"),
      p("שם השיעור: כל הרשימה מהתבנית"),
      p("[עמוד 1]"),
      p("[חד ברירה]"),
      p("בחרו תשובה אחת."),
      optionParagraph("א. לא"),
      optionParagraph("ב. כן", true),
      p("[רב ברירה]"),
      p("בחרו את כל התשובות המתאימות."),
      optionParagraph("א. תשובה א", true),
      optionParagraph("ב. תשובה ב", true),
      optionParagraph("ג. תשובה ג"),
      p("[סקר]"),
      p("מה דעתכם?"),
      optionParagraph("1. מסכים"),
      optionParagraph("2. לא מסכים"),
      p("[פתוחה]"),
      p("כתבו תשובה קצרה."),
      p("[השלמת מילים חסרות]"),
      markedParagraph(["השלימו את ", { text: "המילה" }, "."]),
      p("[התאמה בין פריטים]"),
      p("התאימו בין פריטים."),
      p("[סימון מילים]"),
      markedParagraph(["סמנו את ", { text: "המילים" }, " המתאימות."]),
      p("[סידור פריטים]"),
      p("פריט ראשון"),
      p("פריט שני"),
      p("[לוח פתקים]"),
      p("כתבו פתק עם מחשבה אחת."),
      p("[פורום]"),
      p("כתבו תגובה בפורום."),
      p("[ענן מילים]"),
      p("כתבו מילה אחת שמסכמת את השיעור."),
    ],
    expect: {
      sourceFormat: "bracket",
      questions: 11,
      questionTypes: [
        "חד ברירה",
        "רב ברירה",
        "סקר",
        "שאלה פתוחה",
        "השלמת מילים חסרות",
        "התאמה",
        "סימון מילים",
        "סידור פריטים",
        "לוח פתקים",
        "פורום",
        "ענן מילים",
      ],
      serializedIncludes: "\"activityKind\":\"wordCloud\"",
    },
  },
  {
    name: "34b-bracket-bible-content-presentations",
    blocks: [
      p("שם היחידה: עזרא"),
      p("שם השיעור: הצהרת כורש"),
      p("[עמוד 1]"),
      p("[כותרת עמוד]"),
      p("עזרא פרק א"),
      p("[פסוקים]"),
      p("א וּבִשְׁנַת אַחַת לְכוֹרֶשׁ מֶלֶךְ פָּרַס."),
      p("[פרשנות]"),
      p("רש״י: בשנת אחת למלכותו."),
      p("[שאלה למחשבה]"),
      p("חשבו מה מלמד הפסוק על תפקידו של כורש."),
      p("[סיכום]"),
      p("נסכם את הרעיונות המרכזיים שלמדנו."),
      p("[סרטון]"),
      p("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
      p("[קישור]"),
      p("https://example.com/ezra-source"),
      p("[שאלה פתוחה]"),
      p("מהי משמעות ההצהרה?"),
    ],
    renderDesignProfile: "bible",
    expect: {
      sourceFormat: "bracket",
      pages: 1,
      questions: 1,
      contentPresentations: [
        "pageTitle",
        "scripture",
        "styledText",
        "thought",
        "summary",
        "video",
        "pageBody",
      ],
      roundTripContentPresentations: [
        "pageTitle",
        "scripture",
        "styledText",
        "thought",
        "summary",
        "video",
        "pageBody",
      ],
      renderedIncludes: [
        "word-bible-page-title",
        "word-bible-scripture",
        "word-bible-styled-text",
        "word-bible-thought",
        "word-bible-summary",
        "word-bible-video",
        "word-bible-body",
      ],
    },
  },
  {
    name: "34c-bracket-toshba-authoring-variants",
    blocks: [
      p("[פתיח]"),
      p("נושא: ברכות"),
      p("מספר שיעור: 2"),
      p("שם שיעור: ברכות על פירות וירקות"),
      p("משניות נלמדות בשיעור: משנה ברכות פרק ו, משנה ב"),
      p("[כותרת מקטע]"),
      p("איך אומרים תודה?"),
      p("[הזמנה ללמידה]"),
      p("[טקסט]"),
      p("פתיח לימודי שחייב להישמר לפני תגית העמוד הראשונה."),
      p("[סרטון]"),
      p("צפו בסרטון הבא."),
      p("https://f.io/example-video"),
      p("[סקר]"),
      p("בתחילת השיעור פגשנו את תמר ויונתן."),
      p("מי מהם בירך באופן מדויק יותר?"),
      p("תמר", { list: true }),
      p("יונתן", { list: true }),
      p("[מקור משנה]"),
      p("בֵּרַךְ עַל פֵּרוֹת הָאִילָן בּוֹרֵא פְּרִי הָאֲדָמָה - יָצָא."),
      p("[ פרוש משנת רפאל]"),
      p("עיקר האילן הוא מן הארץ, ולכן יצא בדיעבד."),
      p("[סימון טקסט]"),
      p("סמנו את המקרים בירוק ואת הדין בצהוב."),
      p("מקרה ראשון - דין ראשון"),
      p("[התאמה]"),
      p("התאימו בין המקרה לבין הדין."),
      p("מקרה א- יצאה", { list: true }),
      p("מקרה ב- לא יצא", { list: true }),
      p("מקרה ג - יצאה", { list: true }),
      p("[מושגים]"),
      p("בדיעבד - לאחר מעשה."),
      p("[התאמה]"),
      p("התאימו בין המקרים לדינים."),
      tbl([
        tr([tc("מקרה"), tc("דין")]),
        tr([tc("מקרה ראשון"), tc("יצא")]),
        tr([tc("מקרה שני"), tc("לא יצא")]),
      ]),
      p("[נכון או לא נכון]"),
      p("סמנו ליד כל היגד אם הוא נכון או לא נכון."),
      p("היגד ראשון    נכון", { list: true }),
      p("היגד שני    לא נכון", { list: true }),
      p("[עמוד 5]"),
      p("[שאלה פתוחה]"),
      p("השלימו את המשפט הבא:"),
      p("הברכה של ______ טובה יותר."),
      p("[שאלת פתוחה]"),
      p("הסבירו מדוע ברכה מפורטת עדיפה."),
      p("בשיעור הבא נמשיך ללמוד על הברכות."),
    ],
    renderDesignProfile: "toshba",
    expect: {
      sourceFormat: "bracket",
      pages: 2,
      questions: 7,
      contentPresentations: [
        "segmentTitle",
        "instructions",
        "pageBody",
        "mishnaSource",
        "mishnaCommentary",
        "concept",
      ],
      roundTripContentPresentations: [
        "segmentTitle",
        "mishnaCommentary",
        "concept",
      ],
      contentTextIncludes: [
        "פתיח לימודי שחייב להישמר",
        "https://f.io/example-video",
        "עיקר האילן הוא מן הארץ",
        "בשיעור הבא נמשיך ללמוד",
      ],
      questionTypes: [
        "סקר",
        "MOE Marker",
        "התאמה",
        "שאלה פתוחה",
      ],
      questionTextIncludes: [
        "מי מהם בירך באופן מדויק יותר",
        "הסבירו מדוע ברכה מפורטת עדיפה",
      ],
      pairCounts: [3, 2, 2],
      optionCounts: [2],
      responseTemplateIncludes: ["הברכה של ______ טובה יותר"],
      responseTemplateExcludes: ["הסבירו מדוע ברכה מפורטת עדיפה"],
      moduleXmlIncludes: [
        "<responseformat>editor</responseformat>",
        "<table",
        "הברכה של:",
        "טובה יותר:",
      ],
      moduleXmlExcludes: [
        '<responsetemplate format="html"><text><![CDATA[<p',
        "הברכה של ______",
      ],
      renderedIncludes: [
        "word-toshba-instructions",
        "word-toshba-body",
        "word-toshba-mishna",
        "word-toshba-mishna-commentary",
        "word-toshba-concept",
        "https://f.io/example-video",
      ],
    },
  },
  {
    name: "34c1-bracket-open-completion-table-becomes-response-template",
    blocks: [
      p("[עמוד 1]"),
      p("[שאלה פתוחה]"),
      p('השלימו את הכאמד"ט בסיפא של המשנה'),
      tbl([
        tr([tc("אומר"), tc("מקרה"), tc("דין")]),
        tr([tc("[תנא קמא] -"), tc("על הירקות"), tc("")]),
        tr([tc("רבי יהודה"), tc(""), tc("")]),
      ]),
    ],
    renderDesignProfile: "toshba",
    expect: {
      sourceFormat: "bracket",
      pages: 1,
      questions: 1,
      questionTextIncludes: ['השלימו את הכאמד"ט'],
      promptHtmlExcludes: ["<table"],
      responseTemplateIncludes: ["<table", "אומר", "על הירקות"],
      moduleXmlIncludes: [
        "<responseformat>editor</responseformat>",
        "<table",
        "[תנא קמא] -",
        "על הירקות",
        "רבי יהודה",
      ],
      moduleXmlExcludes: ["שורה 1:", "עמודה 1:"],
      renderedIncludes: ["<table", "על הירקות"],
    },
  },
  {
    name: "34c2-bracket-toshba-semantic-content-and-single-use-headings",
    blocks: [
      p("[עמוד 1]"),
      p("[כותרת מקטע]"),
      p("ברכות על פירות וירקות"),
      p("פתיח רגיל שאינו אמור לקבל עיצוב של כותרת."),
      p([run("מחלוקת", { color: "0000ff", bold: true })]),
      p("הסבר רגיל שמופיע אחרי כותרת כחולה."),
      p("[כותרת משנה]"),
      p("מקור מן התלמוד"),
      p("ציטוט שמופיע אחרי כותרת המשנה ואינו כותרת נוספת."),
      p("[מושגים]"),
      p("בדיעבד - לאחר מעשה."),
      p("[משנת רפאל]"),
      p("פירוש משנת רפאל למשנה."),
      p("[פרשנות ראשונים]"),
      p("פירוש של אחד הראשונים."),
      p("[פרשנות אחרונים]"),
      p("פירוש של אחד האחרונים."),
    ],
    renderDesignProfile: "toshba",
    expect: {
      sourceFormat: "bracket",
      pages: 1,
      questions: 0,
      contentPresentationCounts: {
        segmentTitle: 1,
        sectionTitle: 2,
        pageBody: 3,
        concept: 1,
        mishnaCommentary: 1,
        earlyCommentary: 1,
        lateCommentary: 1,
      },
      roundTripContentPresentations: [
        "segmentTitle",
        "sectionTitle",
        "concept",
        "mishnaCommentary",
        "earlyCommentary",
        "lateCommentary",
      ],
      roundTripContentPresentationsAbsent: ["pageTitle"],
      renderedIncludes: [
        "word-toshba-segment-title",
        "word-toshba-section-title",
        "word-toshba-concept",
        "word-toshba-mishna-commentary",
        "word-toshba-early-commentary",
        "word-toshba-late-commentary",
      ],
    },
  },
  {
    name: "34c3-bracket-toshba-complete-design-components",
    blocks: [
      p("[פתיח]"),
      p("נושא: שבת"),
      p("מספר שיעור: 4"),
      p("שם שיעור: מלאכות שבת"),
      p("משניות נלמדות בשיעור: משנה שבת פרק ז משנה ב"),
      p("[עמוד 1]"),
      p("[כותרת עמוד]"),
      p("מלאכות שבת"),
      p("[אסיף]"),
      p("כתבו מה התחדש לכם בשיעור."),
      p("[שאלת בגרות לתרגול]"),
      p("הסבירו את העיקרון העולה מן המשנה."),
      p("[העמקה]"),
      p("עיינו במקור המורחב והשוו אותו למשנה."),
      p("[לסיכום]"),
      p("בשיעור הכרנו את אבות המלאכה ואת משמעותם."),
    ],
    renderDesignProfile: "toshba",
    expect: {
      sourceFormat: "bracket",
      pages: 2,
      questions: 0,
      contentPresentationCounts: {
        pageTitle: 1,
        gather: 1,
        practiceExam: 1,
        deepening: 1,
        summary: 1,
      },
      roundTripContentPresentations: [
        "pageTitle",
        "gather",
        "practiceExam",
        "deepening",
        "summary",
      ],
      renderedIncludes: [
        "word-toshba-page-title",
        "word-toshba-gather",
        "word-toshba-practice-exam",
        "word-toshba-deepening",
        "word-toshba-summary",
        "https://lomdot.education.gov.il/sulamot/toshba/8b.png",
        "#52803C",
        "לסיכום",
      ],
    },
  },
  {
    name: "34d-bracket-content-comment-tooltip",
    comments: {
      0: "ראש ישיבת הר ברכה ומחבר סדרת פניני הלכה",
    },
    blocks: [
      p("[עמוד 1]"),
      p("[פרשנות אחרונים]"),
      p([
        commentedRun("הרב אליעזר מלמד", 0),
        run(" מסביר את משמעות הברכה."),
      ]),
      p("[שאלה פתוחה]"),
      p("מהי משמעות הברכה?"),
    ],
    renderDesignProfile: "toshba",
    expect: {
      sourceFormat: "bracket",
      pages: 1,
      questions: 1,
      serializedIncludes: "ראש ישיבת הר ברכה",
      renderedIncludes: [
        "word-toshba-late-commentary",
        "lesson-embed__tooltip",
        "data-tooltip=",
        "ראש ישיבת הר ברכה",
      ],
    },
  },
  {
    name: "34d1-overlapping-content-tooltips-do-not-corrupt-attributes",
    comments: {
      0: "הערת הפקה שמזכירה את שלמה בתוך הטקסט שלה",
      1: "הסבר על שלמה",
    },
    blocks: [
      p("[עמוד 1]"),
      p("[טקסט]"),
      p([
        commentedRun("תיאור בניית המקדש הראשון בידי", 0),
        run(" "),
        commentedRun("שלמה", 1),
        run("."),
      ]),
      p("[שאלה פתוחה]"),
      p("מה ניתן ללמוד מן ההשוואה?"),
    ],
    renderDesignProfile: "bible",
    expect: {
      sourceFormat: "bracket",
      pages: 1,
      questions: 1,
      renderedIncludes: [
        "data-tooltip=\"הסבר על שלמה\"",
      ],
      renderedExcludes: [
        "data-tooltip=\"הערת הפקה שמזכירה את שלמה בתוך הטקסט שלה\"",
        "title=\"הערת הפקה שמזכירה את <span",
        "data-tooltip=\"הערת הפקה שמזכירה את <span",
      ],
    },
  },
  {
    name: "34d1a-editorial-and-media-comments-are-not-tooltips",
    comments: {
      0: "צריך למחוק את התמונה ולהוסיף סרטון אחר כך",
      1: "https://drive.google.com/file/d/example/view",
      2: "מילה חמה: הרב יום טוב ליפמן הלר היה מפרש חשוב של המשנה",
    },
    blocks: [
      p("[עמוד 1]"),
      p("[טקסט]"),
      p([
        commentedRun("הערת הפקה", 0),
        run(" "),
        commentedRun("קישור מדיה", 1),
        run(" "),
        commentedRun("הרב יום טוב ליפמן הלר", 2),
      ]),
    ],
    renderDesignProfile: "toshba",
    expect: {
      sourceFormat: "bracket",
      pages: 1,
      serializedIncludes: "הרב יום טוב ליפמן הלר היה מפרש חשוב של המשנה",
      serializedExcludes: [
        "צריך למחוק את התמונה",
        "https://drive.google.com/file/d/example/view",
        "מילה חמה:",
      ],
      roundTripContentPresentations: ["pageBody"],
      roundTripSerializedIncludes: ["הרב יום טוב ליפמן הלר היה מפרש חשוב של המשנה"],
      renderedIncludes: ["data-tooltip=\"הרב יום טוב ליפמן הלר היה מפרש חשוב של המשנה\""],
    },
  },
  {
    name: "34d1b-toshba-quoted-subtitle-and-attribution-render-as-one-source",
    blocks: [
      p("[עמוד 1]"),
      p("[כותרת מקטע]"),
      p("מבוא"),
      p("[כותרת משנה]"),
      p('כל הנהנה מהעולם הזה בלא ברכה, כאילו גוזל לקב\"ה ולכנסת ישראל\"'),
      p('(תלמוד בבלי, מסכת ברכות ל\"ה ע\"ב).'),
    ],
    renderDesignProfile: "toshba",
    expect: {
      sourceFormat: "bracket",
      pages: 1,
      questions: 0,
      contentPresentationCounts: {
        segmentTitle: 1,
        mishnaSource: 1,
        sectionTitle: 0,
      },
      roundTripContentPresentations: ["segmentTitle", "mishnaSource"],
      renderedIncludes: [
        "word-toshba-mishna",
        "כל הנהנה מהעולם הזה בלא ברכה",
        "תלמוד בבלי",
      ],
    },
  },
  {
    name: "34d1c-toshba-authoring-aliases-inline-page-and-recording",
    blocks: [
      p("[עמוד 1]"),
      p("[יש לי מושג]"),
      p("בדיעבד - לאחר מעשה."),
      p("[פירוש ראשונים]"),
      p("פירוש של אחד הראשונים."),
      p("[שאלת תאור]"),
      p("פסקת מעבר שאינה שאלה."),
      p("[חד בררה]"),
      p("מהי התשובה הנכונה?"),
      optionParagraph("א. תשובה נכונה", true),
      optionParagraph("ב. מסיח"),
      p("[שאלה פתוחה]"),
      p("משפט אחרון בעמוד הראשון [עמוד 2]"),
      p("[הקלטה]"),
      p("הקליטו את עצמכם קוראים את המשנה והעלו את הקובץ."),
    ],
    renderDesignProfile: "toshba",
    expect: {
      sourceFormat: "bracket",
      pages: 2,
      questions: 3,
      questionTypes: ["חד ברירה", "שאלה פתוחה", "הקלטה"],
      contentPresentations: ["concept", "earlyCommentary", "pageBody"],
      contentTextIncludes: ["פסקת מעבר שאינה שאלה"],
      questionTextIncludes: ["משפט אחרון בעמוד הראשון"],
      moduleXmlIncludes: [
        "<responseformat>editorfilepicker</responseformat>",
        "<attachments>1</attachments>",
        "<attachmentsrequired>1</attachmentsrequired>",
      ],
    },
  },
  {
    name: "34d2-bracket-true-false-answer-after-line-break",
    blocks: [
      p("[עמוד 1]"),
      p("[נכון / לא נכון]"),
      p("היגד ראשון נשמר באותה שורה. נכון"),
      p([
        run("היגד שני נשמר לפני ירידת שורה."),
        lineBreak(),
        run("לא נכון"),
      ]),
    ],
    renderDesignProfile: "toshba",
    expect: {
      sourceFormat: "bracket",
      pages: 1,
      questions: 1,
      questionTypes: ["נכון או לא נכון"],
      pairCounts: [2],
      questionTextIncludes: ["קבעו אם כל היגד נכון או לא נכון"],
      questionTextExcludes: ["היגד ראשון", "היגד שני"],
      renderedIncludes: [
        "היגד ראשון נשמר באותה שורה",
        "היגד שני נשמר לפני ירידת שורה",
      ],
    },
  },
  {
    name: "34e-bracket-toshba-without-page-markers-and-sdt",
    images: {
      rIdImage1: {
        target: "media/image1.png",
        base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      },
    },
    blocks: [
      p("[פתיח]"),
      p("[כותרת מקטע]"),
      p("עמוד ראשון ללא תג עמוד"),
      p("[טקסט]"),
      p("תוכן לימודי לפני התמונה."),
      imageParagraph("rIdImage1", "איור לימודי"),
      p("[מיון]"),
      p("מיינו את הפריטים לפי הקטגוריה המתאימה."),
      sdt([
        tbl([
          tr([tc("פירות הארץ"), tc("ירקות")]),
          tr([
            tc([p("אפונה"), p("עגבניות")]),
            tc([p("כרוב"), p("חסה")]),
          ]),
        ]),
      ]),
      p("לאחר שהבנו את החלוקה, נעבור לנושא הבא."),
      p("[כותרת מקטע]"),
      p("עמוד שני ללא תג עמוד"),
      p("[שאלת רב ברירה]"),
      p("איזו ברכה מתאימה?"),
      optionParagraph("א. תשובה ראשונה", true),
      optionParagraph("ב. תשובה שנייה"),
      p("[שאלות פתוחות]"),
      p("מה למדתם מן המקור?"),
      p("כיצד תיישמו את הרעיון?"),
    ],
    renderDesignProfile: "toshba",
    expect: {
      sourceFormat: "bracket",
      pages: 2,
      questions: 4,
      pairCounts: [4],
      optionCounts: [2],
      contentTextIncludes: [
        "תוכן לימודי לפני התמונה",
        "לאחר שהבנו את החלוקה",
      ],
      questionTextExcludes: [
        "לאחר שהבנו את החלוקה",
        "[שאלות פתוחות]",
      ],
      serializedIncludes: "embeddedImages",
      renderedIncludes: ["data:image/png;base64,", "איור לימודי"],
      roundTripEmbeddedImageCount: 1,
    },
  },
  {
    name: "35-freeform-ezra-like-marked-document",
    rels: { rId1: "https://example.com/source-ezra" },
    blocks: [
      p([run("שיעור 1: פתיחה לעזרא", { bold: true })]),
      p("פתיח כללי שמופיע לפני סימון העמודים הישנים."),
      p([run("פתיחה", { highlight: "green", bold: true })]),
      p("קטע תוכן רגיל שנשאר בדף התוכן."),
      p("(רב ברירה)"),
      p("סמנו אילו מהספרים הבאים שייכים לכתובים:"),
      p([run("תהלים", { color: "980000" })]),
      p("ישעיהו"),
      p([run("משלי", { color: "980000" })]),
      p([run("מקור", { highlight: "green", bold: true })]),
      hyperlink("קישור מקור", "rId1"),
      p("(שאלה פתוחה)"),
      p("מדוע חשוב לקרוא את ההצהרה בהקשר ההיסטורי?"),
      p([run("התשובה צריכה להתייחס לרקע ההיסטורי.", { color: "0000ff" })]),
    ],
    expect: {
      sourceFormat: "freeform",
      pages: 3,
      questions: 2,
      contentBlocksAtLeast: 3,
      questionTypes: ["רב ברירה", "שאלה פתוחה"],
      serializedIncludes: "https://example.com/source-ezra",
      teacherAnswer: true,
      roundTripTeacherAnswerIncludes: ["התשובה צריכה להתייחס לרקע ההיסטורי"],
    },
  },
  {
    name: "36-freeform-true-false-and-table",
    blocks: [
      p("שיעור ישן עם צבעים"),
      p("פתיח קצר על מטרת השיעור."),
      p("הקטע הבא מגיע מתבנית ישנה ללא סימון [עמוד]."),
      p([run("בדיקת הבנה", { highlight: "green", bold: true })]),
      p("קראו את הפתיח וענו על השאלות."),
      p("סמנו נכון או לא נכון:"),
      p([run("ספר עזרא ונחמיה היו במקור ספר אחד. נכון/לא נכון", { color: "980000" })]),
      p("עברו למשימה הבאה."),
      p("התאימו בין הדמות לבין התפקיד:"),
      nestedPairs([
        ["כורש", "מלך פרס"],
        ["ששבצר", "נשיא יהודה"],
      ]),
    ],
    expect: {
      sourceFormat: "freeform",
      questions: 2,
      questionTypes: ["התאמה"],
      parsedPath: "pairs",
    },
  },
  {
    name: "37-freeform-grouped-thinking-question",
    blocks: [
      p("שיעור חשיבה"),
      p("פתיח כללי"),
      p([run("דיון מסכם", { highlight: "green", bold: true })]),
      p("תוכן העמוד לפני השאלה."),
      p("(שאלת חשיבה)"),
      p("שני פירושים מציגים שתי נקודות מבט:"),
      p("לפי פירוש אחד מדובר בייאוש."),
      p("לפי פירוש שני מדובר בציפייה."),
      p("חשבו על מצבים בחייכם:"),
      p("האם דחיתם דבר חשוב בגלל קושי?", { list: true }),
      p("האם חיכיתם לתנאים מושלמים?", { list: true }),
      p("איזו סיבה קשה יותר לשנות?", { list: true }),
      p("המשך תוכן העמוד שאינו חלק מן השאלה."),
    ],
    expect: {
      sourceFormat: "freeform",
      questions: 1,
      questionTypeSequence: ["שאלה פתוחה"],
      questionTextIncludes: ["האם דחיתם", "איזו סיבה"],
      questionTextExcludes: ["המשך תוכן העמוד"],
      promptHtmlIncludes: ["שני פירושים", "האם חיכיתם"],
      serializedIncludes: "המשך תוכן העמוד שאינו חלק מן השאלה",
    },
  },
  {
    name: "38-freeform-choice-followed-by-inline-open-answer",
    blocks: [
      p("שיעור בחירה ופתוחה"),
      p("פתיח"),
      p([run("בדיקת הבנה", { highlight: "green", bold: true })]),
      p("קטע תוכן"),
      p("(רב ברירה)"),
      p("מהי המטרה המרכזית?", { list: true }),
      p("מטרה א", { list: true }),
      p([run("מטרה ב", { color: "980000" })], { list: true }),
      p("מהו הביטוי המלמד על הבחירה? (תשובה: מי בכם)", { list: true }),
      p("(שאלה פתוחה)"),
      p("הסבירו את משמעות הביטוי.", { list: true }),
    ],
    expect: {
      sourceFormat: "freeform",
      questions: 3,
      questionTypeSequence: ["רב ברירה", "שאלה פתוחה", "שאלה פתוחה"],
      teacherAnswerIncludes: ["מי בכם"],
      questionTextExcludes: ["תשובה: מי בכם"],
    },
  },
  {
    name: "39-freeform-true-false-explicit-line-breaks",
    blocks: [
      p("שיעור נכון לא נכון"),
      p("פתיח"),
      p([run("האימפריה", { highlight: "green", bold: true })]),
      p("קראו את הקטע."),
      p("(משימת התאמה)"),
      p("סמנו נכון או לא נכון:"),
      p([
        run("משפט ראשון. "), run("נכון", { color: "980000" }), run("/לא נכון"), lineBreak(),
        run("משפט שני. נכון/"), run("לא נכון", { color: "980000" }), lineBreak(),
        run("משפט שלישי. "), run("נכון", { color: "980000" }), run("/לא נכון"),
      ]),
      p("(שאלה פתוחה)"),
      p("הסבירו משפט אחד."),
    ],
    expect: {
      sourceFormat: "freeform",
      questions: 2,
      pairCounts: [3],
      questionTextExcludes: ["משפט ראשון", "משפט שני"],
    },
  },
  {
    name: "40-freeform-sorting-table-multiple-cell-paragraphs",
    blocks: [
      p("שיעור מיון"),
      p("פתיח"),
      p([run("נבואות", { highlight: "green", bold: true })]),
      p("קראו והשוו."),
      p("המשפטים מופיעים בתוך תאי הטבלה."),
      p("(משימת גרירה)"),
      p("גררו כל משפט לנביא המתאים."),
      tbl([
        tr([tc("ישעיהו"), tc("ירמיהו")]),
        tr([
          tc([p("מבטיח בנייה"), p("מזכיר את כורש")]),
          tc([p("פונה לגולים"), p("קובע שבעים שנה"), p("דורש את שלום העיר")]),
        ]),
      ]),
      p("סיום קצר"),
    ],
    expect: {
      sourceFormat: "freeform",
      questions: 1,
      pairCounts: [5],
      questionTextExcludes: ["מבטיח בנייה", "פונה לגולים"],
    },
  },
  {
    name: "41-freeform-forum-heading-is-one-activity",
    blocks: [
      p("שיעור פורום"),
      p("פתיח"),
      p([run("פורום: למה המלך תומך?", { highlight: "green", bold: true })]),
      p("ראינו שהמלך נתן סמכות רחבה."),
      p("למה לדעתכם המלך פעל כך?", { list: true }),
      p("כיצד הדבר מסייע ליציבות השלטון?", { list: true }),
      p("מה הוא מרוויח מהוראת התורה?", { list: true }),
      p("שתפו את דעתכם בפורום.", { list: true }),
      p("קראו תגובה אחת והגיבו לה.", { list: true }),
    ],
    expect: {
      sourceFormat: "freeform",
      questions: 1,
      questionTypeSequence: ["פורום"],
      questionTextIncludes: ["למה לדעתכם", "קראו תגובה"],
      promptHtmlIncludes: ["ראינו שהמלך", "שתפו את דעתכם"],
    },
  },
  {
    name: "42-freeform-multiple-inline-answers-with-constraint",
    blocks: [
      p("שיעור תשובות משובצות"),
      p("פתיח"),
      p([run("תאריכים", { highlight: "green", bold: true })]),
      p("קטע מקור"),
      p("(שאלה פתוחה)"),
      p("מתי יצאו מבבל? (א' בניסן) מתי הגיעו לירושלים? (א' באב) כתבו תשובה קצרה (8 מילים).", { list: true }),
      p("(שאלה פתוחה)"),
      p("הסבירו מדוע התאריכים חשובים.", { list: true }),
      p("סיכום"),
    ],
    expect: {
      sourceFormat: "freeform",
      questions: 2,
      teacherAnswerIncludes: ["א' בניסן", "א' באב"],
      questionTextIncludes: ["(8 מילים)"],
      questionTextExcludes: ["(א' בניסן)", "(א' באב)"],
    },
  },
  {
    name: "43-adjacent-page-text-preserves-semantic-instructions",
    blocks: [
      p("שיעור איחוד תוכן"),
      p("פתיח"),
      p([run("עמוד תוכן", { highlight: "green", bold: true })]),
      p("פסקת תוכן ראשונה."),
      p("שימו לב לפרט הבא."),
      p("פסקת תוכן שנייה."),
      p("(שאלה פתוחה)"),
      p("מה למדתם?", { list: true }),
      p("(שאלה פתוחה)"),
      p("הסבירו בקצרה.", { list: true }),
    ],
    expect: {
      sourceFormat: "freeform",
      questions: 2,
      mergedContentBlockCountAtMost: 5,
      contentPresentations: ["pageTitle", "pageBody", "instructions"],
    },
  },
  {
    name: "44-freeform-bold-content-subheading-not-question",
    blocks: [
      p("שיעור כותרת פנימית"),
      p("פתיח"),
      p([run("רשימת העולים", { highlight: "green", bold: true })]),
      p("קראו את הרשימה."),
      p([run("מה בולט ברשימה?", { bold: true })]),
      p("הרשימה כוללת קבוצות שונות."),
      p("(שאלה פתוחה)"),
      p("מה אפשר להסיק מן הרשימה?", { list: true }),
      p("(שאלה פתוחה)"),
      p("נמקו את תשובתכם.", { list: true }),
    ],
    expect: {
      sourceFormat: "freeform",
      questions: 2,
      serializedIncludes: "מה בולט ברשימה?",
      questionTextExcludes: ["מה בולט ברשימה?"],
    },
  },
  {
    name: "45-freeform-repeated-choice-prompts-one-marker",
    blocks: [
      p("שיעור שתי בחירות"),
      p("פתיח"),
      p([run("בדיקה", { highlight: "green", bold: true })]),
      p("תוכן"),
      p("(רב ברירה)"),
      p("(רב ברירה)"),
      p("מהי האפשרות הראשונה?", { list: true }),
      p("א. תשובה א", { list: true }),
      p("ב. תשובה ב", { list: true }),
      p("מהי האפשרות השנייה?", { list: true }),
      p("א. תשובה ג", { list: true }),
      p("ב. תשובה ד", { list: true }),
    ],
    expect: {
      sourceFormat: "freeform",
      questions: 2,
      questionTypeSequence: ["רב ברירה", "רב ברירה"],
      optionCounts: [2, 2],
    },
  },
  {
    name: "46-freeform-gapfill-labeled-answer-hidden",
    blocks: [
      p("שיעור השלמה"),
      p("פתיח"),
      p([run("השלימו", { highlight: "green", bold: true })]),
      p("קטע תוכן"),
      p("(השלמת מילים חסרות)"),
      p("המלך ______ את העם.", { list: true }),
      p("תשובה: עודד"),
      p("(שאלה פתוחה)"),
      p("הסבירו את הפעולה.", { list: true }),
    ],
    expect: {
      sourceFormat: "freeform",
      questions: 2,
      missingWordCounts: [1],
      questionTextExcludes: ["תשובה: עודד"],
    },
  },
  {
    name: "47-freeform-filled-comparison-matrix-preserves-cells",
    blocks: [
      p("שיעור השוואת מקורות"),
      p("פתיח"),
      p([run("השוואה", { highlight: "green", bold: true })]),
      p("לפניכם השוואה בין שני מקורות."),
      p("הטבלה מכילה טקסט מלא ולא סימוני בחירה."),
      p("(משימת גרירה)"),
      p("גררו כל ציטוט למקור המתאים."),
      tbl([
        tr([tc(" "), tc("מקור ראשון"), tc("מקור שני")]),
        tr([
          tc("חומרי בנייה"),
          tc([p('"ציטוט ארוך על עצי ארזים"'), p("(מקור א)")]),
          tc("ציטוט אחר על אבנים"),
        ]),
        tr([tc("תחילת הבנייה"), tc("בשנה הרביעית החל לבנות"), tc("בשנה השנייה החלו לבנות")]),
      ]),
      p("סיום"),
    ],
    expect: {
      sourceFormat: "freeform",
      questions: 1,
      pairCounts: [4],
      serializedIncludes: "(מקור א)",
    },
  },
  {
    name: "48-freeform-standalone-teacher-answer-attaches-to-question",
    blocks: [
      p("שיעור תשובת מורה"),
      p("פתיח"),
      p([run("דיון", { highlight: "green", bold: true })]),
      p("תוכן העמוד לפני השאלה."),
      p("(שאלה פתוחה)"),
      p("מה ניתן ללמוד מן המקור?", { list: true }),
      p("(תשובה: ניתן ללמוד שהמדיניות השתנתה.)"),
      p("תוכן העמוד שאחרי השאלה."),
    ],
    expect: {
      sourceFormat: "freeform",
      questions: 1,
      questionTextIncludes: ["מה ניתן ללמוד מן המקור?"],
      questionTextExcludes: ["תשובה: ניתן ללמוד"],
      teacherAnswerIncludes: ["ניתן ללמוד שהמדיניות השתנתה"],
      serializedIncludes: "תוכן העמוד שאחרי השאלה.",
      moduleXmlIncludes: [
        '<graderinfo format="html">',
        "ניתן ללמוד שהמדיניות השתנתה",
        '<responsetemplate format="html"><text><![CDATA[]]></text></responsetemplate>',
      ],
    },
  },
  {
    name: "48b-freeform-inline-teacher-answer-with-trailing-period",
    blocks: [
      p("שיעור תשובה משובצת"),
      p("פתיח"),
      p([run("בדיקת רצף זמנים", { highlight: "green", bold: true })]),
      p("רקע קצר לפני השאלה."),
      p("(שאלה פתוחה)"),
      p("חשבו: כמה שנים עברו מטקס ייסוד ההיכל ועד נבואת חגי? (תשובה: 17).", { list: true }),
    ],
    expect: {
      sourceFormat: "freeform",
      questions: 1,
      questionTextIncludes: ["כמה שנים עברו מטקס ייסוד ההיכל ועד נבואת חגי?"],
      questionTextExcludes: ["תשובה: 17"],
      teacherAnswerIncludes: ["17"],
      moduleXmlIncludes: [
        '<graderinfo format="html">',
        "17",
        '<responsetemplate format="html"><text><![CDATA[]]></text></responsetemplate>',
      ],
    },
  },
  {
    name: "49-freeform-editorial-placeholder-is-not-content",
    blocks: [
      p("שיעור הערת עריכה"),
      p("פתיח"),
      p([run("עמוד ראשון", { highlight: "green", bold: true })]),
      p("תוכן לימודי שנשמר."),
      p("(מה שבאדום מופיע מראש)"),
      p("(שאלה פתוחה)"),
      p("מה הבנתם מן הקטע?", { list: true }),
    ],
    expect: {
      sourceFormat: "freeform",
      questions: 1,
      serializedIncludes: "תוכן לימודי שנשמר.",
      serializedExcludes: ["מה שבאדום מופיע מראש"],
    },
  },
  {
    name: "50-freeform-document-header-is-not-unit-name-or-content",
    blocks: [
      p('בס"ד'),
      p("שיעור עזרא"),
      p([run("פתיחה", { highlight: "green", bold: true })]),
      p("תוכן השיעור."),
      p("(שאלה פתוחה)"),
      p("מה למדתם מן השיעור?", { list: true }),
      p("המשך תוכן."),
    ],
    expect: {
      sourceFormat: "freeform",
      metaUnitNameExcludes: ['בס"ד'],
      serializedExcludes: ['בס"ד'],
      serializedIncludes: "תוכן השיעור.",
    },
  },
  {
    name: "51-freeform-read-and-drag-without-explicit-marker",
    blocks: [
      p("שיעור מיון ללא סימון סוג"),
      p("פתיח"),
      p([run("השוואה", { highlight: "green", bold: true })]),
      p("קטע מקור ראשון."),
      p("קטע מקור שני."),
      p("קראו שוב את המקורות וגררו כל משפט לעמודה הנכונה."),
      tbl([
        tr([tc("רק במקור א"), tc("בשני המקורות"), tc("רק במקור ב")]),
        tr([
          tc([p("משפט ראשון"), p("משפט שני")]),
          tc("משפט משותף"),
          tc("משפט אחרון"),
        ]),
      ]),
      p("הסבר מסכם אחרי המשימה."),
    ],
    expect: {
      sourceFormat: "freeform",
      questions: 1,
      questionTypeSequence: ["התאמה"],
      pairCounts: [4],
      questionTextIncludes: ["גררו כל משפט לעמודה הנכונה"],
      serializedIncludes: "הסבר מסכם אחרי המשימה.",
    },
  },
  {
    name: "52-freeform-context-sentence-before-unmarked-choice",
    blocks: [
      p("שיעור בחירה ללא סימון"),
      p("פתיח"),
      p([run("העולים", { highlight: "green", bold: true })]),
      p("קראו את הפסוקים."),
      p("עזרא לא עלה לבדו. מה משותף לכל העולים עם עזרא?", { list: true }),
      p("משפחות עשירות.", { list: true }),
      p([run("משפחות כהונה ולוויה.", { color: "980000" })], { list: true }),
      p("אנשי צבא.", { list: true }),
      p("מנהיגים פוליטיים.", { list: true }),
    ],
    expect: {
      sourceFormat: "freeform",
      questions: 1,
      questionTypeSequence: ["חד ברירה"],
      optionCounts: [4],
      questionTextIncludes: ["מה משותף לכל העולים עם עזרא?"],
    },
  },
  {
    name: "53-freeform-quote-question-marker",
    blocks: [
      p("שיעור שאלת ציטוט"),
      p("פתיח"),
      p([run("המקור", { highlight: "green", bold: true })]),
      p("קראו את פסוק יד."),
      p("(שאלת ציטוט)"),
      p("מתוך פסוק יד, צטטו את המילה המתארת את תפקיד הפיקוח. (לְבַקָּרָה)", { list: true }),
      p("הסבר אחרי השאלה."),
    ],
    expect: {
      sourceFormat: "freeform",
      questions: 1,
      questionTypeSequence: ["שאלה פתוחה"],
      questionTextIncludes: ["צטטו את המילה"],
      questionTextExcludes: ["לְבַקָּרָה"],
      teacherAnswerIncludes: ["לְבַקָּרָה"],
      serializedIncludes: "הסבר אחרי השאלה.",
    },
  },
  {
    name: "54-freeform-reading-instruction-after-choice-is-content",
    blocks: [
      p("שיעור גבול אחרי בחירה"),
      p("פתיח"),
      p([run("כספי המלך", { highlight: "green", bold: true })]),
      p("(רב ברירה)"),
      p("מאיפה הגיע הכסף? סמנו את כל התשובות הנכונות.", { list: true }),
      p([run("מכספי המלך.", { color: "980000" })], { list: true }),
      p([run("מתרומות העם.", { color: "980000" })], { list: true }),
      p("ממס כפוי.", { list: true }),
      p("קראו את פסוקים יז-יט.", { list: true }),
      p("המלך נתן הוראה ברורה בנוגע לכסף."),
      p("סמנו נכון או לא נכון:", { list: true }),
      p("הכסף שימש לעבודת המקדש. נכון", { list: true }),
    ],
    expect: {
      sourceFormat: "freeform",
      questions: 2,
      questionTextExcludes: ["קראו את פסוקים יז-יט"],
      serializedIncludes: "המלך נתן הוראה ברורה בנוגע לכסף.",
    },
  },
  {
    name: "55-freeform-direct-matching-table-keeps-first-row",
    blocks: [
      p("שיעור התאמה ישירה"),
      p("פתיח"),
      p([run("חסרים בבית השני", { highlight: "green", bold: true })]),
      p("(משימת גרירה)"),
      p("התאימו כל דבר שחסר להסברו."),
      tbl([
        tr([tc("שכינה"), tc("ענן הכבוד לא שרה על הבית.")]),
        tr([tc("רוח הקודש"), tc("הנבואה פסקה.")]),
        tr([tc("ארון ה'"), tc("קודש הקודשים עמד ריק.")]),
        tr([tc("אש"), tc("לא ירדה אש מהשמיים.")]),
        tr([tc("אורים ותומים"), tc("לא היה אפשר לשאול בה'.")]),
      ]),
    ],
    expect: {
      sourceFormat: "freeform",
      questions: 1,
      pairCounts: [5],
      questionTextIncludes: ["התאימו כל דבר שחסר להסברו"],
      questionTextExcludes: ["ענן הכבוד", "הנבואה פסקה"],
    },
  },
  {
    name: "56-freeform-direct-matching-table-skips-real-header",
    blocks: [
      p("שיעור סמכויות"),
      p("פתיח"),
      p([run("סמכויות עזרא", { highlight: "green", bold: true })]),
      p("(משימת גרירה)"),
      p("התאימו את הציטוט להסברו."),
      tbl([
        tr([tc("ציטוט"), tc("מהי הסמכות שהוא מקנה?")]),
        tr([tc("מנה שופטים ודיינים"), tc("למנות סמכות שיפוטית")]),
        tr([tc("תודיעו"), tc("ללמד את העם")]),
        tr([tc("הדין ייעשה"), tc("לאכוף את הדין")]),
      ]),
    ],
    expect: {
      sourceFormat: "freeform",
      questions: 1,
      pairCounts: [3],
      questionTextIncludes: ["התאימו את הציטוט להסברו"],
      questionTextExcludes: ["מהי הסמכות", "למנות סמכות"],
    },
  },
  {
    name: "57-freeform-two-column-category-table-preserves-all-items",
    blocks: [
      p("שיעור מיון לשתי קטגוריות"),
      p("פתיח"),
      p([run("הצהרת כורש", { highlight: "green", bold: true })]),
      p("(משימת גרירה)"),
      p("גררו כל פעולה לעמודה המתאימה."),
      tbl([
        tr([tc("התיר"), tc("לא התיר")]),
        tr([tc("לעלות לירושלים"), tc("להכריז עצמאות")]),
        tr([tc("לבנות את המקדש"), tc("להקים צבא")]),
        tr([tc("לקבל תרומות"), tc("")]),
      ]),
    ],
    expect: {
      sourceFormat: "freeform",
      questions: 1,
      pairCounts: [5],
      questionTextIncludes: ["גררו כל פעולה לעמודה המתאימה"],
      questionTextExcludes: ["לעלות לירושלים", "להקים צבא"],
    },
  },
  {
    name: "58-freeform-true-false-repeated-choices-without-line-break",
    blocks: [
      p("שיעור נכון לא נכון צפוף"),
      p("פתיח"),
      p([run("בדיקה", { highlight: "green", bold: true })]),
      p("(משימת התאמה)"),
      p("סמנו נכון או לא נכון:"),
      p([
        run("המשפט הראשון נכון. "), run("נכון", { color: "980000" }), run("/לא נכון   "),
        run("המשפט השני אינו נכון. נכון/"), run("לא נכון", { color: "980000" }),
      ]),
    ],
    expect: {
      sourceFormat: "freeform",
      questions: 1,
      pairCounts: [2],
      questionTextIncludes: ["סמנו נכון או לא נכון"],
      questionTextExcludes: ["המשפט הראשון", "המשפט השני"],
    },
  },
  {
    name: "59-bible-design-profile",
    renderDesignProfile: "bible",
    blocks: [pageTable([
      labelRow("כותרת", "עזרא - שיבת ציון"),
      labelRow("גוף תוכן", "פתיח לשיעור"),
      labelRow("כותרת", "עזרא א"),
      labelRow("גוף תוכן", "ובשנת אחת לכורש מלך פרס"),
      labelRow("כותרת", "דעת מקרא"),
      labelRow("גוף תוכן", "פירוש לדברי הכתוב"),
      labelRow("הנחיות", "חשבו מה מלמד הפסוק על התקופה."),
      labelRow("כותרת", "נסכם"),
      labelRow("גוף תוכן", "כורש התיר לעם לשוב לירושלים."),
      ...questionRows(1, "שאלה פתוחה", "הסבירו את משמעות הצהרת כורש."),
    ])],
    expect: {
      questions: 1,
      renderedIncludes: [
        "word-bible-page-title",
        "word-bible-scripture",
        "word-bible-styled-text",
        "word-bible-thought",
        "word-bible-summary",
        "word-bible-question",
        "#16818D",
        "#B85C00",
      ],
      moduleXmlExcludes: ["linear-gradient(to left, #d1d5db"],
    },
  },
  {
    name: "60-freeform-map-drag-source-fallback",
    renderDesignProfile: "bible",
    blocks: [
      p("עזרא 1 פרק א"),
      p("פתיח לשיעור."),
      p([run("האימפריה הפרסית", { highlight: "green", bold: true })]),
      p("קראו את קטע המידע והשלימו את המשימות."),
      p("(משימת גרירה במפה)"),
      p("התבוננו במפה וגררו את השמות למקומות הנכונים.", { list: true }),
      p("https://example.com/persian-map"),
    ],
    expect: {
      sourceFormat: "freeform",
      pages: 2,
      questions: 1,
      questionTypeSequence: ["גרירה לתוך תמונה"],
      serializedIncludes: "https://example.com/persian-map",
      renderedIncludes: [
        "word-bible-question-source",
        "<iframe",
        "https://example.com/persian-map",
        "התבוננו במפה וגררו את השמות למקומות הנכונים",
      ],
    },
  },
  {
    name: "61-literature-video-word-bank-table-matching",
    rels: {
      rId1: "https://www.youtube.com/watch?v=HCcTG6hdVVA",
    },
    blocks: [pageTable([
      labelRow("הנחיות", "קטע מהסרט והנחיות בזמן הצפייה."),
      labelRow("גוף תוכן", "https://www.youtube.com/watch?v=HCcTG6hdVVA"),
      ...questionRows(1, "השלמת מילים חסרות", [
        p("השלימו בעזרת מחסן המילים."),
        markedParagraph(["הדמות ", { text: "בודדה" }, " אך גם ", { text: "חזקה" }, "."]),
        p("מחסן מילים: בודדה, חזקה"),
      ]),
      ...questionRows(2, "מילוי טבלה", [
        p("מיינו את המאפיינים לפי הקטגוריה המתאימה."),
        tbl([
          tr([tc("קבוצה א"), tc("קבוצה ב")]),
          tr([tc("מאפיין ראשון"), tc("מאפיין שני")]),
          tr([tc("מאפיין שלישי"), tc("מאפיין רביעי")]),
        ]),
      ], [labelRow("קישור למקור", [hyperlink("צפייה בסרטון", "rId1")])]),
    ])],
    expect: {
      questions: 2,
      questionTypeSequence: ["השלמת מילים חסרות", "התאמה"],
      missingWordCounts: [2],
      pairCounts: [4],
      renderedIncludes: [
        "video.png",
        "<iframe",
        "קטע מהסרט והנחיות בזמן הצפייה",
        "word-gapfill-completion-box",
      ],
      moduleXmlIncludes: ["[בודדה]", "[חזקה]"],
      moduleXmlExcludes: [
        "מחסן מילים:",
        "word-question-source-link",
      ],
    },
  },
  {
    name: "62-choice-prompt-boundary-and-multiple-correct-instruction",
    blocks: [pageTable([
      labelRow("גוף תוכן", "בדיקת הפרדה בין גוף השאלה למסיחים."),
      ...questionRows(1, "חד ברירה", [
        p("היצירה זכתה להכרה רק לאחר שנים."),
        p([run("מה ניתן להסיק ממידע זה?", { highlight: "yellow" })]),
        optionParagraph("א. היצירה הוכרה מיד."),
        optionParagraph("ב. ההכרה ביצירה הייתה מאוחרת.", true),
        optionParagraph("ג. היצירה לא פורסמה מעולם."),
        optionParagraph("ד. המשורר חדל לכתוב בצעירותו."),
      ]),
      ...questionRows(2, "רב ברירה", [
        p("אילו מאפיינים מתאימים ליצירה?"),
        optionParagraph("א. אישית", true),
        optionParagraph("ב. לאומית"),
        optionParagraph("ג. מאופקת", true),
        optionParagraph("ד. טקסית"),
      ]),
    ])],
    expect: {
      questions: 2,
      optionCounts: [4, 4],
      correctOptionCounts: [1, 2],
      optionValuesExclude: ["מה ניתן להסיק ממידע זה?"],
      renderedIncludes: [
        "מה ניתן להסיק ממידע זה?",
        "סמנו את כל התשובות הנכונות.",
      ],
    },
  },
  {
    name: "63-legacy-structured-question-types",
    blocks: [pageTable([
      labelRow("גוף תוכן", "בדיקת סוגי שאלות מובנים בתבנית ישנה."),
      ...questionRows(1, "חד-ברירה", [
        p("מהי התשובה הנכונה?"),
        optionParagraph("א. תשובה שגויה"),
        optionParagraph("ב. תשובה נכונה", true),
        optionParagraph("ג. מסיח נוסף"),
      ]),
      ...questionRows(2, "התאמה", [
        p("התאימו בין הדמות לבין התפקיד."),
        p("האפשרויות: שליחות רוחנית / עונש / בריחה מסכנה / שליחות לאומית"),
        p("הפתרונות:"),
        p("אברהם - שליחות רוחנית."),
        p("קין - עונש."),
      ]),
      ...questionRows(3, "נכון / לא נכון", [
        p("קבעו לגבי כל טענה אם היא נכונה או לא נכונה."),
        tbl([
          tr([tc("טענה"), tc("נכון / לא נכון")]),
          tr([
            tc([p([run("א. טענה ראשונה. ("), run("נכון"), run(" / "), run("לא נכון", { highlight: "green" }), run(")")])]),
            tc(""),
          ]),
          tr([
            tc([p([run("ב. טענה שנייה. ("), run("נכון", { highlight: "green" }), run(" / לא נכון)")])]),
            tc(""),
          ]),
          tr([
            tc([p([run("ג. טענה שלישית. (נכון / "), run("לא נכון", { highlight: "green" }), run(")")])]),
            tc(""),
          ]),
        ]),
      ]),
    ])],
    expect: {
      questions: 3,
      questionTypeSequence: ["חד-ברירה", "התאמה", "נכון / לא נכון"],
      optionCounts: [3],
      correctOptionCounts: [1],
      pairCounts: [2, 3],
      matchingDistractorCounts: [2],
      questionTextExcludes: ["האפשרויות:"],
      renderedIncludes: [
        "מהי התשובה הנכונה?",
        "התאימו בין הדמות לבין התפקיד.",
        "קבעו לגבי כל טענה",
      ],
      moduleXmlIncludes: [
        '<question type="multichoice">',
        '<question type="matching">',
        "טענה ראשונה",
        "לא נכון",
        "בריחה מסכנה",
        "שליחות לאומית",
      ],
      moduleXmlExcludes: ["הפתרונות:", "האפשרויות:"],
    },
  },
  {
    name: "63b-legacy-drag-and-completion-types",
    blocks: [pageTable([
      labelRow("גוף תוכן", "בדיקת שמות ישנים לשאלות מובנות."),
      ...questionRows(1, "גרירה ושחרור לטבלה", [
        p("מיינו את האירועים לפי החוש המתאים."),
        tbl([
          tr([tc("ראייה"), tc("שמיעה")]),
          tr([tc([p("עלה נופל"), p("אור מהבהב")]), tc([p("ענף נשבר"), p("דלת חורקת")])]),
        ]),
      ]),
      ...questionRows(2, "התאמת פריטים", [
        p("התאימו בין האמצעי לבין ההסבר."),
        p("עמודה א׳ - אמצעים:"),
        p("ניגוד"),
        p("מטאפורה"),
        p("עמודה ב׳ - הסברים:"),
        p("א. השאלה בין שני תחומים. ב. הצבה של הפכים זה מול זה."),
        p("פתרון: 1-ב, 2-א"),
      ]),
      ...questionRows(3, "השלמת מילים", [
        p("השלימו את המשפט."),
        markedParagraph(["הדמות ", { text: "צועדת" }, " בתוך ", { text: "הלילה" }, "."]),
        p("מחסן מילים: צועדת, לילה"),
      ]),
      ...questionRows(4, "גרירה ושחרור מילים", [
        p("השלימו את הסיכום."),
        markedParagraph(["העלה ", { text: "נופל" }, " והקול ", { text: "נעלם" }, "."]),
        p("מחסן מילים: נופל, נעלם"),
      ]),
      ...questionRows(5, "גרירת פריטים", [
        p("בחרו את ההיגדים המתאימים ביותר."),
        p("היגדים המתאימים לשיר:"),
        p("הטבע משקף את הנפש."),
        p("הזמן מעורר חרדה."),
        p("מסיחים:"),
        p("השיר מתאר חגיגה."),
        p("הדובר חש ביטחון מוחלט."),
        p("לצוות המודל - יש לערבב את ההיגדים."),
      ]),
      ...questionRows(6, "סידור פריטים בגרירה", [
        p("סדרו את האירועים לפי הופעתם."),
        p("לצוות המודל - זה הסדר הנכון."),
        p("אירוע ראשון."),
        p("אירוע שני."),
        p("אירוע שלישי."),
      ]),
    ])],
    expect: {
      questions: 6,
      questionTypeSequence: [
        "התאמה",
        "התאמה",
        "השלמת מילים",
        "גרירה ושחרור מילים",
        "גרירת פריטים",
        "סידור פריטים בגרירה",
      ],
      pairCounts: [4, 2],
      missingWordCounts: [2, 2],
      optionCounts: [4],
      correctOptionCounts: [2],
      renderedIncludes: [
        "מיינו את האירועים",
        "התאימו בין האמצעי",
        "סמנו את כל התשובות הנכונות.",
      ],
      moduleXmlIncludes: [
        '<question type="matching">',
        '<question type="gapfill">',
        '<question type="multichoice">',
      ],
      moduleXmlExcludes: [
        "הפתרונות:",
        "לצוות המודל",
        "מחסן מילים:",
      ],
    },
  },
  {
    name: "63c-matching-instruction-cleanup",
    blocks: [pageTable([
      labelRow("גוף תוכן", "בדיקת ניקוי מידע מבני מהנחיות התאמה."),
      ...questionRows(1, "התאמה", [
        p("התאימו בין הסיבה להסבר."),
        p("עמודה א׳ - סיבות:"),
        p("סיבה ראשונה"),
        p("סיבה שנייה"),
        p("עמודה ב׳ - הסברים:"),
        p("א. הסבר ראשון. ב. הסבר שני. ג. ניסוח עודף שלא שייך להנחיה."),
        p("פתרון: 1-א, 2-ב"),
      ]),
      ...questionRows(2, "התאמה", [
        p("התאימו בין הביטוי למשמעות."),
        p("ביטוי ראשון = משמעות ראשונה."),
        p("ביטוי שני = משמעות שנייה."),
      ]),
      ...questionRows(3, "התאמה", [
        p("התאימו בין הדוגמה לסוג המעבר."),
        p("לצוות המודל - יש לערבב את הדוגמאות."),
        tbl([
          tr([tc("דוגמה מן השיר"), tc("סוג המעבר")]),
          tr([tc("לילה"), tc("מעבר בין זמנים")]),
          tr([tc("עלה נופל"), tc("מעבר מחיים לקמילה")]),
        ]),
      ]),
    ])],
    expect: {
      questions: 3,
      pairCounts: [2, 2, 2],
      questionTextExcludes: [
        "ניסוח עודף",
        "עמודה א׳",
        "ביטוי ראשון =",
        "לצוות המודל",
      ],
      renderedIncludes: [
        "התאימו בין הסיבה להסבר.",
        "התאימו בין הביטוי למשמעות.",
        "התאימו בין הדוגמה לסוג המעבר.",
      ],
      moduleXmlExcludes: ["לצוות המודל"],
    },
  },
  {
    name: "63d-choice-inline-first-option-does-not-leak-into-prompt",
    blocks: [pageTable([
      labelRow("גוף תוכן", "בדיקת שאלה ואפשרות ראשונה באותה פסקה."),
      ...questionRows(1, "חד ברירה", [
        p([
          run("מהו המאפיין המרכזי של ההלך?", { bold: true }),
          lineBreak(),
          run("א.", { bold: true }),
          run(" תשובה שגויה ראשונה."),
        ]),
        p([run("ב. תשובה נכונה.", { highlight: "green", bold: true })]),
        p([run("ג.", { bold: true }), run(" תשובה שגויה שנייה.")]),
        p([run("ד.", { bold: true }), run(" תשובה שגויה שלישית.")]),
      ]),
    ])],
    expect: {
      questions: 1,
      optionCounts: [4],
      correctOptionCounts: [1],
      questionTextIncludes: ["מהו המאפיין המרכזי של ההלך?"],
      questionTextExcludes: [
        "תשובה שגויה ראשונה",
        "תשובה נכונה",
        "תשובה שגויה שנייה",
        "תשובה שגויה שלישית",
      ],
      promptHtmlExcludes: [
        "תשובה שגויה ראשונה",
        "תשובה נכונה",
        "תשובה שגויה שנייה",
        "תשובה שגויה שלישית",
      ],
      moduleXmlExcludes: ["סמנו את כל התשובות הנכונות."],
    },
  },
  {
    name: "63e-survey-answer-section-label-does-not-leak-into-prompt",
    blocks: [pageTable([
      labelRow("גוף תוכן", "בדיקת כותרת טכנית לפני אפשרויות סקר."),
      ...questionRows(1, "סקר", [
        p("איזה מרכיב תורם לדעתכם יותר?"),
        p("אפשרויות:"),
        p("הקצב האיטי.", { list: true }),
        p("השירה השקטה.", { list: true }),
      ]),
    ])],
    expect: {
      questions: 1,
      optionCounts: [2],
      correctOptionCounts: [0],
      questionTextIncludes: ["איזה מרכיב תורם לדעתכם יותר?"],
      questionTextExcludes: ["אפשרויות:"],
      promptHtmlExcludes: ["אפשרויות:"],
      moduleXmlExcludes: ["אפשרויות:"],
    },
  },
  {
    name: "63f-choice-inline-first-option-on-prompt-line-does-not-leak",
    blocks: [pageTable([
      labelRow("גוף תוכן", "בדיקת אפשרות ראשונה בסוף שורת השאלה."),
      ...questionRows(1, "חד ברירה", [
        p([
          run("מה ניתן ללמוד מן הרשימה? ", { bold: true }),
          run("א. תשובה שגויה ראשונה."),
          lineBreak(),
          run("ב. תשובה נכונה.", { highlight: "green" }),
          lineBreak(),
          run("ג. תשובה שגויה שנייה."),
          lineBreak(),
          run("ד. תשובה שגויה שלישית."),
        ]),
      ]),
    ])],
    expect: {
      questions: 1,
      optionCounts: [4],
      correctOptionCounts: [1],
      questionTextIncludes: ["מה ניתן ללמוד מן הרשימה?"],
      questionTextExcludes: [
        "תשובה שגויה ראשונה",
        "תשובה נכונה",
        "תשובה שגויה שנייה",
        "תשובה שגויה שלישית",
      ],
      promptHtmlExcludes: ["תשובה שגויה ראשונה", "תשובה נכונה"],
    },
  },
  {
    name: "63g-delimited-matching-pairs-do-not-leak-into-prompt",
    blocks: [pageTable([
      labelRow("גוף תוכן", "בדיקת הפרדת זוגות התאמה מן ההנחיה."),
      ...questionRows(1, "התאמה", [
        p("התאימו בין המושג לבין ההסבר."),
        p("מושג ראשון > 1.א. הסבר ראשון."),
        p("מושג שני > 2.א. הסבר שני."),
      ]),
    ])],
    expect: {
      questions: 1,
      pairCounts: [2],
      questionTextIncludes: ["התאימו בין המושג לבין ההסבר."],
      questionTextExcludes: ["מושג ראשון", "מושג שני", "הסבר ראשון", "הסבר שני"],
      promptHtmlExcludes: ["מושג ראשון", "הסבר ראשון"],
    },
  },
  {
    name: "63ga-long-matching-answers-stay-out-of-dropdowns",
    blocks: [pageTable([
      labelRow("גוף תוכן", "בדיקת פריסת התאמה עם תיאורים ארוכים."),
      ...questionRows(1, "התאמה", [
        p("התאימו בין הציטוט להתנהגות המתאימה."),
        nestedPairs([
          [
            "שלי שלי ושלך שלך",
            "אדם שמסרב להשאיל לשכן מצרך קטן אף שהוא יכול לעזור בקלות, אך גם אינו מבקש דבר מאחרים.",
          ],
          [
            "שלי שלך ושלך שלי",
            "חברים שמתנהלים ללא גבולות ברורים ומשתמשים דרך קבע זה ברכושו של זה בלי לתאם מראש.",
          ],
          [
            "שלי שלך ושלך שלך",
            "אדם שמעניק לחבר הזקוק לכך את המחשב האישי שלו לשימוש ממושך מבלי לבקש דבר בתמורה.",
          ],
        ]),
      ]),
    ])],
    expect: {
      questions: 1,
      pairCounts: [3],
      moduleXmlIncludes: [
        "אדם שמסרב להשאיל לשכן מצרך קטן",
        "<answer><text><![CDATA[שלי שלי ושלך שלך]]></text></answer>",
      ],
      moduleXmlExcludes: [
        "<answer><text><![CDATA[אדם שמסרב להשאיל לשכן מצרך קטן",
      ],
    },
  },
  {
    name: "63gb-long-matching-labels-use-constrained-table-layout",
    blocks: [pageTable([
      labelRow("גוף תוכן", "בדיקת התאמה שבה גם אפשרויות הבחירה ארוכות."),
      ...questionRows(1, "התאמה", [
        p("התאימו בין הציטוט הארוך להסבר המפורט."),
        nestedPairs([
          [
            "לא ימכור לנכרי בשר נבילה במקום בשר שחוטה אף אם הדבר מותר לו",
            "המוכר יוצר אצל הקונה רושם שגוי שלפיו המוצר איכותי ויקר יותר, אף שבפועל היה יכול למכור את אותו מוצר לכל לקוח אחר.",
          ],
          [
            "לא יפתח לו חביות שהוא צריך לפותחן למוכרן כדי לפתותו",
            "המוכר מציג פעולה שנדרשה ממילא לצורך המכירה כאילו נעשתה במיוחד לכבוד האורח, וכך יוצר מצג שווא של נדיבות.",
          ],
        ]),
      ]),
    ])],
    expect: {
      questions: 1,
      pairCounts: [2],
      moduleXmlIncludes: [
        'data-word-constrained-matching="true"',
        "table-layout:fixed",
        "המוכר יוצר אצל הקונה רושם שגוי",
      ],
    },
  },
  {
    name: "63h-unlabeled-question-rows-are-not-page-content",
    blocks: [pageTable([
      labelRow("גוף תוכן", "תוכן לימודי שנשאר בעמוד."),
      tr([tc("מספר שאלה"), tc("1")]),
      tr([tc("שאלה פתוחה")]),
      tr([tc("הסבירו את הרעיון המרכזי.")]),
    ])],
    expect: {
      questions: 1,
      questionTextIncludes: ["הסבירו את הרעיון המרכזי."],
      contentTextIncludes: ["תוכן לימודי שנשאר בעמוד."],
      contentTextExcludes: ["שאלה פתוחה", "הסבירו את הרעיון המרכזי."],
    },
  },
  {
    name: "63i-image-url-in-title-field-renders-as-image-content",
    blocks: [pageTable([
      labelRow("כותרת", "https://example.com/content-image.jpg"),
      ...questionRows(1, "שאלה פתוחה", "מה רואים בתמונה?"),
    ])],
    expect: {
      questions: 1,
      contentPresentations: ["link"],
      renderedIncludes: ["lesson-embed__media-image", "content-image.jpg"],
    },
  },
  {
    name: "63j-freeform-wordselect-uses-color-marked-page-context",
    blocks: [
      p("שיעור ישן עם סימון בקטע המקור"),
      p("פתיח"),
      p([run("מי עלה?", { highlight: "green", bold: true })]),
      p([
        run("ואלה "),
        run("בני המדינה", { highlight: "yellow" }),
        run(" שבו "),
        run("איש לעירו", { highlight: "red" }),
        run("."),
      ]),
      p("(משימת סימון)"),
      p("סמנו בצהוב את הביטוי המעיד מי היו העולים.", { list: true }),
      p("(משימת סימון)"),
      p("סמנו באדום את הביטוי המעיד לאן שבו.", { list: true }),
    ],
    renderDesignProfile: "bible",
    expect: {
      sourceFormat: "freeform",
      questions: 2,
      questionTypeSequence: ["סימון מילים", "סימון מילים"],
      markedWordCounts: [1, 1],
      moduleQuestionTypes: ["wordselect", "wordselect"],
      moduleXmlIncludes: ["[בני המדינה]", "[איש לעירו]"],
    },
  },
  {
    name: "63k-gapfill-underscores-render-as-gapfill",
    blocks: [
      p("[עמוד 1]"),
      p("[השלמת מילים חסרות]"),
      p("השלימו: היו _________ וגם _________."),
      p("מילים חסרות: יראים, עובדים"),
    ],
    renderDesignProfile: "bible",
    expect: {
      sourceFormat: "bracket",
      questions: 1,
      missingWordCounts: [2],
      moduleQuestionTypes: ["gapfill"],
      moduleXmlIncludes: ["[יראים]", "[עובדים]"],
    },
  },
  {
    name: "63l-wordselect-preserves-final-hebrew-diacritic",
    blocks: [pageTable([
      labelRow("גוף תוכן", "בדיקת ניקוד סופי."),
      ...questionRows(1, "סימון מילים", [
        p("סמנו את המילה המתאימה."),
        markedParagraph(["העולים ", { text: "וַיָּקוּמוּ" }, " ועלו לירושלים."]),
      ]),
    ])],
    renderDesignProfile: "bible",
    expect: {
      questions: 1,
      markedWordCounts: [1],
      moduleQuestionTypes: ["wordselect"],
      moduleXmlIncludes: ["[וַיָּקוּמוּ]"],
    },
  },
  {
    name: "63l1-single-word-list-style-does-not-render-an-orphan-bullet",
    blocks: [pageTable([
      labelRow("גוף תוכן", "בדיקת תבליט בודד שנשמר בטעות מ-Word."),
      ...questionRows(1, "סימון מילים", [
        p("קראו את הקטע וסמנו את המילה המתאימה."),
        p("סמנו בירוק את המילה המבוקשת.", { list: true }),
        markedParagraph(["העולים ", { text: "וַיָּקוּמוּ" }, " ועלו לירושלים."]),
      ]),
    ])],
    renderDesignProfile: "bible",
    expect: {
      questions: 1,
      markedWordCounts: [1],
      moduleQuestionTypes: ["wordselect"],
      moduleXmlIncludes: ["סמנו בירוק את המילה המבוקשת.", "[וַיָּקוּמוּ]"],
      moduleXmlExcludes: ["<ul>", "<li>"],
    },
  },
  {
    name: "63l2-multi-color-marker-gets-an-isolated-moe-page",
    blocks: [pageTable([
      labelRow("גוף תוכן", "מקור העמוד שנדרש לשאלות ההמשך."),
      ...questionRows(1, "סימון מילים", [
        p("עיינו במקור שלפניכם."),
        p("סמנו בצבע צהוב את דעת תנא קמא ובצבע תכלת את דעת רבי יהודה."),
        p("תנא קמא אומר דבר אחד, ורבי יהודה אומר דבר אחר."),
      ]),
      ...questionRows(2, "שאלה פתוחה", "הסבירו את המחלוקת בלשונכם."),
    ])],
    renderDesignProfile: "toshba",
    renderContentPlacementMode: "questionAdjacent",
    expect: {
      questions: 2,
      questionTypeSequence: ["MOE Marker", "שאלה פתוחה"],
      moduleQuestionTypes: ["moemarker", "essayautograde"],
      moduleXmlIncludes: [
        "עיינו במקור שלפניכם.",
        "תנא קמא אומר דבר אחד, ורבי יהודה אומר דבר אחר.",
        "הסבירו את המחלוקת בלשונכם.",
      ],
      artifactPageCount: 2,
      splitPageNumbers: [2],
      firstPageContentEmpty: true,
      firstPageQuestionsInclude: "תנא קמא אומר דבר אחד",
      secondPageContentIncludes: "מקור העמוד שנדרש לשאלות ההמשך",
    },
  },
  {
    name: "63l3-single-color-marking-remains-wordselect",
    blocks: [pageTable([
      labelRow("גוף תוכן", "מקור לשאלת סימון רגילה."),
      ...questionRows(1, "סימון מילים", [
        p("סמנו בצהוב את המילה המתאימה."),
        markedParagraph(["בחרו את ", { text: "המילה" }, " המרכזית."]),
      ]),
    ])],
    renderDesignProfile: "toshba",
    expect: {
      questions: 1,
      questionTypeSequence: ["סימון מילים"],
      markedWordCounts: [1],
      moduleQuestionTypes: ["wordselect"],
      artifactPageCount: 1,
    },
  },
  {
    name: "63l4-explicit-moe-marker-authoring-tag-is-supported",
    blocks: [
      p("[עמוד 1]"),
      p("[MOE Marker]"),
      p("סמנו את חלקי המקור לפי ההוראות."),
      p("זהו מלוא המקור שעליו עובדים התלמידים."),
    ],
    renderDesignProfile: "toshba",
    expect: {
      sourceFormat: "bracket",
      questions: 1,
      questionTypeSequence: ["MOE Marker"],
      moduleQuestionTypes: ["moemarker"],
      moduleXmlIncludes: ["זהו מלוא המקור שעליו עובדים התלמידים."],
      moduleXmlExcludes: ["[MOE Marker]"],
      artifactPageCount: 1,
      firstPageContentEmpty: true,
    },
  },
  {
    name: "63m-freeform-survey-preserves-context-preamble",
    blocks: [
      p("שיעור ישן עם רקע לסקר"),
      p("פתיח"),
      p([run("כלי המקדש", { highlight: "green", bold: true })]),
      p("(שאלת סקר)"),
      p("הכלים המפורסמים ביותר אינם מופיעים ברשימה."),
      p("מדוע לדעתכם הכלים לא הוחזרו? בחרו את ההסבר המשכנע ביותר.", { list: true }),
      p("הכלים הוחבאו לפני החורבן.", { list: true }),
      p("הכלים אבדו במהלך הגלות.", { list: true }),
    ],
    renderDesignProfile: "bible",
    expect: {
      sourceFormat: "freeform",
      questions: 1,
      questionTypeSequence: ["סקר"],
      promptHtmlIncludes: ["הכלים המפורסמים ביותר אינם מופיעים ברשימה"],
      moduleQuestionTypes: [],
      moduleXmlIncludes: [
        "הכלים המפורסמים ביותר אינם מופיעים ברשימה",
        'data-word-external-activity="choice"',
      ],
      moduleXmlExcludes: ['<question type="multichoice">'],
    },
  },
  {
    name: "63n-structured-content-inline-choice-promoted-to-question",
    blocks: [
      pageTable([
        labelRow("כותרת", "הזרה בשירת אלתרמן"),
        labelRow("גוף תוכן", "קטע מידע שנשאר כתוכן העמוד."),
        labelRow("גוף תוכן", [
          p([run("מהי המטרה המרכזית של פעולת ההזרה?", { bold: true })]),
          p("א. להציג את המציאות באופן תיעודי בלבד."),
          p([
            run("ב. "),
            run("להציג", { bold: true }),
            run(" ", { bold: true }),
            run("את", { bold: true }),
            run(" ", { bold: true }),
            run("המוכר", { bold: true }),
            run(" ", { bold: true }),
            run("מחדש", { bold: true }),
            run(".", { bold: true }),
          ]),
          p("ג. לבטל את השימוש במטאפורות."),
          p("ד. להרחיק את הקורא מן המציאות."),
        ]),
        ...questionRows(2, "שאלה פתוחה", "הסבירו כיצד ההזרה משפיעה על הקורא."),
      ]),
    ],
    expect: {
      questions: 2,
      questionTypeSequence: ["חד ברירה", "שאלה פתוחה"],
      questionTextIncludes: ["מהי המטרה המרכזית של פעולת ההזרה"],
      contentTextIncludes: ["קטע מידע שנשאר כתוכן העמוד"],
      contentTextExcludes: ["מהי המטרה המרכזית של פעולת ההזרה"],
      optionCounts: [4],
      correctOptionCounts: [1],
      serializedIncludes: '"correctOptionIndexes":[1]',
    },
  },
  {
    name: "63o-structured-outer-table-matching-rows",
    blocks: [
      pageTable([
        labelRow("גוף תוכן", "קטע מידע לפני שאלת ההתאמה."),
        ...questionRows(1, "התאמה בין פריטים", "התאימו בין הציטוט למשמעותו.", [
          tr([tc("ציטוט ראשון"), tc("משמעות ראשונה")]),
          tr([tc("ציטוט שני"), tc("משמעות שנייה")]),
          tr([tc("ציטוט שלישי"), tc("משמעות שלישית")]),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      pairCounts: [3],
      issuePrefixesAbsent: ["matching-pairs-missing"],
    },
  },
  {
    name: "63p-inline-editorial-tooltip-note-keeps-definition",
    blocks: [
      pageTable([
        labelRow(
          "גוף תוכן",
          "קטע מידע. (לצוות המודל - ההגדרה הבאה תופיע כמילה חמה בצד שמאל) אַרְכִיב: מוסד השומר מסמכים היסטוריים.",
        ),
        ...questionRows(1, "שאלה פתוחה", "מה למדתם מן הקטע?"),
      ]),
    ],
    expect: {
      questions: 1,
      contentTextIncludes: ["אַרְכִיב: מוסד השומר מסמכים היסטוריים"],
      contentTextExcludes: ["לצוות המודל"],
    },
  },
  {
    name: "63q-structured-unsupported-question-between-content-and-next-question",
    blocks: [
      pageTable([
        tr([tc("גוף תוכן:"), tc("פתיח לעמוד"), tc("מספר שאלה:"), tc("3")]),
        tr([tc("קישור למקור:"), tc(""), tc("סוג שאלה:"), tc("גרירה לתוך תמונה")]),
        tr([tc(""), tc(""), tc(""), tc("גררו והתאימו בין פריטי המידע לבין ההשפעות המתאימות.")]),
        ...questionRows(4, "h5p תמונה חמה", "עיינו בתמונה וענו על השאלה הבאה."),
      ]),
    ],
    expect: {
      questions: 2,
      questionTypeSequence: ["גרירה לתוך תמונה", "h5p תמונה חמה"],
      questionTextIncludes: [
        "גררו והתאימו בין פריטי המידע",
        "עיינו בתמונה וענו על השאלה",
      ],
    },
  },
  {
    name: "63r-structured-question-content-in-nested-table-only-cell",
    blocks: [
      pageTable([
        tr([tc("מספר שאלה:"), tc("3")]),
        tr([tc("סוג שאלה:"), tc("גרירה לתוך תמונה")]),
        tr([
          tc([
            nestedPairs([
              ["גררו והתאימו בין פריטי המידע.", ""],
              ["פריט ביוגרפי", "השפעה פואטית"],
            ]),
          ]),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      questionTypes: ["גרירה לתוך תמונה"],
      questionTextIncludes: ["גררו והתאימו בין פריטי המידע"],
      promptHtmlIncludesTable: true,
      serializedIncludes: "גררו והתאימו בין פריטי המידע",
    },
  },
  {
    name: "63s-structured-matching-table-inside-cell-content-control",
    blocks: [
      pageTable([
        ...questionRows(1, "התאמה בין פריטים", [
          p("התאימו בין הביטוי למשמעותו."),
          sdt([
            nestedPairs([
              ["העיר מתעוררת", "תחושת התחדשות"],
              ["הקירות נופלים", "התפרקות הסדר"],
            ]),
          ]),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      pairCounts: [2],
      issuePrefixesAbsent: ["matching-pairs-missing"],
    },
  },
  {
    name: "63t-structured-content-image-inside-cell-content-control",
    images: {
      rIdImage1: {
        target: "media/image1.png",
        base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      },
    },
    blocks: [
      pageTable([
        labelRow("גוף תוכן", [
          p("התמונה היא חלק מתוכן העמוד."),
          sdt([imageParagraph("rIdImage1", "תמונה לימודית")]),
        ]),
        ...questionRows(1, "שאלה פתוחה", "מה רואים בתמונה?"),
      ]),
    ],
    expect: {
      questions: 1,
      serializedIncludes: "embeddedImages",
      renderedIncludes: ["data:image/png;base64,", "תמונה לימודית"],
      moduleXmlIncludes: ["@@PLUGINFILE@@/word-image-", "encoding=\"base64\""],
    },
  },
  {
    name: "63u-inline-production-instruction-preserves-following-content",
    blocks: [
      pageTable([
        labelRow("גוף תוכן", [
          p('לצוות המודל: קטע זה יופיע אחרי שאלה 3 הידעתם? "ציטוט חשוב שחייב להישמר."'),
          p('לצוות המודל להטמיע את התמונה ולצרף גם את פרטיה ואת הקישור למקור התמונה מרסל דושאן, "המזרקה", 1917.'),
          p("(לצוות מודל: להציג כמילים חמות) מונח חשוב: הסבר שחייב להישמר."),
        ]),
        ...questionRows(1, "שאלה פתוחה", "מה למדתם מן המקור?"),
      ]),
    ],
    expect: {
      questions: 1,
      contentTextIncludes: [
        "הידעתם?",
        "ציטוט חשוב שחייב להישמר",
        "מרסל דושאן",
        "מונח חשוב",
        "הסבר שחייב להישמר",
      ],
      contentTextExcludes: ["לצוות המודל", "לצוות מודל", "קטע זה יופיע אחרי שאלה"],
    },
  },
  {
    name: "63v-structured-ordering-category-table-becomes-matching",
    blocks: [
      pageTable([
        ...questionRows(6, "סידור פריטים", [
          p("גררו ומיינו כל אמצעי לקטגוריה הנכונה."),
          p("(לצוות המודל - הטבלה מציגה את השיוך הנכון ויש לערבב את הפריטים)"),
          nestedPairs([
            ["ארגז הכלים של המשורר", "ארגז הכלים של האנימטור"],
            ["מטאפורות ואוקסימורונים", "תנועות מצלמה"],
            ["היפוך המבט", "הבעות פנים לחפצים"],
          ]),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      questionTypes: ["התאמה"],
      questionTextIncludes: ["גררו ומיינו כל אמצעי"],
      questionTextExcludes: ["לצוות המודל"],
      pairCounts: [4],
      promptHtmlExcludes: ["לצוות", "<table"],
    },
  },
  {
    name: "63w-legacy-image-drag-category-table-becomes-matching",
    blocks: [
      pageTable([
        ...questionRows(1, "גרירה לתוך תמונה", [
          p("גררו ומיינו כל היגד לקטגוריה המתאימה לו."),
          nestedPairs([
            ["עולם הצעצועים", "עולם הבריאה"],
            ["חפצים קטנים ותמימים", "פלאי הלילה"],
            ["משחק ושעשוע", "עצב קיומי"],
          ]),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      questionTypes: ["התאמה"],
      questionTextIncludes: ["גררו ומיינו כל היגד"],
      pairCounts: [4],
      promptHtmlExcludes: ["<table"],
    },
  },
  {
    name: "63x-legacy-hotspot-three-column-table-becomes-composite-matching",
    blocks: [
      pageTable([
        ...questionRows(1, "h5p גרירה ושחרור", [
          p("התאימו לכל נקודה חמה את שורת השיר ואת אמצעי העיצוב."),
          tbl([
            tr([tc("המיקום בתמונה"), tc("שורת השיר"), tc("אמצעי העיצוב")]),
            tr([tc("נקודה חמה 1"), tc("הירח על כידון הברוש"), tc("מטאפורה")]),
            tr([tc("נקודה חמה 2"), tc("הדרך עוד צופה"), tc("האנשה")]),
            tr([tc("נקודה חמה 3"), tc("המים ניבטים"), tc("היפוך המבט")]),
          ]),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      questionTypes: ["התאמה"],
      questionTextIncludes: ["התאימו לכל נקודה חמה"],
      pairCounts: [3],
      serializedIncludes: "נקודה חמה 1 — הירח על כידון הברוש",
      promptHtmlExcludes: ["<table"],
    },
  },
  {
    name: "63y-legacy-hot-image-with-options-becomes-choice",
    blocks: [
      pageTable([
        ...questionRows(1, "h5p תמונה חמה", [
          p("עיינו בתמונה ולאחר מכן ענו על השאלה."),
          p("כיצד המרחב העירוני משפיע על השירה?"),
          optionParagraph("א. הוא מבטל כל דימוי."),
          optionParagraph("ב. הוא מחזיר את השירה אל הכפר."),
          optionParagraph("ג. הוא הופך את היומיום לחומר גלם פיוטי.", true),
          optionParagraph("ד. הוא מונע שימוש במטאפורות."),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      questionTypes: ["חד ברירה"],
      questionTextIncludes: ["כיצד המרחב העירוני"],
      questionTextExcludes: ["א. הוא מבטל"],
      optionCounts: [4],
      correctOptionCounts: [1],
      serializedIncludes: '"correctOptionIndexes":[2]',
    },
  },
  {
    name: "63z-legacy-image-drag-dash-lines-becomes-matching",
    blocks: [
      pageTable([
        ...questionRows(1, "גרירה לתוך תמונה", [
          p("גררו את קטעי המידע אל האיבר המתאים."),
          p("משקפי שמש - ריחוק וביטחון עצמי."),
          p("פה - משחק יצירתי בשפה."),
          p("ראש - מחשבות על זקנה ומוות."),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      questionTypes: ["התאמה"],
      questionTextIncludes: ["גררו את קטעי המידע"],
      questionTextExcludes: ["משקפי שמש -"],
      pairCounts: [3],
    },
  },
  {
    name: "63za-inline-open-type-metadata-is-not-question-text",
    blocks: [
      pageTable([
        ...questionRows(1, "בחר פריט.", [
          p("סוג"),
          p("פתוחה"),
          p("מה ניתן ללמוד מן הכותרות?"),
          p("נמקו את תשובתכם."),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      questionTypes: ["שאלה פתוחה"],
      questionTextIncludes: ["מה ניתן ללמוד מן הכותרות", "נמקו את תשובתכם"],
      questionTextExcludes: ["סוג\nפתוחה"],
      promptHtmlExcludes: [">סוג<", ">פתוחה<"],
    },
  },
  {
    name: "63zb-mislabeled-matching-dropdown-completion-follows-structure",
    blocks: [
      pageTable([
        ...questionRows(1, "התאמה בין פריטים", [
          p("בחרו את המילים המדויקות להשלמת המשפטים."),
          markedParagraph([
            "החוויה משותפת לכל המשוררים / עוברי האורח / ",
            { text: "האנושות" },
            ".",
          ]),
          markedParagraph([
            "הפלא הוא נחלתם של תושבי העיר / ",
            { text: "בני האדם" },
            " / הילדים הקטנים.",
          ]),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      questionTypes: ["השלמת מילים (תפריט נפתח)"],
      questionTextIncludes: ["בחרו את המילים המדויקות"],
      missingWordCounts: [2],
      moduleXmlIncludes: ['<question type="gapfill">'],
    },
  },
  {
    name: "63zc-ordering-table-removes-answer-key-and-number-markers",
    blocks: [
      pageTable([
        ...questionRows(1, "סידור פריטים", [
          p("לפניכם ארבעה שלבים בתהליך."),
          tbl([
            tr([tc("גררו וסדרו את השלבים הבאים בסדר הנכון - מהראשון לאחרון:")]),
            tr([tc("סדר הפריטים הנכון (כפי שיופיע במפתח התשובות):")]),
            tr([tc("1. שלב ראשון")]),
            tr([tc("2. שלב שני")]),
            tr([tc("3. שלב שלישי")]),
            tr([tc("4. שלב רביעי")]),
          ]),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      questionTypes: ["סידור פריטים"],
      questionTextIncludes: ["גררו וסדרו את השלבים"],
      serializedIncludes: ['"items":["שלב ראשון","שלב שני","שלב שלישי","שלב רביעי"]'],
      serializedExcludes: ["סדר הפריטים הנכון", '"1. שלב ראשון"'],
      promptHtmlExcludes: ["סדר הפריטים הנכון", "<table"],
      moduleXmlExcludes: ["סדר הפריטים הנכון", "1. שלב ראשון"],
    },
  },
  {
    name: "63zd-existing-multi-select-instruction-is-not-duplicated",
    blocks: [
      pageTable([
        ...questionRows(1, "רב ברירה", [
          p("אילו היגדים נכונים?"),
          p("שימו לב: יש לסמן את כל התשובות הנכונות."),
          optionParagraph("א. היגד נכון ראשון.", true),
          optionParagraph("ב. היגד שגוי."),
          optionParagraph("ג. היגד נכון שני.", true),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      questionTypes: ["רב ברירה"],
      correctOptionCounts: [2],
      renderedIncludes: ["יש לסמן את כל התשובות הנכונות"],
      renderedExcludes: [">סמנו את כל התשובות הנכונות.</p>"],
    },
  },
  {
    name: "63ze-legacy-inline-dropdown-with-white-highlight-becomes-matching",
    blocks: [
      pageTable([
        ...questionRows(1, "השלמת מילים חסרותבחירה מתוך תפריט נפתח", [
          p("לפניכם ציטוטים מתוך שירים על העיר."),
          p("התאימו לכל ציטוט איזה יחס או רגש הוא מבטא כלפי העיר:"),
          p([
            run('א. "אל העיר / שתגשים לי כל משאלה" (שיר א) ניכור ובדידות / '),
            run("יופי והתלהבות", { highlight: "green" }),
          ]),
          p([
            run('ב. "אין לי מה לאבד פה יותר" (שיר ב) '),
            run("ניכור ובדידות", { highlight: "green" }),
            run(" / יופי והתלהבות"),
          ]),
          p([
            run('ג. "אדם בלילה בעיר זרה / גם בדידותו אחרת, / ', { highlight: "white" }),
          ]),
          p([
            run('רגליו פוסעות בלי מטרה" (שיר ג) ', { highlight: "white" }),
            run("ניכור ובדידות", { highlight: "green" }),
            run(" / יופי והתלהבות"),
          ]),
        ]),
      ]),
    ],
    expect: {
      questions: 1,
      questionTypes: ["התאמה"],
      questionTextIncludes: ["התאימו לכל ציטוט"],
      questionTextExcludes: ["אל העיר", "אדם בלילה"],
      pairCounts: [3],
      issuePrefixesAbsent: ["choice-options-missing", "matching-pairs-missing"],
      moduleXmlIncludes: ['<question type="matching">'],
    },
  },
  {
    name: "63zf-bracket-authoring-drift-keeps-question-boundaries",
    blocks: [
      p("נושא: ברכות"),
      p("מספר שיעור: 6"),
      p("שם השיעור: ברכת כוהנים"),
      p("מה נלמד: בשיעור נלמד על הברכה המיוחדת של הכוהנים."),
      p("[עמוד 1]"),
      p("[שאלה פתוחה]"),
      p("ענו על חמש השאלות שבטבלה."),
      tbl([
        tr([tc("שאלה"), tc("תשובה")]),
        tr([tc("מי?"), tc("")]),
        tr([tc("מה?"), tc("")]),
      ]),
      p("השלמה עם תרמילון"),
      p("השלימו את נוסח הברכה."),
      markedParagraph(["יברכך ה' ו", { text: "ישמרך" }, "."]),
      p("[לוח פתקים]"),
      p("מה מיוחד בברכה?"),
      p("[מקור אחרונים]"),
      p("פירוש שחייב להישאר בדף התוכן ולא בשאלת לוח הפתקים."),
      p("שאלה פתוחה:"),
      p("איזה מסר מתחזק מן הפירוש?"),
      p("[יש לי מושג]"),
      p("ציץ - תכשיט מזהב."),
      p("שאלת רב ברירה"),
      p("מדוע אין מגביהים את הידיים מעל הציץ?"),
      optionParagraph("א. מפני שהוא כבד."),
      optionParagraph("ב. מפני ששם ה' כתוב עליו.", true),
      p("[צרוף קובץ הקלטה]"),
      p("הקליטו את עצמכם והעלו את הקובץ."),
      p("[השלמה באמצעות תרמילון]"),
      p("השלימו שוב."),
      markedParagraph(["וישם לך ", { text: "שלום" }, "."]),
    ],
    renderDesignProfile: "toshba",
    expect: {
      sourceFormat: "bracket",
      pages: 1,
      questions: 7,
      questionTypeSequence: [
        "שאלה פתוחה",
        "השלמה עם תרמילון",
        "לוח פתקים",
        "שאלה פתוחה",
        "רב ברירה",
        "הקלטה",
        "השלמה עם תרמילון",
      ],
      missingWordCounts: [1, 1],
      optionCounts: [2],
      contentPresentations: ["lateCommentary", "concept"],
      contentTextIncludes: [
        "פירוש שחייב להישאר בדף התוכן",
        "ציץ - תכשיט מזהב",
      ],
      questionTextIncludes: [
        "איזה מסר מתחזק מן הפירוש",
        "הקליטו את עצמכם",
      ],
      questionTextExcludes: ["פירוש שחייב להישאר בדף התוכן"],
      responseTemplateIncludes: ["מי?", "מה?"],
      roundTripSerializedIncludes: ["הברכה המיוחדת של הכוהנים"],
      moduleXmlIncludes: [
        '<question type="gapfill">',
        "<responseformat>editorfilepicker</responseformat>",
      ],
    },
  },
  {
    name: "63zg-bracket-inline-slash-choices-become-matching",
    blocks: [
      p("[עמוד 1]"),
      p("[התאמה]"),
      p("סמנו מה תפקיד הכוהנים ומה תפקיד הקב\"ה."),
      p([run("א. מקור הברכה הכוהנים / ", { color: "202122" }), run("הקב\"ה", { highlight: "yellow", color: "202122" })]),
      p([run("ב. מקיימים את המצווה ", { color: "202122" }), run("הכוהנים", { highlight: "yellow", color: "202122" }), run(" / הקב\"ה", { color: "202122" })]),
      p([run("ג. אומרים את נוסח הברכה ", { color: "202122" }), run("הכוהנים", { highlight: "yellow", color: "202122" }), run(" / הקב\"ה", { color: "202122" })]),
      p([run("ד. מברך את ישראל הכוהנים / ", { color: "202122" }), run("הקב\"ה", { highlight: "yellow", color: "202122" })]),
      p("[בחירה]"),
      p("סמנו את ההשלמה הנכונה בכל שורה."),
      p([run("א. במדינה - ", { color: "202122" }), run("כנגד כתפיהם", { highlight: "yellow", color: "202122" }), run(" / על גבי ראשיהם", { color: "202122" })]),
      p([run("ב. במקדש - כנגד כתפיהם / ", { color: "202122" }), run("על גבי ראשיהם", { highlight: "yellow", color: "202122" })]),
      p([run("ג. כיום - ", { color: "202122" }), run("כנגד כתפיהם", { highlight: "yellow", color: "202122" }), run(" / על גבי ראשיהם", { color: "202122" })]),
      p("[התאמה]"),
      p("לאיזה מנהג דומה המנהג כיום?"),
      optionParagraph("א. למנהג בבית המקדש."),
      optionParagraph("ב. למנהג במדינה.", true),
    ],
    renderDesignProfile: "toshba",
    expect: {
      sourceFormat: "bracket",
      pages: 1,
      questions: 3,
      questionTypeSequence: ["התאמה", "התאמה", "חד ברירה"],
      pairCounts: [4, 3],
      optionCounts: [2],
      questionTextIncludes: [
        "סמנו מה תפקיד הכוהנים",
        "סמנו את ההשלמה הנכונה",
        "לאיזה מנהג דומה",
      ],
      questionTextExcludes: ["מקור הברכה הכוהנים", "במדינה - כנגד כתפיהם"],
      moduleXmlIncludes: ['<question type="matching">', '<question type="multichoice">'],
    },
  },
  {
    name: "63zh-wordselect-color-legend-does-not-become-answer",
    blocks: [
      p("[עמוד 1]"),
      p("[סימון טקסט]"),
      p("עיינו במשנה שלפניכם."),
      p([run("סמנו בצבע "), run("צהוב", { highlight: "yellow" }), run(" כיצד נהגו במדינה.")]),
      p([run("ובצבע "), run("ירוק", { highlight: "green" }), run(" כיצד נהגו במקדש.")]),
      p([run("ברכת כוהנים כיצד?", { color: "202122" })]),
      p([run("במדינה אומרים אותה שלוש ברכות.", { color: "202122" })]),
      p([run("ובמקדש ברכה אחת.", { color: "202122" })]),
      p([run("במקדש אומרים את השם ככתבו.", { color: "202122" })]),
    ],
    renderDesignProfile: "toshba",
    expect: {
      sourceFormat: "bracket",
      pages: 1,
      questions: 1,
      questionTypeSequence: ["MOE Marker"],
      moduleQuestionTypes: ["moemarker"],
      serializedIncludes: "במדינה אומרים אותה שלוש ברכות",
      serializedExcludes: ['"markedWords":["צהוב"', '"markedWords":["ירוק"'],
    },
  },
];

function flatQuestions(parsed) {
  return parsed.pages.flatMap((page) => page.questions.map((question) => ({ page, question })));
}

function issueKeys(analysis) {
  return analysis.issues.map((issue) => issue.key);
}

function hasPrefix(keys, prefix) {
  return keys.some((key) => key.startsWith(prefix));
}

function getParsedPathValue(question, key) {
  return question?.parsed?.[key] ?? [];
}

async function evaluateCase(testCase, parsed, analysis) {
  const failures = [];
  const questions = flatQuestions(parsed);
  const keys = issueKeys(analysis);
  const serialized = JSON.stringify(parsed);
  const expect = testCase.expect ?? {};

  if (expect.pages != null && parsed.pages.length !== expect.pages) {
    failures.push(`expected ${expect.pages} pages but got ${parsed.pages.length}`);
  }

  if (expect.sourceFormat != null && parsed.sourceFormat !== expect.sourceFormat) {
    failures.push(`expected sourceFormat ${expect.sourceFormat} but got ${parsed.sourceFormat ?? "none"}`);
  }
  for (const fragment of expect.metaUnitNameExcludes ?? []) {
    if (String(parsed.meta?.unitName ?? "").includes(fragment)) {
      failures.push(`meta unitName unexpectedly contains ${fragment}`);
    }
  }
  if (expect.questions != null && questions.length !== expect.questions) {
    failures.push(`expected ${expect.questions} questions but got ${questions.length}`);
  }
  if (expect.contentBlocksAtLeast != null) {
    const contentBlocks = parsed.pages.reduce((sum, page) => sum + page.contentBlocks.length, 0);
    if (contentBlocks < expect.contentBlocksAtLeast) {
      failures.push(`expected at least ${expect.contentBlocksAtLeast} content blocks but got ${contentBlocks}`);
    }
  }
  if (expect.contentBlockKinds?.length) {
    const contentBlockKinds = new Set(
      parsed.pages.flatMap((page) => page.contentBlocks.map((block) => block.kind)),
    );
    for (const kind of expect.contentBlockKinds) {
      if (!contentBlockKinds.has(kind)) {
        failures.push(`expected content block kind ${kind}`);
      }
    }
  }
  if (expect.questionTypes?.length) {
    const questionTypes = new Set(questions.map(({ question }) => question.questionType));
    for (const questionType of expect.questionTypes) {
      if (!questionTypes.has(questionType)) {
        failures.push(`expected question type ${questionType}`);
      }
    }
  }
  if (expect.contentPresentations?.length) {
    const contentPresentations = new Set(
      parsed.pages.flatMap((page) => page.contentBlocks.map((block) => block.presentation)),
    );
    for (const presentation of expect.contentPresentations) {
      if (!contentPresentations.has(presentation)) {
        failures.push(`expected content presentation ${presentation}`);
      }
    }
  }
  if (expect.contentPresentationCounts) {
    const contentPresentationCounts = parsed.pages
      .flatMap((page) => page.contentBlocks)
      .reduce((counts, block) => {
        const presentation = block.presentation ?? "undefined";
        counts[presentation] = (counts[presentation] ?? 0) + 1;
        return counts;
      }, {});
    for (const [presentation, expectedCount] of Object.entries(expect.contentPresentationCounts)) {
      const actualCount = contentPresentationCounts[presentation] ?? 0;
      if (actualCount !== expectedCount) {
        failures.push(
          `expected ${expectedCount} ${presentation} content blocks but got ${actualCount}`,
        );
      }
    }
  }
  const contentText = parsed.pages
    .flatMap((page) => page.contentBlocks.map((block) => block.text))
    .join("\n");
  for (const fragment of expect.contentTextIncludes ?? []) {
    if (!contentText.includes(fragment)) {
      failures.push(`page content missing ${fragment}`);
    }
  }
  for (const fragment of expect.contentTextExcludes ?? []) {
    if (contentText.includes(fragment)) {
      failures.push(`page content unexpectedly contains ${fragment}`);
    }
  }
  if (
    expect.roundTripContentPresentations?.length
    || expect.roundTripContentPresentationsAbsent?.length
    || expect.roundTripTeacherAnswerIncludes?.length
    || expect.roundTripMissingWordCounts?.length
    || expect.roundTripMissingWordDistractorCounts?.length
    || expect.roundTripSerializedIncludes?.length
    || expect.roundTripEmbeddedImageCount != null
  ) {
    const generated = await buildNewTemplateDocx(parsed, `${testCase.name}.docx`);
    const reparsed = await parseLessonDocx(generated.buffer);
    const roundTripPresentations = new Set(
      reparsed.pages.flatMap((page) => page.contentBlocks.map((block) => block.presentation)),
    );
    const roundTripSerialized = JSON.stringify(reparsed);
    for (const presentation of expect.roundTripContentPresentations ?? []) {
      if (!roundTripPresentations.has(presentation)) {
        failures.push(`round-trip template lost content presentation ${presentation}`);
      }
    }
    for (const presentation of expect.roundTripContentPresentationsAbsent ?? []) {
      if (roundTripPresentations.has(presentation)) {
        failures.push(`round-trip template unexpectedly added content presentation ${presentation}`);
      }
    }
    const roundTripQuestions = flatQuestions(reparsed);
    for (const fragment of expect.roundTripTeacherAnswerIncludes ?? []) {
      if (!roundTripQuestions.some(({ question }) => String(question.raw?.teacherAnswerHtml ?? "").includes(fragment))) {
        failures.push(`round-trip template lost teacher answer ${fragment}`);
      }
    }
    for (const fragment of expect.roundTripSerializedIncludes ?? []) {
      if (!roundTripSerialized.includes(fragment)) {
        failures.push(`round-trip template lost serialized content ${fragment}`);
      }
    }
    if (expect.roundTripMissingWordCounts?.length) {
      const actual = roundTripQuestions
        .map(({ question }) => question.parsed?.missingWords?.length ?? 0)
        .filter((count) => count > 0);
      if (JSON.stringify(actual) !== JSON.stringify(expect.roundTripMissingWordCounts)) {
        failures.push(`round-trip missing-word counts expected ${JSON.stringify(expect.roundTripMissingWordCounts)} but got ${JSON.stringify(actual)}`);
      }
    }
    if (expect.roundTripMissingWordDistractorCounts?.length) {
      const actual = roundTripQuestions
        .map(({ question }) => question.parsed?.missingWordDistractors?.length ?? 0)
        .filter((count) => count > 0);
      if (JSON.stringify(actual) !== JSON.stringify(expect.roundTripMissingWordDistractorCounts)) {
        failures.push(`round-trip missing-word distractor counts expected ${JSON.stringify(expect.roundTripMissingWordDistractorCounts)} but got ${JSON.stringify(actual)}`);
      }
    }
    if (expect.roundTripEmbeddedImageCount != null) {
      const actual = reparsed.pages.reduce(
        (sum, page) =>
          sum +
          page.contentBlocks.reduce(
            (contentSum, block) => contentSum + (block.embeddedImages?.length ?? 0),
            0,
          ) +
          page.questions.reduce(
            (questionSum, question) =>
              questionSum + (question.raw?.embeddedImages?.length ?? 0),
            0,
          ),
        0,
      );
      if (actual !== expect.roundTripEmbeddedImageCount) {
        failures.push(
          `round-trip embedded-image count expected ${expect.roundTripEmbeddedImageCount} but got ${actual}`,
        );
      }
    }
  }
  if (expect.questionTypeSequence?.length) {
    const actual = questions.map(({ question }) => question.questionType);
    if (JSON.stringify(actual) !== JSON.stringify(expect.questionTypeSequence)) {
      failures.push(`expected question type sequence ${JSON.stringify(expect.questionTypeSequence)} but got ${JSON.stringify(actual)}`);
    }
  }
  for (const fragment of expect.questionTextIncludes ?? []) {
    if (!questions.some(({ question }) => String(question.questionText ?? "").includes(fragment))) {
      failures.push(`question text missing ${fragment}`);
    }
  }
  for (const fragment of expect.questionTextExcludes ?? []) {
    if (questions.some(({ question }) => String(question.questionText ?? "").includes(fragment))) {
      failures.push(`question text unexpectedly contains ${fragment}`);
    }
  }
  for (const fragment of expect.questionSourceLinksExclude ?? []) {
    if (questions.some(({ question }) => String(question.sourceLink ?? "").includes(fragment))) {
      failures.push(`question source link unexpectedly contains ${fragment}`);
    }
  }
  for (const fragment of expect.promptHtmlIncludes ?? []) {
    if (!questions.some(({ question }) => String(question.raw?.promptHtml ?? "").includes(fragment))) {
      failures.push(`prompt HTML missing ${fragment}`);
    }
  }
  for (const fragment of expect.promptHtmlExcludes ?? []) {
    if (questions.some(({ question }) => String(question.raw?.promptHtml ?? "").includes(fragment))) {
      failures.push(`prompt HTML unexpectedly contains ${fragment}`);
    }
  }
  for (const fragment of expect.responseTemplateIncludes ?? []) {
    if (!questions.some(({ question }) => String(question.raw?.responseTemplateHtml ?? "").includes(fragment))) {
      failures.push(`response template missing ${fragment}`);
    }
  }
  for (const fragment of expect.responseTemplateExcludes ?? []) {
    if (questions.some(({ question }) => String(question.raw?.responseTemplateHtml ?? "").includes(fragment))) {
      failures.push(`response template unexpectedly contains ${fragment}`);
    }
  }
  for (const fragment of expect.teacherAnswerIncludes ?? []) {
    if (!questions.some(({ question }) => String(question.raw?.teacherAnswerHtml ?? "").includes(fragment))) {
      failures.push(`teacher answer missing ${fragment}`);
    }
  }
  if (expect.pairCounts?.length) {
    const actual = questions
      .map(({ question }) => question.parsed?.pairs?.length ?? 0)
      .filter((count) => count > 0);
    if (JSON.stringify(actual) !== JSON.stringify(expect.pairCounts)) {
      failures.push(`expected pair counts ${JSON.stringify(expect.pairCounts)} but got ${JSON.stringify(actual)}`);
    }
  }
  if (expect.matchingDistractorCounts?.length) {
    const actual = questions
      .map(({ question }) => question.parsed?.matchingDistractors?.length ?? 0)
      .filter((count) => count > 0);
    if (JSON.stringify(actual) !== JSON.stringify(expect.matchingDistractorCounts)) {
      failures.push(`expected matching distractor counts ${JSON.stringify(expect.matchingDistractorCounts)} but got ${JSON.stringify(actual)}`);
    }
  }
  if (expect.optionCounts?.length) {
    const actual = questions
      .map(({ question }) => question.parsed?.options?.length ?? 0)
      .filter((count) => count > 0);
    if (JSON.stringify(actual) !== JSON.stringify(expect.optionCounts)) {
      failures.push(`expected option counts ${JSON.stringify(expect.optionCounts)} but got ${JSON.stringify(actual)}`);
    }
  }
  if (expect.correctOptionCounts?.length) {
    const actual = questions
      .map(({ question }) => question.parsed?.correctOptionIndexes?.length ?? 0)
      .filter((count, index) => (questions[index]?.question.parsed?.options?.length ?? 0) > 0);
    if (JSON.stringify(actual) !== JSON.stringify(expect.correctOptionCounts)) {
      failures.push(`expected correct-option counts ${JSON.stringify(expect.correctOptionCounts)} but got ${JSON.stringify(actual)}`);
    }
  }
  for (const excludedValue of expect.optionValuesExclude ?? []) {
    if (questions.some(({ question }) => (question.parsed?.options ?? []).includes(excludedValue))) {
      failures.push(`option values unexpectedly contain ${excludedValue}`);
    }
  }
  if (expect.missingWordCounts?.length) {
    const actual = questions
      .map(({ question }) => question.parsed?.missingWords?.length ?? 0)
      .filter((count) => count > 0);
    if (JSON.stringify(actual) !== JSON.stringify(expect.missingWordCounts)) {
      failures.push(`expected missing-word counts ${JSON.stringify(expect.missingWordCounts)} but got ${JSON.stringify(actual)}`);
    }
  }
  if (expect.missingWordDistractorCounts?.length) {
    const actual = questions
      .map(({ question }) => question.parsed?.missingWordDistractors?.length ?? 0)
      .filter((count) => count > 0);
    if (JSON.stringify(actual) !== JSON.stringify(expect.missingWordDistractorCounts)) {
      failures.push(`expected missing-word distractor counts ${JSON.stringify(expect.missingWordDistractorCounts)} but got ${JSON.stringify(actual)}`);
    }
  }
  if (expect.markedWordCounts?.length) {
    const actual = questions
      .map(({ question }) => question.parsed?.markedWords?.length ?? 0)
      .filter((count) => count > 0);
    if (JSON.stringify(actual) !== JSON.stringify(expect.markedWordCounts)) {
      failures.push(`expected marked-word counts ${JSON.stringify(expect.markedWordCounts)} but got ${JSON.stringify(actual)}`);
    }
  }
  if (expect.mergedContentBlockCountAtMost != null) {
    const mergedCount = parsed.pages.reduce(
      (sum, page) => sum + mergeAdjacentContentBlocks(page.contentBlocks).length,
      0,
    );
    if (mergedCount > expect.mergedContentBlockCountAtMost) {
      failures.push(`expected at most ${expect.mergedContentBlockCountAtMost} merged content blocks but got ${mergedCount}`);
    }
  }
  for (const prefix of expect.issuePrefixesPresent ?? []) {
    if (!hasPrefix(keys, prefix)) {
      failures.push(`expected issue prefix ${prefix}`);
    }
  }
  for (const prefix of expect.issuePrefixesAbsent ?? []) {
    if (hasPrefix(keys, prefix)) {
      failures.push(`unexpected issue prefix ${prefix}`);
    }
  }
  if (expect.serializedIncludes && !serialized.includes(expect.serializedIncludes)) {
    failures.push(`serialized output missing ${expect.serializedIncludes}`);
  }
  for (const fragment of expect.serializedExcludes ?? []) {
    if (serialized.includes(fragment)) {
      failures.push(`serialized output unexpectedly contains ${fragment}`);
    }
  }
  if (expect.parsedPath) {
    const value = getParsedPathValue(questions[0]?.question, expect.parsedPath);
    if (!Array.isArray(value) || value.length === 0) {
      failures.push(`expected parsed.${expect.parsedPath} to be non-empty`);
    }
  }
  if (expect.responseTemplate) {
    const hasTemplate = questions.some(({ question }) => question.raw?.responseTemplateHtml);
    if (!hasTemplate) {
      failures.push("expected responseTemplateHtml");
    }
  }
  if (expect.teacherAnswer) {
    const hasTeacherAnswer = questions.some(({ question }) => question.raw?.teacherAnswerHtml);
    if (!hasTeacherAnswer) {
      failures.push("expected teacherAnswerHtml");
    }
  }
  if (expect.promptHtmlIncludesTable) {
    const hasTable = questions.some(({ question }) => /<table/i.test(question.raw?.promptHtml ?? ""));
    if (!hasTable) {
      failures.push("expected promptHtml to preserve nested table");
    }
  }
  if (
    expect.renderedIncludes?.length
    || expect.renderedExcludes?.length
    || expect.moduleXmlIncludes?.length
    || expect.moduleXmlExcludes?.length
    || expect.moduleQuestionTypes?.length
    || expect.artifactPageCount !== undefined
    || expect.splitPageNumbers?.length
    || expect.firstPageContentEmpty
    || expect.firstPageQuestionsInclude
    || expect.secondPageContentIncludes
  ) {
    const artifacts = await buildModuleArtifactsFromParsedLessonAsync(parsed, {
      category: testCase.name,
      designProfile: testCase.renderDesignProfile,
      contentPlacementMode: testCase.renderContentPlacementMode,
    });
    const renderedHtml = artifacts.pageEmbeds.map((page) => page.html).join("\n");
    for (const expectedFragment of expect.renderedIncludes ?? []) {
      if (!renderedHtml.includes(expectedFragment)) {
        failures.push(`rendered output missing ${expectedFragment}`);
      }
    }
    for (const unexpectedFragment of expect.renderedExcludes ?? []) {
      if (renderedHtml.includes(unexpectedFragment)) {
        failures.push(`rendered output unexpectedly contains ${unexpectedFragment}`);
      }
    }
    for (const expectedFragment of expect.moduleXmlIncludes ?? []) {
      if (!artifacts.moduleXml.includes(expectedFragment)) {
        failures.push(`module XML missing ${expectedFragment}`);
      }
    }
    for (const unexpectedFragment of expect.moduleXmlExcludes ?? []) {
      if (artifacts.moduleXml.includes(unexpectedFragment)) {
        failures.push(`module XML unexpectedly contains ${unexpectedFragment}`);
      }
    }
    if (expect.moduleQuestionTypes?.length) {
      const actualTypes = [...artifacts.moduleXml.matchAll(/<question type="([^"]+)">/gu)]
        .map((match) => match[1])
        .filter((type) => type !== "category" && type !== "description");
      if (JSON.stringify(actualTypes) !== JSON.stringify(expect.moduleQuestionTypes)) {
        failures.push(`expected module question types ${JSON.stringify(expect.moduleQuestionTypes)} but got ${JSON.stringify(actualTypes)}`);
      }
    }
    if (
      expect.artifactPageCount !== undefined
      && artifacts.pageEmbeds.length !== expect.artifactPageCount
    ) {
      failures.push(`expected ${expect.artifactPageCount} artifact pages but got ${artifacts.pageEmbeds.length}`);
    }
    if (expect.splitPageNumbers?.length) {
      const actualPageNumbers = artifacts.splitPageEmbeds.map((page) => page.pageNumber);
      if (JSON.stringify(actualPageNumbers) !== JSON.stringify(expect.splitPageNumbers)) {
        failures.push(`expected split page numbers ${JSON.stringify(expect.splitPageNumbers)} but got ${JSON.stringify(actualPageNumbers)}`);
      }
    }
    if (expect.firstPageContentEmpty && (artifacts.pageEmbeds[0]?.contentHtml ?? "").trim()) {
      failures.push("expected the first artifact page to have no separate content column");
    }
    if (
      expect.firstPageQuestionsInclude
      && !(artifacts.pageEmbeds[0]?.questionsHtml ?? "").includes(expect.firstPageQuestionsInclude)
    ) {
      failures.push(`first artifact page questions missing ${expect.firstPageQuestionsInclude}`);
    }
    if (
      expect.secondPageContentIncludes
      && !(artifacts.pageEmbeds[1]?.contentHtml ?? "").includes(expect.secondPageContentIncludes)
    ) {
      failures.push(`second artifact page content missing ${expect.secondPageContentIncludes}`);
    }
  }

  return failures;
}

await mkdir(outputDir, { recursive: true });

const results = [];
for (const testCase of cases) {
  const buffer = await makeDocxBuffer(testCase);
  const filePath = path.join(outputDir, `${testCase.name}.docx`);
  await writeFile(filePath, buffer);
  let parsed = null;
  let analysis = null;
  let failures = [];
  try {
    parsed = await parseLessonDocx(buffer);
    analysis = analyzeWordFlow({
      fileName: `${testCase.name}.docx`,
      parsedLesson: parsed,
      sourceFormat: parsed.sourceFormat ?? "legacy-table",
    });
    failures = await evaluateCase(testCase, parsed, analysis);
  } catch (error) {
    failures = [`parser threw: ${error instanceof Error ? error.message : String(error)}`];
  }

  results.push({
    name: testCase.name,
    ok: failures.length === 0,
    failures,
    parsedSummary: parsed
      ? {
          pages: parsed.pages.length,
          questions: flatQuestions(parsed).length,
          contentBlocks: parsed.pages.reduce((sum, page) => sum + page.contentBlocks.length, 0),
        }
      : null,
    issues: analysis?.issues.map((issue) => ({
      key: issue.key,
      title: issue.title,
      severity: issue.severity,
      status: issue.status,
    })) ?? [],
  });
}

const singleWorkFolderFiles = [
  "1פתיחה ומבוא המשורר שצעד לבד מעודכן.docx",
  "2פתיחה ומבוא קולות בחשיכה מעודכן.docx",
  "3קריאה ועיון - בתים א' - ב'.docx",
  "4קריאה ועיון - בתים ג' - ד'.docx",
  "5העמקה דמות ההלך.docx",
  "6העמקה - עולם נמס ונעלם.docx",
  "בְּלֵילוֹת הַסְּתָו. השירdocx.docx",
  "בלילות הסתיו - משימות מעודכןAI.docx",
  "מדריך למורה - ניתוח השיר.docx",
];
const inferredFolderUnitName = inferDriveFolderUnitName(
  "בלילות הסתיו דוד פוגל כותבת אורלי בכר",
  singleWorkFolderFiles,
);
const inferredLessonNumbers = singleWorkFolderFiles
  .slice(0, 6)
  .map((fileName) => inferLessonMetaFromFileName(fileName).lessonNumber);
const folderGroupingFailures = [];
if (inferredFolderUnitName !== "בלילות הסתיו") {
  folderGroupingFailures.push(
    `expected one folder unit name "בלילות הסתיו" but got "${inferredFolderUnitName}"`,
  );
}
if (JSON.stringify(inferredLessonNumbers) !== JSON.stringify(["1", "2", "3", "4", "5", "6"])) {
  folderGroupingFailures.push(
    `expected attached lesson numbers 1-6 but got ${JSON.stringify(inferredLessonNumbers)}`,
  );
}
results.push({
  name: "64-drive-folder-groups-documents-as-one-work",
  ok: folderGroupingFailures.length === 0,
  failures: folderGroupingFailures,
  parsedSummary: null,
  issues: [],
});

const toshbaSettings = createToshbaTemplateSettings();
const toshbaStrictDesignFailures = [];
const serializedToshbaSettings = JSON.stringify(toshbaSettings.templates);
const forbiddenLegacyToshbaFragments = [
  "word-toshba-question",
  "word-toshba-thought",
  "word-toshba-commentary",
  "🎬 צפו בסרטון",
  "מקור להעמקה",
  "התאמה וסידור",
  "שאלת סקר",
];
for (const fragment of forbiddenLegacyToshbaFragments) {
  if (serializedToshbaSettings.includes(fragment)) {
    toshbaStrictDesignFailures.push(`legacy Toshba design fragment is still configured: ${fragment}`);
  }
}

const neutralToshbaSections = [
  ["content.pageBody", toshbaSettings.templates.content.pageBody.shellHtml],
  ["content.thought", toshbaSettings.templates.content.thought.shellHtml],
  ["content.commentary", toshbaSettings.templates.content.commentary.shellHtml],
  ["content.video", toshbaSettings.templates.content.video.shellHtml],
  ["content.link", toshbaSettings.templates.content.link.shellHtml],
  ["questions.american", toshbaSettings.templates.questions.american.shellHtml],
  ["questions.survey", toshbaSettings.templates.questions.survey.shellHtml],
  ["questions.open", toshbaSettings.templates.questions.open.shellHtml],
  ["questions.fill", toshbaSettings.templates.questions.fill.shellHtml],
  ["questions.fit", toshbaSettings.templates.questions.fit.shellHtml],
];
const decorativeStylePattern = /(?:background(?:-color)?|box-shadow|border-radius|border-(?:right|left|top|bottom))\s*:/iu;
for (const [sectionPath, shellHtml] of neutralToshbaSections) {
  if (decorativeStylePattern.test(shellHtml)) {
    toshbaStrictDesignFailures.push(`${sectionPath} unexpectedly contains an undocumented decorative wrapper`);
  }
}

const markerShell = toshbaSettings.templates.questions.marker.shellHtml;
for (const fragment of [
  "word-toshba-wordselect-text",
  "background-color:#F5F5F5",
  "border:2px solid #CCCCCC",
  "border-radius:15px",
]) {
  if (!markerShell.includes(fragment)) {
    toshbaStrictDesignFailures.push(`documented Toshba marker design is missing ${fragment}`);
  }
}

results.push({
  name: "65-toshba-document-is-the-only-design-source",
  ok: toshbaStrictDesignFailures.length === 0,
  failures: toshbaStrictDesignFailures,
  parsedSummary: null,
  issues: [],
});

const failures = results.filter((result) => !result.ok);
const report = {
  generatedAt: new Date().toISOString(),
  summary: {
    cases: results.length,
    passed: results.length - failures.length,
    failed: failures.length,
  },
  failures,
  results,
};

const reportPath = path.join(outputDir, "synthetic-killer-report.json");
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

console.log(JSON.stringify(report.summary, null, 2));
console.log(`Report written to ${reportPath}`);

if (failures.length > 0) {
  process.exitCode = 1;
}
