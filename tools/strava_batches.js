// Plan putting index runs onto Strava in small batches. Strava has no bulk import (its API can't create routes),
// so each run is uploaded through Strava's route builder by hand or by a browser helper, ten at a time.
//
//   node tools/strava_batches.js [minKm] [maxKm] [batchSize]      plan the batches (defaults 4.5 6.0 10)
//   node tools/strava_batches.js done <runNo> <stravaRouteUrlOrId>  record a run as on Strava
//   node tools/strava_batches.js publish                           write site/data/strava.json for the site's links
//
// Writes strava-import/ (ignored by git: it tracks one person's Strava account):
//   plan.json          every run, its batch, the name to give it on Strava, and its status ("todo" / "done" + Strava id)
//   batch-NN/*.gpx     the GPX files for each batch, named and marked as running routes
// Running it again keeps what's already marked done, and only adds runs that aren't in the plan yet.
const { Engine } = require('../site/engine.js');
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), OUT = path.join(ROOT, 'strava-import');
const PLAN = path.join(OUT, 'plan.json'), LINKS = path.join(ROOT, 'site/data/strava.json');

// ---- done / publish
if (process.argv[2] === 'done') {
  const plan = JSON.parse(fs.readFileSync(PLAN)), no = +process.argv[3], id = (String(process.argv[4] || '').match(/(\d{6,})/) || [])[1];
  const r = plan.runs.find(x => x.no === no);
  if (!r || !id) { console.error('usage: done <runNo in the plan> <Strava route URL or id>'); process.exit(1); }
  Object.assign(r, { status: 'done', strava_id: id, strava_url: 'https://www.strava.com/routes/' + id, added: new Date().toISOString().slice(0, 10) });
  fs.writeFileSync(PLAN, JSON.stringify(plan, null, 1));
  console.log(`No. ${no} -> ${r.strava_url}`); process.exit(0);
}
if (process.argv[2] === 'publish') {
  const plan = JSON.parse(fs.readFileSync(PLAN)), links = fs.existsSync(LINKS) ? JSON.parse(fs.readFileSync(LINKS)) : { routes: {} };
  for (const r of plan.runs) if (r.status === 'done' && r.strava_id) links.routes[r.no] = r.strava_id;
  links.v = 1; links.updated = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(LINKS, JSON.stringify(links));
  console.log(`site/data/strava.json: ${Object.keys(links.routes).length} runs linked to Strava`); process.exit(0);
}

const E = Engine(require(path.join(ROOT, 'site/data/graph.json')));
const CAT = require(path.join(ROOT, 'site/data/catalogue.json')).runs;
const [lo, hi, size] = [+(process.argv[2] || 4.5), +(process.argv[3] || 6.0), +(process.argv[4] || 10)];
const SITE = 'https://elliottrw.github.io/ripon-run-finder/';

const old = fs.existsSync(PLAN) ? JSON.parse(fs.readFileSync(PLAN)) : { runs: [] };
const done = new Map(old.runs.filter(r => r.status === 'done').map(r => [r.no, r]));
// runs planned earlier for another distance range stay as they are (done or not), so ranges can be queued one after another
const inRange = r => round1(r.km) >= lo && round1(r.km) <= hi;
const kept = old.runs.filter(r => r.status === 'done' || !inRange(r));

// hand-checked club routes first, then runs that are good after dark, then the rest; each group by distance
const pick = CAT.filter(r => !r.retired && inRange(r))
  .sort((a, b) => rank(a) - rank(b) || a.km - b.km || a.no - b.no);
function round1(x) { return Math.round(x * 10) / 10; }
function rank(r) { return r.name ? 0 : r.night ? 1 : 2; }

const xmlEsc = t => String(t).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
// keep runs already done in their batch; new ones fill the batches after the last one used
const runs = [];
let batch = Math.max(0, ...kept.map(r => r.batch)), inBatch = size;
for (const r of pick) {
  const d = done.get(r.no);
  if (d) { runs.push(d); continue; }
  if (inBatch >= size) { batch++; inBatch = 0; }
  inBatch++;
  const label = r.name ? ' · ' + r.name.replace(/^\d+ /, '') : r.via && r.via.length ? ' · ' + r.via[0].replace(/, Fountains Abbey$/, '') : '';
  // public routes: a full name people can search for, and a description that links back to the run
  runs.push({ no: r.no, batch, km: round1(r.km), dir: r.dir, night: r.night,
    strava_name: `Ripon Run Finder No. ${r.no} · ${round1(r.km).toFixed(1)} km ${r.dir}${label}`,
    strava_desc: `${round1(r.km).toFixed(1)} km loop from the Jack Laugher Leisure Centre, Ripon${r.night ? ', on lit streets (fine after dark)' : ''}. Planned with Ripon Run Finder: ${SITE}#run=${r.no}`,
    file: `batch-${String(batch).padStart(2, '0')}/ripon-run-${r.no}.gpx`, status: 'todo' });
}
// a run already done, or planned for another range, stays in the plan even when this range doesn't cover it
for (const d of kept) if (!runs.some(x => x.no === d.no)) runs.push(d);
runs.sort((a, b) => a.batch - b.batch || 0);

// GPX files for every run still to do
for (const r of runs.filter(x => x.status !== 'done')) {
  const c = CAT.find(x => x.no === r.no), dec = E.fromCode(c.code);
  if (!dec) { r.status = 'skip'; r.why = "doesn't fit today's map"; continue; }
  const pts = E.coords(dec.hs).map(p => `<trkpt lat="${p[0].toFixed(6)}" lon="${p[1].toFixed(6)}"/>`).join('');
  const desc = `${r.km.toFixed(1)} km loop planned by Ripon Run Finder. Open it again: ${SITE}#run=${r.no}`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Ripon Run Finder" xmlns="http://www.topografix.com/GPX/1/1"><metadata><name>${xmlEsc(r.strava_name)}</name><desc>${xmlEsc(desc)}</desc></metadata><trk><name>${xmlEsc(r.strava_name)}</name><desc>${xmlEsc(desc)}</desc><type>running</type><trkseg>${pts}</trkseg></trk></gpx>\n`;
  fs.mkdirSync(path.join(OUT, path.dirname(r.file)), { recursive: true });
  fs.writeFileSync(path.join(OUT, r.file), xml);
}
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(PLAN, JSON.stringify({ range: [lo, hi], batchSize: size, updated: new Date().toISOString().slice(0, 10), runs }, null, 1));

const batches = [...new Set(runs.map(r => r.batch))];
console.log(`${runs.length} runs from ${lo} to ${hi} km in ${batches.length} batches of up to ${size}; ${runs.filter(r => r.status === 'done').length} done`);
for (const b of batches) {
  const rs = runs.filter(r => r.batch === b), left = rs.filter(r => r.status === 'todo').length;
  console.log(`batch ${String(b).padStart(2)}: ${left ? left + ' to do' : 'done'} | ${rs.map(r => `No. ${r.no} (${r.km.toFixed(1)}${r.night ? ', dark' : ''})`).join(', ')}`);
}
