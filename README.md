# Ripon Run Finder

A website that plans running loops in and around Ripon, from 2 to 15 km.

Filters:
- distance
- daylight or after dark (lit streets and pavements only)
- how many road crossings you'll put up with
- surface (roads, a mix or trails)
- direction
- stiles and steps
- main roads
- start point (pick one or tap the map)

Everything runs in the visitor's browser, so there's no server to keep running. GitHub Pages hosts it.

## How it works

- `site/data/graph.json` holds every street, lane and path within 9.5 km of the Jack Laugher Leisure Centre. It comes from OpenStreetMap and records:
  - lighting
  - speed limits
  - which roads each junction or crossing point sits on
  - traffic lights, zebras, stiles and gates
  - public rights of way and waymarked walks
- `site/data/library.json` holds about 600 ready-made loops from the leisure centre. They cover every half kilometre and a spread of filter settings, and the best loop in each compass direction is kept, so it isn't all the west of town.
- `site/data/curated.json` holds the hand-checked routes: the run club's five 5 km routes and three trail loops.
- Road crossings are counted by working out which pavement you'd be on: at each junction the planner finds which main-road arms you'd have to cross to get from the pavement you arrive on to the one you leave on, and picks the side of the road for the whole run that needs the fewest crossings. The site's *How it works* tab explains this and every filter.
- `site/engine.js` is the route planner. It runs in a Web Worker (`site/worker.js`).
  - For each search, it first checks the ready-made and hand-checked loops against your filters.
  - If fewer than four fit, or you ask for different runs, it plans new loops on the spot, usually in 1–3 seconds.
  - The progress bar counts the loops it has tried, and the time left is worked out from how long they're taking.
- `site/app.js` and `site/index.html` are the page. The map uses Leaflet with OpenStreetMap tiles.

## Rebuilding the data

```bash
python3 tools/export_graph.py
node tools/curated.js
node tools/build_library.js
node tools/catalogue.js
```

- `export_graph.py` turns `osm/` into `site/data/graph.json`.
- `curated.js` updates `site/data/curated.json` from `curated/`.
- `build_library.js` takes about 6 minutes and writes `site/data/library.json`.
- `catalogue.js` updates the run index, `site/data/catalogue.json`, and writes each run's number into `library.json` and `curated.json`. It only ever adds numbers. A run already in the index keeps its number, and runs that drop out of the library stay listed. Every run is stored as a code (its junction coordinates plus its length), so the index survives map rebuilds. Each run also keeps a simplified outline (`shape`). If a rebuild rules out a road or path a run uses, the run is retired rather than removed. `export_graph.py` writes the ruled-out roads and the reasons to `tools/ruled_out.json`, and `catalogue.js` uses it to record which stretch is affected and why. Avoided streets are listed there without their names. A retired run still opens from its number: it's drawn as it was, with the ruled-out stretch in red, and it can't be followed or downloaded. Never delete or regenerate `catalogue.json` from scratch, or the numbers people have saved will point at different runs.

Outside town, routes never run along an A or B road (OSM trunk, primary or secondary) with no pavement recorded and a limit of 40 mph or more. After dark this applies to every class of road. Where no limit is recorded, it's taken as 30 mph if the same road is 30 mph at both ends of that stretch or it has street lights, and 60 mph otherwise (`fast_no_pavement`, `speed_guess` and `infer_speeds` in `tools/ripon_routes.py`).

Roads known locally to have no pavement and fast traffic also go under `no_pavement` in `tools/preferences.json`. Each entry names a road `ref`, a longitude range and a minimum speed limit, and routes never run along that stretch. Crossing it is still allowed. At the moment the only entry is Boroughbridge Road (B6265) from the racecourse entrance east. The opposite list, `run_ok`, allows short stretches that local knowledge says are fine despite the data. At the moment it holds about 200 m of Studley Road (B6265) past the 30 mph limit, daylight only, to reach the Ripon Sanctuary Way footpath.

Any streets to leave out of every route go in `tools/avoid_streets.local.json` (`{"avoid_streets": ["Street name", ...]}`). That file is kept off GitHub; the published map data already has those streets removed.

To refresh the OpenStreetMap data itself, run `python3 tools/ripon_routes.py refresh` (it writes to `osm/`), then rebuild as above. After changing anything under `site/`, bump the `?v=` numbers in `index.html` and `worker.js` so browsers fetch the new files.

## Publishing

1. Push to `main`.
2. Under **Settings → Pages**, set **Source** to **GitHub Actions**.

The workflow in `.github/workflows/pages.yml` publishes the `site/` folder.

Map data © OpenStreetMap contributors, ODbL.
