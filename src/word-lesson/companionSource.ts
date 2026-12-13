import type {
  ContentBlock,
  LessonCompanionSource,
  ParsedLesson,
  ParsedPage,
  ParsedQuestion,
  ParsedRawParagraph,
} from "./types";
import { JSDOM } from "jsdom";

export const MODULAR_TALMUD_URL = "https://intro.modulartalmud.com/";

const DEFAULT_TITLE = "התלמוד המדורג";

function escapeHtml(value: string): string {
  return value
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;")
    .replace(/'/gu, "&#39;");
}

export function normalizeLessonCompanionSource(
  input: LessonCompanionSource | null | undefined,
): LessonCompanionSource | null {
  if (!input || input.enabled !== true || input.kind !== "modularTalmud") {
    return null;
  }

  try {
    const parsedUrl = new URL(input.url?.trim() || MODULAR_TALMUD_URL);
    if (parsedUrl.protocol !== "https:" || parsedUrl.hostname !== "intro.modulartalmud.com") {
      return null;
    }

    return {
      enabled: true,
      kind: "modularTalmud",
      reference: input.reference?.replace(/\s+/gu, " ").trim() || null,
      title: input.title?.replace(/\s+/gu, " ").trim() || DEFAULT_TITLE,
      url: MODULAR_TALMUD_URL,
    };
  } catch {
    return null;
  }
}

function normalizeText(value: string | null | undefined): string {
  return String(value ?? "").replace(/\s+/gu, " ").trim();
}

function normalizeGemaraTerminologyRuns(value: string | null | undefined): string {
  return String(value ?? "")
    .replace(/שמייא|שמיא/gu, "שמיה")
    .replace(/גודה/gu, "גודא")
    .replace(/ההילכתית/gu, "ההלכתית")
    .replace(/לחייב\s+את\s+את\s+/gu, "לחייב את ")
    .replace(/את\s+את/gu, "את")
    .replace(/של\s+הכל\s+אחד/gu, "של כל אחד")
    .replace(/\s*\((?:לשים|להוסיף)\s+(?:לינק|קישור)[^)]*\)\s*/gu, " ")
    .replace(/\.\s*(?=[א-ת])/gu, ". ")
    .replace(/[ \t]{2,}/gu, " ");
}

function normalizeGemaraTerminology(value: string | null | undefined): string {
  return normalizeGemaraTerminologyRuns(value).trim();
}

function plainParagraph(text: string): ParsedRawParagraph {
  return {
    text,
    isListItem: false,
    runs: [{
      text,
      style: {
        highlight: null,
        color: null,
        underline: null,
        bold: false,
        shading: null,
        italic: false,
        strike: false,
        rtl: true,
        font: null,
        size: null,
      },
    }],
  };
}

