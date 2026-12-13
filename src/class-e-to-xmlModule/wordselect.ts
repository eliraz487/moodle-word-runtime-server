// wordselect.ts
import { JSDOM } from "jsdom";
import type {
  AnsWithIdItem,
  WordSelectSourceItem,
} from "../class-e-shared/wordselectTypes";
import { cdata, num, xmlEscapeText } from "./quiz";

/**
 * Wordselect (plugin qtype_wordselect)
 * - Correct selections must be wrapped using delimitchars (default: []) like: [הקטע הנכון]
 * - Must also include <answer> nodes for each correct selection.
 *
 * NOTE:
 * In your data, `markerText` is often the *clean text* (spans may be empty),
 * while `tempText` contains the actual selected spans with inner text.
 * Therefore: prefer tempText, then ansWithId+markerText, and only last: markerText extraction.
 */

export type WordSelectExtractOptions = {
  emptySpanStrategy?: "prev" | "next";
  stripPunctuation?: boolean;
  /** remove markerWord spans from final html */
  removeMarkerSpans?: boolean;
};

export type WordSelectQuestion = {
  kind: "wordselect";
  idnumber: string;
  name: string;

  introductionHtml?: string;
  questionHtml: string;

  defaultgrade?: number; // default 1
  penalty?: number; // default 0.3333333 (common default in exports)
  hidden?: 0 | 1; // default 0

  /** wordselect plugin fields */
  delimitchars?: string; // default "[]"
  wordpenalty?: number; // default 0
  answers: string[];

  /** feedback blocks */
  generalfeedbackHtml?: string; // usually empty
  correctfeedbackHtml?: string; // e.g. "<p>תשובתך נכונה.</p>"
  partiallycorrectfeedbackHtml?: string;
  incorrectfeedbackHtml?: string;

  toXml: (categoryPath: string) => string;
};

export type MoodleWordSelectVariant = "fill" | "marker";

export function buildWordSelectIntroductionHtml(): string {
  return "";
}

const WORDSELECT_FILL_ICON_URL =
  "https://lomdot.education.gov.il/sulamot/tenlamilim/cloze.png";
const WORDSELECT_MARKER_ICON_URL =
  "https://lomdot.education.gov.il/sulamot/tenlamilim/mark.png";
const WORDSELECT_BASE_TEXT_STYLE =
  "font-family:'Assistant','Segoe UI',Arial,sans-serif;font-size:18px;line-height:1.7;color:#374151;font-weight:400";

function applyInlineAttributeStyles(
  html: string,
  selector: string,
  style: string,
  transform?: (element: Element, index: number, elements: Element[]) => string,
): string {
  const { root } = createHtmlRoot(html);
  if (!root) {
    return String(html ?? "");
  }

  const elements = Array.from(root.querySelectorAll(selector));
  elements.forEach((element, index) => {
    const nextStyle = transform ? transform(element, index, elements) : style;
    if (nextStyle) {
      element.setAttribute("style", nextStyle);
    }
  });

  return root.innerHTML;
}

