import type {
  TemplateComponentCatalog,
  TemplateComponentDefinition,
  TemplateContentKey,
  TemplateDesignProfile,
  TemplateQuestionKey,
} from "./types";

const CONTENT_COMPONENTS: Record<
  TemplateContentKey,
  Omit<TemplateComponentDefinition<TemplateContentKey>, "enabled" | "key">
> = {
  pageTitle: {
    label: "כותרת עמוד",
    keywords: ["[כותרת עמוד]"],
    description: "כותרת ראשית לעמוד בדף העבודה.",
    required: true,
  },
  segmentTitle: {
    label: "כותרת מקטע",
    keywords: ["[כותרת מקטע]"],
    description: "פתיחה של חלק חדש בתוך העמוד.",
  },
  sectionTitle: {
    label: "כותרת משנה",
    keywords: ["[כותרת משנה]"],
    description: "כותרת קצרה בתוך מקטע תוכן.",
  },
  pageBody: {
    label: "טקסט רגיל",
    keywords: ["[טקסט]"],
    description: "תוכן רגיל ללא רכיב נושאי מיוחד.",
    required: true,
  },
  styledText: {
    label: "טקסט מעוצב",
    keywords: ["[טקסט מעוצב]"],
    description: "טקסט שקיבל מעטפת חזותית מודגשת בפרופיל העיצוב.",
  },
  instructions: {
    label: "הזמנה ללמידה",
    keywords: ["[הנחיות]", "[הזמנה ללמידה]"],
    description: "הנחיה לתלמידים לפני קריאה או משימה.",
  },
  gather: {
    label: "אסיף",
    keywords: ["[אסיף]"],
    description: "חזרה מסכמת לשאלה או לרעיון שנלמד.",
  },
  practiceExam: {
    label: "שאלת בגרות לתרגול",
    keywords: ["[שאלת בגרות לתרגול]"],
    description: "הנחיית תרגול לקראת שאלת בגרות.",
  },
  thought: {
    label: "שאלה למחשבה",
    keywords: ["[שאלה למחשבה]"],
    description: "שאלה שמקדימה את הפעילות ומזמינה לחשיבה.",
  },
  deepening: {
    label: "העמקה",
    keywords: ["[העמקה]"],
    description: "תוכן רשות או הרחבה מעבר לליבת השיעור.",
  },
  concept: {
    label: "מושג",
    keywords: ["[מושגים]"],
    description: "מונח מרכזי והסבר קצר.",
  },
  scripture: {
    label: "פסוקים",
    keywords: ["[פסוקים]"],
    description: "פסוק או מקור מקראי.",
  },
  mishnaSource: {
    label: "מקור משנה",
    keywords: ["[מקור משנה]"],
    description: "מקור מן המשנה.",
  },
  commentary: {
    label: "פרשנות",
    keywords: ["[פרשנות]"],
    description: "ביאור או פרשנות למקור הנלמד.",
  },
  mishnaCommentary: {
    label: "פירוש משנת רפאל",
    keywords: ["[פירוש משנת רפאל]"],
    description: "פירוש משנת רפאל למקור המשנה.",
  },
  earlyCommentary: {
    label: "פרשנות ראשונים",
    keywords: ["[פרשנות ראשונים]"],
    description: "מקורות ופירושים מתקופת הראשונים.",
  },
  lateCommentary: {
    label: "פרשנות אחרונים",
    keywords: ["[פרשנות אחרונים]"],
    description: "מקורות ופירושים מתקופת האחרונים.",
  },
  summary: {
    label: "סיכום",
    keywords: ["[סיכום]", "[לסיכום]"],
    description: "סיכום הנקודות המרכזיות בעמוד או בשיעור.",
  },
  pageSummary: {
    label: "סיכום בסוף עמוד",
    keywords: ["[סיכום בסוף עמוד]"],
    description: "סיכום קצר שמופיע כחתימה בסוף העמוד.",
  },
  video: {
    label: "סרטון",
    keywords: ["[סרטון]"],
    description: "הנחיה וקישור לסרטון שיוצגו כרכיב מדיה.",
  },
  audio: {
    label: "האזנה",
    keywords: ["[האזנה]"],
    description: "הנחיה וקישור לקובץ שמע שיוצגו בנגן נגיש.",
  },
  table: {
    label: "טבלה",
    keywords: ["[טבלה]"],
    description: "תוכן טבלאי שיוצג במעטפת מותאמת למסכים צרים.",
  },
  link: {
    label: "קישור או מקור חיצוני",
    keywords: ["[קישור]"],
    description: "קישור למקור חיצוני או לתוכן משלים.",
  },
};

