import { BadRequestException, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { createTemplateSettings } from "../word-lesson/template-settings/defaults";
import {
  renderTemplateSection,
  renderTemplateString,
  type RenderTemplateItem,
} from "../word-lesson/template-settings/renderer";
import {
  TEMPLATE_CONTENT_KEYS,
  TEMPLATE_QUESTION_KEYS,
  TEMPLATE_WORKSHEET_KEYS,
  type TemplateContentKey,
  type TemplateDesignProfile,
  type TemplateGroupKey,
  type TemplatePreviewContext,
  type TemplateQuestionKey,
  type TemplateSettings,
  type TemplateValidationError,
  type TemplateWorksheetKey,
} from "../word-lesson/template-settings/types";
import {
  normalizeTemplateSettings,
  validateTemplateSettings,
} from "../word-lesson/template-settings/validator";
import {
  applyToshbaThemeHtml,
  resolveToshbaTheme,
} from "../word-lesson/template-settings/toshbaTheme";
import type {
  MoodleModuleTemplateKind,
  MoodleModuleTemplateSnapshot,
  MoodleWorksheetTemplateSnapshot,
} from "./moodle-question-sync.service";
import { MOODLE_MODULE_TEMPLATE_KINDS } from "./moodle-question-sync.service";
import {
  BUILT_IN_TEMPLATE_PROFILE_IDS,
  createBuiltInMoodleTemplatePresets,
  MOODLE_TEMPLATE_PRESET_VERSION,
  type BuiltInTemplateProfileId,
} from "./moodle-template-presets";
import {
  withMoodleTemplateDynamicValues,
  type MoodleTemplateConfigurationUpdate,
} from "./moodle-template-dynamics";

type MoodleModuleTemplateCollection = Partial<
  Record<MoodleModuleTemplateKind, MoodleModuleTemplateSnapshot>
>;

type LegacyMoodleModuleTemplateSnapshot = Omit<MoodleModuleTemplateSnapshot, "moduleKind"> & {
  moduleKind: MoodleModuleTemplateKind | "activity";
};

type StoredMoodleModuleTemplateCollection = MoodleModuleTemplateCollection & {
  activity?: LegacyMoodleModuleTemplateSnapshot;
};

type StoredTemplateSettings = {
  version: number;
  moodlePresetVersion: number;
  profiles: Record<string, TemplateSettings>;
  metadata: Record<string, StoredTemplateProfileMetadata>;
  moodleModuleTemplates: Record<string, StoredMoodleModuleTemplateCollection>;
  worksheetTemplates: Record<string, MoodleWorksheetTemplateSnapshot>;
};

type StoredTemplateProfileMetadata = {
  baseProfile: TemplateDesignProfile;
  createdAt: string;
  description: string;
  label: string;
};

export type TemplateSettingsProfileState = {
  baseProfile: TemplateDesignProfile;
  builtIn: boolean;
  customized: boolean;
  description: string;
  label: string;
  profile: string;
  settings: TemplateSettings;
  moodleTemplates: Record<MoodleModuleTemplateKind, MoodleModuleTemplateSnapshot | null>;
  worksheetTemplate: MoodleWorksheetTemplateSnapshot | null;
};

export type TemplatePreviewRequest = {
  group: TemplateGroupKey;
  key: string;
  profile: string;
  settings?: unknown;
};

const EMPTY_STORE: StoredTemplateSettings = {
  version: 7,
  moodlePresetVersion: 0,
  profiles: {},
  metadata: {},
  moodleModuleTemplates: {},
  worksheetTemplates: {},
};

const BUILT_IN_PROFILES: Record<
  BuiltInTemplateProfileId,
  { baseProfile: TemplateDesignProfile; description: string; label: string }
> = {
  literature: {
    baseProfile: "literature",
    label: "דרמה ושירה",
    description: "השפה העיצובית של גלישת רוח לקורס דרמה ושירה",
  },
  hemed: {
    baseProfile: "literature",
    label: "ספרות חמ״ד",
    description: "השפה העיצובית של ספרות תשפ״א בחמ״ד",
  },
  bible: {
    baseProfile: "bible",
    label: "תנ״ך",
    description: "פסוקים, פרשנות ותוכן מקראי",
  },
  toshba: {
    baseProfile: "toshba",
    label: "תושב״ע",
    description: "משנה, פרשנות ותוכן תורה שבעל פה בעשר חטיבות נושא",
  },
};

function migrateSeparatedReligiousProfileCatalogs(
  store: StoredTemplateSettings,
  sourceVersion: number,
): StoredTemplateSettings {
  if (sourceVersion >= 7) {
    return store;
  }

  for (const [profileId, storedSettings] of Object.entries(store.profiles)) {
    const baseProfile = isBuiltInProfile(profileId)
      ? BUILT_IN_PROFILES[profileId].baseProfile
      : store.metadata[profileId]?.baseProfile ?? storedSettings.profile ?? "literature";
    if (baseProfile !== "bible" && baseProfile !== "toshba") {
      continue;
    }

    const defaults = createTemplateSettings(baseProfile);
    const normalized = normalizeTemplateSettings(storedSettings, defaults);
    const enabledByKey = new Map(
      normalized.components.content.map((component) => [component.key, component.enabled]),
    );
    normalized.components.content = defaults.components.content.map((component) => ({
      ...component,
      enabled: component.required ? true : enabledByKey.get(component.key) ?? component.enabled,
    }));
    store.profiles[profileId] = normalized;
  }

  store.version = 7;
  return store;
}

function isBuiltInProfile(value: string): value is BuiltInTemplateProfileId {
  return BUILT_IN_TEMPLATE_PROFILE_IDS.includes(value as BuiltInTemplateProfileId);
}

function seedBuiltInMoodleTemplates(
  store: StoredTemplateSettings,
): StoredTemplateSettings {
  if (store.moodlePresetVersion >= MOODLE_TEMPLATE_PRESET_VERSION) {
    return store;
  }

  const presets = createBuiltInMoodleTemplatePresets();
  for (const profile of BUILT_IN_TEMPLATE_PROFILE_IDS) {
    const storedTemplates = store.moodleModuleTemplates[profile] ?? {};
    for (const [kind, snapshot] of Object.entries(presets[profile])) {
      const moduleKind = kind as MoodleModuleTemplateKind;
      if (!storedTemplates[moduleKind] && snapshot) {
        storedTemplates[moduleKind] = structuredClone(snapshot);
      }
    }
    store.moodleModuleTemplates[profile] = storedTemplates;
    const worksheet = storedTemplates.worksheet;
    if (worksheet && !store.worksheetTemplates[profile]) {
      store.worksheetTemplates[profile] = structuredClone(worksheet);
    }
  }

  store.moodlePresetVersion = MOODLE_TEMPLATE_PRESET_VERSION;
  return store;
}

function asWorksheetModuleTemplate(
  snapshot: MoodleWorksheetTemplateSnapshot,
): MoodleModuleTemplateSnapshot {
  const stored = snapshot as Partial<MoodleModuleTemplateSnapshot>;
  return withMoodleTemplateDynamicValues({
    ...snapshot,
    moduleKind: "worksheet",
    moduleLabel: stored.moduleLabel?.trim() || "דף עבודה",
    moduleName: stored.moduleName?.trim() || "moeworksheets",
  }, "worksheet");
}

function emptyMoodleTemplates(): Record<
  MoodleModuleTemplateKind,
  MoodleModuleTemplateSnapshot | null
> {
  return Object.fromEntries(
    MOODLE_MODULE_TEMPLATE_KINDS.map((kind) => [kind, null]),
  ) as Record<MoodleModuleTemplateKind, MoodleModuleTemplateSnapshot | null>;
}

function moduleKindForModuleName(moduleName: string): MoodleModuleTemplateKind | null {
  const normalized = moduleName.trim().toLowerCase();
  if (normalized === "moeworksheets") {
    return "worksheet";
  }
  return MOODLE_MODULE_TEMPLATE_KINDS.includes(normalized as MoodleModuleTemplateKind)
    ? normalized as MoodleModuleTemplateKind
    : null;
}

function normalizeStoredMoodleModuleTemplates(
  value: unknown,
): Record<string, StoredMoodleModuleTemplateCollection> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }

  const normalizedProfiles: Record<string, StoredMoodleModuleTemplateCollection> = {};
  for (const [profile, rawCollection] of Object.entries(value)) {
    if (!rawCollection || typeof rawCollection !== "object" || Array.isArray(rawCollection)) {
      continue;
    }
    const raw = rawCollection as Record<string, LegacyMoodleModuleTemplateSnapshot | undefined>;
    const collection: StoredMoodleModuleTemplateCollection = {};
    for (const kind of MOODLE_MODULE_TEMPLATE_KINDS) {
      const snapshot = raw[kind];
      if (!snapshot) {
        continue;
      }
      collection[kind] = withMoodleTemplateDynamicValues({
        ...snapshot,
        moduleKind: kind,
      }, kind);
    }

    const legacyActivity = raw.activity;
    if (legacyActivity) {
      const inferredKind = moduleKindForModuleName(legacyActivity.moduleName ?? "");
      if (inferredKind && !collection[inferredKind]) {
        collection[inferredKind] = withMoodleTemplateDynamicValues({
          ...legacyActivity,
          moduleKind: inferredKind,
        }, inferredKind);
      }
    }
    if (Object.keys(collection).length > 0) {
      normalizedProfiles[profile] = collection;
    }
  }
  return normalizedProfiles;
}

