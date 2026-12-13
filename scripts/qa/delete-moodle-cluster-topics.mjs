import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { request } from "playwright";

const CLUSTER_URL = (
  process.env.MOODLE_DELETE_CLUSTER_URL
  ?? process.env.MOODLE_CLUSTER_URL
  ?? "https://artzi.lms.education.gov.il/course/view.php?id=16789&sectionid=214593"
).trim();
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH
    ?? "output/qa/live/moodle-storage-state.json",
);
const OUTPUT_DIR = path.resolve(
  process.env.MOODLE_DELETE_CLUSTER_OUTPUT_DIR
    ?? `output/qa/live/cluster-delete-${new Date().toISOString().slice(0, 10)}`,
);
const REQUEST_TIMEOUT_MS = Math.max(
  30_000,
  Number.parseInt(process.env.MOODLE_BATCH_REQUEST_TIMEOUT_MS ?? "600000", 10) || 600_000,
);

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

function extractSesskey(doc, html) {
  const sesskeyInput = doc.querySelector("input[name='sesskey']");
  const inputValue = sesskeyInput?.getAttribute("value")?.trim() ?? "";
  if (inputValue) {
    return inputValue;
  }

  const match = html.match(/"sesskey":"([^"]+)"/);
  if (match?.[1]) {
    return match[1];
  }

  throw new Error("Could not extract sesskey from Moodle course page.");
}

function extractCourseEditModeContext(doc, html) {
  const contextInput = doc.querySelector("form.editmode-switch-form input[name='context']");
  const inputValue = contextInput?.getAttribute("value")?.trim() ?? "";
  if (inputValue) {
    return inputValue;
  }

  const match = html.match(/"contextid":(\d+)/);
  if (match?.[1]) {
    return match[1];
  }

  throw new Error("Could not extract edit-mode context from Moodle course page.");
}

function resolveClusterUrls(clusterUrl) {
  const parsed = new URL(clusterUrl);
  if (parsed.pathname.endsWith("/course/view.php")) {
    const courseId = parsed.searchParams.get("id")?.trim() ?? "";
    const sectionId = parsed.searchParams.get("sectionid")?.trim() ?? "";
    if (!courseId || !sectionId) {
      throw new Error("Cluster URL must include ?id=<courseId>&sectionid=<sectionId>.");
    }

    return {
      origin: parsed.origin,
      courseId,
      sectionId,
      viewUrl: `${parsed.origin}/course/view.php?id=${courseId}&sectionid=${sectionId}`,
    };
  }

  if (parsed.pathname.endsWith("/course/format/multitopicmoe/_course_editsection.php")) {
    const sectionId = parsed.searchParams.get("id")?.trim() ?? "";
    if (!sectionId) {
      throw new Error("Edit-section URL must include ?id=<sectionId>.");
    }

    const courseId = parsed.searchParams.get("course")?.trim() ?? "";
    if (!courseId) {
      throw new Error("Edit-section cluster URL currently requires ?course=<courseId>.");
    }

    return {
      origin: parsed.origin,
      courseId,
      sectionId,
      viewUrl: `${parsed.origin}/course/view.php?id=${courseId}&sectionid=${sectionId}`,
    };
  }

  throw new Error("Unsupported cluster URL.");
}

async function getHtmlPage(context, url, fileName) {
  const response = await context.get(url, {
    failOnStatusCode: false,
    timeout: REQUEST_TIMEOUT_MS,
  });
  const body = await response.text();
  if (fileName) {
    writeText(path.join(OUTPUT_DIR, fileName), body);
  }
  if (!response.ok()) {
    throw new Error(`HTTP ${response.status()} ${url}: ${body.slice(0, 500)}`);
  }
  if (/name="SAMLResponse"/i.test(body) || /auth\/saml2\/sp\/saml2-acs/i.test(body)) {
    throw new Error("Moodle storage state is not authenticated; got redirected to SAML login.");
  }
  return {
    body,
    doc: parseHtmlDocument(body, response.url()),
    url: response.url(),
  };
}

