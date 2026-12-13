import { JSDOM } from "jsdom";

export type MoodleTeacherGuideLesson = {
  lessonName: string;
  moduleXml?: string;
  worksheetUrl: string;
};

export type MoodleTeacherGuideChapter = {
  contentHtml: string;
  questionCount: number;
  title: string;
};

export type MoodleTeacherGuideDesignProfile = "default" | "gemara";

type TeacherGuideQuestion = {
  answers: string[];
  note: string | null;
  options: string[];
  prompt: string;
  type: string;
};

const ASSISTANT_FONT =
  '<link href="https://fonts.googleapis.com/css2?family=Assistant:wght@400;700;800&display=swap" rel="stylesheet">';
const BASE_FONT = "font-family:'Assistant','Segoe UI',Arial,sans-serif;font-size:1.125rem;line-height:1.7;";
const QUESTION_ICONS = {
  default: "https://lomdot.education.gov.il/sulamot/tenlamilim/questionmark.png",
  essay: "https://lomdot.education.gov.il/sulamot/tenlamilim/pencil.png",
  fill: "https://lomdot.education.gov.il/sulamot/tenlamilim/cloze.png",
  match: "https://lomdot.education.gov.il/sulamot/tenlamilim/match.png",
  marker: "https://lomdot.education.gov.il/sulamot/tenlamilim/mark.png",
} as const;

function normalizeText(value: string | null | undefined): string {
  return String(value ?? "").replace(/\u00a0/gu, " ").replace(/\s+/gu, " ").trim();
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function hasVisibleHtml(value: string | null | undefined): boolean {
  const dom = new JSDOM(`<body>${String(value ?? "")}</body>`);
  return Boolean(normalizeText(dom.window.document.body.textContent));
}

function directChildren(node: Element, tagName: string): Element[] {
  return Array.from(node.children).filter(
    (child) => child.tagName.toLowerCase() === tagName.toLowerCase(),
  );
}

function directChild(node: Element, tagName: string): Element | null {
  return directChildren(node, tagName)[0] ?? null;
}

function nestedText(node: Element, path: string[]): string {
  let current: Element | null = node;
  for (const part of path) {
    current = current ? directChild(current, part) : null;
    if (!current) {
      return "";
    }
  }
  return current.textContent?.trim() ?? "";
}

function sanitizeContentHtml(value: string, prompt = false): string {
  const dom = new JSDOM(`<body>${value}</body>`);
  const documentValue = dom.window.document;
  const body = documentValue.body;
  body.querySelectorAll("script, style").forEach((node) => node.remove());
  body
    .querySelectorAll("img[src*='lomdot.education.gov.il/sulamot/tenlamilim/']")
    .forEach((node) => node.remove());
  body
    .querySelectorAll("img[src*='@@PLUGINFILE@@']")
    .forEach((node) => node.remove());

  if (prompt) {
    const numberedStrong = Array.from(body.querySelectorAll("strong")).find((node) =>
      /^\s*\d+[.)]\s*$/u.test(normalizeText(node.textContent)),
    );
    const numberedContent = numberedStrong?.nextElementSibling;
    if (numberedContent && hasVisibleHtml(numberedContent.innerHTML)) {
      body.innerHTML = numberedContent.innerHTML;
    } else {
      const flexContent = Array.from(body.querySelectorAll("div")).find((node) => {
        const style = node.getAttribute("style") ?? "";
        return /flex\s*:\s*1/iu.test(style)
          && /min-width\s*:\s*0/iu.test(style)
          && hasVisibleHtml(node.innerHTML);
      });
      if (flexContent) {
        body.innerHTML = flexContent.innerHTML;
      }
    }
  }

  body.querySelectorAll("*").forEach((node) => {
    for (const attribute of Array.from(node.attributes)) {
      if (
        /^on/iu.test(attribute.name)
        || attribute.name === "class"
        || attribute.name === "id"
        || attribute.name === "style"
        || attribute.name.startsWith("data-")
      ) {
        node.removeAttribute(attribute.name);
      }
    }
  });
  return body.innerHTML.trim();
}

