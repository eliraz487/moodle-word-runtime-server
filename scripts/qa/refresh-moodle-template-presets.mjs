import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const API_BASE_URL = String(process.env.QA_BASE_API ?? "http://127.0.0.1:3001")
  .trim()
  .replace(/\/+$/u, "");
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH
    ?? "../word-automation/server/output/qa/live/moodle-storage-state.json",
);
const OUTPUT_PATH = path.resolve(
  "src/render/moodle-template-presets.json",
);

const SOURCES = {
  shared: {
    book: "https://artzi.lms.education.gov.il/mod/book/view.php?id=1843396",
    choice: "https://artzi.lms.education.gov.il/mod/choice/view.php?id=1823009",
    forum: "https://artzi.lms.education.gov.il/mod/forum/view.php?id=1823114",
    stickynotes: "https://artzi.lms.education.gov.il/mod/stickynotes/view.php?id=1839199",
    wordcloud: "https://artzi.lms.education.gov.il/mod/wordcloud/view.php?id=1822888",
  },
  profiles: {
    literature: {
      worksheet: "https://artzi.lms.education.gov.il/mod/moeworksheets/view.php?id=1838966",
    },
    hemed: {
      worksheet: "https://artzi.lms.education.gov.il/mod/moeworksheets/view.php?id=1822865",
    },
    bible: {
      worksheet: "https://artzi.lms.education.gov.il/mod/moeworksheets/view.php?id=1839934",
    },
    toshba: {
      worksheet: "https://artzi.lms.education.gov.il/mod/moeworksheets/view.php?id=1839890",
    },
  },
};

function buildCookieHeader(storageState) {
  return storageState.cookies
    .filter((cookie) => cookie.domain.includes("artzi.lms.education.gov.il"))
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
}

async function inspect(moduleKind, moduleUrl, cookieHeader) {
  const response = await fetch(
    `${API_BASE_URL}/template-settings/literature/moodle-template/${moduleKind}/inspect`,
    {
      body: JSON.stringify({ cookieHeader, moduleUrl }),
      headers: { "content-type": "application/json" },
      method: "POST",
    },
  );
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(
      `Could not inspect ${moduleKind} template: ${payload?.message ?? response.statusText}`,
    );
  }
  return payload;
}

const storageState = JSON.parse(await readFile(STORAGE_STATE_PATH, "utf8"));
const cookieHeader = buildCookieHeader(storageState);
if (!cookieHeader) {
  throw new Error("No Moodle cookies were found in the configured storage state.");
}

const shared = {};
for (const [moduleKind, moduleUrl] of Object.entries(SOURCES.shared)) {
  shared[moduleKind] = await inspect(moduleKind, moduleUrl, cookieHeader);
}

const profiles = {};
for (const [profile, sources] of Object.entries(SOURCES.profiles)) {
  profiles[profile] = {};
  for (const [moduleKind, moduleUrl] of Object.entries(sources)) {
    profiles[profile][moduleKind] = await inspect(moduleKind, moduleUrl, cookieHeader);
  }
}

await writeFile(
  OUTPUT_PATH,
  `${JSON.stringify({ profiles, shared, version: 1 }, null, 2)}\n`,
  "utf8",
);

console.log(
  `Refreshed Moodle template presets: ${Object.keys(profiles).length} profiles, ${Object.keys(shared).length} shared modules.`,
);
