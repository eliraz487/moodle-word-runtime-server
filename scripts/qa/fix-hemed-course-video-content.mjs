import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { request } from "playwright";

const ORIGIN = "https://artzi.lms.education.gov.il";
const APPLY = /^(?:1|true|yes)$/iu.test(process.env.HEMED_VIDEO_APPLY ?? "");
const USE_CACHED_HTML = /^(?:1|true|yes)$/iu.test(
  process.env.HEMED_VIDEO_USE_CACHED_HTML ?? "",
);
const CONCURRENCY = Math.max(
  1,
  Math.min(6, Number.parseInt(process.env.HEMED_VIDEO_FIX_CONCURRENCY ?? "3", 10) || 3),
);
const STORAGE_STATE_PATH = path.resolve(
  process.env.MOODLE_STORAGE_STATE_PATH
    ?? "output/qa/live/moodle-storage-state.json",
);
const MANIFEST_PATH = path.resolve(
  process.env.HEMED_CORRECTIONS_MANIFEST
    ?? "output/qa/live/hemed-course-corrections-manifest.json",
);
const CANDIDATES_PATH = path.resolve(
  process.env.HEMED_VIDEO_CANDIDATES
    ?? "output/qa/live/hemed-course-corrections-2026-08-19/video-content-audit-known/candidates.json",
);
const OUTPUT_DIR = path.resolve(
  process.env.HEMED_VIDEO_FIX_OUTPUT
    ?? "output/qa/live/hemed-course-corrections-2026-08-19/video-content-fix",
);

const VIDEO_ICON_URL = "https://lomdot.education.gov.il/sulamot/tenlamilim/video.png";

for (const requiredPath of [STORAGE_STATE_PATH, MANIFEST_PATH, CANDIDATES_PATH]) {
  if (!fs.existsSync(requiredPath)) throw new Error(`Missing required file: ${requiredPath}`);
}
fs.mkdirSync(OUTPUT_DIR, { recursive: true });

function cleanText(value) {
  return String(value ?? "")
    .replace(/\u00a0/gu, " ")
    .replace(/[\u200e\u200f]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function writeJson(name, value) {
  fs.writeFileSync(
    path.join(OUTPUT_DIR, name),
    `${JSON.stringify(value, null, 2)}\n`,
    "utf8",
  );
}

function assertAuthenticated(responseUrl, body) {
  if (
    new URL(responseUrl).hostname !== new URL(ORIGIN).hostname
    || /lgn\.edu\.gov\.il|name=["']SAMLRequest["']|id=["']userName["']/iu.test(body)
  ) {
    throw new Error(`Moodle session is not authenticated: ${responseUrl}`);
  }
}

async function fetchDocument(context, url) {
  let lastError = null;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      const response = await context.get(url, {
        failOnStatusCode: false,
        timeout: 120_000,
      });
      const body = await response.text();
      assertAuthenticated(response.url(), body);
      if (response.ok()) {
        const dom = new JSDOM(body, { url: response.url() });
        return { body, document: dom.window.document, dom, url: response.url() };
      }
      lastError = new Error(`HTTP ${response.status()} ${url}`);
      if (![429, 502, 503, 504].includes(response.status())) break;
    } catch (error) {
      lastError = error;
    }
    if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, attempt * 750));
  }
  throw lastError ?? new Error(`Could not load ${url}`);
}

function serializeForm(form) {
  const params = new URLSearchParams();
  for (const control of form.querySelectorAll("input[name], textarea[name], select[name]")) {
    if (!control.name || control.disabled) continue;
    const type = String(control.getAttribute("type") ?? "").toLowerCase();
    if (["file", "button", "reset"].includes(type)) continue;
    if ((type === "checkbox" || type === "radio") && !control.checked) continue;
    if (type === "submit" && control.name !== "submitbutton") continue;
    if (control.tagName === "SELECT" && control.multiple) {
      for (const option of control.selectedOptions) params.append(control.name, option.value);
      continue;
    }
    params.append(control.name, control.value ?? "");
  }
  if (!params.has("submitbutton")) params.set("submitbutton", "שמירת שינויים");
  return params;
}

function findContentForm(documentValue) {
  return documentValue.querySelector("form[action*='editcontent.php']")
    ?? Array.from(documentValue.querySelectorAll("form"))
      .find((form) => form.querySelector("textarea[name='html_editor[text]']"));
}