function normalizeProfileLabel(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/\s+/gu, " ") : "";
}

const MAX_FIXED_FIELD_VALUE_LENGTH = 200_000;
const MAX_DYNAMIC_TEMPLATE_LENGTH = 100_000;
const UNSAFE_DYNAMIC_TEMPLATE_PATTERN = /<\s*script\b|\bon[a-z]+\s*=|javascript\s*:/iu;

function applyMoodleTemplateConfiguration(
  snapshot: MoodleModuleTemplateSnapshot,
  moduleKind: MoodleModuleTemplateKind,
  input?: MoodleTemplateConfigurationUpdate,
): MoodleModuleTemplateSnapshot {
  const decorated = withMoodleTemplateDynamicValues(snapshot, moduleKind);
  if (!input) {
    return decorated;
  }

  const currentDynamicValues = new Map(
    decorated.dynamicValues.map((value) => [value.key, value]),
  );
  for (const update of input.dynamicValues ?? []) {
    const current = currentDynamicValues.get(update.key);
    if (!current) {
      throw new BadRequestException(`Unknown dynamic Moodle setting: ${update.key}`);
    }
    if (current.target === "field" && update.enabled === false) {
      throw new BadRequestException(`Required dynamic Moodle setting cannot be disabled: ${update.key}`);
    }
    if (
      current.source === "target"
      && update.valueTemplate !== undefined
      && update.valueTemplate !== current.token
    ) {
      throw new BadRequestException(`Target-controlled Moodle setting cannot be edited: ${update.key}`);
    }
    const valueTemplate = update.valueTemplate ?? current.valueTemplate;
    if (valueTemplate.length > MAX_DYNAMIC_TEMPLATE_LENGTH) {
      throw new BadRequestException(`Dynamic Moodle setting is too long: ${update.key}`);
    }
    const requiredTokens = current.variables.length > 0
      ? current.variables.map((variable) => variable.token)
      : [current.token];
    if (
      current.target === "field"
      && requiredTokens.some((token) => !valueTemplate.includes(token))
    ) {
      throw new BadRequestException(`Dynamic Moodle setting must include its token: ${update.key}`);
    }
    if (UNSAFE_DYNAMIC_TEMPLATE_PATTERN.test(valueTemplate)) {
      throw new BadRequestException(`Dynamic Moodle setting contains unsafe HTML: ${update.key}`);
    }
    currentDynamicValues.set(update.key, {
      ...current,
      enabled: current.target === "field" ? true : update.enabled ?? current.enabled,
      valueTemplate,
    });
  }

  const fixedOverrides = input.fixedOverrides ?? {};
  const knownFields = new Map(
    decorated.sections.flatMap((section) => section.fields).map((field) => [field.name, field]),
  );
  for (const [name, value] of Object.entries(fixedOverrides)) {
    const field = knownFields.get(name);
    if (!field) {
      throw new BadRequestException(`Unknown fixed Moodle setting: ${name}`);
    }
    if (field.dynamicValue) {
      throw new BadRequestException(`Dynamic Moodle setting cannot be saved as fixed: ${name}`);
    }
    if (field.kind === "password") {
      throw new BadRequestException(`Sensitive Moodle setting cannot be stored: ${name}`);
    }
    if (value !== null && value.length > MAX_FIXED_FIELD_VALUE_LENGTH) {
      throw new BadRequestException(`Fixed Moodle setting is too long: ${name}`);
    }
    if (value !== null && field.kind === "number" && !Number.isFinite(Number(value))) {
      throw new BadRequestException(`Fixed Moodle setting must be numeric: ${name}`);
    }
    if (value !== null && field.kind === "boolean" && value !== "0" && value !== "1") {
      throw new BadRequestException(`Fixed Moodle setting must be boolean: ${name}`);
    }
    if (
      value !== null
      && field.options?.length
      && !field.options.some((option) => option.value === value)
    ) {
      throw new BadRequestException(`Fixed Moodle setting has an invalid option: ${name}`);
    }
  }

  const dynamicValues = Array.from(currentDynamicValues.values());
  const sections = decorated.sections.map((section) => ({
    ...section,
    fields: section.fields.map((field) => {
      const nextOverride = Object.hasOwn(fixedOverrides, field.name)
        ? fixedOverrides[field.name]
        : undefined;
      const currentDynamicValue = field.dynamicValue
        ? currentDynamicValues.get(field.dynamicValue.key)
        : undefined;
      const nextField = {
        ...field,
        ...(currentDynamicValue ? { dynamicValue: currentDynamicValue } : {}),
      };
      if (nextOverride === null) {
        delete nextField.overrideValue;
      } else if (nextOverride !== undefined) {
        nextField.overrideValue = nextOverride;
      }
      return nextField;
    }),
  }));

  return withMoodleTemplateDynamicValues({
    ...decorated,
    dynamicValues,
    sections,
  }, moduleKind);
}