function applyWordSelectInlineContentStyles(questionHtml: string): string {
  let styled = String(questionHtml ?? "");
  styled = applyInlineAttributeStyles(
    styled,
    "p",
    `margin-top:0;margin-right:0;margin-bottom:12px;margin-left:0;${WORDSELECT_BASE_TEXT_STYLE}`,
    (_element, index, elements) =>
      index === elements.length - 1
        ? `margin-top:0;margin-right:0;margin-bottom:0;margin-left:0;${WORDSELECT_BASE_TEXT_STYLE}`
        : `margin-top:0;margin-right:0;margin-bottom:12px;margin-left:0;${WORDSELECT_BASE_TEXT_STYLE}`,
  );
  styled = applyInlineAttributeStyles(
    styled,
    "ul",
    `margin-top:0;margin-right:0;margin-bottom:12px;margin-left:0;padding-top:0;padding-right:18px;padding-bottom:0;padding-left:0;${WORDSELECT_BASE_TEXT_STYLE}`,
    (_element, index, elements) =>
      index === elements.length - 1
        ? `margin-top:0;margin-right:0;margin-bottom:0;margin-left:0;padding-top:0;padding-right:18px;padding-bottom:0;padding-left:0;${WORDSELECT_BASE_TEXT_STYLE}`
        : `margin-top:0;margin-right:0;margin-bottom:12px;margin-left:0;padding-top:0;padding-right:18px;padding-bottom:0;padding-left:0;${WORDSELECT_BASE_TEXT_STYLE}`,
  );
  styled = applyInlineAttributeStyles(
    styled,
    "li",
    `margin-top:0;margin-right:0;margin-bottom:8px;margin-left:0;${WORDSELECT_BASE_TEXT_STYLE}`,
    (_element, index, elements) =>
      index === elements.length - 1
        ? `margin-top:0;margin-right:0;margin-bottom:0;margin-left:0;${WORDSELECT_BASE_TEXT_STYLE}`
        : `margin-top:0;margin-right:0;margin-bottom:8px;margin-left:0;${WORDSELECT_BASE_TEXT_STYLE}`,
  );
  return styled;
}

function buildWordSelectInlineShellHtml(
  questionHtml: string,
  variant: MoodleWordSelectVariant,
): string {
  const iconUrl =
    variant === "marker" ? WORDSELECT_MARKER_ICON_URL : WORDSELECT_FILL_ICON_URL;
  const styledContent = applyWordSelectInlineContentStyles(questionHtml);

  return [
    '<div dir="rtl" style="direction:rtl;text-align:right;width:100%;max-width:800px;margin-top:15px;margin-right:0px;margin-bottom:18px;margin-left:auto;position:relative;box-sizing:border-box;overflow:visible;">',
    '  <div style="display:block;margin-bottom:-28px;margin-right:15px;position:relative;z-index:10;">',
    '    <div style="width:54px;height:54px;background-color:#ffffff;border-radius:50%;box-shadow:0 4px 10px rgba(0,0,0,0.15);border:1px solid #f0f0f0;display:flex;align-items:center;justify-content:center;text-align:center;">',
    `      <img src="${xmlEscapeText(iconUrl)}" alt="icon" style="width:30px;height:30px;display:inline-block;vertical-align:middle;" />`,
    "    </div>",
    "  </div>",
    '  <div style="padding:2px;border-radius:20px;background:linear-gradient(to left, #d1d5db 0%, #f3f4f6 100%);">',
    `    <div style="${WORDSELECT_BASE_TEXT_STYLE};background-color:#f8f9fa;padding:40px 25px 25px 25px;border-radius:18px;box-sizing:border-box;">`,
    styledContent,
    "    </div>",
    "  </div>",
    "</div>",
  ].join("\n");
}

export function wrapWordSelectPromptForMoodle(
  questionHtml: string,
  variant: MoodleWordSelectVariant,
): string {
  return buildWordSelectInlineShellHtml(questionHtml, variant);
}

// -------------------- helpers --------------------

/**
 * Decodes a minimal set of HTML entities that appear in the source markup.
 * @param s Raw HTML/text fragment to decode.
 * @returns The decoded string.
 */
function decodeBasicEntities(s: string): string {
  return String(s ?? "")
    .replaceAll("&nbsp;", " ")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">");
}

/**
 * Normalizes whitespace after decoding the basic entities used in the source HTML.
 * @param s Raw string to normalize.
 * @returns A trimmed string with collapsed whitespace.
 */
function normalizeSpaces(s: string): string {
  return decodeBasicEntities(s).replace(/\s+/g, " ").trim();
}

/**
 * Cleans a selected word or phrase before it is used as an answer token.
 * @param w Raw word or phrase extracted from the HTML.
 * @param stripPunctuation Whether punctuation should be removed from the edges.
 * @returns The cleaned token or an empty string when nothing meaningful remains.
 */
