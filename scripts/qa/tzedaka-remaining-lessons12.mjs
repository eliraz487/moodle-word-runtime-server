import assert from 'node:assert/strict';
import {documentFor, textOf, resourceSignature, recordingHelp} from './mishna-cross-unit-format.mjs';
import {buildVerseIndex, consonants, tokens} from './mishna-scripture-review.mjs';

const font = "'Assistant','Segoe UI',Arial,sans-serif";
const recordingSlots = new Map([
  ['1847723', new Set(['slot-204967'])],
  ['1847726', new Set(['slot-204973', 'slot-204978', 'slot-204982'])],
]);

// Public-domain excerpts verified against the cached Tanach with Nikkud corpus.
// Keeping this small index local makes the default transform independent of private files.
const verifiedVerses = [
  ['Deuteronomy', 15, 10, 'נָתוֹן תִּתֵּן לוֹ וְלֹא־יֵרַע לְבָבְךָ בְּתִתְּךָ לוֹ כִּי בִּגְלַל הַדָּבָר הַזֶּה יְבָרֶכְךָ יְהוָה אֱלֹהֶיךָ בְּכָל־מַעֲשֶׂךָ וּבְכֹל מִשְׁלַח יָדֶךָ׃'],
  ['Isaiah', 58, 7, 'הֲלוֹא פָרֹס לָרָעֵב לַחְמֶךָ וַעֲנִיִּים מְרוּדִים תָּבִיא בָיִת כִּי־תִרְאֶה עָרֹם וְכִסִּיתוֹ וּמִבְּשָׂרְךָ לֹא תִתְעַלָּם׃'],
  ['Proverbs', 11, 4, 'לֹא־יוֹעִיל הוֹן בְּיוֹם עֶבְרָה וּצְדָקָה תַּצִּיל מִמָּוֶת׃'],
  ['Proverbs', 21, 21, 'רֹדֵף צְדָקָה וָחָסֶד יִמְצָא חַיִּים צְדָקָה וְכָבוֹד׃'],
];
const corpus = [];
for (const [book, chapter, verse, text] of verifiedVerses) {
  let source = corpus.find(s => s.book === book);
  if (!source) corpus.push(source = {book, he: []});
  while (source.he.length < chapter) source.he.push([]);
  while (source.he[chapter - 1].length < verse) source.he[chapter - 1].push('');
  source.he[chapter - 1][verse - 1] = text;
}
const localIndex = buildVerseIndex(corpus);
const shortQuotes = [
  {ref: 'Deuteronomy 15:10', at: 8, input: 'כי בגלל הדבר הזה יברכך'},
  {ref: 'Isaiah 58:7', at: 0, input: 'הלא פרוס'},
  {ref: 'Proverbs 11:4', at: 5, input: 'וצדקה תציל ממות'},
  {ref: 'Proverbs 21:21', at: 0, input: 'רודף צדקה וחסד ימצא חיים'},
];

function compileQuotes(index) {
  assert.ok(index instanceof Map, 'A verified verse index is required');
  return shortQuotes.flatMap(spec => {
    const keys = tokens(spec.input).map(w => consonants(w.text));
    const variants = new Map();
    for (const candidates of index.values()) for (const {verse} of candidates) {
      if (verse.ref !== spec.ref) continue;
      const words = verse.words.slice(spec.at, spec.at + keys.length);
      if (words.length === keys.length) variants.set(words.map(w => w.text).join(' '), words);
    }
    if (variants.size !== 1) return [];
    const words = [...variants.values()][0];
    const reference = [...localIndex.values()].flat().find(c => c.verse.ref === spec.ref)?.verse;
    if (!reference || words.some((w, i) => consonants(w.text) !== consonants(reference.words[spec.at + i].text))) return [];
    return [{...spec, keys, words}];
  });
}

function textNodes(d, block, exclude = '') {
  const walker = d.createTreeWalker(block, 4), nodes = [];
  let node, offset = 0;
  while ((node = walker.nextNode())) {
    if (node.parentElement.closest(`script,style${exclude ? `,${exclude}` : ''}`)) continue;
    nodes.push({node, start: offset, end: offset + node.data.length});
    offset += node.data.length;
  }
  return nodes;
}

function leafBlocks(d) {
  const blocks = [...d.body.querySelectorAll('p,li,td,th')].filter(e => !e.querySelector('p,li,td,th'));
  return blocks.length ? blocks : [d.body];
}