function isFileNotFound(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: string }).code === "ENOENT",
  );
}

function isContentKey(value: string): value is TemplateContentKey {
  return TEMPLATE_CONTENT_KEYS.includes(value as TemplateContentKey);
}

function isQuestionKey(value: string): value is TemplateQuestionKey {
  return TEMPLATE_QUESTION_KEYS.includes(value as TemplateQuestionKey);
}

function isWorksheetKey(value: string): value is TemplateWorksheetKey {
  return TEMPLATE_WORKSHEET_KEYS.includes(value as TemplateWorksheetKey);
}

function composeSectionHtml(
  shellTemplate: string,
  rendered: { shellHtml: string; supplementaryHtml: string },
): string {
  if (/\[\[\s*supplementaryHtml\s*\]\]/u.test(shellTemplate)) {
    return rendered.shellHtml;
  }
  return [rendered.shellHtml, rendered.supplementaryHtml].filter(Boolean).join("\n");
}

function createSampleContext(
  group: TemplateGroupKey,
  key: string,
  profile: TemplateDesignProfile,
): TemplatePreviewContext {
  const contentSamples: Record<TemplateContentKey, string> = {
    pageTitle: "<strong>מפגש ראשון עם היצירה</strong>",
    segmentTitle: "<strong>ברכות על פירות וירקות</strong>",
    sectionTitle: "<strong>קריאה והעמקה</strong>",
    pageBody:
      "<p>קראו את הקטע ושימו לב לאופן שבו הדמות מתמודדת עם השינוי.</p><p>התוכן נשמר בפסקאות קצרות ונגישות.</p>",
    styledText: "<p>זהו טקסט מודגש שמקבל מעטפת חזותית ייחודית לשיעור.</p>",
    instructions: "<p>קראו את המקור ולאחר מכן ענו על השאלות.</p>",
    gather: "<p>חזרו אל השאלה שפתחה את השיעור וכתבו מה התחדש לכם.</p>",
    practiceExam: "<p>ענו על שאלת הבגרות ונמקו את תשובתכם בעזרת המקור.</p>",
    thought: "<p>מה לדעתכם מניע את הדמות לפעול כך?</p>",
    deepening: "<p>עיינו במקור המורחב וחשבו כיצד הוא מוסיף להבנת המשנה.</p>",
    concept: "<p><strong>בדיעבד</strong> - לאחר מעשה.</p>",
    scripture:
      "<p>וַיְהִי אַחַר הַדְּבָרִים הָאֵלֶּה, וַיֹּאמֶר ה' אֶל עֶזְרָא.</p>",
    mishnaSource: "<p>מֵאֵימָתַי קוֹרִין אֶת שְׁמַע בְּעַרְבִית?</p>",
    commentary:
      "<p>הפרשן מדגיש את הקשר שבין ההחלטה האישית לבין האחריות הציבורית.</p>",
    mishnaCommentary:
      "<p>פירוש משנת רפאל מסביר את טעמה של המשנה ואת הדין העולה ממנה.</p>",
    earlyCommentary:
      "<p>פרשנות הראשונים מדגישה את משמעות לשון המשנה.</p>",
    lateCommentary:
      "<p>פרשנות האחרונים קושרת בין עקרונות המשנה למציאות בת זמננו.</p>",
    summary: "<p>בשלב זה הכרנו את הדמויות, את הרקע ואת השאלה המרכזית של השיעור.</p>",
    pageSummary: "<p>בעמוד זה למדנו את המקור, את המושגים ואת המחלוקת המרכזית.</p>",
    video: "<p>צפו בסרטון וחשבו איזו נקודת מבט חדשה הוא מוסיף.</p>",
    audio: "<p>האזינו לקטע ושימו לב למילים המודגשות.</p>",
    table: "<p><strong>נושא</strong> | <strong>פירוט</strong></p><p>מקום | ערבות מואב</p>",
    link: "<p>פתחו את המקור המצורף וקראו את החלק המסומן.</p>",
  };

  return {
    meta: {
      unitName: profile === "toshba" ? "ברכות" : "עזרא",
      cluster: "מקבץ ג",
      pair: "צמד 1",
      lessonNumber: "1",
      lessonName: profile === "toshba" ? "מאימתי קורין את שמע" : "פתיחה ומבוא",
      lessonType: "הקדמה ומבוא",
      mishnaReference: "משנה ברכות פרק א משנה ב",
    },
    page: {
      number: 2,
      title: "קריאה והעמקה",
    },
    question: {
      number: 3,
      type: key,
      sourceLink: "https://example.org/source",
      promptHtml: "<p>מה ניתן ללמוד מן הקטע על בחירתה של הדמות?</p>",
    },
    content: {
      kind: key,
      textHtml: group === "content" && isContentKey(key) ? contentSamples[key] : contentSamples.pageBody,
      mediaHtml: "",
      videoUrl: "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
      videoEmbedUrl: "https://www.youtube.com/embed/aqz-KE-bpKQ",
      linkUrl: "https://www.sefaria.org.il/",
      imageUrl: "https://lomdot.education.gov.il/sulamot/tenlamilim/mark.png",
    },
    media: {
      kind: key === "video" ? "iframe" : "link",
      url: key === "video" ? "https://www.youtube.com/embed/aqz-KE-bpKQ" : "https://www.sefaria.org.il/",
      displayUrl: key === "video" ? "youtube.com" : "sefaria.org.il",
      hostLabel: key === "video" ? "YouTube" : "ספריא",
      title: key === "video" ? "סרטון פתיחה לשיעור" : "מקור להעמקה",
      description: "מקור חיצוני שנפתח בחלון חדש.",
    },
    worksheet: {
      clusterPairLabel: "מקבץ ג | צמד 1",
      description: profile === "toshba"
        ? "נלמד מה קורה כאשר מחליפים בין ברכות פרי העץ ופרי האדמה."
        : "היכרות עם נושא השיעור והמשימה המרכזית.",
      imageUrl: "https://lomdot.education.gov.il/sulamot/toshba/1d.png",
      lessonBadge: profile === "literature" ? "🌱 הקדמה ומבוא" : "שיעור פתיחה",
      lessonTitle:
        profile === "toshba" ? "ברכות על פירות וירקות, ברכת שהכל" : "פתיחה ומבוא",
      numbering: "2",
      reference: profile === "toshba" ? "משנה ברכות פרק א משנה ב" : "עזרא פרק א",
      workName: profile === "literature" ? "גאווה" : profile === "toshba" ? "ברכות" : "עזרא",
    },
    answers: {
      count: 3,
      itemsHtml: "",
    },
    promptHtml: "",
    supplementaryHtml: "",
  };
}

