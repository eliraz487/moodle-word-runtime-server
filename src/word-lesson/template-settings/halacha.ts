import { JSDOM } from "jsdom";
import design from "./halacha-source.json";
import { createToshbaTemplateSettings } from "./defaults";
import type { TemplateSection, TemplateSettings } from "./types";

const plain = (promptHtml: string): TemplateSection => ({
  shellHtml: '<div dir="rtl" style="direction:rtl;text-align:right;font-family:Assistant,Arial,sans-serif;font-size:1.125rem;line-height:1.7;box-sizing:border-box;">[[promptHtml]][[supplementaryHtml]]</div>',
  promptHtml, supplementaryHtml: "", itemHtml: "[[item.textHtml]]", iframeHtml: "", imageHtml: "", linkCardHtml: "",
});

/** Import only the supplied Halacha component samples; unspecified roles stay plain. */
export function createHalachaTemplateSettings(): TemplateSettings {
  const settings = createToshbaTemplateSettings();
  settings.stylePolicy = "configured-only";
  settings.gradingPolicy = "equal-all-questions";
  settings.tableStyles = {
    table: "width:100%;border-collapse:collapse;text-align:right;font-family:Assistant,Arial,sans-serif;font-size:1.125rem;line-height:1.7;",
    header: "background:#1b7da7;color:#ffffff;border:1px solid #94a3b8;padding:0.75rem;vertical-align:top;overflow-wrap:anywhere;",
    cell: "background:#ffffff;color:#000000;border:1px solid #94a3b8;padding:0.75rem;vertical-align:top;overflow-wrap:anywhere;",
    alternateCell: "background:#f6fbff;color:#000000;border:1px solid #94a3b8;padding:0.75rem;vertical-align:top;overflow-wrap:anywhere;",
  };
  const dom = new JSDOM(design.source), doc = dom.window.document;
  const serialize = (node: Element) => new dom.window.XMLSerializer().serializeToString(node);
  const find = (selector: string): Element => {
    const node = doc.querySelector(selector);
    if (!node) throw new Error(`Halacha source component absent: ${selector}`);
    return node;
  };
  const sourceBox = (selector: string, bodySelector: string): TemplateSection => {
    const selected = find(selector);
    const source = selected.parentElement?.matches('div[style*="max-width: 700px"]')
      ? selected.parentElement : selected;
    const node = source.cloneNode(true) as Element;
    const body = node.querySelector(bodySelector);
    if (!body) throw new Error(`Halacha source body absent: ${selector}`);
    body.innerHTML = "[[promptHtml]]";
    return { ...plain("[[content.textHtml]]"), shellHtml: serialize(node) };
  };
  for (const key of Object.keys(settings.templates.content) as Array<keyof typeof settings.templates.content>) {
    settings.templates.content[key] = plain("[[content.textHtml]]");
    settings.templates.content[key].supplementaryHtml = "[[content.mediaHtml]]";
    settings.templates.content[key].imageHtml = '<img src="[[media.url]]" alt="[[media.title]]" style="max-width:100%;height:auto;" />';
    settings.templates.content[key].iframeHtml = '<iframe src="[[media.url]]" title="[[media.title]]" allowfullscreen="allowfullscreen" loading="lazy" style="width:100%;aspect-ratio:16/9;border:0;min-height:240px;"></iframe>';
    settings.templates.content[key].linkCardHtml = '<a href="[[media.url]]" target="_blank" rel="noopener noreferrer">[[media.title]]</a>';
  }
  for (const key of Object.keys(settings.templates.questions) as Array<keyof typeof settings.templates.questions>) {
    settings.templates.questions[key] = plain("[[question.promptHtml]]");
  }
  const segment = find("section.word-toshba-worksheet-intro").cloneNode(true) as Element;
  const first = segment.firstElementChild!;
  segment.replaceChildren(first);
  first.querySelector('[style*="font-size: 46px"]')!.innerHTML = "[[promptHtml]]";
  settings.templates.content.segmentTitle = { ...plain("[[content.textHtml]]"), shellHtml: serialize(segment) };
  settings.templates.content.pageTitle = structuredClone(settings.templates.content.segmentTitle);
  settings.templates.content.earlyCommentary = sourceBox('[style*="background-color: #f3faff"]', '[style*="font-size: 1.125rem"]');
  settings.templates.content.lateCommentary = sourceBox('[style*="background-color: #fff3fa"]', '[style*="font-size: 1.125rem"]');
  settings.templates.content.mishnaSource = sourceBox('[style*="border: 1px solid #cdaf2c"]', '[style*="font-size: 1.125rem"]');
  const refael = find('[style*="border: 1px solid #665815"]').cloneNode(true) as Element;
  const refaelBody = refael.querySelector('[style*="font-size: 1.125rem"]')!;
  const logo = refaelBody.querySelector("a")!.cloneNode(true);
  refaelBody.innerHTML = "[[promptHtml]]";
  refaelBody.append(logo);
  refael.setAttribute("dir", "rtl");
  settings.templates.content.mishnaCommentary = { ...plain("[[content.textHtml]]"), shellHtml: serialize(refael) };
  const concept = find('[style*="border: 1px solid #1565c0"][style*="inset"]').cloneNode(true) as Element;
  const conceptBody = concept.querySelector('[style*="line-height: 1.8"]')!;
  const conceptTitle = conceptBody.querySelector("strong")!.cloneNode(true);
  conceptBody.innerHTML = "";conceptBody.append(conceptTitle);
  const conceptText = doc.createElement("div");conceptText.innerHTML = "[[promptHtml]]";conceptBody.append(conceptText);
  settings.templates.content.concept = { ...plain("[[content.textHtml]]"), shellHtml: serialize(concept) };
  settings.templates.content.pageSummary = sourceBox(".word-toshba-summary-pill", '[style*="font-size: 18px"]');
  settings.templates.content.summary = sourceBox('[style*="border: 2px dashed #cdaf2c"]', '[style*="line-height: 1.6"]');
  for (const [key, label] of [["instructions", "הזמנה"], ["gather", "אסיף"], ["practiceExam", "בגרות"]] as const) {
    const node = Array.from(doc.querySelectorAll('[style*="background: #1565c0"]')).find(n => n.textContent?.includes(label))!;
    settings.templates.content[key] = { ...plain("[[content.textHtml]]"), shellHtml: serialize(node) + "<div>[[promptHtml]]</div>" };
  }
  for (const [key, type] of [["survey", "choice"], ["open", "stickynotes"], ["marker", "wordcloud"]] as const) {
    const node = find(`a[href*="/mod/${type}/"]`).cloneNode(true) as Element;
    node.setAttribute("href", "[[media.url]]");node.setAttribute("title", "[[media.title]]");
    const icon = node.querySelector("span")!;icon.textContent = "[[media.description]]";
    node.replaceChildren(icon, doc.createTextNode("[[media.title]]"));
    settings.templates.questions[key].linkCardHtml = serialize(node);
  }
  const header = find('img[src$="menora.png"]').closest("p")!.cloneNode(true) as Element;
  const image = header.querySelector("img")!;image.setAttribute("src", "https://lomdot.education.gov.il/sulamot/toshba/shabat.png");image.setAttribute("alt", "[[worksheet.workName]]");
  image.setAttribute("style", `${image.getAttribute("style")};max-width:100%;height:auto;`);
  const heading = doc.querySelector('p[style*="text-align: center"]')!.cloneNode(true) as Element;
  heading.querySelector("strong")!.textContent = "[[worksheet.numbering]]. [[worksheet.lessonTitle]] ([[worksheet.workName]])";
  settings.templates.worksheet.examinerInstructions = { ...plain("[[worksheet.description]]"), shellHtml: serialize(header) + serialize(heading) + "<div>[[promptHtml]]</div>" };
  const provided = new Set(["pageTitle", "segmentTitle", "pageBody", "styledText", "sectionTitle", "earlyCommentary", "lateCommentary", "mishnaSource", "mishnaCommentary", "concept", "pageSummary", "summary", "instructions", "gather", "practiceExam", "table", "video", "audio", "link"]);
  settings.components.content = settings.components.content.map(component => ({ ...component, enabled: provided.has(component.key) || Boolean(component.required) }));
  dom.window.close();
  return settings;
}
