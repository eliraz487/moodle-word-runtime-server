import { Injectable } from "@nestjs/common";
import archiver from "archiver";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { JSDOM } from "jsdom";

type ParsedModuleQuestion = {
  name: string;
  html: string;
  pageNumber: number | null;
  qtype: string;
  defaultMark: number;
  sourceNode: Element;
  embeddedFiles: ParsedQuestionFile[];
};

type ParsedSplitPage = {
  pageNumber: number;
  sourceSlide: number;
  html: string;
};

type ParsedQuestionFile = {
  encoding: string;
  fileName: string;
  filePath: string;
  content: Buffer;
};

type MbzQuizEntry = {
  name: string;
  html: string;
  pageNumber: number | null;
  kind: "content" | "question";
};

type QuizTemplateMeta = {
  activityDirName: string;
  activityDirPath: string;
  moduleId: number;
  activityId: number;
  quizId: number;
  contextId: number;
  categoryId: number;
  categoryContextId: number;
  categoryContextLevel: number;
  categoryContextInstanceId: number;
};

type MoeworksheetsTemplateMeta = {
  activityDirName: string;
  activityDirPath: string;
  moduleId: number;
  activityId: number;
  moeworksheetsId: number;
  contextId: number;
  categoryId: number;
  ownerId: string;
  createdBy: string;
  modifiedBy: string;
  nextQuestionBankEntryId: number;
  nextQuestionVersionId: number;
  nextQuestionId: number;
  nextEssayId: number;
  nextQuestionInstanceId: number;
  nextQuestionReferenceId: number;
  nextAdditionalContentId: number;
  nextQuestionContentId: number;
};

type TemplateStructureInfo = {
  backupType: string;
  hasActivityContents: boolean;
  activityDirectoryPaths: string[];
  rootActivitiesSetting: string | null;
};

export type BuildTemplateMbzInput = {
  templateBuffer: Buffer;
  templateOriginalName?: string;
  moduleXml?: string;
  splitXml?: string;
  title?: string;
  category?: string;
};

export type BuildTemplateMbzResult = {
  buffer: Buffer;
  fileName: string;
  mode: "quiz" | "moeworksheets" | "carrier";
  warnings: string[];
};

function xmlEscapeText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function cdata(value: string): string {
  return `<![CDATA[${value.replaceAll("]]>", "]]]]><![CDATA[>")}]]>`;
}