function createSampleItems(): RenderTemplateItem[] {
  return [
    {
      index: 1,
      textHtml: "הדמות מקבלת אחריות על מעשיה",
      leftHtml: "אחריות",
      rightHtml: "בחירה לפעול למען הכלל",
      isCorrect: true,
      bracketedText: "אחריות",
    },
    {
      index: 2,
      textHtml: "הדמות מתעלמת מן המתרחש",
      leftHtml: "התלבטות",
      rightHtml: "בחינה של כמה דרכי פעולה",
      isCorrect: false,
      bracketedText: "התלבטות",
    },
    {
      index: 3,
      textHtml: "הדמות בוחרת בדרך חדשה",
      leftHtml: "שינוי",
      rightHtml: "מעבר מן המצב הקיים לפעולה",
      isCorrect: true,
      bracketedText: "שינוי",
    },
  ];
}

@Injectable()
export class TemplateSettingsService {
  private readonly storagePath = path.resolve(
    process.cwd(),
    process.env.TEMPLATE_SETTINGS_PATH?.trim() || "output/config/template-settings.json",
  );

  async list(): Promise<{ profiles: TemplateSettingsProfileState[] }> {
    const store = await this.readStore();
    const profileIds = [
      ...BUILT_IN_TEMPLATE_PROFILE_IDS,
      ...Object.keys(store.metadata).sort((left, right) =>
        store.metadata[left].createdAt.localeCompare(store.metadata[right].createdAt),
      ),
    ];
    return {
      profiles: await Promise.all(profileIds.map((profile) => this.buildState(profile, store))),
    };
  }

