import { JSDOM } from "jsdom";

export function choiceAllowsMultiple(promptHtml: string): boolean {
  const dom = new JSDOM(promptHtml);
  const text = (dom.window.document.body.textContent ?? "").replace(/\s+/gu, " ");
  dom.window.close();
  if (/(?:אין|לא)\s+(?:אפשרות\s+)?(?:לבחור|לסמן)\s+יותר/u.test(text)) return false;
  return /(?:אפשר|ניתן|תוכלו|מותר)\s+(?:לבחור|לסמן)\s+יותר\s+מ(?:אחד|אחת|תשובה\s+אחת)/u.test(text)
    || /(?:בחרו|סמנו)\s+את\s+כל\s+(?:האפשרויות|התשובות)/u.test(text);
}