function xmlDocToString(doc: Document): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n${doc.documentElement.outerHTML}\n`;
}

function numericOr(value: string | null | undefined, fallback: number): number {
  const parsed = Number(value ?? "");
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
}

function decimalOr(value: string | null | undefined, fallback: number): number {
  const parsed = Number(value ?? "");
  return Number.isFinite(parsed) ? parsed : fallback;
}

function formatFixed(value: number, digits: number): string {
  return value.toFixed(digits);
}

function xmlContentText(node: Element | null): string {
  if (!node) {
    return "";
  }

  return node.querySelector("text")?.textContent ?? node.textContent ?? "";
}

function xmlFormatNumber(value: string | null | undefined, fallback = 1): number {
  const normalized = (value ?? "").trim().toLowerCase();
  if (!normalized) {
    return fallback;
  }

  if (normalized === "html") {
    return 1;
  }

  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
}

function parseXml(rawXml: string, label: string): Document {
  const dom = new JSDOM(rawXml, { contentType: "text/xml" });
  const doc = dom.window.document;
  if (doc.querySelector("parsererror")) {
    throw new Error(`${label} is not valid XML`);
  }

  return doc;
}

function inspectTemplateStructure(buildDir: string): TemplateStructureInfo {
  const moodleBackupPath = join(buildDir, "moodle_backup.xml");
  if (!existsSync(moodleBackupPath)) {
    throw new Error("Template MBZ is missing moodle_backup.xml");
  }

  const doc = parseXml(readFileSync(moodleBackupPath, "utf8"), "moodle_backup.xml");
  const backupType =
    doc.querySelector("moodle_backup > information > details > detail > type")
      ?.textContent?.trim() ?? "";
  const activityNodes = Array.from(
    doc.querySelectorAll("moodle_backup > information > contents > activities > activity"),
  );
  const activityDirectoryPaths = activityNodes
    .map((activityNode) => activityNode.querySelector("directory")?.textContent?.trim() ?? "")
    .filter(Boolean);
  const rootActivitiesSetting =
    Array.from(doc.querySelectorAll("moodle_backup > information > settings > setting"))
      .find((settingNode) => settingNode.querySelector("name")?.textContent?.trim() === "activities")
      ?.querySelector("value")
      ?.textContent?.trim() ?? null;

  return {
    backupType,
    hasActivityContents: activityNodes.length > 0,
    activityDirectoryPaths,
    rootActivitiesSetting,
  };
}

function validateRestoreTemplate(buildDir: string): void {
  const info = inspectTemplateStructure(buildDir);

  if (info.backupType !== "activity") {
    throw new Error(
      `Template MBZ must be an activity backup. Found backup type '${info.backupType || "unknown"}'.`,
    );
  }

  if (!info.hasActivityContents) {
    const activitySettingText =
      info.rootActivitiesSetting === null
        ? "missing"
        : info.rootActivitiesSetting;
    throw new Error(
      `Template MBZ has no <contents><activities> entry in moodle_backup.xml (settings.activities=${activitySettingText}). This file is not a restorable Moodle activity backup.`,
    );
  }

  const missingDirectories = info.activityDirectoryPaths.filter(
    (relativePath) => !existsSync(join(buildDir, relativePath)),
  );
  if (missingDirectories.length > 0) {
    throw new Error(
      `Template MBZ is missing activity directories referenced by moodle_backup.xml: ${missingDirectories.join(", ")}`,
    );
  }
}

function parsePageNumber(questionName: string): number | null {
  const match = questionName.match(/\bPage\s+(\d+)\b/i);
  if (!match) {
    return null;
  }

  const parsed = Number(match[1]);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
}

function parseEmbeddedQuestionFiles(questionNode: Element): ParsedQuestionFile[] {
  const files: ParsedQuestionFile[] = [];

  Array.from(questionNode.querySelectorAll("file")).forEach((fileNode) => {
      const fileName = (fileNode.getAttribute("name") ?? "").trim();
      const encoding = (fileNode.getAttribute("encoding") ?? "base64").trim().toLowerCase();
      const filePath = (fileNode.getAttribute("path") ?? "/").trim() || "/";
      const rawContent = (fileNode.textContent ?? "").trim();

      if (!fileName || !rawContent) {
        return;
      }

      try {
        const content =
          encoding === "base64"
            ? Buffer.from(rawContent, "base64")
            : Buffer.from(rawContent, "utf8");
        if (!content.length) {
          return;
        }

        files.push({
          encoding,
          fileName,
          filePath,
          content,
        });
      } catch {
        return;
      }
    });

  return files;
}

function parseModuleXmlQuestions(moduleXml: string): ParsedModuleQuestion[] {
  if (!moduleXml.trim()) {
    return [];
  }

  const doc = parseXml(moduleXml, "module_import.xml");
  const questionNodes = Array.from(doc.querySelectorAll("quiz > question"));
  const out: ParsedModuleQuestion[] = [];

  questionNodes.forEach((questionNode) => {
    const type = (questionNode.getAttribute("type") ?? "").trim();
    if (type === "category") {
      return;
    }

    const name =
      questionNode.querySelector("name > text")?.textContent?.trim() ||
      `Question ${out.length + 1}`;
    const html = questionNode.querySelector("questiontext > text")?.textContent ?? "";
    const defaultMark = decimalOr(
      questionNode.querySelector("defaultgrade")?.textContent,
      type === "description" ? 0 : 1,
    );

    out.push({
      name,
      html,
      pageNumber: parsePageNumber(name),
      qtype: type || "description",
      defaultMark,
      sourceNode: questionNode.cloneNode(true) as Element,
      embeddedFiles: parseEmbeddedQuestionFiles(questionNode),
    });
  });

  return out;
}

function parseSplitPages(splitXml: string): ParsedSplitPage[] {
  if (!splitXml.trim()) {
    return [];
  }

  const doc = parseXml(splitXml, "split_pages.xml");
  const pageNodes = Array.from(doc.querySelectorAll("splitScreenModule > page"));
  const pages: ParsedSplitPage[] = [];

  pageNodes.forEach((pageNode) => {
    const pageNumber = Number(pageNode.getAttribute("pageNumber"));
    const sourceSlide = Number(pageNode.getAttribute("sourceSlide"));
    if (!Number.isFinite(pageNumber)) {
      return;
    }

    const itemHtmlParts = Array.from(pageNode.querySelectorAll("item > html"))
      .map((htmlNode) => htmlNode.textContent ?? "")
      .map((part) => part.trim())
      .filter(Boolean);

    if (itemHtmlParts.length === 0) {
      return;
    }

    pages.push({
      pageNumber,
      sourceSlide: Number.isFinite(sourceSlide) ? sourceSlide : 0,
      html: itemHtmlParts.join("\n"),
    });
  });

  return pages.sort((left, right) => left.pageNumber - right.pageNumber);
}

function buildQuizEntries(
  splitPages: ParsedSplitPage[],
  moduleQuestions: ParsedModuleQuestion[],
): MbzQuizEntry[] {
  const entries: MbzQuizEntry[] = [];
  const questionsByPage = new Map<number, ParsedModuleQuestion[]>();
  const unpagedQuestions: ParsedModuleQuestion[] = [];

  moduleQuestions.forEach((question) => {
    if (question.pageNumber === null) {
      unpagedQuestions.push(question);
      return;
    }

    const existing = questionsByPage.get(question.pageNumber) ?? [];
    existing.push(question);
    questionsByPage.set(question.pageNumber, existing);
  });

  const contentPages = [...splitPages].sort((left, right) => left.pageNumber - right.pageNumber);
  const pagesWithContent = new Set<number>();

  contentPages.forEach((page) => {
    pagesWithContent.add(page.pageNumber);
    entries.push({
      name: `Page ${page.pageNumber} - Content`,
      html: page.html,
      pageNumber: page.pageNumber,
      kind: "content",
    });

    const pageQuestions = questionsByPage.get(page.pageNumber) ?? [];
    pageQuestions.forEach((question) => {
      entries.push({
        name: question.name,
        html: question.html,
        pageNumber: question.pageNumber,
        kind: "question",
      });
    });
  });

  const pagesWithoutContent = Array.from(questionsByPage.keys())
    .filter((pageNumber) => !pagesWithContent.has(pageNumber))
    .sort((left, right) => left - right);

  pagesWithoutContent.forEach((pageNumber) => {
    const pageQuestions = questionsByPage.get(pageNumber) ?? [];
    pageQuestions.forEach((question) => {
      entries.push({
        name: question.name,
        html: question.html,
        pageNumber: question.pageNumber,
        kind: "question",
      });
    });
  });

  unpagedQuestions.forEach((question) => {
    entries.push({
      name: question.name,
      html: question.html,
      pageNumber: null,
      kind: "question",
    });
  });

  return entries;
}

function buildQuestionsXml(
  entries: MbzQuizEntry[],
  stampBase: string,
  timestamp: number,
  categoryPath: string,
  meta: QuizTemplateMeta,
): string {
  const lines: string[] = [];
  lines.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  lines.push(`<question_categories>`);
  lines.push(`  <question_category id="${meta.categoryId}">`);
  lines.push(`    <name>${xmlEscapeText(categoryPath)}</name>`);
  lines.push(`    <contextid>${meta.categoryContextId}</contextid>`);
  lines.push(`    <contextlevel>${meta.categoryContextLevel}</contextlevel>`);
  lines.push(`    <contextinstanceid>${meta.categoryContextInstanceId}</contextinstanceid>`);
  lines.push(`    <info></info>`);
  lines.push(`    <infoformat>1</infoformat>`);
  lines.push(`    <stamp>${xmlEscapeText(stampBase)}</stamp>`);
  lines.push(`    <parent>0</parent>`);
  lines.push(`    <sortorder>1</sortorder>`);
  lines.push(`    <idnumber></idnumber>`);
  lines.push(`    <question_bank_entries>`);

  entries.forEach((entry, index0) => {
    const id = index0 + 1;
    const stamp = `${stampBase}_q_${id}`;

    lines.push(`      <question_bank_entry id="${id}">`);
    lines.push(`        <questioncategoryid>${meta.categoryId}</questioncategoryid>`);
    lines.push(`        <idnumber></idnumber>`);
    lines.push(`        <ownerid>$@NULL@$</ownerid>`);
    lines.push(`        <question_version>`);
    lines.push(`          <question_versions id="${id}">`);
    lines.push(`            <version>1</version>`);
    lines.push(`            <status>ready</status>`);
    lines.push(`            <questions>`);
    lines.push(`              <question id="${id}">`);
    lines.push(`                <parent>0</parent>`);
    lines.push(`                <name>${xmlEscapeText(entry.name)}</name>`);
    lines.push(`                <questiontext>${cdata(entry.html)}</questiontext>`);
    lines.push(`                <questiontextformat>1</questiontextformat>`);
    lines.push(`                <generalfeedback></generalfeedback>`);
    lines.push(`                <generalfeedbackformat>1</generalfeedbackformat>`);
    lines.push(`                <defaultmark>0.0000000</defaultmark>`);
    lines.push(`                <penalty>0.0000000</penalty>`);
    lines.push(`                <qtype>description</qtype>`);
    lines.push(`                <length>0</length>`);
    lines.push(`                <stamp>${xmlEscapeText(stamp)}</stamp>`);
    lines.push(`                <timecreated>${timestamp}</timecreated>`);
    lines.push(`                <timemodified>${timestamp}</timemodified>`);
    lines.push(`                <createdby>$@NULL@$</createdby>`);
    lines.push(`                <modifiedby>$@NULL@$</modifiedby>`);
    lines.push(`                <plugin_qbank_comment_question>`);
    lines.push(`                  <comments>`);
    lines.push(`                  </comments>`);
    lines.push(`                </plugin_qbank_comment_question>`);
    lines.push(`                <plugin_qbank_customfields_question>`);
    lines.push(`                  <customfields>`);
    lines.push(`                  </customfields>`);
    lines.push(`                </plugin_qbank_customfields_question>`);
    lines.push(`                <question_hints></question_hints>`);
    lines.push(`                <tags></tags>`);
    lines.push(`              </question>`);
    lines.push(`            </questions>`);
    lines.push(`          </question_versions>`);
    lines.push(`        </question_version>`);
    lines.push(`      </question_bank_entry>`);
  });

  lines.push(`    </question_bank_entries>`);
  lines.push(`  </question_category>`);
  lines.push(`</question_categories>`);
  return lines.join("\n");
}

function buildInforefXml(categoryId: number): string {
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<inforef>`,
    `  <question_categoryref>`,
    `    <question_category><id>${categoryId}</id></question_category>`,
    `  </question_categoryref>`,
    `</inforef>`,
  ].join("\n");
}

