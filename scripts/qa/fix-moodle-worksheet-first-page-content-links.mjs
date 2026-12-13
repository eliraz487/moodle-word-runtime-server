import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { chromium } from "playwright";

const MOODLE_ORIGIN = "https://artzi.lms.education.gov.il";
const OUTPUT_DIR = path.resolve(
  process.env.MOODLE_FIRST_PAGE_LINK_FIX_OUTPUT_DIR
    ?? "output/qa/live/fix-moodle-worksheet-first-page-content-links-2026-05-03",
);
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json",
);
const REQUEST_TIMEOUT_MS = Math.max(
  15_000,
  Number.parseInt(process.env.MOODLE_FIRST_PAGE_LINK_FIX_REQUEST_TIMEOUT_MS ?? "180000", 10)
    || 180_000,
);
const HTTP_LOGIN_HEADLESS =
  String(process.env.MOODLE_HTTP_LOGIN_HEADLESS ?? "true").toLowerCase() === "true";
const MOODLE_USERNAME = String(process.env.MOODLE_USERNAME ?? "").trim();
const MOODLE_PASSWORD = String(process.env.MOODLE_PASSWORD ?? "").trim();
const DRY_RUN =
  String(process.env.MOODLE_FIRST_PAGE_LINK_FIX_DRY_RUN ?? "false").toLowerCase() === "true";

const TARGETS = [
  {
    workTitle: "ישנה בחיק ילדות / יהודה הלוי",
    worksheets: [
      ["1821864", "1.מבוא לשירת ימי הביניים (ישנה בחיק ילדות)"],
      ["1821865", "2. התבגרות (ישנה בחיק ילדות)"],
      ["1821867", "3. קריאה בשיר (ישנה בחיק ילדות)"],
      ["1821869", "4. חמקה לה ילדותי (ישנה בחיק ילדות)"],
      ["1821870", "5. פריחת תרבות הפיוט (ישנה בחיק ילדות)"],
    ],
  },
  {
    workTitle: "זמר נוגה / רחל",
    worksheets: [
      ["1822071", "1.על אודות רחל (זמר נוגה)"],
      ["1822070", "2.נשות העליה השניה (זמר נוגה)"],
      ["1822072", "3.קריאה בשיר חלק ראשון (זמר נוגה)"],
      ["1822076", "4.קריאה בשיר חלק שני (זמר נוגה)"],
      ["1822073", "5. מילים לחן ומה שביניהם (זמר נוגה)"],
      ["1822074", "6.נשים משוררות (זמר נוגה)"],
    ],
  },
  {
    workTitle: "ימים לבנים / לאה גולדברג",
    worksheets: [
      ["1822077", "1. על המשוררת (ימים לבנים)"],
      ["1822080", "2. הצבע הלבן התרבות (ימים לבנים)"],
      ["1822424", "3. קריאת השיר (ימים לבנים)"],
      ["1822107", "4. מרחב לימינלי (ימים לבנים)"],
      ["1822108", "5. צבעים בשירתה של גולדברג (ימים לבנים)"],
    ],
  },
  {
    workTitle: "זמן הנערות חלף / טדרוס אבולעאפיה",
    worksheets: [
      ["1822095", "1. על המשורר טדרוס אבולעפיה (זמן הנערות חלף)"],
      ["1822096", "2. נעורים לעומת בגרות (זמן הנערות חלף)"],
      ["1822097", "3.\"זמן הנערות חלף\" (זמן הנערות חלף)"],
      ["1822098", "4.\"אם מאסרי מבלי קצבה\" (זמן הנערות חלף)"],
      ["1822099", "5.\"ילד מזדקן\" (זמן הנערות חלף)"],
    ],
  },
  {
    workTitle: "להשאיר / שלמה טנאי",
    worksheets: [
      ["1821898", "1. על המשורר (להשאיר)"],
      ["1821899", "2. דבר הסמוי מן העין (להשאיר)"],
      ["1821901", "3. קריאה בשיר (להשאיר)"],
      ["1821903", "4. תכתבו לי בפרטי (להשאיר)"],
      ["1821904", "5. מכאובי הדעת (להשאיר)"],
    ],
  },
  {
    workTitle: "עוד חוזר הניגון / נתן אלתרמן",
    worksheets: [
      ["1822089", "1. לדמותו של אלתרמן (עוד חוזר הניגון)"],
      ["1822090", "2. הניגון (עוד חוזר הניגון)"],
      ["1822091", "3. קריאה צמודה (עוד חוזר הניגון)"],
      ["1822092", "4. ביצועים מולחנים (עוד חוזר הניגון)"],
      ["1822093", "5. חכמה הדרך מן ההולכים בה (עוד חוזר הניגון)"],
    ],
  },
  {
    workTitle: "הילדים / יהודה עמיחי",
    worksheets: [
      ["1822101", "1. על המשורר (הילדים)"],
      ["1822102", "2. על ילדות וילדים (הילדים)"],
      ["1822103", "3. קריאת השיר (הילדים)"],
      ["1822104", "4. הילדים כתקווה (הילדים)"],
      ["1822105", "5. חדר השינה של הילדים (הילדים)"],
    ],
  },
].flatMap((work) =>
  work.worksheets.map(([cmid, worksheetName]) => ({
    cmid,
    worksheetName,
    workTitle: work.workTitle,
    worksheetUrl: `${MOODLE_ORIGIN}/mod/moeworksheets/view.php?id=${cmid}`,
  })),
);

