import type { ParsedLesson } from "./types";
import { JSDOM } from "jsdom";

export const halachaLegacyMarkers = new Map(Object.entries({
  "[השלמת מילים]": "[השלמה עם תרמילון]", "[השלמת מילים בעזרת תרמילון]": "[השלמה עם תרמילון]",
  "[נכון לא נכון]": "[נכון או לא נכון]", "[נכון/לא נכון]": "[נכון או לא נכון]", "[נכון/ לא נכון]": "[נכון או לא נכון]",
  "[בחירה]": "[רב ברירה]", "[העלאת קובץ]": "[צירוף קובץ]", "[לוח שיתופי]": "[לוח פתקים]", "[סימון טקסט]": "[סימון מילים]",
  "[תת כותרת]": "[כותרת משנה]", "[מקור ראשוני]": "[פרשנות ראשונים]", "[מקור ראשונים]": "[פרשנות ראשונים]",
  "[מקורות ראשוניים]": "[מקור]", "[פירוש ראשונים]": "[פרשנות ראשונים]", "[מקור אחרונים]": "[פרשנות אחרונים]",
  "[פירוש אחרונים]": "[פרשנות אחרונים]", "[פרשונות אחרונים]": "[פרשנות אחרונים]", "[סידור ארועים]": "[סידור פריטים]",
  "[סידור]": "[סידור פריטים]", "[גרירה]": "[מיון]", "[מה למדנו?]": "[סיכום]", "[משימת סיכום]": "[כותרת מקטע]משימת סיכום",
  "[השלמה]": "[השלמה עם תרמילון]", "[מקור גמרא]": "[מקור]", "[איור]1": "[תמונה]", "[איור]": "[תמונה]", "[דירוג]": "[סקר]",
  "[קלפים מתהפכים]": "[טקסט]",
  "[רב־ברירה]": "[רב ברירה]", "[הקלטה והעלאת קובץ]": "[הקלטה]", "[פוסקים  אחרונים]": "[פרשנות אחרונים]",
  "[איורים]": "[תמונה]", "[אינפוגרפיקה]": "[תמונה]", "[גמרא]": "[מקור]", "[סימון]": "[סימון מילים]",
  "[עד כאן העמקה]": "[טקסט]", "[מה אפשר לעשות?]": "[כותרת מקטע]מה אפשר לעשות?",
}));

