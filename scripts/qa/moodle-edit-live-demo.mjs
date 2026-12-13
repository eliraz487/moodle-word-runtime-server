import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { chromium } from "playwright";

const EDIT_URL =
  process.env.MOODLE_EDIT_URL ??
  "https://artzi.lms.education.gov.il/mod/moeworksheets/edit.php?cmid=1818775";
const MODULE_XML_PATH = (process.env.MOODLE_MODULE_XML_PATH ?? "").trim();
const SPLIT_XML_PATH = (process.env.MOODLE_SPLIT_XML_PATH ?? "").trim();
const MOODLE_USERNAME = (process.env.MOODLE_USERNAME ?? "").trim();
const MOODLE_PASSWORD = (process.env.MOODLE_PASSWORD ?? "").trim();
const CATEGORY_VALUE = (process.env.MOODLE_CATEGORY_VALUE ?? "").trim();
const CLEAR_EXISTING =
  String(process.env.MOODLE_CLEAR_EXISTING ?? "true").toLowerCase() === "true";
const HEADLESS =
  String(process.env.MOODLE_HEADLESS ?? "false").toLowerCase() === "true";
const KEEP_OPEN =
  String(process.env.MOODLE_KEEP_OPEN ?? "false").toLowerCase() === "true";
const MANUAL_LOGIN =
  String(process.env.MOODLE_MANUAL_LOGIN ?? "true").toLowerCase() === "true";
const STORAGE_STATE_PATH = (process.env.MOODLE_STORAGE_STATE_PATH ?? "").trim();
const LINK_QUESTIONS_TO_PAGES =
  String(process.env.MOODLE_LINK_QUESTIONS_TO_PAGES ?? "true").toLowerCase() ===
  "true";
const SKIP_CONTENT_VALIDATION =
  String(process.env.MOODLE_SKIP_CONTENT_VALIDATION ?? "false").toLowerCase() ===
  "true";
const RELAXED_MATCHING =
  String(process.env.MOODLE_RELAXED_MATCHING ?? "false").toLowerCase() === "true";
const CLOSE_TIMEOUT_MS = 7 * 60_000;
const MANUAL_LOGIN_TIMEOUT_MS = 10 * 60_000;
const ARTIFACT_DIR = path.resolve(
  process.env.MOODLE_ARTIFACT_DIR ?? "output/qa/live",
);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function ensureFile(filePath, envName) {
  if (!filePath) {
    throw new Error(`${envName} is required`);
  }

  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`${envName} file does not exist: ${resolved}`);
  }

  return resolved;
}

function ensureDirectory(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function resolveOptionalStorageStatePath(rawPath) {
  if (!rawPath) {
    return null;
  }

  const resolved = path.resolve(rawPath);
  if (!fs.existsSync(resolved)) {
    return null;
  }

  return resolved;
}

function writeJsonArtifact(fileName, payload) {
  ensureDirectory(ARTIFACT_DIR);
  fs.writeFileSync(
    path.join(ARTIFACT_DIR, fileName),
    JSON.stringify(payload, null, 2),
  );
}

function deriveUrls(editUrl) {
  const parsed = new URL(editUrl);
  const cmid = parsed.searchParams.get("cmid");

  if (!cmid) {
    throw new Error("MOODLE_EDIT_URL must include ?cmid=<id>");
  }

  return {
    cmid,
    origin: parsed.origin,
    editUrl: `${parsed.origin}/mod/moeworksheets/edit.php?cmid=${cmid}`,
    importUrl: `${parsed.origin}/question/bank/importquestions/import.php?cmid=${cmid}`,
    questionBankUrl: `${parsed.origin}/question/edit.php?cmid=${cmid}`,
    contentListUrl: `${parsed.origin}/mod/moeworksheets/additionalcontentlist.php?cmid=${cmid}`,
  };
}

function normalizeQuestionName(value) {
  return String(value ?? "")
    .replaceAll("&quot;", "\"")
    .replace(/\s+/g, " ")
    .replace(/\s+ID number\s+.*$/i, "")
    .trim();
}

function parsePageNumberFromName(questionName) {
  const match = questionName.match(/(?:\bPage\s+|עמוד\s+)(\d+)/i);
  if (!match) {
    return null;
  }

  const parsed = Number(match[1]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function decodeMoodleJsString(value) {
  return String(value ?? "").replaceAll("\\/", "/");
}

function parseModuleXmlQuestions(moduleXmlPath) {
  const xml = fs.readFileSync(moduleXmlPath, "utf8");
  const dom = new JSDOM(xml, { contentType: "text/xml" });
  const doc = dom.window.document;
  const questionNodes = Array.from(doc.querySelectorAll("quiz > question"));

  const questions = [];
  for (const questionNode of questionNodes) {
    const type = (questionNode.getAttribute("type") ?? "").trim();
    if (type === "category") {
      continue;
    }

    const rawName =
      questionNode.querySelector("name > text")?.textContent?.trim() ?? "";
    if (!rawName) {
      continue;
    }

    questions.push({
      rawName,
      normalizedName: normalizeQuestionName(rawName),
      pageNumber: parsePageNumberFromName(rawName),
    });
  }

  if (questions.length === 0) {
    throw new Error("No questions found in module XML");
  }

  return questions;
}

function parseSplitXmlPages(splitXmlPath) {
  const xml = fs.readFileSync(splitXmlPath, "utf8");
  const dom = new JSDOM(xml, { contentType: "text/xml" });
  const doc = dom.window.document;
  const pageNodes = Array.from(doc.querySelectorAll("splitScreenModule > page"));

  const pages = [];
  for (const pageNode of pageNodes) {
    const pageNumber = Number(pageNode.getAttribute("pageNumber"));
    if (!Number.isInteger(pageNumber) || pageNumber < 1) {
      continue;
    }

    const itemHtml = Array.from(pageNode.querySelectorAll("item > html"))
      .map((node) => node.textContent ?? "")
      .map((value) => value.trim())
      .filter(Boolean);

    pages.push({
      pageNumber,
      sourceSlide: Number(pageNode.getAttribute("sourceSlide") ?? 0),
      html: itemHtml.join("\n"),
    });
  }

  return pages.sort((left, right) => left.pageNumber - right.pageNumber);
}

async function safeGoto(page, url, label) {
  let lastError = null;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120_000 });
      return;
    } catch (error) {
      lastError = error;
      console.log(`[retry] ${label} attempt ${attempt}/5 failed`);
      await sleep(1200);
    }
  }

  throw lastError ?? new Error(`Failed to navigate: ${url}`);
}

