import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";
import { DOMParser } from "@xmldom/xmldom";

const inputPath = path.resolve(process.env.WORD_DOCX_INSPECT_PATH ?? "");
const outputPath = path.resolve(
  process.env.WORD_DOCX_INSPECT_OUTPUT ?? "output/qa/live/word-docx-structure.json",
);

if (!process.env.WORD_DOCX_INSPECT_PATH) {
  throw new Error("WORD_DOCX_INSPECT_PATH is required.");
}

function elements(parent, localName) {
  return Array.from(parent.childNodes ?? []).filter(
    (node) => node.nodeType === 1 && (!localName || node.localName === localName),
  );
}

function descendants(parent, localName) {
  return Array.from(parent.getElementsByTagNameNS("*", localName));
}

function attr(node, localName) {
  const values = Array.from(node?.attributes ?? []);
  return values.find((value) => value.localName === localName)?.value ?? null;
}

function paragraphText(paragraph) {
  const parts = [];
  for (const node of descendants(paragraph, "r")) {
    for (const child of elements(node)) {
      if (child.localName === "t") {
        parts.push(child.textContent ?? "");
      } else if (child.localName === "br" || child.localName === "cr") {
        parts.push("\n");
      } else if (child.localName === "tab") {
        parts.push("\t");
      }
    }
  }
  return parts.join("").replace(/[ \t]+\n/gu, "\n").trim();
}

function runSummary(run) {
  const text = elements(run)
    .flatMap((child) => {
      if (child.localName === "t") {
        return [child.textContent ?? ""];
      }
      if (child.localName === "br" || child.localName === "cr") {
        return ["\n"];
      }
      if (child.localName === "tab") {
        return ["\t"];
      }
      return [];
    })
    .join("");
  const properties = elements(run, "rPr")[0];
  return {
    text,
    highlight: attr(descendants(properties ?? run, "highlight")[0], "val"),
    color: attr(descendants(properties ?? run, "color")[0], "val"),
    shading: attr(descendants(properties ?? run, "shd")[0], "fill"),
    bold: descendants(properties ?? run, "b").length > 0,
    underline: attr(descendants(properties ?? run, "u")[0], "val"),
  };
}

function paragraphSummary(paragraph, index) {
  return {
    index,
    kind: "paragraph",
    text: paragraphText(paragraph),
    highlights: [...new Set(descendants(paragraph, "highlight").map((node) => attr(node, "val")).filter(Boolean))],
    colors: [...new Set(descendants(paragraph, "color").map((node) => attr(node, "val")).filter(Boolean))],
    bold: descendants(paragraph, "b").length > 0,
    list: descendants(paragraph, "numPr").length > 0,
    breakCount: descendants(paragraph, "br").length + descendants(paragraph, "cr").length,
    embeddedImageRelationshipIds: [
      ...new Set(
        descendants(paragraph, "blip")
          .map((node) => attr(node, "embed"))
          .filter(Boolean),
      ),
    ],
    commentIds: [
      ...new Set(
        ["commentRangeStart", "commentRangeEnd", "commentReference"]
          .flatMap((name) => descendants(paragraph, name))
          .map((node) => attr(node, "id"))
          .filter(Boolean),
      ),
    ],
    runs: descendants(paragraph, "r")
      .map(runSummary)
      .filter((run) => run.text),
  };
}

function blockSummary(node, index) {
  if (node.localName === "p") {
    return paragraphSummary(node, index);
  }
  if (node.localName === "tbl") {
    return tableSummary(node, index);
  }
  return { index, kind: node.localName };
}

function tableSummary(table, index) {
  return {
    index,
    kind: "table",
    rows: elements(table, "tr").map((row) =>
      elements(row, "tc").map((cell) => ({
        blocks: elements(cell).map((child, blockIndex) => blockSummary(child, blockIndex + 1)),
      })),
    ),
  };
}

const buffer = await readFile(inputPath);
const zip = await JSZip.loadAsync(buffer);
const xml = await zip.file("word/document.xml")?.async("text");
if (!xml) {
  throw new Error("word/document.xml is missing.");
}

const documentValue = new DOMParser().parseFromString(xml, "application/xml");
const commentsXml = await zip.file("word/comments.xml")?.async("text");
const comments = commentsXml
  ? Array.from(
      new DOMParser()
        .parseFromString(commentsXml, "application/xml")
        .getElementsByTagNameNS("*", "comment"),
    ).map((comment) => ({
      id: attr(comment, "id"),
      author: attr(comment, "author"),
      text: descendants(comment, "t").map((node) => node.textContent ?? "").join("").trim(),
    }))
  : [];
const body = documentValue.getElementsByTagNameNS("*", "body")[0];
if (!body) {
  throw new Error("Word body is missing.");
}

const blocks = elements(body).map((node, index) => blockSummary(node, index + 1));

const report = { inputPath, blockCount: blocks.length, comments, blocks };
await mkdir(path.dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
console.log(`Report written to ${outputPath}`);
