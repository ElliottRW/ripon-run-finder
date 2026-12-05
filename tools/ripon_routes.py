#!/usr/bin/env python3
"""Ripon running route planner.

Everything is built from the OpenStreetMap extracts in data/ (downloaded 4 Dec 2026,
9.5 km around the leisure centre) and the rules in preferences.json. See README.md.

  python3 ripon_routes.py route --mode trail --via "Hell Wath" --via "Studley deer park" --name "Studley loop" --save
  python3 ripon_routes.py loops --mode trail --km 12 --n 5
  python3 ripon_routes.py loops --mode club --km 5 --n 5
  python3 ripon_routes.py street "Clotherholme Road"
  python3 ripon_routes.py tables          # rebuild the CSV tables
  python3 ripon_routes.py refresh         # re-download the OpenStreetMap data

Places for --via: a landmark from preferences.json, "Street A/Street B" (their junction),
a street name (its point nearest the start), or "lat,lon".
"""
import json, math, heapq, bisect, os, sys, argparse, csv, itertools
from collections import defaultdict, Counter

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, '..', 'osm')
PREFS = json.load(open(os.path.join(HERE, 'preferences.json')))
START_LL = (PREFS['start']['lat'], PREFS['start']['lon'])
AVOID = set(PREFS['avoid_streets'])
_local = os.path.join(HERE, 'avoid_streets.local.json')
if os.path.exists(_local):
    AVOID |= set(json.load(open(_local))['avoid_streets'])

NO_PAVEMENT = PREFS.get('no_pavement', [])


def no_pavement(t, mid):
    """Roads known locally to have no pavement and fast traffic (see preferences.json): never run along them."""
    for r in NO_PAVEMENT:
        if (t.get('ref') == r.get('ref', '-') or t.get('name') == r.get('name', '-')) and r['lon_from'] <= mid[1] <= r['lon_to'] and (mph(t) or 60) >= r.get('min_mph', 0):
            return True
    return False


RUN_OK = PREFS.get('run_ok', [])


def run_ok(t, mid, night):
    """Short stretches known locally to be fine to run despite the data (see preferences.json)."""
    for r in RUN_OK:
        lo, hi = sorted((r['lon_from'], r['lon_to']))
        if t.get('ref') == r.get('ref', '-') and lo <= mid[1] <= hi and not (night and r.get('daylight_only')):
            return True
    return False


def has_pavement(t):
    """A pavement is recorded on at least one side (sidewalk=both/left/right/separate/yes, or the sidewalk:* forms)."""
    if t.get('sidewalk') not in (None, 'no', 'none'):
        return True
    return any(t.get(k) in ('yes', 'separate') for k in ('sidewalk:both', 'sidewalk:left', 'sidewalk:right'))


def speed_guess(t):
    """Speed limit in mph. With none recorded: 30 if the same road is 30 mph or less at both ends of this
    stretch (worked out by infer_speeds), otherwise the UK defaults, 30 where there are street lights and 60 elsewhere."""
    s = mph(t)
    if s is not None:
        return s
    if t.get('_mph'):
        return t['_mph']
    return 30 if t.get('lit') in ('yes', '24/7', 'automatic') else 60


def infer_speeds(M):
    """For road stretches with no speed limit recorded, look at the same road (same ref, or name) where it
    continues from each end. A limit can only change at a sign, so a stretch with 30 mph on both sides is 30."""
    if getattr(M, '_speeds_done', False):
        return
    ends = defaultdict(list)
    for w in M.ways:
        t = w['tags']
        if t.get('highway') in ROADS and len(w['nodes']) > 1:
            ends[w['nodes'][0]].append(w); ends[w['nodes'][-1]].append(w)
    road = lambda t: t.get('ref') or t.get('name')
    for w in M.ways:
        t = w['tags']
        if t.get('highway') not in ROADS or mph(t) is not None or not road(t) or len(w['nodes']) < 2:
            continue
        side = []
        for n in (w['nodes'][0], w['nodes'][-1]):
            sp = [mph(o['tags']) for o in ends[n] if o is not w and road(o['tags']) == road(t) and mph(o['tags']) is not None]
            side.append(max(sp) if sp else None)
        if side[0] is not None and side[1] is not None and max(side) <= 30:
            t['_mph'] = max(side)
    M._speeds_done = True


def fast_no_pavement(t, built, night):
    """Outside town, a road with no pavement and a limit of 40 mph or more is not safe to run along.
    A and B roads (OSM trunk, primary, secondary) are always ruled out; after dark every class of road is."""
    h = t['highway'].replace('_link', '')
    if h not in ROADS or h in ('service', 'living_street', 'residential') or built or has_pavement(t):
        return False
    if h not in ('trunk', 'primary', 'secondary') and not night:
        return False
    return speed_guess(t) >= 40


FOOT = {'footway', 'path', 'track', 'bridleway', 'cycleway', 'pedestrian', 'steps'}
BUSY = {'primary', 'secondary', 'tertiary', 'trunk', 'primary_link', 'secondary_link', 'tertiary_link', 'trunk_link'}
ROADS = BUSY | {'unclassified', 'residential', 'living_street', 'service', 'motorway', 'motorway_link'}
NEVER = {'motorway', 'motorway_link', 'construction', 'proposed', 'platform', 'corridor', 'raceway', 'bus_stop', 'elevator', 'abandoned', 'razed'}


def hav(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * 6371000 * math.asin(math.sqrt(h))


def mph(t):
    try:
        return int(t.get('maxspeed', '').split()[0])
    except (ValueError, IndexError):
        return None


class Polys:
    def __init__(self, rings):
        self.rs = [(r, min(p[0] for p in r), max(p[0] for p in r), min(p[1] for p in r), max(p[1] for p in r)) for r in rings if len(r) > 3]

    def has(self, pt):
        y, x = pt
        for r, a, b, c, d in self.rs:
            if a <= y <= b and c <= x <= d:
                inside = False
                j = len(r) - 1
                for i in range(len(r)):
                    yi, xi = r[i]; yj, xj = r[j]
                    if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi + 1e-12) + xi:
                        inside = not inside
                    j = i
                if inside:
                    return True
        return False


