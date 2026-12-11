import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import { runEngine, scoreAgainstKey, sentences } from './engine.js';
import { loadRecognizers, loadNli } from './engine-deps.js';
const PAIR_CHECK = false; // the sentence-pair check stays off for writers until it passes the model check on the admin Engine test page
const CLS = { canon_contradiction: 'Canon contradiction', internal_contradiction: 'Internal contradiction', character_deviation: 'Character deviation', timeline_deviation: 'Timeline deviation', worldbuilding_deviation: 'Worldbuilding deviation', new_canon_proposal: 'New canon proposal', unresolved_ambiguity: 'Unresolved', adaptation_difference: 'Adaptation difference' };

/* ---------- helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const words = t => (t.trim().match(/\S+/g) || []).length;
const when = d => new Date(d).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
const rid = () => 'c' + Math.random().toString(36).slice(2, 9);
const app = $('#app');
const show = h => { app.innerHTML = h; };
const q = async p => { const { data, error } = await p; if (error) throw error; return data; };

const STYLES = { novel: ['chapter', 'body'], screenplay: ['scene', 'action', 'character', 'dialogue'], stage: ['act', 'scene', 'character', 'dialogue', 'direction'] };
const UNIT = { novel: 'chapter', screenplay: 'scene', stage: 'act' };
const FMT = { novel: 'Novel', screenplay: 'Screenplay', stage: 'Stage play' };
const ALL = [...new Set(Object.values(STYLES).flat())];
const BLANK = '<p data-s="chapter" data-cid="c1">Chapter 1</p><p data-s="body"><br></p>';

/* ---------- Tiptap editor (default; falls back to the standard editor if it cannot load) ---------- */
let NEW_EDITOR = new URLSearchParams(location.search).get('editor') !== 'classic'; // Tiptap is the default; ?editor=classic opens the standard editor
let TT = null;
const hasEditor = () => (NEW_EDITOR ? !!(TT && !TT.isDestroyed) : !!$('#page'));
const curHtml = () => (NEW_EDITOR ? TT.getHTML() : $('#page').innerHTML);
const blocks = () => (TT ? [...TT.view.dom.children] : [...($('#page')?.children || [])]);
// After Enter on a heading-type block, start the natural next block (for example chapter heading, then body text).
const NEXT = { novel: { chapter: 'body' }, screenplay: { scene: 'action', character: 'dialogue' }, stage: { act: 'scene', scene: 'direction', character: 'dialogue' } };
const TT_VERSION = '2.11.7';
async function loadTiptap() {
  const u = p => `https://esm.sh/@tiptap/${p}@${TT_VERSION}`;
  const [core, kit, para] = await Promise.all([import(u('core')), import(u('starter-kit')), import(u('extension-paragraph'))]);
  return { Editor: core.Editor, StarterKit: kit.default, Paragraph: para.default };
}
async function mountEditor() {
  drawChap();
  if (!NEW_EDITOR) { document.execCommand('defaultParagraphSeparator', false, 'p'); setStatus(W.msId ? 'Loaded your latest save' : 'Not saved yet'); return; }
  setStatus('Loading the new editor\u2026');
  try {
    const { Editor, StarterKit, Paragraph } = await loadTiptap();
    if (W?.tab !== 'editor' || !$('#page') || TT) return;
    // One paragraph node carrying the same two attributes the standard editor saves: style (data-s) and chapter id (data-cid).
    const Block = Paragraph.extend({
      addAttributes() {
        return {
          s: { default: 'body', parseHTML: el => el.dataset.s || 'body', renderHTML: a => ({ 'data-s': a.s }) },
          cid: { default: null, keepOnSplit: false, parseHTML: el => el.dataset.cid || null, renderHTML: a => (a.cid ? { 'data-cid': a.cid } : {}) }
        };
      },
      addKeyboardShortcuts() {
        return {
          Enter: ({ editor }) => {
            const next = NEXT[W.fmt]?.[editor.getAttributes('paragraph').s];
            return next ? editor.chain().splitBlock().updateAttributes('paragraph', { s: next }).run() : false;
          }
        };
      }
    });
    TT = new Editor({
      element: $('#page'),
      extensions: [StarterKit.configure({ paragraph: false, heading: false, blockquote: false, bulletList: false, orderedList: false, listItem: false, codeBlock: false, code: false, horizontalRule: false, strike: false }), Block],
      content: W.html,
      editorProps: { attributes: { 'aria-label': 'Manuscript', spellcheck: 'true' } },
      onUpdate: onTT
    });
    setStatus(W.msId ? 'Loaded your latest save' : 'Not saved yet');
    drawChap();
  } catch (e) { NEW_EDITOR = false; if (W) { renderWriter(); setStatus('The new editor couldn\u2019t load, so the standard editor is in use.', true); } }
}
function onTT() {
  const seen = new Set(), fix = [];
  TT.state.doc.forEach((n, pos) => {
    if (n.attrs.s !== UNIT[W.fmt]) return;
    if (!n.attrs.cid || seen.has(n.attrs.cid)) fix.push([pos, n.attrs]); else seen.add(n.attrs.cid);
  });
  if (fix.length) {
    TT.commands.command(({ tr }) => { fix.forEach(([pos, at]) => tr.setNodeMarkup(pos, undefined, { ...at, cid: rid() })); return true; });
    return; // that change triggers another update, which carries on from here
  }
  W.html = TT.getHTML(); drawChap(); later();
}