async function isLoginPage(page) {
  const currentUrl = page.url();
  if (currentUrl.includes("lgn.edu.gov.il/nidp/")) {
    return true;
  }

  const hasUsername = (await page.locator("#userName").count()) > 0;
  const hasPassword = (await page.locator("#password").count()) > 0;
  return hasUsername && hasPassword;
}

function isGeneralSsoErrorUrl(url) {
  return url.includes("lgn.edu.gov.il/nidp/edu/index.html?page=GeneralError");
}

async function waitForManualLogin(page) {
  console.log(
    "Waiting for manual SSO login in browser window. Complete sign-in and stay on Moodle page.",
  );
  const deadline = Date.now() + MANUAL_LOGIN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (!(await isLoginPage(page)) && !isGeneralSsoErrorUrl(page.url())) {
      await sleep(600);
      return;
    }
    await sleep(1200);
  }

  throw new Error("Manual login timeout reached.");
}

async function loginIfNeeded(page) {
  if (!(await isLoginPage(page))) {
    return;
  }

  if (!MOODLE_USERNAME || !MOODLE_PASSWORD) {
    throw new Error(
      "Moodle login required but MOODLE_USERNAME / MOODLE_PASSWORD are missing",
    );
  }

  if (MANUAL_LOGIN && !HEADLESS) {
    await waitForManualLogin(page);
    return;
  }

  console.log("Login page detected, applying credentials.");
  await page.locator("#userName").fill(MOODLE_USERNAME);
  await page.evaluate(() => {
    const passwordInput = document.querySelector("#password");
    if (passwordInput instanceof HTMLInputElement) {
      passwordInput.removeAttribute("readonly");
    }
  });
  await page.locator("#password").fill(MOODLE_PASSWORD);
  await page.locator("button[type='submit']").first().click();
  await page.waitForLoadState("domcontentloaded", { timeout: 120_000 });
  await sleep(900);

  if (isGeneralSsoErrorUrl(page.url())) {
    throw new Error(
      "SSO returned GeneralError after login. Try again in headed mode and sign-in manually once.",
    );
  }
}

async function ensureLoggedInAt(page, url, label = "navigate") {
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    await safeGoto(page, url, `${label} goto`);
    await loginIfNeeded(page);
    if (!(await isLoginPage(page))) {
      await safeGoto(page, url, `${label} final`);
      await loginIfNeeded(page);
      if (!(await isLoginPage(page))) {
        await sleep(700);
        return;
      }
    }

    console.log(`[retry] ${label} still on login page (${attempt}/4)`);
    await sleep(1000);
  }

  throw new Error(`Could not reach ${url} as logged-in user`);
}

async function extractSesskey(page) {
  const input = page.locator("input[name='sesskey']").first();
  if ((await input.count()) === 0) {
    throw new Error("sesskey input not found on page");
  }

  const value = await input.inputValue();
  if (!value.trim()) {
    throw new Error("sesskey is empty");
  }

  return value.trim();
}

async function extractWorksheetRestConfig(page) {
  const html = await page.content();
  const courseIdFromInput = await page
    .locator("#courseid")
    .first()
    .inputValue()
    .catch(() => "");
  const courseIdMatch = html.match(/"courseid":"(\d+)"/);
  const moeworksheetsIdMatch = html.match(/"moeworksheetsid":"(\d+)"/);
  const ajaxUrlMatch = html.match(/"ajaxurl":"([^"]+)"/);

  const courseId = String(courseIdFromInput || courseIdMatch?.[1] || "").trim();
  const moeworksheetsId = String(moeworksheetsIdMatch?.[1] || "").trim();
  const ajaxUrlRaw = String(ajaxUrlMatch?.[1] || "").trim();

  if (!courseId || !moeworksheetsId || !ajaxUrlRaw) {
    throw new Error("Could not extract worksheet REST config from edit page");
  }

  return {
    courseId,
    moeworksheetsId,
    ajaxUrl: new URL(decodeMoodleJsString(ajaxUrlRaw), page.url()).toString(),
  };
}

async function extractSlotIds(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll(".slot"))
      .map((slotNode) => {
        const rawId = slotNode.getAttribute("id") ?? "";
        const match = rawId.match(/^slot-(\d+)$/);
        if (!match) {
          return null;
        }

        const numeric = Number(match[1]);
        return Number.isInteger(numeric) && numeric > 0 ? numeric : null;
      })
      .filter((value) => value !== null),
  );
}

