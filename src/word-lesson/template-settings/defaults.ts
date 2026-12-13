import type { TemplateSection, TemplateSettings } from "./types";

import type { TemplateDesignProfile } from "./types";
import { createTemplateComponentCatalog } from "./componentCatalog";
import {
  MISHNAT_RAFAEL_LOGO_DATA_URI,
  MISHNAT_RAFAEL_SITE_URL,
} from "./mishnatRafaelLogo";

const ICONS = {
  american: "https://lomdot.education.gov.il/sulamot/tenlamilim/questionmark.png",
  survey: "https://lomdot.education.gov.il/sulamot/tenlamilim/survey.png",
  open: "https://lomdot.education.gov.il/sulamot/tenlamilim/pencil.png",
  fill: "https://lomdot.education.gov.il/sulamot/tenlamilim/cloze.png",
  fit: "https://lomdot.education.gov.il/sulamot/tenlamilim/match.png",
  marker: "https://lomdot.education.gov.il/sulamot/tenlamilim/mark.png",
  video: "https://lomdot.education.gov.il/sulamot/tenlamilim/video.png",
};

const DEFAULT_TEXT_STYLE =
  "font-family:'Assistant','Segoe UI',Arial,sans-serif;font-size:18px;line-height:1.7;color:#374151;font-weight:400;";

function nowIso(): string {
  return new Date().toISOString();
}

function questionShell(iconUrl: string): string {
  return [
    '<div dir="rtl" style="direction:rtl;text-align:right;width:100%;max-width:800px;margin-top:15px;margin-right:0px;margin-bottom:18px;margin-left:auto;position:relative;box-sizing:border-box;overflow:visible;">',
    '  <div style="display:block;margin-bottom:-28px;margin-right:15px;position:relative;z-index:10;">',
    '    <div style="width:54px;height:54px;background-color:#ffffff;border-radius:50%;box-shadow:0 4px 10px rgba(0,0,0,0.15);border:1px solid #f0f0f0;display:flex;align-items:center;justify-content:center;text-align:center;">',
    `      <img style="width:30px;height:30px;display:inline-block;vertical-align:middle;" src="${iconUrl}" alt="icon" />`,
    "    </div>",
    "  </div>",
    '  <div style="padding:2px;border-radius:20px;background:linear-gradient(to left, #d1d5db 0%, #f3f4f6 100%);">',
    `    <div style="${DEFAULT_TEXT_STYLE}background-color:#f8f9fa;padding:40px 25px 25px 25px;border-radius:18px;box-sizing:border-box;">`,
    "      [[promptHtml]]",
    "    </div>",
    "  </div>",
    "</div>",
  ].join("\n");
}

function emptySection(shellHtml: string, promptHtml: string, supplementaryHtml = "", itemHtml = ""): TemplateSection {
  return {
    shellHtml,
    promptHtml,
    supplementaryHtml,
    itemHtml,
    iframeHtml: "",
    imageHtml: "",
    linkCardHtml: "",
  };
}

function literatureWorksheetInstructionsSection(): TemplateSection {
  return emptySection(
    [
      '<div dir="rtl" style="direction:rtl;text-align:right;width:100%;font-family:\'Assistant\',Arial,sans-serif;">',
      '  <p style="margin:0;"><img class="img-fluid" src="https://lomdot.education.gov.il/sulamot/tenlamilim/uploads/6533/FILE-20220901-1213HPWR9PYSUJNV.jpg" alt="שירה" width="1200" height="100" style="display:block;width:100%;height:auto;" /></p>',
      '  <div style="width:100%;max-width:900px;height:320px;background-color:#f4dada;border-radius:0 0 40px 40px;overflow:hidden;box-shadow:0 10px 25px rgba(0,0,0,0.1);position:relative;display:flex;flex-direction:column;">',
      '    <div style="position:absolute;inset:0;background-image:url(\'https://images.unsplash.com/photo-1519791883288-dc8bd696e667?auto=format&amp;fit=crop&amp;q=80&amp;w=1000\');background-size:cover;background-position:left center;opacity:0.35;z-index:0;-webkit-mask-image:linear-gradient(to right,rgba(0,0,0,1) 0%,rgba(0,0,0,0) 70%);mask-image:linear-gradient(to right,rgba(0,0,0,1) 0%,rgba(0,0,0,0) 70%);pointer-events:none;"></div>',
      '    <div style="flex:1;display:flex;align-items:center;justify-content:flex-start;padding:0 60px;position:relative;z-index:1;">',
      '      <div style="font-size:150px;font-weight:bold;color:#a33535;margin-left:30px;font-family:\'Times New Roman\',serif;line-height:1;">[[worksheet.numbering]]</div>',
      '      <div style="display:flex;flex-direction:column;text-align:right;">',
      '        <div style="font-size:14pt;color:#595959;font-weight:700;">[[worksheet.clusterPairLabel]]</div>',
      '        <div style="font-size:34px;font-weight:400;color:#a33535;margin-bottom:-5px;">[[worksheet.workName]]</div>',
      '        <div style="font-size:68px;font-weight:800;color:#a33535;line-height:1;">[[worksheet.lessonTitle]]</div>',
      "      </div>",
      "    </div>",
      '    <div style="position:absolute;bottom:20px;right:40px;background-color:#fff;border:1px solid #ddd;padding:5px 15px;border-radius:5px;display:flex;align-items:center;gap:8px;font-size:16px;font-weight:600;color:#333;box-shadow:0 2px 5px rgba(0,0,0,0.05);z-index:2;"><strong>[[worksheet.lessonBadge]]</strong></div>',
      "  </div>",
      '  <div style="width:100%;max-width:850px;margin:40px auto;overflow:visible;position:relative;padding-top:30px;">',
      '    <div style="display:block;margin-bottom:-28px;margin-right:30px;position:relative;z-index:10;"><div style="width:56px;height:56px;background-color:#fff;border-radius:50%;box-shadow:0 4px 10px rgba(0,0,0,0.12);border:1px solid #e2e8f0;display:flex;align-items:center;justify-content:center;"><span style="font-size:26px;" role="img" aria-label="נורה">💡</span></div></div>',
      '    <div style="padding:2px;border-radius:20px;background:linear-gradient(to left,#cbd5e1 0%,#f1f5f9 100%);">',
      '      <div style="background-color:#fff;padding:45px 35px 35px;border-radius:18px;box-sizing:border-box;">',
      '        <h2 style="color:#0f172a;font-size:24px;font-weight:800;margin:0 0 25px;border-bottom:2px solid #f1f5f9;padding-bottom:10px;">הנחיות לביצוע השיעור</h2>',
      '        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:30px;margin-bottom:30px;">',
      '          <div style="font-size:17px;color:#1e293b;line-height:1.6;"><div style="font-weight:800;color:#1d4ed8;margin-bottom:12px;font-size:19px;">📓 תיעוד במחברת דיגיטלית</div><ul style="margin:0;padding-right:20px;"><li style="margin-bottom:12px;"><strong>תיעוד:</strong> סכמו משימות ותובנות עם שם היצירה ושם השיעור.</li><li style="margin-bottom:12px;"><strong>מרחב אישי:</strong> רק אתם והמורה שותפים לכתיבה ולצפייה בתוצרים.</li><li><strong>סיכום עצמאי:</strong> סכמו במילים שלכם והיעזרו בציטוטים לפי הצורך.</li></ul></div>',
      '          <div style="font-size:17px;color:#1e293b;line-height:1.6;"><div style="font-weight:800;color:#15803d;margin-bottom:12px;font-size:19px;">🎯 משימות וציונים</div><ul style="margin:0;padding-right:20px;"><li style="margin-bottom:12px;"><strong>סיום שיעור:</strong> ודאו שכל המשימות הושלמו לקבלת משוב מילולי כללי.</li><li><strong>שיפור תשובות:</strong> ניתן לתקן פעם אחת לאחר השליחה. הניסיון האחרון קובע.</li></ul></div>',
      "        </div>",
      '        <div style="border-top:1px solid #f1f5f9;padding-top:20px;font-size:16px;color:#1e293b;line-height:1.5;font-weight:bold;">🔔 השיעור עשוי להיחסם לאחר מענה עליו, לכן מומלץ לתעד חלקים חשובים במחברת הדיגיטלית.</div>',
      "      </div>",
      "    </div>",
      "  </div>",
      "</div>",
    ].join("\n"),
    "",
  );
}

