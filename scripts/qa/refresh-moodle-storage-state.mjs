import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import dotenv from "dotenv";

dotenv.config({ override: false, quiet: true });

const TARGET_URL =
  String(process.env.MOODLE_AUTH_TARGET_URL ?? "").trim()
  || "https://artzi.lms.education.gov.il/course/view.php?id=16861";
const STORAGE_STATE_PATH = path.resolve(
  String(process.env.MOODLE_STORAGE_STATE_PATH ?? "").trim()
  || "output/qa/live/moodle-storage-state.json",
);
const TIMEOUT_MS = Math.max(
  60_000,
  Number.parseInt(process.env.MOODLE_AUTH_TIMEOUT_MS ?? "600000", 10) || 600_000,
);
const MOODLE_USERNAME = String(process.env.MOODLE_USERNAME ?? "").trim();
const MOODLE_PASSWORD = String(process.env.MOODLE_PASSWORD ?? "").trim();
const HEADLESS =
  String(process.env.MOODLE_AUTH_HEADLESS ?? "false").trim().toLowerCase() === "true";
const LOGIN_WAIT_MS = Math.max(
  10_000,
  Number.parseInt(process.env.MOODLE_AUTH_LOGIN_WAIT_MS ?? "120000", 10) || 120_000,
);
const DEBUG_AUTH =
  String(process.env.MOODLE_AUTH_DEBUG ?? "false").trim().toLowerCase() === "true";
const MANUAL_ONLY =
  String(process.env.MOODLE_AUTH_MANUAL_ONLY ?? "false").trim().toLowerCase() === "true";

function isLoginUrl(url) {
  return /lgn\.edu\.gov\.il\/nidp\/|\/login\//iu.test(String(url ?? ""));
}

async function isAuthenticated(page) {
  if (!page || page.isClosed()) {
    return false;
  }

  const currentUrl = page.url();
  if (isLoginUrl(currentUrl)) {
    return false;
  }

  let currentHostname = "";
  try {
    currentHostname = new URL(currentUrl).hostname;
  } catch {
    return false;
  }
  if (currentHostname !== "artzi.lms.education.gov.il") {
    return false;
  }

  const hasLoginFields =
    (await page.locator("#userName, #password, input[name='username']").count()) > 0;
  if (hasLoginFields) {
    return false;
  }

  const hasMoodlePage =
    (await page.locator("body[id^='page-'], #page-wrapper, [data-region='page-content']").count()) > 0;
  const hasSessionKey =
    (await page.locator("input[name='sesskey'], a[href*='sesskey=']").count()) > 0;
  return hasMoodlePage && hasSessionKey;
}

function wait(delayMs) {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

async function findAuthenticatedPage(context) {
  for (const candidate of context.pages().toReversed()) {
    if (await isAuthenticated(candidate).catch(() => false)) {
      return candidate;
    }
  }
  return null;
}

async function waitForAuthenticatedPage(context, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const authenticatedPage = await findAuthenticatedPage(context);
    if (authenticatedPage) {
      return authenticatedPage;
    }
    await wait(1_000);
  }
  return null;
}

async function loginWithConfiguredCredentials(page, context) {
  if (!MOODLE_USERNAME || !MOODLE_PASSWORD) {
    return null;
  }

  const usernameField = page.locator("#userName");
  const passwordField = page.locator("#password");
  if (isLoginUrl(page.url())) {
    await usernameField.waitFor({ state: "visible", timeout: 30_000 }).catch(() => {});
    await passwordField.waitFor({ state: "attached", timeout: 30_000 }).catch(() => {});
  }
  if (!(await usernameField.count()) || !(await passwordField.count())) {
    return null;
  }

  await usernameField.fill(MOODLE_USERNAME);
  await page.evaluate(() => {
    const field = document.querySelector("#password");
    if (field instanceof HTMLInputElement) {
      field.removeAttribute("readonly");
    }
  });
  await passwordField.fill(MOODLE_PASSWORD);
  const loginButton = page.getByRole("button", { name: /^כניסה$/u });
  await loginButton.waitFor({ state: "visible", timeout: 30_000 });
  await loginButton.last().click();
  const authenticatedPage = await waitForAuthenticatedPage(context, LOGIN_WAIT_MS);
  if (authenticatedPage) {
    await authenticatedPage
      .waitForLoadState("domcontentloaded", { timeout: 30_000 })
      .catch(() => {});
    return authenticatedPage;
  }
  if (DEBUG_AUTH) {
    const debugPage = context.pages().findLast((candidate) => !candidate.isClosed());
    const messages = debugPage
      ? await debugPage
        .locator("[role='alert'], .alert, .error, .feedback, .form-error")
        .allTextContents()
        .catch(() => [])
      : [];
    console.log(
      JSON.stringify(
        {
          authenticated: false,
          messages: messages.map((value) => value.replace(/\s+/gu, " ").trim()).filter(Boolean),
          title: debugPage ? await debugPage.title().catch(() => "") : "",
          url: debugPage?.url() ?? "",
        },
        null,
        2,
      ),
    );
  }
  return null;
}

async function main() {
  fs.mkdirSync(path.dirname(STORAGE_STATE_PATH), { recursive: true });

  const browser = await chromium.launch({ channel: "chrome", headless: HEADLESS });
  try {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      locale: "he-IL",
      storageState: fs.existsSync(STORAGE_STATE_PATH) ? STORAGE_STATE_PATH : undefined,
      viewport: { height: 900, width: 1440 },
    });
    let page = await context.newPage();
    await page.goto(TARGET_URL, { waitUntil: "domcontentloaded", timeout: 120_000 });

    if (!(await isAuthenticated(page)) && !MANUAL_ONLY) {
      page = (await loginWithConfiguredCredentials(page, context)) ?? page;
    }

    let authenticatedPage = await findAuthenticatedPage(context);
    if (!authenticatedPage) {
      if (HEADLESS) {
        throw new Error("Moodle sign-in requires manual interaction; rerun with MOODLE_AUTH_HEADLESS=false.");
      }
      console.log("Moodle login window is open. Complete sign-in in the browser.");
      authenticatedPage = await waitForAuthenticatedPage(context, TIMEOUT_MS);
    }

    if (!authenticatedPage) {
      throw new Error("Moodle sign-in was not completed before the timeout.");
    }

    page = authenticatedPage;
    await page.goto(TARGET_URL, { waitUntil: "domcontentloaded", timeout: 120_000 });
    authenticatedPage = (await findAuthenticatedPage(context)) ?? page;
    if (!(await isAuthenticated(authenticatedPage))) {
      throw new Error("Moodle session could not be verified on the target course.");
    }

    await context.storageState({ path: STORAGE_STATE_PATH });
    console.log(JSON.stringify({ authenticated: true, targetUrl: TARGET_URL }, null, 2));
    await context.close();
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
