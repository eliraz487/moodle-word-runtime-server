import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { request } from "playwright";

const API_BASE = (process.env.QA_BASE_API ?? "http://127.0.0.1:3001").replace(/\/+$/, "");
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH ?? "output/qa/live/moodle-storage-state.json",
);
const OUTPUT_DIR = path.resolve(
  process.env.SHACHYANIM_GUIDE_LAYOUT_OUTPUT_DIR
    ?? "output/qa/live/fix-shachyanim-teacher-guide-layout-2026-04-28",
);
const GUIDE_ARTIFACT_SPLIT_XML_PATH = path.resolve(
  process.env.SHACHYANIM_GUIDE_ARTIFACT_SPLIT_XML_PATH
    ?? "../output/qa/live/cluster-b-create-2026-04-23/rendered-lessons/השחיינים-אגי-משעול-251304/מדריך-למורה-2175324/split.xml",
);
const GUIDE_PAGE_URL =
  process.env.SHACHYANIM_GUIDE_PAGE_URL
  ?? "https://artzi.lms.education.gov.il/mod/page/view.php?id=1822055";
const LYRICS_PAGE_URL =
  process.env.SHACHYANIM_LYRICS_PAGE_URL
  ?? "https://artzi.lms.education.gov.il/mod/page/view.php?id=1822067";
const USE_GUIDE_AS_LYRICS_SOURCE =
  process.env.SHACHYANIM_USE_GUIDE_AS_LYRICS_SOURCE === "1";

const GUIDE_HEADING_TEXT =
  "\u05de\u05d3\u05e8\u05d9\u05da \u05dc\u05de\u05d5\u05e8\u05d4";
const PROMO_TEXT =
  "\u05dc\u05e8\u05db\u05d9\u05e9\u05d4 \u05e9\u05dc \u05d9\u05e6\u05d9\u05e8\u05d4 \u05d6\u05d5 \u05d5\u05e9\u05dc \u05db\u05dc \u05d4\u05d9\u05e6\u05d9\u05e8\u05d5\u05ea";
const SOURCES_TEXT =
  "\u05e8\u05e9\u05d9\u05de\u05ea \u05de\u05e7\u05d5\u05e8\u05d5\u05ea";
const SOURCES_HEADING_PATTERNS = [
  SOURCES_TEXT,
  `${SOURCES_TEXT}:`,
  "\u05d1\u05d9\u05d1\u05dc\u05d9\u05d5\u05d2\u05e8\u05e4\u05d9\u05d4",
  "\u05de\u05e7\u05d5\u05e8\u05d5\u05ea:",
];
const TOP_BANNER_URL =
  "https://lomdot.education.gov.il/sulamot/tenlamilim/uploads/6533/FILE-20220901-1213HPWR9PYSUJNV.jpg";
const BOOK_ICON = "book.png";
const GUIDE_FULL_TITLE_TEXT =
  process.env.SHACHYANIM_GUIDE_FULL_TITLE_TEXT
  ?? "\u05d4\u05e9\u05d7\u05d9\u05d9\u05e0\u05d9\u05dd / \u05d0\u05d2\u05d9 \u05de\u05e9\u05e2\u05d5\u05dc";
const GUIDE_TITLE_TEXT =
  process.env.SHACHYANIM_GUIDE_TITLE_TEXT
  ?? GUIDE_FULL_TITLE_TEXT.split("/")[0].trim();