export function createDefaultTemplateSettings(): TemplateSettings {
  return {
    version: 1,
    updatedAt: nowIso(),
    profile: "literature",
    components: createTemplateComponentCatalog("literature"),
    templates: {
      content: {
        pageTitle: emptySection(
          `<div dir="rtl" style="${DEFAULT_TEXT_STYLE}width:100%;margin:10px 0;text-align:right;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        segmentTitle: emptySection(
          `<div dir="rtl" style="${DEFAULT_TEXT_STYLE}width:100%;margin:10px 0;text-align:right;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        sectionTitle: emptySection(
          `<div dir="rtl" style="${DEFAULT_TEXT_STYLE}width:100%;margin:10px 0;text-align:right;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        pageBody: emptySection(
          `<div dir="rtl" style="${DEFAULT_TEXT_STYLE}width:100%;margin:10px 0;text-align:right;">[[promptHtml]]</div>`,
          '[[content.textHtml]]',
          '[[content.mediaHtml]]',
          "",
        ),
        styledText: emptySection(
          `<div dir="rtl" style="${DEFAULT_TEXT_STYLE}width:100%;margin:10px 0;text-align:right;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        instructions: emptySection(
          `<div dir="rtl" style="${DEFAULT_TEXT_STYLE}width:100%;margin:10px 0;text-align:right;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        gather: emptySection(
          `<div dir="rtl" style="${DEFAULT_TEXT_STYLE}width:100%;margin:10px 0;text-align:right;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        practiceExam: emptySection(
          `<div dir="rtl" style="${DEFAULT_TEXT_STYLE}width:100%;margin:10px 0;text-align:right;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        thought: emptySection(
          `<div dir="rtl" style="${DEFAULT_TEXT_STYLE}width:100%;margin:10px 0;text-align:right;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        deepening: emptySection(
          `<div dir="rtl" style="${DEFAULT_TEXT_STYLE}width:100%;margin:10px 0;text-align:right;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        concept: emptySection(
          `<div dir="rtl" style="${DEFAULT_TEXT_STYLE}width:100%;margin:10px 0;text-align:right;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        scripture: emptySection(
          `<div dir="rtl" style="${DEFAULT_TEXT_STYLE}width:100%;margin:10px 0;text-align:right;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        mishnaSource: emptySection(
          `<div dir="rtl" style="${DEFAULT_TEXT_STYLE}width:100%;margin:10px 0;text-align:right;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        commentary: emptySection(
          `<div dir="rtl" style="${DEFAULT_TEXT_STYLE}width:100%;margin:10px 0;text-align:right;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        mishnaCommentary: emptySection(
          `<div dir="rtl" style="${DEFAULT_TEXT_STYLE}width:100%;margin:10px 0;text-align:right;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        earlyCommentary: emptySection(
          `<div dir="rtl" style="${DEFAULT_TEXT_STYLE}width:100%;margin:10px 0;text-align:right;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        lateCommentary: emptySection(
          `<div dir="rtl" style="${DEFAULT_TEXT_STYLE}width:100%;margin:10px 0;text-align:right;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        summary: emptySection(
          `<div dir="rtl" style="${DEFAULT_TEXT_STYLE}width:100%;margin:10px 0;text-align:right;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        pageSummary: emptySection(
          `<div dir="rtl" style="${DEFAULT_TEXT_STYLE}width:100%;margin:10px 0;text-align:right;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        video: emptySection(
          [
            `<div dir="rtl" style="${DEFAULT_TEXT_STYLE}width:100%;overflow:visible;">`,
            "  [[promptHtml]]",
            "  [[supplementaryHtml]]",
            "</div>",
          ].join("\n"),
          [
            '<div style="width:85%;max-width:765px;margin:15px 0 25px auto;position:relative;overflow:visible;">',
            '  <div style="display:block;margin-bottom:-28px;margin-right:15px;position:relative;z-index:10;">',
            '    <div style="width:54px;height:54px;background-color:#ffffff;border-radius:50%;box-shadow:0 4px 10px rgba(0,0,0,0.15);border:1px solid #f0f0f0;display:flex;align-items:center;justify-content:center;text-align:center;">',
            `      <img style="max-width:32px;max-height:32px;width:auto;height:auto;object-fit:contain;display:inline-block;vertical-align:middle;" src="${ICONS.video}" alt="Video Icon" />`,
            "    </div>",
            "  </div>",
            '  <div style="padding:2px;border-radius:20px;background:linear-gradient(to left, #d1d5db 0%, #f3f4f6 100%);">',
            `    <div style="${DEFAULT_TEXT_STYLE}margin:0;background-color:#f8f9fa;padding:40px 25px 25px 25px;border-radius:18px;box-sizing:border-box;">`,
            `      <div style="${DEFAULT_TEXT_STYLE}margin:0;">[[content.textHtml]]</div>`,
            "    </div>",
            "  </div>",
            "</div>",
          ].join("\n"),
          [
            '<div style="display:flex;justify-content:center;margin:30px 0;width:100%;">',
            '  <iframe style="border-radius:12px;box-shadow:0 4px 15px rgba(0,0,0,0.1);width:560px;max-width:100%;height:315px;border:0;" src="[[content.videoEmbedUrl]]" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen="allowfullscreen"></iframe>',
            "</div>",
          ].join("\n"),
          "",
        ),
        audio: emptySection(
          `<div dir="rtl" style="${DEFAULT_TEXT_STYLE}width:100%;margin:16px 0;text-align:right;">[[promptHtml]][[supplementaryHtml]]</div>`,
          "[[content.textHtml]]",
          '<audio controls="controls" src="[[content.linkUrl]]" style="display:block;width:min(100%,420px);height:42px;margin:12px 0;"></audio>',
        ),
        table: emptySection(
          `<div dir="rtl" style="${DEFAULT_TEXT_STYLE}width:100%;margin:16px 0;overflow-x:auto;text-align:right;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        link: {
          shellHtml: [
            `<div dir="rtl" style="${DEFAULT_TEXT_STYLE}width:100%;margin:10px 0;text-align:right;">`,
            "  [[promptHtml]]",
            "  [[supplementaryHtml]]",
            "</div>",
          ].join("\n"),
          promptHtml: "[[content.textHtml]]",
          supplementaryHtml: "[[content.mediaHtml]]",
          itemHtml: "",
          iframeHtml: [
            '<div class="lesson-embed__media-video-wrap">',
            '  <iframe class="lesson-embed__media-video" src="[[media.displayUrl]]" title="Embedded content" width="560" height="315" loading="lazy" referrerpolicy="no-referrer-when-downgrade" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen="allowfullscreen"></iframe>',
            "</div>",
            '<a class="lesson-embed__media-link" href="[[media.url]]" target="_blank" rel="noreferrer">[[media.url]]</a>',
          ].join("\n"),
          imageHtml: [
            '<img class="lesson-embed__media-image" src="[[media.displayUrl]]" alt="content-media" loading="lazy" />',
          ].join("\n"),
          linkCardHtml: [
            '<section class="rendered-widget">',
            '  <div class="moodle-link-container" style="direction: rtl; font-family: \'Assistant\', Arial, sans-serif; margin: 20px 0; max-width: 800px;">',
            '    <a style="display: flex; align-items: center; padding: 20px; background-color: #ffffff; border: 2px solid #007bff; border-radius: 12px; text-decoration: none !important; box-shadow: 0 4px 6px rgba(0, 0, 0, 0.05); transition: all 0.2s ease;" href="[[media.url]]" target="_blank" rel="noopener noreferrer">',
            '      <div style="font-size: 40px; margin-left: 20px; background-color: #e7f3ff; width: 70px; height: 70px; display: flex; align-items: center; justify-content: center; border-radius: 50%; flex-shrink: 0;">📖</div>',
            '      <div style="flex-grow: 1;">',
            '        <span style="display: block; color: #6b7280; font-size: 14px; margin-bottom: 6px;">[[media.hostLabel]]</span>',
            '        <span style="display: block; color: #007bff; font-size: 20px; font-weight: bold; margin-bottom: 5px;">[[media.title]]</span>',
            '        <span style="display: block; color: #555555; font-size: 18px; line-height: 1.4;">[[media.description]]</span>',
            '        <span style="display: inline-block; margin-top: 10px; color: #007bff; font-weight: bold; font-size: 16px;">לחצו כאן לפתיחת המקור בחלון חדש ←</span>',
            "      </div>",
            "    </a>",
            "  </div>",
            "</section>",
          ].join("\n"),
        },
      },
      questions: {
        american: emptySection(
          questionShell(ICONS.american),
          '[[question.promptHtml]]',
          "",
          "",
        ),
        survey: emptySection(
          questionShell(ICONS.survey),
          '[[question.promptHtml]]',
          "",
          "",
        ),
        open: emptySection(
          questionShell(ICONS.open),
          '[[question.promptHtml]]',
          "",
          "",
        ),
        fill: emptySection(
          questionShell(ICONS.fill),
          '[[question.promptHtml]]',
          "",
          "",
        ),
        fit: emptySection(
          questionShell(ICONS.fit),
          '[[question.promptHtml]]',
          "",
          "",
        ),
        marker: emptySection(
          questionShell(ICONS.marker),
          '[[question.promptHtml]]',
          "",
          "",
        ),
      },
      worksheet: {
        examinerInstructions: literatureWorksheetInstructionsSection(),
      },
    },
  };
}

const BIBLE_TEXT_STYLE =
  "font-family:Tahoma,Arial,sans-serif;font-size:18px;line-height:1.7;color:#2D3436;font-weight:400;";

function bibleQuestionShell(): string {
  return [
    '<div class="word-bible-question" dir="rtl" style="direction:rtl;text-align:right;width:100%;max-width:800px;margin:18px 0 22px auto;box-sizing:border-box;">',
    '  <div style="display:flex;align-items:center;gap:12px;border-right:5px solid #16818D;padding:10px 15px;background-color:#FBFDFD;border-radius:10px;width:100%;box-sizing:border-box;">',
    '    <span aria-hidden="true" style="font-size:21px;line-height:1;">📝</span>',
    '    <span style="color:#16818D;font-size:19px;font-weight:800;font-family:Tahoma,Arial,sans-serif;line-height:1;">משימה</span>',
    "  </div>",
    `  <div style="${BIBLE_TEXT_STYLE}padding:16px 20px 4px;box-sizing:border-box;">[[promptHtml]]</div>`,
    "</div>",
  ].join("\n");
}

function bibleLinkSection(): TemplateSection {
  return {
    shellHtml: [
      `<div class="word-bible-link" dir="rtl" style="${BIBLE_TEXT_STYLE}width:100%;margin:18px 0;text-align:right;">`,
      "  [[promptHtml]]",
      "  [[supplementaryHtml]]",
      "</div>",
    ].join("\n"),
    promptHtml: "[[content.textHtml]]",
    supplementaryHtml: "[[content.mediaHtml]]",
    itemHtml: "",
    iframeHtml: [
      '<div style="position:relative;width:100%;padding-top:56.25%;margin:18px 0;overflow:hidden;border-radius:12px;box-shadow:0 4px 14px rgba(22,129,141,0.14);">',
      '  <iframe src="[[media.displayUrl]]" title="תוכן מוטמע" loading="lazy" style="position:absolute;inset:0;width:100%;height:100%;border:0;" referrerpolicy="no-referrer-when-downgrade" allowfullscreen="allowfullscreen"></iframe>',
      "</div>",
      '<p style="margin:8px 0;"><a href="[[media.url]]" target="_blank" rel="noreferrer" style="color:#16818D;font-weight:700;">פתיחת המקור בחלון חדש</a></p>',
    ].join("\n"),
    imageHtml:
      '<img src="[[media.displayUrl]]" alt="תוכן חזותי" loading="lazy" style="display:block;width:auto;max-width:100%;height:auto;margin:18px auto;border-radius:10px;" />',
    linkCardHtml: [
      '<a href="[[media.url]]" target="_blank" rel="noopener noreferrer" style="display:flex;align-items:center;gap:14px;margin:16px 0;padding:16px 18px;background:#F0FBFC;border:1px solid #16818D;border-radius:10px;color:#2D3436;text-decoration:none;box-sizing:border-box;">',
      '  <span aria-hidden="true" style="font-size:28px;line-height:1;">🔗</span>',
      '  <span style="display:block;min-width:0;"><strong style="display:block;color:#16818D;font-size:18px;">[[media.title]]</strong><span style="display:block;font-size:16px;overflow-wrap:anywhere;">[[media.description]]</span></span>',
      "</a>",
    ].join("\n"),
  };
}

function bibleWorksheetInstructionsSection(): TemplateSection {
  return emptySection(
    [
      '<section dir="rtl" style="direction:rtl;text-align:right;width:100%;max-width:900px;margin:20px auto 34px;font-family:Tahoma,Arial,sans-serif;box-sizing:border-box;">',
      '  <div style="display:flex;align-items:stretch;min-height:220px;overflow:hidden;background:#fff;border:1px solid #B8DDE1;border-radius:0 0 28px 28px;box-shadow:0 8px 22px rgba(22,129,141,0.12);">',
      '    <div style="width:10px;flex:0 0 10px;background:#16818D;"></div>',
      '    <div style="flex:1;min-width:0;padding:32px 38px;display:flex;flex-direction:column;justify-content:center;">',
      '      <div style="display:flex;flex-wrap:wrap;gap:10px 18px;color:#16818D;font-size:16px;font-weight:700;margin-bottom:12px;"><span>[[worksheet.clusterPairLabel]]</span><span>[[worksheet.lessonBadge]]</span></div>',
      '      <div style="display:flex;align-items:baseline;gap:14px;margin-bottom:8px;"><strong style="font-family:Georgia,\'Times New Roman\',serif;font-size:56px;line-height:1;color:#16818D;">[[worksheet.numbering]]</strong><h2 style="margin:0;color:#263238;font-size:34px;line-height:1.25;font-weight:800;">[[worksheet.lessonTitle]]</h2></div>',
      '      <div style="color:#16818D;font-size:22px;line-height:1.4;font-weight:700;">[[worksheet.workName]]</div>',
      '      <div style="color:#59636A;font-size:17px;line-height:1.5;margin-top:10px;">[[worksheet.reference]]</div>',
      "    </div>",
      '    <div style="flex:0 1 190px;min-width:150px;background:#F0FBFC;display:flex;align-items:center;justify-content:center;padding:24px;"><span aria-hidden="true" style="font-size:72px;line-height:1;">📖</span></div>',
      "  </div>",
      "</section>",
    ].join("\n"),
    "",
  );
}

export function createBibleTemplateSettings(): TemplateSettings {
  const questionShellHtml = bibleQuestionShell();
  const questionSection = (): TemplateSection =>
    emptySection(questionShellHtml, "[[question.promptHtml]]");

  return {
    version: 1,
    updatedAt: nowIso(),
    profile: "bible",
    components: createTemplateComponentCatalog("bible"),
    templates: {
      content: {
        pageTitle: emptySection(
          '<h2 class="word-bible-page-title" dir="rtl" style="direction:rtl;text-align:right;background-color:#16818D;color:#ffffff;padding:10px 15px;border-radius:8px;font-family:Tahoma,Arial,sans-serif;font-size:24px;line-height:1.45;font-weight:700;margin:20px 0;box-sizing:border-box;">[[promptHtml]]</h2>',
          "[[content.textHtml]]",
        ),
        segmentTitle: emptySection(
          '<h2 class="word-bible-segment-title" dir="rtl" style="direction:rtl;text-align:right;background-color:#16818D;color:#ffffff;padding:10px 15px;border-radius:8px;font-family:Tahoma,Arial,sans-serif;font-size:24px;line-height:1.45;font-weight:700;margin:20px 0;box-sizing:border-box;">[[promptHtml]]</h2>',
          "[[content.textHtml]]",
        ),
        sectionTitle: emptySection(
          '<div class="word-bible-section-title" dir="rtl" style="direction:rtl;text-align:right;margin:20px 0 10px;color:#16818D;font-family:Tahoma,Arial,sans-serif;font-size:20px;line-height:1.5;font-weight:700;">[[promptHtml]]</div>',
          "[[content.textHtml]]",
        ),
        pageBody: emptySection(
          `<div class="word-bible-body" dir="rtl" style="${BIBLE_TEXT_STYLE}direction:rtl;text-align:right;background:#ffffff;border-right:4px solid #16818D;border-radius:12px;padding:18px 20px;margin:14px 0;box-shadow:0 3px 12px rgba(22,129,141,0.08);box-sizing:border-box;">[[promptHtml]][[supplementaryHtml]]</div>`,
          "[[content.textHtml]]",
          "[[content.mediaHtml]]",
        ),
        styledText: emptySection(
          `<div class="word-bible-styled-text" dir="rtl" style="${BIBLE_TEXT_STYLE}direction:rtl;text-align:right;background:#F0FBFC;border-right:5px solid #16818D;border-radius:12px;padding:22px 24px;margin:18px 0;box-shadow:0 4px 15px rgba(22,129,141,0.08);box-sizing:border-box;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        instructions: emptySection(
          [
            '<section class="word-bible-instructions" dir="rtl" style="direction:rtl;text-align:right;width:100%;margin:18px 0;box-sizing:border-box;">',
            '  <div style="display:flex;align-items:center;gap:12px;border-right:5px solid #16818D;padding:10px 15px;background-color:#FBFDFD;border-radius:10px;box-sizing:border-box;">',
            '    <span aria-hidden="true" style="font-size:21px;line-height:1;">📝</span><strong style="color:#16818D;font-size:19px;font-family:Tahoma,Arial,sans-serif;">משימה</strong>',
            "  </div>",
            `  <div style="${BIBLE_TEXT_STYLE}padding:14px 20px 2px;">[[promptHtml]]</div>`,
            "</section>",
          ].join("\n"),
          "[[content.textHtml]]",
        ),
        gather: emptySection(
          `<div class="word-bible-gather" dir="rtl" style="${BIBLE_TEXT_STYLE}direction:rtl;text-align:right;width:100%;margin:18px 0;box-sizing:border-box;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        practiceExam: emptySection(
          `<div class="word-bible-practice-exam" dir="rtl" style="${BIBLE_TEXT_STYLE}direction:rtl;text-align:right;width:100%;margin:18px 0;box-sizing:border-box;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        thought: emptySection(
          [
            '<section class="word-bible-thought" dir="rtl" style="direction:rtl;text-align:right;background:#ffffff;border:1.5px solid #16818D;border-radius:20px;padding:22px 24px;margin:20px 0;box-shadow:inset 0 0 0 3px #F0FBFC;box-sizing:border-box;">',
            '  <div aria-hidden="true" style="width:46px;height:46px;margin:0 auto 10px;display:flex;align-items:center;justify-content:center;border-radius:50%;background:#DFF7F9;font-size:24px;">💡</div>',
            '  <div style="text-align:center;color:#16818D;font-family:Tahoma,Arial,sans-serif;font-size:20px;font-weight:700;margin-bottom:10px;">שאלה למחשבה</div>',
            `  <div style="${BIBLE_TEXT_STYLE}">[[promptHtml]]</div>`,
            "</section>",
          ].join("\n"),
          "[[content.textHtml]]",
        ),
        deepening: emptySection(
          `<div class="word-bible-deepening" dir="rtl" style="${BIBLE_TEXT_STYLE}direction:rtl;text-align:right;width:100%;margin:18px 0;box-sizing:border-box;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        concept: emptySection(
          [
            '<section class="word-bible-concept" dir="rtl" style="direction:rtl;text-align:right;background:#ffffff;border:1.5px solid #16818D;border-radius:20px;padding:22px 24px;margin:20px 0;box-shadow:inset 0 0 0 3px #F0FBFC;box-sizing:border-box;">',
            '  <div aria-hidden="true" style="width:46px;height:46px;margin:0 auto 10px;display:flex;align-items:center;justify-content:center;border-radius:50%;background:#DFF7F9;font-size:24px;">💡</div>',
            '  <div style="text-align:center;color:#16818D;font-family:Tahoma,Arial,sans-serif;font-size:20px;font-weight:700;margin-bottom:10px;">יש לי מושג</div>',
            `  <div style="${BIBLE_TEXT_STYLE}">[[promptHtml]]</div>`,
            "</section>",
          ].join("\n"),
          "[[content.textHtml]]",
        ),
        scripture: emptySection(
          [
            '<blockquote class="word-bible-scripture" dir="rtl" style="direction:rtl;text-align:right;position:relative;background:#DFF7F9;border:1px solid #16818D;border-radius:12px;padding:24px 32px;margin:18px 0;box-sizing:border-box;">',
            '  <span aria-hidden="true" style="position:absolute;right:10px;top:2px;color:#16818D;font-family:Georgia,serif;font-size:52px;line-height:1;opacity:.45;">״</span>',
            `  <div style="${BIBLE_TEXT_STYLE}color:#000000;">[[promptHtml]]</div>`,
            "</blockquote>",
          ].join("\n"),
          "[[content.textHtml]]",
        ),
        mishnaSource: emptySection(
          `<div class="word-bible-mishna-source" dir="rtl" style="${BIBLE_TEXT_STYLE}direction:rtl;text-align:right;background:#F0FBFC;border-right:5px solid #16818D;border-radius:12px;padding:22px 24px;margin:18px 0;box-sizing:border-box;">[[promptHtml]]</div>`,
          "[[content.textHtml]]",
        ),
        commentary: emptySection(
          [
            '<blockquote class="word-bible-commentary" dir="rtl" style="direction:rtl;text-align:right;position:relative;background:#FDF6E3;border:1px solid #B85C00;border-radius:12px;padding:24px 32px;margin:18px 0;box-sizing:border-box;">',
            '  <span aria-hidden="true" style="position:absolute;right:10px;top:2px;color:#B85C00;font-family:Georgia,serif;font-size:52px;line-height:1;opacity:.45;">״</span>',
            `  <div style="${BIBLE_TEXT_STYLE}">[[promptHtml]]</div>`,
            "</blockquote>",
          ].join("\n"),
          "[[content.textHtml]]",
        ),
        mishnaCommentary: emptySection(
          [
            '<blockquote class="word-bible-mishna-commentary" dir="rtl" style="direction:rtl;text-align:right;position:relative;background:#FDF6E3;border:1px solid #B85C00;border-radius:12px;padding:24px 32px;margin:18px 0;box-sizing:border-box;">',
            `  <div style="${BIBLE_TEXT_STYLE}">[[promptHtml]]</div>`,
            "</blockquote>",
          ].join("\n"),
          "[[content.textHtml]]",
        ),
        earlyCommentary: emptySection(
          [
            '<blockquote class="word-bible-early-commentary" dir="rtl" style="direction:rtl;text-align:right;position:relative;background:#FDF6E3;border:1px solid #B85C00;border-radius:12px;padding:24px 32px;margin:18px 0;box-sizing:border-box;">',
            `  <div style="${BIBLE_TEXT_STYLE}">[[promptHtml]]</div>`,
            "</blockquote>",
          ].join("\n"),
          "[[content.textHtml]]",
        ),
        lateCommentary: emptySection(
          [
            '<blockquote class="word-bible-late-commentary" dir="rtl" style="direction:rtl;text-align:right;position:relative;background:#FDF6E3;border:1px solid #B85C00;border-radius:12px;padding:24px 32px;margin:18px 0;box-sizing:border-box;">',
            `  <div style="${BIBLE_TEXT_STYLE}">[[promptHtml]]</div>`,
            "</blockquote>",
          ].join("\n"),
          "[[content.textHtml]]",
        ),
        summary: emptySection(
          [
            '<section class="word-bible-summary" dir="rtl" style="direction:rtl;text-align:right;background:#FFF6E9;border:2px dashed #B85C00;border-radius:12px;padding:20px 22px;margin:22px 0;box-sizing:border-box;">',
            '  <div style="color:#B85C00;font-family:Tahoma,Arial,sans-serif;font-size:20px;font-weight:700;margin-bottom:10px;">🏁 סיכום</div>',
            `  <div style="${BIBLE_TEXT_STYLE}">[[promptHtml]]</div>`,
            "</section>",
          ].join("\n"),
          "[[content.textHtml]]",
        ),
        pageSummary: emptySection(
          `<section class="word-bible-page-summary" dir="rtl" style="${BIBLE_TEXT_STYLE}direction:rtl;text-align:right;background:#FFF6E9;border-top:3px solid #B85C00;padding:18px 22px;margin:24px 0;box-sizing:border-box;">[[promptHtml]]</section>`,
          "[[content.textHtml]]",
        ),
        video: emptySection(
          [
            '<section class="word-bible-video" dir="rtl" style="direction:rtl;text-align:right;width:100%;margin:20px 0;box-sizing:border-box;">',
            `  <div style="${BIBLE_TEXT_STYLE}background:#F0FBFC;border-right:5px solid #16818D;border-radius:10px;padding:15px 18px;margin-bottom:14px;">[[promptHtml]]</div>`,
            "  [[supplementaryHtml]]",
            "</section>",
          ].join("\n"),
          "[[content.textHtml]]",
          [
            '<div style="position:relative;width:100%;padding-top:56.25%;overflow:hidden;border-radius:12px;box-shadow:0 4px 14px rgba(22,129,141,0.14);">',
            '  <iframe src="[[content.videoEmbedUrl]]" title="סרטון" style="position:absolute;inset:0;width:100%;height:100%;border:0;" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen="allowfullscreen"></iframe>',
            "</div>",
          ].join("\n"),
        ),
        audio: emptySection(
          [
            '<section class="word-bible-audio" dir="rtl" style="direction:rtl;text-align:right;width:100%;margin:28px 0;box-sizing:border-box;">',
            `  <div style="${BIBLE_TEXT_STYLE}margin-bottom:12px;">[[promptHtml]]</div>`,
            '  <div style="display:flex;align-items:center;justify-content:flex-start;gap:15px;flex-wrap:wrap;">',
            '    <span aria-hidden="true" style="display:flex;align-items:center;justify-content:center;min-width:50px;color:#16818D;font-size:28px;">🎧</span>',
            '    <audio controls="controls" src="[[content.linkUrl]]" title="האזינו לקטע" style="width:min(100%,420px);height:42px;"></audio>',
            "  </div>",
            "</section>",
          ].join("\n"),
          "[[content.textHtml]]",
        ),
        table: emptySection(
          [
            '<section class="word-bible-table" dir="rtl" style="direction:rtl;text-align:right;width:100%;margin:20px 0;overflow-x:auto;border:1px solid #B8DDE1;border-radius:12px;background:#FFFFFF;box-sizing:border-box;">',
            `  <div style="${BIBLE_TEXT_STYLE}min-width:100%;padding:18px 20px;box-sizing:border-box;">[[promptHtml]]</div>`,
            "</section>",
          ].join("\n"),
          "[[content.textHtml]]",
        ),
        link: bibleLinkSection(),
      },
      questions: {
        american: questionSection(),
        survey: questionSection(),
        open: questionSection(),
        fill: questionSection(),
        fit: questionSection(),
        marker: questionSection(),
      },
      worksheet: {
        examinerInstructions: bibleWorksheetInstructionsSection(),
      },
    },
  };
}

const TOSHBA_COLOR = "#B26224";
const TOSHBA_SOFT_COLOR = "#FBF4EE";
const TOSHBA_BORDER_COLOR = "#E4C8B3";
const TOSHBA_TOPIC_IMAGE =
  "https://lomdot.education.gov.il/sulamot/toshba/1d.png";
const TOSHBA_TEXT_STYLE =
  "font-family:'Assistant','Segoe UI',Arial,sans-serif;font-size:1.125rem;line-height:1.7;color:#2D3436;font-weight:400;";
const TOSHBA_ACTION_COLOR = "#23527C";

function toshbaIntroShell(options: {
  className: string;
  descriptionToken: string;
  imageToken: string;
  lessonNumberToken: string;
  lessonTitleToken: string;
  referenceToken: string;
  topicToken: string;
}): string {
  return [
    `<section class="${options.className}" dir="rtl" style="direction:rtl;text-align:center;width:100%;margin:20px auto;background-color:#FCF8F2;overflow:hidden;box-shadow:0 4px 15px rgba(0,0,0,0.06);font-family:'Assistant','Segoe UI',Arial,sans-serif;box-sizing:border-box;">`,
    '  <div style="padding:24px 20px 8px;display:flex;justify-content:center;align-items:center;box-sizing:border-box;">',
    `    <img class="img-fluid" src="${options.imageToken}" alt="נושא השיעור" style="display:block;max-height:160px;width:auto;max-width:100%;object-fit:contain;" />`,
    "  </div>",
    '  <div style="padding:12px 25px 28px;box-sizing:border-box;">',
    '    <div style="display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:16px;direction:rtl;">',
    `      <div style="font-family:'Times New Roman',Times,serif;font-size:122px;font-weight:700;color:${TOSHBA_COLOR};line-height:.9;user-select:none;">${options.lessonNumberToken}</div>`,
    '      <div style="min-width:0;text-align:right;font-family:\'Assistant\',\'Segoe UI\',Arial,sans-serif;">',
    `        <div style="font-size:46px;font-weight:800;color:${TOSHBA_COLOR};line-height:1;letter-spacing:0;overflow-wrap:anywhere;">${options.topicToken}</div>`,
    `        <div style="font-size:28px;font-weight:600;color:${TOSHBA_COLOR};margin-top:6px;line-height:1.1;overflow-wrap:anywhere;">${options.lessonTitleToken}</div>`,
    "      </div>",
    "    </div>",
    `    <div style="font-size:22px;color:#2D3748;margin-top:12px;font-weight:500;line-height:1.5;overflow-wrap:anywhere;">${options.referenceToken}</div>`,
    '    <div style="max-width:580px;margin:20px auto 0;padding-top:12px;border-top:1px solid #E2D8C3;font-size:17px;color:#4A5568;line-height:1.5;text-align:center;box-sizing:border-box;">',
    `      <strong style="display:block;font-size:21px;font-weight:800;color:${TOSHBA_COLOR};margin-bottom:5px;">מה נלמד היום:</strong>`,
    `      <div style="font-size:17px;line-height:1.5;">${options.descriptionToken}</div>`,
    "    </div>",
    "  </div>",
    '  <div aria-hidden="true" style="height:18px;width:100%;background:linear-gradient(90deg,#1B4958 0%,#3A5D59 25%,#8B7E36 50%,#B86235 75%,#BE3C35 100%);">&#160;</div>',
    "</section>",
  ].join("\n");
}

function toshbaWorksheetInstructionsSection(): TemplateSection {
  return emptySection(
    toshbaIntroShell({
      className: "word-toshba-worksheet-intro",
      descriptionToken: "[[worksheet.description]]",
      imageToken: "[[worksheet.imageUrl]]",
      lessonNumberToken: "[[worksheet.numbering]]",
      lessonTitleToken: "[[worksheet.lessonTitle]]",
      referenceToken: "[[worksheet.reference]]",
      topicToken: "[[worksheet.workName]]",
    }),
    "",
  );
}

function toshbaActionBanner(
  className: string,
  label: string,
  iconHtml: string,
  marginBottom = 25,
): TemplateSection {
  return emptySection(
    [
      `<section class="${className}" dir="rtl" style="direction:rtl;text-align:right;width:100%;margin:0 0 ${marginBottom}px;box-sizing:border-box;">`,
      `  <div style="display:inline-flex;align-items:center;justify-content:center;gap:10px;background-color:${TOSHBA_ACTION_COLOR};color:#FFFFFF;padding:20px;border-radius:8px;font-family:'Assistant','Segoe UI',Arial,sans-serif;font-size:1.35rem;font-weight:800;line-height:1;box-sizing:border-box;user-select:none;">`,
      `    ${iconHtml}<span>${label}</span>`,
      "  </div>",
      `  <div style="${TOSHBA_TEXT_STYLE}padding:14px 4px 0;box-sizing:border-box;">[[promptHtml]]</div>`,
      "</section>",
    ].join("\n"),
    "[[content.textHtml]]",
  );
}

const TOSHBA_BOOK_ICON = [
  '<svg aria-hidden="true" viewBox="0 0 26 20" width="26" height="22" fill="none" xmlns="http://www.w3.org/2000/svg" style="display:block;width:26px;height:22px;min-width:26px;">',
  '  <path d="M1 3C1 1.89543 1.89543 1 3 1H11C12.1046 1 13 1.89543 13 3V19C13 17.8954 12.1046 17 11 17H3C1.89543 17 1 17.8954 1 19V3Z" fill="#FFFFFF" stroke="#000000" stroke-width="2" stroke-linejoin="round" />',
  '  <path d="M25 3C25 1.89543 24.1046 1 23 1H15C13.8954 1 13 1.89543 13 3V19C13 17.8954 13.8954 17 15 17H23C24.1046 17 25 17.8954 25 19V3Z" fill="#FFFFFF" stroke="#000000" stroke-width="2" stroke-linejoin="round" />',
  `  <path d="M13 1V19" stroke="${TOSHBA_ACTION_COLOR}" stroke-width="2" />`,
  "</svg>",
].join("");

const TOSHBA_GATHER_ICON = [
  '<svg aria-hidden="true" viewBox="0 0 24 26" width="24" height="26" fill="none" xmlns="http://www.w3.org/2000/svg" style="display:block;width:24px;height:26px;min-width:24px;">',
  '  <rect x="2" y="2" width="16" height="22" rx="2" fill="#FFFFFF" stroke="#000000" stroke-width="2" />',
  '  <path d="M5 7H13M5 11H13M5 15H11" stroke="#666666" stroke-width="1.5" stroke-linecap="round" />',
  '  <path d="M22 6L11 18L8 20L10 15L20 4L22 6Z" fill="#FACC15" stroke="#000000" stroke-width="1.5" stroke-linejoin="round" />',
  "</svg>",
].join("");

const TOSHBA_EXAM_ICON = [
  '<svg aria-hidden="true" viewBox="0 0 24 24" width="26" height="26" fill="none" xmlns="http://www.w3.org/2000/svg" style="display:block;width:26px;height:26px;min-width:26px;">',
  '  <circle cx="12" cy="12" r="10" fill="#FFFFFF" />',
  `  <path d="M9.5 9C9.5 7.5 10.6 6.5 12 6.5C13.4 6.5 14.5 7.5 14.5 9C14.5 10.5 13.2 11.2 12.4 12C11.8 12.6 12 13.2 12 14" stroke="${TOSHBA_ACTION_COLOR}" stroke-width="2.2" stroke-linecap="round" />`,
  `  <circle cx="12" cy="17.2" r="1.3" fill="${TOSHBA_ACTION_COLOR}" />`,
  "</svg>",
].join("");

function toshbaPlainContentSection(
  className: string,
  supplementaryHtml = "",
): TemplateSection {
  return emptySection(
    `<div class="${className}" dir="rtl" style="${TOSHBA_TEXT_STYLE}direction:rtl;text-align:right;width:100%;margin:12px 0;box-sizing:border-box;">[[promptHtml]][[supplementaryHtml]]</div>`,
    "[[content.textHtml]]",
    supplementaryHtml,
  );
}

function toshbaPlainQuestionSection(): TemplateSection {
  return emptySection(
    `<div dir="rtl" style="${TOSHBA_TEXT_STYLE}direction:rtl;text-align:right;width:100%;box-sizing:border-box;">[[promptHtml]]</div>`,
    "[[question.promptHtml]]",
  );
}

function toshbaMarkerQuestionSection(): TemplateSection {
  return emptySection(
    [
      '<div class="word-toshba-wordselect-text" dir="rtl"',
      '  style="direction:rtl;text-align:right;background-color:#F5F5F5;border:2px solid #CCCCCC;border-radius:15px;padding:35px 45px;position:relative;font-family:\'Assistant\',Arial,sans-serif;font-size:1.125rem;line-height:1.8;color:#2D3436;box-shadow:0 4px 12px rgba(0,0,0,0.05);margin:0 auto 40px;max-width:700px;box-sizing:border-box;">',
      "  [[promptHtml]]",
      "</div>",
    ].join("\n"),
    "[[question.promptHtml]]",
  );
}

function toshbaPlainVideoSection(): TemplateSection {
  return emptySection(
    `<div class="word-toshba-video" dir="rtl" style="${TOSHBA_TEXT_STYLE}direction:rtl;text-align:right;width:100%;margin:12px 0;box-sizing:border-box;">[[promptHtml]][[supplementaryHtml]]</div>`,
    "[[content.textHtml]]",
    [
      '<div style="position:relative;width:100%;padding-top:56.25%;margin:16px 0;overflow:hidden;box-sizing:border-box;">',
      '  <iframe src="[[content.videoEmbedUrl]]" title="סרטון" style="position:absolute;inset:0;width:100%;height:100%;border:0;" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen="allowfullscreen"></iframe>',
      "</div>",
    ].join("\n"),
  );
}

function toshbaPlainLinkSection(): TemplateSection {
  return {
    shellHtml: [
      `<section class="word-toshba-link" dir="rtl" style="${TOSHBA_TEXT_STYLE}direction:rtl;text-align:right;width:100%;margin:20px 0;box-sizing:border-box;">`,
      "  [[promptHtml]]",
      "  [[supplementaryHtml]]",
      "</section>",
    ].join("\n"),
    promptHtml: "[[content.textHtml]]",
    supplementaryHtml: "[[content.mediaHtml]]",
    itemHtml: "",
    iframeHtml: [
      '<div style="position:relative;width:100%;padding-top:56.25%;margin:16px 0;overflow:hidden;box-sizing:border-box;">',
      '  <iframe src="[[media.displayUrl]]" title="מקור" loading="lazy" style="position:absolute;inset:0;width:100%;height:100%;border:0;" referrerpolicy="no-referrer-when-downgrade" allowfullscreen="allowfullscreen"></iframe>',
      "</div>",
      '<p style="margin:8px 0;"><a href="[[media.url]]" target="_blank" rel="noreferrer">פתיחת המקור בחלון חדש</a></p>',
    ].join("\n"),
    imageHtml: [
      '<figure style="margin:16px 0;text-align:center;">',
      '  <img src="[[media.displayUrl]]" alt="תוכן חזותי" loading="lazy" style="display:block;width:auto;max-width:100%;height:auto;margin:0 auto;" />',
      "</figure>",
    ].join("\n"),
    linkCardHtml: [
      '<p style="margin:16px 0;overflow-wrap:anywhere;">',
      '  <a href="[[media.url]]" target="_blank" rel="noopener noreferrer">[[media.title]]</a>',
      "</p>",
    ].join("\n"),
  };
}

export function createToshbaTemplateSettings(): TemplateSettings {
  return {
    version: 1,
    updatedAt: nowIso(),
    profile: "toshba",
    components: createTemplateComponentCatalog("toshba"),
    templates: {
      content: {
        pageTitle: emptySection(
          toshbaIntroShell({
            className: "word-toshba-page-title",
            descriptionToken: "[[promptHtml]]",
            imageToken: TOSHBA_TOPIC_IMAGE,
            lessonNumberToken: "[[meta.lessonNumber]]",
            lessonTitleToken: "[[meta.lessonName]]",
            referenceToken: "[[meta.mishnaReference]]",
            topicToken: "[[meta.unitName]]",
          }),
          "[[content.textHtml]]",
        ),
        segmentTitle: emptySection(
          [
            '<section class="word-toshba-segment-title" dir="rtl" style="direction:rtl;text-align:center;width:100%;max-width:550px;margin:10px auto;padding:0;box-sizing:border-box;">',
            `  <div style="width:100%;position:relative;display:block;background:linear-gradient(180deg,#FFFFFF 0%,${TOSHBA_SOFT_COLOR} 50%,${TOSHBA_SOFT_COLOR} 100%);border:1.5px solid ${TOSHBA_BORDER_COLOR};padding:22px 25px;border-radius:20px;box-shadow:0 4px 12px rgba(38,50,56,0.08);box-sizing:border-box;">`,
            `    <h2 style="font-family:'Assistant','Segoe UI',Arial,sans-serif;font-size:2.8rem;font-weight:800;color:${TOSHBA_COLOR};margin:0 0 2px;line-height:1.1;letter-spacing:0;overflow-wrap:anywhere;">[[promptHtml]]</h2>`,
            '    <div aria-hidden="true" style="width:100%;max-width:360px;height:16px;margin:4px auto 0;overflow:hidden;line-height:0;display:block;">',
            '      <svg viewBox="0 0 400 16" width="360" height="16" fill="none" xmlns="http://www.w3.org/2000/svg" style="display:block;width:100%;height:16px;max-height:16px;">',
            `        <path d="M 6,10 C 120,5 270,13 394,8" stroke="${TOSHBA_COLOR}" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round" />`,
            "      </svg>",
            "    </div>",
            "  </div>",
            "</section>",
          ].join("\n"),
          "[[content.textHtml]]",
        ),
        sectionTitle: emptySection(
          '<div class="word-toshba-section-title" dir="rtl" style="direction:rtl;text-align:right;margin:20px 0 10px;font-family:\'Assistant\',\'Segoe UI\',Arial,sans-serif;font-size:20px;line-height:1.5;color:#243B4C;font-weight:800;box-sizing:border-box;">[[promptHtml]]</div>',
          "[[content.textHtml]]",
        ),
        pageBody: toshbaPlainContentSection(
          "word-toshba-body",
          "[[content.mediaHtml]]",
        ),
        styledText: emptySection(
          [
            `<section class="word-toshba-styled-text" dir="rtl" style="direction:rtl;text-align:right;width:100%;max-width:700px;margin:18px auto;padding:20px 24px;background-color:${TOSHBA_SOFT_COLOR};border:1px solid ${TOSHBA_BORDER_COLOR};border-right:5px solid ${TOSHBA_COLOR};border-radius:12px;box-sizing:border-box;">`,
            `  <div style="${TOSHBA_TEXT_STYLE}">[[promptHtml]]</div>`,
            "</section>",
          ].join("\n"),
          "[[content.textHtml]]",
        ),
        instructions: toshbaActionBanner(
          "word-toshba-instructions",
          "הזמנה ללמידה",
          TOSHBA_BOOK_ICON,
        ),
        gather: toshbaActionBanner(
          "word-toshba-gather",
          "אסיף",
          TOSHBA_GATHER_ICON,
        ),
        practiceExam: toshbaActionBanner(
          "word-toshba-practice-exam",
          "שאלת בגרות",
          TOSHBA_EXAM_ICON,
          10,
        ),
        thought: toshbaPlainContentSection("word-toshba-plain-thought"),
        deepening: emptySection(
          [
            '<section class="word-toshba-deepening moodle-accordion-container" dir="rtl" style="direction:rtl;text-align:right;width:100%;max-width:800px;margin:20px auto;font-family:\'Assistant\',\'Segoe UI\',Arial,sans-serif;box-sizing:border-box;">',
            `  <details style="border:1px solid #E0E6ED;border-right:5px solid ${TOSHBA_ACTION_COLOR};border-radius:8px;background-color:#FFFFFF;box-shadow:0 2px 5px rgba(0,0,0,0.05);overflow:hidden;">`,
            `    <summary style="padding:15px 20px;font-size:1.25rem;font-weight:700;color:${TOSHBA_ACTION_COLOR};cursor:pointer;background-color:#F0F7FF;outline:none;display:list-item;">🔍 העמקה - לחצו עליי!</summary>`,
            `    <div style="${TOSHBA_TEXT_STYLE}padding:25px;border-top:1px solid #F0F0F0;box-sizing:border-box;">[[promptHtml]]</div>`,
            "  </details>",
            "</section>",
          ].join("\n"),
          "[[content.textHtml]]",
        ),
        concept: emptySection(
          [
            '<section class="word-toshba-concept" dir="rtl" style="direction:rtl;text-align:center;background:#FFFFFF;border:1.5px solid #243B4C;border-radius:20px;padding:30px;position:relative;font-family:\'Segoe UI\',Arial,sans-serif;margin:40px auto;max-width:650px;box-shadow:inset 0 0 10px rgba(27,183,208,0.1);box-sizing:border-box;">',
            '  <div aria-hidden="true" style="position:absolute;top:-25px;left:50%;transform:translateX(-50%);background-color:#243B4C;color:#FFFFFF;width:50px;height:50px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:25px;box-shadow:0 4px 10px rgba(0,0,0,0.1);">💡</div>',
            '  <div style="margin-top:15px;color:#243B4C;font-family:\'Assistant\',\'Segoe UI\',Arial,sans-serif;font-size:16pt;font-weight:800;line-height:1.5;">יש לי מושג:</div>',
            '  <div style="font-family:Tahoma,Arial,Helvetica,sans-serif;text-align:center;color:#2D3436;font-size:1.2rem;line-height:1.8;font-weight:500;">[[promptHtml]]</div>',
            "</section>",
          ].join("\n"),
          "[[content.textHtml]]",
        ),
        scripture: toshbaPlainContentSection("word-toshba-scripture-fallback"),
        mishnaSource: emptySection(
          [
            '<section class="word-toshba-mishna" dir="rtl" style="direction:rtl;text-align:right;position:relative;background-color:#FFF9E9;border:1px solid #B58900;border-radius:12px;padding:35px 45px;margin:0 auto 40px;max-width:700px;font-family:\'Assistant\',\'Segoe UI\',Arial,sans-serif;box-shadow:0 8px 20px rgba(0,0,0,0.08);box-sizing:border-box;">',
            '  <span aria-hidden="true" style="color:#B58900;font-size:90px;position:absolute;top:-15px;left:15px;font-family:Georgia,serif;font-weight:700;line-height:1;pointer-events:none;">“</span>',
            `  <div style="${TOSHBA_TEXT_STYLE}">[[promptHtml]]</div>`,
            '  <span aria-hidden="true" style="color:#B58900;font-size:90px;position:absolute;bottom:-45px;right:15px;font-family:Georgia,serif;font-weight:700;line-height:1;pointer-events:none;">”</span>',
            "</section>",
          ].join("\n"),
          "[[content.textHtml]]",
        ),
        commentary: toshbaPlainContentSection("word-toshba-plain-commentary"),
        mishnaCommentary: emptySection(
          [
            '<section class="word-toshba-mishna-commentary" dir="rtl" style="direction:rtl;text-align:right;width:100%;max-width:700px;margin:20px auto;font-family:\'Assistant\',\'Segoe UI\',Arial,sans-serif;box-sizing:border-box;">',
            `  <a href="${MISHNAT_RAFAEL_SITE_URL}" target="_blank" rel="noopener noreferrer" title="לאתר משנת רפאל" style="display:inline-flex;align-items:center;gap:12px;margin:0 0 10px;color:#B58900;text-decoration:none;font-size:20px;font-weight:800;">`,
            `    <img src="${MISHNAT_RAFAEL_LOGO_DATA_URI}" alt="משנת רפאל" style="display:block;width:auto;height:52px;max-width:180px;object-fit:contain;" />`,
            '    <span>פירוש משנת רפאל</span>',
            "  </a>",
            '  <div style="position:relative;border:2px solid #B58900;border-radius:12px;padding:35px 45px;box-shadow:0 8px 20px rgba(0,0,0,0.08);box-sizing:border-box;">',
            `    <div style="${TOSHBA_TEXT_STYLE}padding:0 10px;">[[promptHtml]]</div>`,
            "  </div>",
            "</section>",
          ].join("\n"),
          "[[content.textHtml]]",
        ),
        earlyCommentary: emptySection(
          [
            '<section class="word-toshba-early-commentary" dir="rtl" style="direction:rtl;text-align:right;position:relative;background-color:#F9FCF0;border:1px solid #5E6947;border-radius:12px;padding:35px 45px;margin:20px auto;max-width:700px;font-family:\'Assistant\',\'Segoe UI\',Arial,sans-serif;box-shadow:0 8px 20px rgba(0,0,0,0.08);box-sizing:border-box;">',
            '  <span aria-hidden="true" style="color:#5E6947;font-size:90px;position:absolute;top:-15px;left:15px;font-family:Georgia,serif;font-weight:700;line-height:1;">“</span>',
            `  <div style="${TOSHBA_TEXT_STYLE}padding:0 10px;">[[promptHtml]]</div>`,
            '  <span aria-hidden="true" style="color:#5E6947;font-size:90px;position:absolute;bottom:-45px;right:15px;font-family:Georgia,serif;font-weight:700;line-height:1;">”</span>',
            "</section>",
          ].join("\n"),
          "[[content.textHtml]]",
        ),
        lateCommentary: emptySection(
          [
            '<section class="word-toshba-late-commentary" dir="rtl" style="direction:rtl;text-align:right;position:relative;background-color:#FFF1EB;border:1px solid #A0522D;border-radius:12px;padding:35px 45px;margin:20px auto;max-width:700px;font-family:\'Assistant\',\'Segoe UI\',Arial,sans-serif;box-shadow:0 8px 20px rgba(0,0,0,0.08);box-sizing:border-box;">',
            '  <span aria-hidden="true" style="color:#A0522D;font-size:90px;position:absolute;top:-15px;left:15px;font-family:Georgia,serif;font-weight:700;line-height:1;">“</span>',
            `  <div style="${TOSHBA_TEXT_STYLE}padding:0 10px;">[[promptHtml]]</div>`,
            '  <span aria-hidden="true" style="color:#A0522D;font-size:90px;position:absolute;bottom:-45px;right:15px;font-family:Georgia,serif;font-weight:700;line-height:1;">”</span>',
            "</section>",
          ].join("\n"),
          "[[content.textHtml]]",
        ),
        summary: emptySection(
          [
            '<section class="word-toshba-summary" dir="rtl" style="direction:rtl;text-align:right;position:relative;background-color:#FFF1EB;border:2px dashed #A0522D;border-radius:15px;padding:30px;margin:30px auto;max-width:650px;font-family:\'Assistant\',\'Segoe UI\',Arial,sans-serif;box-sizing:border-box;">',
            '  <div style="position:absolute;top:-18px;right:20px;display:flex;align-items:center;gap:5px;background-color:#A0522D;color:#FFFFFF;padding:5px 15px;border-radius:10px;font-family:Tahoma,Arial,sans-serif;font-size:18pt;font-weight:700;"><span aria-hidden="true" style="font-size:16pt;">🏁</span><span>לסיכום</span></div>',
            `  <div style="${TOSHBA_TEXT_STYLE}line-height:1.6;">[[promptHtml]]</div>`,
            "</section>",
          ].join("\n"),
          "[[content.textHtml]]",
        ),
        pageSummary: emptySection(
          [
            '<section class="word-toshba-page-summary" dir="rtl" style="direction:rtl;text-align:right;width:100%;max-width:700px;margin:28px auto 8px;padding:20px 24px;border-top:3px solid #B26224;background:#FBF4EE;font-family:\'Assistant\',\'Segoe UI\',Arial,sans-serif;box-sizing:border-box;">',
            `  <div style="color:${TOSHBA_COLOR};font-size:1.2rem;font-weight:800;margin-bottom:8px;">סיכום העמוד</div>`,
            `  <div style="${TOSHBA_TEXT_STYLE}">[[promptHtml]]</div>`,
            "</section>",
          ].join("\n"),
          "[[content.textHtml]]",
        ),
        video: toshbaPlainVideoSection(),
        audio: emptySection(
          `<div class="word-toshba-audio" dir="rtl" style="${TOSHBA_TEXT_STYLE}direction:rtl;text-align:right;width:100%;margin:16px 0;">[[promptHtml]][[supplementaryHtml]]</div>`,
          "[[content.textHtml]]",
          '<audio controls="controls" src="[[content.linkUrl]]" style="display:block;width:min(100%,420px);height:42px;margin:12px 0;"></audio>',
        ),
        table: toshbaPlainContentSection("word-toshba-table"),
        link: toshbaPlainLinkSection(),
      },
      questions: {
        american: toshbaPlainQuestionSection(),
        survey: toshbaPlainQuestionSection(),
        open: toshbaPlainQuestionSection(),
        fill: toshbaPlainQuestionSection(),
        fit: toshbaPlainQuestionSection(),
        marker: toshbaMarkerQuestionSection(),
      },
      worksheet: {
        examinerInstructions: toshbaWorksheetInstructionsSection(),
      },
    },
  };
}

export function createTemplateSettings(profile: TemplateDesignProfile = "literature"): TemplateSettings {
  if (profile === "bible") {
    return createBibleTemplateSettings();
  }
  if (profile === "toshba") {
    return createToshbaTemplateSettings();
  }
  return createDefaultTemplateSettings();
}