function cleanWord(w: string, stripPunctuation: boolean): string {
  let x = normalizeSpaces(w);
  if (!x) return "";
  if (stripPunctuation) {
    x = x.replace(
      /^[\s"'“”‘’.,;:!?()\[\]{}־–—]+|[\s"'“”‘’.,;:!?()\[\]{}־–—]+$/g,
      "",
    );
  }
  return x.trim();
}

/**
 * Escapes a string so it can be used safely inside a regular expression.
 * @param s Raw string that will be inserted into a regex pattern.
 * @returns A regex-safe escaped string.
 */
function escapeRegExp(s: string): string {
  return String(s ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Removes empty values and duplicates while preserving the original order.
 * @param list Candidate answer strings.
 * @returns Stable unique values after whitespace normalization.
 */
function uniqStable(list: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of list) {
    const v = normalizeSpaces(x);
    if (!v) continue;
    if (seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

/**
 * Wraps HTML in a temporary root node so helper functions can manipulate it safely.
 * @param html Raw HTML fragment to parse.
 * @returns The parsed document together with the temporary root element.
 */
function createHtmlRoot(html: string): { document: Document; root: HTMLElement | null } {
  const dom = new JSDOM(`<body><div id="__root__">${String(html ?? "")}</div></body>`);
  const document = dom.window.document;
  const root = document.getElementById("__root__");
  return { document, root };
}

// -------------------- legacy extraction (markerText only) --------------------

/**
 * Extracts marked words from legacy marker-text HTML that may contain empty marker spans.
 * @param markerTextHtml Raw marker-text HTML containing `span.markerWord` elements.
 * @param opts Extraction options that control fallback and punctuation handling.
 * @returns Ordered list of extracted marked words.
 */
export function extractMarkerWords(
  markerTextHtml: string,
  opts?: WordSelectExtractOptions,
): string[] {
  const emptySpanStrategy = opts?.emptySpanStrategy ?? "prev";
  const stripPunctuation = opts?.stripPunctuation ?? true;
  const { document, root } = createHtmlRoot(markerTextHtml ?? "");
  if (!root) return [];

  const words: string[] = [];

  for (const span of Array.from(root.querySelectorAll("span.markerWord"))) {
    const insideText = cleanWord(span.textContent ?? "", stripPunctuation);
    if (insideText) {
      words.push(insideText);
      continue;
    }

    const range = document.createRange();
    if (emptySpanStrategy === "prev") {
      range.setStart(root, 0);
      range.setEndBefore(span);
      const beforeTextRaw = normalizeSpaces(range.toString());
      const tokens = beforeTextRaw
        .split(/\s+/)
        .map((t) => t.trim())
        .filter(Boolean);

      const candidate = tokens.length
        ? cleanWord(tokens[tokens.length - 1], stripPunctuation)
        : "";
      if (candidate) words.push(candidate);
      continue;
    }

    range.setStartAfter(span);
    range.setEnd(root, root.childNodes.length);
    const afterTextRaw = normalizeSpaces(range.toString());
    const nextToken = afterTextRaw.split(/\s+/).find((t) => t.trim());
    const candidate = nextToken ? cleanWord(nextToken, stripPunctuation) : "";
    if (candidate) words.push(candidate);
  }

  // remove consecutive duplicates
  return words.filter((w, i) => w && (i === 0 || w !== words[i - 1]));
}

/**
 * Removes `markerWord` spans while preserving their text content in the DOM.
 * @param html HTML fragment that may contain marker spans.
 * @returns HTML with the marker spans stripped but their content preserved.
 */
function removeMarkerWordSpans(html: string): string {
  const { root } = createHtmlRoot(html);
  if (!root) return String(html ?? "");

  for (const span of Array.from(root.querySelectorAll("span.markerWord"))) {
    const parent = span.parentNode;
    if (!parent) continue;

    while (span.firstChild) {
      parent.insertBefore(span.firstChild, span);
    }
    parent.removeChild(span);
  }

  return root.innerHTML;
}

// -------------------- robust marking (preferred paths) --------------------

/**
 * Builds a wordselect payload directly from `tempText`, where selected spans still contain text.
 * @param tempTextHtml HTML that contains the selected text inside `markerWord` spans.
 * @param opts Delimiter and punctuation options for answer extraction.
 * @returns Question HTML with delimiters plus the extracted answer list.
 */
export function extractAndMarkFromTempText(
  tempTextHtml: string,
  opts?: { delimitchars?: string; stripPunctuation?: boolean },
): { questionHtml: string; answers: string[] } {
  const delimitchars = (opts?.delimitchars ?? "[]").trim();
  if (delimitchars.length < 2) {
    throw new Error(
      `delimitchars must be 2+ chars (like "[]"), got "${delimitchars}"`,
    );
  }
  const open = delimitchars[0];
  const close = delimitchars[1];

  // IMPORTANT: here it's usually phrases, not single words -> keep punctuation stripping OFF by default
  const stripPunctuation = opts?.stripPunctuation ?? false;

  const answers: string[] = [];
  const { document, root } = createHtmlRoot(tempTextHtml);
  if (!root) return { questionHtml: "", answers: [] };

  for (const span of Array.from(root.querySelectorAll("span.markerWord"))) {
    const rawText = span.textContent ?? "";
    const cleaned = cleanWord(rawText, stripPunctuation);

    if (!cleaned) {
      span.remove();
      continue;
    }

    const normalized = normalizeSpaces(cleaned);
    answers.push(normalized);
    span.replaceWith(document.createTextNode(`${open}${normalized}${close}`));
  }

  return { questionHtml: root.innerHTML, answers: uniqStable(answers) };
}

export type { AnsWithIdItem, WordSelectSourceItem } from "../class-e-shared/wordselectTypes";

/**
 * Replaces marker spans by ID using an explicit answer list from the payload.
 * @param markerTextHtml Original marker-text HTML containing span IDs.
 * @param ansWithId Explicit answer records keyed by answer ID.
 * @param opts Delimiter configuration for the inserted markers.
 * @returns Question HTML with inserted delimiters plus the extracted answers.
 */
export function markFromAnsWithId(
  markerTextHtml: string,
  ansWithId: AnsWithIdItem[],
  opts?: { delimitchars?: string },
): { questionHtml: string; answers: string[] } {
  const delimitchars = (opts?.delimitchars ?? "[]").trim();
  if (delimitchars.length < 2) {
    throw new Error(
      `delimitchars must be 2+ chars (like "[]"), got "${delimitchars}"`,
    );
  }
  const open = delimitchars[0];
  const close = delimitchars[1];

  const answers = uniqStable(
    (ansWithId ?? []).map((a) => a?.ans ?? "").filter(Boolean),
  );
  const { document, root } = createHtmlRoot(markerTextHtml);
  if (!root) return { questionHtml: String(markerTextHtml ?? ""), answers };

  for (const a of ansWithId ?? []) {
    const id = String(a?.ans_id ?? "").trim();
    const ans = normalizeSpaces(a?.ans ?? "");
    if (!id || !ans) continue;

    const el = document.getElementById(id);
    if (!el || !root.contains(el)) continue;

    el.replaceWith(document.createTextNode(`${open}${ans}${close}`));
  }

  return { questionHtml: root.innerHTML, answers };
}

/**
 * Marks selected words in the text by surrounding them with the configured delimiters.
 * @param markerTextHtml Source HTML in which the words should be marked.
 * @param selectedWords Correct words or phrases that should receive delimiters.
 * @param opts Controls marker-span removal and delimiter characters.
 * @returns HTML string with the correct words wrapped in delimiters.
 */
export function markCorrectWordsWithDelimiters(
  markerTextHtml: string,
  selectedWords: string[],
  opts?: {
    allowEmbeddedMatches?: boolean;
    removeMarkerSpans?: boolean;
    delimitchars?: string;
  },
): string {
  const removeMarkerSpans = opts?.removeMarkerSpans ?? true;
  const delimitchars = (opts?.delimitchars ?? "[]").trim();

  if (delimitchars.length < 2) {
    throw new Error(
      `delimitchars must be 2+ chars (like "[]"), got "${delimitchars}"`,
    );
  }
  const open = delimitchars[0];
  const close = delimitchars[1];

  let html = markerTextHtml ?? "";
  if (removeMarkerSpans) html = removeMarkerWordSpans(html);

  const uniq = uniqStable(selectedWords);
  uniq.sort((a, b) => b.length - a.length);

  const { document, root } = createHtmlRoot(html);
  if (!root) return html;

  const NodeFilterRef = document.defaultView?.NodeFilter;
  const walker = document.createTreeWalker(
    root,
    NodeFilterRef?.SHOW_TEXT ?? 4,
  );

  const textNodes: Text[] = [];
  let current = walker.nextNode();
  while (current) {
    textNodes.push(current as Text);
    current = walker.nextNode();
  }

  const embeddedExpression = opts?.allowEmbeddedMatches && uniq.length > 0
    ? new RegExp(`(?:${uniq.map(escapeRegExp).join("|")})`, "giu")
    : null;

  for (const node of textNodes) {
    let text = node.nodeValue ?? "";
    if (!text) continue;

    if (embeddedExpression) {
      text = text.replace(embeddedExpression, (value, offset: number, source: string) => {
        if (source[offset - 1] === open && source[offset + value.length] === close) {
          return value;
        }
        return `${open}${value}${close}`;
      });
      node.nodeValue = text;
      continue;
    }

    for (const w of uniq) {
      const escaped = escapeRegExp(w);
      const boundary = `[\\s"'.,;:!?()\\[\\]{}\\-]`;
      const re = new RegExp(
        `(^|${boundary})(${escaped})(?=$|${boundary})`,
        "g",
      );

      text = text.replace(re, (_m0, p1, p2) => {
        if (p1 === open) return `${p1}${p2}`;
        return `${p1}${open}${p2}${close}`;
      });
    }

    node.nodeValue = text;
  }

  return root.innerHTML;
}
// -------------------- public "formatter" (this is what you want) --------------------

/**
 * Normalizes the different text-marking payload shapes into one valid wordselect payload.
 * @param item Source item containing `tempText`, `markerText` and optional answer IDs.
 * @param opts Delimiter configuration for the generated question HTML.
 * @returns Question HTML with delimiters plus the authoritative answers array.
 */
export function formatTextMarkQuestion(
  item: WordSelectSourceItem,
  opts?: { delimitchars?: string },
): { questionHtml: string; answers: string[] } {
  const delimitchars = (opts?.delimitchars ?? "[]").trim();
  const inferFromSpanContext = (html?: string): string[] => {
    if (!html?.trim()) return [];

    const prev = uniqStable(
      extractMarkerWords(html, {
        emptySpanStrategy: "prev",
        stripPunctuation: false,
      }),
    );
    const next = uniqStable(
      extractMarkerWords(html, {
        emptySpanStrategy: "next",
        stripPunctuation: false,
      }),
    );

    return next.length > prev.length ? next : prev;
  };

  if (item?.tempText?.trim()) {
    const out = extractAndMarkFromTempText(item.tempText, {
      delimitchars,
      stripPunctuation: false,
    });
    if (out.answers.length) return out;
  }

  if (item?.markerText?.trim() && item?.ansWithId?.length) {
    const out = markFromAnsWithId(item.markerText, item.ansWithId, {
      delimitchars,
    });
    if (out.answers.length) return out;
  }

  if (item?.markerText?.trim()) {
    const stableAnswers = inferFromSpanContext(item.markerText);
    if (stableAnswers.length) {
      const questionHtml = markCorrectWordsWithDelimiters(
        item.markerText,
        stableAnswers,
        {
          removeMarkerSpans: true,
          delimitchars,
        },
      );
      return { questionHtml, answers: stableAnswers };
    }
  }

  if (item?.tempText?.trim()) {
    const stableDerived = inferFromSpanContext(item.tempText);
    if (stableDerived.length) {
      const baseHtml = item.markerText?.trim() ? item.markerText : item.tempText;
      const questionHtml = markCorrectWordsWithDelimiters(
        baseHtml,
        stableDerived,
        {
          removeMarkerSpans: true,
          delimitchars,
        },
      );
      return { questionHtml, answers: stableDerived };
    }
  }

  throw new Error(
    "TextMarkQuestion: unable to extract answers from tempText/markerText/ansWithId",
  );
}



// -------------------- factories --------------------

/**
 * Creates a wordselect question by first formatting a source item into delimiters and answers.
 * @param idnumber Stable identifier written into the exported XML.
 * @param name Human-readable question name in the bank.
 * @param html Introduction or wrapper HTML shown alongside the question body.
 * @param item Source text-marking payload to convert into a wordselect question.
 * @param opts Optional grading, delimiter and feedback settings.
 * @returns A ready-to-serialize `WordSelectQuestion` object.
 */
export function createWordSelectQuestionFromItem(
  idnumber: string,
  name: string,
  html: string,
  item: WordSelectSourceItem,
  opts?: {
    introductionHtml?: string;
    defaultgrade?: number;
    penalty?: number;
    hidden?: 0 | 1;
    delimitchars?: string; // default []
    wordpenalty?: number; // default 0
    generalfeedbackHtml?: string;
    correctfeedbackHtml?: string;
    partiallycorrectfeedbackHtml?: string;
    incorrectfeedbackHtml?: string;
  },
): WordSelectQuestion {
  const { questionHtml, answers } = formatTextMarkQuestion(item, {
    delimitchars: opts?.delimitchars ?? "[]",
  });


  return createWordSelectQuestion(idnumber, name, questionHtml, html, {
    introductionHtml: opts?.introductionHtml,
    defaultgrade: opts?.defaultgrade,
    penalty: opts?.penalty,
    hidden: opts?.hidden,

    delimitchars: opts?.delimitchars,
    wordpenalty: opts?.wordpenalty,

    generalfeedbackHtml: opts?.generalfeedbackHtml,
    correctfeedbackHtml: opts?.correctfeedbackHtml,
    partiallycorrectfeedbackHtml: opts?.partiallycorrectfeedbackHtml,
    incorrectfeedbackHtml: opts?.incorrectfeedbackHtml,

    answers,
    skipValidation: true, // we produce markers here
  });
}

/**
 * Creates a wordselect question when the question HTML already contains delimiter markers.
 * @param idnumber Stable identifier written into the exported XML.
 * @param name Human-readable question name in the bank.
 * @param questiontext HTML body that already contains the marked tokens.
 * @param introduction Introduction HTML that should be stored with the question.
 * @param opts Optional grading, validation and feedback settings.
 * @returns A `WordSelectQuestion` object with XML serialization logic.
 */
export function createWordSelectQuestion(
  idnumber: string,
  name: string,
  questiontext: string,
  introduction: string,
  opts?: {
    introductionHtml?: string;
    defaultgrade?: number;
    penalty?: number;
    hidden?: 0 | 1;

    delimitchars?: string; // default []
    wordpenalty?: number; // default 0
    answers?: string[]; // required for valid exports
    generalfeedbackHtml?: string;

    correctfeedbackHtml?: string;
    partiallycorrectfeedbackHtml?: string;
    incorrectfeedbackHtml?: string;

    skipValidation?: boolean;
  },
): WordSelectQuestion {
  if (!questiontext?.trim()) throw new Error("questionHtml is required");

  const delimitchars = (opts?.delimitchars ?? "[]").trim();
  if (!opts?.skipValidation) {
    const open = escapeRegExp(delimitchars[0] ?? "[");
    const close = escapeRegExp(delimitchars[1] ?? "]");
    const markerRe = new RegExp(`${open}[^${close}]+${close}`);
    if (!markerRe.test(questiontext)) {
      throw new Error(
        `wordselect questionHtml must include at least one marked word like ${delimitchars[0]}...${delimitchars[1]}`,
      );
    }
  }

  const answers = uniqStable(opts?.answers ?? []);
  if (!answers.length) {
    throw new Error("wordselect requires answers[] (the correct words list)");
  }

  const q: WordSelectQuestion = {
    kind: "wordselect",
    idnumber,
    name,
    introductionHtml: introduction,
    questionHtml: questiontext,
    defaultgrade: opts?.defaultgrade ?? 1,
    penalty: opts?.penalty ?? 0.3333333,
    hidden: opts?.hidden ?? 0,
    delimitchars,
    wordpenalty: opts?.wordpenalty ?? 0,
    answers,

    generalfeedbackHtml: opts?.generalfeedbackHtml ?? "",
    correctfeedbackHtml: opts?.correctfeedbackHtml ?? "<p>תשובתך נכונה.</p>",
    partiallycorrectfeedbackHtml:
      opts?.partiallycorrectfeedbackHtml ?? "<p>תשובתך נכונה חלקית.</p>",
    incorrectfeedbackHtml:
      opts?.incorrectfeedbackHtml ?? "<p>תשובתך אינה נכונה.</p>",

    toXml(categoryPath: string) {
      const introXml =
        q.introductionHtml !== undefined
          ? `    <introduction>${cdata(q.introductionHtml)}</introduction>`
          : `    <introduction></introduction>`;

      const answersXml = q.answers
        .map((w) => {
          const word = xmlEscapeText(w);
          return [
            `    <answer fraction="100" format="moodle_auto_format">`,
            `      <text>${word}</text>`,
            `      <feedback format="moodle_auto_format"><text></text></feedback>`,
            `    </answer>`,
          ].join("\n");
        })
        .join("\n");

      return [
        `  <question type="wordselect">`,
        `    <category><text>${xmlEscapeText(categoryPath)}</text></category>`,
        `    <name><text>${xmlEscapeText(q.name)}</text></name>`,
        `    <questiontext format="html"><text>${cdata(q.questionHtml)}</text></questiontext>`,
        `    <generalfeedback format="html"><text>${
          q.generalfeedbackHtml?.trim() ? cdata(q.generalfeedbackHtml) : ""
        }</text></generalfeedback>`,
        `    <defaultgrade>${num(q.defaultgrade!)}</defaultgrade>`,
        `    <penalty>${num(q.penalty!)}</penalty>`,
        `    <hidden>${q.hidden}</hidden>`,
        `    <idnumber>${xmlEscapeText(q.idnumber ?? "")}</idnumber>`,
        `    <showstandardinstruction>0</showstandardinstruction>`,
        introXml,
        `    <delimitchars>${xmlEscapeText(q.delimitchars ?? "[]")}</delimitchars>`,
        `    <wordpenalty>${num(q.wordpenalty ?? 0)}</wordpenalty>`,
        answersXml,
        `    <correctfeedback format="html"><text>${cdata(
          q.correctfeedbackHtml ?? "",
        )}</text></correctfeedback>`,
        `    <partiallycorrectfeedback format="html"><text>${cdata(
          q.partiallycorrectfeedbackHtml ?? "",
        )}</text></partiallycorrectfeedback>`,
        `    <incorrectfeedback format="html"><text>${cdata(
          q.incorrectfeedbackHtml ?? "",
        )}</text></incorrectfeedback>`,
        `  </question>`,
      ]
        .filter(Boolean)
        .join("\n");
    },
  };

  return q;
}