  async get(profile: string): Promise<TemplateSettingsProfileState> {
    return this.buildState(profile, await this.readStore());
  }

  async getSettings(profile: string): Promise<TemplateSettings> {
    return (await this.get(profile)).settings;
  }

  async renderWorksheetInstructions(
    profile: string,
    context: TemplatePreviewContext,
  ): Promise<string> {
    const state = await this.get(profile);
    const settings = state.settings;
    const section = settings.templates.worksheet.examinerInstructions;
    const rendered = renderTemplateSection(section, context, []);
    const html = composeSectionHtml(section.shellHtml, rendered);
    if (state.baseProfile !== "toshba" || settings.stylePolicy === "configured-only") {
      return html;
    }

    return applyToshbaThemeHtml(
      html,
      resolveToshbaTheme([
        context.meta.unitName,
        context.meta.lessonName,
        context.meta.mishnaReference,
        context.worksheet?.workName,
        context.worksheet?.lessonTitle,
        context.worksheet?.reference,
      ]),
    );
  }

  async getWorksheetTemplate(profile: string): Promise<MoodleWorksheetTemplateSnapshot | null> {
    return this.getMoodleModuleTemplate(profile, "worksheet");
  }

  async saveWorksheetTemplate(
    profile: string,
    snapshot: MoodleWorksheetTemplateSnapshot,
  ): Promise<TemplateSettingsProfileState> {
    return this.saveMoodleModuleTemplate(profile, "worksheet", asWorksheetModuleTemplate(snapshot));
  }