// Apply text-only edits across inline runs without replacing or dropping their elements.
function replaceRanges(nodes, edits) {
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    for (const entry of nodes) {
      if (entry.end <= edit.start || entry.start >= edit.end) continue;
      const from = Math.max(0, edit.start - entry.start);
      const to = Math.min(entry.end, edit.end) - entry.start;
      const insert = edit.start >= entry.start ? edit.text : '';
      entry.node.data = entry.node.data.slice(0, from) + insert + entry.node.data.slice(to);
    }
  }
}

function boldHeading(d) {
  const titles = [...d.querySelectorAll('.word-toshba-segment-title,.word-toshba-page-title,.word-toshba-section-title')]
    .filter(e => textOf(e.innerHTML) === 'חכמים מסבירים את מצוות צדקה');
  if (titles.length !== 1) return;
  const title = titles[0];
  title.style.fontWeight = '700';
  for (const e of title.querySelectorAll('[style]')) if (e.style.fontWeight) e.style.fontWeight = 'inherit';
}

function storyPanels(d) {
  const stories = d.querySelectorAll('.mishna-rav-pappa-story');
  if (stories.length !== 1) return;
  const story = stories[0];
  const ownPanels = [...story.children].filter(e => e.hasAttribute('data-tzedaka-story-panel'));
  const nodes = [...story.childNodes].flatMap(e => ownPanels.includes(e) ? [...e.childNodes] : [e]);
  const headings = nodes.filter(e => e.nodeType === 1 && e.tagName === 'H3');
  if (headings.length !== 2 || !/^הסיפור בגמרא/u.test(headings[0].textContent.trim()) || headings[1].textContent.trim() !== 'תרגום לעברית') return;
  const start = nodes.indexOf(headings[0]), split = nodes.indexOf(headings[1]);
  if (start >= split || nodes.slice(0, start).some(e => e.textContent.trim())) return;
  story.style.fontFamily = font;
  story.style.fontSize = '1.125rem';
  story.style.lineHeight = '1.85';
  story.style.color = '#2d3436';
  story.style.maxWidth = '100%';
  story.style.background = 'transparent';
  story.style.border = 'none';
  story.style.borderRadius = '0';
  story.style.padding = '0';
  const groups = [nodes.slice(start, split), nodes.slice(split)];
  const panels = groups.map((children, i) => {
    const panel = ownPanels[i] ?? d.createElement('div');
    panel.setAttribute('data-tzedaka-story-panel', i === 0 ? 'aramaic' : 'hebrew');
    panel.setAttribute('dir', 'rtl');
    const accent = i === 0 ? '#556302' : '#B26224';
    panel.style.cssText = `font-family:${font};font-size:1.125rem;line-height:1.85;color:#2d3436;background-color:${i === 0 ? '#f5f6ed' : '#fbf4ee'};border-inline-start:4px solid ${accent};padding:16px;margin:16px 0;box-sizing:border-box;max-width:100%;overflow-wrap:anywhere;`;
    panel.replaceChildren(...children);
    for (const e of panel.querySelectorAll('p,div,span,font,b,strong,em,i,li')) {
      e.style.fontFamily = 'inherit';
      e.style.fontSize = 'inherit';
      e.style.lineHeight = 'inherit';
      if (e.tagName === 'FONT') {
        e.removeAttribute('face');
        e.removeAttribute('size');
      }
    }
    const h = panel.querySelector('h3');
    h.style.cssText = `font-family:${font};font-size:1.5rem;line-height:1.4;font-weight:700;color:${accent};margin:0 0 12px;`;
    return panel;
  });
  story.replaceChildren(...nodes.slice(0, start), ...panels);
}