async function deleteQuestionSlotsViaRest(page, urls) {
  await ensureLoggedInAt(page, urls.editUrl, "edit for rest delete questions");
  const beforeCount = await countVisibleQuestionSlots(page);
  const slotIds = await extractSlotIds(page);
  if (slotIds.length === 0) {
    return 0;
  }

  const sesskey = await extractSesskey(page);
  const restConfig = await extractWorksheetRestConfig(page);
  const response = await page.request.post(restConfig.ajaxUrl, {
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    form: {
      sesskey,
      courseid: restConfig.courseId,
      moeworksheetsid: restConfig.moeworksheetsId,
      class: "resource",
      field: "deletemultiple",
      ids: slotIds.join(","),
    },
  });
  const body = await response.text();
  const redirectedToLogin =
    response.url().includes("lgn.edu.gov.il") ||
    body.includes("id=\"userName\"") ||
    body.includes("idCardForm");

  if (redirectedToLogin) {
    throw new Error("Session expired while deleting question slots");
  }

  if (!response.ok()) {
    throw new Error(`REST delete questions failed (HTTP ${response.status()})`);
  }

  await ensureLoggedInAt(page, urls.editUrl, "verify rest delete questions");
  const afterCount = await countVisibleQuestionSlots(page);
  return Math.max(0, beforeCount - afterCount);
}

async function getWorksheetSlotSummaries(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll(".slot")).map((slotNode) => {
      const slotLabel =
        slotNode.querySelector(".slotnumber")?.textContent?.trim() ?? "";
      const pageLabelRaw =
        slotNode
          .closest("li.section")
          ?.querySelector(".sectionname, h3, .section-title")
          ?.textContent ?? "";
      const pageLabel = pageLabelRaw.replace(/\s+/g, " ").trim();
      const questionNameRaw =
        slotNode
          .querySelector(
            ".questionname, .activityinstance, .mod-quiz-edit-content .instancename",
          )
          ?.textContent ?? "";
      const questionName = questionNameRaw.replace(/\s+/g, " ").trim();

      return {
        slotLabel,
        pageLabel,
        questionName,
      };
    }),
  );
}

async function countVisibleQuestionSlots(page) {
  return page.evaluate(() => document.querySelectorAll(".slot").length);
}

async function confirmDeletionIfPrompted(page) {
  const confirmSelectors = [
    "input[name='confirm']",
    "button[name='confirm']",
    "input[name='delete']",
    "input[type='submit'][value*='מחיקה']",
    "button:has-text('מחיקה')",
    "button:has-text('Delete')",
    "button:has-text('Yes')",
    "button:has-text('כן')",
  ];

  for (const selector of confirmSelectors) {
    const candidate = page.locator(selector).first();
    if ((await candidate.count()) === 0) {
      continue;
    }

    await candidate.click({ force: true }).catch(() => null);
    await page.waitForLoadState("domcontentloaded", { timeout: 120_000 }).catch(
      () => null,
    );
    await sleep(300);
    return true;
  }

  return false;
}

async function tryBulkDeleteQuestionSlots(page) {
  const multiSelectButton = page.locator("#selectmultiplecommand").first();
  if ((await multiSelectButton.count()) > 0) {
    await multiSelectButton.click({ force: true }).catch(() => null);
    await sleep(250);
  }

  const checkboxCount = await page
    .locator("input.select-multiple-checkbox[name='selectquestion[]']")
    .count();
  if (checkboxCount === 0) {
    return false;
  }

  for (let index = 0; index < checkboxCount; index += 1) {
    await page
      .locator("input.select-multiple-checkbox[name='selectquestion[]']")
      .nth(index)
      .check({ force: true })
      .catch(() => null);
  }
  await sleep(300);

  const deleteButton = page.locator("#selectmultipledeletecommand").first();
  if ((await deleteButton.count()) === 0) {
    return false;
  }

  const canDelete = await deleteButton
    .evaluate((button) =>
      button instanceof HTMLButtonElement ? !button.disabled : false,
    )
    .catch(() => false);
  if (!canDelete) {
    return false;
  }

  await deleteButton.click({ force: true });
  await sleep(300);

  await confirmDeletionIfPrompted(page);

  return true;
}

async function tryApiDeleteQuestionSlots(page) {
  try {
    return await page.evaluate(async () => {
      const api = window.M?.mod_moeworksheets?.resource_toolbox;
      const yui = window.Y;
      const slotUtil = yui?.Moodle?.mod_moeworksheets?.util?.slot;

      if (
        !api ||
        typeof api.send_request !== "function" ||
        !slotUtil ||
        typeof slotUtil.getId !== "function" ||
        !yui ||
        typeof yui.one !== "function"
      ) {
        return {
          supported: false,
          removed: 0,
        };
      }

      const slotNodes = Array.from(document.querySelectorAll(".slot"));
      const ids = slotNodes
        .map((slotNode) => {
          try {
            const id = Number(slotUtil.getId(yui.one(slotNode)));
            return Number.isFinite(id) ? id : null;
          } catch {
            return null;
          }
        })
        .filter((value) => value !== null);

      if (ids.length === 0) {
        return {
          supported: true,
          removed: 0,
        };
      }

      let removed = 0;
      const chunkSize = 40;
      const chunks = [];
      for (let index = 0; index < ids.length; index += chunkSize) {
        chunks.push(ids.slice(index, index + chunkSize));
      }

      const callDelete = (chunkIds) =>
        new Promise((resolve) => {
          api.send_request(
            {
              class: "resource",
              field: "deletemultiple",
              ids: chunkIds.join(","),
            },
            () => resolve(true),
            () => resolve(false),
          );
        });

      for (const chunkIds of chunks) {
        const ok = await callDelete(chunkIds);
        if (ok) {
          removed += chunkIds.length;
        }
      }

      return {
        supported: true,
        removed,
      };
    });
  } catch (error) {
    return {
      supported: false,
      removed: 0,
      error: String(error instanceof Error ? error.message : error),
    };
  }
}

