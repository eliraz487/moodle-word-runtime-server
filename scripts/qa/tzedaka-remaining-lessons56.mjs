import {JSDOM, VirtualConsole} from 'jsdom';

const QUESTION = 'questiontext[text]';
const CONTENT = 'html_editor[text]';
const plain = text => text.replace(/\s+/gu, ' ').trim();
const letters = text => text.normalize('NFD').replace(/[^א-ת]/gu, '');
const documentFor = html => new JSDOM(html, {virtualConsole: new VirtualConsole()});

// Offline excerpt of Tanach with Nikkud, Leviticus 25:17, Public Domain.
// Cached book SHA-256: 62e6ae91aadbead2068bf8cb47395739229e1605d056a15bc00f6dc884c62636.
const verse = ['וְלֹא', 'תוֹנוּ', 'אִישׁ', 'אֶת', 'עֲמִיתוֹ', 'וְיָרֵאתָ', 'מֵאֱלֹהֶיךָ'];
const shortQuoteIndex = [
  {pattern: /(?<![א-ת])(ו?לא)\s+(תונו)\s+(איש)\s+(את)[\s־-]+(עמיתו)(?![א-ת])/dgu,
    words: verse.slice(0, 5)},
  {pattern: /(?<![א-ת])(ויראת)\s+(מא[-־]?ל[הק]יך)(?![א-ת])/dgu,
    words: verse.slice(5)},
];
const scriptureFields = new Map([
  ['190634', [QUESTION]], ['190638', [QUESTION]], ['190639', [QUESTION]],
  ['190642', ['subquestions[0][text]', 'subquestions[3][text]']],
  ['190644', ['subquestions[0][text]']], ['203587', [QUESTION]],
]);

// Verbatim excerpts of September lesson 6 DOCX, word/document.xml, paragraph 216.
// DOCX SHA-256: 4e1b08b81a4301f76fdeda4d3df363f0a823b16ce388d556f78632b5a96e5213.
const cases = [
  'לא ימכור לנכרי בשר נבילה במקום בשר שחוטה',
  'ולא מנעל של מתה במקום מנעל של שחוטה',
  'ולא יסרהב (=יפציר) בחבירו שיאכל אצלו והוא יודע שאינו אוכל',
  'ולא ירבה לו בתקרובת והוא יודע שאינו מקבל',
  'ולא יפתח לו חביות שהוא צריך לפותחן למוכרן כדי לפתותו שבשביל כבודו פתח',
];
const definition = 'לא יהיה אחד בפה ואחד בלב. אלא תוכו כברו, והענין שבלב הוא הדבר שבפה.';
const diagramCaption = 'חמשת המקרים שמביא הרמב"ם באינפוגרפיקה.';
const oldUpload = 'הגישו כאן את הפרומפט, התוצר והרפלקציה. אפשר להקליד תשובה או לצרף קובץ באמצעות העורך. המורה יבדוק את התוצר.';
const upload = 'הגישו כאן את הפרומפט, התוצר והרפלקציה. אפשר להקליד בעורך, להוסיף בו תמונה או קובץ, או לצרף קובץ באזור הקבצים המצורפים. גם בהגשת קובץ יש לכתוב בעורך את הפרומפט והרפלקציה, לפחות חמש מילים. לאחר הצירוף הגישו את המענה. החיווי "הוגש" והניקוד האוטומטי מאשרים את עצם המענה לפי תנאי ההגשה; הם אינם הערכת איכות התוצר או אישור לנכונותו.';

const legacyMatchingCss = '.que.match table.answer{width:100% !important;table-layout:fixed !important;}.que.match table.answer td.text{width:58% !important;min-width:0 !important;overflow-wrap:anywhere !important;word-break:normal !important;}.que.match table.answer td.control{width:42% !important;min-width:0 !important;}.que.match table.answer td.control select{display:block !important;width:100% !important;max-width:100% !important;min-width:0 !important;}';