function vocalizeShortQuotes(d, quotes) {
  const reasons = new Set();
  for (const block of leafBlocks(d)) {
    if (block.closest('.word-toshba-segment-title,.word-toshba-page-title,.word-toshba-section-title')) continue;
    const nodes = textNodes(d, block), plain = nodes.map(e => e.node.data).join('');
    const words = tokens(plain), edits = [];
    for (const spec of quotes) for (let at = 0; at <= words.length - spec.keys.length; at++) {
      if (!spec.keys.every((key, i) => consonants(words[at + i].text) === key)) continue;
      if (!/(?:^|[\s:(])["“״][^"”״]*$/u.test(plain.slice(0, words[at].start))) continue;
      for (let i = 0; i < spec.keys.length; i++) {
        const original = words[at + i], verified = spec.words[i].text.replace(/[^א-ת\p{M}]/gu, '');
        const replacement = original.text.replace(/[א-ת][א-ת\p{M}]*/u, verified);
        // Matres lectionis differ in "פרוס" and "רודף"; never manufacture vowels for them.
        if (consonants(original.text) !== consonants(verified) || original.text.normalize('NFC') === replacement.normalize('NFC')) continue;
        edits.push({start: original.start, end: original.end, text: replacement});
        reasons.add(`verified-short-verse-vocalization:${spec.ref}`);
      }
    }
    replaceRanges(nodes, edits);
  }
  return [...reasons];
}

function correctObservedQuotedSpelling(d, quotes) {
  const spec = quotes.find(q => q.ref === 'Isaiah 58:7');
  if (!spec) return [];
  const replacement = spec.words.map(w => w.text.replace(/[^א-ת\p{M}]/gu, '')).join(' ');
  let changed = false;
  for (const block of leafBlocks(d)) {
    if (block.closest('.word-toshba-segment-title,.word-toshba-page-title,.word-toshba-section-title')) continue;
    const nodes = textNodes(d, block), plain = nodes.map(e => e.node.data).join('');
    // Explicitly authorized orthography correction, not a general spelling normalizer.
    const edits = [...plain.matchAll(/"הלא פרוס…"/gu)].map(m => ({
      start: m.index + 1, end: m.index + m[0].length - 2, text: replacement,
    }));
    replaceRanges(nodes, edits);
    changed ||= edits.length > 0;
  }
  return changed ? ['verified-quoted-orthography-correction:Isaiah 58:7'] : [];
}

function recordingPrompt(d) {
  const reasons = [];
  for (const block of leafBlocks(d)) {
    if (block.closest('.mishna-recording-help')) continue;
    const nodes = textNodes(d, block, '.mishna-recording-help');
    const plain = nodes.map(e => e.node.data).join('');
    if (!/הקליטו/u.test(plain)) continue;
    const edits = [...plain.matchAll(/ו?צרפו\s+את\s+הקובץ\s+כאן|ו?העלו\s+לכאן\s+את\s+קובץ\s+ההקלטה/gu)]
      .map(m => ({start: m.index, end: m.index + m[0].length, text: 'והוסיפו את ההקלטה בתוך עורך התשובה'}));
    if (edits.length) reasons.push('recording-answer-editor-wording');
    replaceRanges(nodes, edits);
  }
  const helps = [...d.querySelectorAll('p,.mishna-recording-help')]
    .filter(e => textOf(e.innerHTML) === recordingHelp && !e.querySelector('a,img,iframe,video,audio,source,link'))
    .filter(e => !e.parentElement.closest('.mishna-recording-help'));
  for (const help of helps.slice(1)) {
    help.remove();
    reasons.push('recording-microphone-help-deduplicated');
  }
  return [...new Set(reasons)];
}

export function createTransform(verseIndex) {
  const quotes = compileQuotes(verseIndex);
  return function transform(html, {cmid, slot, contentId, field} = {}) {
    assert.equal(typeof html, 'string', 'HTML must be a string');
    const module = String(cmid), content = String(contentId);
    const kind = field === 'html_editor[text]'
      ? module === '1847723' && content === '72153' ? 'heading'
        : module === '1847726' && content === '72167' ? 'story'
          : module === '1847726' && content === '72168' ? 'verses' : null
      : field === 'questiontext[text]' && recordingSlots.get(module)?.has(slot) ? 'recording' : null;
    if (!kind) return {html, reasons: []};
    const d = documentFor(html);
    try {
      const before = d.body.innerHTML;
      let reasons, vocalizationBaseline;
      if (kind === 'heading') { boldHeading(d); reasons = ['lesson-1-heading-bold']; }
      else if (kind === 'story') { storyPanels(d); reasons = ['rav-pappa-source-translation-panels']; }
      else if (kind === 'verses') {
        reasons = correctObservedQuotedSpelling(d, quotes);
        vocalizationBaseline = textOf(d.body.innerHTML);
        reasons.push(...vocalizeShortQuotes(d, quotes));
      }
      else reasons = recordingPrompt(d);
      const result = d.body.innerHTML;
      if (result === before) return {html, reasons: []};
      assert.deepEqual(resourceSignature(result), resourceSignature(html), 'All media and links must be preserved');
      if (kind === 'heading' || kind === 'story') assert.equal(textOf(result), textOf(html), 'All source words must be preserved');
      if (kind === 'verses') assert.equal(textOf(result).normalize('NFD').replace(/\p{M}/gu, ''), vocalizationBaseline.normalize('NFD').replace(/\p{M}/gu, ''), 'Apart from the explicit quoted orthography correction, vocalization must preserve consonants and punctuation');
      return {html: result, reasons};
    } finally {
      d.defaultView.close();
    }
  };
}

export const transform = createTransform(localIndex);
