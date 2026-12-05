"""Export the Ripon street/path network as compact JSON for the website (site/data/graph.json)."""
import json, os, sys, math
sys.path.insert(0, os.path.dirname(__file__))
import ripon_routes as RR

M = RR.Map()
club = RR.Network(M, 'club')
trail = RR.Network(M, 'trail')

def key(w): return w['id']
cw = {w['id']: w for w in club.winfo if w['id'] > 0}
tw = {w['id']: w for w in trail.winfo if w['id'] > 0}
CLS = ['trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service', 'footway', 'path', 'track',
       'bridleway', 'cycleway', 'pedestrian', 'steps', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link']
TK = ['pavement', 'trail', 'town path', 'path?', 'main road', 'town road', 'fast lane', 'lane', 'service', 'quiet road', 'quiet lane', 'residential']
LIGHT = ['lit', 'unknown', 'unlit']
rids = {}; names = []; walks = []
def rid_of(t, osmid):
    k = t.get('name') or t.get('ref') or f'w{osmid}'
    if k not in rids: rids[k] = len(rids); names.append(t.get('name') or t.get('ref') or '')
    return rids[k]
def walk_idx(w):
    if not w: return -1
    if w not in walks: walks.append(w)
    return walks.index(w)

node_idx = {}; lat = []; lon = []
def nid(n):
    if n not in node_idx:
        node_idx[n] = len(lat); p = M.ll(n); lat.append(round(p[0] * 1e6)); lon.append(round(p[1] * 1e6))
    return node_idx[n]

S = -1
nid(S)                       # node 0 = start point
ways = []; edges = []
seen_way = set()
for w in M.ways:
    if w['id'] not in cw and w['id'] not in tw: continue
    W = tw.get(w['id']) or cw.get(w['id'])
    t = W['tags']
    nd = [n for n in w['nodes'] if n in M.nodes]
    wi = len(ways)
    tk = tw[w['id']]['kind'] if w['id'] in tw else None
    flags = 0
    if w['id'] in cw: flags |= 1                        # usable in club (night/road) network
    if t.get('lit') == 'yes': flags |= 2
    if W['green']: flags |= 4
    if W['built']: flags |= 8
    if t['highway'] in RR.FOOT and t.get('footway') not in ('sidewalk', 'crossing'): flags |= 16   # off-road path
    if t.get('surface') in ('asphalt', 'paved', 'concrete', 'paving_stones', 'sett') or (t['highway'] not in RR.FOOT): flags |= 32  # paved (roads assumed paved)
    ways.append([rid_of(t, w['id']), CLS.index(t['highway']) if t['highway'] in CLS else 7, TK.index(tk) if tk else -1,
                 LIGHT.index(W['light']), flags, walk_idx(t.get('_walk'))])
    for a, b in zip(nd, nd[1:]):
        edges += [nid(a), nid(b), wi]
# start link (leisure centre access road)
g = RR.PREFS['start']['gate_node']
ways.append([rid_of({'name': 'Leisure centre'}, -1), 7, TK.index('service'), 0, 1 | 2 | 8 | 32, -1])
edges += [0, nid(g), len(ways) - 1]

# node features: crossings, barriers, busy roads present at the node
sig = []; zebra = []; marked = []; stile = []; gate = []
busy = {}
arms = []
BUSYC = {'trunk': 0, 'primary': 1, 'secondary': 2, 'tertiary': 3, 'trunk_link': 0, 'primary_link': 1, 'secondary_link': 2, 'tertiary_link': 3}
# how many edges of each main road meet at each node (1 = road ends here, 2+ = passes through)
from collections import defaultdict
road_deg = defaultdict(dict)
for w in M.ways:
    t = w['tags']
    if t.get('highway') not in BUSYC: continue
    nd = [n for n in w['nodes'] if n in M.nodes]
    nm = t.get('name') or t.get('ref') or str(w['id'])
    for i, n in enumerate(nd):
        c = (1 if i > 0 else 0) + (1 if i < len(nd) - 1 else 0)
        k = (nm, t['highway'], RR.mph(t))
        road_deg[n][k] = road_deg[n].get(k, 0) + c
road_deg = {n: [(k[0], k[1], k[2], v) for k, v in d.items()] for n, d in road_deg.items()}
# every main-road arm leaving each node, with its compass bearing (for working out which pavement you're on)
def brg(p, q):
    import math as m
    y = m.sin(m.radians(q[1] - p[1])) * m.cos(m.radians(q[0])); x = m.cos(m.radians(p[0])) * m.sin(m.radians(q[0])) - m.sin(m.radians(p[0])) * m.cos(m.radians(q[0])) * m.cos(m.radians(q[1] - p[1]))
    return round((m.degrees(m.atan2(y, x)) + 360) % 360)
road_arms = defaultdict(list)
for w in M.ways:
    t = w['tags']
    if t.get('highway') not in BUSYC: continue
    nd = [n for n in w['nodes'] if n in M.nodes]
    nm = t.get('name') or t.get('ref') or str(w['id'])
    sp = RR.mph(t); cls = t['highway']
    fast = 1 if ((cls in ('trunk', 'primary', 'trunk_link', 'primary_link') and (sp or 60) > 30) or (sp or 30) >= 50) else 0
    for i, n in enumerate(nd):
        for j in (i - 1, i + 1):
            if 0 <= j < len(nd): road_arms[n].append((nm, fast, brg(M.ll(n), M.ll(nd[j]))))
for n, i in node_idx.items():
    if n < 0: continue
    t = M.nodes[n].get('tags', {})
    if t.get('highway') == 'traffic_signals' or t.get('crossing') == 'traffic_signals' or t.get('crossing:signals') == 'yes': sig.append(i)
    elif t.get('crossing') == 'zebra' or t.get('crossing_ref') == 'zebra' or t.get('crossing:markings') == 'zebra': zebra.append(i)   # black-and-white zebra: traffic must stop
    elif t.get('crossing') in ('marked', 'uncontrolled'): marked.append(i)   # painted crossing point, no lights or zebra
    if t.get('barrier') == 'stile': stile.append(i)
    elif t.get('barrier') in ('gate', 'kissing_gate', 'swing_gate'): gate.append(i)
    rs = []
    for nm, cls, sp, dg in road_deg.get(n, ()):
        if cls in BUSYC:
            k = nm if not nm.isdigit() else f'w{nm}'
            if k not in rids: rids[k] = len(rids); names.append('' if nm.isdigit() else nm)
            fast = 1 if ((cls in ('trunk', 'primary', 'trunk_link', 'primary_link') and (sp or 60) > 30) or (sp or 30) >= 50) else 0
            rs.append([rids[k], BUSYC[cls], fast, min(dg, 2)])   # dg 1 = the road ends here (a side-road mouth), 2 = it runs through
    if rs: busy[i] = rs
    ar = []
    for nm, fast, b in road_arms.get(n, ()):
        k = nm if not nm.isdigit() else f'w{nm}'
        if k not in rids: rids[k] = len(rids); names.append('' if nm.isdigit() else nm)
        ar += [rids[k], fast, b]
    if ar: arms.append([i] + ar)

def delta(a):
    out = [a[0]]
    for x, y in zip(a, a[1:]): out.append(y - x)
    return out
G = {'v': 1, 'built': '2026-12-04', 'start': [RR.START_LL[0], RR.START_LL[1]], 'lat': delta(lat), 'lon': delta(lon), 'edges': edges, 'ways': ways,
     'names': names, 'walks': walks, 'cls': CLS, 'tk': TK, 'sig': sig, 'zebra': zebra, 'marked': marked, 'stile': stile, 'gate': gate,
     'busy': [[i] + sum(v, []) for i, v in busy.items()], 'arms': arms}
out = os.path.join(os.path.dirname(__file__), '..', 'site', 'data', 'graph.json')
json.dump(G, open(out, 'w'), separators=(',', ':'))
print('nodes', len(lat), 'ways', len(ways), 'edges', len(edges) // 3, 'busy nodes', len(busy), 'bytes', os.path.getsize(out))

# Roads and paths left out of the map for safety (or at the run club's request), with the reason. The run index
# (tools/catalogue.js) uses this to say why a run had to be retired. Avoided streets are listed without their names.
ruled = []
for w in M.ways:
    t = w['tags']
    if t.get('highway') not in RR.ROADS: continue
    nd = [n for n in w['nodes'] if n in M.nodes]
    if len(nd) < 2: continue
    mid = M.ll(nd[len(nd) // 2]); built = M.built.has(mid)
    nm = t.get('name') or t.get('ref') or 'an unnamed road'
    if t.get('ref') and t.get('name'): nm = f"{t['name']} ({t['ref']})"
    if RR.no_pavement(t, mid): nm, why = next((r['label'], r['why']) for r in RR.NO_PAVEMENT if r.get('ref') == t.get('ref'))
    elif RR.fast_no_pavement(t, built, False) and not RR.run_ok(t, mid, False): why = f"no pavement and a {RR.speed_guess(t)} mph limit"
    elif t.get('name') in RR.AVOID: nm, why = 'a street', 'left out at the run club\'s request'
    else: continue
    ruled.append({'road': nm, 'why': why, 'll': [[round(M.ll(n)[0], 5), round(M.ll(n)[1], 5)] for n in nd]})
out2 = os.path.join(os.path.dirname(__file__), 'ruled_out.json')
json.dump(ruled, open(out2, 'w'), separators=(',', ':'))
print('ruled-out ways', len(ruled), 'bytes', os.path.getsize(out2))