async function extractQuestionRemoveLinks(page) {
  return page.evaluate(() =>
    Array.from(
      document.querySelectorAll("a[href*='remove='][href*='sesskey=']"),
    )
      .map((node) => (node instanceof HTMLAnchorElement ? node.href : ""))
      .filter(Boolean),
  );
}

async function removeQuestionLinksByRequest(page, urls, removeLinks) {
  let removed = 0;

  for (const removeUrl of removeLinks) {
    let response = await page.request.get(removeUrl);
    let body = await response.text();
    const redirectedToLogin =
      response.url().includes("lgn.edu.gov.il") ||
      body.includes("id=\"userName\"") ||
      body.includes("idCardForm");

    if (redirectedToLogin) {
      await ensureLoggedInAt(page, urls.editUrl, "restore session for remove question");
      response = await page.request.get(removeUrl);
      body = await response.text();
    }

    if (response.ok()) {
      removed += 1;
    }
  }

  return removed;
}

async function getAvailableAddonPages(page, urls) {
  await ensureLoggedInAt(page, urls.editUrl, "resolve addon pages");
  return page.evaluate(() => {
    const values = new Set();
    const links = document.querySelectorAll("a[href*='addonpage=']");

    for (const link of links) {
      if (!(link instanceof HTMLAnchorElement)) {
        continue;
      }
      const parsed = new URL(link.href);
      const raw = parsed.searchParams.get("addonpage");
      const numeric = Number(raw);
      if (Number.isInteger(numeric) && numeric > 0) {
        values.add(numeric);
      }
    }

    return Array.from(values).sort((left, right) => left - right);
  });
}

async function importModuleXml(page, urls, moduleXmlPath) {
  console.log("\n=== Import Module XML ===");
  await ensureLoggedInAt(page, urls.importUrl, "import page");

  await page.locator("#id_format_xml").check().catch(() => null);

  const chooseFileButton = page.locator("input[name='newfilechoose']").first();
  if ((await chooseFileButton.count()) > 0) {
    await chooseFileButton.click();
    await page.waitForTimeout(900);

    const modalInput = page
      .locator(".file-picker input[type='file'], .fp-upload-form input[type='file']")
      .first();
    await modalInput.setInputFiles(moduleXmlPath);
    await page.waitForTimeout(500);
    await page.locator(".fp-upload-btn").first().click();
    await page.waitForTimeout(1400);
  } else {
    const directFileInput = page.locator("input[type='file']").first();
    if ((await directFileInput.count()) === 0) {
      throw new Error(
        `Import file input not found (url=${page.url()}, title=${await page.title()})`,
      );
    }
    await directFileInput.setInputFiles(moduleXmlPath);
    await page.waitForTimeout(400);
  }

  const submitButton = page
    .locator("input[name='submitbutton'], button[type='submit']")
    .first();
  await submitButton.click();
  await page.waitForLoadState("domcontentloaded", { timeout: 120_000 });
  await page.waitForTimeout(1200);

  if (page.url().includes("/importquestions/import.php")) {
    const secondSubmit = page
      .locator("input[name='submitbutton'], button[type='submit']")
      .first();
    if ((await secondSubmit.count()) > 0) {
      await secondSubmit.click();
      await page.waitForLoadState("domcontentloaded", { timeout: 120_000 });
      await page.waitForTimeout(1200);
    }
  }

  ensureDirectory(ARTIFACT_DIR);
  await page.screenshot({
    path: path.join(ARTIFACT_DIR, "moodle-import-result.png"),
    fullPage: true,
  });

  console.log(`Import completed. Current URL: ${page.url()}`);
  return page.url();
}

function parseCatValueFromUrl(url) {
  try {
    const parsed = new URL(url);
    const category = parsed.searchParams.get("category");
    if (category?.trim()) {
      return category.trim();
    }
    const cat = parsed.searchParams.get("cat");
    return cat?.trim() ? cat.trim() : null;
  } catch {
    return null;
  }
}

async function fetchQuestionBankRows(page, urls, catValue) {
  const url = `${urls.questionBankUrl}&cat=${encodeURIComponent(catValue)}&qpage=0&qperpage=1000`;
  await ensureLoggedInAt(page, url, "question bank");

  const rows = await page.evaluate(() =>
    Array.from(
      document.querySelectorAll("input[type='checkbox'][name^='q']"),
    )
      .map((checkbox) => {
        const fieldName = checkbox.getAttribute("name") ?? "";
        if (!/^q\d+$/.test(fieldName)) {
          return null;
        }

        const row = checkbox.closest("tr");
        const rowName =
          row
            ?.querySelector(".qnameidnumbertags a, .qnameidnumbertags, .questionname")
            ?.textContent?.trim() ?? "";

        return {
          fieldName,
          qid: Number(fieldName.slice(1)),
          rowName,
          normalizedName: rowName
            .replace(/\s+/g, " ")
            .replace(/\s+ID number\s+.*$/i, "")
            .trim(),
        };
      })
      .filter((entry) => entry !== null),
  );

  if (rows.length === 0) {
    throw new Error(
      `No question rows found in category '${catValue}'. Check MOODLE_CATEGORY_VALUE.`,
    );
  }

  return rows;
}