const QUESTION_COMPONENTS: Array<TemplateComponentDefinition<TemplateQuestionKey>> = [
  {
    key: "american",
    label: "בחירה וסימון תשובה",
    keywords: ["[רב ברירה]", "[חד ברירה]", "[נכון או לא נכון]"],
    description: "שאלה עם אפשרויות בחירה ותשובה נכונה אחת או יותר.",
    enabled: true,
    required: true,
  },
  {
    key: "survey",
    label: "סקר",
    keywords: ["[סקר]", "[שאלת סקר]"],
    description: "שאלה לבחירת עמדה ללא תשובה נכונה.",
    enabled: true,
  },
  {
    key: "open",
    label: "שאלה פתוחה ופעילות כתיבה",
    keywords: [
      "[שאלה פתוחה]",
      "[שאלות פתוחות]",
      "[שאלת בגרות]",
      "[שאלת רשות]",
      "[טבלה פתוחה]",
      "[ענן מילים]",
      "[לוח פתקים]",
      "[פורום]",
    ],
    description: "שאלה פתוחה או פעילות שבה התלמידים כותבים תוכן.",
    enabled: true,
    required: true,
  },
  {
    key: "fill",
    label: "השלמת מילים",
    keywords: ["[השלמת מילים חסרות]", "[השלמה עם תרמילון]", "[תרמילון]"],
    description: "משפט או טקסט עם מילים חסרות.",
    enabled: true,
  },
  {
    key: "fit",
    label: "התאמה וסידור",
    keywords: ["[התאמה]", "[מיון]", "[סידור פריטים]"],
    description: "התאמת זוגות או סידור פריטים ברצף.",
    enabled: true,
  },
  {
    key: "marker",
    label: "סימון מילים",
    keywords: ["[סימון מילים]", "[סימון טקסט]"],
    description: "סימון מילים או ביטויים בתוך טקסט נתון.",
    enabled: true,
  },
];

const PROFILE_CONTENT_KEYS: Record<TemplateDesignProfile, TemplateContentKey[]> = {
  literature: [
    "pageTitle",
    "segmentTitle",
    "sectionTitle",
    "pageBody",
    "instructions",
    "gather",
    "practiceExam",
    "thought",
    "deepening",
    "concept",
    "commentary",
    "summary",
    "video",
    "link",
  ],
  bible: [
    "pageTitle",
    "sectionTitle",
    "pageBody",
    "styledText",
    "thought",
    "summary",
    "video",
    "audio",
    "scripture",
    "deepening",
    "table",
  ],
  toshba: [
    "pageTitle",
    "pageBody",
    "segmentTitle",
    "sectionTitle",
    "instructions",
    "gather",
    "practiceExam",
    "concept",
    "summary",
    "earlyCommentary",
    "lateCommentary",
    "mishnaSource",
    "mishnaCommentary",
    "deepening",
    "pageSummary",
  ],
};

const PROFILE_CONTENT_OVERRIDES: Partial<
  Record<
    TemplateDesignProfile,
    Partial<
      Record<
        TemplateContentKey,
        Partial<Omit<TemplateComponentDefinition<TemplateContentKey>, "key" | "enabled">>
      >
    >
  >
> = {
  bible: {
    pageTitle: {
      label: "כותרת ראשית",
      keywords: ["[כותרת ראשית]", "[כותרת עמוד]"],
      description: "כותרת ראשית לעמוד בתבנית תנ״ך.",
    },
    sectionTitle: {
      label: "כותרת משנית",
      keywords: ["[כותרת משנית]", "[כותרת משנה]"],
      description: "כותרת משנית בתוך עמוד תנ״ך.",
    },
    pageBody: {
      label: "תוכן",
      keywords: ["[תוכן]", "[טקסט]"],
      description: "תוכן מקראי רגיל ללא מעטפת נושאית נוספת.",
    },
    deepening: {
      label: "הרחבה",
      keywords: ["[הרחבה]", "[העמקה]"],
      description: "תוכן הרחבה מעבר לליבת שיעור התנ״ך.",
    },
    scripture: {
      label: "פסוק",
      keywords: ["[פסוק]", "[פסוקים]"],
      description: "פסוק או רצף פסוקים שיוצגו בעיצוב המקורות של תנ״ך.",
    },
    summary: {
      label: "נסכם",
      keywords: ["[נסכם]", "[סיכום]"],
      description: "סיכום הנקודות המרכזיות בשיעור התנ״ך.",
    },
  },
  toshba: {
    pageTitle: {
      label: "פתיח לדף העבודה - משנה",
      keywords: ["[פתיח לדף העבודה - משנה]", "[כותרת עמוד]"],
      description: "פתיח השיעור עם פרטי המשנה והנושא הנלמד.",
    },
    pageBody: {
      label: "תוכן",
      keywords: ["[תוכן]", "[טקסט]"],
      description: "תוכן תושב״ע רגיל ללא מעטפת נושאית נוספת.",
    },
    mishnaSource: {
      label: "מקור משנה",
      keywords: ["[מקור משנה]"],
      description: "מקור משנה שיוצג בעיצוב המקורות של תושב״ע.",
    },
    summary: {
      label: "לסיכום - משנה",
      keywords: ["[לסיכום - משנה]", "[לסיכום]"],
      description: "סיכום נושאי של יחידת המשנה.",
    },
  },
};

export function createTemplateComponentCatalog(
  profile: TemplateDesignProfile,
): TemplateComponentCatalog {
  return {
    content: PROFILE_CONTENT_KEYS[profile].map((key) => {
      const baseComponent = CONTENT_COMPONENTS[key];
      const profileOverride = PROFILE_CONTENT_OVERRIDES[profile]?.[key];
      return {
        key,
        ...baseComponent,
        ...profileOverride,
        keywords: profileOverride?.keywords ?? baseComponent.keywords,
        enabled: true,
      };
    }),
    questions: QUESTION_COMPONENTS.map((component) => ({ ...component })),
  };
}
