import type { ParsedLesson, ParsedLessonFile, ParsedQuestion } from "./types";

export type IssueSeverity = "low" | "medium" | "high";
export type OverallSeverity = "low" | "medium" | "high" | "critical";
export type HandlingRecommendation =
  | "accept"
  | "warn_user"
  | "auto_fix_then_warn"
  | "block_and_report";

export interface IntegrityIssue {
  code: string;
  severity: IssueSeverity;
  message: string;
  pageNumber?: number;
  questionNumber?: number;
}

export interface DiagnosticsStats {
  totalPages: number;
  totalQuestions: number;
  missingMetaFields: number;
  issuesBySeverity: Record<IssueSeverity, number>;
}

export interface LessonDiagnostics {
  score: number;
  overallSeverity: OverallSeverity;
  recommendation: HandlingRecommendation;
  issues: IntegrityIssue[];
  stats: DiagnosticsStats;
}

export interface AutoFixOutcome {
  parsed: ParsedLesson;
  appliedFixes: string[];
}

type BasicParsedLesson = {
  meta: ParsedLesson["meta"];
  pages: ParsedLesson["pages"];
};

const CHOICE_TYPE_REGEX = /חד\s*ברירה|רב\s*ברירה|אמריק/;
const SURVEY_TYPE_REGEX = /סקר/;
const MISSING_WORDS_TYPE_REGEX = /השלמת\s*מילים\s*חסרות/;
const MARKED_WORDS_TYPE_REGEX = /סימון\s*מילים/;
const MATCHING_TYPE_REGEX = /התאמה/;
const ORDERING_TYPE_REGEX = /סידור\s*פריטים/;

function normalizeType(type: string | null): string {
  return (type ?? "").replace(/\s+/g, " ").trim();
}

function normalizeText(value: string | null): string | null {
  if (value == null) {
    return null;
  }

  const normalized = value.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  return normalized.length > 0 ? normalized : null;
}

function getIssueWeight(severity: IssueSeverity): number {
  if (severity === "low") return 2;
  if (severity === "medium") return 6;
  return 12;
}

function pushIssue(
  issues: IntegrityIssue[],
  issuesBySeverity: Record<IssueSeverity, number>,
  issue: IntegrityIssue,
): void {
  issues.push(issue);
  issuesBySeverity[issue.severity] += 1;
}