function selectQuestionsInModuleOrder(moduleQuestions, bankRows) {
  const byExactName = new Map();

  for (const row of bankRows) {
    const normalized = normalizeQuestionName(row.normalizedName);
    const existing = byExactName.get(normalized) ?? [];
    existing.push(row);
    existing.sort((left, right) => right.qid - left.qid);
    byExactName.set(normalized, existing);
  }

  const usedQids = new Set();
  const selected = [];
  const missing = [];

  for (const moduleQuestion of moduleQuestions) {
    const target = normalizeQuestionName(moduleQuestion.normalizedName);
    let picked = (byExactName.get(target) ?? []).find(
      (row) => !usedQids.has(row.qid),
    );

    if (!picked) {
      picked = bankRows
        .filter((row) => !usedQids.has(row.qid))
        .find((row) => {
          const source = normalizeQuestionName(row.normalizedName);
          return source.includes(target) || target.includes(source);
        });
    }

    if (!picked) {
      missing.push(moduleQuestion.rawName);
      continue;
    }

    usedQids.add(picked.qid);
    selected.push({
      rawName: moduleQuestion.rawName,
      pageNumber: moduleQuestion.pageNumber,
      fieldName: picked.fieldName,
      qid: picked.qid,
      bankName: picked.rowName,
    });
  }

  return { selected, missing };
}

async function clearExistingQuestions(page, urls) {
  console.log("\n=== Clear Existing Questions ===");
  let removed = 0;

  await ensureLoggedInAt(page, urls.editUrl, "edit for clear questions");

  for (let cycle = 0; cycle < 80; cycle += 1) {
    await ensureLoggedInAt(page, urls.editUrl, "refresh before clear questions");
    const beforeCount = await countVisibleQuestionSlots(page);
    if (beforeCount === 0) {
      break;
    }

    let changed = false;
    const restRemoved = await deleteQuestionSlotsViaRest(page, urls).catch(
      () => 0,
    );
    if (restRemoved > 0) {
      removed += restRemoved;
      changed = true;
    }

    if (!changed) {
      const apiResult = await tryApiDeleteQuestionSlots(page);
      if (apiResult.supported && apiResult.removed > 0) {
        await ensureLoggedInAt(page, urls.editUrl, "verify clear after api delete");
        const afterApiDeleteCount = await countVisibleQuestionSlots(page);
        if (afterApiDeleteCount < beforeCount) {
          removed += beforeCount - afterApiDeleteCount;
          changed = true;
        }
      }
    }

    if (!changed) {
      const removeLinks = await extractQuestionRemoveLinks(page);
      if (removeLinks.length > 0) {
        await removeQuestionLinksByRequest(page, urls, removeLinks);
        await ensureLoggedInAt(page, urls.editUrl, "verify clear after request remove");
        const afterRemoveRequestCount = await countVisibleQuestionSlots(page);
        if (afterRemoveRequestCount < beforeCount) {
          removed += beforeCount - afterRemoveRequestCount;
          changed = true;
        }
      }
    }

    if (!changed) {
      const bulkDeleted = await tryBulkDeleteQuestionSlots(page);
      if (bulkDeleted) {
        await ensureLoggedInAt(page, urls.editUrl, "verify clear after bulk delete");
        const afterBulkCount = await countVisibleQuestionSlots(page);
        if (afterBulkCount < beforeCount) {
          removed += beforeCount - afterBulkCount;
          changed = true;
        }
      }
    }

    if (!changed) {
      console.log("No additional slot could be removed via UI actions.");
      break;
    }
  }

  console.log(`Removed question slots: ${removed}`);
  return removed;
}

async function extractContentDeleteIds(page) {
  return page.evaluate(() =>
    Array.from(
      document.querySelectorAll("a[href*='action=delete'][href*='id=']"),
    )
      .map((node) => (node instanceof HTMLAnchorElement ? node.href : ""))
      .map((href) => {
        if (!href) {
          return null;
        }

        try {
          const parsed = new URL(href);
          const id = Number(parsed.searchParams.get("id"));
          return Number.isInteger(id) && id > 0 ? id : null;
        } catch {
          return null;
        }
      })
      .filter((id) => id !== null),
  );
}

async function postDeleteContentPage(page, urls, id, sesskey) {
  const postUrl = `${urls.origin}/mod/moeworksheets/additionalcontentlist.php`;
  const response = await page.request.post(postUrl, {
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    form: {
      cmid: urls.cmid,
      action: "delete",
      id: String(id),
      sesskey,
      _qf__mod_moeworksheets_form_delete_content: "1",
      mform_isexpanded_id_fromheader: "1",
      submitbutton: "1",
    },
  });

  const body = await response.text();
  const redirectedToLogin =
    response.url().includes("lgn.edu.gov.il") ||
    body.includes("id=\"userName\"") ||
    body.includes("idCardForm");

  return {
    ok: response.ok(),
    redirectedToLogin,
  };
}

