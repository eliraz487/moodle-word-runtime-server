import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "../..");
const sourcePath = path.join(repoRoot, "docs", "WORD_NEW_TEMPLATE_USER_GUIDE_HE.md");
const outputPath = path.join(repoRoot, "docs", "WORD_NEW_TEMPLATE_USER_GUIDE_HE.docx");

const BODY_FONT = "Arial";
const HEADING_FONT = "Arial";
const CODE_FONT = "Arial";
const CONTENT_WIDTH_DXA = 9360;

const TOKENS = {
  title: { size: 42, bold: true, color: "0B2545", before: 0, after: 220, font: HEADING_FONT },
  subtitle: { size: 25, bold: false, color: "374151", before: 0, after: 180, font: BODY_FONT },
  h1: { size: 31, bold: true, color: "0F4F97", before: 320, after: 150, font: HEADING_FONT },
  h2: { size: 26, bold: true, color: "1F4D78", before: 240, after: 110, font: HEADING_FONT },
  h3: { size: 23, bold: true, color: "111827", before: 170, after: 80, font: HEADING_FONT },
  body: { size: 23, bold: false, color: "111827", before: 0, after: 130, font: BODY_FONT },
  code: { size: 21, bold: false, color: "111827", before: 0, after: 80, font: CODE_FONT },
  tableHeader: { size: 20, bold: true, color: "0B2545", before: 0, after: 40, font: BODY_FONT },
  tableCell: { size: 20, bold: false, color: "111827", before: 0, after: 40, font: BODY_FONT },
  callout: { size: 22, bold: false, color: "0B2545", before: 0, after: 60, font: BODY_FONT },
};

function escapeXml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function runXml(text, token, options = {}) {
  const runFont = token.font;
  const bold = options.bold ?? token.bold;
  const runProps = [
    `<w:rFonts w:ascii="${runFont}" w:hAnsi="${runFont}" w:cs="${runFont}"/>`,
    `<w:sz w:val="${token.size}"/>`,
    `<w:szCs w:val="${token.size}"/>`,
    `<w:color w:val="${options.color ?? token.color}"/>`,
    "<w:rtl/>",
    bold ? "<w:b/><w:bCs/>" : "",
    options.highlighted ? '<w:highlight w:val="yellow"/>' : "",
  ].join("");

  return `<w:r><w:rPr>${runProps}</w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
}

function textRunsXml(text, token, code = false) {
  const source = code ? String(text) : String(text).replace(/`/g, "");
  const parts = source.split(/(==.+?==|\*\*.+?\*\*)/gu);

  return parts
    .map((part) => {
      if (!part) {
        return "";
      }

      if (part.startsWith("==") && part.endsWith("==")) {
        return runXml(part.slice(2, -2), token, { highlighted: true });
      }

      if (part.startsWith("**") && part.endsWith("**")) {
        return runXml(part.slice(2, -2), token, { bold: true });
      }

      return runXml(part, token);
    })
    .join("");
}

function paragraph(text, options = {}) {
  const {
    style = "body",
    numId = null,
    code = false,
    keepNext = false,
    shading = null,
    borderColor = null,
    leftIndent = 0,
    rightIndent = 0,
  } = options;
  const token = TOKENS[code ? "code" : style] ?? TOKENS.body;
  const paragraphProps = [
    "<w:bidi/>",
    '<w:jc w:val="start"/>',
    `<w:spacing w:before="${token.before}" w:after="${token.after}" w:line="310" w:lineRule="auto"/>`,
    keepNext ? "<w:keepNext/>" : "",
    leftIndent || rightIndent
      ? `<w:ind w:left="${leftIndent}" w:right="${rightIndent}"/>`
      : "",
    numId ? `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${numId}"/></w:numPr>` : "",
    shading ? `<w:shd w:fill="${shading}"/>` : "",
    borderColor
      ? `<w:pBdr><w:left w:val="single" w:sz="10" w:space="6" w:color="${borderColor}"/></w:pBdr>`
      : "",
  ].join("");

  return `<w:p><w:pPr>${paragraphProps}</w:pPr>${textRunsXml(text, token, code)}</w:p>`;
}

function cellParagraph(text, token, options = {}) {
  const paragraphProps = [
    "<w:bidi/>",
    '<w:jc w:val="start"/>',
    '<w:spacing w:before="0" w:after="50" w:line="290" w:lineRule="auto"/>',
    options.keepNext ? "<w:keepNext/>" : "",
  ].join("");

  return `<w:p><w:pPr>${paragraphProps}</w:pPr>${textRunsXml(text, token, false)}</w:p>`;
}