function analyzeQuestion(
  question: ParsedQuestion,
  pageNumber: number,
  issues: IntegrityIssue[],
  issuesBySeverity: Record<IssueSeverity, number>,
): void {
  const type = normalizeType(question.questionType);
  const hasQuestionText = normalizeText(question.questionText) != null;
  const parsed = question.parsed ?? {};
  const options = Array.isArray(parsed.options) ? parsed.options : [];
  const correctIndexes = Array.isArray(parsed.correctOptionIndexes)
    ? parsed.correctOptionIndexes
    : [];
  const missingWords = Array.isArray(parsed.missingWords) ? parsed.missingWords : [];
  const markedWords = Array.isArray(parsed.markedWords) ? parsed.markedWords : [];
  const pairs = Array.isArray(parsed.pairs) ? parsed.pairs : [];
  const items = Array.isArray(parsed.items) ? parsed.items : [];

  if (!hasQuestionText) {
    pushIssue(issues, issuesBySeverity, {
      code: "missing_question_text",
      severity: "high",
      message: "Question text is missing.",
      pageNumber,
      questionNumber: question.questionNumber,
    });
  }

  if (!type) {
    pushIssue(issues, issuesBySeverity, {
      code: "missing_question_type",
      severity: "medium",
      message: "Question type is missing.",
      pageNumber,
      questionNumber: question.questionNumber,
    });
  }

  if (CHOICE_TYPE_REGEX.test(type) || SURVEY_TYPE_REGEX.test(type)) {
    if (options.length === 0) {
      pushIssue(issues, issuesBySeverity, {
        code: "missing_options",
        severity: "high",
        message: "Choice/survey question has no options.",
        pageNumber,
        questionNumber: question.questionNumber,
      });
    }

    if (SURVEY_TYPE_REGEX.test(type)) {
      if (correctIndexes.length > 0) {
        pushIssue(issues, issuesBySeverity, {
          code: "survey_has_correct_answers",
          severity: "medium",
          message: "Survey question has correct answers set.",
          pageNumber,
          questionNumber: question.questionNumber,
        });
      }
    } else if (options.length > 0 && correctIndexes.length === 0) {
      pushIssue(issues, issuesBySeverity, {
        code: "choice_without_correct_answer",
        severity: "medium",
        message: "Choice question has options but no marked correct answer.",
        pageNumber,
        questionNumber: question.questionNumber,
      });
    }
  }

  if (MISSING_WORDS_TYPE_REGEX.test(type) && missingWords.length === 0) {
    pushIssue(issues, issuesBySeverity, {
      code: "missing_words_not_found",
      severity: "medium",
      message: "Missing-words question has no extracted missing words.",
      pageNumber,
      questionNumber: question.questionNumber,
    });
  }

  if (MARKED_WORDS_TYPE_REGEX.test(type) && markedWords.length === 0) {
    pushIssue(issues, issuesBySeverity, {
      code: "marked_words_not_found",
      severity: "medium",
      message: "Marked-words question has no extracted marked words.",
      pageNumber,
      questionNumber: question.questionNumber,
    });
  }

  if (MATCHING_TYPE_REGEX.test(type) && pairs.length === 0) {
    pushIssue(issues, issuesBySeverity, {
      code: "matching_pairs_missing",
      severity: "high",
      message: "Matching question has no extracted pairs.",
      pageNumber,
      questionNumber: question.questionNumber,
    });
  }

  if (ORDERING_TYPE_REGEX.test(type) && items.length === 0) {
    pushIssue(issues, issuesBySeverity, {
      code: "ordering_items_missing",
      severity: "medium",
      message: "Ordering question has no extracted items.",
      pageNumber,
      questionNumber: question.questionNumber,
    });
  }
}

export function analyzeParsedLesson(parsed: ParsedLesson): LessonDiagnostics {
  const splitLessons = Array.isArray(parsed.lessons) ? parsed.lessons : [];
  if (splitLessons.length > 1) {
    return aggregateLessonDiagnostics(
      splitLessons.map((lesson) =>
        analyzeSingleParsedLesson({
          meta: lesson.meta,
          pages: lesson.pages,
        }),
      ),
    );
  }

  if (splitLessons.length === 1) {
    return analyzeSingleParsedLesson({
      meta: splitLessons[0].meta,
      pages: splitLessons[0].pages,
    });
  }

  return analyzeSingleParsedLesson(parsed);
}

