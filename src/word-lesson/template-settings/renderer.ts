import type { TemplatePreviewContext, TemplateSection } from "./types";

function getValueByPath(context: Record<string, unknown>, path: string): unknown {
  const parts = path.split(".");
  let current: unknown = context;

  for (const part of parts) {
    if (!current || typeof current !== "object") {
      return "";
    }
    current = (current as Record<string, unknown>)[part];
  }

  return current ?? "";
}

function asString(value: unknown): string {
  if (value == null) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
}

export function renderTemplateString(template: string, context: TemplatePreviewContext): string {
  return String(template ?? "").replace(/\[\[([^\]]+)\]\]/g, (_match, rawToken: string) => {
    const token = rawToken.trim();
    const value = getValueByPath(context as unknown as Record<string, unknown>, token);
    return asString(value);
  });
}

export interface RenderTemplateItem {
  index: number;
  textHtml: string;
  leftHtml: string;
  rightHtml: string;
  isCorrect: boolean;
  bracketedText: string;
}

export interface RenderTemplateSectionResult {
  shellHtml: string;
  promptHtml: string;
  supplementaryHtml: string;
  itemsHtml: string[];
}

export function renderTemplateSection(
  section: TemplateSection,
  context: TemplatePreviewContext,
  items: RenderTemplateItem[],
): RenderTemplateSectionResult {
  const promptHtml = renderTemplateString(section.promptHtml, context);
  const itemsHtml = items.map((item) => {
    const itemContext: TemplatePreviewContext = {
      ...context,
      item,
    };
    return renderTemplateString(section.itemHtml, itemContext);
  });

  const supplementaryContext: TemplatePreviewContext = {
    ...context,
    answers: {
      count: itemsHtml.length,
      itemsHtml: itemsHtml.join("\n"),
    },
    promptHtml,
  };
  const supplementaryHtml = renderTemplateString(section.supplementaryHtml, supplementaryContext);

  const shellContext: TemplatePreviewContext = {
    ...supplementaryContext,
    promptHtml,
    supplementaryHtml,
  };
  const shellHtml = renderTemplateString(section.shellHtml, shellContext);

  return {
    shellHtml,
    promptHtml,
    supplementaryHtml,
    itemsHtml,
  };
}
