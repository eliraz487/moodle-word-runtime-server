// designTemplateMatcher.ts
// מנוע התאמת תבניות עיצוב קטן ודטרמיניסטי
// אין ML, אין אימון – רק דמיון טקסטואלי והעתקת החלטות עיצוב
import type {
  DesignPatch,
  DesignPresetName,
  DesignTemplate,
  HtmlBlock,
  TemplatePatch,
} from "../class-e-shared/designTypes";

export type { DesignTemplate, HtmlBlock, TemplatePatch } from "../class-e-shared/designTypes";

// ----------------------
// In‑Memory Templates Store
// בעתיד אפשר להחליף ל‑DB / קובץ JSON
// ----------------------

const TEMPLATES: DesignTemplate[] = [];

/**
 * Registers a design template in the in-memory template store.
 * @param template Template definition to make available for future matching.
 * @returns Nothing. The template is stored in the local registry.
 */
export function registerTemplate(template: DesignTemplate) {
  TEMPLATES.push(template);
}

// ----------------------
// Text Signature
// ----------------------

/**
 * Builds a lightweight textual signature from ordered HTML blocks.
 * @param blocks Canonical HTML blocks extracted from a rendered question.
 * @returns A normalized signature string used for template lookup.
 */
export function buildTextSignature(blocks: HtmlBlock[]): string {
  return blocks
    .map((b) => (b.text || "").trim().slice(0, 30))
    .join("|")
    .toLowerCase();
}

// ----------------------
// Similarity (Very Light)
// ----------------------

/**
 * Calculates a simple positional similarity score between two signatures.
 * @param a First signature to compare.
 * @param b Second signature to compare.
 * @returns Similarity score between `0` and `1`.
 */
export function similarity(a: string, b: string): number {
  if (!a || !b) return 0;

  let matches = 0;
  const len = Math.min(a.length, b.length);

  for (let i = 0; i < len; i++) {
    if (a[i] === b[i]) matches++;
  }

  return matches / Math.max(a.length, b.length);
}

// ----------------------
// Find Best Template
// ----------------------

/**
 * Finds the best registered template whose signature passes the similarity threshold.
 * @param signature Signature built from the current question blocks.
 * @param threshold Minimal score required to accept a template match.
 * @returns The best matching template or `null` when nothing is close enough.
 */
export function findBestTemplate(signature: string, threshold = 0.35) {
  let best: DesignTemplate | null = null;
  let bestScore = 0;

  for (const t of TEMPLATES) {
    const score = similarity(signature, t.textSignature);

    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }

  if (bestScore >= threshold) {
    return best;
  }

  return null;
}

// ----------------------
// Role Classifier (Simple Heuristics)
// ----------------------

/**
 * Infers a semantic role for a block using simple structural heuristics.
 * @param block HTML block to classify.
 * @returns Role name such as `image`, `title`, `option` or `instruction`.
 */
export function classifyRole(block: HtmlBlock): string {
  if (block.tag === "img") return "image";
  if (block.tag.startsWith("h")) return "title";

  const text = block.text || "";

  if (text.length < 40) return "option";
  if (text.includes("?")) return "instruction";

  return "text";
}

// ----------------------
// Generate Patches From Template
// ----------------------

/**
 * Converts a matched template into concrete patch instructions for the current blocks.
 * @param blocks Current HTML blocks that should receive presets.
 * @param template Template whose role-based patches should be applied.
 * @param roleToPreset Fallback preset mapping when a template patch for a role is missing.
 * @returns Patch instructions ready for the deterministic design pipeline.
 */
export function generatePatchesFromTemplate(
  blocks: HtmlBlock[],
  template: DesignTemplate,
  roleToPreset: Record<string, DesignPresetName>,
): DesignPatch[] {
  return blocks.map((b) => {
    const role = classifyRole(b);

    const templatePatch = template.patches.find((p) => p.role === role);

    return {
      targetId: b.id,
      action: "applyPreset" as const,
      preset: templatePatch?.preset || roleToPreset[role] || "optionSpacing",
      reason: `template:${template.id}:${role}`,
    };
  });
}

// ----------------------
// Public High Level API
// ----------------------

/**
 * Finds a matching template for the blocks and generates design patches from it.
 * @param blocks Current HTML blocks extracted from the question.
 * @param roleToPreset Fallback role-to-preset map for unmatched roles.
 * @returns Generated design patches or `null` when no template match is found.
 */
export function matchDesignTemplate(
  blocks: HtmlBlock[],
  roleToPreset: Record<string, DesignPresetName>,
): DesignPatch[] | null {
  const signature = buildTextSignature(blocks);
  const template = findBestTemplate(signature);

  if (!template) return null;

  return generatePatchesFromTemplate(blocks, template, roleToPreset);
}