// Manuscript HTML is user content: rebuild it from a small whitelist before it is ever shown or edited.
function clean(html, fmt = 'novel') {
  const t = document.createElement('template'); t.innerHTML = String(html || '');
  const walk = n => {
    let o = '';
    n.childNodes.forEach(c => {
      if (c.nodeType === 3) { o += esc(c.nodeValue); return; }
      if (c.nodeType !== 1) return;
      const g = c.tagName.toLowerCase(), inner = walk(c);
      if (g === 'p' || g === 'div') {
        const s = ALL.includes(c.dataset.s) ? c.dataset.s : (STYLES[fmt].includes('body') ? 'body' : 'action');
        const id = /^c[a-z0-9]{1,12}$/.test(c.dataset.cid || '') ? ` data-cid="${c.dataset.cid}"` : '';
        o += `<p data-s="${s}"${id}>${inner || '<br>'}</p>`;
      } else if (['b', 'i', 'u', 'strong', 'em'].includes(g)) o += `<${g}>${inner}</${g}>`;
      else if (g === 'br') o += '<br>';
      else o += inner;
    });
    return o;
  };
  return walk(t.content);
}

if (!SUPABASE_URL.startsWith('https://') || SUPABASE_KEY.startsWith('PASTE')) {
  show('<main class="gate"><h2>GrandEye needs setup</h2><p class="muted">Add your Supabase project URL and publishable key to config.js, then reload.</p></main>');
  throw new Error('config.js not set');
}
const sb = createClient(SUPABASE_URL, SUPABASE_KEY);

/* ---------- quiet check (runs on every save) ---------- */
const STOP = new Set('The A An He She They It We I You In On At By But And As When While If Then There This That His Her Their Its Our Your My Me Him Them Us So Or Not No Yes What Who Why How Where Which After Before Because Chapter Scene Act Int Ext Day Night Morning Evening One Two Three Mr Mrs Ms Dr Oh Well Now Just Still Even Only Maybe Perhaps From With Without For To Of Into Over Under Once Every Each All Some Any Many Most More Much Such Both Either Neither Though Although Since Until Unless Whether Also Yet Too Very Here Thus'.split(' '));
function quickFlags(text, codex) {
  const cx = codex.toLowerCase(), found = {}, re = /\b[A-Z][a-z]{2,}(?:\s[A-Z][a-z]{2,})*\b/g; let m;
  while ((m = re.exec(text))) {
    const w = m[0].split(' '), pre = text.slice(Math.max(0, m.index - 3), m.index);
    const mid = m.index > 0 && !/[.!?\n\u201C"]\s*$/.test(pre);
    while (w.length && STOP.has(w[0])) w.shift();
    while (w.length && STOP.has(w[w.length - 1])) w.pop();
    const k = w.join(' ');
    if (k.length < 3 || cx.includes(k.toLowerCase())) continue;
    const e = found[k] || (found[k] = { mid: 0, all: 0, at: m.index }); e.all++; if (mid) e.mid++;
  }
  return Object.entries(found).filter(([, e]) => e.mid >= 1 || e.all >= 3).slice(0, 3).map(([k, e]) => ({
    dedupe_key: 'q-' + k.toLowerCase(), category: 'deviation', source: 'auto',
    title: 'New in this draft: ' + k,
    question: `\u201C${k}\u201D isn\u2019t in the source codex yet. Is this a new addition you\u2019d like to propose?`,
    evidence: text.slice(Math.max(0, e.at - 40), e.at + 60).replace(/\s+/g, ' ').trim()
  }));
}

/* ---------- events ---------- */
const actions = {}, forms = {};
document.addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b) actions[b.dataset.act]?.(b); });
document.addEventListener('submit', e => { const f = e.target.closest('[data-form]'); if (f) { e.preventDefault(); forms[f.dataset.form]?.(new FormData(f), f); } });
document.addEventListener('mousedown', e => { if (e.target.closest('[data-keep]')) e.preventDefault(); });
document.addEventListener('input', e => {
  if (e.target.id === 'page') onEdit();
  else if (e.target.dataset.sum !== undefined && W) { W.sums[e.target.dataset.sum] = e.target.value; later(); }
  else if (e.target.id === 'wsearch' && A) { A.q = e.target.value; $('#wlist').innerHTML = writerRows(); }
});
document.addEventListener('change', e => {
  if (e.target.id === 'fmt' && W) { W.fmt = e.target.value; if (hasEditor()) W.html = clean(curHtml(), W.fmt); renderWriter(); later(); }
});

/* =====================================================================
   WRITER
   ===================================================================== */
let W = null, timer = null;

async function writerStart() {
  const { data: { session } } = await sb.auth.getSession();
  if (session?.user?.is_anonymous) {
    try { const rows = await q(sb.from('writers').select('id,name,role,project_id').limit(1)); if (rows[0]) return openWriter(rows[0]); } catch { /* fall through to the key screen */ }
  }
  writerGate();
}

function writerGate(msg = '') {
  show(`<main class="gate"><h1>GrandEye</h1><p class="muted">Enter the access key from GGP. It opens one project only.</p>
  <form data-form="redeem"><label for="key">Access key</label><input id="key" name="key" autocomplete="off" autocapitalize="characters" required><button class="btn primary">Open project</button></form>
  <p class="err" role="alert">${esc(msg)}</p></main>`);
}

forms.redeem = async fd => {
  const key = String(fd.get('key')).trim();
  try {
    const { data: { session } } = await sb.auth.getSession();
    if (!session?.user?.is_anonymous) {
      const { error } = await sb.auth.signInAnonymously();
      if (error) throw new Error(/anonymous/i.test(error.message) ? 'Anonymous sign-ins are switched off in Supabase. Ask the GGP admin to turn them on.' : error.message);
    }
    const { data, error } = await sb.rpc('redeem_key', { p_key: key });
    if (error) throw error;
    if (!data?.length) return writerGate('That key isn\u2019t valid or has been revoked.');
    const r = data[0];
    openWriter({ id: r.writer_id, name: r.writer_name, role: r.writer_role, project_id: r.project_id });
  } catch (e) { writerGate(e.message); }
};

