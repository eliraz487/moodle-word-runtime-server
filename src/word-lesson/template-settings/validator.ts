import { DOMParser } from "@xmldom/xmldom";
import { createDefaultTemplateSettings } from "./defaults";
import {
  TEMPLATE_CONTENT_KEYS,
  TEMPLATE_QUESTION_KEYS,
  TEMPLATE_WORKSHEET_KEYS,
  type TemplateComponentCatalog,
  type TemplateComponentDefinition,
  type TemplateContentKey,
  type TemplateDesignProfile,
  type TemplateQuestionKey,
  type TemplateSection,
  type TemplateSettings,
  type TemplateValidationError,
} from "./types";

const ALLOWED_TOKENS = new Set<string>([
  "meta.unitName",
  "meta.cluster",
  "meta.pair",
  "meta.lessonNumber",
  "meta.lessonName",
  "meta.lessonType",
  "meta.mishnaReference",
  "page.number",
  "page.title",
  "question.number",
  "question.type",
  "question.sourceLink",
  "question.promptHtml",
  "content.kind",
  "content.textHtml",
  "content.mediaHtml",
  "content.videoUrl",
  "content.videoEmbedUrl",
  "content.linkUrl",
  "content.imageUrl",
  "media.kind",
  "media.url",
  "media.displayUrl",
  "media.hostLabel",
  "media.title",
  "media.description",
  "worksheet.clusterPairLabel",
  "worksheet.description",
  "worksheet.imageUrl",
  "worksheet.lessonBadge",
  "worksheet.lessonTitle",
  "worksheet.numbering",
  "worksheet.reference",
  "worksheet.workName",
  "answers.count",
  "answers.itemsHtml",
  "item.index",
  "item.textHtml",
  "item.leftHtml",
  "item.rightHtml",
  "item.isCorrect",
  "item.bracketedText",
  "promptHtml",
  "supplementaryHtml",
]);

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object") {
    return {};
  }
  return value as Record<string, unknown>;
}

function asString(value: unknown, fallback = ""): string {
  if (typeof value === "string") {
    return value;
  }
  return fallback;
}

function asNumber(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  return fallback;
}

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeProfile(value: unknown, fallback: TemplateDesignProfile): TemplateDesignProfile {
  return value === "bible" || value === "literature" || value === "toshba" ? value : fallback;
}

function normalizeSection(input: unknown, fallback: TemplateSection): TemplateSection {
  const source = asRecord(input);
  return {
    shellHtml: asString(source.shellHtml, fallback.shellHtml),
    promptHtml: asString(source.promptHtml, fallback.promptHtml),
    supplementaryHtml: asString(source.supplementaryHtml, fallback.supplementaryHtml),
    itemHtml: asString(source.itemHtml, fallback.itemHtml),
    iframeHtml: asString(source.iframeHtml, fallback.iframeHtml),
    imageHtml: asString(source.imageHtml, fallback.imageHtml),
    linkCardHtml: asString(source.linkCardHtml, fallback.linkCardHtml),
  };
}

function normalizeKeywords(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) {
    return [...fallback];
  }
  const keywords = value
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter(Boolean);
  return keywords.length > 0 ? [...new Set(keywords)] : [...fallback];
}

function normalizeComponentDefinition<TKey extends string>(
  input: unknown,
  fallback: TemplateComponentDefinition<TKey>,
): TemplateComponentDefinition<TKey> {
  const source = asRecord(input);
  return {
    key: fallback.key,
    label: asString(source.label, fallback.label).trim() || fallback.label,
    description: asString(source.description, fallback.description).trim() || fallback.description,
    enabled: typeof source.enabled === "boolean" ? source.enabled : fallback.enabled,
    keywords: normalizeKeywords(source.keywords, fallback.keywords),
    ...(fallback.required ? { required: true } : {}),
  };
}