function promptHtml(...paragraphs: string[]): string {
  return paragraphs
    .filter(Boolean)
    .map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`)
    .join("\n");
}

function normalizeQuestionTextFields(question: ParsedQuestion): ParsedQuestion {
  return {
    ...question,
    questionText: normalizeGemaraTerminology(question.questionText) || null,
    parsed: {
      ...question.parsed,
      ...(question.parsed.options
        ? { options: question.parsed.options.map(normalizeGemaraTerminology) }
        : {}),
      ...(question.parsed.missingWords
        ? { missingWords: question.parsed.missingWords.map(normalizeGemaraTerminology) }
        : {}),
      ...(question.parsed.missingWordDistractors
        ? {
            missingWordDistractors:
              question.parsed.missingWordDistractors.map(normalizeGemaraTerminology),
          }
        : {}),
      ...(question.parsed.markedWords
        ? { markedWords: question.parsed.markedWords.map(normalizeGemaraTerminology) }
        : {}),
      ...(question.parsed.items
        ? { items: question.parsed.items.map(normalizeGemaraTerminology) }
        : {}),
      ...(question.parsed.pairs
        ? {
            pairs: question.parsed.pairs.map((pair) => ({
              right: normalizeGemaraTerminology(pair.right),
              left: normalizeGemaraTerminology(pair.left),
            })),
          }
        : {}),
    },
    raw: {
      ...question.raw,
      ...(question.raw.promptHtml
        ? { promptHtml: normalizeGemaraTerminology(question.raw.promptHtml) }
        : {}),
      ...(question.raw.responseTemplateHtml
        ? {
            responseTemplateHtml:
              normalizeGemaraTerminology(question.raw.responseTemplateHtml),
          }
        : {}),
      ...(question.raw.teacherAnswerHtml
        ? {
            teacherAnswerHtml:
              normalizeGemaraTerminology(question.raw.teacherAnswerHtml),
          }
        : {}),
      ...(question.raw.paragraphs
        ? {
            paragraphs: question.raw.paragraphs.map((paragraph) => ({
              ...paragraph,
              text: normalizeGemaraTerminology(paragraph.text),
              runs: paragraph.runs.map((run) => ({
                ...run,
                // A Word paragraph is split into formatting runs. Trimming every
                // run glues adjacent words together in the rendered question.
                text: normalizeGemaraTerminologyRuns(run.text),
              })),
            })),
          }
        : {}),
    },
  };
}

function compactComparableText(value: string): string {
  return normalizeGemaraTerminology(value).replace(/[^\p{L}\p{N}]+/gu, "");
}

function normalizeTableWordBankQuestion(question: ParsedQuestion): ParsedQuestion {
  const sourceText = question.questionText ?? "";
  const responseHtml = question.raw.responseTemplateHtml ?? "";
  if (
    !/טבלה/u.test(question.questionType ?? "")
    || !/(?:תרמילון|משיכת\s+המשבצות|הדבק\s+את\s+המשבצות)/u.test(sourceText)
    || !/<table\b/iu.test(responseHtml)
  ) {
    return question;
  }

  const documentValue = new JSDOM(`<body>${responseHtml}</body>`).window.document;
  const sourceCorpus = compactComparableText(sourceText);
  const bankItems: string[] = [];
  for (const table of Array.from(documentValue.body.querySelectorAll("table"))) {
    const rows = Array.from(table.querySelectorAll("tr"));
    for (const row of rows.slice(1)) {
      const cells = Array.from(row.querySelectorAll(":scope > td, :scope > th"));
      for (const cell of cells.slice(1)) {
        const cellText = normalizeText(cell.textContent);
        const comparable = compactComparableText(cellText);
        if (comparable.length < 3 || !sourceCorpus.includes(comparable)) {
          continue;
        }
        bankItems.push(cellText);
        cell.innerHTML = "<p><br></p>";
      }
    }
  }

  const explicitBank = sourceText.match(/\[?תרמילון\s*[:：]\s*([\s\S]*?)\]?\s*$/u)?.[1] ?? "";
  const explicitLines = explicitBank
    .split(/\r?\n/u)
    .map((line) => line.replace(/^[-•]\s*/u, "").trim())
    .filter(Boolean);
  const uniqueBankItems = Array.from(new Set(bankItems.map(normalizeGemaraTerminology))).filter(Boolean);
  const instruction = normalizeGemaraTerminology(
    sourceText
      .replace(/\[?תרמילון\s*[:：][\s\S]*$/u, "")
      .split(/\r?\n/u)[0] ?? "",
  );
  const visibleInstruction = instruction
    .replace(/משיכת\s+המשבצות/gu, "המשבצות")
    .replace(/הדבק\s+את\s+המשבצות/gu, "השלימו את התאים הריקים")
    .replace(/מלא\s+את\s+הטבלה\s+ע["״']?י\s+המשבצות/gu, "השלימו את הטבלה בעזרת המשבצות")
    || "השלימו את התאים הריקים בטבלה בעזרת התרמילון.";
  const bankDisplayItems = uniqueBankItems.length > 0 ? uniqueBankItems : explicitLines;
  const bankHtml = bankDisplayItems.length > 0
    ? [
        '<div class="word-gemara-word-bank" dir="rtl" style="margin:14px 0 4px;padding:14px 16px;background:#FCF8F2;border-right:4px solid #B26224;border-radius:6px;font-family:\'Assistant\',Arial,sans-serif;box-sizing:border-box;">',
        '  <strong style="display:block;margin-bottom:9px;color:#7C3D12;font-size:1.05rem;">תרמילון</strong>',
        uniqueBankItems.length > 0
          ? `  <div style="display:flex;flex-wrap:wrap;gap:8px;">${bankDisplayItems.map((item) => `<span style="display:inline-block;padding:6px 10px;background:#fff;border:1px solid #E4C8B3;border-radius:4px;color:#2D3436;">${escapeHtml(item)}</span>`).join("")}</div>`
          : bankDisplayItems.map((item) => `  <p style="margin:5px 0;color:#2D3436;line-height:1.6;">${escapeHtml(item)}</p>`).join("\n"),
        "</div>",
      ].join("\n")
    : "";

  return {
    ...question,
    questionText: [visibleInstruction, bankDisplayItems.length ? `תרמילון: ${bankDisplayItems.join(" | ")}` : ""]
      .filter(Boolean)
      .join("\n"),
    raw: {
      ...question.raw,
      promptHtml: `${promptHtml(visibleInstruction)}${bankHtml}`,
      responseTemplateHtml: documentValue.body.innerHTML,
      paragraphs: [plainParagraph(visibleInstruction)],
    },
  };
}

function isHighlightedRun(highlight: string | null | undefined): boolean {
  const value = String(highlight ?? "").trim().toLowerCase();
  return value.length > 0 && value !== "none" && value !== "white" && value !== "auto";
}

function recoverHighlightedWords(question: ParsedQuestion): string[] {
  const groups: string[] = [];
  for (const paragraph of question.raw.paragraphs ?? []) {
    let current = "";
    const flush = () => {
      const value = normalizeGemaraTerminology(current)
        .replace(/^[\s,.;:!?"'״׳()[\]{}-]+|[\s,.;:!?"'״׳()[\]{}-]+$/gu, "")
        .trim();
      if (value) {
        groups.push(value);
      }
      current = "";
    };

    for (const run of paragraph.runs) {
      if (isHighlightedRun(run.style.highlight)) {
        current += run.text;
      } else {
        flush();
      }
    }
    flush();
  }

  return Array.from(new Set(groups));
}

function normalizeWordSelectMarkedWords(question: ParsedQuestion): ParsedQuestion {
  if (!/סימון\s+מילים/u.test(question.questionType ?? "")) {
    return question;
  }

  const recovered = recoverHighlightedWords(question);
  if (recovered.length < 2) {
    return question;
  }

  return {
    ...question,
    parsed: {
      ...question.parsed,
      markedWords: recovered,
    },
  };
}

const HEBREW_ITEM_LABELS = ["א", "ב", "ג", "ד", "ה", "ו", "ז", "ח"];

function normalizeResponseTaskText(value: string | null | undefined): string {
  return normalizeGemaraTerminology(value)
    .replace(/_{2,}/gu, " ")
    .replace(/\s+([,.!?;:])/gu, "$1")
    .trim();
}

function buildResponseLabelsHtml(taskCount: number): string {
  return Array.from({ length: taskCount }, (_value, index) => {
    const label = HEBREW_ITEM_LABELS[index] ?? String(index + 1);
    return [
      `<p><strong>תשובה לסעיף ${label}:</strong></p>`,
      "<p><br></p>",
      "<p><br></p>",
    ].join("\n");
  }).join("\n");
}

function promoteResponseTemplateTasks(question: ParsedQuestion): ParsedQuestion {
  if (!/שאלה\s+פתוחה/u.test(question.questionType ?? "")) {
    return question;
  }

  const responseHtml = question.raw.responseTemplateHtml ?? "";
  if (!/<li\b/iu.test(responseHtml)) {
    return question;
  }

  const documentValue = new JSDOM(`<body>${responseHtml}</body>`).window.document;
  const tasks = Array.from(documentValue.body.querySelectorAll("li"))
    .map((item) => normalizeResponseTaskText(item.textContent))
    .filter(Boolean);
  if (tasks.length === 0) {
    return question;
  }

  const introParts: string[] = [];
  for (const child of Array.from(documentValue.body.children)) {
    if (child.matches("ul, ol") || child.querySelector("li")) {
      break;
    }
    const text = normalizeResponseTaskText(child.textContent);
    if (text && !/^[-_\s]+$/u.test(text)) {
      introParts.push(text);
    }
  }

  const existingPrompt = normalizeResponseTaskText(question.questionText);
  let intro = introParts.join(" ");
  let promptTasks = tasks;
  if (!intro) {
    if (/[?؟]\s*$/u.test(existingPrompt)) {
      intro = "ענו על הסעיפים הבאים:";
      promptTasks = [existingPrompt, ...tasks];
    } else {
      intro = existingPrompt || "ענו על הסעיפים הבאים:";
    }
  }

  const listHtml = [
    '<ol style="margin:10px 0 0;padding-right:24px;line-height:1.75;">',
    ...promptTasks.map((task) => ` <li style="margin:0 0 8px;">${escapeHtml(task)}</li>`),
    "</ol>",
  ].join("\n");
  const questionText = [
    intro,
    ...promptTasks.map((task, index) => `${HEBREW_ITEM_LABELS[index] ?? index + 1}. ${task}`),
  ].join("\n");

  return {
    ...question,
    questionText,
    raw: {
      ...question.raw,
      promptHtml: `${promptHtml(intro)}\n${listHtml}`,
      responseTemplateHtml: buildResponseLabelsHtml(promptTasks.length),
      paragraphs: [
        plainParagraph(intro),
        ...promptTasks.map((task) => ({ ...plainParagraph(task), isListItem: true })),
      ],
    },
  };
}

function normalizeGemaraCompletionQuestion(question: ParsedQuestion): ParsedQuestion {
  const responseHtml = question.raw.responseTemplateHtml ?? "";
  if (
    !/הטעות\s+ההלכתית/u.test(question.questionText ?? "")
    || !/מסיפס/u.test(responseHtml)
    || !/כותל/u.test(responseHtml)
    || !/_{2,}/u.test(responseHtml)
  ) {
    return question;
  }

  const instruction = "השלימו את המשפט בעזרת המילים המתאימות.";
  const task = "לפי תשובת הגמרא, היינו עלולים לחשוב שכל שותף יכול לחייב את חברו לבנות רק מסיפס — גדר העשויה מ־[[1]], ולא כותל העשוי מ־[[2]].";
  return {
    ...question,
    questionType: "השלמה עם תרמילון",
    questionText: `${instruction} לפי תשובת הגמרא, היינו עלולים לחשוב שכל שותף יכול לחייב את חברו לבנות רק מסיפס — גדר העשויה מקנים, ולא כותל העשוי מאבנים.`,
    parsed: {
      missingWords: ["קנים", "אבנים"],
    },
    raw: {
      ...question.raw,
      promptHtml: `${promptHtml(instruction)}\n<p>${task}</p>`,
      responseTemplateHtml: "",
      paragraphs: [plainParagraph(instruction), plainParagraph(task)],
    },
  };
}

function normalizeGemaraQuestion(source: ParsedQuestion): ParsedQuestion {
  let question = normalizeQuestionTextFields(source);
  const text = question.questionText ?? "";

  if (/מה\s+שורש\s+המילה\s+סברוה/u.test(text)) {
    const nextText = "מהו השורש של המילה \"סברוה\"?";
    question = {
      ...question,
      questionText: nextText,
      raw: {
        ...question.raw,
        promptHtml: promptHtml(nextText),
        paragraphs: [plainParagraph(nextText)],
      },
    };
  }

  if (/מה\s+פירוש\s+המילה\s+['"״]?סברוה/u.test(text)) {
    const answerIndex = (question.parsed.options ?? []).findIndex((option) =>
      /חשבו\s+והבינו/u.test(option),
    );
    if (answerIndex >= 0) {
      question = {
        ...question,
        parsed: { ...question.parsed, correctOptionIndexes: [answerIndex] },
      };
    }
  }

  if (/מהן\s+שתי\s+הדעות.*היזק\s+ראי/u.test(text)) {
    const matchingPrompt = "התאימו בין כל עמדה לבין משמעותה ביחס להיזק ראייה.";
    question = {
      ...question,
      questionType: "התאמה",
      questionText: matchingPrompt,
      parsed: {
        pairs: [
          { right: "שמיה היזק", left: "היזק ראייה נחשב נזק" },
          { right: "לאו שמיה היזק", left: "היזק ראייה אינו נחשב נזק" },
        ],
      },
      raw: {
        ...question.raw,
        promptHtml: promptHtml(matchingPrompt),
        paragraphs: [plainParagraph(matchingPrompt)],
      },
    };
  }

  if (/איזו\s+מחיצה\s+היא\s+גודא/u.test(text)) {
    question = {
      ...question,
      questionType: "חד ברירה",
      questionText: "הביטו בתמונות המחיצות. איזו מהן היא גודא?",
      parsed: {
        options: [
          "מחיצה מכותל אבנים",
          "מחיצה מבד מתוח",
          "מחיצה המסומנת בקו על הרצפה",
          "מחיצה מצמחייה",
        ],
        correctOptionIndexes: [0],
      },
      raw: {
        ...question.raw,
        promptHtml: promptHtml("הביטו בתמונות המחיצות. איזו מהן היא גודא?"),
        paragraphs: [plainParagraph("הביטו בתמונות המחיצות. איזו מהן היא גודא?")],
      },
    };
  }

  if (
    /וכגון\s+שלא\s+היה\s+בה\s+ח['׳]?\s+אמות/u.test(text)
    && (question.parsed.options ?? []).some((option) => /שמונה\s*\/\s*ארבע/u.test(option))
  ) {
    const instruction = "קראו את דברי רש״י והשלימו את מידות החצר המתוארות בהם.";
    const task = "רש״י עוסק בחצר שקטנה מ[[1]] אמות, כך שלאחר החלוקה יהיה לכל שותף פחות מ[[2]] אמות. כל אמה שווה כחצי מטר.";
    question = {
      ...question,
      questionType: "השלמה עם תרמילון",
      questionText: `${instruction}\nרש״י עוסק בחצר שקטנה משמונה אמות, כך שלאחר החלוקה יהיה לכל שותף פחות מארבע אמות. כל אמה שווה כחצי מטר.`,
      parsed: {
        missingWords: ["שמונה", "ארבע"],
      },
      raw: {
        ...question.raw,
        promptHtml: `${promptHtml(instruction)}\n<p>${task}</p>`,
        paragraphs: [],
      },
    };
  }

  if (/לאחר\s+שהגמרא\s+דייקה.*אלמא\s+היזק\s+ראיה\s+לאו\s+שמיה\s+היזק/u.test(text)) {
    const nextText = `${text.replace(/[.\s]+$/u, "")}. הסבירו כיצד הדיוק בלשון המשנה מוביל למסקנה זו.`;
    question = {
      ...question,
      questionText: nextText,
      raw: {
        ...question.raw,
        promptHtml: promptHtml(nextText),
        paragraphs: [plainParagraph(nextText)],
      },
    };
  }

  if (/ומזה\s+מגיעה\s*$/u.test(text)) {
    const nextText = text.replace(
      /ומזה\s+מגיעה\s*$/u,
      "ומכאן מגיעה הגמרא למסקנה שהיזק ראייה לאו שמיה היזק.",
    );
    const paragraphs = question.raw.paragraphs?.length
      ? question.raw.paragraphs.map((paragraph, index, values) =>
          index === values.length - 1
            ? plainParagraph(normalizeGemaraTerminology(paragraph.text).replace(
                /ומזה\s+מגיעה\s*$/u,
                "ומכאן מגיעה הגמרא למסקנה שהיזק ראייה לאו שמיה היזק.",
              ))
            : paragraph,
        )
      : [plainParagraph(nextText)];
    question = {
      ...question,
      questionText: nextText,
      raw: { ...question.raw, paragraphs },
    };
  }

  if (/היזכרו\s+בסרטון\s+על\s+שני\s+השכנים/u.test(text)) {
    const nextText = normalizeGemaraTerminology(text)
      .replace(/מחיצה\s+היא\s*\(כותל\)/u, "מחיצה היא כותל")
      .replace(/השכנים\s+מהשיעור\s+הקודם\s*\./u, "השכנים מהשיעור הקודם. ");
    question = {
      ...question,
      questionText: nextText,
      raw: {
        ...question.raw,
        promptHtml: promptHtml(nextText),
        paragraphs: [plainParagraph(nextText)],
      },
    };
  }

  question = normalizeTableWordBankQuestion(question);
  question = normalizeWordSelectMarkedWords(question);
  question = normalizeGemaraCompletionQuestion(question);
  question = promoteResponseTemplateTasks(question);

  if (
    /(?:חד\s*ברירה|רב\s*ברירה|אמריק)/u.test(question.questionType ?? "")
    && (question.parsed.options ?? []).length < 2
  ) {
    question = {
      ...question,
      questionType: "שאלה פתוחה",
      parsed: {},
    };
  }

  return question;
}

function normalizeGemaraTitleBlock(
  block: ContentBlock,
  presentation: "segmentTitle" | "sectionTitle",
): ContentBlock {
  const text = normalizeText(block.text);
  return {
    ...block,
    kind: "title",
    presentation,
    text,
    // Toshba's general segment title is intentionally large. Gemara pages use
    // the same visual shell in a narrower split view, so two semantic <small>
    // levels keep the hierarchy without carrying authoring font styles.
    formattedHtml: `<span data-word-gemara-title="true"><small><small>${escapeHtml(text)}</small></small></span>`,
  };
}

function normalizeGemaraContentBlock(block: ContentBlock): ContentBlock {
  let text = normalizeGemaraTerminology(normalizeText(block.text));
  text = text.replace(
    /(בחלק\s+ב-[^|]*?)היזק\s+ראיה\s+לאו\s+שמיה\s+היזק/u,
    "$1היזק ראיה שמיה היזק",
  );
  block = {
    ...block,
    text,
    ...(block.formattedHtml
      ? { formattedHtml: normalizeGemaraTerminology(block.formattedHtml) }
      : {}),
  };

  if (block.presentation === "pageTitle") {
    return normalizeGemaraTitleBlock(block, "segmentTitle");
  }

  if (block.presentation === "segmentTitle" || block.presentation === "sectionTitle") {
    return normalizeGemaraTitleBlock(block, block.presentation);
  }

  if (block.presentation !== "instructions") {
    return block;
  }

  if (/^הזמנה\s+ללמידה$/u.test(text)) {
    return {
      ...block,
      text: "",
      formattedHtml: "",
      renderWhenEmpty: false,
    };
  }

  if (/^חלק\s+[א-ת](?:\s|$)/u.test(text)) {
    return normalizeGemaraTitleBlock(block, "segmentTitle");
  }

  if (
    /^(?:נושא\s+הסוגיה|משמעות\s+המילה|מבנה\s+הסוגיה|מהלך\s+הסוגיה|הבנת\s+מהלך\s+הסוגיה|פירוש\s+רש["״']?י|תזכורת)(?:\s|[:：]|$)/u.test(text)
  ) {
    return normalizeGemaraTitleBlock(block, "sectionTitle");
  }

  return { ...block, kind: "body", presentation: "pageBody" };
}

function normalizeGemaraLessonFlow(pages: ParsedPage[]): ParsedPage[] {
  return pages.map((page) => ({
    ...page,
    contentBlocks: [...page.contentBlocks],
    questions: page.questions.map((question, index) => ({
      ...question,
      questionNumber: index + 1,
    })),
  }));
}

function isStandaloneGemaraQuotation(text: string): boolean {
  const normalized = normalizeText(text);
  return (
    normalized.length >= 18 &&
    /^(?:["“״]|''|׳׳)/u.test(normalized) &&
    /(?:["”״]|''|׳׳)[.!?]?$/u.test(normalized)
  );
}

function quoteGemaraSourceText(value: string): string {
  const text = normalizeText(value);
  if (!text) {
    return text;
  }

  const startsWithQuotationMark = /^(?:["“״]|''|׳׳)/u.test(text);
  const endsWithQuotationMark = /(?:["”״]|''|׳׳)[.!?…]?$/u.test(text);
  if (startsWithQuotationMark && endsWithQuotationMark) {
    return text;
  }

  return `“${text.replace(/^["“״]|["”״]$/gu, "").trim()}”`;
}

function splitRashiAttributionAndQuotation(block: ContentBlock): ContentBlock[] | null {
  const text = normalizeText(block.text);
  if (!/רש["״']?י/u.test(text)) {
    return null;
  }

  const match = text.match(
    /^(?<attribution>.+?(?:(?:מסביר|כותב|מפרש)\s*)?[:：])\s*(?<quotation>\S[\s\S]*)$/u,
  );
  const attribution = normalizeText(match?.groups?.attribution);
  const quotation = quoteGemaraSourceText(match?.groups?.quotation ?? "");
  if (!attribution || !quotation) {
    return null;
  }

  return [
    {
      ...block,
      kind: "body",
      presentation: "pageBody",
      mergeBehavior: "separate",
      text: attribution,
      formattedHtml: promptHtml(attribution),
      tooltips: undefined,
      embeddedImages: undefined,
    },
    {
      ...block,
      kind: "source",
      presentation: "earlyCommentary",
      mergeBehavior: "separate",
      text: quotation,
      formattedHtml: promptHtml(quotation),
    },
  ];
}

function applyGemaraSourcePresentations(blocks: ContentBlock[]): ContentBlock[] {
  return blocks.flatMap((block) => {
    const text = normalizeText(block.text);
    if (block.kind === "title") {
      return block;
    }

    const rashiQuotationBlocks = splitRashiAttributionAndQuotation(block);
    if (rashiQuotationBlocks) {
      return rashiQuotationBlocks;
    }

    if (
      block.presentation === "scripture" ||
      block.presentation === "mishnaSource" ||
      block.presentation === "earlyCommentary" ||
      block.presentation === "lateCommentary" ||
      block.presentation === "styledText"
    ) {
      return block;
    }

    if (isStandaloneGemaraQuotation(text)) {
      return {
        ...block,
        kind: "source",
        presentation: "mishnaSource",
        mergeBehavior: "separate",
      };
    }

    return block;
  });
}

function normalizeGemaraPage(page: ParsedPage): ParsedPage {
  const normalizedBlocks = applyGemaraSourcePresentations(
    page.contentBlocks.map(normalizeGemaraContentBlock),
  );
  const overviewStartIndex = normalizedBlocks.findIndex((block) =>
    /^בשיעור\s+היום\s+נלמד/u.test(normalizeText(block.text)),
  );
  const lessonBodyStartIndex = overviewStartIndex >= 0
    ? normalizedBlocks.findIndex(
        (block, index) => index > overviewStartIndex && /^צוללים\s+לגמרא$/u.test(normalizeText(block.text)),
      )
    : -1;
  const studentBlocks = overviewStartIndex >= 0 && lessonBodyStartIndex > overviewStartIndex
    ? [
        ...normalizedBlocks.slice(0, overviewStartIndex),
        ...normalizedBlocks.slice(lessonBodyStartIndex),
      ]
    : normalizedBlocks;

  const questions = page.questions.map(normalizeGemaraQuestion);
  const visibleStudentBlocks = studentBlocks
    .filter(
      (block) =>
        block.renderWhenEmpty === true ||
        normalizeText(block.text).length > 0 ||
        (block.embeddedImages?.length ?? 0) > 0,
    );
  const isTrueFalseReviewPage = questions.length > 0 && questions.every((question) => {
    if (/(?:נכון|לא\s+נכון)/u.test(question.questionType ?? "")) {
      return true;
    }
    const pairs = question.parsed.pairs ?? [];
    return pairs.length > 0 && pairs.every((pair) =>
      /^(?:נכון|לא\s+נכון)$/u.test(normalizeText(pair.left)),
    );
  });
  const hasReadableStudentText = visibleStudentBlocks.some(
    (block) => normalizeText(block.text).length > 0,
  );
  const reviewTransition = {
        kind: "body" as const,
        presentation: "pageBody" as const,
        mergeBehavior: "separate" as const,
        text: "בדיקת הבנה: סמנו אם כל אחד ממשפטי הסיכום נכון או לא נכון. חזרו לדף הגמרא במקרה הצורך.",
        formattedHtml: "<p>בדיקת הבנה: סמנו אם כל אחד ממשפטי הסיכום נכון או לא נכון. חזרו לדף הגמרא במקרה הצורך.</p>",
      };
  const contentBlocks = !hasReadableStudentText && isTrueFalseReviewPage
    ? [...visibleStudentBlocks, reviewTransition]
    : visibleStudentBlocks;

  return {
    ...page,
    contentBlocks,
    questions,
  };
}

function extractGemaraLessonDescription(pages: ParsedPage[]): string | null {
  for (const page of pages) {
    const blocks = page.contentBlocks.map((block) => normalizeGemaraContentBlock(block));
    const startIndex = blocks.findIndex((block) =>
      /^בשיעור\s+היום\s+נלמד/u.test(normalizeText(block.text)),
    );
    if (startIndex < 0) {
      continue;
    }
    const endIndex = blocks.findIndex(
      (block, index) => index > startIndex && /^צוללים\s+לגמרא$/u.test(normalizeText(block.text)),
    );
    const overviewBlocks = blocks.slice(startIndex, endIndex > startIndex ? endIndex : undefined);
    const description = overviewBlocks
      .map((block, index) => {
        const text = normalizeText(block.text);
        return index === 0 ? text.replace(/^בשיעור\s+היום\s+נלמד\s*/u, "") : text;
      })
      .filter(Boolean)
      .join(" ")
      .replace(/\s+([,.!?;:])/gu, "$1")
      .trim();
    if (description) {
      return description;
    }
  }
  return null;
}

/**
 * The companion Talmud is used by Gemara lessons. Their Word sources often
 * reuse the worksheet-intro marker inside student content. Keep the examiner
 * introduction separate and render those markers as ordinary learning
 * headings instead of duplicating the "what we will learn" banner.
 */
export function normalizeCompanionLessonContent(
  parsed: ParsedLesson,
  input: LessonCompanionSource | null | undefined,
): ParsedLesson {
  if (!normalizeLessonCompanionSource(input)) {
    return parsed;
  }

  const description = extractGemaraLessonDescription(parsed.pages);
  const pages = normalizeGemaraLessonFlow(parsed.pages.map(normalizeGemaraPage));
  return {
    ...parsed,
    meta: {
      ...parsed.meta,
      ...(description ? { description } : {}),
    },
    pages,
    ...(parsed.lessons
      ? {
          lessons: parsed.lessons.map((lesson) => ({
            ...lesson,
            pages: normalizeGemaraLessonFlow(lesson.pages.map(normalizeGemaraPage)),
          })),
        }
      : {}),
  };
}

export function buildLessonCompanionSourceHtml(
  input: LessonCompanionSource | null | undefined,
): string {
  const source = normalizeLessonCompanionSource(input);
  if (!source) {
    return "";
  }

  const title = escapeHtml(source.title);
  const reference = source.reference ? escapeHtml(source.reference) : "";
  const url = escapeHtml(source.url);

  return [
    '<aside data-word-companion-source="modular-talmud" dir="rtl" style="font-family:\'Assistant\',Arial,sans-serif;width:100%;max-width:100%;margin:0 0 18px;box-sizing:border-box;direction:rtl;text-align:right;background:#FFFFFF;border:1px solid #D9B99B;border-radius:10px;overflow:hidden;">',
    '  <div style="display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;width:100%;padding:14px 18px;background:#FCF8F2;border-bottom:1px solid #D9B99B;box-sizing:border-box;">',
    '    <div style="min-width:0;flex:1 1 260px;display:grid;gap:3px;overflow-wrap:anywhere;">',
    `      <strong style="font-size:1.125rem;line-height:1.4;color:#7C3D12;">${title}</strong>`,
    reference
      ? `      <span style="font-size:.92rem;line-height:1.45;color:#604735;">הקטע לשיעור: ${reference}</span>`
      : '      <span style="font-size:.92rem;line-height:1.45;color:#604735;">בחרו את המסכת והדף בתלמוד המדורג.</span>',
    '      <span style="font-size:.88rem;line-height:1.45;color:#6B5849;">דף הגמרא מוצג כאן לצד השאלות. אפשר לפתוח אותו גם במסך מלא.</span>',
    "    </div>",
    `    <a href="${url}" target="_blank" rel="noopener noreferrer" aria-label="פתיחת דף הגמרא במסך מלא" style="display:inline-flex;flex:0 1 auto;align-items:center;justify-content:center;min-height:44px;max-width:100%;padding:10px 18px;background:#7C3D12;color:#fff!important;border:1px solid #7C3D12;border-radius:6px;box-sizing:border-box;text-decoration:none!important;font-size:1rem;font-weight:700;line-height:1.4;text-align:center;white-space:normal;"><span>פתיחה במסך מלא</span></a>`,
    "  </div>",
    '  <div data-word-companion-frame-viewport="scaled" style="container-type:inline-size;display:block;width:100%;max-width:100%;height:72vh;height:clamp(420px,72dvh,900px);overflow:hidden;background:#FFFFFF;box-sizing:border-box;direction:ltr;text-align:left;">',
    `    <iframe src="${url}" title="דף הגמרא בתלמוד המדורג" loading="eager" referrerpolicy="strict-origin-when-cross-origin" allow="fullscreen" allowfullscreen style="display:block;width:1280px;max-width:none;height:calc(clamp(420px,72dvh,900px) / min(1, calc(100cqw / 1280px)));min-height:0;margin:0;border:0;background:#FFFFFF;box-sizing:border-box;zoom:min(1, calc(100cqw / 1280px));"></iframe>`,
    "  </div>",
    "</aside>",
  ].filter(Boolean).join("\n");
}

export function prependLessonCompanionSourceHtml(
  contentHtml: string,
  input: LessonCompanionSource | null | undefined,
): string {
  const companionHtml = buildLessonCompanionSourceHtml(input);
  if (!companionHtml || contentHtml.includes('data-word-companion-source="modular-talmud"')) {
    return contentHtml;
  }

  const learningContent = contentHtml.trim() || "<p><br></p>";
  return [
    '<section data-word-companion-layout="embedded-source" dir="rtl" style="display:grid;grid-template-columns:minmax(0,1fr);gap:18px;width:100%;box-sizing:border-box;direction:rtl;text-align:right;">',
    `  <div dir="rtl" style="width:100%;min-width:0;direction:rtl;text-align:right;">${companionHtml}</div>`,
    `  <div dir="rtl" style="width:100%;min-width:0;direction:rtl;text-align:right;">${learningContent}</div>`,
    "</section>",
  ].join("\n");
}
