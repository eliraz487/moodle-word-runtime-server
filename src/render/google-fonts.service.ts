import { Injectable, Logger } from "@nestjs/common";

export type GoogleFontCategory =
  | "display"
  | "handwriting"
  | "monospace"
  | "sans-serif"
  | "serif";

export type GoogleFontFamily = {
  category: GoogleFontCategory;
  family: string;
  popularity: number;
  subsets: string[];
};

export type GoogleFontsCatalog = {
  families: GoogleFontFamily[];
  generatedAt: string;
  source: "developer-api" | "fonts-metadata";
};

type RecordLike = Record<string, unknown>;

const CATALOG_TTL_MS = 24 * 60 * 60 * 1000;
const DEVELOPER_API_URL = "https://www.googleapis.com/webfonts/v1/webfonts";
const METADATA_URL = "https://fonts.google.com/metadata/fonts";

function asRecord(value: unknown): RecordLike | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as RecordLike;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

function asPopularity(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function normalizeCategory(value: unknown): GoogleFontCategory {
  const category = String(value ?? "").trim().toLowerCase().replace(/[ _]+/gu, "-");
  if (category === "serif") return "serif";
  if (category === "monospace") return "monospace";
  if (category === "display") return "display";
  if (category === "handwriting") return "handwriting";
  return "sans-serif";
}

function normalizeFamilies(values: unknown[]): GoogleFontFamily[] {
  const seen = new Set<string>();
  const families: GoogleFontFamily[] = [];
  values.forEach((value, index) => {
    const record = asRecord(value);
    const family = typeof record?.family === "string" ? record.family.trim() : "";
    const normalizedKey = family.toLocaleLowerCase("en");
    if (!family || seen.has(normalizedKey)) return;
    seen.add(normalizedKey);
    families.push({
      category: normalizeCategory(record?.category),
      family,
      popularity: asPopularity(record?.popularity, index + 1),
      subsets: asStringArray(record?.subsets),
    });
  });
  return families.sort(
    (left, right) => left.popularity - right.popularity
      || left.family.localeCompare(right.family, "en"),
  );
}

@Injectable()
export class GoogleFontsService {
  private readonly logger = new Logger(GoogleFontsService.name);
  private cache: { catalog: GoogleFontsCatalog; expiresAt: number } | null = null;
  private pending: Promise<GoogleFontsCatalog> | null = null;

  async list(): Promise<GoogleFontsCatalog> {
    if (this.cache && this.cache.expiresAt > Date.now()) return this.cache.catalog;
    if (this.pending) return this.pending;

    this.pending = this.loadCatalog();
    try {
      const catalog = await this.pending;
      this.cache = { catalog, expiresAt: Date.now() + CATALOG_TTL_MS };
      return catalog;
    } catch (error) {
      if (this.cache) {
        this.logger.warn("Google Fonts refresh failed; serving the last cached catalog.");
        return this.cache.catalog;
      }
      throw error;
    } finally {
      this.pending = null;
    }
  }

  private async loadCatalog(): Promise<GoogleFontsCatalog> {
    const apiKey = String(process.env.GOOGLE_FONTS_API_KEY ?? "").trim();
    if (apiKey) {
      try {
        const url = new URL(DEVELOPER_API_URL);
        url.searchParams.set("key", apiKey);
        url.searchParams.set("sort", "popularity");
        const payload = await this.fetchJson(url.toString());
        const record = asRecord(payload);
        const families = normalizeFamilies(Array.isArray(record?.items) ? record.items : []);
        if (families.length > 0) {
          return {
            families,
            generatedAt: new Date().toISOString(),
            source: "developer-api",
          };
        }
      } catch (error) {
        this.logger.warn(`Google Fonts Developer API failed: ${String(error)}`);
      }
    }

    const payload = await this.fetchJson(METADATA_URL);
    const record = asRecord(payload);
    const families = normalizeFamilies(
      Array.isArray(record?.familyMetadataList) ? record.familyMetadataList : [],
    );
    if (families.length === 0) {
      throw new Error("Google Fonts returned an empty font catalog");
    }
    return {
      families,
      generatedAt: new Date().toISOString(),
      source: "fonts-metadata",
    };
  }

  private async fetchJson(url: string): Promise<unknown> {
    const response = await fetch(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": "word-automation/1.0",
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      throw new Error(`Google Fonts request failed with ${response.status}`);
    }
    return response.json() as Promise<unknown>;
  }
}