async function openWriter(w) {
  show('<main class="gate"><p class="muted">Loading your project\u2026</p></main>');
  try {
    const [project, codex, ms] = await Promise.all([
      q(sb.from('projects').select('*').eq('id', w.project_id).single()),
      q(sb.from('codex_entries').select('*').eq('project_id', w.project_id).order('created_at')),
      q(sb.from('manuscripts').select('*').eq('writer_id', w.id).maybeSingle())
    ]);
    W = { writer: w, project, codex, tab: 'overview', fmt: ms?.format || 'novel', html: clean(ms?.content, ms?.format || 'novel') || BLANK, sums: ms?.chapter_summaries || {}, msId: ms?.id || null, flags: [], versions: [], ver: 0, lastVer: 0, allF: false };
    if (ms) {
      W.flags = await q(sb.from('flags').select('*').eq('manuscript_id', ms.id).order('created_at'));
      W.versions = await q(sb.from('manuscript_versions').select('version,trigger,saved_at,word_count').eq('writer_id', w.id).order('version', { ascending: false }).limit(8));
      W.ver = W.versions[0]?.version || 0;
    }
    renderWriter();
  } catch (e) { writerGate(e.message); }
}

function renderWriter() {
  if (TT) { TT.destroy(); TT = null; }
  const { writer, project, tab } = W;
  const tabs = [['overview', 'Overview'], ['codex', 'World codex'], ['editor', 'Editor']];
  show(`<header class="top"><div><strong>${esc(project.name)}</strong><div class="muted">${esc(project.project_type)} \u2022 ${esc(project.relationship)} \u2022 ${esc(writer.name)} (${esc(writer.role)})</div></div><button class="btn" data-act="wout">Sign out</button></header>
  <nav class="tabs" role="tablist">${tabs.map(([k, l]) => `<button class="tab" role="tab" aria-selected="${tab === k}" data-act="wtab" data-v="${k}">${l}</button>`).join('')}</nav>
  <main>${tab === 'overview' ? overviewHtml() : tab === 'codex' ? codexHtml() : editorHtml()}</main>`);
  if (tab === 'editor') { drawFinds(); drawVers(); mountEditor(); }
}
actions.wtab = b => { if (W.tab === 'editor' && hasEditor()) { W.html = curHtml(); clearTimeout(timer); saveNow('autosave'); } W.tab = b.dataset.v; renderWriter(); };
actions.wout = async () => { clearTimeout(timer); if (hasEditor()) { W.html = curHtml(); await saveNow('autosave'); } if (TT) { TT.destroy(); TT = null; } await sb.auth.signOut(); W = null; writerGate(); };

const overviewHtml = () => `<div class="panel"><h2>${esc(W.project.name)}</h2><p class="muted">Creative brief and authority notes from GGP</p><p style="white-space:pre-wrap">${esc(W.project.authority) || 'No brief has been added yet.'}</p></div>`;
const codexHtml = () => W.codex.length ? W.codex.map(c => `<div class="panel"><h3 style="margin-top:0">${esc(c.name)} <span class="tag">${esc(c.kind)}</span></h3><p class="muted">${c.word_count} words${c.sections?.length ? ' \u2022 ' + c.sections.length + ' sections' : ''}</p><div class="reader">${esc(c.content)}</div></div>`).join('') : '<div class="panel muted">GGP hasn\u2019t added a codex to this project yet.</div>';

/* editor */
function editorHtml() {
  return `<div class="ed"><section><div class="bar"><select id="fmt" aria-label="Format">${Object.keys(FMT).map(f => `<option value="${f}"${W.fmt === f ? ' selected' : ''}>${FMT[f]}</option>`).join('')}</select>
  <button class="btn sm" data-keep data-act="cmd" data-v="bold"><b>B</b></button><button class="btn sm" data-keep data-act="cmd" data-v="italic"><i>I</i></button><button class="btn sm" data-keep data-act="cmd" data-v="undo">Undo</button><button class="btn sm" data-keep data-act="cmd" data-v="redo">Redo</button>
  <button class="btn primary" data-act="ckpt">Save checkpoint</button>${NEW_EDITOR ? '' : '<span class="tag">Standard editor</span>'}<span class="muted" id="sst"></span></div>
  <div class="qt">${STYLES[W.fmt].map(s => `<button class="btn sm" data-keep data-act="style" data-v="${s}">${s}</button>`).join('')}</div>
  <div id="page" class="page${W.fmt === 'novel' ? '' : ' mono'}"${NEW_EDITOR ? '' : ' contenteditable="true" spellcheck="true" aria-label="Manuscript"'}>${NEW_EDITOR ? '' : W.html}</div></section>
  <aside><div id="chap"></div><div id="finds"></div><div id="vers"></div></aside></div>`;
}
const setStatus = (t, bad) => { const e = $('#sst'); if (e) { e.textContent = t; e.className = bad ? 'err' : 'muted'; } };
actions.cmd = b => {
  if (!TT) return document.execCommand(b.dataset.v);
  const c = { bold: 'toggleBold', italic: 'toggleItalic', undo: 'undo', redo: 'redo' }[b.dataset.v];
  if (c) TT.chain().focus()[c]().run();
};
actions.style = b => {
  if (TT) { TT.chain().focus().updateAttributes('paragraph', { s: b.dataset.v }).run(); return; }
  const n = getSelection().anchorNode, blk = (n?.nodeType === 1 ? n : n?.parentElement)?.closest('#page > *');
  if (blk) { blk.dataset.s = b.dataset.v; onEdit(); }
};
actions.ckpt = () => { clearTimeout(timer); saveNow('checkpoint'); };