def rings(e):
    if e['type'] == 'way' and 'geometry' in e:
        return [[(p['lat'], p['lon']) for p in e['geometry']]]
    return [[(p['lat'], p['lon']) for p in m['geometry']] for m in e.get('members', []) if m.get('role') == 'outer' and 'geometry' in m]


class Map:
    """The raw data: nodes, ways, areas, waymarked walks."""
    def __init__(self):
        D = json.load(open(os.path.join(DATA, 'osm_paths.json')))['elements']
        self.areas = json.load(open(os.path.join(DATA, 'osm_areas.json')))['elements']
        LU = json.load(open(os.path.join(DATA, 'osm_landuse.json')))['elements']
        self.nodes = {n['id']: n for n in D if n['type'] == 'node'}
        self.ways = [w for w in D if w['type'] == 'way']
        G = self.areas
        self.built = Polys([r for e in LU for r in rings(e)] + [r for e in G if e['tags'].get('landuse') == 'residential' for r in rings(e)])
        self.park = Polys([r for e in G if e['tags'].get('leisure') in ('park', 'nature_reserve') and e['tags'].get('name') != 'Newby Hall Grounds' for r in rings(e)])
        self.green = Polys([r for e in G if e['tags'].get('natural') == 'wood' or e['tags'].get('landuse') in ('forest', 'meadow')
                            or e['tags'].get('leisure') in ('park', 'nature_reserve') for r in rings(e)])
        self.walk = {}
        for e in G:
            if e['type'] == 'relation' and e['tags'].get('route') in ('hiking', 'foot') and 'Powered' not in e['tags'].get('name', ''):
                for m in e.get('members', []):
                    if m['type'] == 'way':
                        self.walk.setdefault(m['ref'], e['tags'].get('name'))
        self.water = sorted((p['lat'], p['lon']) for e in G if e['tags'].get('waterway') in ('river', 'canal') and 'geometry' in e for p in e['geometry'])

    def ll(self, n):
        return (self.nodes[n]['lat'], self.nodes[n]['lon'])

    def near_water(self, p, r=60):
        i = bisect.bisect_left(self.water, (p[0] - 0.0008, -9))
        while i < len(self.water) and self.water[i][0] < p[0] + 0.0008:
            if hav(self.water[i], p) < r:
                return True
            i += 1
        return False

    def lighting(self, t, mid):
        """'lit' (tagged or a town street), 'unknown', 'unlit'"""
        v = t.get('lit')
        if v in ('yes', '24/7', 'automatic', 'sunset-sunrise', 'limited'):
            return 'lit'
        if v == 'no':
            return 'unlit'
        h = t['highway']
        if h in FOOT and t.get('footway') not in ('sidewalk', 'crossing') and h != 'pedestrian':
            return 'unknown' if not self.built.has(mid) else 'unknown'
        if h in ('track', 'bridleway'):
            return 'unlit'
        return 'lit' if self.built.has(mid) else 'unknown'

    def public_path(self, t, mid):
        fa, acc = t.get('foot'), t.get('access')
        return bool(t.get('designation')) or fa in ('yes', 'designated', 'permissive') or acc in ('yes', 'permissive') or bool(t.get('_walk')) or self.park.has(mid)