function ensureDirectory(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function writeJson(filePath, payload) {
  ensureDirectory(path.dirname(filePath));
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), "utf8");
}

function writeText(filePath, content) {
  ensureDirectory(path.dirname(filePath));
  fs.writeFileSync(filePath, content, "utf8");
}

function normalizeComparableText(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .replace(/[\u0591-\u05C7]/g, "")
    .replace(/[“”„‟"׳״'`´/\\()[\]{}.,:;!?]/g, " ")
    .replace(/[־–—-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeInlineText(value) {
  return String(value ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function sampleText(value, length = 180) {
  return normalizeInlineText(value).slice(0, length);
}

function tagNameIs(node, expectedTagName) {
  return Boolean(node) && String(node.tagName ?? "").toUpperCase() === expectedTagName;
}

function isFormElement(node) {
  return tagNameIs(node, "FORM");
}

function isInputElement(node) {
  return tagNameIs(node, "INPUT");
}

function isSelectElement(node) {
  return tagNameIs(node, "SELECT");
}

function isTextAreaElement(node) {
  return tagNameIs(node, "TEXTAREA");
}

function isButtonElement(node) {
  return tagNameIs(node, "BUTTON");
}

function isAnchorElement(node) {
  return tagNameIs(node, "A");
}

function getInputValue(node) {
  if (isTextAreaElement(node)) {
    return node.value ?? node.textContent ?? "";
  }

  if (isSelectElement(node)) {
    if ((node.value ?? "").trim()) {
      return node.value;
    }

    const selected = Array.from(node.selectedOptions ?? [])
      .map((option) => option.value)
      .find((value) => value !== undefined);
    return selected ?? "";
  }

  return node.value ?? "";
}

function buildCookieHeaderFromStorageState(storageStatePath, origin) {
  const storageState = JSON.parse(fs.readFileSync(storageStatePath, "utf8"));
  const hostname = new URL(origin).hostname;
  const cookies = Array.isArray(storageState.cookies) ? storageState.cookies : [];
  const matching = cookies.filter((cookie) => {
    const domain = String(cookie.domain ?? "").replace(/^\./, "");
    return hostname === domain || hostname.endsWith(`.${domain}`);
  });

  if (matching.length === 0) {
    throw new Error(`No cookies found for ${hostname} in ${storageStatePath}`);
  }

  return matching.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
}

async function fetchText(url, init = {}) {
  const response = await fetch(url, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${url}: ${body || response.statusText}`);
  }

  return body;
}

function isLoginPageHtml(html) {
  return (
    html.includes('id="userName"') ||
    html.includes("id='userName'") ||
    html.includes("idCardForm") ||
    html.includes("/nidp/saml2/sso") ||
    html.includes("EduCombinedAuthUidPwd")
  );
}

function deriveWorksheetUrls(cmid) {
  return {
    cmid: String(cmid),
    origin: MOODLE_ORIGIN,
    worksheetUrl: `${MOODLE_ORIGIN}/mod/moeworksheets/view.php?id=${cmid}`,
    editUrl: `${MOODLE_ORIGIN}/mod/moeworksheets/edit.php?cmid=${cmid}`,
    contentListUrl: `${MOODLE_ORIGIN}/mod/moeworksheets/additionalcontentlist.php?cmid=${cmid}`,
  };
}

function buildConnectUrl(urls, pageNumber) {
  return `${urls.origin}/mod/moeworksheets/connect.php?cmid=${urls.cmid}&page=${pageNumber}`;
}

function extractFormDefinition(form, pageUrl) {
  const fields = {};
  let submitButton = null;
  const elements = Array.from(form.elements ?? []);

  for (const element of elements) {
    if (!(isInputElement(element) || isTextAreaElement(element) || isSelectElement(element) || isButtonElement(element))) {
      continue;
    }

    const name = element.getAttribute("name")?.trim() ?? "";
    if (!name || element.hasAttribute("disabled")) {
      continue;
    }

    if (isInputElement(element)) {
      const type = (element.getAttribute("type") ?? "text").toLowerCase();
      if ((type === "checkbox" || type === "radio") && !element.checked) {
        continue;
      }

      if (type === "submit" || type === "button" || type === "image" || type === "reset") {
        if (!submitButton) {
          submitButton = {
            name,
            value: element.value || "1",
          };
        }
        continue;
      }
    }

    if (isButtonElement(element)) {
      const type = (element.getAttribute("type") ?? "submit").toLowerCase();
      if (type === "submit") {
        if (!submitButton) {
          submitButton = {
            name,
            value: element.getAttribute("value") ?? element.textContent?.trim() ?? "1",
          };
        }
        continue;
      }
    }

    fields[name] = getInputValue(element);
  }

  return {
    actionUrl: new URL(form.getAttribute("action") || pageUrl, pageUrl).toString(),
    fields,
    submitButton,
  };
}

function appendSubmitButton(fields, submitButton) {
  if (!submitButton?.name) {
    return;
  }
  fields[submitButton.name] = submitButton.value || "1";
}

function findContentConnectForm(doc) {
  const forms = Array.from(doc.querySelectorAll("form"));
  for (const form of forms) {
    if (!isFormElement(form)) {
      continue;
    }

    const marker = form.querySelector("input[name='_qf__mod_moeworksheets_form_connectcontent']");
    const select = form.querySelector("select[name='contents'], select[name='contentid']");
    if (marker && isSelectElement(select)) {
      return form;
    }
  }

  return null;
}

function parseEditPage(html, pageUrl) {
  const dom = new JSDOM(html);
  const doc = dom.window.document;
  const visibleConnectPages = Array.from(
    doc.querySelectorAll("li.page a[href*='connect.php'][href*='page=']"),
  )
    .map((linkNode) => {
      const href = linkNode.getAttribute("href") ?? "";
      if (!href) {
        return null;
      }
      const parsed = new URL(href, pageUrl);
      const pageValue = Number.parseInt(parsed.searchParams.get("page") ?? "", 10);
      return Number.isInteger(pageValue) && pageValue >= 0 ? pageValue : null;
    })
    .filter((value) => Number.isInteger(value));

  const uniquePages = Array.from(new Set(visibleConnectPages)).sort((left, right) => left - right);
  return {
    visibleConnectPages: uniquePages,
    targetPageNumber: uniquePages[0] ?? 1,
  };
}

function parseConnectPage(html, pageUrl) {
  const dom = new JSDOM(html);
  const doc = dom.window.document;
  const form = findContentConnectForm(doc);
  if (!form) {
    throw new Error("Could not locate content connect form");
  }
  const select = form.querySelector("select[name='contents'], select[name='contentid']");
  if (!isSelectElement(select)) {
    throw new Error("Could not locate contents select");
  }

  const extracted = extractFormDefinition(form, pageUrl);
  const options = Array.from(select.options).map((option) => ({
    value: Number.parseInt(option.value || "0", 10) || 0,
    text: normalizeInlineText(option.textContent ?? ""),
  }));
  const selectedValue = Number.parseInt(select.value || "0", 10) || 0;
  const selectedOption = options.find((option) => option.value === selectedValue) ?? null;

  return {
    extracted,
    selectedValue,
    selectedText: selectedOption?.text ?? "",
    options,
  };
}

function extractContentPageSummaries(html, pageUrl) {
  const dom = new JSDOM(html);
  const doc = dom.window.document;
  return Array.from(doc.querySelectorAll(".content a[href*='action=delete'][href*='id=']"))
    .map((deleteLinkNode, index) => {
      const deleteLink = isAnchorElement(deleteLinkNode) ? deleteLinkNode : null;
      if (!deleteLink) {
        return null;
      }
      const contentNode = deleteLink.closest(".content");
      const editLinkNode = contentNode?.querySelector("a[href*='editcontent.php'][href*='id=']");
      const editLink = isAnchorElement(editLinkNode) ? editLinkNode : null;
      const deleteUrl = new URL(deleteLink.href, pageUrl).toString();
      const contentIdMatch = deleteUrl.match(/[?&]id=(\d+)/);
      const contentId = Number.parseInt(contentIdMatch?.[1] ?? "", 10);
      if (!Number.isInteger(contentId) || contentId <= 0) {
        return null;
      }

      return {
        order: index + 1,
        contentId,
        contentName: normalizeInlineText(contentNode?.querySelector(".contentname")?.textContent ?? ""),
        editUrl: editLink ? new URL(editLink.href, pageUrl).toString() : "",
      };
    })
    .filter(Boolean);
}

function extractPageNumber(text) {
  const match = normalizeComparableText(text).match(/\bעמוד\s+(\d+)\b/u);
  return match ? Number.parseInt(match[1], 10) : null;
}

function chooseSafeCandidate(connectState, contentPages) {
  const nonZeroOptions = connectState.options.filter((option) => option.value > 0);
  if (nonZeroOptions.length === 0) {
    return null;
  }

  for (const contentPage of contentPages) {
    const matchingOption = nonZeroOptions.find((option) => option.value === contentPage.contentId);
    if (matchingOption) {
      return {
        ...matchingOption,
        reason:
          contentPage.order === 1
            ? "first_content_list_entry"
            : "earliest_available_content_list_entry",
      };
    }
  }

  if (nonZeroOptions.length === 1) {
    return {
      ...nonZeroOptions[0],
      reason: "single_nonzero_option",
    };
  }

  const explicitPageOne = nonZeroOptions.find((option) => extractPageNumber(option.text) === 1);
  if (explicitPageOne) {
    return {
      ...explicitPageOne,
      reason: "explicit_page_1_option",
    };
  }

  const numberedOptions = nonZeroOptions
    .map((option) => ({
      ...option,
      pageNumber: extractPageNumber(option.text),
    }))
    .filter((option) => Number.isInteger(option.pageNumber) && option.pageNumber > 0);
  if (numberedOptions.length > 0) {
    const minPageNumber = Math.min(...numberedOptions.map((option) => option.pageNumber));
    const matchingMin = numberedOptions.filter((option) => option.pageNumber === minPageNumber);
    if (matchingMin.length === 1) {
      return {
        value: matchingMin[0].value,
        text: matchingMin[0].text,
        reason: "lowest_page_number_option",
      };
    }
  }

  return null;
}

async function fetchEditState(urls, cookieHeader) {
  const html = await fetchText(urls.editUrl, {
    headers: {
      Cookie: cookieHeader,
    },
  });
  if (isLoginPageHtml(html)) {
    throw new Error("Moodle session expired while loading worksheet edit page");
  }

  return {
    html,
    ...parseEditPage(html, urls.editUrl),
  };
}

async function fetchConnectState(urls, cookieHeader, pageNumber) {
  const connectUrl = buildConnectUrl(urls, pageNumber);
  const html = await fetchText(connectUrl, {
    headers: {
      Cookie: cookieHeader,
    },
  });
  if (isLoginPageHtml(html)) {
    throw new Error(`Moodle session expired while loading connect page ${pageNumber}`);
  }

  return {
    html,
    pageNumber,
    connectUrl,
    ...parseConnectPage(html, connectUrl),
  };
}

async function fetchContentListState(urls, cookieHeader) {
  const html = await fetchText(urls.contentListUrl, {
    headers: {
      Cookie: cookieHeader,
    },
  });
  if (isLoginPageHtml(html)) {
    throw new Error("Moodle session expired while loading content list");
  }

  return {
    html,
    contentPages: extractContentPageSummaries(html, urls.contentListUrl),
  };
}

async function applyContentLink(urls, cookieHeader, pageNumber, contentId) {
  const before = await fetchConnectState(urls, cookieHeader, pageNumber);
  const formBody = {
    ...before.extracted.fields,
    contents: String(contentId),
  };
  appendSubmitButton(formBody, before.extracted.submitButton);

  const response = await fetch(before.extracted.actionUrl, {
    method: "POST",
    headers: {
      Cookie: cookieHeader,
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      Origin: urls.origin,
      Referer: before.connectUrl,
    },
    body: new URLSearchParams(formBody).toString(),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const responseBody = await response.text();
  if (!response.ok) {
    throw new Error(`Connect submit failed (HTTP ${response.status})`);
  }
  if (isLoginPageHtml(responseBody)) {
    throw new Error("Moodle session expired while submitting connect form");
  }

  return await fetchConnectState(urls, cookieHeader, pageNumber);
}

async function isBrowserLoginPage(page) {
  if (page.url().includes("lgn.edu.gov.il/nidp/")) {
    return true;
  }

  const hasUsername = (await page.locator("#userName").count()) > 0;
  const hasPassword = (await page.locator("#password").count()) > 0;
  return hasUsername && hasPassword;
}

async function loginInBrowserIfNeeded(page) {
  if (!(await isBrowserLoginPage(page))) {
    return;
  }

  if (!MOODLE_USERNAME || !MOODLE_PASSWORD) {
    throw new Error(
      "Moodle login required but MOODLE_USERNAME / MOODLE_PASSWORD are missing",
    );
  }

  await page.locator("#userName").fill(MOODLE_USERNAME);
  await page.evaluate(() => {
    const passwordInput = document.querySelector("#password");
    if (passwordInput instanceof HTMLInputElement) {
      passwordInput.removeAttribute("readonly");
    }
  });
  await page.locator("#password").fill(MOODLE_PASSWORD);
  await page.locator("button[type='submit']").first().click();
  await page.waitForLoadState("domcontentloaded", { timeout: REQUEST_TIMEOUT_MS });
  await page.waitForTimeout(1200);
}

async function ensureFreshStorageState(targetUrl) {
  const browser = await chromium.launch({ headless: HTTP_LOGIN_HEADLESS });
  try {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      storageState: fs.existsSync(STORAGE_STATE_PATH) ? STORAGE_STATE_PATH : undefined,
    });

    try {
      const page = await context.newPage();
      await page.goto(targetUrl, {
        waitUntil: "domcontentloaded",
        timeout: REQUEST_TIMEOUT_MS,
      });
      await loginInBrowserIfNeeded(page);
      await page.goto(targetUrl, {
        waitUntil: "domcontentloaded",
        timeout: REQUEST_TIMEOUT_MS,
      });
      await loginInBrowserIfNeeded(page);
      if (await isBrowserLoginPage(page)) {
        throw new Error("Could not refresh Moodle storage state; still on login page.");
      }
      ensureDirectory(path.dirname(STORAGE_STATE_PATH));
      await context.storageState({ path: STORAGE_STATE_PATH });
    } finally {
      await context.close().catch(() => {});
    }
  } finally {
    await browser.close().catch(() => {});
  }
}

async function fetchPreviewSample(context, worksheet) {
  const page = await context.newPage();
  try {
    await page.goto(`${worksheet.worksheetUrl}&forceview=1`, {
      waitUntil: "domcontentloaded",
      timeout: REQUEST_TIMEOUT_MS,
    });
    await page.waitForTimeout(1_500);

    let trigger = page.getByText("המשך בצפיה המוקדמת האחרונה", { exact: true });
    if (await trigger.count() === 0) {
      trigger = page.getByText("צפיה־מקדימה חדשה", { exact: true });
    }
    if (await trigger.count() === 0) {
      trigger = page.getByText("צפיה מקדימה חדשה", { exact: true });
    }
    if (await trigger.count() === 0) {
      return {
        cmid: worksheet.cmid,
        worksheetName: worksheet.worksheetName,
        status: "no_preview_trigger",
      };
    }

    await Promise.all([
      page.waitForURL(/\/mod\/moeworksheets\/attempt\.php/u, { timeout: 30_000 }),
      trigger.first().click(),
    ]);
    await page.waitForTimeout(1_000);

    const attemptUrl = new URL(page.url());
    const attemptId = attemptUrl.searchParams.get("attempt") ?? "";
    attemptUrl.searchParams.set("page", "0");

    await page.goto(attemptUrl.toString(), {
      waitUntil: "domcontentloaded",
      timeout: REQUEST_TIMEOUT_MS,
    });
    await page.waitForTimeout(1_000);
    const bodyText = await page.evaluate(() => document.body.innerText.replace(/\s+/g, " ").trim());

    return {
      cmid: worksheet.cmid,
      worksheetName: worksheet.worksheetName,
      status: "ok",
      attemptId,
      previewUrl: attemptUrl.toString(),
      containsNoContentMessage: bodyText.includes("אין תוכן מוצג"),
      snippet: bodyText.slice(0, 900),
    };
  } finally {
    await page.close().catch(() => {});
  }
}

async function main() {
  ensureDirectory(OUTPUT_DIR);
  let cookieHeader = buildCookieHeaderFromStorageState(STORAGE_STATE_PATH, MOODLE_ORIGIN);
  if (TARGETS.length > 0) {
    const probeHtml = await fetchText(TARGETS[0].worksheetUrl, {
      headers: {
        Cookie: cookieHeader,
      },
    });
    if (isLoginPageHtml(probeHtml)) {
      await ensureFreshStorageState(TARGETS[0].worksheetUrl);
      cookieHeader = buildCookieHeaderFromStorageState(STORAGE_STATE_PATH, MOODLE_ORIGIN);
    }
  }
  const report = [];
  const changedWorksheets = [];
  const previewSamples = [];

  for (const worksheet of TARGETS) {
    const urls = deriveWorksheetUrls(worksheet.cmid);
    const entry = {
      ...worksheet,
      editUrl: urls.editUrl,
      contentListUrl: urls.contentListUrl,
      status: "pending",
    };

    try {
      const editState = await fetchEditState(urls, cookieHeader);
      entry.edit = {
        visibleConnectPages: editState.visibleConnectPages,
        targetPageNumber: editState.targetPageNumber,
      };
      entry.connectUrl = buildConnectUrl(urls, editState.targetPageNumber);
      const beforeConnect = await fetchConnectState(
        urls,
        cookieHeader,
        editState.targetPageNumber,
      );
      const contentList = await fetchContentListState(urls, cookieHeader);
      entry.before = {
        pageNumber: beforeConnect.pageNumber,
        selectedValue: beforeConnect.selectedValue,
        selectedText: beforeConnect.selectedText,
        options: beforeConnect.options,
        contentPages: contentList.contentPages,
      };

      if (beforeConnect.selectedValue > 0) {
        entry.status = "skipped_already_assigned";
        report.push(entry);
        continue;
      }

      const candidate = chooseSafeCandidate(beforeConnect, contentList.contentPages);
      entry.candidate = candidate;
      if (!candidate) {
        entry.status = "skipped_no_safe_candidate";
        report.push(entry);
        continue;
      }

      if (DRY_RUN) {
        entry.status = "would_fix";
        report.push(entry);
        continue;
      }

      const afterConnect = await applyContentLink(
        urls,
        cookieHeader,
        beforeConnect.pageNumber,
        candidate.value,
      );
      entry.after = {
        pageNumber: afterConnect.pageNumber,
        selectedValue: afterConnect.selectedValue,
        selectedText: afterConnect.selectedText,
      };
      if (afterConnect.selectedValue !== candidate.value) {
        throw new Error(
          `Verification failed: expected ${candidate.value}, got ${afterConnect.selectedValue}`,
        );
      }

      entry.status = "fixed_target_page_assignment";
      changedWorksheets.push(worksheet);
      writeText(
        path.join(OUTPUT_DIR, `${worksheet.cmid}-connect-page-${afterConnect.pageNumber}-after.html`),
        afterConnect.html,
      );
      report.push(entry);
    } catch (error) {
      entry.status = "failed";
      entry.error = error instanceof Error ? error.message : String(error);
      report.push(entry);
    }
  }

  if (!DRY_RUN && changedWorksheets.length > 0) {
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ storageState: STORAGE_STATE_PATH });
    try {
      const sampledByWork = new Map();
      for (const worksheet of changedWorksheets) {
        if (sampledByWork.has(worksheet.workTitle)) {
          continue;
        }
        const sample = await fetchPreviewSample(context, worksheet);
        sampledByWork.set(worksheet.workTitle, sample);
      }
      previewSamples.push(...sampledByWork.values());
    } finally {
      await context.close().catch(() => {});
      await browser.close().catch(() => {});
    }
  }

  const summary = {
    dryRun: DRY_RUN,
    total: report.length,
    fixed: report.filter((entry) => entry.status === "fixed_target_page_assignment").length,
    wouldFix: report.filter((entry) => entry.status === "would_fix").length,
    skippedAlreadyAssigned: report.filter((entry) => entry.status === "skipped_already_assigned").length,
    skippedNoSafeCandidate: report.filter((entry) => entry.status === "skipped_no_safe_candidate").length,
    failed: report.filter((entry) => entry.status === "failed").length,
    sampledPreviews: previewSamples.length,
  };

  writeJson(path.join(OUTPUT_DIR, "summary.json"), summary);
  writeJson(path.join(OUTPUT_DIR, "report.json"), report);
  writeJson(path.join(OUTPUT_DIR, "preview-samples.json"), previewSamples);

  console.log(JSON.stringify(summary, null, 2));
}

await main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