  async removeWorksheetTemplate(profile: string): Promise<TemplateSettingsProfileState> {
    return this.removeMoodleModuleTemplate(profile, "worksheet");
  }

  async getMoodleModuleTemplate(
    profile: string,
    moduleKind: MoodleModuleTemplateKind,
  ): Promise<MoodleModuleTemplateSnapshot | null> {
    const store = await this.readStore();
    await this.buildState(profile, store);
    const stored = store.moodleModuleTemplates[profile]?.[moduleKind] ?? null;
    if (stored) {
      return moduleKind === "worksheet" ? asWorksheetModuleTemplate(stored) : stored;
    }
    const legacyWorksheet = moduleKind === "worksheet"
      ? store.worksheetTemplates[profile]
      : null;
    return legacyWorksheet ? asWorksheetModuleTemplate(legacyWorksheet) : null;
  }

  async saveMoodleModuleTemplate(
    profile: string,
    moduleKind: MoodleModuleTemplateKind,
    snapshot: MoodleModuleTemplateSnapshot,
    configuration?: MoodleTemplateConfigurationUpdate,
  ): Promise<TemplateSettingsProfileState> {
    const store = await this.readStore();
    await this.buildState(profile, store);
    if (snapshot.moduleKind !== moduleKind) {
      throw new BadRequestException("Moodle module template kind does not match the target slot");
    }
    const normalizedSnapshot = applyMoodleTemplateConfiguration(
      snapshot,
      moduleKind,
      configuration,
    );
    store.moodleModuleTemplates[profile] = {
      ...(store.moodleModuleTemplates[profile] ?? {}),
      [moduleKind]: normalizedSnapshot,
    };
    if (moduleKind === "worksheet") {
      store.worksheetTemplates[profile] = normalizedSnapshot;
    }
    await this.writeStore(store);
    return this.buildState(profile, store);
  }

  async updateMoodleModuleTemplateConfiguration(
    profile: string,
    moduleKind: MoodleModuleTemplateKind,
    configuration: MoodleTemplateConfigurationUpdate,
  ): Promise<TemplateSettingsProfileState> {
    const store = await this.readStore();
    await this.buildState(profile, store);
    const snapshot = store.moodleModuleTemplates[profile]?.[moduleKind];
    if (!snapshot) {
      throw new BadRequestException("Moodle module template is not configured");
    }
    const updated = applyMoodleTemplateConfiguration(
      moduleKind === "worksheet" ? asWorksheetModuleTemplate(snapshot) : snapshot,
      moduleKind,
      configuration,
    );
    store.moodleModuleTemplates[profile] = {
      ...(store.moodleModuleTemplates[profile] ?? {}),
      [moduleKind]: updated,
    };
    if (moduleKind === "worksheet") {
      store.worksheetTemplates[profile] = updated;
    }
    await this.writeStore(store);
    return this.buildState(profile, store);
  }

  async removeMoodleModuleTemplate(
    profile: string,
    moduleKind: MoodleModuleTemplateKind,
  ): Promise<TemplateSettingsProfileState> {
    const store = await this.readStore();
    await this.buildState(profile, store);
    if (store.moodleModuleTemplates[profile]) {
      delete store.moodleModuleTemplates[profile][moduleKind];
      if (Object.keys(store.moodleModuleTemplates[profile]).length === 0) {
        delete store.moodleModuleTemplates[profile];
      }
    }
    if (moduleKind === "worksheet") {
      delete store.worksheetTemplates[profile];
    }
    await this.writeStore(store);
    return this.buildState(profile, store);
  }