async function clearExistingContent(page, urls) {
  console.log("\n=== Clear Existing Content Pages ===");
  let removed = 0;

  for (let cycle = 0; cycle < 30; cycle += 1) {
    await ensureLoggedInAt(page, urls.contentListUrl, "content list for clear");
    let deleteIds = await extractContentDeleteIds(page);
    if (deleteIds.length === 0) {
      break;
    }

    let sesskey = await extractSesskey(page);

    for (const id of deleteIds) {
      let result = await postDeleteContentPage(page, urls, id, sesskey);
      if (result.redirectedToLogin) {
        await ensureLoggedInAt(page, urls.contentListUrl, "restore session for delete content");
        sesskey = await extractSesskey(page);
        result = await postDeleteContentPage(page, urls, id, sesskey);
      }

      if (!result.ok) {
        throw new Error(`Delete content failed for id=${id}`);
      }
      removed += 1;
    }

    await ensureLoggedInAt(page, urls.contentListUrl, "verify clear content");
    deleteIds = await extractContentDeleteIds(page);
    if (deleteIds.length > 0) {
      await sleep(250);
    }
  }

  console.log(`Removed content pages: ${removed}`);
  return removed;
}

async function getContentPageSummaries(page, urls) {
  await ensureLoggedInAt(page, urls.contentListUrl, "content list summaries");
  return page.evaluate(() =>
    Array.from(
      document.querySelectorAll(".content a[href*='action=delete'][href*='id=']"),
    )
      .map((deleteLinkNode, index) => {
        const deleteLink = deleteLinkNode instanceof HTMLAnchorElement ? deleteLinkNode : null;
        const contentNode = deleteLink?.closest(".content");
        const editLinkNode = contentNode?.querySelector(
          "a[href*='editcontent.php'][href*='id=']",
        );
        const editLink = editLinkNode instanceof HTMLAnchorElement ? editLinkNode : null;
        const parseId = (urlValue) => {
          try {
            const parsed = new URL(urlValue);
            const value = Number(parsed.searchParams.get("id"));
            return Number.isInteger(value) && value > 0 ? value : null;
          } catch {
            return null;
          }
        };

        return {
          order: index + 1,
          contentId: parseId(deleteLink?.href ?? "") ?? parseId(editLink?.href ?? ""),
          contentName:
            contentNode?.querySelector(".contentname")?.textContent?.replace(/\s+/g, " ").trim() ??
            "",
        };
      })
      .filter((entry) => Number.isInteger(entry.contentId) && entry.contentId > 0),
  );
}

function buildContentConnectionUrl(urls, pageNumber) {
  return `${urls.origin}/mod/moeworksheets/connect.php?cmid=${urls.cmid}&page=${pageNumber}`;
}

async function connectContentPageToWorksheetPage(page, urls, pageNumber, contentId) {
  const connectUrl = buildContentConnectionUrl(urls, pageNumber);
  await ensureLoggedInAt(page, connectUrl, `connect content page ${pageNumber}`);

  const select = page.locator("select[name='contents']").first();
  if ((await select.count()) === 0) {
    throw new Error(`Content select not found for worksheet page ${pageNumber}`);
  }

  await select.selectOption(String(contentId));
  const submitButton = page
    .locator("#id_submitbutton, input[name='submitbutton'], button[type='submit']")
    .first();
  if ((await submitButton.count()) === 0) {
    throw new Error(`Connect submit button not found for worksheet page ${pageNumber}`);
  }

  await submitButton.click({ force: true });
  await page.waitForLoadState("domcontentloaded", { timeout: 120_000 });
  await sleep(700);

  await ensureLoggedInAt(page, connectUrl, `verify content page ${pageNumber}`);
  const selectedValue = await page
    .locator("select[name='contents']")
    .first()
    .inputValue()
    .catch(() => "");
  if (String(selectedValue).trim() !== String(contentId)) {
    throw new Error(
      `Content connection failed for page ${pageNumber}: expected ${contentId}, got ${selectedValue || "0"}`,
    );
  }
}

async function setHtmlEditorContent(page, html) {
  await page.evaluate((value) => {
    const textarea = document.querySelector("#id_html_editor");
    if (textarea instanceof HTMLTextAreaElement) {
      textarea.value = value;
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      textarea.dispatchEvent(new Event("change", { bubbles: true }));
    }

    const tinyEditor = window.tinymce?.get?.("id_html_editor");
    if (tinyEditor) {
      tinyEditor.setContent(value);
      tinyEditor.save();
    }
  }, html);
}