class Network:
    """Routable graph for one mode ('club' or 'trail')."""
    def __init__(self, M, mode):
        self.M, self.mode = M, mode
        ll = M.ll
        self.adj = defaultdict(list); self.winfo = []; self.road_at = defaultdict(set)
        infer_speeds(M)
        for w in M.ways:
            t = dict(w['tags'])
            if w['id'] in M.walk:
                t['_walk'] = M.walk[w['id']]
            nd = [n for n in w['nodes'] if n in M.nodes]
            if len(nd) < 2:
                continue
            if t['highway'] in ROADS and t['highway'] != 'service':
                for n in nd:
                    self.road_at[n].add((t.get('name') or t.get('ref') or str(w['id']), t['highway'], mph(t)))
            pts = [ll(n) for n in nd]; mid = pts[len(pts) // 2]
            c = self.classify(t, mid)
            if not c:
                continue
            wi = len(self.winfo)
            self.winfo.append({'id': w['id'], 'tags': t, 'kind': c[0], 'm': c[1], 'light': M.lighting(t, mid),
                               'name': t.get('name') or t.get('ref') or ('footpath' if t['highway'] in FOOT else t['highway']),
                               'rid': t.get('name') or t.get('ref') or w['id'], 'cls': t['highway'], 'walk': t.get('_walk'),
                               'green': M.green.has(mid) or M.near_water(mid), 'built': M.built.has(mid)})
            for a, b in zip(nd, nd[1:]):
                L = hav(ll(a), ll(b)); k = (min(a, b), max(a, b))
                self.adj[a].append((b, L, k, wi)); self.adj[b].append((a, L, k, wi))
        # the start point: the club's meeting spot, joined to Dallamires Lane by the access road
        self.START = -1
        M.nodes[-1] = {'id': -1, 'lat': START_LL[0], 'lon': START_LL[1]}
        g = PREFS['start']['gate_node']
        wi = len(self.winfo)
        self.winfo.append({'id': -1, 'tags': {'highway': 'service', 'lit': 'yes'}, 'kind': 'start', 'm': 1.0, 'light': 'lit', 'name': 'Leisure centre',
                           'rid': 'lc', 'cls': 'service', 'walk': None, 'green': False, 'built': True})
        L = hav(START_LL, ll(g))
        self.adj[-1].append((g, L, (-1, g), wi)); self.adj[g].append((-1, L, (-1, g), wi))
        self.TURN = 40 if mode == 'club' else 15

    # ---------- what may be used, and how much we like it (cost per metre)
    def classify(self, t, mid):
        M = self.M; h = t['highway']
        if h in NEVER or t.get('area') == 'yes' or t.get('informal') == 'yes' or t.get('name') in AVOID:
            return None
        if no_pavement(t, mid) or (fast_no_pavement(t, self.M.built.has(mid), self.mode == 'club') and not run_ok(t, mid, self.mode == 'club')):
            return None
        fa, acc = t.get('foot'), t.get('access')
        if fa in ('no', 'customers', 'private') or (acc in ('private', 'no', 'customers', 'agricultural', 'forestry', 'delivery') and fa not in ('yes', 'designated', 'permissive')):
            return None
        built = M.built.has(mid)
        if self.mode == 'club':
            if h in FOOT and t.get('footway') not in ('sidewalk', 'crossing'):
                return None
            if h in ('trunk', 'trunk_link'):
                return None
            if h == 'service' and (t.get('service') in ('driveway', 'parking_aisle', 'drive-through') or (not built and not t.get('name'))):
                return None
            m = {'lit': 1.0, 'unknown': 3.0, 'unlit': 8.0}[M.lighting(t, mid)]
            return ('pavement' if h in FOOT else 'main road' if h in BUSY else 'street', m)
        # trail mode
        green = M.green.has(mid) or M.near_water(mid)
        if h in FOOT:
            if t.get('footway') in ('sidewalk', 'crossing'):
                return ('pavement', 1.0)
            public = M.public_path(t, mid)
            if h == 'track' and not public:
                return None                      # farm tracks without rights of way
            if not public and not built:
                return ('path?', 1.7)            # mapped path, no public-access tag
            m = 0.75 if h != 'steps' else 1.6
            return ('trail' if not built else 'town path', m * (0.9 if green else 1))
        if h in ('trunk', 'trunk_link', 'primary', 'primary_link'):
            sw = t.get('sidewalk') not in (None, 'no', 'none')
            if not built and not sw and (mph(t) or 60) > 30:
                return None
            return ('main road', 1.8)
        if h in ('secondary', 'secondary_link', 'tertiary', 'tertiary_link'):
            sw = t.get('sidewalk') not in (None, 'no', 'none')
            if built or sw:
                return ('town road', 1.3)
            s = speed_guess(t)
            return ('fast lane', 3.0) if s >= 50 else ('lane', 1.6)
        if h == 'service':
            if t.get('service') in ('driveway', 'parking_aisle', 'drive-through'):
                return None
            if fa in ('yes', 'designated', 'permissive') or t.get('designation') or t.get('_walk'):
                return ('trail', 0.72 if green else 0.8)
            if acc is None and not t.get('name') and not built and not M.park.has(mid):
                return None
            return ('service', 1.2)
        if h == 'unclassified':
            return ('quiet road', 1.0) if built else ('quiet lane', 1.25)
        if h in ('residential', 'living_street'):
            return ('residential', 1.0)
        return None

    # ---------- crossings, stiles
    def node_pen(self, n, w1, w2):
        t = self.M.nodes[n].get('tags', {}); kinds = []
        p = 0.0
        if self.mode == 'trail':
            p += {'stile': 60, 'kissing_gate': 20, 'gate': 12, 'cattle_grid': 5, 'swing_gate': 12}.get(t.get('barrier'), 0)
            if t.get('barrier') == 'stile':
                kinds.append(('stile', None))
        if w1 is None:
            return p, kinds
        W1, W2 = self.winfo[w1], self.winfo[w2]
        r = {W['rid'] for W in (W1, W2) if W['cls'] not in FOOT}   # a pavement or crossing named after a road still crosses it
        sig = t.get('highway') == 'traffic_signals' or t.get('crossing') == 'traffic_signals' or t.get('crossing:signals') == 'yes'
        zebra = t.get('crossing') in ('zebra', 'marked', 'uncontrolled') or t.get('crossing_ref') == 'zebra'
        seen = set()
        for nm, cls, s in self.road_at.get(n, ()):
            if nm in r or nm in seen:
                continue
            seen.add(nm)
            if cls not in BUSY:
                if self.mode == 'club':
                    p += 20; kinds.append(('side road', nm))
                continue
            if self.mode == 'club':
                if sig: p += 250; kinds.append(('lights', nm))
                elif zebra: p += 150; kinds.append(('zebra/marked', nm))
                else: p += 900; kinds.append(('no lights', nm))
            else:
                if sig: p += 120; kinds.append(('lights', nm))
                elif zebra: p += 60; kinds.append(('zebra/marked', nm))
                else:
                    fast = cls in ('trunk', 'primary') and (s or 60) > 30 or (s or 30) >= 50
                    p += 400 if fast else 150; kinds.append(('no lights, fast road' if fast else 'no lights', nm))
        if self.mode == 'club' and not seen and sig and t.get('highway') == 'traffic_signals':
            p += 40
        return p, kinds

    # ---------- routing
    def dijkstra(self, src, used=None, target=None, budget=20000):
        used = used or {}
        dist = {(src, None): 0.0}; phys = {(src, None): 0.0}; par = {}; pq = [(0.0, src, None)]; best = {}
        busy = lambda wi: self.winfo[wi]['cls'] in BUSY
        while pq:
            d, n, win = heapq.heappop(pq)
            if d > dist.get((n, win), 1e18):
                continue
            if n not in best:
                best[n] = (n, win)
            if n == target:
                break
            if phys[(n, win)] > budget:
                continue
            for m, L, k, wi in self.adj[n]:
                W = self.winfo[wi]
                c = L * W['m'] + L * used.get(k, 0)
                if win is not None:
                    c += self.node_pen(n, win, wi)[0]
                    if self.winfo[win]['rid'] != W['rid']:
                        c += self.TURN
                        if self.mode == 'club' and busy(win) != busy(wi):
                            c += 120
                s = (m, wi); nd = d + c
                if nd < dist.get(s, 1e18):
                    dist[s] = nd; phys[s] = phys[(n, win)] + L; par[s] = (n, win); heapq.heappush(pq, (nd, m, wi))
        return dist, par, best

    @staticmethod
    def path_to(par, state):
        seq = [state[0]]; ws = []
        while state in par:
            n, win = par[state]; ws.append(state[1]); seq.append(n); state = (n, win)
        return seq[::-1], ws[::-1]

    def route(self, wps, reuse=4.0):
        S = [wps[0]]; Wl = []; used = {}
        for a, b in zip(wps, wps[1:]):
            _, p, bst = self.dijkstra(a, used, target=b)
            if b not in bst:
                return None
            s, w = self.path_to(p, bst[b]); S += s[1:]; Wl += w
            for x, y in zip(s, s[1:]):
                used[(min(x, y), max(x, y))] = reuse
        return despur(S, Wl, self.M)

    # ---------- places
    def snap(self, pt, kinds=None, maxd=1200):
        best = (1e9, None)
        for n, es in self.adj.items():
            if n == -1:
                continue
            if kinds and not any(self.winfo[e[3]]['kind'] in kinds for e in es):
                continue
            p = self.M.ll(n)
            if abs(p[0] - pt[0]) > 0.012 or abs(p[1] - pt[1]) > 0.02:
                continue
            d = hav(p, pt)
            if d < best[0]:
                best = (d, n)
        return best[1] if best[0] < maxd else None

    def place(self, spec):
        spec = spec.strip()
        if spec.lower() in ('start', 'leisure centre'):
            return self.START
        if spec in PREFS['landmarks']:
            return self.snap(tuple(PREFS['landmarks'][spec]), kinds={'trail', 'quiet lane', 'residential', 'town path', 'quiet road', 'lane', 'street', 'pavement', 'main road'})
        if ',' in spec:
            try:
                a, b = map(float, spec.split(','))
                return self.snap((a, b))
            except ValueError:
                pass
        names = lambda n: {self.winfo[e[3]]['name'] for e in self.adj[n]}
        if '/' in spec:
            a, b = [x.strip() for x in spec.split('/')]
            for n in self.adj:
                if n != -1 and {a, b} <= names(n):
                    return n
            raise SystemExit(f'No junction found for {spec}')
        cands = [n for n in self.adj if n != -1 and spec in names(n)]
        if not cands:
            raise SystemExit(f'Unknown place: {spec}. Use a landmark ({", ".join(PREFS["landmarks"])}), "Street A/Street B", a street name or "lat,lon".')
        return min(cands, key=lambda n: hav(self.M.ll(n), START_LL))

    # ---------- what a route is like
    def evaluate(self, S, Wl):
        M = self.M; L = 0; km = defaultdict(float); cr = []; seen = set(); rep = 0; walks = defaultdict(float); cum = [0.0]
        for i in range(len(S) - 1):
            a, b = S[i], S[i + 1]; l = hav(M.ll(a), M.ll(b)); W = self.winfo[Wl[i]]
            km[W['kind']] += l
            if W['tags'].get('lit') in ('yes',): km['_tagged_lit'] += l
            km['_' + W['light']] += l
            if W['green']: km['_green'] += l
            if not W['built']: km['_country'] += l
            if W['walk']: walks[W['walk']] += l
            k = (min(a, b), max(a, b))
            if k in seen: rep += l
            seen.add(k)
            if i > 0:
                for kd in self.node_pen(a, Wl[i - 1], Wl[i])[1]:
                    if kd[0] != 'side road':
                        cr.append((kd[0], kd[1], round(L)))
            L += l; cum.append(L)
        # hidden crossings: joining a main road on one side and leaving it on the other
        def side(a, b, p):
            return 1 if (b[1] - a[1]) * (p[0] - a[0]) - (b[0] - a[0]) * (p[1] - a[1]) > 0 else -1
        i, n = 0, len(Wl)
        while i < n:
            W = self.winfo[Wl[i]]
            if W['cls'] in BUSY:
                j = i
                while j + 1 < n and self.winfo[Wl[j + 1]]['rid'] == W['rid']:
                    j += 1
                def turn(p0, p1, p2):
                    a1 = math.atan2(p1[1] - p0[1], p1[0] - p0[0]); a2 = math.atan2(p2[1] - p1[1], p2[0] - p1[0])
                    return abs((math.degrees(a2 - a1) + 540) % 360 - 180)
                if i > 0 and j < n - 1 and turn(M.ll(S[i - 1]), M.ll(S[i]), M.ll(S[i + 1])) > 20 and turn(M.ll(S[j]), M.ll(S[j + 1]), M.ll(S[j + 2])) > 20:
                    s_in = side(M.ll(S[i]), M.ll(S[i + 1]), M.ll(S[i - 1]))
                    s_out = side(M.ll(S[j]), M.ll(S[j + 1]), M.ll(S[j + 2]))
                    if s_in != s_out:
                        cn = [S[x] for x in range(i, j + 2) if M.nodes[S[x]].get('tags', {}).get('crossing') or M.nodes[S[x]].get('tags', {}).get('highway') == 'traffic_signals']
                        t = M.nodes[cn[0]].get('tags', {}) if cn else {}
                        kind = ('lights' if t.get('crossing') == 'traffic_signals' or t.get('highway') == 'traffic_signals' else
                                'zebra/marked' if t.get('crossing') in ('zebra', 'marked', 'uncontrolled') else
                                'no lights, fast road' if self.mode == 'trail' and (mph(W['tags']) or 30) >= 50 else 'no lights')
                        cr.append((kind, W['name'] + ' (turning across)', round(cum[S.index(cn[0])] if cn else cum[j + 1])))
                i = j + 1
            else:
                i += 1
        cr = [(k, (nm or '') + (' (start/finish)' if (d < 500 or d > L - 500) and k != 'stile' else ''), d) for k, nm, d in cr]
        cr.sort(key=lambda c: c[2])
        return {'len': L, 'km': dict(km), 'cross': cr, 'rep': rep, 'walks': dict(walks), 'cum': cum}

    def score(self, E):
        L = E['len']; k = E['km']
        if self.mode == 'club':
            pen = {'lights': 250, 'zebra/marked': 150, 'no lights': 900}
            return (k.get('_unknown', 0) * 2 + k.get('_unlit', 0) * 8 + sum(pen.get(c[0], 0) for c in E['cross'] if 'start/finish' not in c[1]) + E['rep'] * 0.6) / L
        nice = k.get('trail', 0) + 0.5 * k.get('town path', 0) + 0.6 * k.get('quiet lane', 0) + 0.4 * k.get('_green', 0)
        bad = k.get('fast lane', 0) * 2.5 + k.get('main road', 0) * 1.5 + k.get('town road', 0) * 0.6 + k.get('path?', 0) * 0.4 + k.get('service', 0) * 0.2
        pen = {'lights': 80, 'zebra/marked': 40, 'no lights': 100, 'no lights, fast road': 400, 'stile': 30}
        return (bad + sum(pen.get(c[0], 0) for c in E['cross'] if 'start/finish' not in c[1]) + E['rep'] * 1.5 - nice * 0.6) / L

    def directions(self, S, Wl, E):
        """Turn-by-turn steps: [(metres, text)]"""
        M = self.M; cum = E['cum']
        lat0 = START_LL[0]; mx = 111320 * math.cos(math.radians(lat0))
        P = [((M.ll(n)[1] - START_LL[1]) * mx, -(M.ll(n)[0] - START_LL[0]) * 111320) for n in S]
        def at(d):
            for i in range(len(cum) - 1):
                if cum[i] <= d <= cum[i + 1]:
                    f = (d - cum[i]) / max(cum[i + 1] - cum[i], 1e-6)
                    return (P[i][0] + f * (P[i + 1][0] - P[i][0]), P[i][1] + f * (P[i + 1][1] - P[i][1]))
            return P[-1]
        segs = []
        for i, w in enumerate(Wl):
            W = self.winfo[w]; nm = W['name'] if W['name'] not in ('footpath', 'service', 'track') else (W['walk'] or {'service': 'estate road / track'}.get(W['name'], W['name']))
            if segs and segs[-1][0] == nm:
                segs[-1][2] = i + 1
            else:
                segs.append([nm, i, i + 1])
        out = []
        for nm, a, b in segs:
            L = cum[b] - cum[a]
            if L < 40 and out:
                continue
            d = cum[a]; p0 = at(max(d - 30, 0)); p1 = at(d); p2 = at(min(d + 30, cum[-1]))
            b1 = math.atan2(p1[0] - p0[0], -(p1[1] - p0[1])); b2 = math.atan2(p2[0] - p1[0], -(p2[1] - p1[1]))
            ang = (math.degrees(b2 - b1) + 540) % 360 - 180
            side = 'right' if ang > 0 else 'left'
            turn = 'Start' if not out else 'Straight on' if abs(ang) < 25 else f'Bear {side}' if abs(ang) < 60 else f'Sharp {side}' if abs(ang) > 135 else side.capitalize()
            out.append((round(d), f'{turn} onto {nm} ({L:.0f} m)'))
        return out


def despur(S, Wl, M):
    """Cut out-and-back spurs (< 1.5 km) that routing through a waypoint can leave."""
    S, Wl = list(S), list(Wl); changed = True
    while changed:
        changed = False; pos = {}
        for j, n in enumerate(S):
            if n in pos and j - pos[n] >= 2:
                i = pos[n]; seg = S[i:j + 1]
                ec = Counter((min(a, b), max(a, b)) for a, b in zip(seg, seg[1:]))
                if all(v == 2 for v in ec.values()) and sum(hav(M.ll(a), M.ll(b)) for a, b in zip(seg, seg[1:])) < 1500:
                    S = S[:i + 1] + S[j + 1:]; Wl = Wl[:i] + Wl[j:]; changed = True
                    break
            pos[n] = j
    return S, Wl


def dest(p, brg, dist):
    la, lo, b, dr = math.radians(p[0]), math.radians(p[1]), math.radians(brg), dist / 6371000
    la2 = math.asin(math.sin(la) * math.cos(dr) + math.cos(la) * math.sin(dr) * math.cos(b))
    lo2 = lo + math.atan2(math.sin(b) * math.sin(dr) * math.cos(la), math.cos(dr) - math.sin(la) * math.sin(la2))
    return (math.degrees(la2), math.degrees(lo2))


# ---------------- output
def summary(N, name, E):
    k = E['km']; L = E['len']
    lines = [f'{name}: {L/1000:.2f} km, about {L/1000*PREFS["modes"][N.mode]["pace_s_per_km"]/60:.0f} min at 6:00/km']
    if N.mode == 'club':
        lines.append(f'  tagged lit {k.get("_tagged_lit",0)/L:.0%}, lit or town street {k.get("_lit",0)/L:.0%}, unknown {k.get("_unknown",0):.0f} m, unlit {k.get("_unlit",0):.0f} m')
    else:
        off = k.get('trail', 0) + k.get('town path', 0) + k.get('path?', 0)
        lines.append(f'  off-road {off/L:.0%} (paths with no public-access tag: {k.get("path?",0):.0f} m), countryside {k.get("_country",0)/L:.0%}, '
                     f'lanes without pavement {k.get("fast lane",0)+k.get("lane",0):.0f} m')
    cr = [c for c in E['cross'] if c[0] != 'stile']
    lines.append('  crossings of main roads: ' + (', '.join(f'{c[1]} ({c[0]}) at {c[2]/1000:.1f} km' for c in cr) or 'none'))
    st = sum(c[0] == 'stile' for c in E['cross'])
    if st: lines.append(f'  stiles: {st}')
    w = [x for x, v in sorted(E['walks'].items(), key=lambda x: -x[1]) if v > 300]
    if w: lines.append('  waymarked walks used: ' + '; '.join(w))
    if E['rep'] > 100: lines.append(f'  run twice: {E["rep"]:.0f} m')
    return '\n'.join(lines)


def write_gpx(M, S, name, path):
    nm = name.replace('&', '&amp;').replace('<', '')
    pts = ''.join(f'<trkpt lat="{M.ll(n)[0]:.6f}" lon="{M.ll(n)[1]:.6f}"/>' for n in S)
    open(path, 'w').write(f'<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="ripon_routes.py" xmlns="http://www.topografix.com/GPX/1/1">'
                          f'<metadata><name>{nm}</name></metadata><trk><name>{nm}</name><trkseg>{pts}</trkseg></trk></gpx>\n')


def write_png(N, S, E, title, sub, path):
    from PIL import Image, ImageDraw, ImageFont
    M = N.M; P = [M.ll(n) for n in S]; cum = E['cum']
    lat0 = (max(p[0] for p in P) + min(p[0] for p in P)) / 2; lon0 = (max(p[1] for p in P) + min(p[1] for p in P)) / 2
    mx = 111320 * math.cos(math.radians(lat0))
    xy = lambda p: ((p[1] - lon0) * mx, -(p[0] - lat0) * 111320)
    R = [xy(p) for p in P]; xs = [r[0] for r in R]; ys = [r[1] for r in R]
    W_, H_, TOP, BOT, MG = 1242, 1500, 150, 70, 90
    k = min((W_ - 2 * MG) / max(max(xs) - min(xs), 1), (H_ - TOP - BOT - 2 * MG) / max(max(ys) - min(ys), 1))
    X = lambda x: W_ / 2 + x * k; Y = lambda y: TOP + (H_ - TOP - BOT) / 2 + y * k
    im = Image.new('RGB', (W_, H_), (248, 247, 243)); d = ImageDraw.Draw(im)
    poly = lambda r: [(X(xy(p)[0]), Y(xy(p)[1])) for p in r]
    for e in M.areas:
        t = e['tags']
        col = ((214, 232, 204) if (t.get('natural') == 'wood' or t.get('landuse') == 'forest') else
               (226, 238, 216) if t.get('leisure') in ('park', 'nature_reserve') or t.get('landuse') in ('meadow', 'grass', 'recreation_ground', 'village_green') else
               (236, 233, 228) if t.get('landuse') == 'residential' else (184, 214, 240) if t.get('natural') == 'water' else None)
        if col:
            for r in rings(e):
                q = poly(r)
                if len(q) > 2 and any(-200 < a < W_ + 200 and -200 < b < H_ + 200 for a, b in q):
                    d.polygon(q, fill=col)
    for e in M.areas:
        if e['tags'].get('waterway') in ('river', 'canal') and 'geometry' in e:
            d.line(poly([(p['lat'], p['lon']) for p in e['geometry']]), fill=(120, 170, 215), width=6 if e['tags']['waterway'] == 'river' else 4)
    for w in M.ways:
        t = w['tags']; h = t.get('highway')
        q = [(X(xy(M.ll(n))[0]), Y(xy(M.ll(n))[1])) for n in w['nodes'] if n in M.nodes]
        if len(q) < 2 or not any(-50 < a < W_ + 50 and 0 < b < H_ + 50 for a, b in q):
            continue
        if h in ('motorway', 'trunk', 'primary'): d.line(q, fill=(150, 150, 160), width=6)
        elif h in BUSY: d.line(q, fill=(165, 168, 178), width=4)
        elif h in ('residential', 'unclassified', 'living_street'): d.line(q, fill=(195, 197, 205), width=3)
        elif h == 'service': d.line(q, fill=(212, 214, 220), width=2)
        elif h in FOOT:
            for a, b in zip(q, q[1:]):
                L = math.hypot(b[0] - a[0], b[1] - a[1]); n = max(1, int(L // 9))
                for j in range(0, n, 2):
                    d.line((a[0] + (b[0] - a[0]) * j / n, a[1] + (b[1] - a[1]) * j / n, a[0] + (b[0] - a[0]) * (j + 1) / n, a[1] + (b[1] - a[1]) * (j + 1) / n), fill=(170, 140, 110), width=2)
    rp = [(X(a), Y(b)) for a, b in R]
    d.line(rp, fill='white', width=15, joint='curve'); d.line(rp, fill=(217, 15, 92), width=8, joint='curve')
    def at(dd):
        for i in range(len(cum) - 1):
            if cum[i] <= dd <= cum[i + 1]:
                f = (dd - cum[i]) / max(cum[i + 1] - cum[i], 1e-6)
                return (rp[i][0] + f * (rp[i + 1][0] - rp[i][0]), rp[i][1] + f * (rp[i + 1][1] - rp[i][1]))
        return rp[-1]
    FT = '/System/Library/Fonts/Helvetica.ttc'
    fT, fS, fL, fB = (ImageFont.truetype(FT, s) for s in (44, 24, 21, 22))
    step = 500 if cum[-1] < 7000 else 1000
    for dd in range(step // 2, int(cum[-1]) - 300, step):
        a = at(dd - 12); b = at(dd + 12); c = at(dd); ang = math.atan2(b[1] - a[1], b[0] - a[0])
        d.polygon([(c[0] + 11 * math.cos(ang), c[1] + 11 * math.sin(ang)), (c[0] + 9 * math.cos(ang + 2.5), c[1] + 9 * math.sin(ang + 2.5)),
                   (c[0] + 9 * math.cos(ang - 2.5), c[1] + 9 * math.sin(ang - 2.5))], fill='white')
    for km in range(1, int(cum[-1] / 1000) + 1):
        if cum[-1] - km * 1000 < 250: continue
        c = at(km * 1000); r = 16 if km < 10 else 19
        d.ellipse((c[0] - r, c[1] - r, c[0] + r, c[1] + r), fill='white', outline=(217, 15, 92), width=3)
        d.text(c, str(km), fill=(217, 15, 92), font=fB, anchor='mm')
    sx, sy = rp[0]; d.ellipse((sx - 13, sy - 13, sx + 13, sy + 13), fill=(22, 24, 29), outline='white', width=4)
    d.text((sx + 20 if sx < W_ - 260 else sx - 20, sy + 20), 'Start / finish', fill=(22, 24, 29), font=fB, anchor='lm' if sx < W_ - 260 else 'rm', stroke_width=4, stroke_fill='white')
    d.rectangle((0, 0, W_, TOP - 10), fill='white')
    d.text((36, 28), title, fill=(22, 24, 29), font=fT)
    d.text((36, 88), sub, fill=(90, 94, 108), font=fS)
    d.rectangle((0, H_ - BOT, W_, H_), fill='white')
    d.text((36, H_ - 52), 'Pink = route (numbers = km)   Brown dashes = footpaths   Green = woods and parks', fill=(60, 60, 70), font=fL)
    d.text((36, H_ - 26), 'Map data © OpenStreetMap contributors (ODbL).', fill=(120, 120, 130), font=ImageFont.truetype(FT, 18))
    im.save(path, optimize=True)


def save_route(N, S, Wl, E, name, outdir, sub=''):
    os.makedirs(outdir, exist_ok=True)
    slug = ''.join(c if c.isalnum() else '-' for c in name.lower()).strip('-')
    while '--' in slug: slug = slug.replace('--', '-')
    base = os.path.join(outdir, slug)
    write_gpx(N.M, S, name, base + '.gpx')
    write_png(N, S, E, name, f'{E["len"]/1000:.1f} km · {sub or N.mode}', base + '.png')
    gj = {'type': 'Feature', 'properties': {'name': name, 'mode': N.mode, 'km': round(E['len'] / 1000, 2),
          'summary': summary(N, name, E), 'directions': N.directions(S, Wl, E)},
          'geometry': {'type': 'LineString', 'coordinates': [[round(N.M.ll(n)[1], 6), round(N.M.ll(n)[0], 6)] for n in S]}}
    json.dump(gj, open(base + '.geojson', 'w'), indent=1)
    return base


# ---------------- loop search
def loops(N, km, n=5, extra_landmarks=True):
    lo, hi = (km * 1000 * 0.99, km * 1000 * 1.04) if N.mode == 'club' else (km * 1000 * 0.9, km * 1000 * 1.12)
    good = {'trail', 'quiet lane', 'residential', 'town path', 'quiet road', 'lane', 'street', 'pavement'}
    cands = []
    side = km * 1000 / 3 / 1.3
    for brg in range(0, 360, 15):
        for spread, fac in ((60, 1.0), (90, 0.85), (40, 1.15)):
            p1 = N.snap(dest(START_LL, brg - spread / 2, side * fac), good); p2 = N.snap(dest(START_LL, brg + spread / 2, side * fac), good)
            if p1 and p2: cands.append([p1, p2])
        p = N.snap(dest(START_LL, brg, km * 1000 / 2.6), good)       # lollipops / out-and-back-another-way
        if p: cands.append([p])
    if extra_landmarks:
        lm = {k: N.place(k) for k in PREFS['landmarks']}
        lm = {k: v for k, v in lm.items() if v}
        for a in lm: cands.append([lm[a]])
        for a, b in itertools.permutations(lm, 2):
            if hav(PREFS['landmarks'][a], PREFS['landmarks'][b]) < km * 1000 / 2.2: cands.append([lm[a], lm[b]])
    res = []
    for w in cands:
        r = N.route([N.START] + w + [N.START])
        if not r: continue
        E = N.evaluate(*r)
        if lo <= E['len'] <= hi: res.append((N.score(E), r, E))
    res.sort(key=lambda x: x[0]); out = []
    for sc, r, E in res:
        e = {(min(x, y), max(x, y)) for x, y in zip(r[0], r[0][1:])}   # either direction counts as the same loop
        if all(len(e & o[3]) / len(e | o[3]) < 0.5 for o in out): out.append((sc, r, E, e))
        if len(out) >= n: break
    return [(sc, r, E) for sc, r, E, _ in out]


# ---------------- tables
def tables(M):
    N = Network(M, 'trail'); ll = M.ll
    by = defaultdict(lambda: {'types': Counter(), 'len': 0.0, 'lit': 0.0, 'unlit': 0.0, 'notrec': 0.0, 'speeds': set(), 'sidewalk': set(), 'walks': set(),
                               'dist': 1e9, 'nodes': set(), 'public': 0.0})
    paths = []
    for w in M.ways:
        t = w['tags']; nd = [n for n in w['nodes'] if n in M.nodes]
        if len(nd) < 2: continue
        L = sum(hav(ll(a), ll(b)) for a, b in zip(nd, nd[1:])); mid = ll(nd[len(nd) // 2]); h = t['highway']
        dmin = min(hav(ll(n), START_LL) for n in nd)
        if h in FOOT and t.get('footway') not in ('sidewalk', 'crossing'):
            paths.append({'osm_way': w['id'], 'name': t.get('name', ''), 'type': h, 'length_m': round(L), 'designation': t.get('designation', ''),
                          'foot': t.get('foot', ''), 'access': t.get('access', ''), 'surface': t.get('surface', ''), 'lit': t.get('lit', ''),
                          'waymarked_walk': M.walk.get(w['id'], ''), 'public': 'yes' if M.public_path(dict(t, _walk=M.walk.get(w['id'])), mid) else 'not recorded',
                          'in_town': 'yes' if M.built.has(mid) else 'no', 'dist_from_start_m': round(dmin), 'mid_lat': round(mid[0], 5), 'mid_lon': round(mid[1], 5)})
        if not t.get('name'): continue
        s = by[t['name']]; s['types'][h] += L; s['len'] += L
        v = t.get('lit')
        if v == 'yes': s['lit'] += L
        elif v == 'no': s['unlit'] += L
        else: s['notrec'] += L
        if t.get('maxspeed'): s['speeds'].add(t['maxspeed'])
        if t.get('sidewalk'): s['sidewalk'].add(t['sidewalk'])
        if M.walk.get(w['id']): s['walks'].add(M.walk[w['id']])
        s['dist'] = min(s['dist'], dmin); s['nodes'].update(nd)
    node_names = defaultdict(set)
    for nm, s in by.items():
        for n in s['nodes']: node_names[n].add(nm)
    rows = []
    for nm, s in sorted(by.items(), key=lambda x: x[1]['dist']):
        joins = sorted({x for n in s['nodes'] for x in node_names[n]} - {nm})
        rows.append({'name': nm, 'type': s['types'].most_common(1)[0][0], 'length_m': round(s['len']), 'lit_tagged_m': round(s['lit']), 'unlit_tagged_m': round(s['unlit']),
                     'lighting_not_recorded_m': round(s['notrec']), 'speed_limits': '/'.join(sorted(s['speeds'])), 'pavement_tag': '/'.join(sorted(s['sidewalk'])),
                     'waymarked_walks': '; '.join(sorted(s['walks'])), 'club_avoids': 'yes' if nm in AVOID else '', 'dist_from_start_m': round(s['dist']), 'joins': '; '.join(joins)})
    cross = []
    for n, nd in M.nodes.items():
        t = nd.get('tags', {})
        if n < 0: continue
        if t.get('highway') in ('traffic_signals', 'crossing') or t.get('crossing') or t.get('barrier') in ('stile', 'kissing_gate', 'gate', 'cattle_grid'):
            roads = sorted({x[0] for x in N.road_at.get(n, ())})
            kind = ('traffic lights' if (t.get('highway') == 'traffic_signals' or t.get('crossing') == 'traffic_signals') else
                    'zebra' if t.get('crossing') == 'zebra' or t.get('crossing_ref') == 'zebra' else
                    t.get('crossing') or t.get('barrier') or t.get('highway'))
            cross.append({'osm_node': n, 'kind': kind, 'island': t.get('crossing:island', ''), 'button': t.get('button_operated', ''), 'roads': '; '.join(roads),
                          'lat': round(nd['lat'], 6), 'lon': round(nd['lon'], 6), 'dist_from_start_m': round(hav((nd['lat'], nd['lon']), START_LL))})
    cross.sort(key=lambda r: r['dist_from_start_m'])
    for fn, data in (('streets.csv', rows), ('paths.csv', sorted(paths, key=lambda r: r['dist_from_start_m'])), ('crossings_and_gates.csv', cross)):
        with open(os.path.join(HERE, fn), 'w', newline='') as f:
            wr = csv.DictWriter(f, fieldnames=list(data[0].keys())); wr.writeheader(); wr.writerows(data)
        print(fn, len(data), 'rows')


def refresh():
    import urllib.request, urllib.parse
    lat, lon = START_LL; R = 9500
    q1 = f'[out:json][timeout:180];(way[highway](around:{R},{lat},{lon}););(._;>;);out body;'
    q2 = (f'[out:json][timeout:180];(way[landuse~"forest|residential|grass|meadow|recreation_ground|village_green"](around:{R},{lat},{lon});'
          f'way[natural~"wood|water"](around:{R},{lat},{lon});way[leisure~"park|nature_reserve|golf_course"](around:{R},{lat},{lon});'
          f'way[waterway~"river|canal"](around:{R},{lat},{lon});relation[landuse~"forest|residential"](around:{R},{lat},{lon});'
          f'relation[natural~"wood|water"](around:{R},{lat},{lon});relation[leisure~"park|nature_reserve"](around:{R},{lat},{lon});'
          f'relation[route~"hiking|foot"](around:{R},{lat},{lon}););out geom;')
    q3 = f'[out:json][timeout:180];(way[landuse~"residential|retail|commercial|industrial"](around:4000,{lat},{lon});relation[landuse~"residential|retail|commercial|industrial"](around:4000,{lat},{lon}););out geom;'
    for q, fn in ((q1, 'osm_paths.json'), (q2, 'osm_areas.json'), (q3, 'osm_landuse.json')):
        data = urllib.parse.urlencode({'data': q}).encode()
        for url in ('https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'):
            try:
                body = urllib.request.urlopen(urllib.request.Request(url, data, headers={'User-Agent': 'ripon-routes-script'}), timeout=240).read()
                json.loads(body); open(os.path.join(DATA, fn), 'wb').write(body); print('updated', fn, len(body)); break
            except Exception as ex:
                print('failed', url, ex)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sp = ap.add_subparsers(dest='cmd', required=True)
    r = sp.add_parser('route'); r.add_argument('--mode', default='trail', choices=['trail', 'club']); r.add_argument('--via', action='append', default=[])
    r.add_argument('--name', default='Route'); r.add_argument('--save', action='store_true'); r.add_argument('--out', default=os.path.join(HERE, 'routes', 'new'))
    l = sp.add_parser('loops'); l.add_argument('--mode', default='trail', choices=['trail', 'club']); l.add_argument('--km', type=float, required=True)
    l.add_argument('--n', type=int, default=5); l.add_argument('--save', action='store_true'); l.add_argument('--out', default=os.path.join(HERE, 'routes', 'new'))
    s = sp.add_parser('street'); s.add_argument('name')
    sp.add_parser('tables'); sp.add_parser('refresh')
    a = ap.parse_args()
    if a.cmd == 'refresh': return refresh()
    M = Map()
    if a.cmd == 'tables': return tables(M)
    if a.cmd == 'street':
        for row in csv.DictReader(open(os.path.join(HERE, 'streets.csv'))):
            if a.name.lower() in row['name'].lower(): print(json.dumps(row, indent=1))
        return
    N = Network(M, a.mode)
    if a.cmd == 'route':
        wps = [N.START] + [N.place(v) for v in a.via] + [N.START]
        res = N.route(wps)
        if not res: raise SystemExit('No route found between those places.')
        S, Wl = res; E = N.evaluate(S, Wl)
        print(summary(N, a.name, E)); print('\n'.join(f'  {d/1000:5.2f} km  {t}' for d, t in N.directions(S, Wl, E)))
        if a.save: print('saved', save_route(N, S, Wl, E, a.name, a.out))
    if a.cmd == 'loops':
        for i, (sc, (S, Wl), E) in enumerate(loops(N, a.km, a.n)):
            nm = f'{a.mode} loop {a.km:g}k #{i+1}'
            print(summary(N, nm, E)); print('  via: ' + ' > '.join(t.split(' onto ')[1].split(' (')[0] for d, t in N.directions(S, Wl, E) if int(t.split('(')[-1].split()[0]) > 300)); print()
            if a.save: print('saved', save_route(N, S, Wl, E, nm, a.out))


if __name__ == '__main__':
    main()
