import type { ParsedLesson, ParsedPage, ParsedQuestion } from "../word-lesson/types";

export type WordFlowSourceFormat = "bracket" | "color-coded" | "legacy-table" | "freeform";

export type WordFlowTemplateKind =
  | "new-template"
  | "legacy-table"
  | "color-coded"
  | "freeform-marked"
  | "unidentified";

export type WordFlowIssueStatus = "open" | "fixed" | "review";

export type WordFlowIssueSeverity = "blocker" | "warning" | "review";

export type WordFlowIssueFixKind =
  | "classify-component"
  | "repair-text"
  | "complete-source"
  | "assign-teacher-answer"
  | "attach-page-content"
  | "inspect-manually";

export type WordFlowIssue = {
  key: string;
  title: string;
  description: string;
  status: WordFlowIssueStatus;
  severity: WordFlowIssueSeverity;
  source: string;
  confidence: string;
  pageNumber?: number;
  questionNumber?: number;
  fixKind: WordFlowIssueFixKind;
};

export type WordFlowPageRow = {
  id: string;
  page: string;
  pageNumber: number;
  title: string;
  type: string;
  content: string;
  questions: string;
  contentBlockCount: number;
  questionCount: number;
  status: "ready" | "review";
};

export type WordFlowSummary = {
  contentBlockCount: number;
  lessonCount: number;
  pageCount: number;
  questionCount: number;
};

export type WordFlowApprovalCheck = {
  key: string;
  label: string;
  passed: boolean;
  severity: WordFlowIssueSeverity;
};

export type WordFlowAnalysis = {
  approvalChecks: WordFlowApprovalCheck[];
  blockers: WordFlowIssue[];
  canApprove: boolean;
  issues: WordFlowIssue[];
  pages: WordFlowPageRow[];
  sourceFormat: WordFlowSourceFormat;
  summary: WordFlowSummary;
  templateKind: WordFlowTemplateKind;
  templateLabel: string;
};

type AnalyzeWordFlowInput = {
  fileName: string;
  issueStatus?: Record<string, WordFlowIssueStatus>;
  parsedLesson: ParsedLesson | null;
  sourceFormat: WordFlowSourceFormat;
};

function flattenPages(parsedLesson: ParsedLesson): ParsedPage[] {
  return parsedLesson.lessons?.flatMap((lesson) => lesson.pages) ?? parsedLesson.pages;
}

function compactText(value: string | null | undefined, fallback = "ללא טקסט"): string {
  const normalized = (value ?? "").replace(/\s+/g, " ").trim();
  if (!normalized) {
    return fallback;
  }
  return normalized.length > 95 ? `${normalized.slice(0, 92)}...` : normalized;
}

function inferTemplateKind(
  parsedLesson: ParsedLesson | null,
  sourceFormat: WordFlowSourceFormat,
): WordFlowTemplateKind {
  if (!parsedLesson) {
    return "legacy-table";
  }

  if (sourceFormat === "color-coded") {
    return "color-coded";
  }

  if (sourceFormat === "bracket") {
    return "new-template";
  }

  const pages = flattenPages(parsedLesson);
  if (pages.length === 0) {
    return "unidentified";
  }

  const hasStructuredRows = pages.some((page) =>
    page.questions.some((question) => question.raw.cellsText.length >= 2),
  );

  if (hasStructuredRows) {
    return "legacy-table";
  }

  return "freeform-marked";
}

function templateLabel(kind: WordFlowTemplateKind): string {
  switch (kind) {
    case "new-template":
      return "תבנית חדשה";
    case "color-coded":
      return "תבנית צבעונית מסומנת";
    case "freeform-marked":
      return "מסמך חופשי מסומן";
    case "unidentified":
      return "לא מזוהה";
    case "legacy-table":
    default:
      return "טבלה ישנה";
  }
}

function summarizeQuestion(question: ParsedQuestion): string {
  const type = question.questionType?.trim() || "ללא סוג";
  return `${question.questionNumber}. ${type}`;
}