function tableColumnWidths(columnCount) {
  if (columnCount === 2) {
    return [3600, CONTENT_WIDTH_DXA - 3600];
  }
  if (columnCount === 3) {
    return [2200, 3580, 3580];
  }
  if (columnCount === 4) {
    return [1700, 2550, 2550, 2560];
  }

  const width = Math.floor(CONTENT_WIDTH_DXA / Math.max(columnCount, 1));
  return Array.from({ length: columnCount }, (_, index) =>
    index === columnCount - 1 ? CONTENT_WIDTH_DXA - width * (columnCount - 1) : width,
  );
}

function tableCellXml(value, width, options = {}) {
  const fill = options.fill ?? "FFFFFF";
  const token = options.header ? TOKENS.tableHeader : TOKENS.tableCell;
  const text = String(value ?? "").trim();
  const lines = text ? text.split(/\n+/u) : [""];

  return `<w:tc>
    <w:tcPr>
      <w:tcW w:w="${width}" w:type="dxa"/>
      <w:vAlign w:val="center"/>
      <w:shd w:fill="${fill}"/>
      <w:tcMar>
        <w:top w:w="120" w:type="dxa"/>
        <w:bottom w:w="120" w:type="dxa"/>
        <w:start w:w="160" w:type="dxa"/>
        <w:end w:w="160" w:type="dxa"/>
      </w:tcMar>
    </w:tcPr>
    ${lines.map((line) => cellParagraph(line, token, { keepNext: options.header })).join("")}
  </w:tc>`;
}

function tableXml(rows, options = {}) {
  if (!rows.length) {
    return "";
  }

  const columnCount = Math.max(...rows.map((row) => row.length));
  const widths = tableColumnWidths(columnCount);
  const headerFill = options.callout ? "EAF4FF" : "E8EEF7";
  const bodyFill = options.callout ? "F8FBFF" : "FFFFFF";
  const borderColor = options.callout ? "9AC4F8" : "D7DEE8";

  return `<w:tbl>
    <w:tblPr>
      <w:tblW w:w="${CONTENT_WIDTH_DXA}" w:type="dxa"/>
      <w:tblInd w:w="0" w:type="dxa"/>
      <w:tblLayout w:type="fixed"/>
      <w:tblBorders>
        <w:top w:val="single" w:sz="8" w:space="0" w:color="${borderColor}"/>
        <w:left w:val="single" w:sz="8" w:space="0" w:color="${borderColor}"/>
        <w:bottom w:val="single" w:sz="8" w:space="0" w:color="${borderColor}"/>
        <w:right w:val="single" w:sz="8" w:space="0" w:color="${borderColor}"/>
        <w:insideH w:val="single" w:sz="6" w:space="0" w:color="${borderColor}"/>
        <w:insideV w:val="single" w:sz="6" w:space="0" w:color="${borderColor}"/>
      </w:tblBorders>
      <w:tblCellMar>
        <w:top w:w="90" w:type="dxa"/>
        <w:bottom w:w="90" w:type="dxa"/>
        <w:start w:w="120" w:type="dxa"/>
        <w:end w:w="120" w:type="dxa"/>
      </w:tblCellMar>
    </w:tblPr>
    <w:tblGrid>${widths.map((width) => `<w:gridCol w:w="${width}"/>`).join("")}</w:tblGrid>
    ${rows
      .map((row, rowIndex) => {
        const isHeader = !options.noHeader && rowIndex === 0;
        return `<w:tr>${widths
          .map((width, cellIndex) =>
            tableCellXml(row[cellIndex] ?? "", width, {
              header: isHeader,
              fill: isHeader ? headerFill : bodyFill,
            }),
          )
          .join("")}</w:tr>`;
      })
      .join("")}
  </w:tbl>${paragraph("", { style: "body" })}`;
}

function parseMarkdownTable(lines, startIndex) {
  const tableLines = [];
  let index = startIndex;
  while (index < lines.length && lines[index].trim().startsWith("|")) {
    tableLines.push(lines[index].trim());
    index += 1;
  }

  const rows = tableLines
    .filter((line) => !/^\|\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/u.test(line))
    .map((line) =>
      line
        .replace(/^\|/u, "")
        .replace(/\|$/u, "")
        .split("|")
        .map((cell) => cell.trim()),
    )
    .filter((row) => row.some(Boolean));

  return { rows, nextIndex: index };
}

function buildCallout(lines) {
  const text = lines
    .map((line) => line.replace(/^>\s?/u, "").trim())
    .filter(Boolean)
    .join("\n");
  return tableXml([[text]], { callout: true, noHeader: true });
}