async function getCourseEditModePage(context, urls, fileName) {
  const initialPage = await getHtmlPage(context, urls.viewUrl, undefined);
  const sesskey = extractSesskey(initialPage.doc, initialPage.body);
  const editModeContext = extractCourseEditModeContext(initialPage.doc, initialPage.body);

  const enableResponse = await context.post(`${urls.origin}/editmode.php`, {
    failOnStatusCode: false,
    timeout: REQUEST_TIMEOUT_MS,
    form: {
      setmode: "1",
      sesskey,
      pageurl: urls.viewUrl,
      context: editModeContext,
    },
  });
  const enableBody = await enableResponse.text();
  if (!enableResponse.ok()) {
    throw new Error(`Enable edit mode failed: HTTP ${enableResponse.status()} ${enableBody.slice(0, 500)}`);
  }

  return getHtmlPage(context, urls.viewUrl, fileName);
}

function extractChildTopicSections(clusterNode, pageUrl) {
  const sections = [];
  let currentNode = clusterNode.nextElementSibling;

  while (currentNode) {
    if (!currentNode.matches("li.section[data-id][data-sectionid]")) {
      currentNode = currentNode.nextElementSibling;
      continue;
    }

    if (currentNode.classList.contains("section-page")) {
      break;
    }

    if (!currentNode.classList.contains("section-topic")) {
      currentNode = currentNode.nextElementSibling;
      continue;
    }

    const sectionId = currentNode.getAttribute("data-id")?.trim() ?? "";
    const sectionNumber = currentNode.getAttribute("data-sectionid")?.trim() ?? "";
    const title = normalizeInlineText(
      currentNode.querySelector(".sectionname, .sectionname a, [data-for='section_title']")?.textContent,
    );
    const deleteAnchor = currentNode.querySelector(
      "a[data-action='deleteSection'], a[href*='_course_editsection.php'][href*='delete=1'][href*='sesskey=']",
    );
    const deleteUrl =
      deleteAnchor instanceof currentNode.ownerDocument.defaultView.HTMLAnchorElement
        ? new URL(deleteAnchor.href, pageUrl).toString()
        : null;

    if (sectionId && deleteUrl) {
      sections.push({
        sectionId,
        sectionNumber,
        title,
        deleteUrl,
      });
    }

    currentNode = currentNode.nextElementSibling;
  }

  return sections;
}

async function confirmDeleteSection(context, deleteUrl, label) {
  let confirmPage;
  try {
    confirmPage = await getHtmlPage(
      context,
      deleteUrl,
      undefined,
    );
  } catch (error) {
    const message = String(error instanceof Error ? error.message : error);
    if (/^HTTP 404\b/i.test(message) || /\bHTTP 404\b/i.test(message)) {
      return;
    }
    throw error;
  }
  const confirmForm = Array.from(confirmPage.doc.querySelectorAll("form")).find((formNode) => {
    const hasConfirmField = Boolean(formNode.querySelector("input[name='confirm'][value='1']"));
    const hasDeleteField = Boolean(formNode.querySelector("input[name='delete'][value='1']"));
    if (!hasConfirmField || !hasDeleteField) {
      return false;
    }

    const action = formNode.getAttribute("action") ?? "";
    if (!action) {
      return true;
    }

    return /_course_editsection\.php/i.test(action);
  });

  let actionUrl;
  let fields = {};

  if (confirmForm) {
    actionUrl = new URL(confirmForm.getAttribute("action") ?? "", confirmPage.url).toString();
    for (const input of Array.from(confirmForm.querySelectorAll("input[name]"))) {
      const name = input.getAttribute("name")?.trim() ?? "";
      if (!name) {
        continue;
      }
      fields[name] = input.getAttribute("value") ?? "";
    }
  } else {
    const parsedDeleteUrl = new URL(deleteUrl);
    const sectionId = parsedDeleteUrl.searchParams.get("id")?.trim() ?? "";
    const sesskey = parsedDeleteUrl.searchParams.get("sesskey")?.trim() ?? "";
    if (!sectionId || !sesskey) {
      throw new Error(`Delete confirmation form not found for ${label}`);
    }

    actionUrl = `${parsedDeleteUrl.origin}${parsedDeleteUrl.pathname}`;
    fields = {
      id: sectionId,
      delete: "1",
      confirm: "1",
      sesskey,
    };
  }

  const response = await context.post(actionUrl, {
    failOnStatusCode: false,
    timeout: REQUEST_TIMEOUT_MS,
    form: fields,
  });
  const body = await response.text();
  if (response.status() === 404) {
    return;
  }
  if (!response.ok()) {
    throw new Error(`Delete submit failed for ${label}: HTTP ${response.status()} ${body.slice(0, 500)}`);
  }
}