function buildPageRows(parsedLesson: ParsedLesson | null): WordFlowPageRow[] {
  if (!parsedLesson) {
    return [];
  }

  const pages = flattenPages(parsedLesson);
  return pages.map((page, index) => {
    const contentText = page.contentBlocks.map((block) => block.text).filter(Boolean).join(" ");
    const content = compactText(contentText, "אין תוכן עמוד");
    const questions =
      page.questions.length > 0
        ? page.questions.slice(0, 3).map(summarizeQuestion).join(", ")
        : "אין שאלות";
    const hasReviewState = page.contentBlocks.length === 0 || page.questions.some(hasQuestionIssue);

    return {
      id: `page-${page.pageNumber}-${index}`,
      page: `עמוד ${page.pageNumber}`,
      pageNumber: page.pageNumber,
      title: page.pageTitle?.trim() || `עמוד ${page.pageNumber}`,
      type: inferPageType(page),
      content,
      questions,
      contentBlockCount: page.contentBlocks.length,
      questionCount: page.questions.length,
      status: hasReviewState ? "review" : "ready",
    };
  });
}

function inferPageType(page: ParsedPage): string {
  if (page.contentBlocks.length > 0 && page.questions.length > 0) {
    return "תוכן ושאלות";
  }
  if (page.contentBlocks.length > 0) {
    return "תוכן בלבד";
  }
  if (page.questions.length > 0) {
    return "שאלות בלבד";
  }
  return "עמוד ריק";
}

function looksLikeNumberOnly(value: string | null): boolean {
  return /^\s*\d+\.?\s*$/u.test(value ?? "");
}

function hasBrokenHebrewSpacing(value: string): boolean {
  return /(?:^|\s)[א-ת]\s+[א-ת]\s+[א-ת](?:\s|$)/u.test(value);
}

function normalizedQuestionType(question: ParsedQuestion): string {
  return (question.questionType ?? "").toLowerCase().replace(/\s+/g, " ").trim();
}

function questionLooksLikeChoice(question: ParsedQuestion): boolean {
  const type = normalizedQuestionType(question);
  return /(american|choice|survey|אמריק|ברירה|בחירה|סקר|רב בריר)/u.test(type);
}

function questionLooksLikeMatching(question: ParsedQuestion): boolean {
  const type = normalizedQuestionType(question);
  return /(matching|match|התאמה|צימוד)/u.test(type);
}

function questionLooksLikeOrdering(question: ParsedQuestion): boolean {
  const type = normalizedQuestionType(question);
  return /(ordering|order|סידור|סדר|רצף|דירוג)/u.test(type);
}

function questionLooksLikeGapfill(question: ParsedQuestion): boolean {
  const type = normalizedQuestionType(question);
  return /(gapfill|gap fill|השלמה|מילים חסרות|חסר)/u.test(type);
}

function questionLooksLikeWordSelect(question: ParsedQuestion): boolean {
  const type = normalizedQuestionType(question);
  return /(wordselect|word select|סימון מילים|סמן מילים|סימון טקסט)/u.test(type);
}

function questionLooksLikeUnsupportedQuestionType(question: ParsedQuestion): boolean {
  const type = normalizedQuestionType(question);
  return /(גרירה לתוך תמונה|h5p|hp5)/u.test(type);
}

function questionLooksLikeAiDisclosure(question: ParsedQuestion): boolean {
  const text = `${question.questionText ?? ""} ${question.questionType ?? ""}`;
  return /(בינה מלאכותית|בינה מלאוכתית|ai|chatgpt|לא השתמשתי)/iu.test(text);
}

function hasQuestionIssue(question: ParsedQuestion): boolean {
  return (
    !question.questionText?.trim() ||
    looksLikeNumberOnly(question.questionText) ||
    !question.questionType?.trim() ||
    question.questionType.includes("בחר פריט")
  );
}

function createIssue(
  key: string,
  issue: Omit<WordFlowIssue, "key" | "status"> & { status?: WordFlowIssueStatus },
): WordFlowIssue {
  return {
    key,
    status: issue.status ?? "open",
    ...issue,
  };
}

