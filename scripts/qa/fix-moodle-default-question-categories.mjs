import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { request } from "playwright";

const CLUSTER_URL = (
  process.env.MOODLE_CLUSTER_URL
  ?? "https://artzi.lms.education.gov.il/course/view.php?id=16789&sectionid=214592"
).trim();
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH
    ?? "output/qa/live/moodle-storage-state.json",
);
const OUTPUT_DIR = path.resolve(
  process.env.MOODLE_CATEGORY_FIX_OUTPUT_DIR
    ?? `output/qa/live/fix-default-question-categories-${new Date().toISOString().slice(0, 10)}`,
);
const DRY_RUN =
  String(process.env.MOODLE_FIX_DEFAULT_CATEGORIES_DRY_RUN ?? "false").toLowerCase() === "true";
const EXCLUDED_TOPICS = String(
  process.env.MOODLE_EXCLUDED_TOPICS
  ?? [
    "זמר נוגה",
    "ימים לבנים",
    "הילדים",
    "עוד חוזר הניגון",
    "זמן הנערות חלף",
  ].join("|"),
)
  .split("|")
  .map((value) => value.trim())
  .filter(Boolean);
const QUESTION_CATEGORY_EDIT_FORM_CLASS =
  "qbank_managecategories\\form\\question_category_edit_form";

function ensureDirectory(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function writeJson(filePath, payload) {
  ensureDirectory(path.dirname(filePath));
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), "utf8");
}

function writeText(filePath, value) {
  ensureDirectory(path.dirname(filePath));
  fs.writeFileSync(filePath, value, "utf8");
}

function parseHtmlDocument(html, url) {
  return new JSDOM(html, { url }).window.document;
}

