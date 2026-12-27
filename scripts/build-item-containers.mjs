// Builds data/item-containers.json for the Item finder: for each item, which kinds of container the wiki says it is found in
// (duffle bag, jacket, ration supply crate, ...). The finder joins that with where those containers are on each map (data/item-spawns.json).
// The wiki page of every item has a "Location" list; this reads it. Refreshes at most once a week (FORCE=1 runs it now).
// Output: { t, n, items: { <itemId>: [container type, ...] } }
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const OUT = 'data/item-containers.json';
const BASE = process.env.WIKI_BASE || 'https://escapefromtarkov.fandom.com';
const UA = { 'User-Agent': 'RaidRoute-item-containers/1.0 (personal fan project; contact via GitHub repo)' };
const SRC = process.env.ITEMS_SRC || 'https://json.tarkov.dev/regular/items';
const sleep = ms => new Promise(r => setTimeout(r, ms));

let old = 0; try { old = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')).t || 0 : 0; } catch {}
if (!process.env.FORCE && Date.now() - old < 6.5 * 864e5) { console.log('item containers: fresh enough, skipping'); process.exit(0); }

/* wiki wording -> the container type names used in data/item-spawns.json (tarkov.dev's normalized names) */
export const TYPES = [
  ['duffle-bag', /duffle bag|sport bag/], ['plastic-suitcase', /plastic suitcase/], ['ground-cache', /ground cache/], ['buried-barrel-cache', /buried barrel cache/],
  ['ration-supply-crate', /ration supply crate|ration crate|food crate/], ['medical-supply-crate', /medical supply crate/], ['technical-supply-crate', /technical supply crate/],
  ['jacket', /jacket/], ['drawer', /drawer/], ['toolbox', /toolbox|tool box/], ['weapon-box', /weapon box/], ['wooden-crate', /wooden crate/], ['grenade-box', /grenade box/],
  ['wooden-ammo-box', /(wooden )?ammo box|ammo crate/], ['medbag', /medbag|med bag/], ['medcase', /medcase|med case|medical case/], ['cash-register', /cash register/],
  ['pc-block', /pc block|computer/], ['bank-safe', /bank safe/], ['safe', /(^|[^a-z])safe(s)?([^a-z]|$)/], ['shturmans-stash', /shturman/], ['dead-scav', /dead scav|scav bod|scav corpse/],
  ['pmc-body', /pmc bod|dead pmc/], ['civilian-body', /civilian/], ['bank-cash-register', /bank cash register/],
];
const plain = w => String(w)
  .replace(/<!--[\s\S]*?-->/g, ' ').replace(/\{\{[^{}]*\}\}/g, m => ' ' + m.slice(2, -2).replace(/\|/g, ' ') + ' ')   // templates: keep their words
  .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/'{2,}/g, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').toLowerCase();
/* the "Location" part of an item page's wikitext -> container types it names */
export function containersIn(wikitext) {
  const m = /^==\s*Locations?\s*==\s*$([\s\S]*?)(?=^==[^=]|(?![\s\S]))/im.exec(String(wikitext));
  if (!m) return null;
  const t = plain(m[1]), out = [];
  for (const [ty, re] of TYPES) if (re.test(t)) out.push(ty);
  return out;
}

async function load() {
  let err = '';
  for (let i = 1; i <= 5; i++) {
    try { const r = await fetch(SRC, { signal: AbortSignal.timeout(60_000) }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
    catch (e) { err = String(e.message || e); await sleep(4000 * i); }
  }
  throw new Error('could not load items: ' + err);
}
const raw = await load();
const arr = Array.isArray(raw) ? raw : Array.isArray(raw.data) ? raw.data : Object.values((raw.data && raw.data.items) || raw.items || raw);
const byTitle = new Map();
for (const it of arr) {
  const m = it && it.wikiLink && /\/wiki\/([^?#]+)/.exec(it.wikiLink); if (!m) continue;
  const title = decodeURIComponent(m[1]).replace(/_/g, ' ');
  if (!byTitle.has(title)) byTitle.set(title, []); byTitle.get(title).push(it.id);
}
const titles = [...byTitle.keys()];
console.log('items with a wiki page: ' + titles.length);
const items = {}; let withLoc = 0, fetched = 0, failed = 0;
const BATCH = 30;
for (let i = 0; i < titles.length; i += BATCH) {
  const part = titles.slice(i, i + BATCH);
  let j = null;
  for (let a = 1; a <= 3 && !j; a++) {
    try {
      const res = await fetch(`${BASE}/api.php?${new URLSearchParams({ action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', titles: part.join('|'), format: 'json', formatversion: '2', redirects: '1' })}`, { headers: UA, signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      j = await res.json();
    } catch (e) { await sleep(3000 * a); }
  }
  if (!j || !j.query) { failed += part.length; continue; }
  const redir = new Map(); for (const r of (j.query.redirects || [])) redir.set(r.to, r.from);
  const norm = new Map(); for (const r of (j.query.normalized || [])) norm.set(r.to, r.from);
  for (const p of j.query.pages || []) {
    fetched++;
    const txt = p.revisions && p.revisions[0] && ((p.revisions[0].slots && p.revisions[0].slots.main && p.revisions[0].slots.main.content) || p.revisions[0].content);
    if (!txt) continue;
    const c = containersIn(txt); if (!c || !c.length) continue;
    withLoc++;
    const names = [p.title, redir.get(p.title), norm.get(p.title)].filter(Boolean);
    for (const n of names) for (const id of byTitle.get(n) || byTitle.get(norm.get(n)) || []) items[id] = c;
  }
  await sleep(700);
}
console.log(`wiki pages read: ${fetched}, with a Location list: ${withLoc}, batches that failed: ${failed}, items mapped: ${Object.keys(items).length}`);
if (Object.keys(items).length < 100) { console.log('too little data: keeping the old file'); process.exit(1); }
writeFileSync(OUT, JSON.stringify({ t: Date.now(), n: Object.keys(items).length, items }));