function allowedContentIds() {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  const allowedCmids = new Set();
  const protectedCmids = new Set();
  for (const unit of manifest.units ?? []) {
    for (const worksheet of unit.worksheets ?? []) {
      const cmid = cleanText(worksheet.cmid);
      if (!cmid) continue;
      if (unit.protectedReason) protectedCmids.add(cmid);
      else allowedCmids.add(cmid);
    }
  }

  const candidates = JSON.parse(fs.readFileSync(CANDIDATES_PATH, "utf8"));
  for (const candidate of candidates) {
    const cmid = cleanText(candidate.cmid);
    if (!allowedCmids.has(cmid) || protectedCmids.has(cmid)) {
      throw new Error(`Candidate ${candidate.contentId} belongs to a protected or unapproved worksheet ${cmid}`);
    }
  }
  return candidates;
}

function extractEditorState(page, fallback) {
  const form = findContentForm(page.document);
  const htmlInput = form?.querySelector("textarea[name='html_editor[text]']");
  const nameInput = form?.querySelector("input[name='additionalcontentname']");
  if (!form || !htmlInput || !nameInput) {
    throw new Error(`Content editor form was not found for content ${fallback.contentId}`);
  }
  return {
    contentHtml: htmlInput.value ?? "",
    contentName: cleanText(nameInput.value ?? fallback.contentName),
    form,
    htmlInput,
  };
}

function htmlSnapshot(html) {
  const dom = new JSDOM(`<body>${String(html ?? "")}</body>`);
  try {
    dom.window.document.querySelectorAll("style, script, link").forEach((node) => node.remove());
    const absolute = (value) => {
      try {
        return new URL(value, ORIGIN).toString();
      } catch {
        return String(value ?? "");
      }
    };
    return {
      hrefs: Array.from(dom.window.document.querySelectorAll("a[href]"), (node) =>
        absolute(node.getAttribute("href"))),
      iframeSources: Array.from(dom.window.document.querySelectorAll("iframe[src]"), (node) =>
        absolute(node.getAttribute("src"))),
      mediaSources: Array.from(dom.window.document.querySelectorAll("video[src], source[src]"), (node) =>
        absolute(node.getAttribute("src"))),
      text: cleanText(dom.window.document.body.textContent),
    };
  } finally {
    dom.window.close();
  }
}

function setStyle(node, value) {
  node.setAttribute("style", value);
}

function restoreExistingInstructionDesign(documentValue, icon) {
  const iconCircle = icon.parentElement;
  const iconRow = iconCircle?.parentElement;
  const instruction = iconRow?.parentElement;
  if (!iconCircle || !iconRow || !instruction) {
    throw new Error("Existing video icon does not have the expected instruction structure");
  }

  setStyle(icon,
    "max-width: 32px; max-height: 32px; width: auto; height: auto; object-fit: contain; display: inline-block; vertical-align: middle;");
  setStyle(iconCircle,
    "width: 54px; height: 54px; background-color: #ffffff; border-radius: 50%; box-shadow: 0 4px 10px rgba(0,0,0,0.15); border: 1px solid #f0f0f0; display: flex; align-items: center; justify-content: center; text-align: center;");
  setStyle(iconRow,
    "display: block; margin-bottom: -28px; margin-right: 15px; position: relative; z-index: 10;");
  setStyle(instruction,
    "width: 85%; max-width: 765px; margin: 15px 0 25px auto; position: relative; overflow: visible;");
  instruction.setAttribute("data-hemed-video-instruction", "1");

  const gradient = Array.from(instruction.children).find((node) => node !== iconRow);
  if (!gradient) throw new Error("Existing video instruction is missing its text box");
  let contentBox = gradient.firstElementChild;
  let addedFallbackText = "";
  if (!contentBox) {
    contentBox = documentValue.createElement("div");
    const paragraph = documentValue.createElement("p");
    addedFallbackText = "צפו בסרטון המצורף.";
    paragraph.textContent = addedFallbackText;
    setStyle(paragraph, "margin: 0; font-size: 1.125rem; line-height: 1.7; font-weight: 400;");
    contentBox.append(paragraph);
    gradient.append(contentBox);
  }
  setStyle(gradient,
    "padding: 2px; border-radius: 20px; background: linear-gradient(to left, #d1d5db 0%, #f3f4f6 100%);");
  setStyle(contentBox,
    "font-family: 'Assistant', 'Segoe UI', Arial, sans-serif; font-size: 1.125rem; color: #374151; margin: 0; line-height: 1.7; font-weight: 400; background-color: #f8f9fa; padding: 40px 25px 25px 25px; border-radius: 18px; box-sizing: border-box; text-align: right;");

  const outer = instruction.parentElement;
  if (outer) {
    outer.setAttribute("dir", "rtl");
    const prior = outer.getAttribute("style") ?? "";
    if (!/width\s*:\s*100%/iu.test(prior)) {
      setStyle(outer, `${prior}; width: 100%; overflow: visible;`.replace(/^;\s*/u, ""));
    }
  }
  documentValue.body.setAttribute("data-hemed-video-design", "1");
  return addedFallbackText;
}

