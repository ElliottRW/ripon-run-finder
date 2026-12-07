/* Ripon Run Finder: page logic. Routing happens in worker.js so the page never freezes. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const form = $('filters'), go = $('go');
  let ready = false, results = [], idx = 0, seen = new Set(), sid = 0, filling = false, opened = null, qid = 0, startLL = null, customStart = null, tapMode = false, pending = null;

  // ---------- tabs: "Find a run", "All runs", "Treadmill" and "How it works". #run=57 or #r=<code> opens one run.
  function linkTarget() {
    let h = location.hash; try { h = decodeURIComponent(h); } catch (e) {}
    const m = /^#run=(\d+)$/.exec(h), c = /^#r=([?-~]+\.\d+)$/.exec(h);
    return m ? { no: +m[1] } : c ? { code: c[1] } : null;
  }
  function showTab() {
    if (location.hash.startsWith('#saved=')) { importSaved(location.hash); return; }
    const tab = location.hash === '#how' ? 'how' : location.hash === '#runs' ? 'runs' : location.hash === '#treadmill' ? 'tread' : 'find';
    $('howPanel').hidden = tab !== 'how'; $('runsPanel').hidden = tab !== 'runs'; $('treadPanel').hidden = tab !== 'tread'; $('find').hidden = tab !== 'find';
    for (const [id, t] of [['tabFind', 'find'], ['tabRuns', 'runs'], ['tabTread', 'tread'], ['tabHow', 'how']]) { $(id).classList.toggle('on', tab === t); $(id).toggleAttribute('aria-current', tab === t); }
    if (tab === 'runs') { window.scrollTo(0, 0); showIndex(); }
    else if (tab === 'how' || tab === 'tread') window.scrollTo(0, 0);
    else { setTimeout(() => map.invalidateSize(), 0); const t = linkTarget(); if (t && ready) openRun(t); }
  }
  const toFind = e => { e.preventDefault(); history.pushState(null, '', location.pathname + location.search); showTab(); };
  $('tabFind').addEventListener('click', toFind);
  document.querySelectorAll('#howPanel .back, #treadPanel .back').forEach(a => a.addEventListener('click', toFind));

  // ---------- treadmill: "500m @ 4:25" (pace per km) -> "500m @ 13.6 km/h". Treadmills step in 0.1 km/h.
  (function treadmill() {
    const kmh = secs => Math.round(36000 / secs) / 10;              // pace (s per km) -> nearest 0.1 km/h
    const mmss = secs => { const t = Math.round(secs); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); };
    // read "500m @ 4:25", "4 x 400m @ 4.10/km", "1km at 5:00" or just "4:25": what's before the pace is kept as written
    function read(txt) {
      const t = (txt || '').trim(); if (!t) return null;
      let m = /^(.*?)(?:@|\bat\b)?\s*(\d{1,2})\s*[:.'’]\s*(\d{1,2})\s*(?:min)?\s*(?:\/|per)?\s*(?:km|k)?\s*$/i.exec(t), p = 0;
      if (m && +m[3] < 60) p = +m[2] * 60 + +m[3];
      else if ((m = /^(.*?)(?:@|\bat\b)\s*(\d{1,2})\s*(?:min)?\s*(?:\/|per)?\s*(?:km|k)?\s*$/i.exec(t))) p = +m[2] * 60;
      if (!p || p < 120 || p > 1200) return null;
      const what = m[1].replace(/(?:@|\bat\b|\s)+$/i, '').trim();
      // distance, for the time it takes: "500m", "1.5km", or a bare number of metres
      const d = /(\d+(?:\.\d+)?)\s*(km|k|m)\b/i.exec(what) || /^(\d{2,5})$/.exec(what);
      const metres = d ? (/k/i.test(d[2] || '') ? +d[1] * 1000 : +d[1]) : 0;
      return { what, p, v: kmh(p), metres };
    }
    const tesc = x => String(x).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
    const tread = r => `${r.what ? tesc(r.what) + ' @ ' : ''}<b>${r.v.toFixed(1)} km/h</b>`;
    const plain = r => `${r.what ? r.what + ' @ ' : ''}${r.v.toFixed(1)} km/h`;
    // a pasted session: one interval per line (also split on ";"), without bullets or numbering like "1." or "-"
    const lines = txt => (txt || '').split(/\r?\n|;/).map(x => x.replace(/^\s*(?:[-•*–·]|\d+[.)])\s+/, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
    function show() {
      const ls = lines($('tIn').value), rs = ls.map(read);
      $('tOut').innerHTML = ls.map((l, i) => rs[i] ? `<li>${tread(rs[i])}</li>` : `<li class="note">${tesc(l)} <small>(kept as a note)</small></li>`).join('');
      const notes = [], r = rs[0];
      if (ls.length === 1 && r) {
        const got = 3600 / r.v;
        if (r.v > 25) notes.push("That's faster than the treadmill's top speed of 25 km/h.");
        else if (Math.abs(got - r.p) >= 0.5) notes.push(`${r.v.toFixed(1)} km/h is ${mmss(got)} per km, the nearest the treadmill can do.`);
        if (r.metres >= 50 && r.metres <= 42195) notes.push(`${r.metres >= 1000 ? r.metres / 1000 + ' km' : r.metres + ' m'} takes about ${mmss(r.metres / 1000 * r.p)}.`);
      } else if (ls.length > 1) {
        const n = rs.filter(Boolean).length, fast = rs.filter(x => x && x.v > 25).length;
        notes.push(`${n} interval${n === 1 ? '' : 's'}${ls.length - n ? `, ${ls.length - n} note${ls.length - n === 1 ? '' : 's'}` : ''}.`);
        if (fast) notes.push(`${fast} ${fast === 1 ? 'is' : 'are'} faster than the treadmill's top speed of 25 km/h.`);
      } else if (ls.length === 1) notes.push('No pace found. Write it like 500m @ 4:25 (a pace per km between 2:00 and 20:00), or add it as a note.');
      $('tNote').textContent = notes.join(' ');
      $('tAdd').textContent = ls.length > 1 ? `Add ${ls.length} lines to session` : 'Add to session';
    }
    $('tIn').addEventListener('input', show);
    // the example: shown under the label, and can be dropped into the box to try
    $('tTipBtn').addEventListener('click', () => { const open = $('tTip').hidden; $('tTip').hidden = !open; $('tTipBtn').setAttribute('aria-expanded', open); });
    $('tUseEx').addEventListener('click', () => { $('tIn').value = $('tEx').textContent; show(); $('tTip').hidden = true; $('tTipBtn').setAttribute('aria-expanded', 'false'); $('tIn').focus(); });
    // Enter adds what's in the box (Shift+Enter starts a new line)
    $('tIn').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('tForm').requestSubmit ? $('tForm').requestSubmit() : $('tAdd').click(); } });
    // the session: what was written (intervals and notes), kept in this browser
    let list = [];
    try { list = JSON.parse(localStorage.getItem('rrfTread') || '[]').map(x => typeof x === 'number' ? mmss(x) : x).filter(x => typeof x === 'string' && x.trim()); } catch (e) {}
    const store = () => { try { localStorage.setItem('rrfTread', JSON.stringify(list)); } catch (e) {} };
    function drawList() {
      $('tSession').hidden = !list.length;
      $('tList').innerHTML = list.map((w, i) => { const r = read(w);
        return `<tr${r ? '' : ' class="note"'}><td class="n">${i + 1}</td><td>${tesc(w)}</td><td>${r ? tread(r) : tesc(w)}</td><td><button type="button" class="x" data-i="${i}" aria-label="Remove line ${i + 1}">✕</button></td></tr>`; }).join('');
    }
    $('tForm').addEventListener('submit', e => {
      e.preventDefault();
      const ls = lines($('tIn').value); if (!ls.length) return;
      list.push(...ls); store(); drawList();
      $('tIn').value = ''; show(); $('tIn').focus();
    });
    $('tList').addEventListener('click', e => { if (e.target.classList.contains('x')) { list.splice(+e.target.dataset.i, 1); store(); drawList(); } });
    $('tClear').addEventListener('click', () => { if (confirm('Clear the whole session?')) { list = []; store(); drawList(); $('tShared').textContent = ''; } });
    // share the session (the iPhone share sheet can send it straight to Notes), or copy it where sharing isn't offered
    $('tShare').addEventListener('click', async () => {
      const text = 'Treadmill session\n' + list.map((w, i) => { const r = read(w); return `${i + 1}. ${r ? `${w}  →  ${plain(r)}` : w}`; }).join('\n');
      if (navigator.share) { try { await navigator.share({ title: 'Treadmill session', text }); $('tShared').textContent = ''; return; } catch (e) { if (e.name === 'AbortError') return; } }
      try { await navigator.clipboard.writeText(text); $('tShared').textContent = 'Copied. Paste it into Notes or a message.'; }
      catch (e) { $('tShared').textContent = "Couldn't copy here. Select the session above and copy it instead."; }
    });
    // quick table: 3:30 to 8:00 per km every 15 s, in two columns
    const rows = []; for (let p = 210; p <= 480; p += 15) rows.push(p);
    const half = Math.ceil(rows.length / 2);
    $('tTable').innerHTML = rows.slice(0, half).map((p, i) => { const q = rows[i + half];
      return `<tr><td>${mmss(p)}</td><td>${kmh(p).toFixed(1)}</td><td>${q ? mmss(q) : ''}</td><td>${q ? kmh(q).toFixed(1) : ''}</td></tr>`; }).join('');
    show(); drawList();
  })();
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
    search();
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
  const worker = new Worker('worker.js?v=18');
  worker.onmessage = ev => {
    const m = ev.data;
    if (m.type === 'progress') busy(true, m.stage, m.frac, m.eta);
    if (m.type === 'ready') {
      ready = true; startLL = m.start; go.disabled = false; go.textContent = 'Find runs';
      map.setMaxBounds(L.latLngBounds(m.bounds).pad(0.15)); map.setMinZoom(11);
      const t = linkTarget(); if (t) openRun(t); else search();
    }
    // more runs found in the background: add them to the end without moving off the current run
    if (m.type === 'more' && m.sid === sid) {
      results = results.concat(m.routes); filling = !m.done;
      if (!$('card').hidden) { runList(false); heading(); }
    }
    if (m.type === 'error') { busy(false); showEmpty('Sorry, the map data could not be loaded. Check your connection and reload the page. (' + m.error + ')'); }
    if (m.type === 'result' && m.id === qid) {
      busy(false); go.disabled = false;
      if (m.error) return showEmpty(m.error);
      if (m.retired) return showRetired(m.retired);
      results = m.routes; sid = m.sid; filling = !m.done; opened = m.opened ? { changed: m.changed } : null;
      $('openNote').hidden = !opened;
      if (opened) $('openNote').textContent = (results[0].no ? `Run No. ${results[0].no}, opened from its link. ` : 'Opened from a saved link. ') +
        (m.changed ? "The map has changed since it was saved, so a short part of it may differ slightly. " : '') + 'Press Find runs to search again.';
      if (!results.length) return showEmpty(opts().night
        ? "No after-dark loop that long. At night runs keep to lit streets with pavements, and around Ripon those make loops of up to about 9.5 km (about 7 km with as few crossings as possible). Try a shorter distance, or run a shorter loop twice."
        : 'No loop matched all of those filters. Try a different distance or direction, or relax the road crossings or surface.');
      idx = 0;
      $('empty').hidden = true; render();
      if (userAsked && window.matchMedia('(max-width: 860px)').matches) map.getContainer().scrollIntoView({ behavior: 'smooth', block: 'start' });
      userAsked = false;
    }
  };
  busy(true, 'Loading the street map', 0);
  worker.postMessage({ type: 'init' });

  // ---------- filters
  function opts() {
    const f = new FormData(form);
    return {
      km: rangeOn() ? +$('kmLo').value : +$('km').value, kmMax: rangeOn() && +$('kmHi').value > +$('kmLo').value ? +$('kmHi').value : 0,
      night: f.get('when') === 'night', cross: f.get('cross'), surface: f.get('surface'),
      dir: $('dir').value, stiles: $('stiles').checked ? 'avoid' : 'ok', quiet: $('quiet').checked
    };
  }
  const rangeOn = () => $('kmRange').checked;
  const kmTxt = v => (+v).toFixed(1).replace('.0', '');
  const pace = () => +$('pace').value;
  const fmtT = m => { const s = Math.round(m / 1000 * pace()); const h = Math.floor(s / 3600), mm = Math.floor(s % 3600 / 60); return h ? `${h} h ${mm} min` : `${mm} min`; };
  function syncUI() {
    // a range: keep the shortest no longer than the longest, whichever slider was moved
    if (+$('kmLo').value > +$('kmHi').value) { if (document.activeElement === $('kmHi')) $('kmLo').value = $('kmHi').value; else $('kmHi').value = $('kmLo').value; }
    const lo = +$('kmLo').value, hi = +$('kmHi').value, rng = rangeOn();
    $('rangeBox').hidden = !rng; $('rangeHint').hidden = !rng; $('km').disabled = rng;
    $('kmLoOut').textContent = kmTxt(lo) + ' km'; $('kmHiOut').textContent = kmTxt(hi) + ' km';
    $('kmOut').textContent = rng && hi > lo
      ? `${kmTxt(lo)} to ${kmTxt(hi)} km · about ${fmtT(lo * 1000).replace(/ min$/, fmtT(hi * 1000).includes('h') ? ' min' : '')} to ${fmtT(hi * 1000)}`
      : kmTxt(rng ? lo : $('km').value) + ' km · about ' + fmtT((rng ? lo : $('km').value) * 1000);
    const night = form.elements.when.value === 'night';
    $('nightHint').hidden = !night;
    form.querySelectorAll('input[name=surface]').forEach(i => { i.disabled = night; });
    try { localStorage.setItem('rrf', JSON.stringify(Object.assign(opts(), { km: +$('km').value, range: rng, kmLo: lo, kmHi: hi, pace: pace(), start: $('start').value }))); } catch (e) {}
  }
  try {
    const s = JSON.parse(localStorage.getItem('rrf') || 'null');
    if (s) {
      $('km').value = s.km; form.elements.when.value = s.night ? 'night' : 'day'; form.elements.cross.value = s.cross;
      form.elements.surface.value = s.surface === 'road' && s.night ? 'mixed' : s.surface; $('dir').value = s.dir;
      $('stiles').checked = s.stiles === 'avoid'; $('quiet').checked = s.quiet; if (s.pace) $('pace').value = s.pace;
      if (s.start && s.start !== 'map') $('start').value = s.start;
      if (s.kmLo) { $('kmLo').value = s.kmLo; $('kmHi').value = s.kmHi; $('kmRange').checked = !!s.range; $('kmRange').dataset.set = '1'; }
    }
  } catch (e) {}
  // ticking the range starts it from the distance already picked, up to 2 km further
  $('kmRange').addEventListener('change', () => {
    if (rangeOn() && !$('kmRange').dataset.set) { $('kmLo').value = $('km').value; $('kmHi').value = Math.min(15, +$('km').value + 2); }
    $('kmRange').dataset.set = '1'; syncUI();
  });
  form.addEventListener('input', syncUI); syncUI();
  $('start').addEventListener('change', () => {
    const v = $('start').value;
    if (v === 'map') { tapMode = true; $('tapHint').hidden = false; map.getContainer().scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    else { tapMode = false; $('tapHint').hidden = true; customStart = null; if (startMarker) { startMarker.remove(); startMarker = null; } }
  });
  let userAsked = false;
  form.addEventListener('submit', e => { e.preventDefault(); userAsked = true; search(); });

  function search() {
    if (!ready) return;
    if (linkTarget()) history.replaceState(null, '', location.pathname + location.search);
    const v = $('start').value;
    if (v === 'map' && !customStart) { tapMode = true; $('tapHint').hidden = false; return; }
    const start = v === 'lc' ? 'lc' : v === 'map' ? customStart : v.split(',').map(Number);
    qid++; go.disabled = true; busy(true, 'Finding runs', 0);
    worker.postMessage({ type: 'query', id: qid, opts: opts(), start });
  }
  function openRun(t) {
    if (!ready) return;
    qid++; go.disabled = true; busy(true, t.no ? `Opening run No. ${t.no}` : 'Opening the run', 0.5);
    worker.postMessage(Object.assign({ type: 'open', id: qid, opts: opts() }, t));
  }

  // ---------- results
  function showEmpty(msg) { $('card').hidden = true; layer.clearLayers(); const e = $('empty'); e.textContent = msg; e.hidden = false; }
  const km = m => (m / 1000).toFixed(1) + ' km';
  const pct = (a, b) => Math.round(100 * a / b) + '%';
  // a retired run: drawn as it was, with the ruled-out stretches in red, and no way to follow or download it
  let retiredRun = null;
  function retiredMode(on) {
    for (const id of ['followBtn', 'gpx', 'saveBtn', 'stravaLink', 'dirsBox', 'chips']) $(id).hidden = on;
    for (const id of ['prev', 'next']) $(id).style.visibility = on ? 'hidden' : '';   // keep their space, so the title stays centred
    $('similarBtn').hidden = !on;
    $('card').classList.toggle('retired', on);
  }
  function showRetired(t) {
    retiredRun = t; results = []; opened = { retired: true };
    $('empty').hidden = true; layer.clearLayers(); retiredMode(true);
    L.polyline(t.shape, { color: '#fff', weight: 9 }).addTo(layer);
    L.polyline(t.shape, { color: '#9aa0a6', weight: 5, dashArray: '8 8' }).addTo(layer);
    t.bad.forEach(([a, b]) => L.polyline(t.shape.slice(a, b + 1), { color: '#e0301e', weight: 7 }).addTo(layer));
    pin(t.shape[0], '#16181d', 18).bindPopup('Start and finish').addTo(layer);
    map.fitBounds(L.latLngBounds(t.shape).pad(0.08));
    $('card').hidden = false;
    $('rTitle').textContent = `Run No. ${t.no} · retired`;
    $('rSub').textContent = [t.name ? t.name.replace(/^\d+ /, '') : '', `${t.km.toFixed(1)} km`, t.on ? `retired ${t.on}` : ''].filter(Boolean).join(' · ');
    $('runList').hidden = true; $('runKey').textContent = '';
    $('openNote').hidden = false;
    $('openNote').textContent = "This run has been retired, so it can't be followed or downloaded. It's shown as it was, so you can still see it.";
    const notes = t.why.length
      ? t.why.map(w => [`Part of it is on ${w.road}: ${w.why}. That stretch is shown in red.`, true])
      : [[`A road or path it used is no longer on the map${t.bad.length ? ' (shown in red)' : ''}.`, true]];
    notes.push(['Find a similar run to get one of the same length, heading the same way, that keeps off it.', false]);
    $('notes').innerHTML = notes.map(([x, w]) => `<li class="${w ? 'w' : ''}">${esc(x)}</li>`).join('');
  }
  $('similarBtn').onclick = () => {
    const t = retiredRun; if (!t) return;
    $('km').value = Math.max(2, Math.min(15, Math.round(t.km * 2) / 2)); $('dir').value = t.dir || 'any'; $('kmRange').checked = false;
    syncUI(); userAsked = true; search();
  };

  function render() {
    retiredMode(false); retiredRun = null; $('saveNote').hidden = true;
    const r = results[idx], o = opts();
    runList(true);
    seen.add(r.id);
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
    const xi = { sig: '🚦', zeb: '', mark: '', unc: '!', fast: '!' };
    r.cross.filter(c => !c.ends || c.kind === 'fast').forEach(c => {
      L.marker(c.ll, { icon: L.divIcon({ className: 'xicon ' + c.kind, html: xi[c.kind] }), title: crossText(c) }).bindPopup(crossText(c)).addTo(layer);
    });
    r.stileLL.forEach(ll => L.marker(ll, { icon: L.divIcon({ className: 'xicon stile', html: '' }), title: 'Stile' }).bindPopup('Stile').addTo(layer));
    pin(line[0], '#16181d', 18).bindPopup('Start and finish').addTo(layer);
    map.fitBounds(L.latLngBounds(line).pad(0.08));

    $('card').hidden = false;
    heading();
    $('prev').disabled = idx === 0; $('next').disabled = idx === results.length - 1;
    const mid = r.cross.filter(c => !c.ends);
    const noLights = mid.filter(c => c.kind === 'unc' || c.kind === 'fast').length;
    const chips = [];
    chips.push(o.night ? [`Lit or town streets ${pct(r.lit, r.len)}`, r.unknown + r.unlit < 0.05 * r.len ? 'good' : ''] : [`Off-road ${pct(r.off, r.len)}`, '']);
    if (o.night) chips.push([`Lighting recorded ${pct(r.tagged, r.len)}`, '']);
    const nz = mid.filter(c => c.kind === 'zeb').length;
    if (nz) chips.push([nz === 1 ? '1 zebra crossing' : `${nz} zebra crossings`, 'good']);
    const nl = mid.filter(c => c.kind === 'sig').length;
    chips.push([nl === 1 ? '1 set of lights' : `${nl} sets of lights`, '']);
    chips.push([noLights ? `${noLights} crossing${noLights > 1 ? 's' : ''} with no crossing point` : 'Every crossing has a crossing point', noLights ? 'bad' : 'good']);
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
    if (c.kind === 'zeb') return `Zebra crossing on ${c.road}${at}.`;
    if (c.kind === 'mark') return `Marked crossing point on ${c.road}${at}. No zebra or lights, so wait for a gap.`;
    if (c.kind === 'fast') return `Crosses ${c.road} with no crossing point where traffic is fast${at}. Take care.`;
    return `Crosses ${c.road} with no crossing point${at}.`;
  }
  const esc = s => String(s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  // numbered list of every run for these filters; a tick marks ones already looked at
  function heading() {
    const r = results[idx];
    const num = r.no ? `No. ${r.no}` : '';
    $('rTitle').textContent = r.name ? r.name.replace(/^\d+ /, '') : opened ? (num ? `Run ${num}` : 'Saved run') : `Run ${idx + 1} of ${results.length}`;
    $('rSub').textContent = [r.name && !opened ? `Run ${idx + 1} of ${results.length}` : '', r.name || !opened ? num : '', km(r.len), `about ${fmtT(r.len)}`].filter(Boolean).join(' · ');
    $('next').disabled = idx === results.length - 1;
    const sid = r.no && STRAVA[r.no];
    $('stravaLink').hidden = !sid; if (sid) $('stravaLink').href = 'https://www.strava.com/routes/' + sid;
    const sv = isSaved(r); $('saveBtn').textContent = sv ? '★ Saved' : '☆ Save'; $('saveBtn').setAttribute('aria-pressed', sv);
  }
  function runList(follow) {
    $('runList').hidden = !!opened;
    if (opened) { $('runKey').textContent = ''; return; }
    $('runList').innerHTML = results.map((r, i) => {
      const was = seen.has(r.id) && i !== idx;
      return `<button type="button" class="rpill${i === idx ? ' cur' : ''}${was ? ' seen' : ''}" data-i="${i}" aria-label="Run ${i + 1}, ${km(r.len)}${was ? ', looked at' : ''}"${i === idx ? ' aria-current="true"' : ''}>${was ? '✓ ' : ''}${i + 1}</button>`;
    }).join('');
    const box = $('runList'), cur = box.querySelector('.cur');
    if (cur && follow) box.scrollTop += cur.getBoundingClientRect().top - box.getBoundingClientRect().top - 40; // keep the current run in view
    const nSeen = results.filter((r, i) => seen.has(r.id) && i !== idx).length;
    const n = results.length, s = n === 1 ? '' : 's';
    $('runKey').innerHTML = (filling ? `<i class="minispin" aria-hidden="true"></i>Finding more runs: ${n} so far` : `All ${n} different run${s} for these filters`) +
      (nSeen ? ` · ✓ = looked at` : '');
  }
  $('runList').addEventListener('click', e => { const b = e.target.closest('.rpill'); if (b) { idx = +b.dataset.i; render(); } });
  // ---------- runs that are also on Strava, as public routes: run number -> Strava route id
  let STRAVA = {};
  fetch('data/strava.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : { routes: {} }).then(j => { STRAVA = j.routes || {}; if (results[idx]) heading(); if (CAT && !$('runsPanel').hidden) renderIndex(); }).catch(() => {});

  // ---------- coming back to a run: its number (runs in the index) or a link with its code (any run)
  const runLink = r => location.origin + location.pathname + (r.no ? '#run=' + r.no : '#r=' + encodeURIComponent(r.code));
  const savedKey = r => r.no ? 'n' + r.no : 'c' + r.code;
  function savedList() { try { return JSON.parse(localStorage.getItem('rrf-saved') || '[]'); } catch (e) { return []; } }
  function isSaved(r) { const k = savedKey(r); return savedList().some(x => x.k === k); }
  function viaText(r) {   // the two longest named streets, paths or walks, for a label
    const seg = {}; r.dirs.forEach(d => { const nm = d.txt.replace(/^.* onto /, '').replace(/^Start on /, ''); if (!/^(footpath|track|lane|Leisure centre)$/.test(nm)) seg[nm] = (seg[nm] || 0) + d.len; });
    return Object.entries(seg).sort((a, b) => b[1] - a[1]).slice(0, 2).map(x => x[0].replace(/, Fountains Abbey$/, '')).join(' and ');
  }
  // Saved runs live in this browser on this phone only (there's no server to keep them). Save says so, shows the
  // run's number (which works anywhere), asks the browser to keep the data, and the saved list can be backed up as a link.
  function storeSaved(list) {
    try { localStorage.setItem('rrf-saved', JSON.stringify(list)); return localStorage.getItem('rrf-saved') === JSON.stringify(list); } catch (e) { return false; }
  }
  let askedPersist = false;
  function keepData() {
    if (askedPersist || !navigator.storage || !navigator.storage.persist) return;
    askedPersist = true; navigator.storage.persist().catch(() => {});
  }
  $('saveBtn').onclick = () => {
    const r = results[idx]; if (!r) return;
    const k = savedKey(r); let list = savedList(); const was = list.some(x => x.k === k);
    if (was) list = list.filter(x => x.k !== k);
    else list.unshift({ k, no: r.no || 0, code: r.code, km: +(r.len / 1000).toFixed(1), name: r.name ? r.name.replace(/^\d+ /, '') : '', via: viaText(r), at: new Date().toISOString().slice(0, 10) });
    const ok = storeSaved(list);
    if (!was && ok) keepData();
    const note = $('saveNote'); note.hidden = false; note.classList.toggle('w', !ok);
    note.textContent = !ok ? "This browser won't let the site save anything (private browsing can do this). Use Share link to keep the run instead."
      : was ? 'Removed from your saved runs.'
      : (r.no ? `Saved in this browser on this phone. It's run No. ${r.no}: that number works anywhere, on any phone, for good.`
              : "Saved in this browser on this phone. This run hasn't got a number, so use Share link to keep it anywhere else.");
    heading();
  };
  async function share(url, title, btn, label) {
    try {
      if (navigator.share && matchMedia('(pointer: coarse)').matches) { await navigator.share({ title, url }); return; }
      await navigator.clipboard.writeText(url); btn.textContent = 'Link copied';
    } catch (e) { if (e && e.name === 'AbortError') return; window.prompt('Copy this link:', url); }
    setTimeout(() => { btn.textContent = label; }, 2000);
  }
  $('linkBtn').onclick = () => {
    const r = results[idx]; if (!r) return;
    share(runLink(r), r.no ? `Ripon run No. ${r.no}` : 'Ripon run', $('linkBtn'), 'Share link');
  };
  // one link holding every saved run: numbers as they are, other runs as their codes
  $('backupBtn').onclick = () => {
    const list = savedList(); if (!list.length) return;
    const url = location.origin + location.pathname + '#saved=' + list.map(x => x.no ? String(x.no) : encodeURIComponent(x.code)).join(',');
    share(url, 'My saved Ripon runs', $('backupBtn'), 'Copy my saved runs');
  };
  // opening a #saved= link adds its runs to this browser's saved list
  async function importSaved(h) {
    const items = h.slice('#saved='.length).split(',').map(x => { try { return decodeURIComponent(x); } catch (e) { return ''; } }).filter(Boolean);
    let list = savedList(), added = 0;
    if (!CAT) { try { CAT = (await (await fetch('data/catalogue.json?v=3')).json()).runs; } catch (e) {} }
    const today = new Date().toISOString().slice(0, 10);
    for (const it of items) {
      let x;
      if (/^\d+$/.test(it)) {
        const c = CAT && CAT.find(r => r.no === +it);
        x = { k: 'n' + it, no: +it, code: c ? c.code : '', km: c ? +c.km.toFixed(1) : 0, name: c && c.name ? c.name.replace(/^\d+ /, '') : '', via: c ? c.via.map(v => v.replace(/, Fountains Abbey$/, '')).join(' and ') : '', at: today };
      } else if (/^[?-~]+\.\d+$/.test(it)) {
        x = { k: 'c' + it, no: 0, code: it, km: +(+it.split('.').pop() / 1000).toFixed(1), name: '', via: '', at: today };
      } else continue;
      if (!list.some(y => y.k === x.k)) { list.push(x); added++; }
    }
    const ok = storeSaved(list); if (ok && added) keepData();
    history.replaceState(null, '', location.pathname + location.search + '#runs');
    showTab();
    const n = $('savedMsg'); n.hidden = false; n.classList.toggle('w', !ok);
    n.textContent = !ok ? "This browser won't let the site save anything (private browsing can do this), so the runs from that link couldn't be added."
      : added ? `Added ${added} run${added > 1 ? 's' : ''} from the link to your saved runs.` : 'Those runs were already in your saved list.';
  }

  // ---------- All runs: the numbered run index, plus runs saved on this phone
  let CAT = null;
  async function showIndex() {
    renderSaved();
    if (!CAT) {
      $('idxCount').textContent = 'Loading the run index…';
      try { CAT = (await (await fetch('data/catalogue.json?v=3')).json()).runs; } catch (e) { $('idxCount').textContent = 'Sorry, the run index could not be loaded.'; return; }
    }
    renderIndex();
  }
  function renderSaved() {
    const list = savedList();
    $('savedWrap').hidden = !list.length && $('savedMsg').hidden;
    $('savedList').innerHTML = list.map(x => `<li><a href="${x.no ? '#run=' + x.no : '#r=' + encodeURIComponent(x.code)}" class="idxrow"><b>${x.no ? 'No. ' + x.no : 'Saved run'}</b><span>${x.km} km${x.name ? ' · ' + esc(x.name) : ''}${x.via ? ' · ' + esc(x.via) : ''}</span><small>saved ${x.at}</small></a><button type="button" class="unsave" data-k="${esc(x.k)}" aria-label="Remove from saved">✕</button></li>`).join('');
  }
  $('savedList').addEventListener('click', e => {
    const b = e.target.closest('.unsave'); if (!b) return;
    try { localStorage.setItem('rrf-saved', JSON.stringify(savedList().filter(x => x.k !== b.dataset.k))); } catch (er) {}
    renderSaved();
  });
  const DIRNAME = { N: 'north', NE: 'north-east', E: 'east', SE: 'south-east', S: 'south', SW: 'south-west', W: 'west', NW: 'north-west' };
  function renderIndex() {
    const f = $('idxFilters'), dist = f.elements.idxKm.value, dir = f.elements.idxDir.value;
    const [lo, hi] = dist === 'any' ? [0, 99] : dist.split('-').map(Number);
    const rows = CAT.filter(r => !r.retired && r.km >= lo && r.km < hi && (dir === 'any' || r.dir === dir) &&
      (!f.elements.idxNight.checked || r.night) && (!f.elements.idxTrail.checked || r.off >= 33) && (!f.elements.idxStiles.checked || !r.stiles) &&
      (!f.elements.idxStrava.checked || STRAVA[r.no]));
    if (f.elements.idxSort.value === 'km') rows.sort((a, b) => a.km - b.km || a.no - b.no);
    $('idxCount').textContent = `${rows.length} of ${CAT.filter(r => !r.retired).length} runs`;
    $('idxList').innerHTML = rows.map(r => {
      const tags = [STRAVA[r.no] ? 'on Strava' : '', r.night ? 'good after dark' : '', r.x.zeb ? (r.x.zeb === 1 ? '1 zebra' : r.x.zeb + ' zebras') : '', r.stiles ? (r.stiles === 1 ? '1 stile' : r.stiles + ' stiles') : ''].filter(Boolean);
      return `<li><a href="#run=${r.no}" class="idxrow"><b>No. ${r.no}</b><span>${r.km.toFixed(1)} km · heads ${DIRNAME[r.dir]} · ${r.off}% off-road${r.name ? ' · ' + esc(r.name.replace(/^\d+ /, '')) : ''}</span><small>${esc(r.via.map(v => v.replace(/, Fountains Abbey$/, '')).join(' and '))}${tags.length ? ' · ' + tags.join(' · ') : ''}</small></a></li>`;
    }).join('') || '<li class="none">No runs in the index match those filters.</li>';
    const ret = CAT.filter(r => r.retired);
    $('idxRetired').hidden = !ret.length;
    $('idxRetiredList').innerHTML = ret.map(r => `<li><a href="#run=${r.no}" class="idxrow"><b>No. ${r.no}</b><span>${r.km ? r.km.toFixed(1) + ' km' : ''}${r.retiredOn ? ' · retired ' + r.retiredOn : ''}</span><small>${esc(r.retired)}</small></a></li>`).join('');
  }
  $('idxFilters').addEventListener('input', () => { if (CAT) renderIndex(); });
  $('idxFilters').addEventListener('submit', e => {
    e.preventDefault();
    const n = +$('idxGo').value; if (n > 0) location.hash = '#run=' + n;
  });

  $('prev').onclick = () => { if (idx > 0) { idx--; render(); } };
  $('next').onclick = () => { if (idx < results.length - 1) { idx++; render(); } };
  // GPX for a run: named with its number, marked as a running route (so Strava picks "Run" by itself),
  // with a link back to the run on this site
  const xmlEsc = t => String(t).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  function gpxFor(r) {
    const label = r.name ? r.name.replace(/^\d+ /, '') : '';
    const name = r.no ? `Ripon Run Finder No. ${r.no}${label ? ' - ' + label : ''}` : `Ripon Run Finder ${km(r.len)} run`;
    const desc = `${km(r.len)} loop planned by Ripon Run Finder. Open it again: ${runLink(r)}`;
    const pts = r.coords.map(p => `<trkpt lat="${p[0].toFixed(6)}" lon="${p[1].toFixed(6)}"/>`).join('');
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Ripon Run Finder" xmlns="http://www.topografix.com/GPX/1/1"><metadata><name>${xmlEsc(name)}</name><desc>${xmlEsc(desc)}</desc></metadata><trk><name>${xmlEsc(name)}</name><desc>${xmlEsc(desc)}</desc><type>running</type><trkseg>${pts}</trkseg></trk></gpx>\n`;
    return { xml, file: r.no ? `ripon-run-${r.no}.gpx` : `ripon-${(r.len / 1000).toFixed(1)}km-run.gpx` };
  }
  function downloadGpx(r) {
    const g = gpxFor(r);
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([g.xml], { type: 'application/gpx+xml' }));
    a.download = g.file; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    return g.file;
  }
  $('gpx').onclick = () => { if (results[idx]) downloadGpx(results[idx]); };

  // ---------- follow this run: live position on the route, next turn and progress.
  // The location is only used here in the page; nothing is saved or sent.
  const folLayer = L.layerGroup().addTo(map);
  const RAD = Math.PI / 180, MPD = 6371000 * RAD; // metres per degree of latitude
  const fmtD = m => m < 1000 ? `${Math.max(0, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1)} km`;
  const clock = ms => { const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), ss = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`; };
  let fol = null;

  function setTurn(main, sub, cls) {
    $('fTurn').textContent = main; $('fTurnDist').textContent = sub || '';
    $('fNext').className = 'fnext' + (cls ? ' ' + cls : '');
  }
  function say(t) {
    if (!$('fVoice').checked || !window.speechSynthesis) return;
    const u = new SpeechSynthesisUtterance(t); u.lang = 'en-GB'; speechSynthesis.cancel(); speechSynthesis.speak(u);
  }
  async function keepAwake() {
    try { if (fol && 'wakeLock' in navigator && !fol.lock) { fol.lock = await navigator.wakeLock.request('screen'); fol.lock.addEventListener('release', () => { if (fol) fol.lock = null; }); } } catch (e) {}
  }
  document.addEventListener('visibilitychange', () => { if (fol && document.visibilityState === 'visible') keepAwake(); });

  function startFollow() {
    const r = results[idx];
    if (!r) return;
    if (!('geolocation' in navigator) || !window.isSecureContext) { alert("This browser can't share your location with the page, so it can't follow the run."); return; }
    const kx = Math.cos(r.coords[0][0] * RAD) * MPD;
    fol = {
      r, kx, xy: r.coords.map(p => [p[1] * kx, p[0] * MPD]), prog: -1, t0: 0, auto: true, spoken: null, ll: null, finished: false, lock: null,
      done: L.polyline([], { color: '#16181d', weight: 5, opacity: 0.55, interactive: false }).addTo(folLayer), me: null, acc: null
    };
    document.body.classList.add('following');
    $('fNext').hidden = false; $('fBar').hidden = false; $('fCentre').hidden = true;
    $('fDone').textContent = '0.0 km'; $('fLeft').textContent = km(r.len); $('fTime').textContent = '0:00';
    setTurn('Finding your location…', 'Allow location if your phone asks');
    map.invalidateSize();
    fol.watch = navigator.geolocation.watchPosition(onFix, onFixErr, { enableHighAccuracy: true, maximumAge: 1000, timeout: 30000 });
    fol.tick = setInterval(() => { if (fol && fol.t0 && !fol.finished) $('fTime').textContent = clock(Date.now() - fol.t0); }, 1000);
    keepAwake();
    if ($('fVoice').checked) say('Following the run.');
  }
  function stopFollow() {
    if (!fol) return;
    navigator.geolocation.clearWatch(fol.watch); clearInterval(fol.tick);
    if (fol.lock) fol.lock.release().catch(() => {});
    if (window.speechSynthesis) speechSynthesis.cancel();
    fol = null; folLayer.clearLayers();
    document.body.classList.remove('following');
    $('fNext').hidden = true; $('fBar').hidden = true;
    map.invalidateSize();
    if (results[idx]) map.fitBounds(L.latLngBounds(results[idx].coords).pad(0.08));
  }

  // Where on the route is this point? Among the stretches close to it, take the first one at or
  // after the progress so far, so out-and-back sections and the shared start and finish work.
  function match(ll) {
    const { xy, r } = fol, cum = r.cum, px = ll[1] * fol.kx, py = ll[0] * MPD, segs = [];
    let best = Infinity;
    for (let i = 0; i + 1 < xy.length; i++) {
      const ax = xy[i][0], ay = xy[i][1], dx = xy[i + 1][0] - ax, dy = xy[i + 1][1] - ay, l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
      const d = Math.hypot(px - ax - t * dx, py - ay - t * dy);
      segs.push({ d, a: cum[i] + t * (cum[i + 1] - cum[i]) });
      if (d < best) best = d;
    }
    const near = segs.filter(s => s.d <= (fol.prog < 0 ? best + 10 : Math.max(best + 15, 30)));
    const first = list => list.reduce((p, s) => s.a < p.a ? s : p);
    if (fol.prog < 0) return first(near);
    const ahead = near.filter(s => s.a >= fol.prog - 60);
    return ahead.length ? first(ahead) : near.reduce((p, s) => s.a > p.a ? s : p);
  }
  function distTo(ll, p) { return Math.hypot((ll[1] - p[1]) * fol.kx, (ll[0] - p[0]) * MPD); }

  function onFix(pos) {
    if (!fol) return;
    const c = pos.coords, ll = [c.latitude, c.longitude], r = fol.r;
    fol.ll = ll;
    if (!fol.me) {
      fol.acc = L.circle(ll, { radius: c.accuracy, color: '#1a73e8', weight: 1, fillOpacity: 0.12, interactive: false }).addTo(folLayer);
      fol.me = L.circleMarker(ll, { radius: 9, color: '#fff', weight: 3, fillColor: '#1a73e8', fillOpacity: 1, interactive: false }).addTo(folLayer);
    } else { fol.me.setLatLng(ll); fol.acc.setLatLng(ll).setRadius(c.accuracy); }
    if (fol.auto) map.setView(ll, Math.max(map.getZoom(), 16), { animate: true });
    if (fol.finished) return;

    const m = match(ll), offAt = Math.max(40, Math.min(c.accuracy || 0, 80));
    if (m.d > offAt) {
      if (fol.prog < 0) setTurn('Head to the start', `${fmtD(distTo(ll, r.coords[0]))} away`);
      else {
        setTurn('Off the route', `${fmtD(m.d)} from the pink line. Head back to it.`, 'off');
        if (fol.spoken !== 'off') { fol.spoken = 'off'; say('You are off the route.'); }
      }
      return;
    }
    if (fol.prog < 0) { fol.t0 = Date.now(); say('On the route. Off you go.'); }
    fol.prog = m.a;
    if (fol.spoken === 'off') fol.spoken = null;

    // the part already run, drawn darker
    const cum = r.cum; let i = 0;
    while (i + 1 < cum.length && cum[i + 1] <= m.a) i++;
    const f = i + 1 < cum.length ? (m.a - cum[i]) / Math.max(1e-6, cum[i + 1] - cum[i]) : 0;
    const tip = i + 1 < cum.length ? [r.coords[i][0] + f * (r.coords[i + 1][0] - r.coords[i][0]), r.coords[i][1] + f * (r.coords[i + 1][1] - r.coords[i][1])] : r.coords[i];
    fol.done.setLatLngs(r.coords.slice(0, i + 1).concat([tip]));

    const left = r.len - m.a;
    $('fDone').textContent = km(m.a); $('fLeft').textContent = km(left);
    if (left < 40 && m.a > 0.6 * r.len) {
      fol.finished = true;
      const t = clock(Date.now() - fol.t0);
      $('fTime').textContent = t; $('fLeft').textContent = '0.0 km'; $('fDone').textContent = km(r.len);
      setTurn('Finished!', `${km(r.len)} in ${t}`, 'fin'); say('Run finished. Well done.');
      return;
    }
    const nx = r.dirs.find((d, k) => k > 0 && d.at > m.a + 8);
    if (nx) {
      const togo = nx.at - m.a;
      setTurn(nx.txt, `in ${fmtD(togo)}`);
      if (togo <= 60 && fol.spoken !== nx) { fol.spoken = nx; say(`In ${fmtD(togo).replace(' m', ' metres')}, ${nx.txt}`); }
    } else setTurn('Carry on to the finish', `in ${fmtD(left)}`);
  }
  function onFixErr(e) {
    if (!fol) return;
    if (e.code === 1) setTurn('Location is blocked', 'Allow location for this website in your phone settings, then press Follow this run again.', 'off');
    else if (!fol.ll) setTurn('Still looking for your location…', 'This can take a minute outdoors.');
  }

  $('followBtn').onclick = startFollow;
  $('fStop').onclick = stopFollow;
  $('fCentre').onclick = () => { if (!fol) return; fol.auto = true; $('fCentre').hidden = true; if (fol.ll) map.setView(fol.ll, Math.max(map.getZoom(), 16)); };
  map.on('dragstart', () => { if (fol) { fol.auto = false; $('fCentre').hidden = false; } });
  document.addEventListener('keydown', e => { if (fol && e.key === 'Escape') stopFollow(); });
  showTab();   // last, once everything it uses is set up
})();