function normalizeComponentCatalog(
  input: unknown,
  fallback: TemplateComponentCatalog,
): TemplateComponentCatalog {
  const source = asRecord(input);
  const byKey = (value: unknown) => new Map(
    (Array.isArray(value) ? value : [])
      .map((entry) => asRecord(entry))
      .filter((entry) => typeof entry.key === "string")
      .map((entry) => [entry.key as string, entry]),
  );
  const contentByKey = byKey(source.content);
  const questionByKey = byKey(source.questions);

  return {
    content: fallback.content.map((component) =>
      normalizeComponentDefinition<TemplateContentKey>(
        contentByKey.get(component.key),
        component,
      )
    ),
    questions: fallback.questions.map((component) =>
      normalizeComponentDefinition<TemplateQuestionKey>(
        questionByKey.get(component.key),
        component,
      )
    ),
  };
}

function findTokens(value: string): string[] {
  const matches = value.match(/\[\[([^\]]+)\]\]/g) ?? [];
  return matches.map((token) => token.replace(/^\[\[/, "").replace(/\]\]$/, "").trim());
}

function isUnsafeHtml(value: string): boolean {
  if (/<\s*script\b/i.test(value)) {
    return true;
  }
  if (/\son[a-z]+\s*=/i.test(value)) {
    return true;
  }
  return false;
}

function validateFragment(value: string): boolean {
  const errors: string[] = [];
  new DOMParser({
    errorHandler: {
      warning: () => {},
      error: (message) => errors.push(String(message)),
      fatalError: (message) => errors.push(String(message)),
    },
  }).parseFromString(`<root>${value}</root>`, "application/xml");
  return errors.length === 0;
}

function validateSection(pathPrefix: string, section: TemplateSection): TemplateValidationError[] {
  const errors: TemplateValidationError[] = [];
  const fields: Array<keyof TemplateSection> = [
    "shellHtml",
    "promptHtml",
    "supplementaryHtml",
    "itemHtml",
    "iframeHtml",
    "imageHtml",
    "linkCardHtml",
  ];

  for (const field of fields) {
    const value = section[field];
    const path = `${pathPrefix}.${field}`;

    if (typeof value !== "string") {
      errors.push({ path, code: "invalid_type", message: "Field must be a string." });
      continue;
    }

    if (isUnsafeHtml(value)) {
      errors.push({ path, code: "unsafe_html", message: "Unsafe HTML is not allowed (script/on*=)." });
    }

    if (!validateFragment(value)) {
      errors.push({ path, code: "invalid_type", message: "HTML fragment is not parseable." });
    }

    const tokens = findTokens(value);
    if (value.trim().length > 0 && tokens.length === 0) {
      errors.push({
        path,
        code: "required",
        message: "A design template must include at least one dynamic content token.",
      });
    }
    for (const token of tokens) {
      if (!ALLOWED_TOKENS.has(token)) {
        errors.push({
          path,
          code: "unknown_token",
          message: `Unknown token: [[${token}]]`,
        });
      }
    }
  }

  return errors;
}

