// llmHtmlDesignPipeline.ts
// גרסה דטרמיניסטית: Presets קבועים + Cache + Schema קשיח

import { JSDOM } from "jsdom";
import { createHash } from "crypto";
import type {
  DesignPatch,
  DesignPresetName,
  HtmlBlock,
  QuestionMeta,
} from "../class-e-shared/designTypes";

// ----------------------
// Design Presets (HARD RULES)
// ----------------------

export const DESIGN_PRESETS = {
  instructionHighlight: {
    backgroundColor: "#fff7cc",
    padding: "6px 8px",
    borderRadius: "6px",
  },
  optionSpacing: {
    marginBottom: "6px",
  },
  imageSmall: {
    width: "90",
  },
} satisfies Record<DesignPresetName, Record<string, string>>;

// ----------------------
// Simple in-memory cache (replace with DB if needed)
// ----------------------

const decisionCache = new Map<string, DesignPatch[]>();

// ----------------------
// Utils
// ----------------------

/**
 * Builds a deterministic cache key from an arbitrary input payload.
 * @param input Serializable value that represents the current design decision context.
 * @returns A SHA-256 hash string used as the cache key.
 */
function hashDeterministic(input: unknown): string {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

// ----------------------
// 1. Parse HTML → AST
// ----------------------

/**
 * Parses HTML into DOM references used by the deterministic design pipeline.
 * @param html Raw HTML that should be analyzed and patched.
 * @returns The parsed `document` and its `HTMLElement` constructor.
 */
export function parseHtmlToAst(html: string) {
  const dom = new JSDOM(html);
  return {
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
  };
}

// ----------------------
// 2. Extract canonical blocks
// ----------------------

/**
 * Extracts a stable list of canonical blocks from the DOM.
 * @param doc Parsed DOM document for the current question.
 * @returns Ordered block descriptors enriched with stable IDs.
 */
export function extractBlocks(doc: Document): HtmlBlock[] {
  const blocks: HtmlBlock[] = [];

  doc.querySelectorAll("p, img, li, h1, h2, h3").forEach((el, i) => {
    const id = el.getAttribute("data-llm-id") || `b${i}`;
    el.setAttribute("data-llm-id", id);

    blocks.push({
      id,
      tag: el.tagName.toLowerCase(),
      text: el.textContent?.trim().slice(0, 160),
    });
  });

  return blocks.sort((a, b) => a.id.localeCompare(b.id));
}

// ----------------------
// 3. Build deterministic context
// ----------------------

/**
 * Builds the deterministic context object that will drive design decisions.
 * @param doc Parsed DOM document of the current question.
 * @param meta Metadata that describes the question type and audience.
 * @returns A structured context object for cache lookup and patch generation.
 */
export function buildDesignContext(doc: Document, meta: QuestionMeta) {
  const blocks = extractBlocks(doc);

  return {
    meta,
    blocks,
    rulesVersion: "v1.0.0",
    allowedPresets: Object.keys(DESIGN_PRESETS),
  };
}

// ----------------------
// 4. STRICT schema validator
// ----------------------

/**
 * Validates that an unknown payload matches the strict design-patch schema.
 * @param patches Unknown patch payload returned by the decision layer.
 * @returns Nothing. Narrows `patches` to `DesignPatch[]` or throws on invalid input.
 */
export function validatePatches(
  patches: unknown,
): asserts patches is DesignPatch[] {
  if (!Array.isArray(patches)) throw new Error("Patches must be array");

  for (const p of patches) {
    if (typeof p !== "object" || !p) throw new Error("Patch not object");
    if (p.action !== "applyPreset") throw new Error("Invalid action");
    if (!(p.preset in DESIGN_PRESETS)) throw new Error("Invalid preset");
    if (typeof p.targetId !== "string") throw new Error("Invalid targetId");
  }
}

// ----------------------
// 5. Call LLM (stub, deterministic)
// ----------------------

/**
 * Returns deterministic design patches for a context, using cache before generating defaults.
 * @param context Context built from the DOM and question metadata.
 * @returns A promise that resolves to the list of validated design patches.
 */
export async function callDesignLLM(
  context: ReturnType<typeof buildDesignContext>,
): Promise<DesignPatch[]> {
  const decisionKey = hashDeterministic(context);

  if (decisionCache.has(decisionKey)) {
    return decisionCache.get(decisionKey)!;
  }

  // ⚠️ כאן המודל רק בוחר preset — אין עיצוב חופשי
  const patches: DesignPatch[] = context.blocks[0]
    ? [
        {
          targetId: context.blocks[0].id,
          action: "applyPreset",
          preset: "instructionHighlight",
          reason: "main instruction block",
        },
      ]
    : [];

  validatePatches(patches);
  decisionCache.set(decisionKey, patches);
  return patches;
}

// ----------------------
// 6. Apply patches
// ----------------------
/**
 * Applies validated design patches to the DOM and returns the patched HTML.
 * @param doc Parsed DOM document that should be modified.
 * @param HTMLElementRef `HTMLElement` constructor from the same DOM instance.
 * @param patches Patch instructions that describe which presets to apply.
 * @returns The final HTML after all presets have been applied.
 */
export function applyPatches(
  doc: Document,
  HTMLElementRef: typeof HTMLElement,
  patches: DesignPatch[],
): string {
  for (const patch of patches) {
    const el = doc.querySelector(`[data-llm-id="${patch.targetId}"]`);
    if (!(el instanceof HTMLElementRef)) continue;

    const preset = DESIGN_PRESETS[patch.preset];
    Object.entries(preset).forEach(([k, v]) => {
      el.style.setProperty(k, String(v));
    });
  }

  return doc.body.innerHTML;
}

// ----------------------
// 7. Full pipeline
// ----------------------

/**
 * Runs the full deterministic design pipeline from raw HTML to patched HTML.
 * @param html Raw HTML that should receive preset-based design enhancements.
 * @param meta Metadata that describes the current question context.
 * @returns The final HTML string after parsing, context building and patch application.
 */
export async function designHtmlWithLLM(
  html: string,
  meta: QuestionMeta,
): Promise<string> {
  const { document, HTMLElement } = parseHtmlToAst(html);

  const context = buildDesignContext(document, meta);
  const patches = await callDesignLLM(context);
  return applyPatches(document, HTMLElement, patches);
}