function ensureDirectory(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function writeText(filePath, value) {
  ensureDirectory(path.dirname(filePath));
  fs.writeFileSync(filePath, value, "utf8");
}

function writeJson(filePath, payload) {
  writeText(filePath, JSON.stringify(payload, null, 2));
}

function normalizeWhitespace(value) {
  return String(value ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function countOccurrences(haystack, needle) {
  if (!needle) {
    return 0;
  }

  let index = -1;
  let count = 0;
  while ((index = haystack.indexOf(needle, index + 1)) !== -1) {
    count += 1;
  }
  return count;
}

function htmlToText(html) {
  const dom = new JSDOM(`<body>${html}</body>`);
  return normalizeWhitespace(dom.window.document.body.textContent ?? "");
}

function extractTextSnippetFromHtml(html, { maxLength = 80 } = {}) {
  const text = htmlToText(html);
  if (!text) {
    return "";
  }
  return text.slice(0, maxLength).trim();
}

function extractGuideBodySnippet(html, { maxLength = 80 } = {}) {
  const text = htmlToText(html);
  const anchors = [
    "\u05e2\u05dc \u05d4\u05de\u05e9\u05d5\u05e8\u05e8",
    "\u05e2\u05dc \u05d4\u05de\u05e9\u05d5\u05e8\u05e8\u05ea",
    "\u05e2\u05dc \u05d4\u05e1\u05d5\u05e4\u05e8",
    "\u05e2\u05dc \u05d4\u05d9\u05d5\u05e6\u05e8",
    "\u05e7\u05e8\u05d9\u05d0\u05d4 \u05d5\u05e2\u05d9\u05d5\u05df",
  ];

  for (const anchor of anchors) {
    const index = text.indexOf(anchor);
    if (index !== -1) {
      return text.slice(index, index + maxLength).trim();
    }
  }

  return text.slice(0, maxLength).trim();
}

function deriveEditUrl(pageUrl) {
  const parsed = new URL(pageUrl);
  const pageId = parsed.searchParams.get("id")?.trim();
  if (!pageId) {
    throw new Error(`Missing id query parameter in page URL: ${pageUrl}`);
  }
  return `${parsed.origin}/course/modedit.php?update=${pageId}&return=1`;
}

async function fetchSettingsPageHtml(http, pageUrl) {
  const settingsUrl = deriveEditUrl(pageUrl);
  const response = await http.get(settingsUrl, {
    failOnStatusCode: false,
    timeout: 120_000,
  });

  if (!response.ok()) {
    throw new Error(`Failed to load settings page (${response.status()}): ${settingsUrl}`);
  }

  const html = await response.text();
  if (html.includes('id="userName"') && html.includes('id="password"')) {
    throw new Error(`Moodle storage state is no longer authenticated for: ${settingsUrl}`);
  }

  return { html, settingsUrl };
}

function extractPageForm(html) {
  const dom = new JSDOM(html);
  const document = dom.window.document;
  const nameInput = document.querySelector('input[name="name"]');
  const contentTextarea = document.querySelector('textarea[name="page[text]"]');

  const pageName = normalizeWhitespace(nameInput?.getAttribute("value") ?? "");
  if (!pageName) {
    throw new Error("Could not extract Moodle page name from settings form");
  }
  if (!(contentTextarea instanceof dom.window.HTMLTextAreaElement)) {
    throw new Error("Could not extract Moodle page content textarea from settings form");
  }

  return {
    pageName,
    pageContentHtml: contentTextarea.value,
  };
}

function hasSourcesHeading(text) {
  return SOURCES_HEADING_PATTERNS.some((pattern) => text.includes(pattern));
}

function isHeadingOnly(text) {
  const normalized = normalizeWhitespace(text).replace(/\s*:\s*$/, "");
  return SOURCES_HEADING_PATTERNS
    .map((pattern) => normalizeWhitespace(pattern).replace(/\s*:\s*$/, ""))
    .includes(normalized);
}

function extractSourceEntriesFromRawBlockHtml(rawBlockHtml) {
  const dom = new JSDOM(`<body>${rawBlockHtml}</body>`);
  const document = dom.window.document;

  const entries = Array.from(document.querySelectorAll("li, p, div"))
    .filter((element) =>
      !Array.from(element.children).some((child) =>
        ["LI", "P", "DIV"].includes(child.tagName),
      ),
    )
    .map((element) => ({
      html: (element.innerHTML ?? "").trim(),
      text: normalizeWhitespace(element.textContent ?? ""),
    }))
    .filter(({ html, text }) =>
      html
      && text
      && !isHeadingOnly(text)
      && !text.startsWith("(אייר")
      && text !== SOURCES_TEXT,
    );

  const dedupedEntries = [];
  const seen = new Set();
  for (const entry of entries) {
    if (seen.has(entry.text)) {
      continue;
    }
    seen.add(entry.text);
    dedupedEntries.push(entry.html);
  }

  return dedupedEntries;
}

function buildAccordionHtmlFromEntries(entries) {
  if (!entries.length) {
    throw new Error("Could not extract source entries to build accordion");
  }

  const itemsHtml = entries
    .map((entryHtml, index) => {
      const isLast = index === entries.length - 1;
      const extraStyle = isLast
        ? "margin-bottom: 0; padding-bottom: 0;"
        : "margin-bottom: 12px; border-bottom: 1px solid #f0f0f0; padding-bottom: 8px;";
      return `          <li\n            style="${extraStyle}">\n            ${entryHtml}</li>`;
    })
    .join("\n");

  return [
    '<section class="rendered-widget">',
    "  <div>&nbsp;</div>",
    "</section>",
    '<section class="rendered-widget">',
    '  <div class="moodle-accordion-container"',
    '    style="direction: rtl; font-family: \'Assistant\', Arial, sans-serif; font-size: 18px; max-width: 800px; margin: 20px 0;">',
    "    <details",
    '      style="border: 2px solid #007bff; border-radius: 10px; overflow: hidden; background-color: #ffffff; box-shadow: 0 2px 5px rgba(0,0,0,0.1);">',
    "      <summary",
    '        style="background-color: #007bff; color: #ffffff; padding: 15px; font-weight: bold; cursor: pointer; list-style: none; outline: none; display: flex; align-items: center; justify-content: space-between;">',
    '        <span style="display: flex; align-items: center;"> <span',
    '            style="margin-left: 10px; font-size: 22px;">📚</span> רשימת מקורות',
    '          (לחצו לפתיחה) </span> <span',
    '          style="font-size: 14px; opacity: 0.8;">▼</span></summary>',
    "      <div",
    '        style="padding: 20px; border-top: 1px solid #dee2e6; line-height: 1.8; color: #333333;">',
    '        <ul style="list-style-type: none; padding: 0; margin: 0;">',
    itemsHtml,
    "        </ul>",
    "      </div>",
    "    </details>",
    "  </div>",
    "</section>",
  ].join("\n");
}

function extractSourceEntriesFromLyricsHtml(lyricsHtml) {
  const dom = new JSDOM(`<body>${lyricsHtml}</body>`);
  const document = dom.window.document;
  const entries = Array.from(document.querySelectorAll("p, div"))
    .filter((element) =>
      !Array.from(element.children).some((child) =>
        ["P", "DIV"].includes(child.tagName),
      ),
    )
    .map((element) => ({
      html: (element.innerHTML ?? "").trim(),
      text: normalizeWhitespace(element.textContent ?? ""),
    }))
    .filter(({ html, text }) =>
      html
      && text
      && text.startsWith("מתוך:")
      && !text.includes(GUIDE_FULL_TITLE_TEXT),
    );

  const dedupedEntries = [];
  const seen = new Set();
  for (const entry of entries) {
    if (seen.has(entry.text)) {
      continue;
    }
    seen.add(entry.text);
    dedupedEntries.push(entry.html);
  }

  return dedupedEntries;
}

function extractSourcesAccordionHtml(currentHtml, lyricsHtml) {
  const accordionStart = currentHtml.indexOf('<section class="rendered-widget">');
  if (accordionStart !== -1) {
    const accordionHtml = currentHtml.slice(accordionStart).trim();
    if (accordionHtml.includes("moodle-accordion-container")) {
      return accordionHtml;
    }
  }

  const dom = new JSDOM(`<body>${currentHtml}</body>`);
  const document = dom.window.document;
  const candidates = Array.from(document.querySelectorAll("div, section"))
    .map((element) => ({
      html: element.outerHTML ?? "",
      text: normalizeWhitespace(element.textContent ?? ""),
    }))
    .filter(({ html, text }) =>
      html
      && text
      && hasSourcesHeading(text)
      && !html.includes(TOP_BANNER_URL)
      && !html.includes(BOOK_ICON)
      && !html.includes("<audio"),
    )
    .map(({ html, text }) => ({
      html,
      text,
      entries: extractSourceEntriesFromRawBlockHtml(html),
    }))
    .filter(({ entries }) => entries.length > 0)
    .sort((left, right) =>
      right.entries.length - left.entries.length || left.html.length - right.html.length,
    );

  if (!candidates.length) {
    const lyricsEntries = extractSourceEntriesFromLyricsHtml(lyricsHtml);
    if (lyricsEntries.length) {
      return buildAccordionHtmlFromEntries(lyricsEntries);
    }

    throw new Error("Could not locate sources block in teacher guide HTML");
  }

  return buildAccordionHtmlFromEntries(candidates[0].entries);
}

function extractLyricsHtmlFromCurrentGuide(currentHtml) {
  const dom = new JSDOM(`<body>${currentHtml}</body>`);
  const document = dom.window.document;
  const lyricsElement = Array.from(document.querySelectorAll('div[dir="rtl"], div'))
    .find((element) => {
      const html = element.outerHTML ?? "";
      return html.includes("<audio") || html.includes(BOOK_ICON);
    });

  if (!lyricsElement) {
    throw new Error("Could not extract lyrics block from current teacher guide HTML");
  }

  return lyricsElement.outerHTML.trim();
}

function extractGuideBodyFromArtifactSplitXml() {
  if (!fs.existsSync(GUIDE_ARTIFACT_SPLIT_XML_PATH)) {
    throw new Error(`Missing guide artifact split.xml: ${GUIDE_ARTIFACT_SPLIT_XML_PATH}`);
  }

  const xml = fs.readFileSync(GUIDE_ARTIFACT_SPLIT_XML_PATH, "utf8");
  const dom = new JSDOM(xml, { contentType: "text/xml" });
  const document = dom.window.document;
  const guideBodyCandidate = Array.from(document.querySelectorAll("splitScreenModule > page > item > html"))
    .map((node) => (node.textContent ?? "").trim())
    .map((html) => ({
      html,
      text: htmlToText(html),
    }))
    .filter(({ html, text }) =>
      text.length >= 40
      && !html.includes(GUIDE_HEADING_TEXT)
      && !html.includes(TOP_BANNER_URL)
      && !html.includes("<audio")
      && !html.includes(BOOK_ICON)
      && !text.includes(SOURCES_TEXT)
      && !text.includes("רשימת מקורות:")
      && !text.includes("ביבליוגרפיה")
    )
    .sort((left, right) => right.text.length - left.text.length)[0];

  if (!guideBodyCandidate) {
    throw new Error("Could not locate a teacher-guide body block in guide artifact split.xml");
  }

  const guideBodyHtml = guideBodyCandidate.html;
  const guideBodyText = guideBodyCandidate.text;

  if (guideBodyHtml.includes(GUIDE_HEADING_TEXT)) {
    throw new Error("Guide body extraction still contains the teacher-guide heading");
  }
  if (guideBodyText.length < 40) {
    throw new Error("Guide artifact extraction produced an unexpectedly short guide body");
  }

  return guideBodyHtml;
}

function extractIntroHtmlFromArtifactSplitXml() {
  return [
    '<div style="font-size: 20px; color: #374151; margin: 0; line-height: 1.7; font-weight: 400;">',
    '<div style="animation: fadeIn 3s 1;">',
    `<div style="text-align: right;"><img class="aligncenter img-fluid" style="padding: 7px 7px 0px 7px;" src="${TOP_BANNER_URL}" width="1200" height="100"></div>`,
    '<div style="text-align: right;">&nbsp;</div>',
    `<div style="text-align: center;"><span style="font-size: 24pt; color: #c14242;"><strong>${GUIDE_FULL_TITLE_TEXT}</strong></span></div>`,
    '<div style="text-align: center;">&nbsp;</div>',
    '<div style="text-align: center;"><span style="font-size: 12pt;"><span style="font-weight: 400;">לרכישה של יצירה זו ושל כל היצירות בתוכנית הלימודים, ניתן לפנות ל</span><a href="https://www.lionbooks.co.il/"><span style="font-weight: 400;">הוצאת ליון-בוקס</span></a></span></div>',
    "</div>",
    "</div>",
  ].join("");
}

function buildUpdatedGuideHtml({ introHtml, lyricsHtml, guideBodyHtml, accordionHtml }) {
  return [introHtml.trim(), lyricsHtml.trim(), guideBodyHtml.trim(), accordionHtml.trim()].join(
    "\n\n",
  );
}

async function updateGuidePage(pageName, pageContentHtml) {
  const response = await fetch(`${API_BASE}/render/moodle-page-content`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      pageUrl: GUIDE_PAGE_URL,
      pageName,
      pageContentHtml,
    }),
  });

  const payload = await response.json().catch(async () => ({ raw: await response.text() }));
  if (!response.ok) {
    throw new Error(
      `Local API update failed (${response.status}): ${JSON.stringify(payload, null, 2)}`,
    );
  }

  return payload;
}

