export const MOODLE_DYNAMIC_MODULE_KINDS = [
  "worksheet",
  "book",
  "wordcloud",
  "stickynotes",
  "forum",
  "choice",
  "quiz",
] as const;

export type MoodleDynamicModuleKind = typeof MOODLE_DYNAMIC_MODULE_KINDS[number];

export type MoodleTemplateDynamicValue = {
  defaultValueTemplate: string;
  description: string;
  enabled: boolean;
  formFields: string[];
  key: string;
  label: string;
  source: "lesson" | "question" | "target" | "work";
  target: "collection" | "field";
  token: string;
  valueTemplate: string;
  variables: Array<{
    key: string;
    label: string;
    sample: string;
    token: string;
  }>;
};

export type MoodleTemplateConfigurationUpdate = {
  dynamicValues?: Array<{
    enabled?: boolean;
    key: string;
    valueTemplate?: string;
  }>;
  fixedOverrides?: Record<string, string | null>;
};

type DynamicValueDefinition = Omit<
  MoodleTemplateDynamicValue,
  "defaultValueTemplate" | "enabled" | "valueTemplate"
> & {
  defaultValueTemplate?: string;
  matches?: (fieldName: string) => boolean;
};

type MoodleTemplateFieldLike = {
  dynamicValue?: MoodleTemplateDynamicValue;
  name: string;
  [key: string]: unknown;
};

type MoodleTemplateSectionLike = {
  fields: MoodleTemplateFieldLike[];
  [key: string]: unknown;
};

type MoodleTemplateSnapshotLike = {
  dynamicValues?: MoodleTemplateDynamicValue[];
  moduleKind?: MoodleDynamicModuleKind;
  sections: MoodleTemplateSectionLike[];
  [key: string]: unknown;
};

const fieldValue = (
  key: string,
  label: string,
  token: string,
  description: string,
  source: MoodleTemplateDynamicValue["source"],
  formFields: string[],
  matches: (fieldName: string) => boolean,
): DynamicValueDefinition => ({
  key,
  label,
  token,
  description,
  source,
  formFields,
  target: "field",
  variables: [],
  matches,
});

const collectionValue = (
  key: string,
  label: string,
  token: string,
  description: string,
  source: MoodleTemplateDynamicValue["source"],
): DynamicValueDefinition => ({
  key,
  label,
  token,
  description,
  source,
  formFields: [],
  target: "collection",
  variables: [],
});

const exactField = (expected: string) => (fieldName: string) => fieldName === expected;

const COMMON_ACTIVITY_VALUES: DynamicValueDefinition[] = [
  fieldValue(
    "activity.name",
    "שם הפעילות",
    "{{activity.name}}",
    "נבנה מסוג הפעילות, מספר השאלה, שם השיעור ושם היצירה.",
    "question",
    ["name"],
    exactField("name"),
  ),
  fieldValue(
    "activity.promptHtml",
    "הנחיית הפעילות",
    "{{activity.promptHtml}}",
    "נלקחת מנוסח השאלה וההנחיות שנקראו מן המסמך.",
    "question",
    ["introeditor[text]"],
    exactField("introeditor[text]"),
  ),
];

const DYNAMIC_VALUES_BY_KIND: Record<
  MoodleDynamicModuleKind,
  DynamicValueDefinition[]
