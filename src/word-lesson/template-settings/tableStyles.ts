import { JSDOM } from "jsdom";
import type { TemplateSettings } from "./types";

export function applyTemplateTableStyles(html: string, settings: TemplateSettings): string {
  const styles = settings.tableStyles;
  if (!styles || !/<table\b/iu.test(html)) return html;
  const dom = new JSDOM(`<body>${html}</body>`);
  for (const table of dom.window.document.querySelectorAll("table")) {
    table.setAttribute("dir", "rtl");
    table.setAttribute("style", styles.table);
    for (const [index, row] of Array.from(table.rows).entries()) {
      for (const cell of Array.from(row.cells)) {
        const header = cell.tagName === "TH" || index === 0 && table.rows.length > 1 && !table.hasAttribute("data-word-table-no-header");
        cell.setAttribute("style", header ? styles.header : index % 2 === 0 ? styles.alternateCell : styles.cell);
      }
    }
  }
  const result = dom.window.document.body.innerHTML;
  dom.window.close();
  return result;
}
