export type DesignQuestionType = "ordering" | "matching" | "essay" | "multi";

export type DesignPresetName =
  | "instructionHighlight"
  | "optionSpacing"
  | "imageSmall";

export type QuestionMeta = {
  questionType: DesignQuestionType;
  subject: string;
  ageGroup: "יסודי" | "חטיבה" | "תיכון";
  language: "he" | "en";
  rtl: boolean;
};

export type HtmlBlock = {
  id: string;
  tag: string;
  text?: string;
};

export type DesignPatch = {
  targetId: string;
  action: "applyPreset";
  preset: DesignPresetName;
  reason?: string;
};

export type TemplatePatch = {
  role: string;
  preset: DesignPresetName;
};

export type DesignTemplate = {
  id: string;
  textSignature: string;
  patches: TemplatePatch[];
};