function outermostMediaBlock(media) {
  const pageRoot = media.closest(".safrut5781-content-page");
  const firstSurface = pageRoot?.firstElementChild;
  const surface = firstSurface?.contains(media) ? firstSurface : (pageRoot ?? media.ownerDocument.body);
  let block = media;
  while (block?.parentElement && block.parentElement !== surface) {
    block = block.parentElement;
  }
  return block;
}

function createInstruction(documentValue, nodes, fallbackText) {
  const instruction = documentValue.createElement("div");
  instruction.setAttribute("data-hemed-video-instruction", "1");
  setStyle(instruction,
    "width: 85%; max-width: 765px; margin: 15px 0 25px auto; position: relative; overflow: visible;");

  const iconRow = documentValue.createElement("div");
  setStyle(iconRow,
    "display: block; margin-bottom: -28px; margin-right: 15px; position: relative; z-index: 10;");
  const iconCircle = documentValue.createElement("div");
  setStyle(iconCircle,
    "width: 54px; height: 54px; background-color: #ffffff; border-radius: 50%; box-shadow: 0 4px 10px rgba(0,0,0,0.15); border: 1px solid #f0f0f0; display: flex; align-items: center; justify-content: center; text-align: center;");
  const icon = documentValue.createElement("img");
  icon.className = "img-fluid";
  icon.src = VIDEO_ICON_URL;
  icon.alt = "אייקון וידאו";
  setStyle(icon,
    "max-width: 32px; max-height: 32px; width: auto; height: auto; object-fit: contain; display: inline-block; vertical-align: middle;");
  iconCircle.append(icon);
  iconRow.append(iconCircle);

  const gradient = documentValue.createElement("div");
  setStyle(gradient,
    "padding: 2px; border-radius: 20px; background: linear-gradient(to left, #d1d5db 0%, #f3f4f6 100%);");
  const contentBox = documentValue.createElement("div");
  setStyle(contentBox,
    "font-family: 'Assistant', 'Segoe UI', Arial, sans-serif; font-size: 1.125rem; color: #374151; margin: 0; line-height: 1.7; font-weight: 400; background-color: #f8f9fa; padding: 40px 25px 25px 25px; border-radius: 18px; box-sizing: border-box; text-align: right;");
  if (nodes.length > 0) contentBox.append(...nodes);
  else {
    const paragraph = documentValue.createElement("p");
    paragraph.textContent = fallbackText;
    setStyle(paragraph, "margin: 0; font-size: 1.125rem; line-height: 1.7; font-weight: 400;");
    contentBox.append(paragraph);
  }
  gradient.append(contentBox);
  instruction.append(iconRow, gradient);
  return instruction;
}