function buildIssues(parsedLesson: ParsedLesson | null, pages: WordFlowPageRow[]): WordFlowIssue[] {
  if (!parsedLesson) {
    return [];
  }

  const parsedPages = flattenPages(parsedLesson);
  const issues: WordFlowIssue[] = [];

  if (parsedPages.length === 0) {
    issues.push(
      createIssue("no-pages", {
        title: "לא זוהו עמודים במסמך",
        description: "המערכת לא מצאה חלוקה לעמודי דף עבודה ולכן אי אפשר להמשיך לרינדור.",
        severity: "blocker",
        source: "document.xml",
        confidence: "100%",
        fixKind: "inspect-manually",
      }),
    );
  }

  for (const page of parsedPages) {
    const seenQuestionNumbers = new Set<number>();

    if (page.contentBlocks.length === 0 && page.questions.length === 0) {
      issues.push(
        createIssue(`empty-page-${page.pageNumber}`, {
          title: `עמוד ${page.pageNumber} ריק`,
          description: "זוהה עמוד ללא תוכן וללא שאלות. צריך למחוק אותו או לשייך אליו תוכן.",
          severity: "blocker",
          source: `עמוד ${page.pageNumber}`,
          confidence: "94%",
          pageNumber: page.pageNumber,
          fixKind: "attach-page-content",
        }),
      );
    }

    if (page.contentBlocks.length === 0 && page.questions.length > 0) {
      issues.push(
        createIssue(`question-only-page-${page.pageNumber}`, {
          title: `עמוד ${page.pageNumber} מכיל שאלות בלבד`,
          description: "לפי הלוגיקה שהוגדרה, צריך להחליט אם לחבר את השאלות לתוכן הקודם או ליצור תוכן עמוד.",
          severity: "review",
          source: `עמוד ${page.pageNumber}`,
          confidence: "88%",
          pageNumber: page.pageNumber,
          fixKind: "attach-page-content",
          status: "review",
        }),
      );
    }

    for (const [questionIndex, question] of page.questions.entries()) {
      const source = `עמוד ${page.pageNumber} / שאלה ${question.questionNumber}`;
      if (seenQuestionNumbers.has(question.questionNumber)) {
        issues.push(
          createIssue(`duplicate-question-number-${page.pageNumber}-${question.questionNumber}-${questionIndex}`, {
            title: "מספר שאלה חוזר",
            description: `המספר ${question.questionNumber} כבר הופיע בעמוד הזה. צריך לבדוק אם זו טעות במספור המקורי או שאלה שזוהתה במקום לא נכון.`,
            severity: "review",
            source,
            confidence: "90%",
            pageNumber: page.pageNumber,
            questionNumber: question.questionNumber,
            fixKind: "inspect-manually",
            status: "review",
          }),
        );
      } else {
        seenQuestionNumbers.add(question.questionNumber);
      }

      if (!question.questionText?.trim() || looksLikeNumberOnly(question.questionText)) {
        issues.push(
          createIssue(`question-text-missing-${page.pageNumber}-${question.questionNumber}`, {
            title: "תוכן השאלה לא זוהה",
            description: "השאלה קיימת, אבל הטקסט שלה ריק או כולל רק מספור. ייתכן שהתוכן נפל לתבנית תשובה.",
            severity: "blocker",
            source,
            confidence: "92%",
            pageNumber: page.pageNumber,
            questionNumber: question.questionNumber,
            fixKind: "classify-component",
          }),
        );
      }

      if (!question.questionType?.trim() || question.questionType.includes("בחר פריט")) {
        issues.push(
          createIssue(`question-type-missing-${page.pageNumber}-${question.questionNumber}`, {
            title: "סוג שאלה חסר",
            description: "צריך לבחור אם זו שאלה פתוחה, אמריקאית, התאמה, סדר או תוכן.",
            severity: "review",
            source,
            confidence: "83%",
            pageNumber: page.pageNumber,
            questionNumber: question.questionNumber,
            fixKind: "classify-component",
            status: "review",
          }),
        );
      }

      if (question.sourceLink && !question.sourceLink.startsWith("http")) {
        issues.push(
          createIssue(`source-link-bad-${page.pageNumber}-${question.questionNumber}`, {
            title: "קישור מקור לא תקין",
            description: "זוהה מקור לשאלה, אבל הקישור אינו נראה כמו כתובת תקינה.",
            severity: "warning",
            source,
            confidence: "79%",
            pageNumber: page.pageNumber,
            questionNumber: question.questionNumber,
            fixKind: "complete-source",
          }),
        );
      }

      if (questionLooksLikeChoice(question) && (question.parsed.options ?? []).length < 2) {
        issues.push(
          createIssue(`choice-options-missing-${page.pageNumber}-${question.questionNumber}`, {
            title: "שאלת בחירה בלי אפשרויות",
            description: "סוג השאלה דורש לפחות שתי אפשרויות. בלי זה הייצוא עלול להפוך אותה לשאלה פתוחה.",
            severity: "blocker",
            source,
            confidence: "93%",
            pageNumber: page.pageNumber,
            questionNumber: question.questionNumber,
            fixKind: "classify-component",
          }),
        );
      }

      if (questionLooksLikeMatching(question) && (question.parsed.pairs ?? []).length === 0) {
        issues.push(
          createIssue(`matching-pairs-missing-${page.pageNumber}-${question.questionNumber}`, {
            title: "שאלת התאמה בלי זוגות",
            description: "סוג השאלה דורש זוגות התאמה. צריך לבדוק אם הטבלה או הרשימה נקראו נכון.",
            severity: "blocker",
            source,
            confidence: "91%",
            pageNumber: page.pageNumber,
            questionNumber: question.questionNumber,
            fixKind: "classify-component",
          }),
        );
      }

      if (questionLooksLikeOrdering(question) && (question.parsed.items ?? []).length < 2) {
        issues.push(
          createIssue(`ordering-items-missing-${page.pageNumber}-${question.questionNumber}`, {
            title: "שאלת סדר בלי פריטים",
            description: "סוג השאלה דורש לפחות שני פריטים לסידור. צריך לוודא שהמספרים או הרשימה לא נבלעו בטקסט.",
            severity: "blocker",
            source,
            confidence: "90%",
            pageNumber: page.pageNumber,
            questionNumber: question.questionNumber,
            fixKind: "classify-component",
          }),
        );
      }

      if (questionLooksLikeGapfill(question) && (question.parsed.missingWords ?? []).length === 0) {
        issues.push(
          createIssue(`gapfill-answers-missing-${page.pageNumber}-${question.questionNumber}`, {
            title: "שאלת השלמה בלי מילים חסרות",
            description: "סוג השאלה דורש מילים מסומנות או בנק מילים. צריך לבדוק את הסימון ב-Word.",
            severity: "blocker",
            source,
            confidence: "88%",
            pageNumber: page.pageNumber,
            questionNumber: question.questionNumber,
            fixKind: "classify-component",
          }),
        );
      }

      if (questionLooksLikeWordSelect(question) && (question.parsed.markedWords ?? []).length === 0) {
        issues.push(
          createIssue(`wordselect-answers-missing-${page.pageNumber}-${question.questionNumber}`, {
            title: "שאלת סימון מילים בלי מילים לסימון",
            description: "המערכת זיהתה שאלת סימון, אבל לא מצאה מילים מסומנות. בדקו את מסמך המקור; אם סוג השאלה תויג בטעות, שנו אותו ידנית לסוג הנכון, למשל התאמה, והשלימו את נתוני התשובה.",
            severity: "blocker",
            source,
            confidence: "88%",
            pageNumber: page.pageNumber,
            questionNumber: question.questionNumber,
            fixKind: "classify-component",
          }),
        );
      }

      if (questionLooksLikeUnsupportedQuestionType(question)) {
        issues.push(
          createIssue(`unsupported-question-type-${page.pageNumber}-${question.questionNumber}`, {
            title: "סוג פעילות לא נתמך כרגע",
            description: "H5P וגרירה לתוך תמונה לא נתמכים כרגע באוטומציה. צריך להמיר את הפריט לשאלה/תוכן נתמך או לסמן אותו להתעלמות.",
            severity: "blocker",
            source,
            confidence: "94%",
            pageNumber: page.pageNumber,
            questionNumber: question.questionNumber,
            fixKind: "classify-component",
          }),
        );
      }

      if (questionLooksLikeAiDisclosure(question) && !questionLooksLikeChoice(question)) {
        issues.push(
          createIssue(`ai-disclosure-review-${page.pageNumber}-${question.questionNumber}`, {
            title: "שאלת הצהרת AI דורשת החלטה",
            description: "נמצאה שאלה שקשורה לשימוש בבינה מלאכותית. צריך לוודא אם מתעלמים ממנה, הופכים לשאלה אמריקאית או משאירים פתוחה.",
            severity: "review",
            source,
            confidence: "84%",
            pageNumber: page.pageNumber,
            questionNumber: question.questionNumber,
            fixKind: "classify-component",
            status: "review",
          }),
        );
      }
    }

    const pageText = page.contentBlocks.map((block) => block.text).join(" ");
    if (hasBrokenHebrewSpacing(pageText)) {
      issues.push(
        createIssue(`broken-spacing-page-${page.pageNumber}`, {
          title: "רווחים חריגים בתוכן עמוד",
          description: "נמצאו רצפים שנראים כמו מילים שהתפרקו במהלך קריאת ה-Word.",
          severity: "warning",
          source: `עמוד ${page.pageNumber}`,
          confidence: "76%",
          pageNumber: page.pageNumber,
          fixKind: "repair-text",
          status: "review",
        }),
      );
    }
  }

  if (issues.length === 0 && pages.some((page) => page.status === "review")) {
    issues.push(
      createIssue("manual-review", {
        title: "נדרשת בדיקה ידנית קצרה",
        description: "המסמך נקרא, אבל חלק מהעמודים סומנו לבדיקה בגלל מבנה לא שגרתי.",
        severity: "review",
        source: "סיכום ריצה",
        confidence: "70%",
        fixKind: "inspect-manually",
        status: "review",
      }),
    );
  }

  return issues;
}