function normalizeInlineText(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function decodeHtml(value) {
  const doc = new JSDOM(`<textarea>${value}</textarea>`).window.document;
  return doc.querySelector("textarea")?.value ?? value;
}

function normalizeHtmlForComparison(value) {
  return normalizeInlineText(decodeHtml(value));
}

function assertAuthenticatedResponse(url, body) {
  if (
    url.includes("lgn.edu.gov.il/nidp/") ||
    /id=["']userName["']/i.test(body) ||
    /name=["']SAMLResponse["']/i.test(body) ||
    /auth\/saml2\/sp\/saml2-acs/i.test(body)
  ) {
    throw new Error("Moodle storage state is not authenticated.");
  }
}

function hasTagName(node, tagName) {
  return (
    !!node &&
    typeof node === "object" &&
    "tagName" in node &&
    String(node.tagName).toUpperCase() === tagName
  );
}

function isInputElement(node) {
  return hasTagName(node, "INPUT");
}

function isTextAreaElement(node) {
  return hasTagName(node, "TEXTAREA");
}

function isSelectElement(node) {
  return hasTagName(node, "SELECT");
}

function isButtonElement(node) {
  return hasTagName(node, "BUTTON");
}

function isFormElement(node) {
  return hasTagName(node, "FORM");
}

function isAnchorElement(node) {
  return hasTagName(node, "A");
}

async function getHtmlPage(context, url, artifactFileName) {
  const response = await context.get(url, {
    failOnStatusCode: false,
    timeout: 120_000,
  });
  const body = await response.text();
  assertAuthenticatedResponse(response.url(), body);
  if (artifactFileName) {
    writeText(path.join(OUTPUT_DIR, artifactFileName), body);
  }
  if (!response.ok()) {
    throw new Error(`HTTP ${response.status()} ${url}`);
  }
  return {
    body,
    url: response.url(),
    doc: parseHtmlDocument(body, response.url()),
  };
}

function extractSesskey(doc, body) {
  const input = doc.querySelector("input[name='sesskey']");
  const inputValue = input?.getAttribute("value")?.trim() ?? "";
  if (inputValue) {
    return inputValue;
  }

  const inlineMatch = body.match(/[?&]sesskey=([a-zA-Z0-9]+)/);
  if (inlineMatch?.[1]) {
    return inlineMatch[1];
  }

  throw new Error("Could not extract sesskey.");
}

async function postMoodleAjaxRequest(context, origin, sesskey, info, methodName, args) {
  const response = await context.post(
    `${origin}/lib/ajax/service.php?sesskey=${encodeURIComponent(sesskey)}&info=${encodeURIComponent(info)}`,
    {
      failOnStatusCode: false,
      headers: {
        "content-type": "application/json; charset=UTF-8",
        origin,
      },
      data: JSON.stringify([
        {
          index: 0,
          methodname: methodName,
          args,
        },
      ]),
      timeout: 120_000,
    },
  );
  const body = await response.text();
  assertAuthenticatedResponse(response.url(), body);
  if (!response.ok()) {
    throw new Error(`Moodle ajax ${info} failed: HTTP ${response.status()}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch (error) {
    throw new Error(
      `Moodle ajax ${info} returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const envelope = Array.isArray(parsed) ? parsed[0] : null;
  if (!envelope) {
    throw new Error(`Moodle ajax ${info} returned an empty envelope.`);
  }

  if (envelope.error) {
    throw new Error(
      `Moodle ajax ${info} returned an error: ${JSON.stringify(envelope.error)}`,
    );
  }

  if (envelope.exception) {
    throw new Error(
      `Moodle ajax ${info} threw an exception: ${JSON.stringify(envelope.exception)}`,
    );
  }

  return envelope.data;
}

function buildWorksheetDefaultQuestionCategoryName(worksheetName) {
  return `בררת־מחדל של ${worksheetName}`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#39;");
}

function buildWorksheetDefaultQuestionCategoryDescription(worksheetName) {
  return `<p>${escapeHtml(`קטגורית בררת־המחדל לשאלות משותפות בהקשר '${worksheetName}'.`)}</p>`;
}

function extractWorksheetName(doc) {
  const input = doc.querySelector("input[name='name']");
  if (isInputElement(input)) {
    const value = input.value?.trim() ?? "";
    if (value) {
      return value;
    }
  }

  const titleText = normalizeInlineText(doc.querySelector("title")?.textContent);
  const titleMatch = titleText.match(/^עריכת השאלות בבוחן\s+(.+?)\s+\|/u);
  if (titleMatch?.[1]) {
    return titleMatch[1].trim();
  }

  const headingText = normalizeInlineText(
    doc.querySelector("h1, .page-header-headings h1, #page-header h1")?.textContent,
  );
  const headingMatch = headingText.match(/^עריכת השאלות בבוחן\s+(.+)$/u);
  if (headingMatch?.[1]) {
    return headingMatch[1].trim();
  }

  throw new Error("Worksheet name could not be extracted from the edit page.");
}

function extractWorksheetQuestionCategory(doc, pageUrl) {
  const categoryInput = doc.querySelector(".addnewquestion input[name='category']");
  if (isInputElement(categoryInput)) {
    const category = categoryInput.value?.trim() ?? "";
    if (category) {
      return category.split(",")[0]?.trim() ?? category;
    }
  }

  const addQuestionLink = doc.querySelector("a.addquestion[href*='category=']");
  if (isAnchorElement(addQuestionLink)) {
    const category =
      new URL(addQuestionLink.href, pageUrl).searchParams.get("category")?.trim() ?? "";
    if (category) {
      return category.split(",")[0]?.trim() ?? category;
    }
  }

  throw new Error("Could not extract worksheet question category.");
}

function extractWorksheetQuestionCategoryMetadata(doc, categoryId) {
  const categoryNode = doc.querySelector(`#category-${categoryId}`);
  if (!categoryNode) {
    throw new Error(`Question category node ${categoryId} was not found.`);
  }

  const contextId = categoryNode.getAttribute("data-contextid")?.trim() ?? "";
  const categoryName = categoryNode.getAttribute("data-categoryname")?.trim() ?? "";
  const parentId = categoryNode.getAttribute("data-parent")?.trim() ?? "";
  const sortOrder = categoryNode.getAttribute("data-sortorder")?.trim() ?? "";
  const editLink = categoryNode.querySelector(
    "a[data-action='addeditcategory'][data-actiontype='edit']",
  );
  const questionCount =
    editLink?.getAttribute("data-questioncount")?.trim()
    ?? editLink?.getAttribute("data-count")?.trim()
    ?? "0";
  const courseId = editLink?.getAttribute("data-courseid")?.trim() ?? "0";

  if (!contextId || !parentId || !sortOrder) {
    throw new Error(`Question category ${categoryId} is missing required metadata.`);
  }

  return {
    categoryId,
    categoryName,
    contextId,
    courseId,
    parentId,
    questionCount,
    sortOrder,
  };
}

function getInputValue(node) {
  if (isTextAreaElement(node)) {
    return node.value ?? node.textContent ?? "";
  }
  if (isSelectElement(node)) {
    if ((node.value ?? "").trim()) {
      return node.value;
    }
    const selected = Array.from(node.selectedOptions)
      .map((option) => option.value)
      .find((value) => value !== undefined);
    return selected ?? "";
  }
  return node.value ?? "";
}

function extractFormDefinition(form, pageUrl) {
  const fields = {};
  const elements = Array.from(form.elements);

  for (const element of elements) {
    if (
      !(
        isInputElement(element) ||
        isTextAreaElement(element) ||
        isSelectElement(element) ||
        isButtonElement(element)
      )
    ) {
      continue;
    }

    const name = element.getAttribute("name")?.trim() ?? "";
    if (!name || element.hasAttribute("disabled")) {
      continue;
    }

    if (isInputElement(element)) {
      const type = (element.getAttribute("type") ?? "text").toLowerCase();
      if (type === "file") {
        continue;
      }
      if ((type === "checkbox" || type === "radio") && !element.checked) {
        continue;
      }
      if (type === "submit" || type === "button" || type === "image" || type === "reset") {
        continue;
      }
    }

    if (isButtonElement(element)) {
      const type = (element.getAttribute("type") ?? "submit").toLowerCase();
      if (type === "submit") {
        continue;
      }
    }

    if (isSelectElement(element) && element.multiple) {
      const selectedValues = Array.from(element.selectedOptions)
        .map((option) => option.value)
        .filter((value) => value !== undefined && value !== "");
      if (selectedValues.length === 0) {
        continue;
      }
      fields[name] = selectedValues[0] ?? "";
      continue;
    }

    fields[name] = getInputValue(element);
  }

  return {
    actionUrl: new URL(form.getAttribute("action") || pageUrl, pageUrl).toString(),
    fields,
  };
}

async function loadWorksheetQuestionCategoryEditForm(context, urls, sesskey, metadata) {
  const launchData = new URLSearchParams({
    categoryid: metadata.categoryId,
    cmid: urls.cmid,
    contextid: metadata.contextId,
    courseid: metadata.courseId,
    parent: `${metadata.parentId},${metadata.contextId}`,
    questioncount: metadata.questionCount,
    sortorder: metadata.sortOrder,
  }).toString();

  const result = await postMoodleAjaxRequest(
    context,
    urls.origin,
    sesskey,
    "core_form_dynamic_form",
    "core_form_dynamic_form",
    {
      formdata: launchData,
      form: QUESTION_CATEGORY_EDIT_FORM_CLASS,
    },
  );

  if (result.submitted || !result.html?.trim()) {
    throw new Error("Question category edit form did not return editable HTML.");
  }

  const formDoc = parseHtmlDocument(result.html, `${urls.origin}/lib/ajax/service.php`);
  const formNode = formDoc.querySelector("form");
  if (!isFormElement(formNode)) {
    throw new Error("Question category edit form HTML did not include a form element.");
  }

  return extractFormDefinition(formNode, `${urls.origin}/lib/ajax/service.php`);
}

function deriveWorksheetUrls(origin, cmid) {
  return {
    origin,
    cmid,
    editUrl: `${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`,
    categoryManageUrl: `${origin}/question/bank/managecategories/category.php?cmid=${cmid}`,
  };
}

function normalizeTopicTitle(rawTitle) {
  let value = normalizeInlineText(rawTitle).replace(/^בחירת יחידת הוראה\s+/u, "");

  let changed = true;
  while (changed) {
    changed = false;
    const repeated = value.match(/^(.+?)\s+\1$/u);
    if (repeated?.[1]) {
      value = repeated[1].trim();
      changed = true;
    }
  }

  return value;
}

function extractTopicSections(doc, pageUrl, clusterSectionId) {
  const clusterNode = doc.querySelector(`li.section[data-id='${clusterSectionId}']`);
  if (!clusterNode) {
    throw new Error(`Cluster section ${clusterSectionId} was not found on the course page.`);
  }

  const topics = [];
  for (let node = clusterNode.nextElementSibling; node; node = node.nextElementSibling) {
    if (!node.matches("li.section[data-id][data-sectionid]")) {
      continue;
    }
    if (node.classList.contains("section-page")) {
      break;
    }
    if (!node.classList.contains("section-topic")) {
      continue;
    }

    const rawTitle = normalizeInlineText(
      node.querySelector(".sectionname, .sectionname a, [data-for='section_title']")?.textContent,
    );
    const title = normalizeTopicTitle(rawTitle);
    const worksheets = [];

    for (const linkNode of node.querySelectorAll("a[href*='/mod/moeworksheets/view.php?id=']")) {
      const link = isAnchorElement(linkNode) ? linkNode : null;
      if (!link) {
        continue;
      }
      const cmid = new URL(link.href, pageUrl).searchParams.get("id")?.trim() ?? "";
      const name = normalizeInlineText(link.querySelector(".instancename")?.textContent || link.textContent);
      if (!cmid) {
        continue;
      }
      if (!worksheets.some((item) => item.cmid === cmid)) {
        worksheets.push({ cmid, activityName: name });
      }
    }

    topics.push({
      sectionId: node.getAttribute("data-id")?.trim() ?? "",
      title,
      worksheets,
    });
  }

  return topics;
}

function isExcludedTopic(title) {
  return EXCLUDED_TOPICS.some((fragment) => title.includes(fragment));
}

async function processWorksheet(context, origin, topic, worksheet) {
  const urls = deriveWorksheetUrls(origin, worksheet.cmid);
  const editPage = await getHtmlPage(context, urls.editUrl);
  const worksheetName = extractWorksheetName(editPage.doc);
  const categoryId = extractWorksheetQuestionCategory(editPage.doc, editPage.url);
  const managePage = await getHtmlPage(context, urls.categoryManageUrl);
  const metadata = extractWorksheetQuestionCategoryMetadata(managePage.doc, categoryId);
  const desiredName = buildWorksheetDefaultQuestionCategoryName(worksheetName);
  const desiredDescription = buildWorksheetDefaultQuestionCategoryDescription(worksheetName);
  const sesskey = extractSesskey(managePage.doc, managePage.body);
  const editForm = await loadWorksheetQuestionCategoryEditForm(context, urls, sesskey, metadata);
  const currentName = editForm.fields.name?.trim() ?? metadata.categoryName ?? "";
  const currentDescription = editForm.fields["info[text]"] ?? "";
  const needsUpdate =
    currentName !== desiredName ||
    normalizeHtmlForComparison(currentDescription) !== normalizeHtmlForComparison(desiredDescription);

  let updated = false;
  if (needsUpdate && !DRY_RUN) {
    editForm.fields.name = desiredName;
    editForm.fields["info[text]"] = desiredDescription;
    editForm.fields["info[format]"] = editForm.fields["info[format]"] || "1";
    const saveResult = await postMoodleAjaxRequest(
      context,
      urls.origin,
      sesskey,
      "core_form_dynamic_form",
      "core_form_dynamic_form",
      {
        formdata: new URLSearchParams(editForm.fields).toString(),
        form: QUESTION_CATEGORY_EDIT_FORM_CLASS,
      },
    );
    if (!saveResult.submitted) {
      throw new Error("Question category update did not submit successfully.");
    }
    updated = true;
  }

  const verifyPage = await getHtmlPage(context, urls.categoryManageUrl);
  const verifyMetadata = extractWorksheetQuestionCategoryMetadata(verifyPage.doc, categoryId);
  return {
    topicTitle: topic.title,
    topicSectionId: topic.sectionId,
    cmid: worksheet.cmid,
    worksheetName,
    activityName: worksheet.activityName,
    categoryId,
    beforeName: currentName,
    afterName: verifyMetadata.categoryName,
    desiredName,
    changed: updated,
    alreadyCorrect: !needsUpdate,
  };
}

async function main() {
  const clusterUrl = new URL(CLUSTER_URL);
  const clusterSectionId = clusterUrl.searchParams.get("sectionid")?.trim() ?? "";
  if (!clusterSectionId) {
    throw new Error("MOODLE_CLUSTER_URL must include ?sectionid=<id>.");
  }

  const context = await request.newContext({
    storageState: STORAGE_STATE_PATH,
  });

  try {
    const clusterPage = await getHtmlPage(context, CLUSTER_URL, "cluster-page.html");
    const topics = extractTopicSections(clusterPage.doc, clusterPage.url, clusterSectionId);
    const targetTopics = topics.filter((topic) => !isExcludedTopic(topic.title));
    const skippedTopics = topics.filter((topic) => isExcludedTopic(topic.title));
    const results = [];

    for (const topic of targetTopics) {
      for (const worksheet of topic.worksheets) {
        try {
          const result = await processWorksheet(context, clusterUrl.origin, topic, worksheet);
          results.push(result);
        } catch (error) {
          results.push({
            topicTitle: topic.title,
            topicSectionId: topic.sectionId,
            cmid: worksheet.cmid,
            worksheetName: null,
            activityName: worksheet.activityName,
            categoryId: null,
            beforeName: null,
            afterName: null,
            desiredName: null,
            changed: false,
            alreadyCorrect: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }

    const summary = {
      generatedAt: new Date().toISOString(),
      dryRun: DRY_RUN,
      clusterUrl: CLUSTER_URL,
      excludedTopicFragments: EXCLUDED_TOPICS,
      topicCount: topics.length,
      targetTopicCount: targetTopics.length,
      skippedTopicCount: skippedTopics.length,
      targetTopics: targetTopics.map((topic) => ({
        title: topic.title,
        sectionId: topic.sectionId,
        worksheetCount: topic.worksheets.length,
      })),
      skippedTopics: skippedTopics.map((topic) => ({
        title: topic.title,
        sectionId: topic.sectionId,
        worksheetCount: topic.worksheets.length,
      })),
      worksheetCount: results.length,
      changedCount: results.filter((item) => item.changed).length,
      alreadyCorrectCount: results.filter((item) => item.alreadyCorrect).length,
      errorCount: results.filter((item) => item.error).length,
      results,
    };

    writeJson(path.join(OUTPUT_DIR, "report.json"), summary);
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await context.dispose();
  }
}

await main();
