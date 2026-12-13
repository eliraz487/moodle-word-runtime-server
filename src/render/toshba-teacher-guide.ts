import type { MoodleTeacherGuideChapter } from "./moodle-teacher-guide-book";

export const TOSHBA_TEACHER_GUIDE_TEMPLATE = {
  id: "toshba-teacher-guide-v2",
  fontFamily: "'Assistant','Segoe UI',Arial,sans-serif",
  bodySize: "1.125rem",
  textColor: "#24343D",
  secondaryColor: "#17635A",
} as const;

export type TeacherGuideAchievement = {
  id: string;
  label: string;
  sourceUrl: string;
  objective: string;
  evidence: string;
  questionNumbers: number[];
  basis?: "source" | "proposed";
  sourceFocus?: string;
};

export type TeacherGuideTask = {
  number: number;
  typeLabel: string;
  prompt: string;
  answerKind: "key" | "example" | "assessment" | "discussion";
  answers: string[];
  orderedAnswers?: boolean;
  answerRows?: Array<{ label: string; value: string }>;
  evaluation: string[];
  achievementIds: string[];
};

export type ToshbaTeacherGuideInput = {
  discipline: "משנה" | "גמרא";
  unitName: string;
  lessonName: string;
  worksheetUrl: string;
  imageUrl?: string;
  accentColor?: string;
  durationMinutes?: number;
  sources: string[];
  overview: string[];
  concepts: Array<{ term: string; explanation: string }>;
  notes: string[];
  references?: Array<{ label: string; url: string }>;
  pedagogyUrl: string;
  mappingStatus: "proposed" | "source" | "mixed";
  achievements: TeacherGuideAchievement[];
  stages: Array<{ title: string; pages: string; minutes?: number; action: string; evidence: string }>;
  pages: Array<{ number: number; title: string; tasks: TeacherGuideTask[] }>;
};

const escape = (value: string): string => String(value)
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");

function httpsUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("Teacher guide links require credential-free HTTPS URLs.");
  return escape(url.href);
}

const paragraphs = (values: string[]): string => values.map(value =>
  `<p style="margin:0 0 10px;white-space:pre-line;overflow-wrap:anywhere;">${escape(value)}</p>`).join("");
const list = (values: string[]): string => `<ul style="margin:8px 0 0;padding-inline-start:22px;">${values.map(value => `<li style="margin:0 0 6px;">${escape(value)}</li>`).join("")}</ul>`;