async function main() {
  ensureDirectory(OUTPUT_DIR);
  if (!fs.existsSync(STORAGE_STATE_PATH)) {
    throw new Error(`Storage state not found: ${STORAGE_STATE_PATH}`);
  }

  const urls = resolveClusterUrls(CLUSTER_URL);
  const context = await request.newContext({
    ignoreHTTPSErrors: true,
    storageState: STORAGE_STATE_PATH,
  });

  const report = {
    startedAt: new Date().toISOString(),
    clusterUrl: CLUSTER_URL,
    storageStatePath: STORAGE_STATE_PATH,
    deletedSections: [],
    remainingSections: [],
  };

  try {
    const beforePage = await getCourseEditModePage(context, urls, "cluster-before-delete.html");
    const clusterNode = beforePage.doc.querySelector(`li.section[data-id='${urls.sectionId}']`);
    if (!clusterNode) {
      throw new Error(`Could not find cluster section ${urls.sectionId} on course page.`);
    }

    const childSections = extractChildTopicSections(clusterNode, beforePage.url)
      .filter((section) => section.sectionId !== urls.sectionId);
    report.beforeCount = childSections.length;
    report.beforeSections = childSections;

    for (const section of childSections.reverse()) {
      await confirmDeleteSection(context, section.deleteUrl, `${section.title || section.sectionId}`);
      report.deletedSections.push({
        sectionId: section.sectionId,
        sectionNumber: section.sectionNumber,
        title: section.title,
      });
    }

    const afterPage = await getCourseEditModePage(context, urls, "cluster-after-delete.html");
    const afterClusterNode = afterPage.doc.querySelector(`li.section[data-id='${urls.sectionId}']`);
    if (!afterClusterNode) {
      throw new Error(`Cluster section ${urls.sectionId} disappeared after delete run.`);
    }

    const remainingSections = extractChildTopicSections(afterClusterNode, afterPage.url)
      .filter((section) => section.sectionId !== urls.sectionId);
    report.remainingSections = remainingSections.map((section) => ({
      sectionId: section.sectionId,
      sectionNumber: section.sectionNumber,
      title: section.title,
    }));
    report.remainingCount = remainingSections.length;
    report.endedAt = new Date().toISOString();
    writeJson(path.join(OUTPUT_DIR, "delete-report.json"), report);

    await context.storageState({ path: STORAGE_STATE_PATH });

    if (remainingSections.length > 0) {
      throw new Error(`Cluster delete incomplete; ${remainingSections.length} child sections remain.`);
    }

    console.log(`Deleted ${report.deletedSections.length} child topics from cluster ${urls.sectionId}.`);
    console.log(`Report written: ${path.join(OUTPUT_DIR, "delete-report.json")}`);
  } finally {
    await context.dispose();
  }
}

main().catch((error) => {
  console.error("delete-moodle-cluster-topics failed:");
  console.error(error);
  process.exitCode = 1;
});