function buildVerification(updatedHtml, { lyricsHtml, guideBodyHtml }) {
  const updatedText = htmlToText(updatedHtml);
  const lyricsSnippet = extractTextSnippetFromHtml(lyricsHtml);
  const guideBodySnippet = extractGuideBodySnippet(guideBodyHtml);
  const titleSnippet = normalizeWhitespace(GUIDE_TITLE_TEXT);
  const promoIndex = updatedText.indexOf(PROMO_TEXT);
  const titleIndex = updatedText.indexOf(titleSnippet);
  const lyricsIndex = updatedText.indexOf(lyricsSnippet);
  const guideBodyIndex = updatedText.indexOf(guideBodySnippet);
  const sourcesIndex = updatedText.indexOf(SOURCES_TEXT);

  const verification = {
    promoPresent: promoIndex !== -1,
    titlePresent: titleIndex !== -1,
    lyricsPresent: lyricsIndex !== -1,
    guideHeadingRemoved: !updatedHtml.includes(GUIDE_HEADING_TEXT),
    guideBodyPresent: guideBodyIndex !== -1,
    sourcesPresent: sourcesIndex !== -1,
    topBannerPresent: updatedHtml.includes(TOP_BANNER_URL),
    bookIconCount: countOccurrences(updatedHtml, BOOK_ICON),
    accordionCount: countOccurrences(updatedHtml, "moodle-accordion-container"),
    guideHeadingCount: countOccurrences(updatedHtml, GUIDE_HEADING_TEXT),
    orderOk:
      lyricsIndex !== -1
      && guideBodyIndex !== -1
      && sourcesIndex !== -1
      && lyricsIndex < guideBodyIndex
      && guideBodyIndex < sourcesIndex,
    expectedLyricsSnippet: lyricsSnippet,
    expectedGuideBodySnippet: guideBodySnippet,
  };

  verification.ok =
    verification.promoPresent
    && verification.titlePresent
    && verification.lyricsPresent
    && verification.guideHeadingRemoved
    && verification.guideBodyPresent
    && verification.sourcesPresent
    && verification.topBannerPresent
    && verification.bookIconCount === 1
    && verification.accordionCount === 1
    && verification.guideHeadingCount === 0
    && verification.orderOk;

  return verification;
}