function buildSummary(parsedLesson: ParsedLesson | null, pages: WordFlowPageRow[]): WordFlowSummary {
  if (!parsedLesson) {
    return {
      contentBlockCount: 0,
      lessonCount: 0,
      pageCount: 0,
      questionCount: 0,
    };
  }

  return {
    contentBlockCount: pages.reduce((sum, page) => sum + page.contentBlockCount, 0),
    lessonCount: parsedLesson.lessons?.length ?? 1,
    pageCount: pages.length,
    questionCount: pages.reduce((sum, page) => sum + page.questionCount, 0),
  };
}

function buildApprovalChecks(
  issues: WordFlowIssue[],
  summary: WordFlowSummary,
): WordFlowApprovalCheck[] {
  const blockers = issues.filter((issue) => issue.status !== "fixed" && issue.severity === "blocker");

  return [
    {
      key: "pages",
      label: "כל העמודים זוהו ונשמרו",
      passed: summary.pageCount > 0,
      severity: "blocker",
    },
    {
      key: "questions",
      label: "כל השאלות קיבלו תוכן וסוג",
      passed: !issues.some(
        (issue) =>
          issue.status !== "fixed" &&
          (issue.key.includes("question-text-missing") || issue.key.includes("question-type-missing")),
      ),
      severity: "blocker",
    },
    {
      key: "content",
      label: "תוכן עמודים לא נבלע בתוך שאלות",
      passed: !issues.some((issue) => issue.status !== "fixed" && issue.fixKind === "attach-page-content"),
      severity: "blocker",
    },
    {
      key: "sources",
      label: "מקורות, סרטונים וקישורים קיבלו תצוגה ברורה",
      passed: !issues.some((issue) => issue.status !== "fixed" && issue.fixKind === "complete-source"),
      severity: "warning",
    },
    {
      key: "blockers",
      label: "אין חסימות לפני ייצוא",
      passed: blockers.length === 0,
      severity: "blocker",
    },
  ];
}

export function analyzeWordFlow(input: AnalyzeWordFlowInput): WordFlowAnalysis {
  const templateKind = inferTemplateKind(input.parsedLesson, input.sourceFormat);
  const pages = buildPageRows(input.parsedLesson);
  const issues = buildIssues(input.parsedLesson, pages).map((issue) => ({
    ...issue,
    status: input.issueStatus?.[issue.key] ?? issue.status,
  }));
  const summary = buildSummary(input.parsedLesson, pages);
  const approvalChecks = buildApprovalChecks(issues, summary);
  const blockers = issues.filter((issue) => issue.status !== "fixed" && issue.severity === "blocker");

  return {
    approvalChecks,
    blockers,
    canApprove: approvalChecks.every((check) => check.passed || check.severity !== "blocker"),
    issues,
    pages,
    sourceFormat: input.sourceFormat,
    summary,
    templateKind,
    templateLabel: templateLabel(templateKind),
  };
}