async function createContentPages(page, urls, splitPages) {
  console.log("\n=== Create Content Pages ===");
  const createdPages = [];

  for (const splitPage of splitPages) {
    await ensureLoggedInAt(page, urls.contentListUrl, "content list before create");

    const addUrl = await page.evaluate(() => {
      const addLink = document.querySelector(
        "a[href*='editcontent.php'][href*='action=edit']",
      );
      return addLink instanceof HTMLAnchorElement ? addLink.href : "";
    });

    if (!addUrl) {
      throw new Error("Add content link not found on content list page");
    }

    await ensureLoggedInAt(page, addUrl, "open add content form");
    await page.waitForSelector("#id_additionalcontentname", { timeout: 60_000 });

    await page.locator("#id_additionalcontentname").fill(`Page ${splitPage.pageNumber}`);
    await page.locator("#id_contenttype_0").check().catch(() => null);
    await setHtmlEditorContent(page, splitPage.html);

    const submitButton = page.locator("#id_submitbutton").first();
    await submitButton.click();
    await page.waitForLoadState("domcontentloaded", { timeout: 120_000 });
    await sleep(700);

    const summaries = await getContentPageSummaries(page, urls);
    const createdSummary = summaries
      .filter((entry) => entry.contentName === `Page ${splitPage.pageNumber}`)
      .sort((left, right) => right.contentId - left.contentId)[0];

    if (!createdSummary) {
      throw new Error(
        `Created content page was not found in content list for page ${splitPage.pageNumber}`,
      );
    }

    if (splitPage.pageNumber > 1) {
      await connectContentPageToWorksheetPage(
        page,
        urls,
        splitPage.pageNumber,
        createdSummary.contentId,
      );
    }

    createdPages.push({
      pageNumber: splitPage.pageNumber,
      sourceSlide: splitPage.sourceSlide,
      htmlLength: splitPage.html.length,
      contentId: createdSummary.contentId,
    });
    console.log(
      `Created content page ${splitPage.pageNumber} (slide ${splitPage.sourceSlide})`,
    );
  }

  if (SKIP_CONTENT_VALIDATION) {
    return createdPages;
  }

  const availableAddonPages = await getAvailableAddonPages(page, urls);
  const expectedPages = new Set(
    splitPages
      .map((entry) => entry.pageNumber)
      .filter((pageNumber) => pageNumber > 1),
  );
  const missingPages = Array.from(expectedPages).filter(
    (pageNumber) => !availableAddonPages.includes(pageNumber),
  );
  if (missingPages.length > 0) {
    throw new Error(
      `Content pages were not created/recognized on worksheet edit page. Missing addon pages: ${missingPages.join(", ")}`,
    );
  }

  return createdPages;
}

async function postAddQuestion(page, urls, postUrl, formBody) {
  let lastError = null;

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const response = await page.request.post(postUrl, {
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      form: formBody,
    });
    const body = await response.text();
    const redirectedToLogin =
      response.url().includes("lgn.edu.gov.il") ||
      body.includes("id=\"userName\"") ||
      body.includes("idCardForm");

    if (!redirectedToLogin) {
      return { response, body };
    }

    lastError = new Error("Session expired while adding question");
    console.log(`[retry] add question session expired (${attempt}/3)`);
    await ensureLoggedInAt(page, urls.editUrl, "restore session for add");
    formBody.sesskey = await extractSesskey(page);
    await sleep(500);
  }

  throw lastError ?? new Error("Failed to add question due login redirect");
}

async function addQuestionsToWorksheet(page, urls, selectedQuestions, maxContentPageNumber) {
  console.log("\n=== Add Questions To Worksheet ===");
  await ensureLoggedInAt(page, urls.editUrl, "edit before add questions");
  let sesskey = await extractSesskey(page);

  for (let index = 0; index < selectedQuestions.length; index += 1) {
    const question = selectedQuestions[index];
    const pageNumber = LINK_QUESTIONS_TO_PAGES
      ? question.pageNumber !== null &&
        question.pageNumber !== undefined &&
        question.pageNumber >= 1 &&
        question.pageNumber <= maxContentPageNumber
        ? question.pageNumber
        : 0
      : 0;

    const postUrl = `${urls.editUrl}&addonpage=${pageNumber}`;
    const formBody = {
      sesskey,
      cmid: urls.cmid,
      [question.fieldName]: "1",
      add: "1",
    };

    const { response } = await postAddQuestion(page, urls, postUrl, formBody);
    if (!response.ok()) {
      throw new Error(
        `Add question failed for ${question.fieldName} (HTTP ${response.status()})`,
      );
    }

    console.log(
      `[${index + 1}/${selectedQuestions.length}] Added q${question.qid} to page ${pageNumber}`,
    );

    if ((index + 1) % 5 === 0 && index + 1 < selectedQuestions.length) {
      await ensureLoggedInAt(page, urls.editUrl, "refresh edit while adding");
      sesskey = await extractSesskey(page);
    }
  }

  await ensureLoggedInAt(page, urls.editUrl, "final edit page");
  const slotSummaries = await getWorksheetSlotSummaries(page);

  return {
    slotCount: slotSummaries.length,
    slotSummaries,
  };
}

async function resolveCategoryValue(page, urls, importResultUrl) {
  const fromImport = parseCatValueFromUrl(importResultUrl);
  if (fromImport) {
    return fromImport;
  }

  if (CATEGORY_VALUE) {
    return CATEGORY_VALUE;
  }

  await ensureLoggedInAt(page, urls.questionBankUrl, "resolve category page");
  const fromCurrent = parseCatValueFromUrl(page.url());
  if (fromCurrent) {
    return fromCurrent;
  }

  throw new Error(
    "Could not resolve question category. Set MOODLE_CATEGORY_VALUE explicitly.",
  );
}