function buildQuizXml(
  entryCount: number,
  quizTitle: string,
  timestamp: number,
  meta: QuizTemplateMeta,
): string {
  const lines: string[] = [];
  lines.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  lines.push(
    `<activity id="${meta.activityId}" moduleid="${meta.moduleId}" modulename="quiz" contextid="${meta.contextId}">`,
  );
  lines.push(`  <quiz id="${meta.quizId}">`);
  lines.push(`    <name>${xmlEscapeText(quizTitle)}</name>`);
  lines.push(`    <intro>${cdata("<p>Generated by automation MBZ builder</p>")}</intro>`);
  lines.push(`    <introformat>1</introformat>`);
  lines.push(`    <timeopen>0</timeopen>`);
  lines.push(`    <timeclose>0</timeclose>`);
  lines.push(`    <timelimit>0</timelimit>`);
  lines.push(`    <overduehandling>autosubmit</overduehandling>`);
  lines.push(`    <graceperiod>0</graceperiod>`);
  lines.push(`    <preferredbehaviour>deferredfeedback</preferredbehaviour>`);
  lines.push(`    <canredoquestions>0</canredoquestions>`);
  lines.push(`    <attempts_number>0</attempts_number>`);
  lines.push(`    <attemptonlast>0</attemptonlast>`);
  lines.push(`    <grademethod>1</grademethod>`);
  lines.push(`    <decimalpoints>2</decimalpoints>`);
  lines.push(`    <questiondecimalpoints>-1</questiondecimalpoints>`);
  lines.push(`    <reviewattempt>69888</reviewattempt>`);
  lines.push(`    <reviewcorrectness>4352</reviewcorrectness>`);
  lines.push(`    <reviewmaxmarks>4352</reviewmaxmarks>`);
  lines.push(`    <reviewmarks>4352</reviewmarks>`);
  lines.push(`    <reviewspecificfeedback>4352</reviewspecificfeedback>`);
  lines.push(`    <reviewgeneralfeedback>4352</reviewgeneralfeedback>`);
  lines.push(`    <reviewrightanswer>4352</reviewrightanswer>`);
  lines.push(`    <reviewoverallfeedback>4352</reviewoverallfeedback>`);
  lines.push(`    <questionsperpage>1</questionsperpage>`);
  lines.push(`    <navmethod>free</navmethod>`);
  lines.push(`    <shuffleanswers>0</shuffleanswers>`);
  lines.push(`    <sumgrades>0.00000</sumgrades>`);
  lines.push(`    <grade>100.00000</grade>`);
  lines.push(`    <timecreated>${timestamp}</timecreated>`);
  lines.push(`    <timemodified>${timestamp}</timemodified>`);
  lines.push(`    <password></password>`);
  lines.push(`    <subnet></subnet>`);
  lines.push(`    <browsersecurity>-</browsersecurity>`);
  lines.push(`    <delay1>0</delay1>`);
  lines.push(`    <delay2>0</delay2>`);
  lines.push(`    <showuserpicture>0</showuserpicture>`);
  lines.push(`    <showblocks>0</showblocks>`);
  lines.push(`    <completionattemptsexhausted>0</completionattemptsexhausted>`);
  lines.push(`    <completionminattempts>0</completionminattempts>`);
  lines.push(`    <allowofflineattempts>0</allowofflineattempts>`);
  lines.push(`    <quiz_grade_items></quiz_grade_items>`);
  lines.push(`    <question_instances>`);

  for (let index = 1; index <= entryCount; index += 1) {
    lines.push(`      <question_instance id="${index}">`);
    lines.push(`        <quizid>${meta.quizId}</quizid>`);
    lines.push(`        <slot>${index}</slot>`);
    lines.push(`        <page>${index}</page>`);
    lines.push(`        <displaynumber>$@NULL@$</displaynumber>`);
    lines.push(`        <requireprevious>0</requireprevious>`);
    lines.push(`        <maxmark>0.0000000</maxmark>`);
    lines.push(`        <quizgradeitemid>$@NULL@$</quizgradeitemid>`);
    lines.push(`        <question_reference id="${index}">`);
    lines.push(`          <usingcontextid>${meta.contextId}</usingcontextid>`);
    lines.push(`          <component>mod_quiz</component>`);
    lines.push(`          <questionarea>slot</questionarea>`);
    lines.push(`          <questionbankentryid>${index}</questionbankentryid>`);
    lines.push(`          <version>$@NULL@$</version>`);
    lines.push(`        </question_reference>`);
    lines.push(`      </question_instance>`);
  }

  lines.push(`    </question_instances>`);
  lines.push(`    <sections>`);
  lines.push(`      <section id="1">`);
  lines.push(`        <firstslot>1</firstslot>`);
  lines.push(`        <heading></heading>`);
  lines.push(`        <shufflequestions>0</shufflequestions>`);
  lines.push(`      </section>`);
  lines.push(`    </sections>`);
  lines.push(`    <feedbacks>`);
  lines.push(`      <feedback id="1">`);
  lines.push(`        <feedbacktext></feedbacktext>`);
  lines.push(`        <feedbacktextformat>1</feedbacktextformat>`);
  lines.push(`        <mingrade>0.00000</mingrade>`);
  lines.push(`        <maxgrade>101.00000</maxgrade>`);
  lines.push(`      </feedback>`);
  lines.push(`    </feedbacks>`);
  lines.push(`    <overrides>`);
  lines.push(`    </overrides>`);
  lines.push(`    <grades>`);
  lines.push(`    </grades>`);
  lines.push(`    <attempts>`);
  lines.push(`    </attempts>`);
  lines.push(`  </quiz>`);
  lines.push(`</activity>`);
  return lines.join("\n");
}

