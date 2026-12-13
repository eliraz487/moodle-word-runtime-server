import { JSDOM } from "jsdom";

export function removeImagesFromHtml(html: string): string {
  const dom = new JSDOM(html);
  const document = dom.window.document;

  document.querySelectorAll("img").forEach((image) => {
    image.remove();
  });

  return document.body.innerHTML;
}

export function removeSpecificTagsKeepContent(
  html: string,
  tagsToRemove: string[],
): string {
  const dom = new JSDOM(html);
  const document = dom.window.document;

  tagsToRemove.forEach((tag) => {
    const elements = Array.from(document.querySelectorAll(tag));

    elements.forEach((element) => {
      const parent = element.parentNode;
      if (!parent) {
        return;
      }

      while (element.firstChild) {
        parent.insertBefore(element.firstChild, element);
      }

      parent.removeChild(element);
    });
  });

  return document.body.innerHTML;
}

export function htmlToText(html: string): string {
  if (!html || typeof html !== "string") {
    return "";
  }

  const dom = new JSDOM(`<body>${html}</body>`);
  const { document, Node } = dom.window;

  document.querySelectorAll("script, style").forEach((element) => {
    element.remove();
  });

  const blockBreakTags = new Set([
    "DIV",
    "P",
    "LI",
    "TR",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "SECTION",
    "ARTICLE",
  ]);

  const chunks: string[] = [];

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      chunks.push(node.textContent ?? "");
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) {
      return;
    }

    const element = node as Element;
    if (element.tagName === "BR") {
      chunks.push("\n");
      return;
    }

    for (const child of Array.from(element.childNodes)) {
      walk(child);
    }

    if (blockBreakTags.has(element.tagName)) {
      chunks.push("\n");
    }
  };

  for (const child of Array.from(document.body.childNodes)) {
    walk(child);
  }

  return chunks.join("").replaceAll("\u00A0", " ").replace(/\s+/g, " ").trim();
}