  async save(profile: string, input: unknown): Promise<TemplateSettingsProfileState> {
    const store = await this.readStore();
    const currentState = await this.buildState(profile, store);
    const defaults = createTemplateSettings(currentState.baseProfile);
    const normalized = normalizeTemplateSettings(input, defaults);
    normalized.profile = currentState.baseProfile;
    normalized.version = Math.max(1, (store.profiles[profile]?.version ?? 0) + 1);
    normalized.updatedAt = new Date().toISOString();

    const validationErrors = validateTemplateSettings(normalized, defaults);
    if (validationErrors.length > 0) {
      throw new BadRequestException({
        message: "Template settings are invalid",
        validationErrors,
      });
    }

    store.profiles[profile] = normalized;
    await this.writeStore(store);
    return this.buildState(profile, store);
  }

  async duplicate(
    sourceProfile: string,
    labelInput: unknown,
    input?: unknown,
  ): Promise<TemplateSettingsProfileState> {
    const store = await this.readStore();
    const sourceState = await this.buildState(sourceProfile, store);
    const label = normalizeProfileLabel(labelInput);
    if (label.length < 2 || label.length > 80) {
      throw new BadRequestException("Profile label must contain 2-80 characters");
    }

    const existingLabels = [
      ...Object.values(BUILT_IN_PROFILES).map((item) => item.label),
      ...Object.values(store.metadata).map((item) => item.label),
    ];
    if (existingLabels.some((item) => item.localeCompare(label, "he", { sensitivity: "base" }) === 0)) {
      throw new BadRequestException("A design profile with this label already exists");
    }

    const defaults = createTemplateSettings(sourceState.baseProfile);
    const normalized = normalizeTemplateSettings(input ?? sourceState.settings, defaults);
    normalized.profile = sourceState.baseProfile;
    normalized.version = 1;
    normalized.updatedAt = new Date().toISOString();
    const validationErrors = validateTemplateSettings(normalized, defaults);
    if (validationErrors.length > 0) {
      throw new BadRequestException({
        message: "Template settings are invalid",
        validationErrors,
      });
    }

    const profile = `custom-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
    store.profiles[profile] = normalized;
    store.metadata[profile] = {
      baseProfile: sourceState.baseProfile,
      createdAt: normalized.updatedAt,
      description: `עותק של ${sourceState.label}`,
      label,
    };
    if (store.worksheetTemplates[sourceProfile]) {
      store.worksheetTemplates[profile] = structuredClone(
        store.worksheetTemplates[sourceProfile],
      );
    }
    if (store.moodleModuleTemplates[sourceProfile]) {
      store.moodleModuleTemplates[profile] = structuredClone(
        store.moodleModuleTemplates[sourceProfile],
      );
    }
    await this.writeStore(store);
    return this.buildState(profile, store);
  }

  async delete(profile: string): Promise<{
    deletedProfile: string;
    fallbackProfile: TemplateDesignProfile;
  }> {
    if (isBuiltInProfile(profile)) {
      throw new BadRequestException("Built-in design profiles cannot be deleted");
    }
    const store = await this.readStore();
    const metadata = store.metadata[profile];
    if (!metadata) {
      throw new BadRequestException("Unknown template profile");
    }
    delete store.profiles[profile];
    delete store.metadata[profile];
    delete store.moodleModuleTemplates[profile];
    delete store.worksheetTemplates[profile];
    await this.writeStore(store);
    return {
      deletedProfile: profile,
      fallbackProfile: metadata.baseProfile,
    };
  }

  async reset(profile: string): Promise<TemplateSettingsProfileState> {
    const store = await this.readStore();
    if (isBuiltInProfile(profile)) {
      delete store.profiles[profile];
    } else {
      const metadata = store.metadata[profile];
      if (!metadata) {
        throw new BadRequestException("Unknown template profile");
      }
      const defaults = createTemplateSettings(metadata.baseProfile);
      defaults.profile = metadata.baseProfile;
      defaults.version = Math.max(1, (store.profiles[profile]?.version ?? 0) + 1);
      defaults.updatedAt = new Date().toISOString();
      store.profiles[profile] = defaults;
    }
    await this.writeStore(store);
    return this.buildState(profile, store);
  }

  async preview(request: TemplatePreviewRequest): Promise<{
    html: string;
    validationErrors: TemplateValidationError[];
  }> {
    const state = await this.get(request.profile);
    const defaults = createTemplateSettings(state.baseProfile);
    const settings = request.settings
      ? normalizeTemplateSettings(request.settings, defaults)
      : state.settings;
    settings.profile = state.baseProfile;
    const validationErrors = validateTemplateSettings(settings, defaults);

    const section =
      request.group === "content"
        ? isContentKey(request.key)
          ? settings.templates.content[request.key]
          : null
        : request.group === "questions"
          ? isQuestionKey(request.key)
            ? settings.templates.questions[request.key]
            : null
          : isWorksheetKey(request.key)
            ? settings.templates.worksheet[request.key]
            : null;

    if (!section) {
      throw new BadRequestException("Unknown template section");
    }

    if (validationErrors.some((error) => error.code === "unsafe_html")) {
      return { html: "", validationErrors };
    }

    const context = createSampleContext(request.group, request.key, state.baseProfile);
    if (context.content && request.group === "content") {
      const mediaHtml =
        request.key === "video"
          ? renderTemplateString(section.iframeHtml, context)
          : request.key === "link"
            ? renderTemplateString(section.linkCardHtml || section.iframeHtml, context)
            : "";
      context.content = {
        ...context.content,
        mediaHtml,
      };
    }

    const rendered = renderTemplateSection(
      section,
      context,
      request.group === "questions" ? createSampleItems() : [],
    );

    const html = composeSectionHtml(section.shellHtml, rendered);
    return {
      html:
        state.baseProfile === "toshba"
          ? applyToshbaThemeHtml(
              html,
              resolveToshbaTheme([
                context.meta.unitName,
                context.meta.lessonName,
                context.meta.mishnaReference,
                context.worksheet?.workName,
              ]),
            )
          : html,
      validationErrors,
    };
  }

  private async buildState(
    profile: string,
    store: StoredTemplateSettings,
  ): Promise<TemplateSettingsProfileState> {
    const builtIn = isBuiltInProfile(profile);
    let baseProfile: TemplateDesignProfile;
    let description: string;
    let label: string;
    if (builtIn) {
      baseProfile = BUILT_IN_PROFILES[profile].baseProfile;
      description = BUILT_IN_PROFILES[profile].description;
      label = BUILT_IN_PROFILES[profile].label;
    } else {
      const metadata = store.metadata[profile];
      if (!metadata) {
        throw new BadRequestException("Unknown template profile");
      }
      baseProfile = metadata.baseProfile;
      description = metadata.description;
      label = metadata.label;
    }
    const defaults = createTemplateSettings(baseProfile);
    const stored = store.profiles[profile];
    const settings = stored ? normalizeTemplateSettings(stored, defaults) : defaults;
    settings.profile = baseProfile;
    const moodleTemplates = emptyMoodleTemplates();
    const storedModuleTemplates = store.moodleModuleTemplates[profile] ?? {};
    for (const kind of MOODLE_MODULE_TEMPLATE_KINDS) {
      const template = storedModuleTemplates[kind] ?? null;
      moodleTemplates[kind] = kind === "worksheet" && template
        ? asWorksheetModuleTemplate(template)
        : template;
    }
    if (!moodleTemplates.worksheet && store.worksheetTemplates[profile]) {
      moodleTemplates.worksheet = asWorksheetModuleTemplate(store.worksheetTemplates[profile]);
    }
    return {
      baseProfile,
      builtIn,
      customized: builtIn ? Boolean(stored) : true,
      description,
      label,
      moodleTemplates,
      profile,
      settings,
      worksheetTemplate: moodleTemplates.worksheet,
    };
  }

  private async readStore(): Promise<StoredTemplateSettings> {
    try {
      const raw = await readFile(this.storagePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<StoredTemplateSettings>;
      const sourceVersion = typeof parsed.version === "number" ? parsed.version : 0;
      return migrateSeparatedReligiousProfileCatalogs(seedBuiltInMoodleTemplates({
        version: 7,
        moodlePresetVersion:
          typeof parsed.moodlePresetVersion === "number"
            ? parsed.moodlePresetVersion
            : 0,
        profiles: parsed.profiles && typeof parsed.profiles === "object" ? parsed.profiles : {},
        metadata: parsed.metadata && typeof parsed.metadata === "object" ? parsed.metadata : {},
        moodleModuleTemplates: normalizeStoredMoodleModuleTemplates(
          parsed.moodleModuleTemplates,
        ),
        worksheetTemplates:
          parsed.worksheetTemplates && typeof parsed.worksheetTemplates === "object"
            ? parsed.worksheetTemplates
            : {},
      }), sourceVersion);
    } catch (error) {
      if (isFileNotFound(error)) {
        return seedBuiltInMoodleTemplates({
          version: EMPTY_STORE.version,
          moodlePresetVersion: EMPTY_STORE.moodlePresetVersion,
          profiles: {},
          metadata: {},
          moodleModuleTemplates: {},
          worksheetTemplates: {},
        });
      }
      throw new BadRequestException("Template settings storage is not readable");
    }
  }

  private async writeStore(store: StoredTemplateSettings): Promise<void> {
    await mkdir(path.dirname(this.storagePath), { recursive: true });
    const temporaryPath = `${this.storagePath}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify(store, null, 2)}\n`, "utf8");
    await rename(temporaryPath, this.storagePath);
  }
}