function normalize() {
  const seen = new Set();
  $('#page').querySelectorAll(':scope > *').forEach(b => {
    if (!b.dataset.s) b.dataset.s = STYLES[W.fmt].includes('body') ? 'body' : 'action';
    if (b.dataset.s === UNIT[W.fmt]) { if (!b.dataset.cid || seen.has(b.dataset.cid)) b.dataset.cid = rid(); seen.add(b.dataset.cid); } else delete b.dataset.cid;
  });
}
function onEdit() { normalize(); W.html = $('#page').innerHTML; drawChap(); later(); }
const later = () => { clearTimeout(timer); timer = setTimeout(() => saveNow('autosave'), 2500); };
const docText = () => blocks().map(b => b.textContent).join('\n');

function drawChap() {
  const el = $('#chap'); if (!el) return;
  const units = blocks().filter(b => b.dataset.s === UNIT[W.fmt]);
  el.innerHTML = `<h3>${FMT[W.fmt] === 'Novel' ? 'Chapters' : 'Sections'}</h3>` + (units.map(u => `<div class="chap"><button class="link" data-act="jump" data-v="${esc(u.dataset.cid)}">${esc(u.textContent.slice(0, 40) || 'Untitled')}</button><textarea data-sum="${esc(u.dataset.cid)}" placeholder="What happens here" aria-label="Summary">${esc(W.sums[u.dataset.cid] || '')}</textarea></div>`).join('') || '<p class="muted">Add a heading style to start a list.</p>');
}
actions.jump = b => $(`#page [data-cid="${b.dataset.v}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });

async function saveNow(trigger) {
  if (!W || !hasEditor()) return;
  setStatus('Saving\u2026');
  const text = docText();
  try {
    const row = { writer_id: W.writer.id, project_id: W.project.id, format: W.fmt, content: W.html, chapter_summaries: W.sums, word_count: words(text) };
    const ms = await q(sb.from('manuscripts').upsert(row, { onConflict: 'writer_id' }).select('id').single());
    W.msId = ms.id;
    if (trigger === 'checkpoint' || Date.now() - W.lastVer > 300000) {
      W.ver++; W.lastVer = Date.now();
      await q(sb.from('manuscript_versions').insert({ manuscript_id: W.msId, writer_id: W.writer.id, version: W.ver, trigger, content: W.html, word_count: row.word_count }));
      W.versions.unshift({ version: W.ver, trigger, saved_at: new Date().toISOString(), word_count: row.word_count }); W.versions.length = Math.min(W.versions.length, 8);
      drawVers();
    }
    setStatus('Saved ' + new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }));
    await scan(text, trigger);
  } catch (e) { setStatus('Couldn\u2019t save: ' + (e.message || 'unknown error'), true); }
}
function drawVers() {
  const el = $('#vers'); if (!el) return;
  el.innerHTML = '<h3>Version history</h3>' + (W.versions.map(v => `<div class="muted">v${v.version} \u2022 ${esc(v.trigger)} \u2022 ${when(v.saved_at)} \u2022 ${v.word_count} words</div>`).join('') || '<p class="muted">No versions yet.</p>');
}

/* notes from Eye */
async function scan(text, trigger) {
  const low = text.toLowerCase();
  const stale = W.flags.filter(f => f.source === 'auto' && f.status === 'Open' && !low.includes(f.dedupe_key.slice(2)));
  if (stale.length) { await sb.from('flags').update({ status: 'Resolved in draft' }).in('id', stale.map(f => f.id)); stale.forEach(f => { f.status = 'Resolved in draft'; }); }
  if (W.codex.length) {
    const have = new Set(W.flags.map(f => f.dedupe_key));
    const fresh = quickFlags(sentences(text).map(s => s.text).join('\n'), W.codex.map(c => c.content).join('\n')).filter(f => !have.has(f.dedupe_key));
    if (fresh.length) {
      const { data, error } = await sb.from('flags').insert(fresh.map(f => ({ ...f, classification: 'new_canon_proposal', severity: 'low', manuscript_id: W.msId, writer_id: W.writer.id }))).select();
      if (!error && data) W.flags.push(...data);
    }
  }
  await engineCheck(text, trigger);
  drawFinds();
}
// Number and date checks run on every save. The sentence-pair contradiction model runs on checkpoints.
let engineDeps = null;
async function engineCheck(text, trigger) {
  if (!W.codex.length || !W.msId) return;
  const deep = PAIR_CHECK && trigger === 'checkpoint', time = () => new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  try {
    engineDeps ||= { rec: await loadRecognizers() };
    if (deep && engineDeps.nli === undefined) engineDeps.nli = await loadNli(m => setStatus(m));
    const found = await runEngine({ codexText: W.codex.map(c => c.content).join('\n'), draftText: text, codexName: W.codex[0].name, rec: engineDeps.rec, nli: deep ? engineDeps.nli : null, onStatus: m => setStatus(m) });
    const flat = s => s.replace(/\s+/g, ' ').toLowerCase(), low = flat(text), have = new Set(W.flags.map(f => f.dedupe_key));
    const stale = W.flags.filter(f => f.source === 'engine' && f.status === 'Open' && f.new_statement && !low.includes(flat(f.new_statement)));
    if (stale.length) { await sb.from('flags').update({ status: 'Resolved in draft' }).in('id', stale.map(f => f.id)); stale.forEach(f => { f.status = 'Resolved in draft'; }); }
    const fresh = found.filter(f => !have.has(f.dedupe_key));
    if (fresh.length) {
      const { data, error } = await sb.from('flags').insert(fresh.map(f => ({ ...f, manuscript_id: W.msId, writer_id: W.writer.id }))).select();
      if (!error && data) W.flags.push(...data);
    }
    setStatus(deep ? `Saved and checked ${time()}${engineDeps.nli ? '' : ' (contradiction checker unavailable)'}` : `Saved ${time()}`);
  } catch (e) { setStatus('The check hit a problem: ' + (e.message || 'unknown'), true); }
}
function drawFinds() {
  const el = $('#finds'); if (!el) return;
  const rank = { high: 0, medium: 1, low: 2 }, open = W.flags.filter(f => f.status === 'Open').sort((x, y) => (rank[x.severity] ?? 2) - (rank[y.severity] ?? 2)), shown = W.allF ? open : open.slice(0, 3), done = W.flags.length - open.length;
  el.innerHTML = '<h3>Eye\u2019s notes</h3><p class="muted">Eye checks quietly each time you save. These are questions, not verdicts.</p>'
    + (W.codex.length ? '' : '<p class="muted">No codex for this project yet, so there is nothing to compare against.</p>')
    + (shown.map(f => `<div class="flag"><span class="tag">${esc(CLS[f.classification] || f.category)}</span> ${f.severity ? `<span class="tag">${esc(f.severity)}</span> ` : ''}<strong>${esc(f.title)}</strong><p class="muted">${esc(f.question)}</p>${f.canon_statement ? `<q>Source (${esc(f.canon_ref?.location || '')}): ${esc(f.canon_statement)}</q><q>Draft (${esc(f.new_ref?.location || '')}): ${esc(f.new_statement)}</q>` : f.evidence ? `<q>${esc(f.evidence)}</q>` : ''}${f.suggested_resolution ? `<p class="muted">${esc(f.suggested_resolution)}</p>` : ''}<input id="fr-${f.id}" placeholder="Add context if you like" aria-label="Your response"><div class="row"><button class="btn sm" data-act="flag" data-v="int" data-id="${f.id}">Intentional</button><button class="btn sm" data-act="flag" data-v="dis" data-id="${f.id}">Not an issue</button><button class="btn sm" data-act="flag" data-v="esc" data-id="${f.id}">Share with GGP</button><button class="btn sm" data-act="flag" data-v="send" data-id="${f.id}">Send note</button></div></div>`).join('') || '<p class="muted">Nothing needs your attention.</p>')
    + (open.length > shown.length ? `<button class="btn sm" data-act="moreF">Show ${open.length - shown.length} more</button>` : '') + (done ? `<p class="muted">${done} handled</p>` : '');
}
actions.moreF = () => { W.allF = true; drawFinds(); };
actions.flag = async b => {
  const f = W.flags.find(x => x.id === b.dataset.id); if (!f) return;
  const resp = $('#fr-' + f.id)?.value.trim(), v = b.dataset.v;
  if (v === 'send' && !resp) return;
  const upd = { status: { int: 'Marked intentional', dis: 'Dismissed', esc: 'Escalated to GGP', send: 'Creator responded' }[v] };
  if (resp) upd.response = resp; if (v === 'esc') upd.escalated_at = new Date().toISOString();
  const { error } = await sb.from('flags').update(upd).eq('id', f.id);
  if (error) return setStatus('Couldn\u2019t update the note: ' + error.message, true);
  Object.assign(f, upd); drawFinds();
};

/* =====================================================================
   ADMIN  (open the site with #admin)
   ===================================================================== */
let A = null;

async function adminStart() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session || session.user.is_anonymous) return adminLogin();
  try {
    if (!(await q(sb.from('admins').select('user_id').maybeSingle()))) return adminLogin('This account isn\u2019t an admin.');
    A = { tab: 'projects', pid: null, wid: null, q: '', reveal: false, newKey: null };
    await adminLoad(); renderAdmin();
  } catch (e) { adminLogin(e.message); }
}
function adminLogin(msg = '') {
  show(`<main class="gate"><h1>GrandEye admin</h1><form data-form="alogin"><label for="em">Email</label><input id="em" name="email" type="email" autocomplete="username" required><label for="pw">Password</label><input id="pw" name="password" type="password" autocomplete="current-password" required><button class="btn primary">Sign in</button></form><p class="err" role="alert">${esc(msg)}</p></main>`);
}
forms.alogin = async fd => {
  const { error } = await sb.auth.signInWithPassword({ email: String(fd.get('email')).trim(), password: String(fd.get('password')) });
  if (error) return adminLogin(error.message);
  adminStart();
};
async function adminLoad() {
  const [projects, writers] = await Promise.all([q(sb.from('projects').select('*').order('created_at')), q(sb.from('writers').select('*, projects(name)').order('created_at', { ascending: false }))]);
  Object.assign(A, { projects, writers });
}
function renderAdmin() {
  const tabs = [['projects', 'Projects'], ['writers', 'Writers'], ['attn', 'Needs attention'], ['test', 'Engine test']];
  show(`<header class="top"><strong>GrandEye admin</strong><button class="btn" data-act="aout">Sign out</button></header>
  <nav class="tabs" role="tablist">${tabs.map(([k, l]) => `<button class="tab" role="tab" aria-selected="${A.tab === k}" data-act="atab" data-v="${k}">${l}</button>`).join('')}</nav>
  <main>${A.tab === 'projects' ? (A.pid ? projectHtml() : projectsHtml()) : A.tab === 'writers' ? (A.wid ? writerHtml() : writersHtml()) : A.tab === 'test' ? testHtml() : attnHtml()}</main>`);
}
actions.aout = async () => { await sb.auth.signOut(); A = null; adminLogin(); };
actions.atab = async b => {
  A.tab = b.dataset.v; A.pid = null; A.wid = null;
  try { if (A.tab === 'attn') await loadAttn(); if (A.tab === 'test') await loadTestData(); } catch (e) { A.err = e.message; }
  renderAdmin();
};
actions.aback = () => { A.pid = null; A.wid = null; A.reveal = false; renderAdmin(); };
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { A.err = e.message; renderAdmin(); } };
const errBox = () => { const m = A.err; A.err = ''; return m ? `<div class="note" role="alert">${esc(m)}</div>` : ''; };

/* projects */
function projectsHtml() {
  return `${errBox()}<div class="panel"><h3 style="margin-top:0">New project</h3><form data-form="aproj"><label for="pn">Project name</label><input id="pn" name="name" required>
  <label for="pt">Type</label><select id="pt" name="type"><option>Original IP development</option><option>Existing IP development</option></select>
  <label for="pr">Relationship</label><select id="pr" name="rel">${['Original', 'Sequel / Prequel', 'Spin-off', 'Adaptation', 'Reimagining', 'Companion'].map(o => `<option>${o}</option>`).join('')}</select>
  <label for="pa">Creative brief and authority notes</label><textarea id="pa" name="authority"></textarea><button class="btn primary">Create project</button></form></div>
  <div class="panel"><h3 style="margin-top:0">Projects</h3>${A.projects.map(p => `<div class="row"><div class="grow"><button class="link" data-act="popen" data-id="${p.id}"><strong>${esc(p.name)}</strong></button><div class="muted">${esc(p.project_type)} \u2022 ${esc(p.relationship)}</div></div></div>`).join('') || '<p class="muted">No projects yet.</p>'}</div>`;
}
forms.aproj = guard(async fd => {
  await q(sb.from('projects').insert({ name: String(fd.get('name')).trim(), project_type: fd.get('type'), relationship: fd.get('rel'), authority: String(fd.get('authority')).trim() }));
  await adminLoad(); renderAdmin();
});
actions.popen = guard(async b => {
  A.pid = b.dataset.id;
  A.codex = await q(sb.from('codex_entries').select('*').eq('project_id', A.pid).order('created_at'));
  renderAdmin();
});
function projectHtml() {
  const p = A.projects.find(x => x.id === A.pid), ws = A.writers.filter(w => w.project_id === A.pid);
  return `${errBox()}<button class="btn" data-act="aback">Back to projects</button>
  <div class="panel" style="margin-top:12px"><h2>${esc(p.name)}</h2><div class="muted">${esc(p.project_type)} \u2022 ${esc(p.relationship)}</div><h3>Brief</h3><p style="white-space:pre-wrap">${esc(p.authority) || '<span class="muted">No brief yet.</span>'}</p></div>
  <div class="panel"><h3 style="margin-top:0">Codex</h3>${A.codex.map(c => `<details><summary><strong>${esc(c.name)}</strong> <span class="tag">${esc(c.kind)}</span> <span class="muted">${c.word_count} words</span></summary>${c.sections?.length ? `<p class="muted">Sections: ${c.sections.map(esc).join(' \u2022 ')}</p>` : ''}<div class="reader">${esc(c.content)}</div></details>`).join('') || '<p class="muted">No codex yet. Writers on this project see whatever you add here.</p>'}
  <h3>Add codex content</h3><form data-form="acodex"><label for="cn">Name</label><input id="cn" name="name" required><label for="ct">Paste the codex text</label><textarea id="ct" name="content" style="min-height:180px" required></textarea><button class="btn primary">Save codex</button></form></div>
  <div class="panel"><h3 style="margin-top:0">Writers</h3>${ws.map(w => `<div class="row"><button class="link" data-act="wopen" data-id="${w.id}">${esc(w.name)}</button><span class="tag">${esc(w.role)}</span></div>`).join('') || '<p class="muted">No writers yet.</p>'}</div>`;
}
forms.acodex = guard(async fd => {
  const content = String(fd.get('content')), sections = content.split('\n').map(l => l.trim()).filter(l => l.length >= 3 && l.length <= 60 && !/[.,;:]$/.test(l)).slice(0, 30);
  await q(sb.from('codex_entries').insert({ project_id: A.pid, name: String(fd.get('name')).trim(), content, word_count: words(content), sections }));
  A.codex = await q(sb.from('codex_entries').select('*').eq('project_id', A.pid).order('created_at'));
  renderAdmin();
});

/* writers */
const writerRows = () => {
  const s = A.q.trim().toLowerCase(), l = A.writers.filter(w => !s || `${w.name} ${w.role} ${w.projects?.name || ''}`.toLowerCase().includes(s));
  return l.map(w => `<div class="row"><div class="grow"><button class="link" data-act="wopen" data-id="${w.id}"><strong>${esc(w.name)}</strong></button> <span class="tag">${esc(w.role)}</span><div class="muted">${esc(w.projects?.name || '')} \u2022 key ending ${esc(w.key_hint || '\u2014')}</div></div><span class="${w.key_status === 'Active' ? 'ok' : 'err'}">${esc(w.key_status)}</span></div>`).join('') || `<p class="muted">${A.writers.length ? 'No writers match that search.' : 'No writers yet.'}</p>`;
};
function writersHtml() {
  return `${errBox()}${A.newKey ? `<div class="panel"><h3 style="margin-top:0">Key for ${esc(A.newKey.name)}</h3><div class="key">${esc(A.newKey.key)}</div><p class="muted">Send it securely. You can find it later in the writer\u2019s profile.</p><button class="btn sm" data-act="dismissKey">Done</button></div>` : ''}
  <div class="panel"><h3 style="margin-top:0">New writer</h3><form data-form="awriter"><label for="wn">Name</label><input id="wn" name="name" required><label for="wr">Role</label><select id="wr" name="role">${['Novelist', 'Screenwriter', 'Playwright', 'Musical writer', 'Story editor / dramaturg', 'Contributor'].map(o => `<option>${o}</option>`).join('')}</select>
  <label for="wp">Project</label><select id="wp" name="project" required>${A.projects.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select><button class="btn primary">Create writer and key</button></form></div>
  <div class="panel"><h3 style="margin-top:0">Writers</h3><input id="wsearch" type="search" placeholder="Search writers by name" aria-label="Search writers" value="${esc(A.q)}"><div id="wlist">${writerRows()}</div></div>`;
}
actions.dismissKey = () => { A.newKey = null; renderAdmin(); };
forms.awriter = guard(async fd => {
  if (!A.projects.length) throw new Error('Create a project first.');
  const w = await q(sb.from('writers').insert({ name: String(fd.get('name')).trim(), role: fd.get('role'), project_id: fd.get('project') }).select().single());
  const key = await q(sb.rpc('issue_writer_key', { p_writer: w.id }));
  A.newKey = { name: w.name, key }; await adminLoad(); renderAdmin();
});
actions.wopen = guard(async b => {
  const id = b.dataset.id;
  const [k, ms, versions] = await Promise.all([
    q(sb.from('writer_keys').select('access_key').eq('writer_id', id).maybeSingle()),
    q(sb.from('manuscripts').select('*').eq('writer_id', id).maybeSingle()),
    q(sb.from('manuscript_versions').select('version,trigger,saved_at,word_count').eq('writer_id', id).order('version', { ascending: false }).limit(6))]);
  const flags = ms ? await q(sb.from('flags').select('status').eq('manuscript_id', ms.id)) : [];
  A.tab = 'writers'; A.wid = id; A.reveal = false; A.wd = { key: k?.access_key, ms, versions, open: flags.filter(f => f.status === 'Open').length };
  renderAdmin();
});
function writerHtml() {
  const w = A.writers.find(x => x.id === A.wid), { key, ms, versions, open } = A.wd;
  const masked = key ? 'GE-\u2022\u2022\u2022\u2022-\u2022\u2022\u2022\u2022-\u2022\u2022\u2022\u2022-' + esc(key.slice(-4)) : 'No key on file. Reissue to create one.';
  return `${errBox()}<button class="btn" data-act="aback">Back</button>
  <div class="panel" style="margin-top:12px"><h2>${esc(w.name)} <span class="tag">${esc(w.role)}</span></h2><div class="muted">${esc(w.projects?.name || '')} \u2022 <span class="${w.key_status === 'Active' ? 'ok' : 'err'}">${esc(w.key_status)}</span></div>
  <h3>Access key</h3><div class="key">${A.reveal && key ? esc(key) : masked}</div><div class="row" style="justify-content:flex-start"><button class="btn sm" data-act="reveal">${A.reveal ? 'Hide' : 'Reveal'}</button><button class="btn sm" data-act="copykey">Copy</button><button class="btn sm" data-act="reissue">Reissue</button><button class="btn sm" data-act="revoke">Revoke</button></div></div>
  <div class="panel"><h3 style="margin-top:0">Latest manuscript</h3>${ms ? `<p class="muted">Saved ${when(ms.updated_at)} \u2022 ${ms.word_count} words \u2022 ${esc(ms.format)} \u2022 ${open} open note${open === 1 ? '' : 's'}</p><div class="pv${ms.format === 'novel' ? '' : ' mono'}">${clean(ms.content, ms.format)}</div><h3>Recent saves</h3>${versions.map(v => `<div class="muted">v${v.version} \u2022 ${esc(v.trigger)} \u2022 ${when(v.saved_at)} \u2022 ${v.word_count} words</div>`).join('') || '<p class="muted">No versions yet.</p>'}` : '<p class="muted">No saved manuscript yet.</p>'}</div>`;
}
actions.reveal = () => { A.reveal = !A.reveal; renderAdmin(); };
actions.copykey = async b => { try { await navigator.clipboard.writeText(A.wd.key); b.textContent = 'Copied'; } catch { b.textContent = 'Select and copy manually'; } };
actions.reissue = guard(async () => {
  A.wd.key = await q(sb.rpc('issue_writer_key', { p_writer: A.wid })); A.reveal = true; await adminLoad(); renderAdmin();
});
actions.revoke = guard(async () => { await q(sb.rpc('revoke_writer', { p_writer: A.wid })); await adminLoad(); renderAdmin(); });

/* needs attention: notes writers shared, or left unanswered for 3 days */
async function loadAttn() {
  const since = new Date(Date.now() - 3 * 864e5).toISOString();
  const [esc_, old] = await Promise.all([
    q(sb.from('flags').select('*, writers(name)').eq('status', 'Escalated to GGP')),
    q(sb.from('flags').select('*, writers(name)').eq('status', 'Open').lt('created_at', since))]);
  A.attn = [...esc_, ...old].sort((a, b) => a.created_at.localeCompare(b.created_at));
}
function attnHtml() {
  return `${errBox()}<div class="panel"><h3 style="margin-top:0">Needs attention</h3><p class="muted">Notes writers shared with GGP, and notes left unanswered for 3 days.</p>${(A.attn || []).map(f => `<div class="row"><div class="grow"><strong>${esc(f.writers?.name)}</strong> <span class="tag">${esc(f.category)}</span><div>${esc(f.title)}</div><div class="muted">${f.status === 'Open' ? 'Unanswered for ' + Math.floor((Date.now() - new Date(f.created_at)) / 864e5) + ' days' : 'Shared by the writer'}${f.response ? ' \u2022 \u201C' + esc(f.response) + '\u201D' : ''}</div></div><button class="btn sm" data-act="wopen" data-id="${f.writer_id}">Open manuscript</button></div>`).join('') || '<p class="muted">Nothing needs GGP right now.</p>'}</div>`;
}

/* engine test: run the engine on a codex and a manuscript, and score it against an answer key file */
const htmlToText = html => { const t = document.createElement('template'); t.innerHTML = clean(html); return [...t.content.children].map(b => b.textContent).join('\n'); };
async function loadTestData() {
  [A.cx, A.mss] = await Promise.all([q(sb.from('codex_entries').select('id,name,word_count')), q(sb.from('manuscripts').select('id,writer_id,word_count'))]);
}
function testHtml() {
  return `${errBox()}<div class="panel"><h3 style="margin-top:0">Engine test</h3><p class="muted">Runs the alert engine on one codex and one manuscript, then scores it against an answer key file. The first run downloads the contradiction model, so it can take a minute.</p>
  <label for="tcx">Codex</label><select id="tcx">${(A.cx || []).map(c => `<option value="${c.id}">${esc(c.name)} (${c.word_count} words)</option>`).join('')}</select>
  <label for="tms">Manuscript</label><select id="tms">${(A.mss || []).map(m => `<option value="${m.id}">${esc(A.writers.find(w => w.id === m.writer_id)?.name || 'Writer')} (${m.word_count} words)</option>`).join('')}</select>
  <label for="tkey">Answer key (expected_findings.json, optional)</label><input id="tkey" type="file" accept=".json,application/json">
  <button class="btn primary" data-act="runtest">Run test</button> <button class="btn" data-act="modeltest">Check the model</button> <span class="muted" id="tst"></span></div><div id="tout"></div>`;
}
actions.runtest = guard(async () => {
  const st = m => { const e = $('#tst'); if (e) e.textContent = m; };
  st('Loading\u2026');
  const [cx, ms] = await Promise.all([q(sb.from('codex_entries').select('name,content').eq('id', $('#tcx').value).single()), q(sb.from('manuscripts').select('content').eq('id', $('#tms').value).single())]);
  const rec = await loadRecognizers(), nli = await loadNli(st), t0 = Date.now();
  const alerts = await runEngine({ codexText: cx.content, draftText: htmlToText(ms.content), codexName: cx.name, rec, nli, onStatus: st });
  const file = $('#tkey').files[0], sc = file ? scoreAgainstKey(alerts, JSON.parse(await file.text())) : null;
  st(`Done in ${Math.round((Date.now() - t0) / 1000)} s. Number reader: ${rec ? 'Recognizers-Text' : 'built-in fallback'}. Contradiction checker: ${nli ? 'on' : 'unavailable'}.`);
  const rows = sc ? sc.required.map(r => `<div class="row"><span>${r.found ? '\u2713' : '\u2717'} ${esc(r.id)} ${esc(r.entity)}</span><span class="muted">${r.found ? esc(r.found.title) : 'not found'}</span></div>`).join('') : '';
  $('#tout').innerHTML = `<div class="panel"><h3 style="margin-top:0">${sc ? `Required findings found: ${sc.found} of ${sc.total}` : 'Result'}</h3>${rows}${sc && sc.bad.length ? `<p class="err">Alerts that should not exist: ${sc.bad.map(b => esc(b.rule)).join('; ')}</p>` : ''}</div>
  <div class="panel"><h3 style="margin-top:0">All alerts (${alerts.length})</h3>${alerts.map(x => `<div class="flag"><span class="tag">${esc(CLS[x.classification])}</span> <span class="tag">${esc(x.severity)}</span> <strong>${esc(x.title)}</strong><q>Source: ${esc(x.canon_statement || '')}</q><q>Draft: ${esc(x.new_statement)}</q></div>`).join('') || '<p class="muted">No alerts.</p>'}</div>`;
});

actions.modeltest = guard(async () => {
  const st = m => { const e = $('#tst'); if (e) e.textContent = m; };
  const nli = await loadNli(st);
  if (!nli) { $('#tout').innerHTML = '<div class="panel"><p class="err">The contradiction model could not load or could not be calibrated, so it stays off.</p></div>'; st(''); return; }
  const cases = [['A man is eating pizza.', 'A man is sleeping.', 'contradiction'], ['The gate is locked.', 'The gate is open.', 'contradiction'], ['Inside, she found no bell.', 'A massive bronze bell hangs above them.', 'contradiction'], ['Elowen is a small child.', 'Elowen is a young girl.', 'entailment'], ['Merchants open their stalls.', 'They cut its roots and tore open the boundary.', 'neutral']];
  const rows = [];
  for (const [p, h, want] of cases) {
    const r = await nli(p, h), got = Object.keys(r).sort((x, y) => r[y] - r[x])[0];
    rows.push(`<div class="row"><span>${got === want ? '\u2713' : '\u2717'} ${esc(p)} / ${esc(h)}</span><span class="muted">expected ${want}, got ${got} (${Math.round(r.contradiction * 100)}% contradict, ${Math.round(r.entailment * 100)}% agree, ${Math.round(r.neutral * 100)}% unrelated)</span></div>`);
  }
  st('Model check done.');
  $('#tout').innerHTML = `<div class="panel"><h3 style="margin-top:0">Contradiction model check</h3>${rows.join('')}<p class="muted">Calibration: ${esc(JSON.stringify(nli.calibration))}</p></div>`;
});

/* ---------- start ---------- */
const route = () => (location.hash === '#admin' ? adminStart() : writerStart());
window.addEventListener('hashchange', route);
route();
