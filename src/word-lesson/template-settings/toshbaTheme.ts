export interface ToshbaTheme {
  id: string;
  label: string;
  color: string;
  imageUrl: string;
  aliases: string[];
}

const BASE_COLOR = "#B26224";
const BASE_SOFT_COLOR = "#FBF4EE";
const BASE_BORDER_COLOR = "#E4C8B3";
const BASE_IMAGE_URL =
  "https://lomdot.education.gov.il/sulamot/toshba/1d.png";

export const TOSHBA_THEMES: ToshbaTheme[] = [
  {
    id: "introductions",
    label: "מבואות",
    color: "#232C3F",
    imageUrl: "https://lomdot.education.gov.il/sulamot/toshba/massechet.png",
    aliases: ["מבואות", "מבוא", "הקדמה"],
  },
  {
    id: "berakhot",
    label: "ברכות",
    color: "#B26224",
    imageUrl: BASE_IMAGE_URL,
    aliases: ["ברכות", "מסכת ברכות"],
  },
  {
    id: "torah-and-mitzvot",
    label: "תורה ומצוות",
    color: "#8C7322",
    imageUrl: "https://lomdot.education.gov.il/sulamot/toshba/tora.png",
    aliases: ["תורה ומצוות", "תורה ומצוה", "מצוות"],
  },
  {
    id: "charity-truth-and-integrity",
    label: "צדקה, אמת ויושר",
    color: "#1A4747",
    imageUrl: "https://lomdot.education.gov.il/sulamot/toshba/12.png",
    aliases: ["צדקה אמת ויושר", "צדקה, אמת ויושר", "אמת ויושר", "צדקה"],
  },
  {
    id: "prayer",
    label: "תפילה",
    color: "#3D587F",
    imageUrl: "https://lomdot.education.gov.il/sulamot/toshba/10.png",
    aliases: ["תפילה", "תפילות"],
  },
  {
    id: "shabbat",
    label: "שבת",
    color: "#52803C",
    imageUrl: "https://lomdot.education.gov.il/sulamot/toshba/8b.png",
    aliases: ["שבת", "הלכות שבת"],
  },
  {
    id: "holidays",
    label: "מועדים",
    color: "#C14242",
    imageUrl: "https://lomdot.education.gov.il/sulamot/toshba/11.png",
    aliases: ["מועדים", "מועד", "חגים"],
  },
  {
    id: "interpersonal",
    label: "בין אדם לחברו",
    color: "#047D99",
    imageUrl: "https://lomdot.education.gov.il/sulamot/toshba/9b.png",
    aliases: ["בין אדם לחברו", "אדם לחברו"],
  },
  {
    id: "human-dignity",
    label: "כבודו של אדם",
    color: "#556302",
    imageUrl: "https://lomdot.education.gov.il/sulamot/toshba/hands.png",
    aliases: ["כבודו של אדם", "כבוד האדם"],
  },
  {
    id: "land-of-israel",
    label: "ארץ ישראל ומצוות התלויות בארץ",
    color: "#983107",
    imageUrl: "https://lomdot.education.gov.il/sulamot/toshba/wheatb.png",
    aliases: [
      "ארץ ישראל ומצוות התלויות בארץ",
      "מצוות התלויות בארץ",
      "ארץ ישראל",
    ],
  },
];

export const DEFAULT_TOSHBA_THEME =
  TOSHBA_THEMES.find((theme) => theme.id === "berakhot") ?? TOSHBA_THEMES[0];

function normalizeThemeText(value: unknown): string {
  return String(value ?? "")
    .normalize("NFKC")
    .replace(/[\u0591-\u05C7]/gu, "")
    .replace(/[,:;()[\]{}"'״׳־–—-]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .toLocaleLowerCase("he");
}

function blendWithWhite(color: string, whiteWeight: number): string {
  const hex = color.replace(/^#/u, "");
  if (!/^[0-9a-f]{6}$/iu.test(hex)) {
    return color;
  }
  const weight = Math.max(0, Math.min(1, whiteWeight));
  const channels = [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
  const blended = channels.map((channel) =>
    Math.round(channel * (1 - weight) + 255 * weight)
      .toString(16)
      .padStart(2, "0"),
  );
  return `#${blended.join("").toUpperCase()}`;
}

export function resolveToshbaTheme(values: unknown[]): ToshbaTheme {
  const candidates = TOSHBA_THEMES.flatMap((theme) =>
    theme.aliases.map((alias) => ({
      theme,
      alias: normalizeThemeText(alias),
    })),
  ).sort((left, right) => right.alias.length - left.alias.length);

  for (const value of values) {
    const text = normalizeThemeText(value);
    if (!text) {
      continue;
    }
    const match = candidates.find((candidate) => text.includes(candidate.alias));
    if (match) {
      return match.theme;
    }
  }

  return DEFAULT_TOSHBA_THEME;
}

export function applyToshbaThemeHtml(html: string, theme: ToshbaTheme): string {
  const softColor = blendWithWhite(theme.color, 0.92);
  const borderColor = blendWithWhite(theme.color, 0.68);
  return String(html ?? "")
    .replaceAll(BASE_IMAGE_URL, theme.imageUrl)
    .replace(new RegExp(BASE_SOFT_COLOR, "giu"), softColor)
    .replace(new RegExp(BASE_BORDER_COLOR, "giu"), borderColor)
    .replace(new RegExp(BASE_COLOR, "giu"), theme.color);
}
