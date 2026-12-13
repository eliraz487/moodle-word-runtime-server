import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";

const API_BASE = (
  process.env.CLASSE_API_BASE_URL ?? "https://www.classe.world/api"
).replace(/\/+$/u, "");
const AUTH_BASE = (
  process.env.CLASSE_AUTH_BASE_URL ?? API_BASE.replace(/\/api$/iu, "")
).replace(/\/+$/u, "");
const INPUT_PATH = path.resolve(
  process.env.HEMED_CLASSE_PROMPT_INPUT
    ?? "output/qa/live/hemed-course-corrections-2026-08-19/question-edit-prompt-audit-all/likely-lost.json",
);
const OUTPUT_DIR = path.resolve(
  process.env.HEMED_CLASSE_PROMPT_OUTPUT
    ?? "output/qa/live/hemed-course-corrections-2026-08-19/question-classe-source-audit",
);

const STOP_WORDS = new Set([
  "את", "של", "על", "אל", "עם", "או", "גם", "אם", "כי", "מה", "מי", "זה", "זו", "זאת",
  "הוא", "היא", "הם", "הן", "בו", "בה", "בין", "כל", "לא", "כן", "לפי", "מתוך", "כיצד",
]);

if (!fs.existsSync(INPUT_PATH)) {
  throw new Error(`Missing prompt input: ${INPUT_PATH}`);
}
if (!process.env.CLASSE_USERNAME || !process.env.CLASSE_PASSWORD) {
  throw new Error("Classe credentials are missing from the process environment");
}
fs.mkdirSync(OUTPUT_DIR, { recursive: true });