> = {
  worksheet: [
    {
      ...fieldValue(
        "worksheet.name",
        "שם דף העבודה",
        "{{worksheet.name}}",
        "נבנה ממספר השיעור, שם השיעור ושם היצירה.",
        "lesson",
        ["name"],
        exactField("name"),
      ),
      defaultValueTemplate: "{{lesson.number}}. {{lesson.name}} ({{work.name}})",
      variables: [
        {
          key: "lesson.number",
          label: "מספר השיעור",
          sample: "3",
          token: "{{lesson.number}}",
        },
        {
          key: "lesson.name",
          label: "שם השיעור",
          sample: "פגישות ראשונות",
          token: "{{lesson.name}}",
        },
        {
          key: "work.name",
          label: "שם היצירה",
          sample: "תהילה",
          token: "{{work.name}}",
        },
      ],
    },
    fieldValue(
      "worksheet.instructionsHtml",
      "הנחיה לדף העבודה",
      "{{worksheet.instructionsHtml}}",
      "נבנית לפי פרופיל העיצוב, סוג השיעור ופרטי היצירה.",
      "lesson",
      ["introeditor[text]"],
      exactField("introeditor[text]"),
    ),
    fieldValue(
      "work.gradeCategory",
      "קטגוריית הציון של היצירה",
      "{{work.gradeCategory}}",
      "נשארת לפי קורס היעד ואינה מועתקת מקטגוריית הציון של דף הדוגמה.",
      "target",
      ["gradecat"],
      exactField("gradecat"),
    ),
    collectionValue(
      "worksheet.contentPages",
      "עמודי תוכן",
      "{{worksheet.contentPages}}",
      "נוצרים מן התוכן שנקרא בכל עמוד במסמך השיעור.",
      "lesson",
    ),
    collectionValue(
      "worksheet.questions",
      "שאלות ותשובות",
      "{{worksheet.questions}}",
      "נוצרות מן השאלות, האפשרויות והתשובות שנקראו במסמך.",
      "lesson",
    ),
  ],
  book: [
    fieldValue(
      "teacherGuide.name",
      "שם מדריך המורה",
      "{{teacherGuide.name}}",
      "נבנה משם היצירה בפורמט של ספר מדריך למורה.",
      "work",
      ["name"],
      exactField("name"),
    ),
    fieldValue(
      "teacherGuide.instructionsHtml",
      "תיאור מדריך המורה",
      "{{teacherGuide.instructionsHtml}}",
      "נבנה משם היצירה ומסביר שהספר מכיל הנחיות ותשובות למורה.",
      "work",
      ["introeditor[text]"],
      exactField("introeditor[text]"),
    ),
    collectionValue(
      "teacherGuide.chapters",
      "פרקי מדריך ותשובות",
      "{{teacherGuide.chapters}}",
      "נוצרים מן ההנחיות והתשובות של כל שיעורי היצירה.",
      "work",
    ),
  ],
  wordcloud: COMMON_ACTIVITY_VALUES,
  stickynotes: COMMON_ACTIVITY_VALUES,
  forum: [
    ...COMMON_ACTIVITY_VALUES,
    collectionValue(
      "forum.discussion",
      "נושא ותוכן הדיון",
      "{{forum.discussion}}",
      "נוצרים מנוסח שאלת הפורום לאחר יצירת הרכיב.",
      "question",
    ),
  ],
  choice: [
    ...COMMON_ACTIVITY_VALUES,
    fieldValue(
      "choice.options",
      "אפשרויות הסקר",
      "{{choice.options}}",
      "נלקחות מאפשרויות התשובה של שאלת הסקר במסמך.",
      "question",
      ["option[*]"],
      (fieldName) => /^option\[\d+\]$/u.test(fieldName),
    ),
  ],
  quiz: [
    fieldValue(
      "quiz.name",
      "שם הבוחן",
      "{{quiz.name}}",
      "נבנה משם השיעור או ההערכה.",
      "lesson",
      ["name"],
      exactField("name"),
    ),
    fieldValue(
      "quiz.instructionsHtml",
      "הנחיית הבוחן",
      "{{quiz.instructionsHtml}}",
      "נבנית מפרטי ההערכה והנחיות השיעור.",
      "lesson",
      ["introeditor[text]"],
      exactField("introeditor[text]"),
    ),
    collectionValue(
      "quiz.questions",
      "שאלות הבוחן",
      "{{quiz.questions}}",
      "נוצרות מן השאלות שסומנו עבור הבוחן במסמך.",
      "lesson",
    ),
  ],
};

function publicDynamicValue(
  definition: DynamicValueDefinition,
): MoodleTemplateDynamicValue {
  const {
    defaultValueTemplate: configuredDefaultValueTemplate,
    matches: _matches,
    ...value
  } = definition;
  const defaultValueTemplate = configuredDefaultValueTemplate ?? value.token;
  return {
    ...value,
    defaultValueTemplate,
    enabled: true,
    valueTemplate: defaultValueTemplate,
  };
}

export function getMoodleTemplateDynamicValues(
  moduleKind: MoodleDynamicModuleKind,
): MoodleTemplateDynamicValue[] {
  return DYNAMIC_VALUES_BY_KIND[moduleKind].map(publicDynamicValue);
}

export function isMoodleTemplateDynamicFormField(
  moduleKind: MoodleDynamicModuleKind,
  fieldName: string,
): boolean {
  return DYNAMIC_VALUES_BY_KIND[moduleKind].some(
    (definition) => definition.matches?.(fieldName) ?? false,
  );
}

export function withMoodleTemplateDynamicValues<T extends MoodleTemplateSnapshotLike>(
  snapshot: T,
  explicitModuleKind?: MoodleDynamicModuleKind,
): T & { dynamicValues: MoodleTemplateDynamicValue[] } {
  const moduleKind = explicitModuleKind ?? snapshot.moduleKind;
  if (!moduleKind) {
    return {
      ...snapshot,
      dynamicValues: [],
    };
  }

  const definitions = DYNAMIC_VALUES_BY_KIND[moduleKind];
  const storedDynamicValues = new Map(
    (snapshot.dynamicValues ?? []).map((value) => [value.key, value]),
  );
  const dynamicValues = definitions.map((definition) => {
    const defaultValue = publicDynamicValue(definition);
    const storedValue = storedDynamicValues.get(definition.key);
    return {
      ...defaultValue,
      enabled:
        definition.target === "collection"
          ? storedValue?.enabled !== false
          : true,
      valueTemplate:
        definition.source !== "target"
        && typeof storedValue?.valueTemplate === "string"
          ? storedValue.valueTemplate === definition.token
            && defaultValue.valueTemplate !== definition.token
              ? defaultValue.valueTemplate
              : storedValue.valueTemplate
          : defaultValue.valueTemplate,
    };
  });
  const dynamicValuesByKey = new Map(dynamicValues.map((value) => [value.key, value]));
  const sections = snapshot.sections.map((section) => ({
    ...section,
    fields: section.fields.map((field) => {
      const { dynamicValue: _dynamicValue, ...rest } = field;
      const definition = definitions.find((candidate) => candidate.matches?.(field.name));
      return definition
        ? { ...rest, dynamicValue: dynamicValuesByKey.get(definition.key) }
        : rest;
    }),
  }));

  return {
    ...snapshot,
    dynamicValues,
    sections,
  };
}
