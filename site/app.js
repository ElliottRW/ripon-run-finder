/* Ripon Run Finder: page logic. Routing happens in worker.js so the page never freezes. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const form = $('filters'), go = $('go');
  let ready = false, results = [], idx = 0, qid = 0, startLL = null, customStart = null, tapMode = false, pending = null;

  // ---------- tabs: "Find a run" and "How it works"
  function showTab() {
    const how = location.hash === '#how';
    $('howPanel').hidden = !how; $('find').hidden = how;
    $('tabHow').classList.toggle('on', how); $('tabFind').classList.toggle('on', !how);
    $('tabHow').toggleAttribute('aria-current', how); $('tabFind').toggleAttribute('aria-current', !how);
    if (how) window.scrollTo(0, 0); else setTimeout(() => map.invalidateSize(), 0);
  }
  $('tabFind').addEventListener('click', e => { e.preventDefault(); history.pushState(null, '', location.pathname + location.search); showTab(); });
  document.querySelector('#howPanel .back').addEventListener('click', e => { e.preventDefault(); history.pushState(null, '', location.pathname + location.search); showTab(); });
  window.addEventListener('hashchange', showTab); window.addEventListener('popstate', showTab);

  // ---------- map
  const map = L.map('map', { zoomControl: true, attributionControl: true }).setView([54.1305, -1.522], 13);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(map);
  const layer = L.layerGroup().addTo(map);
  if (window.ResizeObserver) new ResizeObserver(() => map.invalidateSize()).observe(map.getContainer());
  let startMarker = null;
  function pin(ll, color, size) {
    return L.marker(ll, { icon: L.divIcon({ className: '', html: `<div class="pin" style="width:${size}px;height:${size}px;background:${color}"></div>`, iconSize: [size, size], iconAnchor: [size / 2, size / 2] }), keyboard: false });
  }
  map.on('click', e => {
    if (!tapMode) return;
    customStart = [e.latlng.lat, e.latlng.lng]; tapMode = false; $('tapHint').hidden = true;
    if (startMarker) startMarker.remove();
    startMarker = pin(customStart, '#16181d', 18).addTo(map);
    search(false);
  });

  // ---------- busy overlay with progress and time left
  let busyT0 = 0;
  function busy(on, stage, frac, eta) {
    $('busy').hidden = !on; if (!on) return;
    if (stage) $('busyStage').textContent = stage;
    $('busyBar').style.width = Math.round(100 * Math.max(0, Math.min(1, frac || 0))) + '%';
    let t = '';
    if (eta != null && frac < 1) t = eta < 1500 ? 'about a second left' : `about ${Math.ceil(eta / 1000)} seconds left`;
    else if (frac != null) t = Math.round(100 * frac) + '%';
    $('busyEta').textContent = t;
  }

  // ---------- worker
  const worker = new Worker('worker.js?v=3');
  worker.onmessage = ev => {
    const m = ev.data;
    if (m.type === 'progress') busy(true, m.stage, m.frac, m.eta);
    if (m.type === 'ready') {
      ready = true; startLL = m.start; go.disabled = false; go.textContent = 'Find runs';
      map.setMaxBounds(L.latLngBounds(m.bounds).pad(0.15)); map.setMinZoom(11);
      search(false);
    }
    if (m.type === 'error') { busy(false); showEmpty('Sorry, the map data could not be loaded. Check your connection and reload the page. (' + m.error + ')'); }
    if (m.type === 'result' && m.id === qid) {
      busy(false); go.disabled = false;
      if (m.error) return showEmpty(m.error);
      results = m.routes; idx = 0;
      if (!results.length) return showEmpty('No loop matched all of those filters. Try a different distance or direction, or relax the road crossings or surface.');
      $('empty').hidden = true; render();
      if (userAsked && window.matchMedia('(max-width: 860px)').matches) map.getContainer().scrollIntoView({ behavior: 'smooth', block: 'start' });
      userAsked = false;
    }
  };
  showTab();
  busy(true, 'Loading the street map', 0);
  worker.postMessage({ type: 'init' });

  // ---------- filters
  function opts() {
    const f = new FormData(form);
    return {
      km: +$('km').value, night: f.get('when') === 'night', cross: f.get('cross'), surface: f.get('surface'),
      dir: $('dir').value, stiles: $('stiles').checked ? 'avoid' : 'ok', quiet: $('quiet').checked
    };
  }
  const pace = () => +$('pace').value;
  const fmtT = m => { const s = Math.round(m / 1000 * pace()); const h = Math.floor(s / 3600), mm = Math.floor(s % 3600 / 60); return h ? `${h} h ${mm} min` : `${mm} min`; };
  function syncUI() {
    $('kmOut').textContent = (+$('km').value).toFixed(1).replace('.0', '') + ' km · about ' + fmtT($('km').value * 1000);
    const night = form.elements.when.value === 'night';
    $('nightHint').hidden = !night;
    form.querySelectorAll('input[name=surface]').forEach(i => { i.disabled = night; });
    try { localStorage.setItem('rrf', JSON.stringify(Object.assign(opts(), { pace: pace(), start: $('start').value }))); } catch (e) {}
  }
  try {
    const s = JSON.parse(localStorage.getItem('rrf') || 'null');
    if (s) {
      $('km').value = s.km; form.elements.when.value = s.night ? 'night' : 'day'; form.elements.cross.value = s.cross;
      form.elements.surface.value = s.surface === 'road' && s.night ? 'mixed' : s.surface; $('dir').value = s.dir;
      $('stiles').checked = s.stiles === 'avoid'; $('quiet').checked = s.quiet; if (s.pace) $('pace').value = s.pace;
      if (s.start && s.start !== 'map') $('start').value = s.start;
    }
  } catch (e) {}
  form.addEventListener('input', syncUI); syncUI();
  $('start').addEventListener('change', () => {
    const v = $('start').value;
    if (v === 'map') { tapMode = true; $('tapHint').hidden = false; map.getContainer().scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    else { tapMode = false; $('tapHint').hidden = true; customStart = null; if (startMarker) { startMarker.remove(); startMarker = null; } }
  });
  let userAsked = false;
  form.addEventListener('submit', e => { e.preventDefault(); userAsked = true; search(false); });
  $('fresh').addEventListener('click', () => search(true));

  function search(fresh) {
    if (!ready) return;
    const v = $('start').value;
    if (v === 'map' && !customStart) { tapMode = true; $('tapHint').hidden = false; return; }
    const start = v === 'lc' ? 'lc' : v === 'map' ? customStart : v.split(',').map(Number);
    qid++; go.disabled = true; busy(true, 'Finding runs', 0);
    worker.postMessage({ type: 'query', id: qid, opts: opts(), start, fresh });
  }

  // ---------- results
  function showEmpty(msg) { $('card').hidden = true; layer.clearLayers(); const e = $('empty'); e.textContent = msg; e.hidden = false; }
  const km = m => (m / 1000).toFixed(1) + ' km';
  const pct = (a, b) => Math.round(100 * a / b) + '%';
  function render() {
    const r = results[idx], o = opts();
    worker.postMessage({ type: 'seen', idx });
    layer.clearLayers();
    const line = r.coords;
    L.polyline(line, { color: '#fff', weight: 9, opacity: 1 }).addTo(layer);
    L.polyline(line, { color: '#d90f5c', weight: 5, opacity: 1 }).addTo(layer);
    // km markers
    let k = 1;
    for (let i = 1; i < r.cum.length && k * 1000 < r.len - 200; i++) {
      if (r.cum[i] >= k * 1000) {
        const f = (k * 1000 - r.cum[i - 1]) / Math.max(1, r.cum[i] - r.cum[i - 1]);
        const ll = [line[i - 1][0] + f * (line[i][0] - line[i - 1][0]), line[i - 1][1] + f * (line[i][1] - line[i - 1][1])];
        L.marker(ll, { icon: L.divIcon({ className: 'kmicon', html: String(k) }), keyboard: false, interactive: false }).addTo(layer); k++; i--;
      }
    }
    const xi = { sig: '🚦', zeb: '', unc: '!', fast: '!' };
    r.cross.filter(c => !c.ends || c.kind === 'fast').forEach(c => {
      L.marker(c.ll, { icon: L.divIcon({ className: 'xicon ' + c.kind, html: xi[c.kind] }), title: crossText(c) }).bindPopup(crossText(c)).addTo(layer);
    });
    r.stileLL.forEach(ll => L.marker(ll, { icon: L.divIcon({ className: 'xicon stile', html: '' }), title: 'Stile' }).bindPopup('Stile').addTo(layer));
    pin(line[0], '#16181d', 18).bindPopup('Start and finish').addTo(layer);
    map.fitBounds(L.latLngBounds(line).pad(0.08));

    $('card').hidden = false;
    $('rTitle').textContent = r.name ? r.name.replace(/^\d+ /, '') : `Run ${idx + 1} of ${results.length}`;
    $('rSub').textContent = (r.name ? `Run ${idx + 1} of ${results.length} · ` : '') + `${km(r.len)} · about ${fmtT(r.len)}` + (r.old ? ' · shown before' : '');
    $('prev').disabled = idx === 0; $('next').disabled = idx === results.length - 1;
    const mid = r.cross.filter(c => !c.ends);
    const noLights = mid.filter(c => c.kind === 'unc' || c.kind === 'fast').length;
    const chips = [];
    chips.push(o.night ? [`Lit or town streets ${pct(r.lit, r.len)}`, r.unknown + r.unlit < 0.05 * r.len ? 'good' : ''] : [`Off-road ${pct(r.off, r.len)}`, '']);
    if (o.night) chips.push([`Lighting recorded ${pct(r.tagged, r.len)}`, '']);
    const nl = mid.filter(c => c.kind === 'sig').length;
    chips.push([nl === 1 ? '1 set of lights' : `${nl} sets of lights`, '']);
    chips.push([noLights ? `${noLights} crossing${noLights > 1 ? 's' : ''} without lights` : 'No crossings without lights', noLights ? 'bad' : 'good']);
    if (r.stiles) chips.push([`${r.stiles} stile${r.stiles > 1 ? 's' : ''}`, 'bad']);
    if (!o.night && r.green > 0.2 * r.len) chips.push([`Woods, parks or water ${pct(r.green, r.len)}`, 'good']);
    $('chips').innerHTML = chips.map(([t, c]) => `<span class="chip ${c}">${t}</span>`).join('');
    const notes = [];
    mid.forEach(c => notes.push([crossText(c), c.kind === 'unc' || c.kind === 'fast']));
    const ends = r.cross.filter(c => c.ends);
    if (ends.length) notes.push([`Crosses ${[...new Set(ends.map(c => c.road))].join(' and ')} near the start or finish.`, ends.some(c => c.kind === 'fast')]);
    if (r.fastLane > 100) notes.push([`${Math.round(r.fastLane / 10) * 10} m on country lanes with no pavement.`, true]);
    if (o.night && r.unknown > 50) notes.push([`${Math.round(r.unknown / 10) * 10} m of streets with no lighting record.`, true]);
    if (r.rep > 150) notes.push([`Runs ${Math.round(r.rep / 10) * 10} m of the route twice.`, false]);
    if (r.walks.length) notes.push(['Follows: ' + r.walks.slice(0, 4).join('; ') + '.', false]);
    if (r.source === 'new') notes.push(['Planned just now for these filters.', false]);
    if (r.source === 'curated') notes.push(['A hand-checked route, planned and reviewed in detail.', false]);
    if (!r.ok) notes.unshift([`Closest match: no loop met every filter, and this one misses because ${r.misses.join(', and ') || 'of its distance'}.`, true]);
    $('notes').innerHTML = notes.map(([t, w]) => `<li class="${w ? 'w' : ''}">${esc(t)}</li>`).join('');
    $('dirs').innerHTML = r.dirs.map(d => `<li><b>${km(d.at)}</b><span>${esc(d.txt)} <small>(${Math.round(d.len)} m)</small></span></li>`).join('') +
      `<li><b>${km(r.len)}</b><span>Finish</span></li>`;
  }
  function crossText(c) {
    const at = ` at ${km(c.at)}`;
    if (c.kind === 'sig') return `Traffic-light crossing on ${c.road}${at}.`;
    if (c.kind === 'zeb') return `Zebra or marked crossing on ${c.road}${at}.`;
    if (c.kind === 'fast') return `Crosses ${c.road} with no lights where traffic is fast${at}. Take care.`;
    return `Crosses ${c.road} with no lights${at}.`;
  }
  const esc = s => String(s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  $('prev').onclick = () => { if (idx > 0) { idx--; render(); } };
  $('next').onclick = () => { if (idx < results.length - 1) { idx++; render(); } };
  $('gpx').onclick = () => {
    const r = results[idx], name = `Ripon ${km(r.len)} run`;
    const pts = r.coords.map(p => `<trkpt lat="${p[0].toFixed(6)}" lon="${p[1].toFixed(6)}"/>`).join('');
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Ripon Run Finder" xmlns="http://www.topografix.com/GPX/1/1"><metadata><name>${name}</name></metadata><trk><name>${name}</name><trkseg>${pts}</trkseg></trk></gpx>\n`;
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([xml], { type: 'application/gpx+xml' }));
    a.download = `ripon-${(r.len / 1000).toFixed(1)}km-run.gpx`; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  };
})();
