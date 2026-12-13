import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { JSDOM } from "jsdom";
import { parseLessonDocx } from "../../src/word-lesson/parseLessonDocx.ts";
import { fetchGoogleDriveFolderListing, downloadGoogleDriveWordFile } from "../../src/word-lesson/parse/googleDriveFolder.ts";

const folderUrl = process.env.WORD_DRIVE_FOLDER_URL;
const output = process.env.WORD_TRANSFER_OUTPUT_DIR;
if (!folderUrl || !output) throw new Error("WORD_DRIVE_FOLDER_URL and WORD_TRANSFER_OUTPUT_DIR are required");
fs.mkdirSync(output, { recursive: true });
const write = (name, value) => fs.writeFileSync(path.join(output, name), typeof value === "string" ? value : JSON.stringify(value, null, 2));
const listing = await fetchGoogleDriveFolderListing(folderUrl);
write("drive-listing.json", listing);
const summaries = [];
for (const file of listing.files.sort((a, b) => a.fileName.localeCompare(b.fileName, "he", { numeric: true }))) {
  const buffer = await downloadGoogleDriveWordFile(file);
  fs.writeFileSync(path.join(output, `${file.fileId}.docx`), buffer);
  const zip = await JSZip.loadAsync(buffer);
  const xml = await zip.file("word/document.xml").async("string");
  const document = new JSDOM(xml, { contentType: "text/xml" }).window.document;
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const paragraphs = [...document.getElementsByTagNameNS(ns, "p")].map((p, index) => ({
    index,
    text: [...p.getElementsByTagNameNS(ns, "t")].map(t => t.textContent).join(""),
    highlights: [...p.getElementsByTagNameNS(ns, "r")].map(r => ({
      text: [...r.getElementsByTagNameNS(ns, "t")].map(t => t.textContent).join(""),
      highlight: r.getElementsByTagNameNS(ns, "highlight")[0]?.getAttributeNS(ns, "val"),
      color: r.getElementsByTagNameNS(ns, "color")[0]?.getAttributeNS(ns, "val"),
    })).filter(r => r.highlight || r.color),
  }));
  write(`${file.fileId}.source.json`, paragraphs);
  write(`${file.fileId}.source.txt`, paragraphs.map(p => `${p.index}: ${p.text}`).join("\n"));
  if (zip.file("word/comments.xml")) write(`${file.fileId}.comments.xml`, await zip.file("word/comments.xml").async("string"));
  const parsed = await parseLessonDocx(buffer);
  write(`${file.fileId}.parsed.json`, parsed);
  const pages = parsed.pages.map(p => ({
    pageNumber: p.pageNumber, title: p.pageTitle,
    content: p.contentBlocks.map(b => ({ kind: b.kind, presentation: b.presentation, text: b.text, images: b.embeddedImages?.length ?? 0, html: b.formattedHtml })),
    questions: p.questions.map(q => ({ number: q.questionNumber, type: q.questionType, text: q.questionText, parsed: q.parsed, response: q.raw.responseTemplateHtml, teacher: q.raw.teacherAnswerHtml, sourceLink: q.sourceLink })),
  }));
  write(`${file.fileId}.review.json`, { meta: parsed.meta, sourceFormat: parsed.sourceFormat, pages });
  const questions = pages.flatMap(p => p.questions);
  const summary = { fileId: file.fileId, fileName: file.fileName, bytes: buffer.length, meta: parsed.meta, pages: pages.length, questions: questions.length, types: Object.fromEntries([...new Set(questions.map(q => q.type))].map(type => [type, questions.filter(q => q.type === type).length])), comments: Boolean(zip.file("word/comments.xml")) };
  summaries.push(summary);
  write("inspection-summary.json", summaries);
  console.log(JSON.stringify(summary));
}