export function normalizeTemplateSettings(
  input: unknown,
  defaults: TemplateSettings = createDefaultTemplateSettings(),
): TemplateSettings {
  const source = asRecord(input);
  const templates = asRecord(source.templates);
  const content = asRecord(templates.content);
  const questions = asRecord(templates.questions);
  const worksheet = asRecord(templates.worksheet);

  return {
    version: asNumber(source.version, defaults.version),
    updatedAt: asString(source.updatedAt, defaults.updatedAt || nowIso()),
    profile: normalizeProfile(source.profile, defaults.profile ?? "literature"),
    stylePolicy: source.stylePolicy === "configured-only" ? "configured-only"
      : source.stylePolicy === "default" ? "default" : defaults.stylePolicy ?? "default",
    ...(source.gradingPolicy === "equal-all-questions" || source.gradingPolicy === "profile-default"
      ? { gradingPolicy: source.gradingPolicy }
      : defaults.gradingPolicy ? { gradingPolicy: defaults.gradingPolicy } : {}),
    ...(source.tableStyles && typeof source.tableStyles === "object"
      ? { tableStyles: Object.fromEntries(["table", "header", "cell", "alternateCell"].map(key =>
          [key, asString(asRecord(source.tableStyles)[key], defaults.tableStyles?.[key as keyof NonNullable<TemplateSettings["tableStyles"]>] ?? "")],
        )) as NonNullable<TemplateSettings["tableStyles"]> }
      : defaults.tableStyles ? { tableStyles: { ...defaults.tableStyles } } : {}),
    components: normalizeComponentCatalog(source.components, defaults.components),
    templates: {
      content: Object.fromEntries(
        TEMPLATE_CONTENT_KEYS.map((key) => [
          key,
          normalizeSection(content[key], defaults.templates.content[key]),
        ]),
      ) as TemplateSettings["templates"]["content"],
      questions: {
        american: normalizeSection(questions.american, defaults.templates.questions.american),
        survey: normalizeSection(questions.survey, defaults.templates.questions.survey),
        open: normalizeSection(questions.open, defaults.templates.questions.open),
        fill: normalizeSection(questions.fill, defaults.templates.questions.fill),
        fit: normalizeSection(questions.fit, defaults.templates.questions.fit),
        marker: normalizeSection(questions.marker, defaults.templates.questions.marker),
      },
      worksheet: {
        examinerInstructions: normalizeSection(
          worksheet.examinerInstructions,
          defaults.templates.worksheet.examinerInstructions,
        ),
      },
    },
  };
}

function validateComponentGroup(
  group: "content" | "questions",
  components: Array<TemplateComponentDefinition<string>>,
): TemplateValidationError[] {
  const errors: TemplateValidationError[] = [];
  if (!components.some((component) => component.enabled)) {
    errors.push({
      path: `components.${group}`,
      code: "required",
      message: "At least one component must remain enabled.",
    });
  }

  const seenKeywords = new Set<string>();
  for (const component of components) {
    if (component.required && !component.enabled) {
      errors.push({
        path: `components.${group}.${component.key}.enabled`,
        code: "required",
        message: "A required component cannot be disabled.",
      });
    }
    for (const keyword of component.keywords) {
      if (!/^\[[^\[\]]+\]$/u.test(keyword)) {
        errors.push({
          path: `components.${group}.${component.key}.keywords`,
          code: "invalid_type",
          message: `Component keyword must use square brackets: ${keyword}`,
        });
      }
      const normalizedKeyword = keyword.replace(/\s+/gu, " ").trim().toLocaleLowerCase("he");
      if (seenKeywords.has(normalizedKeyword)) {
        errors.push({
          path: `components.${group}.${component.key}.keywords`,
          code: "invalid_type",
          message: `Duplicate component keyword: ${keyword}`,
        });
      }
      seenKeywords.add(normalizedKeyword);
    }
  }
  return errors;
}

export function validateTemplateSettings(
  input: unknown,
  defaults: TemplateSettings = createDefaultTemplateSettings(),
): TemplateValidationError[] {
  const errors: TemplateValidationError[] = [];
  const settings = normalizeTemplateSettings(input, defaults);

  if (!Number.isFinite(settings.version)) {
    errors.push({
      path: "version",
      code: "invalid_type",
      message: "version must be a finite number.",
    });
  }

  if (typeof settings.updatedAt !== "string" || settings.updatedAt.trim().length === 0) {
    errors.push({
      path: "updatedAt",
      code: "required",
      message: "updatedAt is required.",
    });
  }

  errors.push(...validateComponentGroup("content", settings.components.content));
  errors.push(...validateComponentGroup("questions", settings.components.questions));

  for (const key of TEMPLATE_CONTENT_KEYS) {
    errors.push(...validateSection(`templates.content.${key}`, settings.templates.content[key]));
  }

  for (const key of TEMPLATE_QUESTION_KEYS) {
    errors.push(...validateSection(`templates.questions.${key}`, settings.templates.questions[key]));
  }

  for (const key of TEMPLATE_WORKSHEET_KEYS) {
    errors.push(...validateSection(`templates.worksheet.${key}`, settings.templates.worksheet[key]));
  }

  return errors;
}
