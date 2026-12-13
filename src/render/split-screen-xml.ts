export type SplitScreenXmlItem = {
  id: string;
  widgetType: string;
  area: number;
  index: number;
  html: string;
};

export type SplitScreenXmlPage = {
  pageNumber: number;
  sourcePayloadIndex: number;
  sourceSlide: number;
  items: SplitScreenXmlItem[];
};

function escapeAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function cdata(value: string): string {
  return `<![CDATA[${value.replaceAll("]]>", "]]]]><![CDATA[>")}]]>`;
}

export function buildSplitScreenXml(pages: SplitScreenXmlPage[]): string {
  const parts: string[] = [];

  parts.push('<?xml version="1.0" encoding="UTF-8"?>');
  parts.push("<splitScreenModule>");

  pages.forEach((page) => {
    parts.push(
      `  <page pageNumber="${page.pageNumber}" sourcePayloadIndex="${page.sourcePayloadIndex}" sourceSlide="${page.sourceSlide}">`,
    );

    page.items.forEach((item) => {
      parts.push(
        `    <item id="${escapeAttribute(item.id)}" widgetType="${escapeAttribute(item.widgetType)}" area="${item.area}" index="${item.index}">`,
      );
      parts.push(`      <html>${cdata(item.html)}</html>`);
      parts.push("    </item>");
    });

    parts.push("  </page>");
  });

  parts.push("</splitScreenModule>");
  return parts.join("\n");
}