export function buildToshbaTeacherGuideChapters(input: ToshbaTeacherGuideInput): MoodleTeacherGuideChapter[] {
  const accent = input.accentColor ?? "#983107";
  if (!/^#[0-9a-f]{6}$/iu.test(accent)) throw new Error("Invalid teacher guide accent color.");
  if (!input.lessonName.trim() || !input.unitName.trim()) throw new Error("Teacher guide lesson and unit names are required.");
  if (!["proposed", "source", "mixed"].includes(input.mappingStatus)) throw new Error("Unknown teacher guide mapping status.");
  if (input.durationMinutes !== undefined) {
    if (!Number.isInteger(input.durationMinutes) || input.durationMinutes <= 0 || input.stages.some(stage => !Number.isInteger(stage.minutes) || (stage.minutes ?? 0) <= 0)) throw new Error("Teacher guide durations must be positive whole minutes.");
    if (input.stages.reduce((sum, stage) => sum + (stage.minutes ?? 0), 0) !== input.durationMinutes) throw new Error("Teacher guide stage durations must equal lesson duration.");
  } else if (input.stages.some(stage => stage.minutes !== undefined)) {
    throw new Error("Provide lesson duration when timing teaching stages.");
  }
  if (new Set(input.pages.map(page => page.number)).size !== input.pages.length || input.pages.some(page => !Number.isInteger(page.number) || page.number < 1)) throw new Error("Teacher guide page numbers must be positive and unique.");
  const skills = new Map(input.achievements.map(skill => [skill.id, skill]));
  if (skills.size !== input.achievements.length) throw new Error("Duplicate achievement id.");
  const tasks = input.pages.flatMap(page => page.tasks);
  const numbers = new Set(tasks.map(task => task.number));
  if (numbers.size !== tasks.length || tasks.some(task => !Number.isInteger(task.number) || task.number < 1)) throw new Error("Teacher guide task numbers must be positive and unique.");
  for (const task of tasks) {
    if (!task.prompt.trim() || !task.answers.some(answer => answer.trim()) && !task.answerRows?.length) throw new Error("Every teacher guide task needs a prompt and an answer or assessment guidance.");
    if (task.achievementIds.some(id => !skills.has(id))) throw new Error("Unknown teacher guide achievement.");
  }
  for (const skill of skills.values()) {
    if (skill.questionNumbers.some(number => !numbers.has(number))) throw new Error("Achievement references an absent task.");
  }
  const heading = (text: string): string => `<h2 style="font-size:1.375rem;line-height:1.4;margin:0 0 18px;color:#24343D;font-weight:800;">${escape(text)}</h2>`;
  const section = (title: string, body: string): string => `<section style="margin:0 0 34px;">${heading(title)}${body}</section>`;
  const link = (href: string, text: string): string => `<a href="${httpsUrl(href)}" target="_blank" rel="noopener noreferrer" style="color:#17635A;text-decoration:underline;text-underline-offset:3px;">${escape(text)}</a>`;
  const worksheetLink = `<a href="${httpsUrl(input.worksheetUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:10px 18px;background:${accent};color:#fff!important;text-decoration:none;border-radius:4px;font-size:1.125rem;font-weight:700;">פתיחת השיעור</a>`;
  const shell = (title: string, body: string, opening = false): string => `<article class="toshba-teacher-guide" data-guide-template="${TOSHBA_TEACHER_GUIDE_TEMPLATE.id}" dir="rtl" style="direction:rtl;text-align:right;box-sizing:border-box;width:100%;max-width:900px;margin:0 auto;padding-inline:clamp(0px,calc(80px - 12.5vw),24px);color:#24343D;font-family:${TOSHBA_TEACHER_GUIDE_TEMPLATE.fontFamily};font-size:1.125rem;line-height:1.7;overflow-wrap:anywhere;">
    <link href="https://fonts.googleapis.com/css2?family=Assistant:wght@400;600;700;800&amp;display=swap" rel="stylesheet">
    <header style="margin:0 0 22px;padding:4px 0 12px;">
      <p style="margin:0 0 10px;color:#52636B;font-size:1rem;">${escape(input.discipline)} · ${escape(input.unitName)}</p>
      <div style="display:flex;align-items:center;gap:18px;">
        <div style="flex:1;min-width:0;">
          <h1 style="margin:0 0 6px;font-size:1.75rem;font-weight:800;line-height:1.4;color:#24343D;">${escape(title)}</h1>
          <p style="margin:0;color:${accent};font-size:1.25rem;font-weight:600;">${escape(input.lessonName)}</p>
        </div>
        ${opening && input.imageUrl ? `<img src="${httpsUrl(input.imageUrl)}" alt="${escape(input.unitName)}" width="72" height="72" style="display:block;width:72px;height:72px;object-fit:contain;flex:0 0 72px;">` : ""}
      </div>
    </header>
    ${body}
  </article>`;

  const overview = shell("מדריך למורה",
    `<div style="display:flex;flex-wrap:wrap;gap:24px 30px;margin:0 0 34px;align-items:flex-start;">
      <section style="flex:3 1 340px;min-width:0;">${heading("מה לומדים")}${paragraphs(input.overview)}
        ${input.durationMinutes !== undefined ? `<p style="margin:14px 0;"><strong>משך השיעור:</strong> ${input.durationMinutes} דקות</p>` : ""}<div style="margin-top:20px;">${worksheetLink}</div>
      </section>
      <aside style="flex:2 1 240px;min-width:0;background:#F1F5F3;padding:20px;box-sizing:border-box;">${heading("המקורות הנלמדים")}${list(input.sources)}</aside>
    </div>` +
    section("מושגי מפתח", `<dl style="margin:0;">${input.concepts.map((item, i) => `<div style="display:flex;flex-wrap:wrap;gap:4px 18px;padding:12px 14px;background:${i % 2 ? "#F5F7F6" : "transparent"};"><dt style="font-weight:700;flex:1 1 160px;color:#17635A;">${escape(item.term)}</dt><dd style="margin:0;flex:3 1 310px;">${escape(item.explanation)}</dd></div>`).join("")}</dl>`) +
    section("דגשים לפני ההוראה", list(input.notes)) +
    (input.references?.length ? `<footer style="margin-top:30px;padding:18px 0;">${heading("מקורות המדריך")}<ul style="margin:0;padding-inline-start:22px;">${input.references.map(reference => `<li style="margin:0 0 8px;">${link(reference.url, reference.label)}</li>`).join("")}</ul></footer>` : ""), true);

  const mappingNote = input.mappingStatus === "mixed"
    ? "בקובץ המורה מופיעים במפורש הישגים 1–3 וערכים, ובהמשך מופיעות מיומנויות נוספות והנחיות לניתוח מבנה המשנה. להלן נשמר המוקד שנכתב במקור, ולצדו הצעת יישום במשימות המעודכנות. שיוכים משלימים מצוינים כהצעה ולא כקביעה חדשה של משרד החינוך."
    : input.mappingStatus === "proposed"
    ? "שמות תחומי ההישגים מפנים למסגרת משרד החינוך. שיוך המשימות, הראיות להערכה וחלוקת הזמן המוצעים כאן הם הצעת תכנון לשיעור זה, ולא הנחיה חדשה של המשרד."
    : "מיפוי ההישגים מבוסס על הסימונים בקובץ המורה. אפשר לעיין במסגרת משרד החינוך דרך הקישורים לכל תחום.";
  const pedagogy = shell("הישגים ומהלך הוראה",
    section("מהלך הוראה מוצע", `<ol style="list-style:none;margin:0;padding:0;">${input.stages.map((stage, i) => `<li data-guide-stage="${i + 1}" style="display:flex;gap:16px;margin:0 0 22px;">
      <span aria-hidden="true" style="flex:0 0 34px;font-size:1.5rem;line-height:1.3;font-weight:700;color:${accent};">${String(i + 1).padStart(2, "0")}</span>
      <div style="min-width:0;flex:1;"><h3 style="font-size:1.25rem;margin:0 0 2px;font-weight:800;color:#24343D;">${escape(stage.title)}</h3>
        <p style="color:#17635A;margin:0 0 8px;">עמודים ${escape(stage.pages)}${stage.minutes !== undefined ? ` · ${stage.minutes} דקות` : ""}</p>${paragraphs([stage.action])}
        <p style="margin:0;color:#52636B;"><strong>בדיקת הבנה:</strong> ${escape(stage.evidence)}</p>
      </div></li>`).join("")}</ol>`) +
    section("מפת ההישגים", input.achievements.map((skill, i) => `<section id="achievement-${escape(skill.id)}" data-guide-achievement="${escape(skill.id)}" style="padding:18px 16px;background:${i % 2 ? "#F3F6F4" : "transparent"};">
      <h3 style="font-size:1.125rem;line-height:1.5;margin:0 0 12px;color:#17635A;font-weight:800;">${escape(skill.label)}</h3>
      <div style="display:flex;flex-wrap:wrap;gap:12px 26px;">
        <div style="flex:1 1 260px;min-width:0;"><strong style="display:block;margin-bottom:4px;">מטרת ההוראה</strong>${paragraphs([skill.objective])}</div>
        <div style="flex:1 1 260px;min-width:0;"><strong style="display:block;margin-bottom:4px;">מה מחפשים במענה</strong>${paragraphs([skill.evidence])}</div>
      </div>
      <p style="margin:8px 0;color:#52636B;">משימות בשיעור: <bdi dir="ltr">${skill.questionNumbers.join(", ")}</bdi></p>
      <details style="margin-top:10px;"><summary style="cursor:pointer;color:#17635A;padding:6px 0;">${skill.basis === "proposed" ? "שיוך משלים מוצע ואסמכתה" : "המקור והאסמכתה"}</summary>
        <div style="padding:10px 0;">${skill.sourceFocus ? paragraphs([skill.sourceFocus]) : ""}${link(skill.sourceUrl, "התחום במסגרת הרשמית")}</div>
      </details>
    </section>`).join("")) +
    `<details style="background:#F1F5F3;padding:16px 20px;"><summary style="cursor:pointer;font-weight:700;">המסגרת הפדגוגית ומקור המיפוי</summary><div style="padding-top:14px;">${paragraphs([mappingNote])}${link(input.pedagogyUrl, "למסגרת ההישגים בהוראת המשנה במשרד החינוך")}</div></details>`);

  const answerLabels = { key: "מפתח תשובה", example: "תשובה לדוגמה", assessment: "דגשים להערכה", discussion: "כיוון אפשרי לדיון" } as const;
  const pagesWithTasks = input.pages.filter(page => page.tasks.length > 0);
  const answers = shell("תשובות והכוונה למורה",
    `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:12px 24px;margin-bottom:22px;">${worksheetLink}<p style="margin:0;color:#52636B;">${pagesWithTasks.length} עמודים · ${tasks.length} משימות</p></div>
    <p style="margin:0 0 24px;">מפתחות השאלות הסגורות תואמים לדף העבודה. תשובות לדוגמה וכיוונים לדיון אינם נוסח מחייב: יש לקבל גם תשובות אחרות המנומקות ומבוססות על המקורות.</p>
    <nav aria-label="עמודי השיעור" style="display:flex;flex-wrap:wrap;gap:8px 22px;padding:8px 0;margin-bottom:16px;">${pagesWithTasks.map(page => `<a href="#guide-page-${page.number}" style="color:#17635A;text-decoration:underline;text-underline-offset:4px;padding:6px 0;">עמוד ${page.number}</a>`).join("")}</nav>` +
    pagesWithTasks.map(page => `<section id="guide-page-${page.number}" data-guide-page="${page.number}" style="margin:32px 0 0;scroll-margin-top:90px;">
      <div style="padding:14px 16px;margin:0 0 8px;background:#EDF2F0;">${heading(`עמוד ${page.number}: ${page.title}`)}</div>
      ${page.tasks.map(task => {
        const [firstLine, ...remaining] = task.prompt.split("\n").filter(Boolean);
        const answerBody = `${task.orderedAnswers ? `<ol style="margin:0;padding-inline-start:24px;">${task.answers.map(answer => `<li style="margin:0 0 8px;">${escape(answer)}</li>`).join("")}</ol>` : paragraphs(task.answers)}
          ${task.answerRows?.length ? `<dl style="margin:0;">${task.answerRows.map(row => `<div style="display:flex;flex-wrap:wrap;gap:4px 18px;margin:0 0 12px;"><dt style="font-weight:700;flex:1 1 160px;">${escape(row.label)}</dt><dd style="margin:0;flex:3 1 300px;">${escape(row.value)}</dd></div>`).join("")}</dl>` : ""}`;
        return `<details class="teacher-guide-task" data-guide-task="${task.number}" data-answer-kind="${task.answerKind}" style="padding:0 6px;margin:0 0 8px;">
          <summary style="cursor:pointer;padding:15px 0;line-height:1.7;">
            <span style="font-weight:700;">${task.number}. ${escape(firstLine)}</span>
            <span style="display:block;color:#52636B;font-weight:400;padding-inline-start:20px;font-size:1rem;">${escape(task.typeLabel)}</span>
          </summary>
          <div style="padding:0 12px 22px;">
            ${remaining.length ? `<div style="margin:0 0 16px;">${paragraphs(remaining)}</div>` : ""}
            <div data-guide-answer style="padding:${task.answerKind === "example" ? "16px 18px" : "6px 0"};background:${task.answerKind === "example" ? "#F1F7F4" : "transparent"};box-sizing:border-box;">
              <h3 style="font-size:1.125rem;line-height:1.5;margin:0 0 10px;color:#17635A;font-weight:800;">${answerLabels[task.answerKind]}</h3>${answerBody}
            </div>
            ${task.evaluation.length ? `<div style="margin-top:14px;"><strong>נקודות להערכה</strong>${list(task.evaluation)}</div>` : ""}
            <p style="margin:12px 0 0;color:#52636B;">תחומי הישג: ${task.achievementIds.map(id => escape(skills.get(id)!.label)).join(" · ")}</p>
          </div>
        </details>`;
      }).join("")}
    </section>`).join(""));

  return [
    { title: "מדריך למורה", contentHtml: overview, questionCount: 0 },
    { title: "הישגים ומהלך הוראה", contentHtml: pedagogy, questionCount: 0 },
    { title: "תשובות והכוונה למורה", contentHtml: answers, questionCount: tasks.length },
  ];
}
