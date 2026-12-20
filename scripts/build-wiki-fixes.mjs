// Builds data/wiki-fixes.json: where a quest's numbers or maps on the Escape from Tarkov wiki no longer match the quest data
// (api.tarkov.dev), the wiki's values are written here and the site applies them on top. This is what keeps a change like
// "Job for a Patriot: 20 PMCs on Lighthouse/Customs/Reserve -> 10 PMCs on Streets/Shoreline/Ground Zero" from going stale while the
// game data lags behind the wiki. It only changes what differs in a number or a map (wording differences are left alone), and
// only when exactly one wiki line and one objective clearly belong together.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const BASE = process.env.WIKI_BASE || 'https://escapefromtarkov.fandom.com';
const UA = { 'User-Agent': 'RaidRoute-quest-check/1.0 (personal fan project; contact via GitHub repo)' };
const OUT = 'data/wiki-fixes.json';
const MAX_FIXES = 60;              // more than this in one run means the parser is probably wrong: write nothing and say so

export const plain = s => {
  let t = String(s || '');
  for (let i = 0; i < 4; i++) t = t.replace(/\{\{[^{}]*\}\}/g, '');
  return t.replace(/\[\[(?:File|Image):[^\]]*\]\]/gi, '')
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/\[https?:\/\/\S+\s+([^\]]+)\]/g, '$1')
    .replace(/'{2,}/g, '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ').trim();
};
const section = (wt, name) => { const m = new RegExp('==\\s*' + name + '\\s*==([\\s\\S]*?)(?=\\n==[^=]|$)', 'i').exec(wt); return m ? m[1] : ''; };

/* map names as they are written in objective text -> the site's map keys */
const MAPNAMES = [['streets of tarkov', 'streets-of-tarkov'], ['ground zero', 'ground-zero'], ['customs', 'customs'], ['woods', 'woods'], ['shoreline', 'shoreline'],
  ['interchange', 'interchange'], ['reserve', 'reserve'], ['lighthouse', 'lighthouse'], ['factory', 'factory'], ['the lab', 'the-lab'], ['labs', 'the-lab'], ['labyrinth', 'the-labyrinth']];
export const mapsIn = text => {
  const t = ' ' + String(text).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ') + ' ';
  return [...new Set(MAPNAMES.filter(([n]) => t.includes(' ' + n + ' ')).map(([, k]) => k))].sort();
};
const WORDNUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const nums = text => [...String(text).toLowerCase().replace(/\b\d{1,2}:\d{2}(?:\s*-\s*\d{1,2}:\d{2})?/g, ' ').replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten)\b/g, w => WORDNUM[w]).matchAll(/\b\d[\d,]*(?:\.\d+)?\b/g)].map(m => +m[0].replace(/,/g, '')).sort((a, b) => a - b);
/* the game data keeps "how many" in a count field and often leaves the number out of the sentence; the wiki puts it in the sentence */
const uniq1 = a => [...new Set(a)].filter(n => n !== 1).sort((x, y) => x - y);          // a lone "1" is implicit ("Obtain 1 key" = "Obtain the key")
const devNums = o => uniq1(nums(o.description).concat(o.count > 1 ? [o.count] : []));
const hasNum = n => n.length > 0;
const words = text => {
  let t = ' ' + String(text).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ') + ' ';
  for (const [n] of MAPNAMES) t = t.split(' ' + n + ' ').join('  ');
  return new Set(t.split(/\s+/).filter(w => w && !/^\d+$/.test(w) && !['the', 'a', 'an', 'of', 'on', 'in', 'or', 'and', 'with', 'to', 'at', 'from'].includes(w)));
};
const sim = (a, b) => { const A = words(a), B = words(b); if (!A.size || !B.size) return 0; let i = 0; for (const w of A) if (B.has(w)) i++; return i / (A.size + B.size - i); };

