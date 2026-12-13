import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { chromium, request } from "playwright";

const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json",
);
const DELETE_CMIDS = String(process.env.MOODLE_DELETE_CMIDS ?? "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);
const OUTPUT_DIR = path.resolve(
  process.env.MOODLE_DELETE_OUTPUT_DIR
    ?? `output/qa/live/delete-moodle-cmids-${new Date().toISOString().slice(0, 10)}`,
);
const REQUEST_TIMEOUT_MS = Math.max(
  30_000,
  Number.parseInt(process.env.MOODLE_BATCH_REQUEST_TIMEOUT_MS ?? "600000", 10) || 600_000,
);
const MOODLE_USERNAME = (process.env.MOODLE_USERNAME ?? "").trim();
const MOODLE_PASSWORD = (process.env.MOODLE_PASSWORD ?? "").trim();
const MOODLE_HEADLESS =
  String(process.env.MOODLE_HTTP_LOGIN_HEADLESS ?? "true").toLowerCase() === "true";
const COURSE_URL =
  process.env.MOODLE_COURSE_URL
  ?? "https://artzi.lms.education.gov.il/course/view.php?id=16789&sectionid=214592";
const SECTION_NUMBER = String(process.env.MOODLE_DELETE_SECTION_NUMBER ?? "20").trim();

function ensureDirectory(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function writeText(filePath, value) {
  ensureDirectory(path.dirname(filePath));
  fs.writeFileSync(filePath, value, "utf8");
}

function writeJson(filePath, value) {
  ensureDirectory(path.dirname(filePath));
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2), "utf8");
}

function isSsoHtml(body) {
  return /name="SAMLResponse"/i.test(body) || /auth\/saml2\/sp\/saml2-acs/i.test(body);
}

async function safeGoto(page, url, label) {
  let lastError = null;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: REQUEST_TIMEOUT_MS });
      return;
    } catch (error) {
      lastError = error;
      console.log(`[retry] ${label} attempt ${attempt}/5 failed`);
      await page.waitForTimeout(1200);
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

async function loginIfNeeded(page) {
  if (!(await isLoginPage(page))) {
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

async function ensureFreshStorageState() {
  let browser;
  try {
    browser = await chromium.launch({ channel: "chrome", headless: MOODLE_HEADLESS });
  } catch {
    browser = await chromium.launch({ headless: MOODLE_HEADLESS });
  }
  try {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      storageState: fs.existsSync(STORAGE_STATE_PATH) ? STORAGE_STATE_PATH : undefined,
    });
    try {
      const page = await context.newPage();
      await safeGoto(page, COURSE_URL, "refresh-storage-state");
      await loginIfNeeded(page);
      await safeGoto(page, COURSE_URL, "refresh-storage-state-final");
      await loginIfNeeded(page);
      const html = await page.content();
      if (isSsoHtml(html) || (await isLoginPage(page))) {
        throw new Error("Could not refresh Moodle storage state; still on SSO/login page.");
      }
      await context.storageState({ path: STORAGE_STATE_PATH });
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
  }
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
  if (isSsoHtml(body)) {
    throw new Error("Moodle storage state is not authenticated; got redirected to SAML login.");
  }
  return {
    body,
    url: response.url(),
  };
}

async function main() {
  ensureDirectory(OUTPUT_DIR);
  if (!DELETE_CMIDS.length) {
    throw new Error("MOODLE_DELETE_CMIDS is required");
  }

  await ensureFreshStorageState();
  const storageState = JSON.parse(fs.readFileSync(STORAGE_STATE_PATH, "utf8"));
  const context = await request.newContext({
    storageState,
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: {
      "Accept-Language": "he-IL,he;q=0.9,en;q=0.8",
    },
  });

  const report = [];
  try {
    for (const cmid of DELETE_CMIDS) {
      const confirmPage = await getHtmlPage(
        context,
        `https://artzi.lms.education.gov.il/course/mod.php?sr=${encodeURIComponent(SECTION_NUMBER)}&delete=${encodeURIComponent(cmid)}`,
        `delete-confirm-${cmid}.html`,
      );
      const confirmFormMatch = confirmPage.body.match(
        /<form method="post" action="https:\/\/artzi\.lms\.education\.gov\.il\/course\/mod\.php"[\s\S]*?<input type="hidden" name="confirm" value="1">[\s\S]*?<input type="hidden" name="delete" value="(\d+)">[\s\S]*?<input type="hidden" name="sesskey" value="([^"]+)">[\s\S]*?<input type="hidden" name="sr" value="(\d+)">/i,
      );
      if (!confirmFormMatch) {
        throw new Error(`Could not parse delete confirmation form for cmid ${cmid}`);
      }
      const [, deleteCmid, deleteSesskey, deleteSr] = confirmFormMatch;
      const response = await context.post("https://artzi.lms.education.gov.il/course/mod.php", {
        failOnStatusCode: false,
        timeout: REQUEST_TIMEOUT_MS,
        form: {
          confirm: "1",
          delete: deleteCmid,
          sesskey: deleteSesskey,
          sr: deleteSr,
        },
      });
      const body = await response.text();
      writeText(path.join(OUTPUT_DIR, `delete-apply-${deleteCmid}.html`), body);
      if (!response.ok()) {
        throw new Error(`Delete failed for cmid ${deleteCmid}: HTTP ${response.status()}`);
      }
      report.push({ cmid: deleteCmid, success: true });
    }
  } finally {
    await context.dispose();
  }

  writeJson(path.join(OUTPUT_DIR, "report.json"), report);
  console.log(JSON.stringify({ deletedCount: report.length, deletedCmids: report.map((entry) => entry.cmid) }, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