function cleanText(value) {
  return String(value ?? "")
    .replace(/\u00a0/gu, " ")
    .replace(/[\u200e\u200f]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function htmlText(value) {
  const dom = new JSDOM(`<body>${String(value ?? "")}</body>`);
  try {
    for (const node of dom.window.document.querySelectorAll("style, script")) node.remove();
    for (const br of dom.window.document.querySelectorAll("br")) br.replaceWith(" ");
    return cleanText(dom.window.document.body.textContent);
  } finally {
    dom.window.close();
  }
}

function comparable(value) {
  return cleanText(value)
    .replace(/^(?:מדרש|סיפור קצר|שירה מודרנית|שירת ימי הביניים|ביאליק|עגנון|מחזה|ספר קריאה)\s*:\s*/u, "")
    .replace(/["“”׳'״.,:;!?()[\]{}\-–—*/]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function tokens(value) {
  return comparable(value)
    .split(/\s+/u)
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

function tokenScore(left, right) {
  const leftTokens = [...new Set(tokens(left))];
  const rightTokens = new Set(tokens(right));
  if (leftTokens.length === 0 || rightTokens.size === 0) return 0;
  const overlap = leftTokens.filter((token) => rightTokens.has(token)).length;
  return overlap / Math.min(leftTokens.length, rightTokens.size);
}

function sourceFieldEntries(task) {
  const data = task && typeof task.data === "object" && task.data !== null ? task.data : {};
  const fields = ["text", "title", "question", "instructions", "html", "markerText"];
  return fields
    .map((field) => ({
      field,
      html: typeof data[field] === "string" ? data[field] : "",
    }))
    .filter((entry) => entry.html)
    .map((entry) => ({ ...entry, text: htmlText(entry.html) }))
    .filter((entry) => entry.text);
}

function taskCandidates(lesson, candidate) {
  const slides = Array.isArray(lesson?.slides) ? [...lesson.slides] : [];
  slides.sort((left, right) =>
    Number(left.fullindex ?? left.index ?? 0) - Number(right.fullindex ?? right.index ?? 0)
      || Number(left.id ?? 0) - Number(right.id ?? 0));
  const entries = [];
  slides.forEach((slide, slideIndex) => {
    const tasks = Array.isArray(slide.tasks) ? [...slide.tasks] : [];
    tasks.sort((left, right) => Number(left.index ?? 0) - Number(right.index ?? 0));
    tasks.forEach((task, taskIndex) => {
      for (const field of sourceFieldEntries(task)) {
        const nameScore = tokenScore(candidate.namePrompt, field.text);
        const currentScore = tokenScore(candidate.fullQuestionText, field.text);
        entries.push({
          currentScore,
          field: field.field,
          html: field.html,
          nameScore,
          score: Math.max(nameScore, currentScore * 0.8),
          slideId: slide.id,
          slideIndex: slideIndex + 1,
          sourceText: field.text,
          taskId: task.id,
          taskIndex: taskIndex + 1,
          widgetType: cleanText(task.widget?.jstype ?? task.data?.type),
        });
      }
    });
  });
  return entries.sort((left, right) => right.score - left.score).slice(0, 6);
}

function lessonNumber(activityName) {
  const parsed = Number.parseInt(cleanText(activityName).match(/^\d+/u)?.[0] ?? "", 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function bestUnitMatch(candidateUnit, libraryUnits) {
  return libraryUnits
    .map((unit) => ({ ...unit, score: tokenScore(candidateUnit, unit.nameunit) }))
    .sort((left, right) => right.score - left.score)[0] ?? null;
}

async function login() {
  const response = await fetch(`${AUTH_BASE}/auth/dj-rest-auth/login/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: process.env.CLASSE_USERNAME,
      password: process.env.CLASSE_PASSWORD,
    }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Classe login failed (${response.status})`);
  const token = cleanText(body.access_token ?? body.token);
  if (!token) throw new Error("Classe login returned no token");
  return token;
}

async function fetchJson(token, endpoint) {
  const response = await fetch(`${API_BASE}${endpoint}`, {
    headers: { Authorization: `JWT ${token}` },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Classe request failed (${response.status}) for ${endpoint}`);
  return body;
}

function listResults(payload) {
  if (Array.isArray(payload)) return payload;
  return Array.isArray(payload?.results) ? payload.results : [];
}

function writeJson(name, value) {
  fs.writeFileSync(
    path.join(OUTPUT_DIR, name),
    `${JSON.stringify(value, null, 2)}\n`,
    "utf8",
  );
}

async function main() {
  const candidates = JSON.parse(fs.readFileSync(INPUT_PATH, "utf8"));
  const token = await login();
  const libraries = listResults(await fetchJson(token, "/libraries/?product=default"));
  const library = libraries.find((entry) => String(entry.id) === "3");
  const libraryUnits = Array.isArray(library?.units) ? library.units : [];
  const copies = listResults(await fetchJson(
    token,
    `/units/?my_units=true&get_cat_name=true&limit=10000&years=${encodeURIComponent("[2026,2025,2024,2023,2022,2021]")}`,
  ));

  const unitCache = new Map();
  const results = [];
  for (const candidate of candidates) {
    const libraryMatch = bestUnitMatch(candidate.unit, libraryUnits);
    const sourceUnit = libraryMatch?.score >= 0.5 ? libraryMatch : null;
    const libraryCopy = sourceUnit
      ? copies
        .filter((unit) => String(unit.punitid) === String(sourceUnit.id))
        .sort((left, right) => Number(right.id ?? 0) - Number(left.id ?? 0))[0]
      : null;
    const liveMatch = !libraryCopy ? bestUnitMatch(candidate.unit, copies) : null;
    const accessibleUnit = libraryCopy ?? (liveMatch?.score >= 0.5 ? liveMatch : null);
    if (!accessibleUnit?.id) {
      results.push({
        ...candidate,
        error: sourceUnit ? "No accessible Classe unit copy" : "No matching Classe unit",
        ok: false,
        sourceUnit,
      });
      continue;
    }
    let unit = unitCache.get(String(accessibleUnit.id));
    if (!unit) {
      unit = await fetchJson(token, `/unit/${encodeURIComponent(accessibleUnit.id)}/`);
      unitCache.set(String(accessibleUnit.id), unit);
    }
    const lessons = Array.isArray(unit.lessons) ? unit.lessons : [];
    const number = lessonNumber(candidate.activityName);
    const lesson = number
      ? lessons.find((entry) => Number(entry.index) === number - 1) ?? lessons[number - 1]
      : lessons
        .map((entry) => ({ entry, score: tokenScore(candidate.activityName, entry.name ?? entry.namelesson) }))
        .sort((left, right) => right.score - left.score)[0]?.entry;
    if (!lesson) {
      results.push({ ...candidate, error: "No matching Classe lesson", ok: false, sourceUnit });
      continue;
    }
    results.push({
      ...candidate,
      lessonId: lesson.id,
      lessonName: cleanText(lesson.name ?? lesson.namelesson),
      matches: taskCandidates(lesson, candidate),
      ok: true,
      sourceUnit: {
        accessibleId: accessibleUnit.id,
        id: sourceUnit?.id ?? accessibleUnit.punitid ?? accessibleUnit.id,
        name: sourceUnit?.nameunit ?? accessibleUnit.nameunit,
        score: sourceUnit?.score ?? accessibleUnit.score,
      },
    });
  }

  const summary = {
    candidateCount: candidates.length,
    failedCount: results.filter((entry) => !entry.ok).length,
    generatedAt: new Date().toISOString(),
    matchedCount: results.filter((entry) => entry.ok && entry.matches?.[0]?.score >= 0.5).length,
    weakMatchCount: results.filter((entry) => entry.ok && (entry.matches?.[0]?.score ?? 0) < 0.5).length,
  };
  writeJson("results.json", results);
  writeJson("summary.json", summary);
  console.log(JSON.stringify(summary, null, 2));
  if (summary.failedCount > 0) process.exitCode = 2;
}

await main().catch((error) => {
  writeJson("error.json", {
    message: error instanceof Error ? error.message : String(error),
  });
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