export const wikiInfo = wt => {
  const lines = section(wt, 'Objectives').split('\n').map(l => /^\s*\*(?!\*)\s*(.*)$/.exec(l)).filter(Boolean).map(m => plain(m[1])).filter(Boolean);
  const rews = [...plain(section(wt, 'Rewards')).matchAll(/\+\s*([\d,]+)\s*EXP/gi)];
  const xp = rews.length === 1 ? rews[0] : null;        // two EXP lines = unclear which is the quest's: leave it
  let level = null; const levels = [];
  for (const l of section(wt, 'Requirements').split('\n')) {
    const p = plain(l).replace(/^[*#:\s]+/, '');
    const m = /^(?:you must be |must be )?(?:player )?level\s+(\d+)\b/i.exec(p);
    if (m && !/loyalty|trader/i.test(p)) { levels.push(+m[1]); }
  }
  if (levels.length === 1) level = levels[0];
  return { lines, xp: xp ? +xp[1].replace(/,/g, '') : null, level };
};

/* what differs for one quest: { experience?, minPlayerLevel?, objectives:{ id:{description,maps?,count?} } } or null */
export function analyse(task, wt) {
  const w = wikiInfo(wt), fix = {}, why = [];
  /* XP and level come from the game files and are left alone: the wiki is hand-edited and its reward/requirement lines are too loose to override them */
  const objs = (task.objectives || []).filter(o => o.description);
  const best = (txt, list, key) => { let b = -1, s = 0; list.forEach((x, i) => { const v = sim(txt, key(x)); if (v > s) { s = v; b = i; } }); return { b, s }; };
  const fixes = {};
  w.lines.forEach((line, li) => {
    const { b, s } = best(line, objs, o => o.description);
    if (b < 0 || s < 0.5) return;
    const back = best(objs[b].description, w.lines, x => x);          // the pairing must be mutual
    if (back.b !== li) return;
    const o = objs[b], dn = devNums(o), wn = uniq1(nums(line)), dm = mapsIn(o.description), wm = mapsIn(line);
    /* a number counts as changed when one the game data states is no longer on the wiki line (the wiki line having MORE numbers is just its item counts) */
    const numDiff = hasNum(dn) && dn.some(n => !wn.includes(n));
    /* the maps changed when the lists share a map (an edited list); a complete swap with several similar objectives is a pairing guess */
    const mapDiff = wm.length && dm.length && JSON.stringify(dm) !== JSON.stringify(wm) && dm.some(m => wm.includes(m));
    if (!numDiff && !mapDiff) return;
    if (/\d{1,2}:\d{2}/.test(o.description) && !/\d{1,2}:\d{2}/.test(line)) return;   // the wiki line drops a time-of-day condition: probably a different objective
    /* several similar objectives (e.g. "Survive and extract from <map>" x3): which wiki line belongs to which is a guess, so leave them */
    if (objs.some((x, i) => i !== b && sim(line, x.description) >= s - 0.02)) return;
    const f = { description: line };
    if (wm.length) f.maps = wm;
    if (o.type === 'shoot' && wn.length && wn[0] !== o.count && /^eliminate\b/i.test(line)) f.count = wn[0];
    fixes[o.id] = f; why.push(`"${o.description}" -> "${line}"`);
  });
  if (Object.keys(fixes).length) fix.objectives = fixes;
  return Object.keys(fix).length ? { fix, why } : null;
}

/* How much of a quest's objectives the wiki page still says (0..1). Used to tell a retired quest from its replacement when the game data keeps both under one name
   (e.g. "The Huntsman Path - Administrator" on Reserve, replaced by a Lighthouse version): the old one's objectives no longer appear on the wiki page. */
export function wikiScore(task, wt) {
  const w = wikiInfo(wt), objs = (task.objectives || []).filter(o => o.description);
  if (!objs.length || !w.lines.length) return null;
  let hit = 0;
  for (const o of objs) {
    let best = 0;
    for (const l of w.lines) {
      const dm = mapsIn(o.description), wm = mapsIn(l);
      if (dm.length && wm.length && !dm.some(m => wm.includes(m))) continue;     // a different map is a different objective
      best = Math.max(best, sim(o.description, l));
    }
    if (best >= 0.5) hit++;
  }
  return hit / objs.length;
}
/* ids to hide: among same-named quests of the same level, one that the wiki page no longer describes while another still matches it well */
export function retiredIn(group, wt) {
  if (group.length < 2 || group.some(t => t.factionName)) return [];            // BEAR / USEC versions of a quest are both real
  const out = [], byLevel = new Map();
  for (const t of group) (byLevel.get(t.minPlayerLevel) || byLevel.set(t.minPlayerLevel, []).get(t.minPlayerLevel)).push(t);
  for (const same of byLevel.values()) {
    if (same.length < 2) continue;
    const sc = same.map(t => [t, wikiScore(t, wt)]);
    if (sc.some(([, v]) => v == null)) continue;
    const top = Math.max(...sc.map(([, v]) => v));
    if (top < 0.99) continue;
    for (const [t, v] of sc) if (v <= 0.25) out.push(t);
  }
  return out;
}

async function api(params) {
  const res = await fetch(`${BASE}/api.php?${new URLSearchParams({ format: 'json', formatversion: '2', ...params })}`, { headers: UA, signal: AbortSignal.timeout(60000) });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 160)}`);
  return JSON.parse(text);
}
const titleOf = t => { try { return decodeURIComponent(new URL(t.wikiLink).pathname.replace(/^\/wiki\//, '')).replace(/_/g, ' '); } catch { return ''; } };

async function main() {
  const tasks = new Map();
  for (const f of ['data/quests.json', 'data/quests-pve.json']) {
    if (!existsSync(f)) continue;
    try { for (const t of JSON.parse(readFileSync(f, 'utf8')).tasks) if (!tasks.has(t.id)) tasks.set(t.id, t); } catch (e) { console.log(f + ': ' + e.message); }
  }
  const byTitle = new Map();
  for (const t of tasks.values()) { const ti = titleOf(t); if (ti) (byTitle.get(ti) || byTitle.set(ti, []).get(ti)).push(t); }
  const titles = [...byTitle.keys()], fixes = {}, notes = [], retired = {};
  /* quests the game data still lists but the game no longer has, found by hand (the wiki page can describe both versions, so it can't tell them apart): data/retired-quests.json = { "<task id>": "<note>" } */
  try { Object.assign(retired, JSON.parse(readFileSync('data/retired-quests.json', 'utf8'))); } catch {}
  let seen = 0;
  for (let i = 0; i < titles.length; i += 40) {
    const batch = titles.slice(i, i + 40);
    let j; try { j = await api({ action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', redirects: '1', titles: batch.join('|') }); }
    catch (e) { console.log('wiki batch skipped: ' + e.message); continue; }
    const back = {};                                                   // requested title -> final title
    for (const n of j.query?.normalized || []) back[n.from] = n.to;
    for (const r of j.query?.redirects || []) back[r.from] = r.to;
    const pages = new Map((j.query?.pages || []).map(p => [p.title, p]));
    for (const ti of batch) {
      let fin = ti; for (let k = 0; k < 3 && back[fin]; k++) fin = back[fin];
      const wt = pages.get(fin)?.revisions?.[0]?.slots?.main?.content; if (!wt) continue; seen++;
      for (const t of retiredIn(byTitle.get(ti), wt)) { retired[t.id] = t.name + (t.map ? ' (' + t.map.normalizedName + ')' : ''); notes.push('RETIRED ' + retired[t.id] + ': the wiki no longer describes it'); }
      for (const t of byTitle.get(ti)) {
        if (retired[t.id]) continue;
        const r = analyse(t, wt); if (!r) continue;
        fixes[t.id] = Object.assign(fixes[t.id] || {}, r.fix, r.fix.objectives ? { objectives: Object.assign({}, fixes[t.id]?.objectives, r.fix.objectives) } : {});
        notes.push(t.name + ': ' + r.why.join(' | '));
      }
    }
  }
  console.log(`Checked ${seen} of ${titles.length} quests against the wiki; ${Object.keys(fixes).length} differ.`);
  notes.forEach(n => console.log('  FIX ' + n.slice(0, 400)));
  if (seen < titles.length * 0.6) throw new Error(`only ${seen} of ${titles.length} wiki pages came back, so nothing was changed`);
  if (Object.keys(fixes).length > MAX_FIXES) throw new Error(`${Object.keys(fixes).length} quests differ, which is more than ${MAX_FIXES}: not writing, look at the list above`);
  const next = JSON.stringify({ fixes, retired });
  if (existsSync(OUT)) { try { const o = JSON.parse(readFileSync(OUT, 'utf8')); if (JSON.stringify({ fixes: o.fixes, retired: o.retired || {} }) === next) { console.log('No change.'); return; } } catch {} }
  writeFileSync(OUT, JSON.stringify({ t: Date.now(), n: Object.keys(fixes).length, fixes, retired }) + '\n');
  console.log(`Wrote ${OUT}`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => { console.error('Could not build wiki fixes: ' + e.message); process.exit(1); });
