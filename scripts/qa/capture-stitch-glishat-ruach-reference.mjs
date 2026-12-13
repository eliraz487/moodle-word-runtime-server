import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import dotenv from "dotenv";

const COURSE_URL =
  process.env.MOODLE_REFERENCE_COURSE_URL ??
  "https://artzi.lms.education.gov.il/course/view.php?id=16861";

const repoRoot = path.resolve(process.cwd(), "..");
const outputDir = path.resolve(
  repoRoot,
  ".stitch",
  "designs",
  "glishat-ruach-moodle-reference",
);

const storageCandidates = [
  process.env.MOODLE_STORAGE_STATE_PATH,
  path.resolve(
    repoRoot,
    "..",
    "classe-automation",
    "server",
    "output",
    "qa",
    "live",
    "moodle-storage-state.json",
  ),
  path.resolve(process.cwd(), "output", "qa", "live", "moodle-storage-state.json"),
].filter(Boolean);

for (const envPath of [
  path.resolve(process.cwd(), ".env"),
  path.resolve(repoRoot, "..", "classe-automation", "server", ".env"),
]) {
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath, override: false, quiet: true });
  }
}

const MOODLE_USERNAME = String(process.env.MOODLE_USERNAME ?? "").trim();
const MOODLE_PASSWORD = String(process.env.MOODLE_PASSWORD ?? "").trim();

const storageStatePath = storageCandidates.find((candidate) =>
  fs.existsSync(candidate),
);

if (!storageStatePath) {
  throw new Error("No Moodle storage state found.");
}

fs.mkdirSync(outputDir, { recursive: true });

function asAbsoluteUrl(href, baseUrl) {
  try {
    return new URL(href, baseUrl).toString();
  } catch {
    return "";
  }
}

function sanitizeFileName(value) {
  return String(value)
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 90);
}

async function safeScreenshot(page, fileName) {
  const fullPath = path.join(outputDir, fileName);
  await page.screenshot({ path: fullPath, fullPage: true });
  return fullPath;
}

async function isLoginPage(page) {
  const currentUrl = page.url();
  if (currentUrl.includes("lgn.edu.gov.il/nidp/")) {
    return true;
  }
  const hasUsername = (await page.locator("#userName").count()) > 0;
  const hasPassword = (await page.locator("#password").count()) > 0;
  return hasUsername || hasPassword;
}

async function loginIfNeeded(page) {
  if (!(await isLoginPage(page))) {
    return;
  }

  if (!MOODLE_USERNAME || !MOODLE_PASSWORD) {
    throw new Error("Moodle login required but credentials are missing from environment.");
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
  await page.waitForLoadState("domcontentloaded", { timeout: 120_000 });
  await page.waitForTimeout(900);
}

async function gotoLoggedIn(page, url) {
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90_000 });
    await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {});
    await loginIfNeeded(page);
    if (!(await isLoginPage(page))) {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90_000 });
      await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {});
      await loginIfNeeded(page);
      if (!(await isLoginPage(page))) {
        return;
      }
    }
  }

  throw new Error(`Could not reach ${url} as logged-in user.`);
}

async function main() {
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (error) {
    if (!String(error?.message ?? "").includes("Executable doesn't exist")) {
      throw error;
    }
    browser = await chromium.launch({ channel: "chrome", headless: true });
  }
  const context = await browser.newContext({
    storageState: storageStatePath,
    viewport: { width: 1440, height: 1100 },
    locale: "he-IL",
  });
  const page = await context.newPage();

  await gotoLoggedIn(page, COURSE_URL);

  const courseUrlAfter = page.url();
  const courseTitle = await page.title().catch(() => "");
  const courseScreenshot = await safeScreenshot(page, "01-course-16861-full.png");

  const links = await page.evaluate(() => {
    return [...document.querySelectorAll("a[href]")].map((anchor) => ({
      text: (anchor.textContent || "").replace(/\s+/g, " ").trim(),
      href: anchor.getAttribute("href") || "",
      aria: anchor.getAttribute("aria-label") || "",
      title: anchor.getAttribute("title") || "",
    }));
  });

  const worksheetLinks = [];
  const seen = new Set();
  for (const link of links) {
    const absolute = asAbsoluteUrl(link.href, courseUrlAfter);
    if (!absolute.includes("/mod/moeworksheets/")) continue;
    const key = absolute.replace(/#.*$/, "");
    if (seen.has(key)) continue;
    seen.add(key);
    worksheetLinks.push({
      ...link,
      href: absolute,
      cmid: new URL(absolute).searchParams.get("id") ?? "",
    });
  }

  const sampledWorksheets = [];
  const sampleLinks = worksheetLinks.slice(0, 6);

  for (let index = 0; index < sampleLinks.length; index += 1) {
    const worksheet = sampleLinks[index];
    const samplePage = await context.newPage();
    await gotoLoggedIn(samplePage, worksheet.href);

    const viewUrl = samplePage.url();
    const base = sanitizeFileName(`${index + 1}-${worksheet.text || worksheet.cmid || "worksheet"}`);
    const viewScreenshot = await safeScreenshot(samplePage, `worksheet-${base}-view.png`);

    const pageData = await samplePage.evaluate(() => {
      const anchors = [...document.querySelectorAll("a[href]")].map((anchor) => ({
        text: (anchor.textContent || "").replace(/\s+/g, " ").trim(),
        href: anchor.href,
        className: anchor.className || "",
      }));
      const html = document.body?.innerHTML || "";
      return {
        bodyText: (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 2500),
        htmlSample: html.slice(0, 10_000),
        attemptLinks: anchors.filter((anchor) =>
          anchor.href.includes("/mod/moeworksheets/attempt.php") ||
          /תצוגה|ניסיון|מענה|preview|attempt/i.test(anchor.text),
        ),
        connectLinks: anchors.filter((anchor) =>
          anchor.href.includes("/mod/moeworksheets/connect.php"),
        ),
      };
    });

    let attemptScreenshot = "";
    const attemptHref =
      pageData.attemptLinks[0]?.href ||
      pageData.connectLinks[0]?.href ||
      "";
    if (attemptHref) {
      await gotoLoggedIn(samplePage, attemptHref);
      attemptScreenshot = await safeScreenshot(samplePage, `worksheet-${base}-attempt.png`);
    }

    sampledWorksheets.push({
      index: index + 1,
      ...worksheet,
      viewUrl,
      viewScreenshot,
      attemptUrl: attemptHref,
      attemptScreenshot,
      bodyText: pageData.bodyText,
      htmlSample: pageData.htmlSample,
    });
    await samplePage.close();
  }

  const report = {
    capturedAt: new Date().toISOString(),
    courseUrl: COURSE_URL,
    courseUrlAfter,
    courseTitle,
    storageStatePath,
    courseScreenshot,
    worksheetCount: worksheetLinks.length,
    worksheetLinks,
    sampledWorksheets,
  };

  fs.writeFileSync(
    path.join(outputDir, "moodle-reference-report.json"),
    JSON.stringify(report, null, 2),
    "utf8",
  );

  console.log(JSON.stringify({
    outputDir,
    courseUrlAfter,
    worksheetCount: worksheetLinks.length,
    sampled: sampledWorksheets.length,
    courseScreenshot,
  }, null, 2));

  await browser.close();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