function boldGlossary(d) {
  const concepts = [...d.querySelectorAll('.word-toshba-concept')];
  if (concepts.length !== 1) return false;
  const concept = concepts[0], labels = ['אונאת ממון', 'אונאת דברים'];
  if (!labels.every(label => plain(concept.textContent).split(`${label} –`).length === 2)) return false;
  const walker = d.createTreeWalker(concept, 4), nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  let changed = false;
  for (const n of nodes) {
    if (n.parentElement.closest('strong,b,script,style')) continue;
    const matches = [...n.data.matchAll(/אונאת (?:ממון|דברים)(?=\s*–)/gu)];
    if (!matches.length) continue;
    const fragment = d.createDocumentFragment(); let start = 0;
    for (const m of matches) {
      fragment.append(n.data.slice(start, m.index));
      const strong = d.createElement('strong'); strong.textContent = m[0]; fragment.append(strong);
      start = m.index + m[0].length;
    }
    fragment.append(n.data.slice(start)); n.replaceWith(fragment); changed = true;
  }
  return changed;
}

function pictureFrame(d) {
  const figures = [...d.querySelectorAll('figure.word-embedded-image')];
  if (figures.length !== 1 || figures[0].querySelectorAll('img').length !== 1) return false;
  const figure = figures[0], img = figure.querySelector('img');
  if (figure.querySelector('figcaption') || plain(figure.textContent)) return false;
  const before = figure.outerHTML;
  figure.classList.add('tzedaka-picture-frame');
  Object.assign(figure.style, {width: '100%', maxWidth: '640px', aspectRatio: '4 / 3',
    margin: '18px auto', padding: '0px', boxSizing: 'border-box', overflow: 'visible'});
  Object.assign(img.style, {display: 'block', width: '100%', height: '100%',
    maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', objectPosition: 'center', margin: '0px'});
  return before !== figure.outerHTML;
}

function matchSpacing(d, slot, field) {
  if (field === QUESTION) {
    // The native answer table is outside questiontext. Remove only this known
    // page-wide patch; spacing belongs to each subquestion, not every .que.
    let changed = false;
    for (const style of d.querySelectorAll('style')) {
      if (style.textContent.replace(/\s/gu, '') === legacyMatchingCss.replace(/\s/gu, '')) {
        style.remove(); changed = true;
      }
    }
    return changed;
  }
  if (!plain(d.body.textContent)) return false;
  if (d.body.children.length === 1 && d.body.firstElementChild.dataset.tzedakaMatch === slot) return false;
  const block = d.createElement('div'); block.dataset.tzedakaMatch = slot; block.dir = 'rtl';
  block.style.cssText = 'padding:12px 0;line-height:1.8;overflow-wrap:anywhere;box-sizing:border-box;';
  block.append(...d.body.childNodes); d.body.append(block); return true;
}

function pointWord(original, cached) {
  if (letters(original) !== letters(cached)) return original;
  const clusters = cached.normalize('NFD').match(/[א-ת]\p{M}*/gu);
  let at = 0;
  return original.replace(/[א-ת]\p{M}*/gu, () => clusters[at++].normalize('NFC'));
}

function vocalize(d) {
  let changed = false;
  let blocks = [...d.body.querySelectorAll('p,li,td,th')].filter(e => !e.querySelector('p,li,td,th'));
  if (!blocks.length) blocks = [d.body];
  for (const block of blocks) {
    if (block.closest('script,style,code,pre,[hidden],[aria-hidden="true"]')) continue;
    const walker = d.createTreeWalker(block, 4), nodes = []; let length = 0;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.parentElement.closest('script,style,code,pre,[hidden],[aria-hidden="true"]')) continue;
      nodes.push({node, start: length, end: length + node.data.length}); length += node.data.length;
    }
    const original = nodes.map(n => n.node.data).join(''), offsets = [], bare = [];
    for (let i = 0; i < original.length; i++) if (!/\p{M}/u.test(original[i])) {
      offsets.push(i); bare.push(original[i]);
    }
    const text = bare.join(''), gaps = [...original.matchAll(/\[[^\]]*\]/gu)], replacements = [];
    for (const {pattern, words} of shortQuoteIndex) {
      for (const match of text.matchAll(new RegExp(pattern))) {
        const before = text.slice(0, match.index);
        if (!block.closest('blockquote') && !/(?:^|[\s:(])["'“״][^"'”״]*$/u.test(before)) continue;
        for (let i = 1; i < match.indices.length; i++) {
          const [from, to] = match.indices[i], start = offsets[from]; let end = offsets[to - 1] + 1;
          while (end < original.length && /\p{M}/u.test(original[end])) end++;
          if (gaps.some(g => start < g.index + g[0].length && end > g.index)) continue;
          const node = nodes.find(n => start >= n.start && end <= n.end);
          if (!node) continue;
          const word = original.slice(start, end);
          const cached = i === 1 && words === shortQuoteIndex[0].words && letters(word) === 'לא'
            ? words[0].slice(2) : words[i - 1];
          const replacement = pointWord(word, cached);
          if (replacement !== word) replacements.push({start, end, replacement});
        }
      }
    }
    for (const {node, start, end} of nodes) {
      const edits = replacements.filter(r => r.start >= start && r.end <= end).sort((a, b) => b.start - a.start);
      for (const r of edits) node.data = node.data.slice(0, r.start - start) + r.replacement + node.data.slice(r.end - start);
      changed ||= edits.length > 0;
    }
  }
  return changed;
}

function moveMarker(html) {
  const dom = new JSDOM(html, {includeNodeLocations: true, virtualConsole: new VirtualConsole()});
  try {
    const d = dom.window.document, sources = d.querySelectorAll('.word-moemarker-source .word-toshba-wordselect-text');
    const instructions = d.querySelectorAll('.word-moemarker-instruction');
    if (sources.length !== 1 || instructions.length !== 1) return html;
    const source = sources[0], instruction = instructions[0], lines = [
      "סמן בכחול את 'האומרים' במשנה", 'סמן בירוק את המקרה בו קיימת מחלוקת.',
    ];
    const paragraphs = [...source.children].slice(0, 2);
    if (paragraphs.length !== 2 || !paragraphs.every((p, i) => p.tagName === 'P' && plain(p.textContent) === lines[i])) return html;
    if (lines.some(line => plain(instruction.textContent).includes(line))) return html;
    const locations = paragraphs.map(p => dom.nodeLocation(p)), at = dom.nodeLocation(instruction)?.endTag?.startOffset;
    if (at === undefined || locations.some(l => !l)) return html;
    // Source locations keep all remaining source bytes and embedded colour data intact.
    const patches = locations.map(l => ({start: l.startOffset, end: l.endOffset, text: ''}));
    patches.push({start: at, end: at, text: locations.map(l => html.slice(l.startOffset, l.endOffset)).join('\n')});
    for (const p of patches.sort((a, b) => b.start - a.start)) html = html.slice(0, p.start) + p.text + html.slice(p.end);
    return html;
  } finally { dom.window.close(); }
}

function removeDuplicateConcept(d) {
  const concepts = [...d.querySelectorAll('.word-toshba-concept')];
  if (concepts.length !== 1) return false;
  const concept = concepts[0], label = plain(concept.textContent).replace(/^💡\s*יש לי מושג:\s*/u, '');
  if (!/^1\.\s*תוכו כברו\.\s*2\.\s*אחד בפה ואחד בלב\.$/u.test(label)) return false;
  const copy = d.body.cloneNode(true);
  copy.querySelectorAll('.word-toshba-concept,script,style,[hidden],[aria-hidden="true"]').forEach(e => e.remove());
  if (!plain(copy.textContent).includes(definition)) return false;
  concept.remove(); return true;
}

function replaceDiagram(d) {
  if (d.querySelector('[data-tzedaka-rambam-cases]')) return false;
  const captions = [...d.querySelectorAll('p')].filter(p => plain(p.textContent) === diagramCaption);
  if (captions.length !== 1) return false;
  const caption = captions[0], figure = caption.nextElementSibling;
  if (!figure?.matches('figure.word-embedded-content-image') || figure.querySelectorAll('img').length !== 1 || plain(figure.textContent)) return false;
  const copy = d.body.cloneNode(true);
  copy.querySelectorAll('script,style,[hidden],[aria-hidden="true"]').forEach(e => e.remove());
  if (!cases.every(c => plain(copy.textContent).includes(c))) return false;
  const list = d.createElement('ol'); list.dataset.tzedakaRambamCases = '1'; list.dir = 'rtl';
  list.style.cssText = 'margin:16px 0;padding-inline-start:2rem;line-height:1.8;';
  for (const quote of cases) {
    const item = d.createElement('li'); item.textContent = quote;
    item.style.cssText = 'padding:12px 0;overflow-wrap:anywhere;'; list.append(item);
  }
  caption.textContent = 'חמשת המקרים שמביא הרמב"ם:'; figure.replaceWith(list); return true;
}

/** Pure, offline HTML-only edits. Unknown IDs, fields and layouts are left alone. */
export function transform(html, {cmid, slot, contentId, field} = {}) {
  const original = html, reasons = [];
  cmid = String(cmid ?? ''); slot = String(slot ?? '').replace(/^slot-/u, ''); contentId = String(contentId ?? '');
  if (typeof html !== 'string' || (slot && contentId)) return {html, reasons};
  const content = !slot && field === CONTENT;
  const question = !contentId && field === QUESTION;
  const glossary = cmid === '1847741' && content && contentId === '72217';
  const picture = cmid === '1847741' && question && ['205007', '205009'].includes(slot);
  const scripture = cmid === '1847741' && ((content && ['72220', '72221'].includes(contentId)) ||
    (!contentId && scriptureFields.get(slot)?.includes(field)));
  const spacing = !contentId && ((cmid === '1847741' && slot === '190644' && /^subquestions\[[0-2]\]\[text\]$/u.test(field)) ||
    (cmid === '1847745' && slot === '190672' && (question || /^subquestions\[[0-4]\]\[text\]$/u.test(field))));
  const rambam = cmid === '1847745' && content && contentId === '72236';
  const ai = cmid === '1847745' && question && slot === '205025';
  if (cmid === '1847745' && question && slot === '190655') {
    html = moveMarker(html);
    return {html, reasons: html === original ? [] : ['marker-instructions-outside-source']};
  }
  if (!glossary && !picture && !scripture && !spacing && !rambam && !ai) return {html, reasons};
  const dom = documentFor(html), d = dom.window.document;
  try {
    if (glossary && boldGlossary(d)) reasons.push('bold-two-glossary-labels');
    if (picture && pictureFrame(d)) reasons.push('uniform-responsive-contain-frame');
    if (spacing && matchSpacing(d, slot, field)) reasons.push('local-match-spacing');
    if (scripture && vocalize(d)) reasons.push('cached-short-quote-vocalization');
    if (rambam) {
      if (removeDuplicateConcept(d)) reasons.push('remove-redundant-concept-keep-definition');
      if (replaceDiagram(d)) reasons.push('verified-rambam-cases-replace-corrupt-diagram');
    }
    if (ai) {
      const paragraphs = [...d.querySelectorAll('p')].filter(p => plain(p.textContent) === oldUpload);
      if (paragraphs.length === 1) { paragraphs[0].textContent = upload; reasons.push('upload-and-acknowledgement-instructions'); }
    }
    return {html: reasons.length ? d.body.innerHTML : original, reasons};
  } finally { dom.window.close(); }
}