function analyzeSingleParsedLesson(parsed: BasicParsedLesson): LessonDiagnostics {
  const issues: IntegrityIssue[] = [];
  const issuesBySeverity: Record<IssueSeverity, number> = {
    low: 0,
    medium: 0,
    high: 0,
  };

  const metaEntries: Array<[keyof ParsedLesson["meta"], string | null]> = [
    ["unitName", parsed.meta.unitName],
    ["cluster", parsed.meta.cluster],
    ["pair", parsed.meta.pair],
    ["lessonNumber", parsed.meta.lessonNumber],
    ["lessonName", parsed.meta.lessonName],
    ["lessonType", parsed.meta.lessonType],
  ];

  const missingMetaFields = metaEntries.filter(([, value]) => normalizeText(value) == null).length;
  if (missingMetaFields > 0) {
    pushIssue(issues, issuesBySeverity, {
      code: "missing_meta_fields",
      severity: missingMetaFields >= 3 ? "medium" : "low",
      message: `${missingMetaFields} meta fields are missing.`,
    });
  }

  const pageNumbersSeen = new Set<number>();
  let totalQuestions = 0;

  for (const page of parsed.pages) {
    if (!Number.isFinite(page.pageNumber) || page.pageNumber <= 0) {
      pushIssue(issues, issuesBySeverity, {
        code: "invalid_page_number",
        severity: "medium",
        message: "Invalid page number detected.",
        pageNumber: page.pageNumber,
      });
    }

    if (pageNumbersSeen.has(page.pageNumber)) {
      pushIssue(issues, issuesBySeverity, {
        code: "duplicate_page_number",
        severity: "medium",
        message: `Duplicate page number ${page.pageNumber}.`,
        pageNumber: page.pageNumber,
      });
    }
    pageNumbersSeen.add(page.pageNumber);

    if (!Array.isArray(page.questions) || page.questions.length === 0) {
      pushIssue(issues, issuesBySeverity, {
        code: "empty_page_questions",
        severity: "high",
        message: "Page has no questions.",
        pageNumber: page.pageNumber,
      });
      continue;
    }

    totalQuestions += page.questions.length;

    const questionNumbersSeen = new Set<number>();
    for (const question of page.questions) {
      if (!Number.isFinite(question.questionNumber) || question.questionNumber <= 0) {
        pushIssue(issues, issuesBySeverity, {
          code: "invalid_question_number",
          severity: "medium",
          message: "Invalid question number detected.",
          pageNumber: page.pageNumber,
          questionNumber: question.questionNumber,
        });
      }

      if (questionNumbersSeen.has(question.questionNumber)) {
        pushIssue(issues, issuesBySeverity, {
          code: "duplicate_question_number",
          severity: "medium",
          message: `Duplicate question number ${question.questionNumber} in page ${page.pageNumber}.`,
          pageNumber: page.pageNumber,
          questionNumber: question.questionNumber,
        });
      }
      questionNumbersSeen.add(question.questionNumber);

      analyzeQuestion(question, page.pageNumber, issues, issuesBySeverity);
    }
  }

  return finalizeDiagnostics(issues, issuesBySeverity, parsed.pages.length, totalQuestions, missingMetaFields);
}

function finalizeDiagnostics(
  issues: IntegrityIssue[],
  issuesBySeverity: Record<IssueSeverity, number>,
  totalPages: number,
  totalQuestions: number,
  missingMetaFields: number,
): LessonDiagnostics {
  const weightedScore = issues.reduce((sum, issue) => sum + getIssueWeight(issue.severity), 0);
  const contentScale = Math.max(1, totalQuestions + totalPages);
  const score = Math.min(100, Math.round((weightedScore / contentScale) * 9));

  let overallSeverity: OverallSeverity = "low";
  if (score > 55) {
    overallSeverity = "critical";
  } else if (score > 28) {
    overallSeverity = "high";
  } else if (score > 12) {
    overallSeverity = "medium";
  }

  let recommendation: HandlingRecommendation = "accept";
  if (overallSeverity === "medium") {
    recommendation = "warn_user";
  } else if (overallSeverity === "high") {
    recommendation = "auto_fix_then_warn";
  } else if (overallSeverity === "critical") {
    recommendation = "block_and_report";
  }

  if (missingMetaFields > 0 && recommendation === "accept") {
    recommendation = "warn_user";
  }

  return {
    score,
    overallSeverity,
    recommendation,
    issues,
    stats: {
      totalPages,
      totalQuestions,
      missingMetaFields,
      issuesBySeverity,
    },
  };
}

function aggregateLessonDiagnostics(diagnosticsList: LessonDiagnostics[]): LessonDiagnostics {
  const issues: IntegrityIssue[] = [];
  const issuesBySeverity: Record<IssueSeverity, number> = {
    low: 0,
    medium: 0,
    high: 0,
  };

  let totalPages = 0;
  let totalQuestions = 0;
  let missingMetaFields = 0;

  for (const diagnostics of diagnosticsList) {
    issues.push(...diagnostics.issues);
    issuesBySeverity.low += diagnostics.stats.issuesBySeverity.low;
    issuesBySeverity.medium += diagnostics.stats.issuesBySeverity.medium;
    issuesBySeverity.high += diagnostics.stats.issuesBySeverity.high;
    totalPages += diagnostics.stats.totalPages;
    totalQuestions += diagnostics.stats.totalQuestions;
    missingMetaFields += diagnostics.stats.missingMetaFields;
  }

  return finalizeDiagnostics(issues, issuesBySeverity, totalPages, totalQuestions, missingMetaFields);
}