async function main() {
  const moduleXmlPath = ensureFile(MODULE_XML_PATH, "MOODLE_MODULE_XML_PATH");
  const splitXmlPath = ensureFile(SPLIT_XML_PATH, "MOODLE_SPLIT_XML_PATH");

  const moduleQuestions = parseModuleXmlQuestions(moduleXmlPath);
  const splitPages = parseSplitXmlPages(splitXmlPath);
  const urls = deriveUrls(EDIT_URL);

  console.log("Parsed input:");
  console.log(`- module questions: ${moduleQuestions.length}`);
  console.log(`- split pages: ${splitPages.length}`);
  console.log(`- target edit URL: ${urls.editUrl}`);

  const browser = await chromium.launch({
    headless: HEADLESS,
    slowMo: HEADLESS ? 0 : 180,
  });

  const existingStorageStatePath =
    resolveOptionalStorageStatePath(STORAGE_STATE_PATH);
  if (existingStorageStatePath) {
    console.log(`Using existing storage state: ${existingStorageStatePath}`);
  }

  const context = await browser.newContext({
    viewport: { width: 1700, height: 980 },
    acceptDownloads: true,
    ...(existingStorageStatePath
      ? { storageState: existingStorageStatePath }
      : {}),
  });
  const page = await context.newPage();

  const summary = {
    editUrl: urls.editUrl,
    cmid: urls.cmid,
    importedCategory: null,
    cleared: {
      questions: 0,
      contentPages: 0,
    },
    counts: {
      moduleQuestions: moduleQuestions.length,
      splitPages: splitPages.length,
      mappedQuestions: 0,
      missingQuestions: 0,
      finalSlotCount: 0,
    },
    missingQuestionNames: [],
    selectedQuestionIds: [],
    createdContentPages: [],
    finalSlotSummaries: [],
  };

  try {
    await ensureLoggedInAt(page, urls.editUrl, "initial edit");

    if (CLEAR_EXISTING) {
      summary.cleared.questions = await clearExistingQuestions(page, urls);
      summary.cleared.contentPages = await clearExistingContent(page, urls);
    }

    const importResultUrl = await importModuleXml(page, urls, moduleXmlPath);
    const categoryValue = await resolveCategoryValue(page, urls, importResultUrl);
    summary.importedCategory = categoryValue;
    console.log(`Using question category value: ${categoryValue}`);

    const bankRows = await fetchQuestionBankRows(page, urls, categoryValue);
    let { selected, missing } = selectQuestionsInModuleOrder(
      moduleQuestions,
      bankRows,
    );

    if (selected.length === 0 && RELAXED_MATCHING) {
      selected = bankRows.map((row) => ({
        rawName: row.rowName,
        pageNumber: null,
        fieldName: row.fieldName,
        qid: row.qid,
        bankName: row.rowName,
      }));
      missing = [];
    }

    if (RELAXED_MATCHING && missing.length > 0) {
      const usedQids = new Set(selected.map((entry) => entry.qid));
      const fallbackRows = bankRows
        .filter((row) => !usedQids.has(row.qid))
        .sort((left, right) => right.qid - left.qid);

      const fillCount = Math.min(missing.length, fallbackRows.length);
      for (let index = 0; index < fillCount; index += 1) {
        const row = fallbackRows[index];
        if (!row) {
          continue;
        }
        selected.push({
          rawName: row.rowName,
          pageNumber: null,
          fieldName: row.fieldName,
          qid: row.qid,
          bankName: row.rowName,
        });
      }
      if (fillCount > 0) {
        missing = missing.slice(fillCount);
      }
    }

    summary.counts.mappedQuestions = selected.length;
    summary.counts.missingQuestions = missing.length;
    summary.missingQuestionNames = [...missing];
    summary.selectedQuestionIds = selected.map((question) => ({
      qid: question.qid,
      fieldName: question.fieldName,
      pageNumber: question.pageNumber,
      moduleName: question.rawName,
      bankName: question.bankName,
    }));

    if (selected.length === 0) {
      throw new Error("No questions were mapped/found in question bank rows.");
    }

    if (missing.length > 0) {
      console.log(`Warning: ${missing.length} questions were not matched in question bank.`);
    }

    summary.createdContentPages = await createContentPages(page, urls, splitPages);
    const maxPageNumber = splitPages.reduce(
      (maxValue, pageEntry) => Math.max(maxValue, pageEntry.pageNumber),
      0,
    );

    const finalWorksheet = await addQuestionsToWorksheet(
      page,
      urls,
      selected,
      maxPageNumber,
    );
    summary.counts.finalSlotCount = finalWorksheet.slotCount;
    summary.finalSlotSummaries = finalWorksheet.slotSummaries;

    if (CLEAR_EXISTING && finalWorksheet.slotCount !== selected.length) {
      throw new Error(
        `Worksheet slot count mismatch after clean import. Expected ${selected.length}, got ${finalWorksheet.slotCount}.`,
      );
    }

    ensureDirectory(ARTIFACT_DIR);
    await page.screenshot({
      path: path.join(ARTIFACT_DIR, "moodle-final-edit-screen.png"),
      fullPage: true,
    });
    writeJsonArtifact("moodle-live-run-summary.json", summary);

    if (STORAGE_STATE_PATH) {
      const resolvedStorageStatePath = path.resolve(STORAGE_STATE_PATH);
      ensureDirectory(path.dirname(resolvedStorageStatePath));
      await context.storageState({ path: resolvedStorageStatePath });
      console.log(`Storage state saved: ${resolvedStorageStatePath}`);
    }

    console.log("\nAutomation completed.");
    console.log(summary);

    if (KEEP_OPEN && !HEADLESS) {
      console.log("KEEP_OPEN enabled. Close browser window manually.");
      await Promise.race([
        page.waitForEvent("close").catch(() => null),
        sleep(CLOSE_TIMEOUT_MS),
      ]);
    }
  } finally {
    await context.close();
    await browser.close();
  }
}

main().catch((error) => {
  console.error("moodle-edit-live-demo failed:");
  console.error(error);
  process.exitCode = 1;
});
