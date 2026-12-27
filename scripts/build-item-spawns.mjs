// Builds data/item-spawns.json for the Item finder: for every item, the loose-loot spawn points where it can appear, per map.
// Source: json.tarkov.dev's maps file (lootLoose). Containers are not included: that file lists where they are, not what is inside.
// Output: { t, n, maps: { <map key>: { p: [[x, z, height], ...], i: { <itemId>: [index into p, ...] }, c: { <container type>: [[x, z, height], ...] } } } }  (x and z are the game's metres, as the map pins use)
import { readFileSync, writeFileSync } from 'node:fs';

const SRC = process.env.ITEM_SPAWNS_SRC || 'https://json.tarkov.dev/regular/maps';   // a file path works too (for testing)
const OUT = 'data/item-spawns.json';
/* the picture-map each tarkov.dev variant belongs to (day/night/21+ raids share one picture) */
const KEY = { factory: 'factory', 'night-factory': 'factory', 'ground-zero': 'ground-zero', 'ground-zero-21': 'ground-zero', 'the-lab': 'the-lab', 'the-lab-dark': 'the-lab',
  customs: 'customs', woods: 'woods', shoreline: 'shoreline', interchange: 'interchange', reserve: 'reserve', lighthouse: 'lighthouse', 'streets-of-tarkov': 'streets-of-tarkov',
  icebreaker: 'icebreaker', 'the-labyrinth': 'the-labyrinth', terminal: 'terminal' };

async function load() {
  if (!/^https?:/.test(SRC)) return JSON.parse(readFileSync(SRC, 'utf8'));
  let err = '';
  for (let i = 1; i <= 5; i++) {
    try {
      const r = await fetch(SRC, { signal: AbortSignal.timeout(60_000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) { err = String(e.message || e); console.log(`attempt ${i}/5 failed: ${err}`); await new Promise(r => setTimeout(r, 5000 * i)); }
  }
  throw new Error('could not load ' + SRC + ': ' + err);
}

const raw = await load();
const dm = (raw && raw.data && raw.data.maps) || raw.maps || raw;
const list = Array.isArray(dm) ? dm : Object.values(dm || {});
const maps = {};
let spawns = 0;
for (const m of list) {
  const k = KEY[m && m.normalizedName]; if (!k) continue;
  const M = maps[k] = maps[k] || { p: [], i: {}, at: new Map() };
  for (const s of m.lootLoose || []) {
    if (!s || !s.position || !Array.isArray(s.items)) continue;
    const x = Math.round(s.position.x * 10) / 10, z = Math.round(s.position.z * 10) / 10, y = Math.round((s.position.y || 0) * 10) / 10, id = x + ',' + z + ',' + y;
    let idx = M.at.get(id); if (idx === undefined) { idx = M.p.length; M.p.push([x, z, y]); M.at.set(id, idx); spawns++; }
    for (const it of new Set(s.items.map(v => (typeof v === 'string' ? v : v && v.id)).filter(Boolean))) {
      const a = (M.i[it] = M.i[it] || []); if (a[a.length - 1] !== idx && !a.includes(idx)) a.push(idx);
    }
  }
}
/* where the containers are (type -> [[x, z], ...]) per map, for the wiki's "found in" lists */
const typeOf = {}; { const lc = (raw && raw.data && raw.data.lootContainers) || raw.lootContainers || {}; for (const [id, v] of Object.entries(Array.isArray(lc) ? Object.fromEntries(lc.map(c => [c.id, c])) : lc)) if (v && v.normalizedName) typeOf[id] = v.normalizedName; }
const cont = {};
for (const m of list) {
  const k = KEY[m && m.normalizedName]; if (!k) continue;
  const C = (cont[k] = cont[k] || { seen: new Set(), t: {} });
  for (const c of m.lootContainers || []) {
    const id = typeof c.lootContainer === 'string' ? c.lootContainer : c.lootContainer && c.lootContainer.id, ty = typeOf[id] || (c.lootContainer && c.lootContainer.normalizedName);
    if (!ty || !c.position) continue;
    const x = Math.round(c.position.x * 10) / 10, z = Math.round(c.position.z * 10) / 10, y = Math.round((c.position.y || 0) * 10) / 10, key = ty + '|' + x + ',' + z + ',' + y;
    if (C.seen.has(key)) continue; C.seen.add(key); (C.t[ty] = C.t[ty] || []).push([x, z, y]);
  }
}
const out = { t: Date.now(), n: spawns, maps: {} };
for (const [k, M] of Object.entries(maps)) if (M.p.length) out.maps[k] = { p: M.p, i: M.i, c: (cont[k] && cont[k].t) || {} };
if (!Object.keys(out.maps).length || spawns < 500) { console.log('too little data (' + spawns + ' spawns): keeping the old file'); process.exit(1); }
writeFileSync(OUT, JSON.stringify(out));
console.log('item spawns: ' + spawns + ' spawn points on ' + Object.keys(out.maps).length + ' maps, ' + (JSON.stringify(out).length / 1024).toFixed(0) + ' KB');