function buildDocumentXml(markdown) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const parts = [];
  let inCode = false;
  let previousWasBlank = false;

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const line = rawLine.trimEnd();

    if (line.startsWith("```")) {
      inCode = !inCode;
      previousWasBlank = false;
      continue;
    }

    if (inCode) {
      if (line.trim()) {
        parts.push(paragraph(line, { code: true, shading: "F3F4F6" }));
      }
      continue;
    }

    if (!line.trim()) {
      previousWasBlank = true;
      continue;
    }

    if (line.trim().startsWith("|")) {
      const { rows, nextIndex } = parseMarkdownTable(lines, i);
      parts.push(tableXml(rows));
      i = nextIndex - 1;
      previousWasBlank = false;
      continue;
    }

    if (line.trim().startsWith(">")) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i]);
        i += 1;
      }
      parts.push(buildCallout(quoteLines));
      i -= 1;
      previousWasBlank = false;
      continue;
    }

    if (line.startsWith("# ")) {
      parts.push(paragraph(line.slice(2).trim(), { style: "title", keepNext: true }));
      previousWasBlank = false;
      continue;
    }

    if (line.startsWith("## ")) {
      parts.push(paragraph(line.slice(3).trim(), { style: "h1", keepNext: true }));
      previousWasBlank = false;
      continue;
    }

    if (line.startsWith("### ")) {
      parts.push(paragraph(line.slice(4).trim(), { style: "h2", keepNext: true }));
      previousWasBlank = false;
      continue;
    }

    if (line.startsWith("#### ")) {
      parts.push(paragraph(line.slice(5).trim(), { style: "h3", keepNext: true }));
      previousWasBlank = false;
      continue;
    }

    const bulletMatch = line.match(/^\s*-\s+(.+)$/u);
    if (bulletMatch) {
      parts.push(paragraph(bulletMatch[1], { numId: 1 }));
      previousWasBlank = false;
      continue;
    }

    const numberMatch = line.match(/^\s*\d+\.\s+(.+)$/u);
    if (numberMatch) {
      parts.push(paragraph(numberMatch[1], { numId: 2 }));
      previousWasBlank = false;
      continue;
    }

    parts.push(paragraph(line, { style: previousWasBlank ? "subtitle" : "body" }));
    previousWasBlank = false;
  }

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${parts.join("\n")}
    <w:sectPr>
      <w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="1260" w:right="1260" w:bottom="1260" w:left="1260" w:header="708" w:footer="708" w:gutter="0"/>
      <w:bidi/>
    </w:sectPr>
  </w:body>
</w:document>`;
}

function numberingXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="1">
    <w:multiLevelType w:val="singleLevel"/>
    <w:lvl w:ilvl="0">
      <w:start w:val="1"/>
      <w:numFmt w:val="bullet"/>
      <w:lvlText w:val="•"/>
      <w:pPr><w:bidi/><w:jc w:val="start"/><w:ind w:right="680" w:hanging="320"/></w:pPr>
      <w:rPr><w:rFonts w:ascii="${BODY_FONT}" w:hAnsi="${BODY_FONT}" w:cs="${BODY_FONT}"/></w:rPr>
    </w:lvl>
  </w:abstractNum>
  <w:abstractNum w:abstractNumId="2">
    <w:multiLevelType w:val="singleLevel"/>
    <w:lvl w:ilvl="0">
      <w:start w:val="1"/>
      <w:numFmt w:val="decimal"/>
      <w:lvlText w:val="%1."/>
      <w:pPr><w:bidi/><w:jc w:val="start"/><w:ind w:right="720" w:hanging="360"/></w:pPr>
      <w:rPr><w:rFonts w:ascii="${BODY_FONT}" w:hAnsi="${BODY_FONT}" w:cs="${BODY_FONT}"/></w:rPr>
    </w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>
  <w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num>
</w:numbering>`;
}

function stylesXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="${BODY_FONT}" w:hAnsi="${BODY_FONT}" w:cs="${BODY_FONT}"/>
        <w:sz w:val="23"/>
        <w:szCs w:val="23"/>
        <w:rtl/>
        <w:lang w:val="he-IL" w:bidi="he-IL"/>
      </w:rPr>
    </w:rPrDefault>
    <w:pPrDefault>
      <w:pPr>
        <w:bidi/>
        <w:jc w:val="start"/>
        <w:spacing w:after="120" w:line="310" w:lineRule="auto"/>
      </w:pPr>
    </w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:qFormat/>
  </w:style>
</w:styles>`;
}

async function main() {
  const markdown = await readFile(sourcePath, "utf8");
  const zip = new JSZip();

  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdOfficeDoc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
  <Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
  );
  zip.file("word/document.xml", buildDocumentXml(markdown));
  zip.file("word/numbering.xml", numberingXml());
  zip.file("word/styles.xml", stylesXml());

  await writeFile(outputPath, await zip.generateAsync({ type: "nodebuffer" }));
  console.log(outputPath);
}

await main();