function applyVideoDesign(html) {
  const dom = new JSDOM(`<body>${String(html ?? "")}</body>`);
  try {
    const documentValue = dom.window.document;
    const source = documentValue.querySelector("source[type^='video/']");
    const firstMedia = documentValue.querySelector("iframe, video, embed, object")
      ?? source?.closest("video");
    if (!firstMedia) throw new Error("Video candidate has no supported media element");

    const canonicalIcon = Array.from(documentValue.querySelectorAll("img[src]"))
      .find((image) => /\/video\.png(?:[?#]|$)/iu.test(image.getAttribute("src") ?? ""));
    let addedFallbackText = "";
    if (canonicalIcon) {
      addedFallbackText = restoreExistingInstructionDesign(documentValue, canonicalIcon);
    } else {
      documentValue.querySelectorAll("img[src*='videoicon.png']").forEach((image) => image.remove());
      const mediaBlock = outermostMediaBlock(firstMedia);
      const parent = mediaBlock?.parentElement;
      if (!mediaBlock || !parent) throw new Error("Could not find the first video container");

      const preceding = [];
      for (let node = parent.firstChild; node && node !== mediaBlock;) {
        const next = node.nextSibling;
        if (node.nodeType === 1 || cleanText(node.textContent)) preceding.push(node);
        node = next;
      }
      const hasText = preceding.some((node) => cleanText(node.textContent));
      if (!hasText) {
        preceding.splice(0, preceding.length);
        addedFallbackText = "צפו בסרטון המצורף.";
      }
      const instruction = createInstruction(documentValue, preceding, addedFallbackText);
      parent.insertBefore(instruction, mediaBlock);
      documentValue.body.setAttribute("data-hemed-video-design", "1");
    }
    return {
      addedFallbackText,
      html: documentValue.body.innerHTML,
    };
  } finally {
    dom.window.close();
  }
}

async function saveContent(context, page, editor, html) {
  editor.htmlInput.value = html;
  const response = await context.post(page.url, {
    data: serializeForm(editor.form).toString(),
    failOnStatusCode: false,
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    maxRedirects: 10,
    timeout: 120_000,
  });
  const body = await response.text();
  assertAuthenticated(response.url(), body);
  if (!response.ok()) throw new Error(`Save failed: HTTP ${response.status()}`);
  if (response.url().includes("/mod/moeworksheets/editcontent.php")) {
    const errorDom = new JSDOM(body, { url: response.url() });
    try {
      const errorText = cleanText(errorDom.window.document.querySelector(".form-control-feedback, .alert-danger")?.textContent);
      throw new Error(errorText || "Moodle kept the content editor open after save");
    } finally {
      errorDom.window.close();
    }
  }
}

function verifySnapshots(before, after, addedFallbackText) {
  const textWithoutFallback = addedFallbackText
    ? cleanText(after.text.replace(addedFallbackText, ""))
    : after.text;
  return {
    hrefsUnchanged: JSON.stringify(before.hrefs) === JSON.stringify(after.hrefs),
    iframeSourcesUnchanged:
      JSON.stringify(before.iframeSources) === JSON.stringify(after.iframeSources),
    mediaSourcesUnchanged:
      JSON.stringify(before.mediaSources) === JSON.stringify(after.mediaSources),
    textUnchanged: before.text === textWithoutFallback,
  };
}

function hasCorrectVideoDesign(html) {
  return /\/video\.png(?:[?#"'])/iu.test(html)
    && /linear-gradient\(to left,\s*#d1d5db/iu.test(html)
    && /background-color:\s*#f8f9fa/iu.test(html)
    && /border-radius:\s*20px/iu.test(html);
}

function prepareTransformation(candidate, contentHtml, contentName, editUrl) {
  const beforeSnapshot = htmlSnapshot(contentHtml);
  const transformed = applyVideoDesign(contentHtml);
  const transformedSnapshot = htmlSnapshot(transformed.html);
  const dryVerification = verifySnapshots(
    beforeSnapshot,
    transformedSnapshot,
    transformed.addedFallbackText,
  );
  if (Object.values(dryVerification).some((value) => !value)) {
    throw new Error(
      `Local preservation verification failed for content ${candidate.contentId}: ${JSON.stringify(dryVerification)}`,
    );
  }
  return {
    beforeSnapshot,
    record: {
      activityName: candidate.activityName,
      addedFallbackText: transformed.addedFallbackText,
      afterHtml: transformed.html,
      beforeHtml: contentHtml,
      cmid: cleanText(candidate.cmid),
      contentId: candidate.contentId,
      contentName,
      dryVerification,
      editUrl,
      unit: candidate.unit,
    },
    transformed,
  };
}

async function processCandidate(context, candidate) {
  const editUrl = candidate.editUrl
    ?? `${ORIGIN}/mod/moeworksheets/editcontent.php?cmid=${candidate.cmid}&id=${candidate.contentId}`;
  if (!APPLY && USE_CACHED_HTML) {
    if (!candidate.contentHtml) throw new Error(`Cached HTML is missing for ${candidate.contentId}`);
    const prepared = prepareTransformation(
      candidate,
      candidate.contentHtml,
      cleanText(candidate.contentName),
      editUrl,
    );
    return { ...prepared.record, applied: false, cached: true, ok: true };
  }
  const beforePage = await fetchDocument(context, editUrl);
  let beforeEditor;
  try {
    beforeEditor = extractEditorState(beforePage, candidate);
    if (hasCorrectVideoDesign(beforeEditor.contentHtml)) {
      return {
        applied: false,
        cmid: cleanText(candidate.cmid),
        contentId: candidate.contentId,
        contentName: beforeEditor.contentName,
        editUrl,
        ok: true,
        skippedAlreadyCorrect: true,
        unit: candidate.unit,
      };
    }
    const prepared = prepareTransformation(
      candidate,
      beforeEditor.contentHtml,
      beforeEditor.contentName,
      editUrl,
    );
    const { beforeSnapshot, record, transformed } = prepared;
    if (!APPLY) return { ...record, applied: false, ok: true };
    await saveContent(context, beforePage, beforeEditor, transformed.html);

    const afterPage = await fetchDocument(context, editUrl);
    try {
      const afterEditor = extractEditorState(afterPage, candidate);
      const afterSnapshot = htmlSnapshot(afterEditor.contentHtml);
      const verification = verifySnapshots(
        beforeSnapshot,
        afterSnapshot,
        transformed.addedFallbackText,
      );
      const designOk = hasCorrectVideoDesign(afterEditor.contentHtml);
      const nameUnchanged = afterEditor.contentName === beforeEditor.contentName;
      const ok = designOk && nameUnchanged && Object.values(verification).every(Boolean);
      return {
        ...record,
        afterHtml: afterEditor.contentHtml,
        applied: true,
        designOk,
        nameUnchanged,
        ok,
        verification,
      };
    } finally {
      afterPage.dom.window.close();
    }
  } finally {
    beforePage.dom.window.close();
  }
}

async function main() {
  const candidates = allowedContentIds();
  const context = await request.newContext({ storageState: STORAGE_STATE_PATH });
  const results = new Array(candidates.length);
  const progressPath = path.join(OUTPUT_DIR, "progress.json");
  if (fs.existsSync(progressPath)) {
    try {
      const previous = JSON.parse(fs.readFileSync(progressPath, "utf8"));
      const previousById = new Map(
        previous.filter((result) => result?.ok).map((result) => [String(result.contentId), result]),
      );
      candidates.forEach((candidate, index) => {
        results[index] = previousById.get(String(candidate.contentId));
      });
    } catch {
      // A partial or invalid checkpoint is ignored and rebuilt safely.
    }
  }
  const pendingIndexes = candidates
    .map((candidate, index) => ({ candidate, index }))
    .filter(({ index }) => !results[index]);
  let cursor = 0;
  let completed = results.filter(Boolean).length;
  try {
    async function runWorker() {
      while (cursor < pendingIndexes.length) {
        const pendingIndex = cursor;
        cursor += 1;
        const { candidate, index } = pendingIndexes[pendingIndex];
        try {
          results[index] = await processCandidate(context, candidate);
        } catch (error) {
          results[index] = {
            cmid: cleanText(candidate.cmid),
            contentId: candidate.contentId,
            error: error instanceof Error ? error.message.split(/\r?\n/u)[0] : String(error),
            ok: false,
            unit: candidate.unit,
          };
        }
        completed += 1;
        if (completed % 5 === 0 || completed === candidates.length) {
          writeJson("progress.json", results.filter(Boolean));
        }
        if (completed % 10 === 0 || completed === candidates.length) {
          console.log(`Video fixes: ${completed}/${candidates.length}`);
        }
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, candidates.length) }, runWorker),
    );
  } finally {
    await context.dispose();
  }

  const summary = {
    applied: APPLY,
    failedCount: results.filter((result) => !result.ok).length,
    generatedAt: new Date().toISOString(),
    successfulCount: results.filter((result) => result.ok).length,
    targetCount: candidates.length,
  };
  writeJson("results.json", results);
  writeJson("summary.json", summary);
  console.log(JSON.stringify(summary, null, 2));
  if (summary.failedCount > 0) process.exitCode = 2;
}

await main();