async function main() {
  ensureDirectory(OUTPUT_DIR);

  if (!fs.existsSync(STORAGE_STATE_PATH)) {
    throw new Error(`Missing Moodle storage state: ${STORAGE_STATE_PATH}`);
  }

  const http = await request.newContext({
    ignoreHTTPSErrors: true,
    storageState: STORAGE_STATE_PATH,
  });

  try {
    const guideSettings = await fetchSettingsPageHtml(http, GUIDE_PAGE_URL);
    const guideForm = extractPageForm(guideSettings.html);
    writeText(path.join(OUTPUT_DIR, "before-guide-content.html"), guideForm.pageContentHtml);

    let lyricsHtml;
    let lyricsPageUrlForReport = LYRICS_PAGE_URL;

    if (USE_GUIDE_AS_LYRICS_SOURCE) {
      lyricsHtml = extractLyricsHtmlFromCurrentGuide(guideForm.pageContentHtml);
      lyricsPageUrlForReport = null;
    } else {
      const lyricsSettings = await fetchSettingsPageHtml(http, LYRICS_PAGE_URL);
      const lyricsForm = extractPageForm(lyricsSettings.html);
      lyricsHtml = lyricsForm.pageContentHtml;
    }

    writeText(path.join(OUTPUT_DIR, "lyrics-content.html"), lyricsHtml);

    const introHtml = extractIntroHtmlFromArtifactSplitXml();
    const guideBodyHtml = extractGuideBodyFromArtifactSplitXml();
    const accordionHtml = extractSourcesAccordionHtml(guideForm.pageContentHtml, lyricsHtml);
    writeText(path.join(OUTPUT_DIR, "extracted-guide-intro.html"), introHtml);
    writeText(path.join(OUTPUT_DIR, "extracted-guide-body.html"), guideBodyHtml);
    writeText(path.join(OUTPUT_DIR, "extracted-accordion.html"), accordionHtml);

    const updatedGuideHtml = buildUpdatedGuideHtml({
      introHtml,
      lyricsHtml,
      guideBodyHtml,
      accordionHtml,
    });
    writeText(path.join(OUTPUT_DIR, "updated-guide-content.html"), updatedGuideHtml);

    const updateResponse = await updateGuidePage(guideForm.pageName, updatedGuideHtml);

    const afterSettings = await fetchSettingsPageHtml(http, GUIDE_PAGE_URL);
    const afterForm = extractPageForm(afterSettings.html);
    writeText(path.join(OUTPUT_DIR, "after-guide-content.html"), afterForm.pageContentHtml);

    const verification = buildVerification(afterForm.pageContentHtml, {
      lyricsHtml,
      guideBodyHtml,
    });
    const report = {
      apiBase: API_BASE,
      guidePageUrl: GUIDE_PAGE_URL,
      lyricsPageUrl: lyricsPageUrlForReport,
      lyricsSource: USE_GUIDE_AS_LYRICS_SOURCE ? "current-guide" : "lyrics-page",
      outputDir: OUTPUT_DIR,
      updateResponse,
      verification,
    };
    writeJson(path.join(OUTPUT_DIR, "report.json"), report);

    if (!verification.ok) {
      throw new Error(`Verification failed: ${JSON.stringify(verification, null, 2)}`);
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          reportPath: path.join(OUTPUT_DIR, "report.json"),
        },
        null,
        2,
      ),
    );
  } finally {
    await http.dispose();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