function inferQuestionType(question: ParsedQuestion): string | null {
  const parsed = question.parsed ?? {};

  if (Array.isArray(parsed.pairs) && parsed.pairs.length > 0) {
    return "התאמה בין פריטים";
  }
  if (Array.isArray(parsed.items) && parsed.items.length > 0) {
    return "סידור פריטים";
  }
  if (Array.isArray(parsed.missingWords) && parsed.missingWords.length > 0) {
    return "השלמת מילים חסרות";
  }
  if (Array.isArray(parsed.markedWords) && parsed.markedWords.length > 0) {
    return "סימון מילים";
  }
  if (Array.isArray(parsed.options) && parsed.options.length > 0) {
    const correct = Array.isArray(parsed.correctOptionIndexes) ? parsed.correctOptionIndexes : [];
    return correct.length === 0 ? "סקר" : "חד ברירה";
  }

  return null;
}

function uniqueNumbers(values: number[]): number[] {
  const set = new Set<number>();
  const result: number[] = [];

  for (const value of values) {
    if (!Number.isInteger(value)) continue;
    if (set.has(value)) continue;
    set.add(value);
    result.push(value);
  }
  return result;
}

export function autoFixParsedLesson(parsed: ParsedLesson): AutoFixOutcome {
  const splitLessons = Array.isArray(parsed.lessons) ? parsed.lessons : [];
  if (splitLessons.length > 0) {
    const fixedLessons = splitLessons.map((lesson) =>
      autoFixSingleParsedLesson({
        meta: lesson.meta,
        pages: lesson.pages,
      }),
    );

    const appliedFixes = fixedLessons.flatMap((result, index) =>
      result.appliedFixes.map((message) => `Lesson ${splitLessons[index].lessonIndex}: ${message}`),
    );
    const lessons = splitLessons.map((lesson, index) => ({
      ...lesson,
      meta: fixedLessons[index].parsed.meta,
      pages: fixedLessons[index].parsed.pages,
    }));

    return {
      parsed: {
        meta: deriveAggregateMetaFromLessons(lessons),
        pages: lessons.flatMap((lesson) => lesson.pages),
        lessons,
      },
      appliedFixes,
    };
  }

  return autoFixSingleParsedLesson(parsed);
}