function clearElementChildren(node: Element): void {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function appendFragmentChildren(
  doc: Document,
  parent: Element,
  fragmentXml: string,
  label: string,
): void {
  if (!fragmentXml.trim()) {
    return;
  }

  const fragmentDoc = parseXml(`<root>${fragmentXml}</root>`, label);
  Array.from(fragmentDoc.documentElement.childNodes).forEach((childNode) => {
    const imported =
      typeof doc.importNode === "function"
        ? doc.importNode(childNode, true)
        : childNode.cloneNode(true);
    parent.appendChild(imported);
  });
}

function maxAttributeId(doc: Document, selector: string, attribute = "id"): number {
  const values = Array.from(doc.querySelectorAll(selector))
    .map((node) => Number(node.getAttribute(attribute) ?? ""))
    .filter((value) => Number.isFinite(value));
  return values.length > 0 ? Math.max(...values) : 0;
}

function loadMoeworksheetsTemplateMeta(buildDir: string): MoeworksheetsTemplateMeta {
  const activitiesDir = join(buildDir, "activities");
  if (!existsSync(activitiesDir)) {
    throw new Error("Template does not include activities/moeworksheets_* metadata");
  }

  const worksheetActivityDirs = readdirSync(activitiesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("moeworksheets_"))
    .map((entry) => entry.name);
  const activityDirName = worksheetActivityDirs[0] ?? "";

  if (!activityDirName || !activityDirName.startsWith("moeworksheets_")) {
    throw new Error("Template does not include a moeworksheets activity directory");
  }

  const activityDirPath = join(activitiesDir, activityDirName);
  const worksheetXmlPath = join(activityDirPath, "moeworksheets.xml");
  const moduleXmlPath = join(activityDirPath, "module.xml");
  const questionsXmlPath = join(buildDir, "questions.xml");

  if (!existsSync(worksheetXmlPath) || !existsSync(moduleXmlPath) || !existsSync(questionsXmlPath)) {
    throw new Error("Template moeworksheets metadata files are incomplete");
  }

  const worksheetDoc = parseXml(readFileSync(worksheetXmlPath, "utf8"), "moeworksheets.xml");
  const moduleDoc = parseXml(readFileSync(moduleXmlPath, "utf8"), "module.xml");
  const questionsDoc = parseXml(readFileSync(questionsXmlPath, "utf8"), "questions.xml");

  const activityNode = worksheetDoc.querySelector("activity");
  const worksheetNode = worksheetDoc.querySelector("activity > moeworksheets");
  const moduleNode = moduleDoc.querySelector("module");
  if (!activityNode || !worksheetNode || !moduleNode) {
    throw new Error("Template moeworksheets/module XML is missing required nodes");
  }

  const categories = Array.from(
    questionsDoc.querySelectorAll("question_categories > question_category"),
  );
  if (categories.length === 0) {
    throw new Error("Template questions.xml has no question_category");
  }

  const nonTopCategory =
    categories.find((categoryNode) => {
      const parentText = categoryNode.querySelector("parent")?.textContent?.trim();
      return parentText && parentText !== "0";
    }) ?? categories[0]!;

  const ownerId =
    questionsDoc.querySelector("question_bank_entry > ownerid")?.textContent?.trim() ||
    "$@NULL@$";
  const createdBy =
    questionsDoc.querySelector("question_versions > questions > question > createdby")?.textContent?.trim() ||
    "$@NULL@$";
  const modifiedBy =
    questionsDoc.querySelector("question_versions > questions > question > modifiedby")?.textContent?.trim() ||
    "$@NULL@$";

  return {
    activityDirName,
    activityDirPath,
    moduleId: numericOr(moduleNode.getAttribute("id"), 1),
    activityId: numericOr(activityNode.getAttribute("id"), 1),
    moeworksheetsId: numericOr(worksheetNode.getAttribute("id"), 1),
    contextId: numericOr(activityNode.getAttribute("contextid"), 1),
    categoryId: numericOr(nonTopCategory.getAttribute("id"), 1),
    ownerId,
    createdBy,
    modifiedBy,
    nextQuestionBankEntryId: maxAttributeId(questionsDoc, "question_bank_entry"),
    nextQuestionVersionId: maxAttributeId(questionsDoc, "question_versions"),
    nextQuestionId: maxAttributeId(questionsDoc, "question"),
    nextEssayId: maxAttributeId(questionsDoc, "plugin_qtype_essay_question > essay"),
    nextQuestionInstanceId: maxAttributeId(worksheetDoc, "question_instances > question_instance"),
    nextQuestionReferenceId: maxAttributeId(worksheetDoc, "question_reference"),
    nextAdditionalContentId: maxAttributeId(
      worksheetDoc,
      "additional_contents > additional_content",
    ),
    nextQuestionContentId: maxAttributeId(worksheetDoc, "questioncontent"),
  };
}

function buildEssayPluginXml(question: ParsedModuleQuestion, essayId: number): string {
  const node = question.sourceNode;
  const responseFormat =
    node.querySelector("responseformat")?.textContent?.trim() || "editorfilepicker";
  const responseRequired =
    node.querySelector("responserequired")?.textContent?.trim() || "1";
  const responseFieldLines =
    node.querySelector("responsefieldlines")?.textContent?.trim() || "15";
  const minWordLimit = node.querySelector("minwordlimit")?.textContent?.trim() || "0";
  const maxWordLimit = node.querySelector("maxwordlimit")?.textContent?.trim() || "$@NULL@$";
  const attachments = node.querySelector("attachments")?.textContent?.trim() || "0";
  const attachmentsRequired =
    node.querySelector("attachmentsrequired")?.textContent?.trim() || "0";
  const graderInfoNode = node.querySelector("graderinfo");
  const responseTemplateNode = node.querySelector("responsetemplate");
  const graderInfoFormat = xmlFormatNumber(graderInfoNode?.getAttribute("format"), 1);
  const responseTemplateFormat = xmlFormatNumber(
    responseTemplateNode?.getAttribute("format"),
    1,
  );
  const graderInfo = xmlContentText(graderInfoNode);
  const responseTemplate = xmlContentText(responseTemplateNode);
  const fileTypesList = node.querySelector("filetypeslist")?.textContent?.trim() || "";
  const maxBytes = node.querySelector("maxbytes")?.textContent?.trim() || "0";

  return [
    `                <plugin_qtype_essay_question>`,
    `                  <essay id="${essayId}">`,
    `                    <responseformat>${xmlEscapeText(responseFormat)}</responseformat>`,
    `                    <responserequired>${xmlEscapeText(responseRequired)}</responserequired>`,
    `                    <responsefieldlines>${xmlEscapeText(responseFieldLines)}</responsefieldlines>`,
    `                    <minwordlimit>${xmlEscapeText(minWordLimit)}</minwordlimit>`,
    `                    <maxwordlimit>${xmlEscapeText(maxWordLimit)}</maxwordlimit>`,
    `                    <attachments>${xmlEscapeText(attachments)}</attachments>`,
    `                    <attachmentsrequired>${xmlEscapeText(
      attachmentsRequired,
    )}</attachmentsrequired>`,
    `                    <graderinfo>${xmlEscapeText(graderInfo)}</graderinfo>`,
    `                    <graderinfoformat>${graderInfoFormat}</graderinfoformat>`,
    `                    <responsetemplate>${xmlEscapeText(responseTemplate)}</responsetemplate>`,
    `                    <responsetemplateformat>${responseTemplateFormat}</responsetemplateformat>`,
    `                    <filetypeslist>${xmlEscapeText(fileTypesList)}</filetypeslist>`,
    `                    <maxbytes>${xmlEscapeText(maxBytes)}</maxbytes>`,
    `                  </essay>`,
    `                </plugin_qtype_essay_question>`,
  ].join("\n");
}

function buildModuleQuestionEntryXml(
  question: ParsedModuleQuestion,
  timestamp: number,
  meta: MoeworksheetsTemplateMeta,
): {
  defaultMark: number;
  entryXml: string;
  questionId: number;
  questionBankEntryId: number;
} {
  meta.nextQuestionBankEntryId += 1;
  meta.nextQuestionVersionId += 1;
  meta.nextQuestionId += 1;

  const questionBankEntryId = meta.nextQuestionBankEntryId;
  const questionVersionId = meta.nextQuestionVersionId;
  const questionId = meta.nextQuestionId;
  const questionNode = question.sourceNode;
  const qtype = question.qtype || "description";
  const questionTextNode = questionNode.querySelector("questiontext");
  const generalFeedbackNode = questionNode.querySelector("generalfeedback");
  const penalty = decimalOr(questionNode.querySelector("penalty")?.textContent, 0);
  const excludedTags = new Set([
    "category",
    "defaultgrade",
    "generalfeedback",
    "hidden",
    "idnumber",
    "name",
    "penalty",
    "questiontext",
  ]);

  if (qtype === "essay") {
    [
      "attachments",
      "attachmentsrequired",
      "filetypeslist",
      "graderinfo",
      "maxbytes",
      "maxwordlimit",
      "minwordlimit",
      "responsefieldlines",
      "responseformat",
      "responserequired",
      "responsetemplate",
    ].forEach((tagName) => excludedTags.add(tagName));
  }

  const preservedChildren = Array.from(questionNode.children)
    .filter((childNode) => !excludedTags.has(childNode.tagName.toLowerCase()))
    .map((childNode) => childNode.outerHTML);

  const lines: string[] = [];
  lines.push(`      <question_bank_entry id="${questionBankEntryId}">`);
  lines.push(`        <questioncategoryid>${meta.categoryId}</questioncategoryid>`);
  lines.push(`        <idnumber></idnumber>`);
  lines.push(`        <ownerid>${xmlEscapeText(meta.ownerId)}</ownerid>`);
  lines.push(`        <question_version>`);
  lines.push(`          <question_versions id="${questionVersionId}">`);
  lines.push(`            <version>1</version>`);
  lines.push(`            <status>ready</status>`);
  lines.push(`            <questions>`);
  lines.push(`              <question id="${questionId}">`);
  lines.push(`                <parent>0</parent>`);
  lines.push(`                <name>${xmlEscapeText(question.name)}</name>`);
  lines.push(`                <questiontext>${cdata(xmlContentText(questionTextNode))}</questiontext>`);
  lines.push(
    `                <questiontextformat>${xmlFormatNumber(
      questionTextNode?.getAttribute("format"),
      1,
    )}</questiontextformat>`,
  );
  lines.push(`                <generalfeedback>${cdata(xmlContentText(generalFeedbackNode))}</generalfeedback>`);
  lines.push(
    `                <generalfeedbackformat>${xmlFormatNumber(
      generalFeedbackNode?.getAttribute("format"),
      1,
    )}</generalfeedbackformat>`,
  );
  lines.push(`                <defaultmark>${formatFixed(question.defaultMark, 7)}</defaultmark>`);
  lines.push(`                <penalty>${formatFixed(penalty, 7)}</penalty>`);
  lines.push(`                <qtype>${xmlEscapeText(qtype)}</qtype>`);
  lines.push(`                <length>${qtype === "description" ? 0 : 1}</length>`);
  lines.push(
    `                <stamp>${xmlEscapeText(
      `${timestamp}-${questionBankEntryId}-${randomBytes(4).toString("hex")}`,
    )}</stamp>`,
  );
  lines.push(`                <timecreated>${timestamp}</timecreated>`);
  lines.push(`                <timemodified>${timestamp}</timemodified>`);
  lines.push(`                <createdby>${xmlEscapeText(meta.createdBy)}</createdby>`);
  lines.push(`                <modifiedby>${xmlEscapeText(meta.modifiedBy)}</modifiedby>`);

  preservedChildren.forEach((childXml) => {
    lines.push(`                ${childXml}`);
  });

  if (qtype === "essay") {
    meta.nextEssayId += 1;
    lines.push(buildEssayPluginXml(question, meta.nextEssayId));
  }

  lines.push(`                <plugin_qbank_comment_question>`);
  lines.push(`                  <comments>`);
  lines.push(`                  </comments>`);
  lines.push(`                </plugin_qbank_comment_question>`);
  lines.push(`                <plugin_qbank_customfields_question>`);
  lines.push(`                  <customfields>`);
  lines.push(`                  </customfields>`);
  lines.push(`                </plugin_qbank_customfields_question>`);
  lines.push(`                <question_hints>`);
  lines.push(`                </question_hints>`);
  lines.push(`                <tags>`);
  lines.push(`                </tags>`);
  lines.push(`              </question>`);
  lines.push(`            </questions>`);
  lines.push(`          </question_versions>`);
  lines.push(`        </question_version>`);
  lines.push(`      </question_bank_entry>`);

  return {
    defaultMark: question.defaultMark,
    entryXml: lines.join("\n"),
    questionId,
    questionBankEntryId,
  };
}

function rebuildMoeworksheetsQuestionsXml(
  buildDir: string,
  meta: MoeworksheetsTemplateMeta,
  moduleQuestions: ParsedModuleQuestion[],
  timestamp: number,
): Array<{
  defaultMark: number;
  embeddedFiles: ParsedQuestionFile[];
  pageNumber: number | null;
  questionId: number;
  qtype: string;
  questionBankEntryId: number;
}> {
  const questionsXmlPath = join(buildDir, "questions.xml");
  const doc = parseXml(readFileSync(questionsXmlPath, "utf8"), "questions.xml");
  const questionBankEntriesNode = doc.querySelector(
    `question_category[id="${meta.categoryId}"] > question_bank_entries`,
  );

  if (!questionBankEntriesNode) {
    throw new Error("Template questions.xml is missing question_bank_entries");
  }

  clearElementChildren(questionBankEntriesNode);
  const refs: Array<{
    defaultMark: number;
    embeddedFiles: ParsedQuestionFile[];
    pageNumber: number | null;
    questionId: number;
    qtype: string;
    questionBankEntryId: number;
  }> = [];

  moduleQuestions.forEach((question) => {
    const built = buildModuleQuestionEntryXml(question, timestamp, meta);
    appendFragmentChildren(doc, questionBankEntriesNode, built.entryXml, "questions-entry.xml");
    refs.push({
      defaultMark: built.defaultMark,
      embeddedFiles: question.embeddedFiles,
      pageNumber: question.pageNumber,
      questionId: built.questionId,
      qtype: question.qtype,
      questionBankEntryId: built.questionBankEntryId,
    });
  });

  writeFileSync(questionsXmlPath, xmlDocToString(doc), "utf8");
  return refs;
}

function rebuildMoeworksheetsActivityXml(
  buildDir: string,
  meta: MoeworksheetsTemplateMeta,
  splitPages: ParsedSplitPage[],
  questionRefs: Array<{
    defaultMark: number;
    embeddedFiles: ParsedQuestionFile[];
    pageNumber: number | null;
    questionId: number;
    qtype: string;
    questionBankEntryId: number;
  }>,
  worksheetTitle: string,
  timestamp: number,
): void {
  const worksheetXmlPath = join(meta.activityDirPath, "moeworksheets.xml");
  const doc = parseXml(readFileSync(worksheetXmlPath, "utf8"), "moeworksheets.xml");
  const worksheetNode = doc.querySelector("activity > moeworksheets");
  const nameNode = worksheetNode?.querySelector("name");
  const introNode = worksheetNode?.querySelector("intro");
  const introFormatNode = worksheetNode?.querySelector("introformat");
  const timeModifiedNode = worksheetNode?.querySelector("timemodified");
  const sumGradesNode = worksheetNode?.querySelector("sumgrades");
  const questionInstancesNode = worksheetNode?.querySelector("question_instances");
  const additionalContentsNode = worksheetNode?.querySelector("additional_contents");

  if (
    !worksheetNode ||
    !nameNode ||
    !introNode ||
    !introFormatNode ||
    !timeModifiedNode ||
    !sumGradesNode ||
    !questionInstancesNode ||
    !additionalContentsNode
  ) {
    throw new Error("Template moeworksheets.xml is missing required nodes");
  }

  nameNode.textContent = worksheetTitle;
  introNode.textContent =
    splitPages.find((page) => page.pageNumber === 1)?.html?.trim() ?? "";
  introFormatNode.textContent = "1";
  timeModifiedNode.textContent = String(timestamp);

  clearElementChildren(questionInstancesNode);
  clearElementChildren(additionalContentsNode);

  const maxPageNumber = splitPages.reduce(
    (currentMax, page) => Math.max(currentMax, page.pageNumber),
    0,
  );
  let sumGrades = 0;
  let slot = 0;

  questionRefs.forEach((questionRef) => {
    slot += 1;
    meta.nextQuestionInstanceId += 1;
    meta.nextQuestionReferenceId += 1;
    const pageNumber =
      questionRef.pageNumber !== null &&
      questionRef.pageNumber >= 1 &&
      questionRef.pageNumber <= maxPageNumber
        ? questionRef.pageNumber
        : 0;
    const maxMark = questionRef.qtype === "description" ? 0 : questionRef.defaultMark;
    sumGrades += maxMark;

    const questionInstanceXml = [
      `<question_instance id="${meta.nextQuestionInstanceId}">`,
      `  <moeworksheetsid>${meta.moeworksheetsId}</moeworksheetsid>`,
      `  <slot>${slot}</slot>`,
      `  <page>${pageNumber}</page>`,
      `  <displaynumber>$@NULL@$</displaynumber>`,
      `  <requireprevious>0</requireprevious>`,
      `  <maxmark>${formatFixed(maxMark, 7)}</maxmark>`,
      `  <moeworksheetsgradeitemid>$@NULL@$</moeworksheetsgradeitemid>`,
      `  <question_reference id="${meta.nextQuestionReferenceId}">`,
      `    <usingcontextid>${meta.contextId}</usingcontextid>`,
      `    <component>mod_moeworksheets</component>`,
      `    <questionarea>slot</questionarea>`,
      `    <questionbankentryid>${questionRef.questionBankEntryId}</questionbankentryid>`,
      `    <version>$@NULL@$</version>`,
      `  </question_reference>`,
      `</question_instance>`,
    ].join("\n");

    appendFragmentChildren(doc, questionInstancesNode, questionInstanceXml, "question-instance.xml");
  });

  splitPages
    .filter((page) => page.pageNumber > 1)
    .sort((left, right) => left.pageNumber - right.pageNumber)
    .forEach((page, index0) => {
      meta.nextAdditionalContentId += 1;
      meta.nextQuestionContentId += 1;
      const additionalContentXml = [
        `<additional_content id="${meta.nextAdditionalContentId}">`,
        `  <name>Page ${page.pageNumber}</name>`,
        `  <createdate>${timestamp}</createdate>`,
        `  <modifieddate>${timestamp}</modifieddate>`,
        `  <type>0</type>`,
        `  <subjectid>${index0 + 1}</subjectid>`,
        `  <questioncontents>`,
        `    <questioncontent id="${meta.nextQuestionContentId}">`,
        `      <content>${xmlEscapeText(page.html)}</content>`,
        `      <type>0</type>`,
        `    </questioncontent>`,
        `  </questioncontents>`,
        `</additional_content>`,
      ].join("\n");

      appendFragmentChildren(doc, additionalContentsNode, additionalContentXml, "additional-content.xml");
    });

  sumGradesNode.textContent = formatFixed(sumGrades, 5);
  writeFileSync(worksheetXmlPath, xmlDocToString(doc), "utf8");
}

function guessMimeType(fileName: string): string {
  const normalized = fileName.toLowerCase();
  if (normalized.endsWith(".png")) return "image/png";
  if (normalized.endsWith(".jpg") || normalized.endsWith(".jpeg")) return "image/jpeg";
  if (normalized.endsWith(".gif")) return "image/gif";
  if (normalized.endsWith(".svg")) return "image/svg+xml";
  if (normalized.endsWith(".webp")) return "image/webp";
  return "application/octet-stream";
}

function appendFileEntryXml(
  doc: Document,
  filesNode: Element,
  xml: string,
): void {
  appendFragmentChildren(doc, filesNode, xml, "files-entry.xml");
}

function writeHashedQuestionFile(buildDir: string, content: Buffer): string {
  const contentHash = createHash("sha1").update(content).digest("hex");
  const bucketDir = join(buildDir, "files", contentHash.slice(0, 2));
  mkdirSync(bucketDir, { recursive: true });
  const filePath = join(bucketDir, contentHash);
  if (!existsSync(filePath)) {
    writeFileSync(filePath, content);
  }
  return contentHash;
}

function rebuildQuestionFilesXml(
  buildDir: string,
  meta: MoeworksheetsTemplateMeta,
  questionRefs: Array<{
    defaultMark: number;
    embeddedFiles: ParsedQuestionFile[];
    pageNumber: number | null;
    questionId: number;
    qtype: string;
    questionBankEntryId: number;
  }>,
  timestamp: number,
): void {
  const filesXmlPath = join(buildDir, "files.xml");
  if (!existsSync(filesXmlPath)) {
    return;
  }

  const doc = parseXml(readFileSync(filesXmlPath, "utf8"), "files.xml");
  const filesNode = doc.querySelector("files");
  if (!filesNode) {
    throw new Error("Template files.xml is missing <files>");
  }

  let nextFileId = maxAttributeId(doc, "file");
  const emptyContentHash = createHash("sha1").update("").digest("hex");

  questionRefs.forEach((questionRef) => {
    if (questionRef.embeddedFiles.length === 0) {
      return;
    }

    nextFileId += 1;
    const directoryXml = [
      `<file id="${nextFileId}">`,
      `  <contenthash>${emptyContentHash}</contenthash>`,
      `  <contextid>${meta.contextId}</contextid>`,
      `  <component>question</component>`,
      `  <filearea>questiontext</filearea>`,
      `  <itemid>${questionRef.questionId}</itemid>`,
      `  <filepath>/</filepath>`,
      `  <filename>.</filename>`,
      `  <userid>${xmlEscapeText(meta.createdBy)}</userid>`,
      `  <filesize>0</filesize>`,
      `  <mimetype>$@NULL@$</mimetype>`,
      `  <status>0</status>`,
      `  <timecreated>${timestamp}</timecreated>`,
      `  <timemodified>${timestamp}</timemodified>`,
      `  <source>$@NULL@$</source>`,
      `  <author>$@NULL@$</author>`,
      `  <license>$@NULL@$</license>`,
      `  <sortorder>0</sortorder>`,
      `  <repositorytype>$@NULL@$</repositorytype>`,
      `  <repositoryid>$@NULL@$</repositoryid>`,
      `  <reference>$@NULL@$</reference>`,
      `</file>`,
    ].join("\n");
    appendFileEntryXml(doc, filesNode, directoryXml);

    questionRef.embeddedFiles.forEach((embeddedFile) => {
      nextFileId += 1;
      const contentHash = writeHashedQuestionFile(buildDir, embeddedFile.content);
      const fileEntryXml = [
        `<file id="${nextFileId}">`,
        `  <contenthash>${contentHash}</contenthash>`,
        `  <contextid>${meta.contextId}</contextid>`,
        `  <component>question</component>`,
        `  <filearea>questiontext</filearea>`,
        `  <itemid>${questionRef.questionId}</itemid>`,
        `  <filepath>${xmlEscapeText(embeddedFile.filePath)}</filepath>`,
        `  <filename>${xmlEscapeText(embeddedFile.fileName)}</filename>`,
        `  <userid>${xmlEscapeText(meta.createdBy)}</userid>`,
        `  <filesize>${embeddedFile.content.length}</filesize>`,
        `  <mimetype>${guessMimeType(embeddedFile.fileName)}</mimetype>`,
        `  <status>0</status>`,
        `  <timecreated>${timestamp}</timecreated>`,
        `  <timemodified>${timestamp}</timemodified>`,
        `  <source>${xmlEscapeText(embeddedFile.fileName)}</source>`,
        `  <author>$@NULL@$</author>`,
        `  <license>allrightsreserved</license>`,
        `  <sortorder>0</sortorder>`,
        `  <repositorytype>$@NULL@$</repositorytype>`,
        `  <repositoryid>$@NULL@$</repositoryid>`,
        `  <reference>$@NULL@$</reference>`,
        `</file>`,
      ].join("\n");
      appendFileEntryXml(doc, filesNode, fileEntryXml);
    });
  });

  writeFileSync(filesXmlPath, xmlDocToString(doc), "utf8");
}

function updateMoodleBackupXml(
  buildDir: string,
  outputFileName: string,
  timestamp: number,
  options?: {
    activityDirName: string;
    activityModulename: string;
    moduleId: number;
    activityTitle: string;
  },
): void {
  const filePath = join(buildDir, "moodle_backup.xml");
  if (!existsSync(filePath)) {
    return;
  }

  const raw = readFileSync(filePath, "utf8");
  const doc = parseXml(raw, "moodle_backup.xml");

  const setText = (selector: string, value: string): void => {
    const node = doc.querySelector(selector);
    if (node) {
      node.textContent = value;
    }
  };

  setText("moodle_backup > information > name", outputFileName);
  setText("moodle_backup > information > backup_date", String(timestamp));

  const filenameSetting = Array.from(
    doc.querySelectorAll("moodle_backup > information > settings > setting"),
  ).find((setting) => setting.querySelector("name")?.textContent?.trim() === "filename");
  const valueNode = filenameSetting?.querySelector("value");
  if (valueNode) {
    valueNode.textContent = outputFileName;
  }

  if (options) {
    setText(
      "moodle_backup > information > contents > activities > activity > modulename",
      options.activityModulename,
    );
    setText(
      "moodle_backup > information > contents > activities > activity > moduleid",
      String(options.moduleId),
    );
    setText(
      "moodle_backup > information > contents > activities > activity > title",
      options.activityTitle,
    );
    setText(
      "moodle_backup > information > contents > activities > activity > directory",
      `activities/${options.activityDirName}`,
    );
  }

  writeFileSync(filePath, xmlDocToString(doc), "utf8");
}

function extractMbzTemplate(templatePath: string, buildDir: string): void {
  try {
    execFileSync("tar", ["-xf", templatePath, "-C", buildDir], {
      stdio: "pipe",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown archive error";
    throw new Error(`Could not extract template MBZ: ${message}`);
  }
}

function loadQuizTemplateMeta(buildDir: string): QuizTemplateMeta {
  const activitiesDir = join(buildDir, "activities");
  if (!existsSync(activitiesDir)) {
    throw new Error("Template does not include activities/quiz_* metadata");
  }

  const quizActivityDirs = readdirSync(activitiesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("quiz_"))
    .map((entry) => entry.name);
  const activityDirName = quizActivityDirs[0] ?? "";

  if (!activityDirName || !activityDirName.startsWith("quiz_")) {
    throw new Error("Template does not include a quiz activity directory");
  }

  const activityDirPath = join(activitiesDir, activityDirName);
  if (!existsSync(activityDirPath)) {
    throw new Error("Quiz activity directory was not extracted from template");
  }

  const quizXml = readFileSync(join(activityDirPath, "quiz.xml"), "utf8");
  const moduleXml = readFileSync(join(activityDirPath, "module.xml"), "utf8");
  const questionsXml = readFileSync(join(buildDir, "questions.xml"), "utf8");

  const quizDoc = parseXml(quizXml, "quiz.xml");
  const moduleDoc = parseXml(moduleXml, "module.xml");
  const questionsDoc = parseXml(questionsXml, "questions.xml");

  const activityNode = quizDoc.querySelector("activity");
  const quizNode = quizDoc.querySelector("activity > quiz");
  const moduleNode = moduleDoc.querySelector("module");
  if (!activityNode || !quizNode || !moduleNode) {
    throw new Error("Template quiz/module XML is missing required nodes");
  }

  const categories = Array.from(
    questionsDoc.querySelectorAll("question_categories > question_category"),
  );
  if (categories.length === 0) {
    throw new Error("Template questions.xml has no question_category");
  }

  const nonTopCategory =
    categories.find((categoryNode) => {
      const parentText = categoryNode.querySelector("parent")?.textContent?.trim();
      return parentText && parentText !== "0";
    }) ?? categories[0]!;

  return {
    activityDirName,
    activityDirPath,
    moduleId: numericOr(moduleNode.getAttribute("id"), 1),
    activityId: numericOr(activityNode.getAttribute("id"), 1),
    quizId: numericOr(quizNode.getAttribute("id"), 1),
    contextId: numericOr(activityNode.getAttribute("contextid"), 1),
    categoryId: numericOr(nonTopCategory.getAttribute("id"), 1),
    categoryContextId: numericOr(nonTopCategory.querySelector("contextid")?.textContent, 1),
    categoryContextLevel: numericOr(
      nonTopCategory.querySelector("contextlevel")?.textContent,
      70,
    ),
    categoryContextInstanceId: numericOr(
      nonTopCategory.querySelector("contextinstanceid")?.textContent,
      1,
    ),
  };
}

async function createTarGzFromDirectory(inputDir: string, outputFile: string): Promise<void> {
  await new Promise<void>((resolvePromise, rejectPromise) => {
    mkdirSync(dirname(outputFile), { recursive: true });

    const output = createWriteStream(outputFile);
    const archive = archiver("tar", {
      gzip: true,
      gzipOptions: { level: 9 },
    });

    output.on("close", () => resolvePromise());
    output.on("error", (error) => rejectPromise(error));
    archive.on("error", (error) => rejectPromise(error));

    archive.pipe(output);
    archive.directory(inputDir, false);
    void archive.finalize();
  });
}

function formatTimestampStamp(now: Date): string {
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(now.getUTCDate()).padStart(2, "0");
  const hh = String(now.getUTCHours()).padStart(2, "0");
  const min = String(now.getUTCMinutes()).padStart(2, "0");
  const sec = String(now.getUTCSeconds()).padStart(2, "0");
  return `${yyyy}${mm}${dd}-${hh}${min}${sec}z`;
}

function sanitizeFileStem(value: string): string {
  return value
    .trim()
    .replace(/\.[^.]+$/, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function buildOutputFileName(templateOriginalName?: string): string {
  const originalBase = templateOriginalName
    ? basename(templateOriginalName, extname(templateOriginalName))
    : "automation-template";
  const stem = sanitizeFileStem(originalBase) || "automation-template";
  return `${stem}-with-automation-${formatTimestampStamp(new Date())}.mbz`;
}

function buildQuizTitle(input: BuildTemplateMbzInput): string {
  const explicitTitle = (input.title ?? "").trim();
  if (explicitTitle) {
    return explicitTitle;
  }

  const category = (input.category ?? "").trim();
  if (category) {
    return category;
  }

  const originalBase = input.templateOriginalName
    ? basename(input.templateOriginalName, extname(input.templateOriginalName))
    : "";
  return originalBase || "Automation Export";
}

function buildCategoryPath(category?: string): string {
  const trimmed = (category ?? "").trim();
  if (!trimmed) {
    return "$course$/Imported/Automation MBZ";
  }

  if (trimmed.startsWith("$course$/")) {
    return trimmed;
  }

  return `$course$/Imported/${trimmed}`;
}

function buildManifest(
  input: BuildTemplateMbzInput,
  mode: "quiz" | "moeworksheets" | "carrier",
  moduleQuestions: ParsedModuleQuestion[],
  splitPages: ParsedSplitPage[],
  warnings: string[],
): Record<string, unknown> {
  return {
    generatedAt: new Date().toISOString(),
    mode,
    title: buildQuizTitle(input),
    categoryPath: buildCategoryPath(input.category),
    templateOriginalName: input.templateOriginalName ?? null,
    questionCount: moduleQuestions.length,
    contentPageCount: splitPages.length,
    warnings,
  };
}

@Injectable()
export class TemplateMbzService {
  async buildFromTemplate(input: BuildTemplateMbzInput): Promise<BuildTemplateMbzResult> {
    const moduleXml = input.moduleXml?.trim() ?? "";
    const splitXml = input.splitXml?.trim() ?? "";

    if (!input.templateBuffer.length) {
      throw new Error("Template MBZ file is empty");
    }

    if (!moduleXml && !splitXml) {
      throw new Error("Missing moduleXml and splitXml payloads");
    }

    const tempRoot = mkdtempSync(join(tmpdir(), "automation-mbz-"));
    const buildDir = join(tempRoot, "build");
    const templatePath = join(tempRoot, "template.mbz");
    const outputFileName = buildOutputFileName(input.templateOriginalName);
    const outputPath = join(tempRoot, outputFileName);

    mkdirSync(buildDir, { recursive: true });
    writeFileSync(templatePath, input.templateBuffer);

    try {
      extractMbzTemplate(templatePath, buildDir);
      validateRestoreTemplate(buildDir);

      const archiveIndexPath = join(buildDir, ".ARCHIVE_INDEX");
      if (existsSync(archiveIndexPath)) {
        rmSync(archiveIndexPath, { force: true });
      }

      writeFileSync(join(buildDir, "module_import.xml"), moduleXml, "utf8");
      writeFileSync(join(buildDir, "split_pages.xml"), splitXml, "utf8");

      const moduleQuestions = parseModuleXmlQuestions(moduleXml);
      const splitPages = parseSplitPages(splitXml);
      const warnings: string[] = [];
      let mode: "quiz" | "moeworksheets" | "carrier" = "carrier";
      const timestamp = Math.floor(Date.now() / 1000);
      const activityTitle = buildQuizTitle(input);

      try {
        const templateMeta = loadQuizTemplateMeta(buildDir);
        const entries = buildQuizEntries(splitPages, moduleQuestions);

        if (entries.length > 0) {
          const stampBase = `${timestamp}${randomBytes(6).toString("hex")}`;
          const categoryPath = buildCategoryPath(input.category);
          const questionsXml = buildQuestionsXml(
            entries,
            stampBase,
            timestamp,
            categoryPath,
            templateMeta,
          );
          const quizXml = buildQuizXml(entries.length, activityTitle, timestamp, templateMeta);
          const inforefXml = buildInforefXml(templateMeta.categoryId);

          writeFileSync(join(buildDir, "questions.xml"), questionsXml, "utf8");
          writeFileSync(join(templateMeta.activityDirPath, "inforef.xml"), inforefXml, "utf8");
          writeFileSync(join(templateMeta.activityDirPath, "quiz.xml"), quizXml, "utf8");
          updateMoodleBackupXml(buildDir, outputFileName, timestamp, {
            activityDirName: templateMeta.activityDirName,
            activityModulename: "quiz",
            moduleId: templateMeta.moduleId,
            activityTitle,
          });
          mode = "quiz";
        }
      } catch (error) {
        try {
          const templateMeta = loadMoeworksheetsTemplateMeta(buildDir);
          const questionRefs = rebuildMoeworksheetsQuestionsXml(
            buildDir,
            templateMeta,
            moduleQuestions,
            timestamp,
          );

          rebuildMoeworksheetsActivityXml(
            buildDir,
            templateMeta,
            splitPages,
            questionRefs,
            activityTitle,
            timestamp,
          );
          rebuildQuestionFilesXml(buildDir, templateMeta, questionRefs, timestamp);

          updateMoodleBackupXml(buildDir, outputFileName, timestamp, {
            activityDirName: templateMeta.activityDirName,
            activityModulename: "moeworksheets",
            moduleId: templateMeta.moduleId,
            activityTitle,
          });
          mode = "moeworksheets";
        } catch (worksheetError) {
          const message =
            worksheetError instanceof Error
              ? worksheetError.message
              : error instanceof Error
                ? error.message
                : "Template does not include supported activity metadata";
          warnings.push(
            `${message}. Packed module_import.xml and split_pages.xml into the MBZ without rebuilding activity metadata.`,
          );
          updateMoodleBackupXml(buildDir, outputFileName, timestamp);
        }
      }

      writeFileSync(
        join(buildDir, "automation_manifest.json"),
        JSON.stringify(buildManifest(input, mode, moduleQuestions, splitPages, warnings), null, 2),
        "utf8",
      );
      writeFileSync(
        join(buildDir, "README_AUTOMATION.txt"),
        [
          "Generated by the automation screen.",
          `Mode: ${mode}`,
          `Questions: ${moduleQuestions.length}`,
          `Split pages: ${splitPages.length}`,
          warnings.length > 0 ? `Warnings: ${warnings.join(" | ")}` : "Warnings: none",
          "Artifacts: module_import.xml, split_pages.xml, automation_manifest.json",
        ].join("\n"),
        "utf8",
      );

      await createTarGzFromDirectory(buildDir, outputPath);

      return {
        buffer: readFileSync(outputPath),
        fileName: outputFileName,
        mode,
        warnings,
      };
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  }
}
