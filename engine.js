// GrandEye alert engine. Plain functions, no page access.
// Two optional helpers are passed in: `rec` (number recognizer) and `nli` (sentence-pair contradiction scorer).
// Without them the engine still works, using a built-in number reader and skipping the pair check.

const CAT = { canon_contradiction: 'continuity', internal_contradiction: 'continuity', character_deviation: 'deviation', timeline_deviation: 'deviation', worldbuilding_deviation: 'deviation', new_canon_proposal: 'deviation', unresolved_ambiguity: 'continuity', adaptation_difference: 'deviation' };
const RESOLUTION = {
  canon_contradiction: 'Confirm whether this is an intentional change to the source or an unintended continuity error.',
  internal_contradiction: 'Decide which version is correct and make the draft agree with itself, or explain why both stand.',
  character_deviation: 'Confirm whether this is an intentional adaptation, a change in character design, or a continuity error.',
  timeline_deviation: 'Check the dates or durations against the source timeline and align them, or mark the change as intentional.',
  worldbuilding_deviation: 'Confirm whether the rule or fact was meant to change in this adaptation.',
  new_canon_proposal: 'If this is a new addition, mark it intentional so it can be proposed for canon.'
};

/* ---------- text -> sentences ---------- */
const HEADING = /^(#{1,4}\s*)?(chapter|act|scene|epilogue|prologue|part)\b|^(INT|EXT)\./i;
const SPEAKER = /^[A-Z][A-Z .'-]{1,30}$/;
export function sentences(text, doc = '') {
  const out = []; let heading = '', started = false;
  for (const raw of String(text).split(/\n+/)) {
    const line = raw.replace(/^#+\s*/, '').trim();
    if (!line) continue;
    if (HEADING.test(raw.trim()) || HEADING.test(line)) heading = line.slice(0, 60);
    if (!started) { if (/[.!?]["\u201D']?$/.test(line) || line.split(/\s+/).length >= 10) started = true; else continue; } // skip the title block
    if (SPEAKER.test(line) || /^\(.*\)$/.test(line) || /^(CUT TO|FADE|---)/i.test(line)) continue;
    for (const s of line.match(/[^.!?]+[.!?]+["\u201D')\]]*|[^.!?]+$/g) || []) {
      const t = s.trim();
      if (t.split(/\s+/).length >= 3) out.push({ text: t, where: heading || 'opening', doc, i: out.length });
    }
  }
  return out;
}

/* ---------- numbers ---------- */
const UNITS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const NW = [...Object.keys(UNITS), 'hundred', 'thousand'].join('|');
const NUM_RE = new RegExp(`\\b(?:${NW})(?:(?:[\\s-]+and)?[\\s-]+(?:${NW}))*\\b|\\b\\d[\\d,]*\\b`, 'gi');
export function wordsToNumber(str) {
  if (/^\d/.test(str)) return Number(str.replace(/,/g, ''));
  let total = 0, cur = 0;
  for (const w of str.toLowerCase().split(/[\s-]+/)) {
    if (w === 'and') continue;
    if (w === 'hundred') cur = (cur || 1) * 100;
    else if (w === 'thousand') { total += (cur || 1) * 1000; cur = 0; }
    else cur += UNITS[w] ?? 0;
  }
  return total + cur;
}
function builtinNumbers(text) {
  const out = []; let m; NUM_RE.lastIndex = 0;
  while ((m = NUM_RE.exec(text))) out.push({ value: wordsToNumber(m[0]), start: m.index, end: m.index + m[0].length });
  return out;
}
export function numbersIn(text, rec) {
  if (rec) {
    try {
      const r = rec.recognizeNumber(text).filter(x => x.resolution && isFinite(Number(x.resolution.value)));
      return r.map(x => ({ value: Number(x.resolution.value), start: x.start, end: x.start + x.text.length }));
    } catch { /* fall back to the built-in reader */ }
  }
  return builtinNumbers(text);
}

/* ---------- who a sentence is about ---------- */
const PERSON = /\b(girl|boy|child|woman|man|lad|youth|maiden|teen|infant|baby)\b/i;
const NOT_NAMES = new Set('int ext cut fade day night morning evening later continuous dawn afternoon sunset the this that then there when while inside outside across above beneath behind beside from with without into over under once before after maybe perhaps chapter scene act epilogue'.split(' '));
function subjectOf(text) {
  const names = [...text.matchAll(/(?<!^)(?<![.!?]\s)\b([A-Z][a-z]{2,})\b|\b([A-Z]{3,})\b/g)].map(m => (m[1] || m[2]).toLowerCase()).filter(n => !NOT_NAMES.has(n));
  if (names[0]) return names[0];
  const p = text.match(PERSON); return p ? p[1].toLowerCase() : null;
}

/* ---------- number facts: age, years ago, years spanned ---------- */
export function factsFrom(sents, rec) {
  const facts = []; let last = null, lastAt = -9;
  for (const s of sents) {
    const subj = subjectOf(s.text);
    if (subj) { last = subj; lastAt = s.i; }
    const who = subj || (s.i - lastAt <= 2 ? last : null);
    for (const n of numbersIn(s.text, rec)) {
      const before = s.text.slice(0, n.start).toLowerCase(), after = s.text.slice(n.end).toLowerCase();
      let kind = null, value = n.value;
      const yearsAfter = /^[\s-]*(years?|centuries|century)\b/.exec(after);
      if (yearsAfter && /centur/.test(yearsAfter[1])) value *= 100;
      if (/^[\s-]*(years?|centuries)\s+(ago|earlier|before|prior)\b/.test(after)) kind = 'ago';
      else if (/^[\s-]*years?[\s-]*(old|of age)\b/.test(after) || /\b(older|younger|aged?)\s+(than\s+)?$/.test(before)) kind = 'age';
      else if (yearsAfter && /\b(for|over|nearly|almost|about|than)\s+$/.test(before)) kind = 'span';
      else if (!yearsAfter && PERSON.test(s.text) && /\b(perhaps|about|around|roughly|approximately|nearly|barely|maybe)\s+$/.test(before)) kind = 'age';
      if (kind) facts.push({ kind, value, entity: kind === 'ago' ? '' : who, sentence: s });
    }
  }
  return facts;
}

/* ---------- alerts ---------- */
function hash(s) { let h = 5381; for (const c of s) h = ((h << 5) + h + c.charCodeAt(0)) | 0; return (h >>> 0).toString(36); }
function mk({ cls, sev, entity, title, question, canon, fresh, why, conf }) {
  return {
    dedupe_key: 'e:' + hash(cls + '|' + (canon ? canon.text : '') + '|' + fresh.text),
    source: 'engine', category: CAT[cls], classification: cls, severity: sev, entity: entity || null,
    title, question, explanation: why, confidence: Math.round(conf * 100) / 100, suggested_resolution: RESOLUTION[cls],
    canon_statement: canon ? canon.text : null, canon_ref: canon ? { doc: canon.doc, location: canon.where, quote: canon.text } : null,
    new_statement: fresh.text, new_ref: { location: fresh.where, quote: fresh.text }, evidence: fresh.text
  };
}
const label = f => (f.entity ? f.entity.charAt(0).toUpperCase() + f.entity.slice(1) : 'The story');

export function numericAlerts(canon, draft) {
  const out = [];
  const seen = new Set();
  for (const d of draft) {
    if (d.kind === 'span') continue;
    const pool = canon.filter(c => c.kind === d.kind && (d.kind === 'ago' || (c.entity && c.entity === d.entity)));
    if (!pool.length || pool.some(c => c.value === d.value)) continue;
    const key = d.kind + d.entity + d.value; if (seen.has(key)) continue; seen.add(key);
    const c = pool[0];
    out.push(d.kind === 'age'
      ? mk({ cls: 'character_deviation', sev: 'medium', entity: d.entity, title: `${label(d)}\u2019s age changes`, question: `The source puts ${d.entity} at about ${c.value}; this draft says ${d.value}. Is that an intentional change?`, canon: { ...c.sentence }, fresh: d.sentence, why: `Established age ${c.value}, new age ${d.value}.`, conf: 0.9 })
      : mk({ cls: 'timeline_deviation', sev: 'high', entity: '', title: `A date changes: ${c.value} vs ${d.value} years ago`, question: `The source says ${c.value} years; here it says ${d.value}. Which is right?`, canon: { ...c.sentence }, fresh: d.sentence, why: `Established ${c.value} years, new ${d.value} years.`, conf: 0.9 }));
  }
  // the draft against itself
  for (const kind of ['age', 'ago']) {
    const groups = {};
    for (const d of draft.filter(f => f.kind === kind)) (groups[d.entity || ''] ||= []).push(d);
    for (const g of Object.values(groups)) {
      const first = g[0], other = g.find(x => x.value !== first.value);
      if (!other) continue;
      out.push(mk({ cls: 'internal_contradiction', sev: kind === 'ago' ? 'high' : 'medium', entity: first.entity, title: kind === 'ago' ? `The draft gives two dates: ${first.value} and ${other.value} years ago` : `${label(first)} has two ages in this draft`, question: `Earlier it says ${first.value}; later it says ${other.value}. Which is meant?`, canon: first.sentence, fresh: other.sentence, why: `The draft states ${first.value} and ${other.value} for the same thing.`, conf: 0.85 }));
    }
  }
  return out;
}

/* ---------- pairing sentences for the contradiction scorer ---------- */
const FILLER = new Set('that with have from this they them were been will would could their there which what when your into than then also only over some more most such very just like said says about after before while where being because still even'.split(' '));
const words = t => new Set((t.toLowerCase().match(/[a-z]{4,}/g) || []).filter(w => !FILLER.has(w)));
export function pairUp(aSents, bSents, { same = false, max = 100, perSentence = 3 } = {}) {
  // Rarer shared words count for more, so one shared specific word ("bell") can be enough to pair two sentences.
  const aw = aSents.map(s => words(s.text)), bws = bSents.map(s => words(s.text)), df = {};
  for (const w of [...aw, ...(same ? [] : bws)]) for (const x of w) df[x] = (df[x] || 0) + 1;
  const pairs = [];
  bSents.forEach((b, j) => {
    const mine = [];
    aw.forEach((w, i) => {
      if (same && (aSents[i].i >= b.i || b.i - aSents[i].i < 3)) return;
      let score = 0; for (const x of bws[j]) if (w.has(x)) score += 1 / (df[x] || 1);
      if (score > 0.15) mine.push({ a: aSents[i], b, score });
    });
    pairs.push(...mine.sort((x, y) => y.score - x.score).slice(0, perSentence));
  });
  return pairs.sort((x, y) => y.score - x.score).slice(0, max);
}
const RULEY = /\b(never|always|must|rule|law|forbidden|promise|bargain)\b/i;
const HEADY = /^(act|chapter|scene|epilogue|prologue|int|ext)\b/i;

export async function runEngine({ codexText, draftText, codexName = 'codex', rec = null, nli = null, onStatus = () => {}, maxPairs = 100, threshold = 0.97 }) {
  const canonS = sentences(codexText, codexName), draftS = sentences(draftText, 'draft');
  const alerts = numericAlerts(factsFrom(canonS, rec), factsFrom(draftS, rec));
  if (nli) {
    const jobs = [
      ...pairUp(canonS, draftS, { max: maxPairs }).map(p => ({ ...p, internal: false })),
      ...pairUp(draftS, draftS, { same: true, max: Math.floor(maxPairs / 2) }).map(p => ({ ...p, internal: true }))
    ];
    let n = 0;
    for (const j of jobs) {
      if (j.a.text.split(/\s+/).length < 5 || j.b.text.split(/\s+/).length < 5 || HEADY.test(j.a.text) || HEADY.test(j.b.text)) continue;
      onStatus(`Checking sentence pairs ${++n} of ${jobs.length}\u2026`);
      let r; try { r = await nli(j.a.text, j.b.text); } catch { continue; }
      const p = r.contradiction ?? 0;
      if (p < threshold || p < (r.entailment ?? 0)) continue;
      const rule = RULEY.test(j.a.text + ' ' + j.b.text);
      const cls = j.internal ? 'internal_contradiction' : rule ? 'worldbuilding_deviation' : 'canon_contradiction';
      alerts.push(mk({ cls, sev: p >= 0.95 ? 'high' : 'medium', entity: subjectOf(j.b.text), title: j.internal ? 'Two passages in the draft disagree' : 'This passage may conflict with the source', question: j.internal ? 'These two passages seem to disagree. Which one is meant?' : 'The source says something different here. Is the change intentional?', canon: j.a, fresh: j.b, why: `The sentences look contradictory (score ${Math.round(p * 100)}%).`, conf: p }));
    }
  }
  const seen = new Set();
  return alerts.filter(a => !seen.has(a.dedupe_key) && seen.add(a.dedupe_key));
}

/* ---------- scoring against an answer key (used by the admin test page) ---------- */
const toks = t => words(String(t || ''));
const overlap = (A, B) => { if (!A.size || !B.size) return 0; let s = 0; for (const x of A) if (B.has(x)) s++; return s / Math.min(A.size, B.size); };
const CLASSES = Object.keys(CAT);
// A finding counts as found only when the alert's classification fits AND its quoted passages match the key's passages.
export function scoreAgainstKey(alerts, key) {
  const allowed = f => [f.classification, ...CLASSES.filter(c => String(f.acceptable_alternate || '').includes(c))];
  const hit = f => alerts.find(a => {
    if (!allowed(f).includes(a.classification)) return false;
    const canonT = toks(a.canon_statement), newT = toks(a.new_statement);
    if (f.canon) return overlap(toks(f.canon), canonT) >= 0.4 && overlap(toks(f.new), newT) >= 0.4;
    return [f.new_a, f.new_b].filter(Boolean).every(side => Math.max(overlap(toks(side), canonT), overlap(toks(side), newT)) >= 0.4)
      && (f.new_a && f.new_b ? true : overlap(toks(f.new), newT) >= 0.4);
  });
  const required = (key.required || []).map(f => ({ id: f.id, entity: f.entity, classification: f.classification, found: hit(f) || null }));
  const optional = (key.optional || []).map(f => ({ id: f.id, entity: f.entity, found: alerts.find(a => toks(f.entity).size && overlap(toks(f.entity), toks([a.entity, a.title, a.new_statement].join(' '))) >= 1) || null }));
  const bad = (key.must_not_alert || []).map(m => ({ rule: m, alert: alerts.find(a => toks(m).size >= 3 && overlap(toks(m), toks(a.new_statement)) >= 0.8) || null })).filter(x => x.alert);
  return { required, optional, bad, found: required.filter(r => r.found).length, total: required.length };
}
