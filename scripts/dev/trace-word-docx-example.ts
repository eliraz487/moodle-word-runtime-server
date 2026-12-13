import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { buildSplitScreenXml, type SplitScreenXmlItem } from "../../src/render/split-screen-xml";
import { parseLessonDocx } from "../../src/word-lesson/parseLessonDocx";
import { buildModuleArtifactsFromParsedLessonAsync } from "../../src/word-lesson/lessonModuleArtifacts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outputDir = path.resolve(__dirname, "../../output/dev/word-xml-reading-example");

function paragraph(text: string, options: { highlighted?: boolean } = {}): string {
  const rPr = options.highlighted ? "<w:rPr><w:highlight w:val=\"yellow\"/></w:rPr>" : "";
  return `<w:p><w:r>${rPr}<w:t>${text}</w:t></w:r></w:p>`;
}

function cell(paragraphs: string[]): string {
  return `<w:tc>${paragraphs.join("")}</w:tc>`;
}

function table(cells: string[]): string {
  return `<w:tbl><w:tr>${cells.join("")}</w:tr></w:tbl>`;
}

const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document
  xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    ${paragraph("עמוד 1")}
    ${table([
      cell([
        paragraph("כותרת: פתיחה לשיעור"),
        paragraph("קראו את הפתיחה וענו על השאלה."),
      ]),
      cell([
        paragraph("סוג שאלה: רב ברירה"),
        paragraph("1. מה מטרת הפתיחה?"),
        paragraph("א. לעורר סקרנות", { highlighted: true }),
        paragraph("ב. לסכם את כל היצירה"),
        paragraph("ג. להציג רק פרטים טכניים"),
      ]),
    ])}
  </w:body>
</w:document>`;

const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
</Relationships>`;

async function buildDocxBuffer(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("word/document.xml", documentXml);
  zip.file("word/_rels/document.xml.rels", relsXml);
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

function buildSplitXmlFromArtifacts(
  artifacts: Awaited<ReturnType<typeof buildModuleArtifactsFromParsedLessonAsync>>,
): string {
  return buildSplitScreenXml(
    artifacts.splitPageEmbeds.map((page, index) => {
      const items: SplitScreenXmlItem[] = [
        {
          id: `parsed-page-${page.sourcePageNumbers.join("-")}-content`,
          widgetType: "parsedWordContent",
          area: 1,
          index: 1,
          html: page.contentHtml?.trim() || "<p></p>",
        },
      ];

      return {
        pageNumber: page.pageNumber,
        sourcePayloadIndex: index,
        sourceSlide: page.sourcePageNumbers[0] ?? page.pageNumber,
        items,
      };
    }),
  );
}

async function main(): Promise<void> {
  await mkdir(outputDir, { recursive: true });

  const docxBuffer = await buildDocxBuffer();
  const parsedLesson = await parseLessonDocx(docxBuffer);
  const artifacts = await buildModuleArtifactsFromParsedLessonAsync(parsedLesson, {
    categoryPath: "$course$/Imported/WordLessonExample",
    contentPlacementMode: "questionAdjacent",
    includePageDescriptionQuestions: false,
  });
  const splitXml = buildSplitXmlFromArtifacts(artifacts);

  await Promise.all([
    writeFile(path.join(outputDir, "example.docx"), docxBuffer),
    writeFile(path.join(outputDir, "document.xml"), documentXml, "utf8"),
    writeFile(path.join(outputDir, "parsed-lesson.json"), JSON.stringify(parsedLesson, null, 2), "utf8"),
    writeFile(path.join(outputDir, "module.xml"), artifacts.moduleXml, "utf8"),
    writeFile(path.join(outputDir, "split.xml"), splitXml, "utf8"),
  ]);

  console.log(`Wrote Word XML trace example to: ${outputDir}`);
  console.log(`Pages: ${parsedLesson.pages.length}`);
  console.log(`Questions: ${parsedLesson.pages.reduce((sum, page) => sum + page.questions.length, 0)}`);
  console.log(`Quiz items: ${artifacts.quizItemCount}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
