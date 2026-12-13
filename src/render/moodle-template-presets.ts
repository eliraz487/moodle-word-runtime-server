import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type {
  MoodleModuleTemplateKind,
  MoodleModuleTemplateSnapshot,
} from "./moodle-question-sync.service";
import { withMoodleTemplateDynamicValues } from "./moodle-template-dynamics";

export const BUILT_IN_TEMPLATE_PROFILE_IDS = [
  "literature",
  "hemed",
  "bible",
  "toshba",
] as const;

export type BuiltInTemplateProfileId = typeof BUILT_IN_TEMPLATE_PROFILE_IDS[number];

type MoodleTemplatePresetDocument = {
  profiles: Record<
    BuiltInTemplateProfileId,
    Partial<Record<MoodleModuleTemplateKind, MoodleModuleTemplateSnapshot>>
  >;
  shared: Partial<Record<MoodleModuleTemplateKind, MoodleModuleTemplateSnapshot>>;
  version: number;
};

const presetPath = fileURLToPath(
  new URL("./moodle-template-presets.json", import.meta.url),
);
const presetDocument = JSON.parse(
  readFileSync(presetPath, "utf8"),
) as MoodleTemplatePresetDocument;

export const MOODLE_TEMPLATE_PRESET_VERSION = presetDocument.version;

export function createBuiltInMoodleTemplatePresets(): Record<
  BuiltInTemplateProfileId,
  Partial<Record<MoodleModuleTemplateKind, MoodleModuleTemplateSnapshot>>
> {
  return Object.fromEntries(
    BUILT_IN_TEMPLATE_PROFILE_IDS.map((profile) => {
      const snapshots = structuredClone({
        ...presetDocument.shared,
        ...presetDocument.profiles[profile],
      });
      return [
        profile,
        Object.fromEntries(
          Object.entries(snapshots).map(([kind, snapshot]) => [
            kind,
            snapshot
              ? withMoodleTemplateDynamicValues(
                  snapshot,
                  kind as MoodleModuleTemplateKind,
                )
              : snapshot,
          ]),
        ),
      ];
    }),
  ) as Record<
    BuiltInTemplateProfileId,
    Partial<Record<MoodleModuleTemplateKind, MoodleModuleTemplateSnapshot>>
  >;
}