export function normalizeHalachaMarker(text: string): string | undefined {
  const page = text.match(/^\[(?:עמ[׳']|מקטע)\s*(\d+)\s*\]$/u);
  if (page) return `[עמוד ${page[1]}]`;
  if (/^\[כן\/לא\]/u.test(text)) return "[נכון או לא נכון]";
  return halachaLegacyMarkers.get(text);
}

export function isLegacyHalachaDocument(document: Document): boolean {
  const paragraphs=Array.from(document.getElementsByTagName("w:p")).map(p=>
    Array.from(p.getElementsByTagName("w:t")).map(t=>t.textContent ?? "").join("").trim(),
  );
  const metadata=paragraphs.slice(0,15).join(" ");
  if (!/(?:שפת השבת|הלכות שבת|חשמל בשבת|מלאכת מחשבת|עונג שבת|אמירה לקטן|מוקצה)/u.test(metadata)) return false;
  return paragraphs.filter(text=>normalizeHalachaMarker(text)!==undefined).length>=2;
}

export function normalizeHalachaDocumentMarkers(document: Document): void {
  for (const p of Array.from(document.getElementsByTagName("w:p"))) {
    const runs=Array.from(p.getElementsByTagName("w:t"));
    const replacement=normalizeHalachaMarker(runs.map(t=>t.textContent ?? "").join("").trim());
    if (replacement===undefined || !runs.length) continue;
    runs[0].textContent=replacement;runs.slice(1).forEach(t=>{t.textContent="";});
  }
}

const paragraphHtml = (text: string) => text.split("\n").map(line =>
  `<p>${line.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</p>`,
).join("");

export interface HalachaReadingNote { page: number; question: number; reason: string }

/** These legacy authoring conventions are normalized separately from the new template. */
export function normalizeHalachaQuestions(lesson: ParsedLesson): HalachaReadingNote[] {
  const notes: HalachaReadingNote[] = [];
  for (const page of lesson.pages) {
    page.questions = page.questions.flatMap(question => {
      const options = question.parsed.options ?? [];
      if (/סקר/u.test(question.questionType ?? "") && options.length >= 4 && options.length % 2 === 0
        && options.every((option,index) => index % 2 === 0 || /^מותר\s*\/\s*אסור$/u.test(option))) {
        notes.push({page:page.pageNumber,question:question.questionNumber,reason:"שני מקרי סקר הופרדו לשתי בחירות מותר/אסור"});
        return options.filter((_,index) => index % 2 === 0).map(scenario => {
          const text = `${question.questionText ?? ""}\n${scenario}`;
          return { ...question, questionText:text, parsed:{activityKind:"survey" as const,options:["מותר","אסור"],correctOptionIndexes:[]},
            raw:{...question.raw,promptHtml:paragraphHtml(text),paragraphs:[],optionMetadata:[]} };
        });
      }
      return [question];
    });
    page.questions.forEach((question,index) => { question.questionNumber=index+1; });
  }
  for (const page of lesson.pages) for (const block of page.contentBlocks) {
    const rows = block.text.split("\n").map(row => row.split(" | "));
    if (!block.formattedHtml && rows.length >= 2 && rows.every(row => row.length === rows[0].length && row.length >= 2)) {
      block.formattedHtml = '<table data-word-table-no-header="true"><tbody>' + rows.map(row =>
        '<tr>' + row.map(cell => `<td>${paragraphHtml(cell)}</td>`).join("") + '</tr>',
      ).join("") + '</tbody></table>';
      block.mergeBehavior = "separate";
      notes.push({page:page.pageNumber,question:0,reason:"תוכן טבלאי נשמר כתאים במקום טקסט עם מפרידים"});
    }
  }
  for (const page of lesson.pages) for (const question of page.questions) {
    const note = (reason: string) => notes.push({ page: page.pageNumber, question: question.questionNumber, reason });
    if (question.raw.responseTemplateHtml && !question.raw.responseTemplateHtml.includes("<table")) {
      const dom = new JSDOM(question.raw.responseTemplateHtml),body=dom.window.document.body;
      const first=body.firstElementChild,rest=Array.from(body.children).slice(1).map(node=>node.textContent).join("").trim();
      if (first && /^(?:ציינו|כתבו|הסבירו|פרטו|העתיקו)\s/u.test(first.textContent ?? "") && /^[_\s]+$/u.test(rest)) {
        const previousPrompt = question.raw.promptHtml ?? paragraphHtml(question.questionText ?? "");
        question.questionText = `${question.questionText ?? ""}\n${first.textContent}`;
        question.raw.promptHtml = previousPrompt + first.outerHTML;
        first.remove();question.raw.responseTemplateHtml=body.innerHTML;
        note("הוראה למענה הוצאה מתבנית התשובה והוחזרה להנחייה");
      }
      dom.window.close();
    }
    if (/סקר/u.test(question.questionType ?? "") && /^דרגו.*מהקלה לביצוע לקשה לביצוע/u.test(question.questionText ?? "") && question.parsed.options?.length) {
      question.raw.responseTemplateHtml = '<table data-word-table-no-header="true"><tbody>' + question.parsed.options.map(option =>
        `<tr><th scope="row">${paragraphHtml(option)}</th><td><p><br></p></td></tr>`,
      ).join("") + '</tbody></table>';
      question.questionType = "שאלה פתוחה";
      question.parsed = {};
      question.raw.optionMetadata = [];
      note("דירוג אישי נשמר בטבלת תשובה בלי להמציא סדר נכון");
    }
    if (/ברירה/u.test(question.questionType ?? "") && question.parsed.options?.length && !question.parsed.correctOptionIndexes?.length) {
      // No key in the source is not permission to choose a correct answer.
      question.questionType = "סקר";
      question.parsed.activityKind = "survey";
      const trailing = question.parsed.options.at(-1);
      if (trailing && /^שתפו בבחירתכם[.!]?$/u.test(trailing)) {
        question.parsed.options.pop();
        question.questionText += `\n${trailing}`;
        question.raw.promptHtml = (question.raw.promptHtml ?? "") + paragraphHtml(trailing);
      }
      note("בחירה ללא מפתח תשובות נשמרה כבחירה לא מדורגת");
    }
    if (/התאמה|נכון או לא נכון/u.test(question.questionType ?? "")) {
      const paragraphs = question.raw.paragraphs ?? [];
      const pairs: Array<{ right: string; left: string }> = [];
      const instructions = [];
      for (const paragraph of paragraphs) {
        const answer = paragraph.runs.filter(run => run.style.highlight === "yellow").map(run => run.text).join("").trim();
        if (answer && paragraph.text.trim().endsWith(answer)) {
          const right = paragraph.text.trim().slice(0, -answer.length).trim();
          if (right) pairs.push({ right, left: answer });
        } else instructions.push(paragraph);
      }
      if (pairs.length && pairs.length + (question.parsed.pairs?.length ?? 0) >= 2 && pairs.length + instructions.length === paragraphs.length) {
        const answers = [...new Set(pairs.map(pair => pair.left))].sort((a,b) => b.length-a.length);
        const previousPairs = (question.parsed.pairs ?? []).map(pair => {
          const suffix = answers.find(answer => pair.left.endsWith(answer));
          if (!suffix || suffix === pair.left) return pair;
          return { right: `${pair.right} - ${pair.left.slice(0,-suffix.length).trim()}`, left: suffix };
        });
        question.parsed.pairs = [...previousPairs, ...pairs];
        question.questionText = instructions.map(p => p.text).join("\n");
        question.raw.paragraphs = instructions;
        question.raw.promptHtml = paragraphHtml(question.questionText);
        note("זוגות הופרדו מתשובות המסומנות בצהוב");
      }
    }
    const first = question.parsed.pairs?.[0];
    if (first && (/^על פי.*סמנו/u.test(first.right) || first.right === "המלאכה האסורה" && first.left === "הפסוק המציין אותה")) {
      question.parsed.pairs!.shift();
      if (/סמנו/u.test(first.right) && !question.questionText?.includes(first.right)) {
        question.questionText = `${first.right} ${first.left}\n${question.questionText ?? ""}`;
        question.raw.promptHtml = paragraphHtml(`${first.right} ${first.left}`) + (question.raw.promptHtml ?? "");
      }
      note("הנחייה או כותרת טבלה הוצאה מזוגות ההתאמה");
    }
    if (/תרמילון/u.test(question.questionType ?? "") && !question.parsed.missingWords?.length && question.raw.embeddedImages?.length) {
      // A timeline image with free writing cannot be reconstructed as scored gaps.
      question.questionType = "שאלה פתוחה";
      note("משימת כתיבה על ציר מצולם נשמרה כשאלה פתוחה עם התמונה");
    }
  }
  return notes;
}