function uniqueHtml(values: string[]): string[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    if (!hasVisibleHtml(value)) {
      return false;
    }
    const key = normalizeText(new JSDOM(`<body>${value}</body>`).window.document.body.textContent);
    if (!key || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function bracketAnswers(promptHtml: string): string[] {
  const text = new JSDOM(`<body>${promptHtml}</body>`).window.document.body.textContent ?? "";
  return uniqueHtml(
    Array.from(text.matchAll(/\[([^\[\]]+)\]/gu)).map((match) => {
      const value = normalizeText(match[1]).replace(/^=/u, "").split(/~=|=/u)[0]?.trim() ?? "";
      return escapeHtml(value);
    }),
  );
}

export function parseTeacherGuideQuestions(moduleXml: string): TeacherGuideQuestion[] {
  if (!moduleXml.trim()) {
    return [];
  }

  const documentValue = new JSDOM(moduleXml, { contentType: "text/xml" }).window.document;
  const questions: TeacherGuideQuestion[] = [];
  for (const questionNode of Array.from(documentValue.querySelectorAll("quiz > question"))) {
    const type = normalizeText(questionNode.getAttribute("type")).toLowerCase();
    if (!type || type === "category" || type === "description") {
      continue;
    }

    const prompt = nestedText(questionNode, ["questiontext", "text"]);
    if (!hasVisibleHtml(prompt)) {
      continue;
    }

    const question: TeacherGuideQuestion = {
      answers: [],
      note: null,
      options: [],
      prompt: sanitizeContentHtml(prompt, true),
      type,
    };

    if (/^(?:match|matching|ddmatch)$/u.test(type)) {
      question.answers = directChildren(questionNode, "subquestion").flatMap((subquestion) => {
        const left = nestedText(subquestion, ["text"]);
        const answer = directChild(subquestion, "answer");
        const right = answer ? nestedText(answer, ["text"]) : "";
        if (!hasVisibleHtml(left) && !hasVisibleHtml(right)) {
          return [];
        }
        return [
          `<strong>${sanitizeContentHtml(left)}</strong> – ${sanitizeContentHtml(right)}`,
        ];
      });
      questions.push(question);
      continue;
    }

    const answers = directChildren(questionNode, "answer")
      .map((answer, index) => ({
        fraction: Number.parseFloat(answer.getAttribute("fraction") ?? "0") || 0,
        html: sanitizeContentHtml(nestedText(answer, ["text"])),
        index,
      }))
      .filter((answer) => hasVisibleHtml(answer.html));

    if (/^(?:multichoice|truefalse)$/u.test(type)) {
      question.options = uniqueHtml(answers.map((answer) => answer.html));
      question.answers = uniqueHtml(
        answers.filter((answer) => answer.fraction > 0).map((answer) => answer.html),
      );
    } else if (type === "ordering") {
      question.answers = uniqueHtml(
        answers
          .slice()
          .sort((left, right) => left.fraction - right.fraction || left.index - right.index)
          .map((answer) => answer.html),
      );
    } else if (/^(?:gapfill|wordselect)$/u.test(type)) {
      question.answers = uniqueHtml([
        ...answers.filter((answer) => answer.fraction > 0).map((answer) => answer.html),
        ...bracketAnswers(prompt),
      ]);
    } else if (type === "ddwtos") {
      question.answers = uniqueHtml(
        directChildren(questionNode, "dragbox").map((dragbox) =>
          sanitizeContentHtml(nestedText(dragbox, ["text"])),
        ),
      );
    } else if (/^essay/u.test(type)) {
      question.answers = uniqueHtml(
        [
          nestedText(questionNode, ["graderinfo", "text"]),
          nestedText(questionNode, ["responsesample", "text"]),
          nestedText(questionNode, ["responsetemplate", "text"]),
          nestedText(questionNode, ["generalfeedback", "text"]),
        ].map((value) => sanitizeContentHtml(value)),
      ).slice(0, 1);
      if (question.answers.length === 0) {
        question.note = "שאלה פתוחה: יש להעריך את התשובה לפי הנימוק והראיות שהציגו התלמידים.";
      }
    } else {
      question.answers = uniqueHtml(
        answers.filter((answer) => answer.fraction > 0).map((answer) => answer.html),
      );
    }

    if (question.answers.length === 0 && !question.note) {
      question.note = "לא הוגדרה לשאלה תשובת מורה מפורשת.";
    }
    questions.push(question);
  }

  return questions;
}

function iconForQuestion(type: string): string {
  if (/^essay/u.test(type)) {
    return QUESTION_ICONS.essay;
  }
  if (/gapfill|ddwtos/u.test(type)) {
    return QUESTION_ICONS.fill;
  }
  if (/match|ordering/u.test(type)) {
    return QUESTION_ICONS.match;
  }
  if (/wordselect/u.test(type)) {
    return QUESTION_ICONS.marker;
  }
  return QUESTION_ICONS.default;
}

function answerList(values: string[]): string {
  if (values.length === 0) {
    return "";
  }
  return `<ol style="margin:8px 0 0;padding-right:22px;">${values
    .map((value) => `<li style="margin:4px 0;">${value}</li>`)
    .join("")}</ol>`;
}

function answerPanel(
  title: string,
  bodyHtml: string,
  kind: "answer" | "options",
  designProfile: MoodleTeacherGuideDesignProfile = "default",
): string {
  const palette = designProfile === "gemara"
    ? kind === "answer"
      ? { accent: "#2F6B4F", background: "#F2F8F4", border: "#BCD9C8" }
      : { accent: "#7C3D12", background: "#FCF8F2", border: "#D9B99B" }
    : kind === "answer"
      ? { accent: "#166534", background: "#f0fdf4", border: "#bbf7d0" }
      : { accent: "#1d4ed8", background: "#eff6ff", border: "#bfdbfe" };
  return `<div style="margin-top:16px;background:${palette.background};border:1px solid ${palette.border};border-right:5px solid ${palette.accent};border-radius:12px;padding:12px 16px;color:#1e293b;">
    <div style="font-weight:800;color:${palette.accent};margin-bottom:6px;">${escapeHtml(title)}</div>
    <div>${bodyHtml}</div>
  </div>`;
}

function questionTypeLabel(type: string): string {
  if (/^essay/u.test(type)) return "שאלה פתוחה";
  if (/^(?:match|matching|ddmatch)$/u.test(type)) return "התאמה";
  if (type === "ordering") return "סידור רצף";
  if (/^(?:gapfill|ddwtos)$/u.test(type)) return "השלמה";
  if (type === "wordselect") return "סימון בטקסט";
  if (type === "multichoice") return "בחירה";
  if (type === "truefalse") return "נכון או לא נכון";
  return "שאלה";
}

function styleGemaraInlineHtml(value: string): string {
  const dom = new JSDOM(`<body>${value}</body>`);
  const body = dom.window.document.body;
  body.querySelectorAll("p").forEach((node) => {
    node.setAttribute("style", "margin:0 0 8px;line-height:1.7;");
  });
  body.querySelectorAll("p:last-child").forEach((node) => {
    node.setAttribute("style", "margin:0;line-height:1.7;");
  });
  body.querySelectorAll("strong").forEach((node) => {
    node.setAttribute("style", "color:#5C2D0C;font-weight:800;");
  });
  Array.from(body.querySelectorAll("table")).forEach((node) => {
    const columnCount = Math.max(
      1,
      ...Array.from(node.querySelectorAll("tr")).map((row) => row.children.length),
    );
    const wrapper = dom.window.document.createElement("div");
    wrapper.setAttribute("style", "width:100%;max-width:100%;overflow-x:auto;margin:10px 0;box-sizing:border-box;");
    node.parentNode?.insertBefore(wrapper, node);
    wrapper.appendChild(node);
    node.setAttribute(
      "style",
      `width:100%;${columnCount > 2 ? "min-width:560px;" : ""}border-collapse:collapse;margin:0;table-layout:fixed;`,
    );
  });
  body.querySelectorAll("th, td").forEach((node) => {
    node.setAttribute("style", "border:1px solid #D9B99B;padding:8px 10px;text-align:right;vertical-align:top;overflow-wrap:anywhere;");
  });
  return body.innerHTML.trim();
}

function gemaraAnswerList(values: string[]): string {
  if (values.length === 0) return "";
  if (values.length === 1) {
    return `<div style="line-height:1.7;">${styleGemaraInlineHtml(values[0])}</div>`;
  }
  return `<ol style="margin:0;padding-right:22px;">${values
    .map((value) => `<li style="margin:0 0 6px;line-height:1.7;">${styleGemaraInlineHtml(value)}</li>`)
    .join("")}</ol>`;
}

function gemaraOptionsList(values: string[]): string {
  if (values.length === 0) return "";
  return `<div style="margin:14px 0 0;padding:0 14px 12px;border-right:2px solid #D9B99B;">
    <div style="font-size:.88rem;color:#7C3D12;font-weight:800;margin-bottom:7px;">אפשרויות בשאלה</div>
    <ol style="margin:0;padding-right:20px;display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:5px 24px;">
      ${values.map((value) => `<li style="line-height:1.65;">${styleGemaraInlineHtml(value)}</li>`).join("")}
    </ol>
  </div>`;
}

function questionCard(
  question: TeacherGuideQuestion,
  index: number,
  designProfile: MoodleTeacherGuideDesignProfile = "default",
): string {
  const options = question.options.length > 0
    ? answerPanel("אפשרויות", answerList(question.options), "options", designProfile)
    : "";
  const answerBody = question.answers.length > 0
    ? answerList(question.answers)
    : `<p style="margin:0;">${escapeHtml(question.note ?? "לא הוגדרה תשובת מורה מפורשת.")}</p>`;
  if (designProfile === "gemara") {
    const gemaraAnswerBody = question.answers.length > 0
      ? gemaraAnswerList(question.answers)
      : `<p style="margin:0;line-height:1.7;">${escapeHtml(question.note ?? "לא הוגדרה תשובת מורה מפורשת.")}</p>`;
    return `<section dir="rtl" style="width:100%;margin:0;${BASE_FONT}text-align:right;padding:22px 0;border-bottom:1px solid #E7D9CC;box-sizing:border-box;">
      <div style="display:flex;align-items:flex-start;gap:14px;">
        <div style="flex:0 0 38px;width:38px;height:34px;border-radius:4px;background:#7C3D12;color:#fff;display:flex;align-items:center;justify-content:center;font-size:.95rem;font-weight:800;">${index + 1}</div>
        <div style="flex:1;min-width:0;">
          <div style="font-size:.82rem;color:#8A6A52;font-weight:700;margin-bottom:4px;">${questionTypeLabel(question.type)}</div>
          <div style="color:#2D3436;font-weight:700;line-height:1.7;">${styleGemaraInlineHtml(question.prompt)}</div>
          ${gemaraOptionsList(question.options)}
          <div style="display:grid;grid-template-columns:minmax(88px,112px) minmax(0,1fr);gap:12px;margin-top:14px;padding:13px 15px;background:#F2F7F3;border-right:3px solid #2F6B4F;border-radius:4px;box-sizing:border-box;">
            <div style="color:#2F6B4F;font-size:.88rem;font-weight:800;">${question.answers.length > 0 ? "תשובת מורה" : "הערה למורה"}</div>
            <div style="min-width:0;color:#243D30;">${gemaraAnswerBody}</div>
          </div>
        </div>
      </div>
    </section>`;
  }
  return `<div dir="rtl" style="width:85%;margin:15px 0 40px auto;${BASE_FONT}text-align:right;overflow:visible;">
    <div style="display:block;margin-bottom:-28px;margin-right:15px;position:relative;z-index:10;">
      <div style="width:54px;height:54px;background:#fff;border-radius:50%;box-shadow:0 4px 10px rgba(0,0,0,.15);border:1px solid #f0f0f0;display:flex;align-items:center;justify-content:center;">
        <img style="width:30px;height:30px;display:inline-block;" src="${iconForQuestion(question.type)}" alt="">
      </div>
    </div>
    <div style="padding:2px;border-radius:20px;background:linear-gradient(to left,#d1d5db 0%,#f3f4f6 100%);">
      <div style="font-size:1.125rem;color:#374151;line-height:1.7;background:#f8f9fa;padding:40px 25px 25px;border-radius:18px;box-sizing:border-box;">
        <div style="display:flex;align-items:flex-start;gap:6px;">
          <strong style="color:#111827;margin-left:5px;line-height:1.7;flex:0 0 auto;">${index + 1}.</strong>
          <div style="flex:1;min-width:0;">
            <div style="font-weight:700;margin-bottom:4px;">${question.prompt}</div>
            ${options}
            ${answerPanel(question.answers.length > 0 ? "תשובת מורה" : "הערה למורה", answerBody, "answer", designProfile)}
          </div>
        </div>
      </div>
    </div>
  </div>`;
}

function chapterShell(
  contentHtml: string,
  designProfile: MoodleTeacherGuideDesignProfile = "default",
): string {
  const color = designProfile === "gemara" ? "#2D3436" : "#1e293b";
  const width = designProfile === "gemara" ? "900px" : "980px";
  return `<div dir="rtl" style="direction:rtl;text-align:right;${BASE_FONT}color:${color};max-width:${width};margin:0 auto;">
    ${ASSISTANT_FONT}
    ${contentHtml}
  </div>`;
}

function worksheetButton(
  worksheetUrl: string,
  designProfile: MoodleTeacherGuideDesignProfile = "default",
): string {
  const background = designProfile === "gemara" ? "#7C3D12" : "#2563eb";
  const radius = designProfile === "gemara" ? "6px" : "999px";
  return `<div style="display:flex;align-items:center;justify-content:flex-start;margin:0 0 18px;">
    <a href="${escapeHtml(worksheetUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-flex;align-items:center;justify-content:center;border-radius:${radius};background:${background};color:#fff;text-decoration:none;padding:10px 18px;font-weight:700;">פתיחת השיעור</a>
  </div>`;
}

function gemaraDefinitionParts(item: Element): { description: string; term: string } {
  const copy = item.cloneNode(true) as Element;
  const strong = copy.querySelector("strong");
  const term = normalizeText(strong?.textContent).replace(/[:：]$/u, "");
  strong?.remove();
  const description = copy.innerHTML.replace(/^\s*[:：–-]\s*/u, "").trim();
  return { description: styleGemaraInlineHtml(description), term };
}

function renderGemaraGuideSection(title: string, elements: Element[], index: number): string {
  const normalizedTitle = normalizeText(title);
  const bodyHtml = styleGemaraInlineHtml(elements.map((element) => element.outerHTML).join(""));
  const list = elements.find((element) => /^(?:UL|OL)$/u.test(element.tagName));
  const items = list ? Array.from(list.children).filter((child) => child.tagName === "LI") : [];
  const heading = `<div style="display:flex;align-items:baseline;gap:10px;margin:0 0 13px;">
    <span style="color:#B07745;font-size:.82rem;font-weight:800;">${String(index + 1).padStart(2, "0")}</span>
    <h2 style="font-size:1.24rem;line-height:1.45;color:#5C2D0C;margin:0;font-weight:800;">${escapeHtml(normalizedTitle.replace(/^[א-ת][.)]\s*/u, ""))}</h2>
  </div>`;

  if (/היקף/u.test(normalizedTitle)) {
    return `<section style="margin:0 0 34px;padding:18px 20px;background:#F7F1EA;border-right:4px solid #B07745;border-radius:4px;box-sizing:border-box;">
      <div style="font-size:.86rem;color:#7C3D12;font-weight:800;margin-bottom:6px;">מפת הוראה</div>
      <h2 style="font-size:1.3rem;line-height:1.4;color:#5C2D0C;margin:0 0 8px;font-weight:800;">${escapeHtml(normalizedTitle)}</h2>
      <div style="color:#493B31;">${bodyHtml}</div>
    </section>`;
  }

  if (/תקציר|מהלך/u.test(normalizedTitle) && items.length > 0) {
    return `<section style="margin:0 0 38px;">${heading}
      <div style="border-top:1px solid #D9B99B;">
        ${items.map((item, itemIndex) => `<div style="display:grid;grid-template-columns:34px minmax(0,1fr);gap:12px;padding:13px 0;border-bottom:1px solid #EDE3DA;">
          <div style="color:#7C3D12;font-weight:800;">${itemIndex + 1}</div>
          <div style="line-height:1.72;">${styleGemaraInlineHtml(item.innerHTML)}</div>
        </div>`).join("")}
      </div>
    </section>`;
  }

  if (/מיומנויות/u.test(normalizedTitle) && items.length > 0) {
    return `<section style="margin:0 0 38px;">${heading}
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(245px,1fr));gap:10px;">
        ${items.map((item) => `<div style="padding:14px 16px;background:#F5F7F5;border-top:3px solid #5E806A;border-radius:4px;line-height:1.68;">${styleGemaraInlineHtml(item.innerHTML)}</div>`).join("")}
      </div>
    </section>`;
  }

  if (/מושגים|מונחי דיון/u.test(normalizedTitle) && items.length > 0) {
    return `<section style="margin:0 0 38px;">${heading}
      <div style="border:1px solid #E4D6C8;border-radius:4px;overflow:hidden;">
        ${items.map((item, itemIndex) => {
          const parts = gemaraDefinitionParts(item);
          return `<div style="display:grid;grid-template-columns:minmax(130px,180px) minmax(0,1fr);gap:14px;padding:12px 15px;${itemIndex > 0 ? "border-top:1px solid #EDE3DA;" : ""}${itemIndex % 2 ? "background:#FCFAF7;" : "background:#fff;"}">
            <div style="color:#7C3D12;font-weight:800;">${escapeHtml(parts.term)}</div>
            <div style="line-height:1.68;">${parts.description}</div>
          </div>`;
        }).join("")}
      </div>
    </section>`;
  }

  if (/דמויות/u.test(normalizedTitle) && items.length > 0) {
    return `<section style="margin:0 0 38px;">${heading}
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:16px 24px;">
        ${items.map((item) => {
          const parts = gemaraDefinitionParts(item);
          return `<div style="padding:0 0 12px;border-bottom:2px solid #D9B99B;">
            <div style="color:#5C2D0C;font-weight:800;margin-bottom:4px;">${escapeHtml(parts.term)}</div>
            <div style="line-height:1.68;">${parts.description}</div>
          </div>`;
        }).join("")}
      </div>
    </section>`;
  }

  if (/דגשים|פדגוג/u.test(normalizedTitle) && items.length > 0) {
    return `<section style="margin:0 0 38px;padding:20px 22px;background:#F3F7F4;border-top:3px solid #5E806A;border-radius:4px;box-sizing:border-box;">${heading}
      <div>${items.map((item, itemIndex) => `<div style="display:grid;grid-template-columns:28px minmax(0,1fr);gap:10px;${itemIndex > 0 ? "margin-top:13px;padding-top:13px;border-top:1px solid #D9E4DC;" : ""}">
        <div style="color:#2F6B4F;font-weight:800;">${itemIndex + 1}.</div>
        <div style="line-height:1.7;">${styleGemaraInlineHtml(item.innerHTML)}</div>
      </div>`).join("")}</div>
    </section>`;
  }

  if (/חומרי עזר|מקורות/u.test(normalizedTitle) && items.length > 0) {
    return `<section style="margin:0 0 24px;padding-top:20px;border-top:2px solid #7C3D12;">${heading}
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px 18px;">
        ${items.map((item) => `<div style="display:grid;grid-template-columns:12px minmax(0,1fr);gap:9px;line-height:1.68;"><span style="width:8px;height:8px;margin-top:10px;background:#B07745;display:block;"></span><div>${styleGemaraInlineHtml(item.innerHTML)}</div></div>`).join("")}
      </div>
    </section>`;
  }

  return `<section style="margin:0 0 38px;">${heading}<div style="line-height:1.75;">${bodyHtml}</div></section>`;
}

function styleGemaraGuideContent(contentHtml: string, workTitle: string): string {
  const dom = new JSDOM(`<body>${contentHtml}</body>`);
  const documentValue = dom.window.document;
  documentValue.querySelectorAll("a:empty").forEach((node) => node.remove());
  documentValue.querySelectorAll("h1").forEach((node) => {
    if (/^מדריך למורה$/u.test(normalizeText(node.textContent))) node.remove();
  });

  const sections: Array<{ elements: Element[]; title: string }> = [];
  let active: { elements: Element[]; title: string } | null = null;
  for (const child of Array.from(documentValue.body.children)) {
    if (/^H[23]$/u.test(child.tagName)) {
      active = { elements: [], title: normalizeText(child.textContent) };
      sections.push(active);
    } else if (active) {
      active.elements.push(child);
    }
  }

  const header = `<header style="margin:0 0 30px;padding:4px 0 20px;border-bottom:2px solid #7C3D12;box-sizing:border-box;">
    <div style="font-size:.86rem;color:#7C3D12;font-weight:800;margin-bottom:4px;">גמרא · מדריך הוראה</div>
    <h1 style="font-size:1.8rem;line-height:1.3;color:#2D3436;margin:0 0 5px;font-weight:800;">מדריך למורה</h1>
    <div style="font-size:1.12rem;color:#604735;font-weight:700;">${escapeHtml(workTitle)}</div>
  </header>`;
  const renderedSections = sections
    .filter((section) => section.title || section.elements.length > 0)
    .map((section, index) => renderGemaraGuideSection(section.title, section.elements, index))
    .join("");
  return `${header}${renderedSections}`;
}

function gemaraAnswersHeader(lessonName: string): string {
  return `<header style="margin:0 0 18px;padding:4px 0 18px;border-bottom:2px solid #7C3D12;box-sizing:border-box;">
    <div style="font-size:.86rem;color:#7C3D12;font-weight:800;margin-bottom:4px;">גמרא | תשובון למורה</div>
    <h2 style="font-size:1.45rem;line-height:1.4;color:#2D3436;margin:0;font-weight:800;">${escapeHtml(lessonName)}</h2>
  </header>`;
}

export function buildTeacherGuideBookChapters(input: {
  designProfile?: MoodleTeacherGuideDesignProfile;
  guideContentHtml?: string;
  lessons: MoodleTeacherGuideLesson[];
  workTitle: string;
}): MoodleTeacherGuideChapter[] {
  const workTitle = normalizeText(input.workTitle);
  const designProfile = input.designProfile ?? "default";
  const sanitizedGuide = sanitizeContentHtml(input.guideContentHtml ?? "");
  const fallbackGuide = `<h2 style="font-size:1.65rem;line-height:1.25;margin:0 0 14px;font-weight:800;color:#16213a;">${escapeHtml(`מדריך למורה ${workTitle}`)}</h2>
    <p style="margin:0;">בספר זה מרוכזים מדריך המורה והתשובות לכל דפי העבודה של היצירה.</p>`;
  const chapters: MoodleTeacherGuideChapter[] = [
    {
      contentHtml: chapterShell(
        designProfile === "gemara"
          ? styleGemaraGuideContent(sanitizedGuide || fallbackGuide, workTitle)
          : sanitizedGuide || fallbackGuide,
        designProfile,
      ),
      questionCount: 0,
      title: "מדריך למורה",
    },
  ];

  input.lessons.forEach((lesson) => {
    const questions = parseTeacherGuideQuestions(lesson.moduleXml ?? "");
    const cards = questions.map((question, index) => questionCard(question, index, designProfile)).join("");
    const emptyNote = answerPanel(
      "הערה למורה",
      '<p style="margin:0;">בשיעור זה לא נמצאו שאלות שדורשות תשובון.</p>',
      "answer",
      designProfile,
    );
    const lessonName = normalizeText(lesson.lessonName);
    chapters.push({
      contentHtml: chapterShell(
        `${designProfile === "gemara" ? gemaraAnswersHeader(lessonName) : ""}${worksheetButton(lesson.worksheetUrl, designProfile)}${cards || emptyNote}`,
        designProfile,
      ),
      questionCount: questions.length,
      title: `תשובות למורה - ${lessonName}`,
    });
  });

  return chapters;
}