function autoFixSingleParsedLesson(parsed: BasicParsedLesson): AutoFixOutcome {
  const fixed: ParsedLesson = JSON.parse(JSON.stringify(parsed));
  const appliedFixes: string[] = [];

  for (const key of [
    "unitName",
    "cluster",
    "pair",
    "lessonNumber",
    "lessonName",
    "lessonType",
  ] as const) {
    fixed.meta[key] = normalizeText(fixed.meta[key]);
  }

  const usedPageNumbers = new Set<number>();
  let nextPageNumber = 1;

  for (const page of fixed.pages) {
    const oldPageNumber = page.pageNumber;
    if (!Number.isFinite(oldPageNumber) || oldPageNumber <= 0 || usedPageNumbers.has(oldPageNumber)) {
      while (usedPageNumbers.has(nextPageNumber)) {
        nextPageNumber += 1;
      }
      page.pageNumber = nextPageNumber;
      usedPageNumbers.add(page.pageNumber);
      nextPageNumber += 1;
      appliedFixes.push(`Reassigned page number ${oldPageNumber} -> ${page.pageNumber}.`);
    } else {
      usedPageNumbers.add(oldPageNumber);
      nextPageNumber = Math.max(nextPageNumber, oldPageNumber + 1);
    }

    page.pageTitle = normalizeText(page.pageTitle);
    page.contentBlocks = page.contentBlocks
      .map((block) => ({ ...block, text: normalizeText(block.text) ?? "" }))
      .filter((block) => block.text.length > 0);

    const usedQuestionNumbers = new Set<number>();
    let nextQuestionNumber = 1;

    for (const question of page.questions) {
      const oldQuestionNumber = question.questionNumber;
      if (
        !Number.isFinite(oldQuestionNumber) ||
        oldQuestionNumber <= 0 ||
        usedQuestionNumbers.has(oldQuestionNumber)
      ) {
        while (usedQuestionNumbers.has(nextQuestionNumber)) {
          nextQuestionNumber += 1;
        }
        question.questionNumber = nextQuestionNumber;
        usedQuestionNumbers.add(question.questionNumber);
        nextQuestionNumber += 1;
        appliedFixes.push(
          `Reassigned question number ${oldQuestionNumber} -> ${question.questionNumber} (page ${page.pageNumber}).`,
        );
      } else {
        usedQuestionNumbers.add(oldQuestionNumber);
        nextQuestionNumber = Math.max(nextQuestionNumber, oldQuestionNumber + 1);
      }

      question.questionText = normalizeText(question.questionText);
      if (!question.questionText && question.raw?.cellsText?.length > 0) {
        const candidate = normalizeText(question.raw.cellsText.join(" | "));
        if (candidate) {
          question.questionText = candidate;
          appliedFixes.push(
            `Filled missing questionText from raw cells (page ${page.pageNumber}, question ${question.questionNumber}).`,
          );
        }
      }

      question.questionType = normalizeText(question.questionType);
      if (!question.questionType) {
        const inferred = inferQuestionType(question);
        if (inferred) {
          question.questionType = inferred;
          appliedFixes.push(
            `Inferred question type "${inferred}" (page ${page.pageNumber}, question ${question.questionNumber}).`,
          );
        }
      }

      if (Array.isArray(question.parsed.options)) {
        question.parsed.options = question.parsed.options
          .map((option) => normalizeText(option) ?? "")
          .filter((option) => option.length > 0);
      }

      if (Array.isArray(question.parsed.correctOptionIndexes)) {
        const maxIndex = Array.isArray(question.parsed.options) ? question.parsed.options.length - 1 : -1;
        question.parsed.correctOptionIndexes = uniqueNumbers(
          question.parsed.correctOptionIndexes.filter(
            (index) => Number.isInteger(index) && index >= 0 && index <= maxIndex,
          ),
        );
      }

      if (Array.isArray(question.parsed.missingWords)) {
        question.parsed.missingWords = question.parsed.missingWords
          .map((word) => normalizeText(word) ?? "")
          .filter((word) => word.length > 0);
      }

      if (Array.isArray(question.parsed.missingWordDistractors)) {
        const answerKeys = new Set(
          (question.parsed.missingWords ?? []).map((word) => word.toLocaleLowerCase("he")),
        );
        question.parsed.missingWordDistractors = question.parsed.missingWordDistractors
          .map((word) => normalizeText(word) ?? "")
          .filter(
            (word, index, values) =>
              word.length > 0 &&
              !answerKeys.has(word.toLocaleLowerCase("he")) &&
              values.indexOf(word) === index,
          );
      }

      if (Array.isArray(question.parsed.markedWords)) {
        question.parsed.markedWords = question.parsed.markedWords
          .map((word) => normalizeText(word) ?? "")
          .filter((word) => word.length > 0);
      }

      if (Array.isArray(question.parsed.items)) {
        question.parsed.items = question.parsed.items
          .map((item) => normalizeText(item) ?? "")
          .filter((item) => item.length > 0);
      }

      if (Array.isArray(question.parsed.pairs)) {
        question.parsed.pairs = question.parsed.pairs
          .map((pair) => ({
            right: normalizeText(pair.right) ?? "",
            left: normalizeText(pair.left) ?? "",
          }))
          .filter((pair) => pair.right.length > 0 || pair.left.length > 0);
      }
    }
  }

  return { parsed: fixed, appliedFixes };
}

function deriveAggregateMetaFromLessons(lessons: ParsedLessonFile[]): ParsedLesson["meta"] {
  const merged: ParsedLesson["meta"] = {
    unitName: null,
    cluster: null,
    pair: null,
    lessonNumber: null,
    lessonName: null,
    lessonType: null,
  };

  if (lessons.length === 1) {
    return JSON.parse(JSON.stringify(lessons[0].meta));
  }

  for (const key of ["unitName", "cluster", "pair", "lessonNumber", "lessonName", "lessonType"] as const) {
    const values = lessons
      .map((lesson) => normalizeText(lesson.meta[key]))
      .filter((value): value is string => value != null);
    const uniqueValues = [...new Set(values)];
    merged[key] = uniqueValues.length === 1 ? uniqueValues[0] : null;
  }

  return merged;
}
