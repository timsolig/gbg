#!/usr/bin/env python3
"""Bygger data/lines.geojson och data/stops.geojson från Västtrafiks
tidtabelldata (GTFS Regional från Trafiklab/Samtrafiken).

GTFS är Västtrafiks egna data och därför komplett, till skillnad från
OpenStreetMap där vissa linjer bara är delvis inlagda.

Körs:  TRAFIKLAB_KEY=... python3 scripts/fetch_gtfs.py
  eller python3 scripts/fetch_gtfs.py --zip vt.zip   (redan nedladdad fil)
Nyckel: gratis på trafiklab.se, API "GTFS Regional Static" (inte Realtime;
varje API har sin egen nyckel).
Data © Västtrafik/Samtrafiken, CC0.
"""
import csv
import io
import json
import os
import sys
import time
import urllib.error
import urllib.request
import zipfile
from collections import Counter, defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fetch_transit import QUERY_BBOX, CLIP_BBOX, OUT_DIR, in_bbox, simplify, clip  # noqa: E402

# Västtrafiks flöde heter "vt" i GTFS Regional
URL = "https://opendata.samtrafiken.se/gtfs/vt/vt.zip?key={key}"
MODE_WORD = {"tram": "Spårvagn", "bus": "Buss", "ferry": "Färja", "train": "Tåg"}
GENERIC = {"BUSS", "TÅG", "TAG", "FÄRJA", "SPÅRVAGN", "ERSÄTTNINGSBUSS"}
MAX_SHAPES = 6        # högst så många olika sträckningar per linje
MIN_SHARE = 0.03      # sträckningar med färre turer än så ignoreras


def mode_of(route_type):
    t = int(route_type or 3)
    if t in (0, 5, 900) or 900 <= t < 1000:
        return "tram"
    if t in (2,) or 100 <= t < 200 or 400 <= t < 500:
        return "train"
    if t in (4,) or 1000 <= t < 1300:
        return "ferry"
    return "bus"


def rows(z, name):
    try:
        f = z.open(name)
    except KeyError:
        return
    yield from csv.DictReader(io.TextIOWrapper(f, encoding="utf-8-sig"))


def download():
    if "--zip" in sys.argv:
        return sys.argv[sys.argv.index("--zip") + 1]
    key = (os.environ.get("TRAFIKLAB_KEY") or "").strip()
    if not key:
        sys.exit("TRAFIKLAB_KEY saknas")
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".vt_gtfs.zip")
    req = urllib.request.Request(URL.format(key=key), headers={"Accept-Encoding": "gzip"})
    try:
        with urllib.request.urlopen(req, timeout=600) as r, open(path, "wb") as f:
            while chunk := r.read(1 << 20):
                f.write(chunk)
    except urllib.error.HTTPError as e:
        hint = {401: "nyckeln saknas eller är felaktig",
                403: "nyckeln gäller inte GTFS Regional Static (fel API i Trafiklab-projektet) eller är inte aktiv än",
                429: "för många anrop, kvoten är slut för i dag"}.get(e.code, "")
        sys.exit(f"Trafiklab svarade HTTP {e.code}: {hint}")
    print(f"Hämtade {os.path.getsize(path) // 1_000_000} MB")
    return path


def main():
    z = zipfile.ZipFile(download())

    # Hållplatser; plattformar grupperas till sin hållplats (parent_station)
    stops, parent = {}, {}
    for r in rows(z, "stops.txt"):
        stops[r["stop_id"]] = (r["stop_name"].strip(), float(r["stop_lat"]), float(r["stop_lon"]))
        if r.get("parent_station"):
            parent[r["stop_id"]] = r["parent_station"]
    station = lambda sid: parent.get(sid, sid) if parent.get(sid, sid) in stops else sid

    routes = {r["route_id"]: r for r in rows(z, "routes.txt")}
    agencies = {r.get("agency_id", ""): r.get("agency_name", "") for r in rows(z, "agency.txt")}

    trips = {}
    for r in rows(z, "trips.txt"):
        if r["route_id"] in routes:
            trips[r["trip_id"]] = (r["route_id"], r.get("shape_id") or "", r.get("direction_id") or "0")

    # Stopplistor per tur (bara hållplats-id i ordning; id:n delas för att spara minne)
    sid_of = {sid: sys.intern(station(sid)) for sid in stops}
    seq = defaultdict(list)
    for r in rows(z, "stop_times.txt"):
        if r["trip_id"] in trips:
            seq[r["trip_id"]].append((int(r["stop_sequence"]), sid_of.get(r["stop_id"]) or sys.intern(r["stop_id"])))

    # Gruppera turer efter (linje, sträckning) där sträckningen = stopplistan
    variants = defaultdict(Counter)   # route_id -> Counter{(shape, stops tuple): n}
    for tid, lst in seq.items():
        route_id, shape_id, _ = trips[tid]
        lst.sort()
        st = tuple(s for _, s in lst)
        # Samma linjenummer finns i flera orter: bara turer som går i Göteborgsområdet
        if sum(1 for x in st if x in stops and in_bbox(stops[x][1], stops[x][2], QUERY_BBOX)) >= 2:
            variants[route_id][(shape_id, st)] += 1
    del seq

    # Linjer grupperas på (trafikslag, linjenummer)
    lines = defaultdict(lambda: {"variants": Counter(), "colour": None, "text": None, "agency": set(), "long": set()})
    for route_id, var in variants.items():
        r = routes[route_id]
        mode = mode_of(r.get("route_type"))
        ref = (r.get("route_short_name") or r.get("route_long_name") or route_id).strip()
        if ref.upper() in GENERIC:   # ersättningstrafik m.m. utan riktigt linjenummer
            continue
        L = lines[(mode, ref)]
        L["variants"].update(var)
        if r.get("route_color") and not L["colour"]:
            L["colour"] = "#" + r["route_color"].lstrip("#")
        if r.get("route_text_color") and not L["text"]:
            L["text"] = "#" + r["route_text_color"].lstrip("#")
        L["agency"].add(agencies.get(r.get("agency_id", ""), "") or "Västtrafik")
        if r.get("route_long_name"):
            L["long"].add(r["route_long_name"].strip())

    # Välj sträckningar: de vanligaste, och bara linjer som rör Göteborgsområdet
    chosen = {}
    need_shapes = set()
    for key, L in lines.items():
        total = sum(L["variants"].values())
        picks = [v for v, n in L["variants"].most_common() if n >= total * MIN_SHARE][:MAX_SHAPES]
        if not any(in_bbox(stops[s][1], stops[s][2], QUERY_BBOX) for _, st in picks for s in st if s in stops):
            continue
        chosen[key] = picks
        need_shapes.update(sh for sh, _ in picks if sh)

    shapes = defaultdict(list)
    for r in rows(z, "shapes.txt"):
        if r["shape_id"] in need_shapes:
            shapes[r["shape_id"]].append((int(r["shape_pt_sequence"]), float(r["shape_pt_lon"]), float(r["shape_pt_lat"])))

    # GTFS saknar ofta linjefärger: ta dem från data/line_colours.json (från OSM)
    try:
        with open(os.path.join(OUT_DIR, "line_colours.json")) as f:
            known_colours = json.load(f)
    except OSError:
        known_colours = {}

    stop_out = {}  # station id -> {name, lat, lon, lines, modes}
    features = []
    for (mode, ref), picks in sorted(chosen.items()):
        L = lines[(mode, ref)]
        line_id = f"{mode}-{ref}"
        if not L["colour"] and line_id in known_colours:
            L["colour"], L["text"] = known_colours[line_id]
        polys, seen = [], set()
        for sh, st in picks:
            if sh and shapes.get(sh):
                pts = [[lon, lat] for _, lon, lat in sorted(shapes[sh])]
            else:
                pts = [[stops[s][2], stops[s][1]] for s in st if s in stops]
            # samma sträckning åt andra hållet behöver inte ritas två gånger
            sig = frozenset((round(x, 3), round(y, 3)) for x, y in pts)
            if any(len(sig & o) > 0.9 * min(len(sig), len(o)) for o in seen):
                continue
            seen.add(sig)
            for part in clip(pts):
                part = simplify(part, 0.000035)
                polys.append([[round(x, 5), round(y, 5)] for x, y in part])
        if not polys:
            continue
        # Hållplatsnamn i ordning från den vanligaste sträckningen, övriga efter
        names, order = [], []
        for _, st in picks:
            for s in st:
                if s in stops and s not in order:
                    order.append(s)
        for s in order:
            name, lat, lon = stops[s]
            if not in_bbox(lat, lon, CLIP_BBOX):
                continue
            o = stop_out.setdefault(s, {"name": name, "lat": lat, "lon": lon, "lines": set(), "modes": set()})
            o["lines"].add(line_id)
            o["modes"].add(mode)
            if name not in names:
                names.append(name)
        main_stops = picks[0][1]
        termini = [stops[main_stops[0]][0], stops[main_stops[-1]][0]] if main_stops else []
        long_name = " – ".join(termini) if termini else (sorted(L["long"], key=len)[0] if L["long"] else "")
        features.append({
            "type": "Feature",
            "properties": {
                "id": line_id, "mode": mode, "ref": ref,
                "name": f"{MODE_WORD[mode]} {ref}: {long_name}",
                "termini": termini,
                "colour": L["colour"], "text_colour": L["text"],
                "network": ", ".join(sorted(a for a in L["agency"] if a)),
                "stops": names,
            },
            "geometry": {"type": "MultiLineString", "coordinates": polys},
        })

    # Plattformar utan gemensam hållplats men med samma namn slås ihop
    merged = []
    for s in sorted(stop_out.values(), key=lambda s: s["name"]):
        m = next((m for m in merged if m["name"] == s["name"]
                  and abs(m["lat"] - s["lat"]) < 0.003 and abs(m["lon"] - s["lon"]) < 0.005), None)
        if m is None:
            merged.append(dict(s, n=1))
        else:
            m["lat"] = (m["lat"] * m["n"] + s["lat"]) / (m["n"] + 1)
            m["lon"] = (m["lon"] * m["n"] + s["lon"]) / (m["n"] + 1)
            m["n"] += 1
            m["lines"] |= s["lines"]
            m["modes"] |= s["modes"]
    stop_features = []
    for i, s in enumerate(merged):
        stop_features.append({
            "type": "Feature",
            "properties": {"id": i, "name": s["name"], "lines": sorted(s["lines"]), "modes": sorted(s["modes"])},
            "geometry": {"type": "Point", "coordinates": [round(s["lon"], 5), round(s["lat"], 5)]},
        })

    os.makedirs(OUT_DIR, exist_ok=True)
    meta = {"source": "Västtrafik GTFS via Trafiklab (CC0)", "generated": time.strftime("%Y-%m-%d")}
    for name, feats in (("lines", features), ("stops", stop_features)):
        with open(os.path.join(OUT_DIR, f"{name}.geojson"), "w") as f:
            json.dump({"type": "FeatureCollection", "metadata": meta, "features": feats}, f, ensure_ascii=False, separators=(",", ":"))
    print(f"{len(features)} linjer {dict(Counter(f['properties']['mode'] for f in features))}, {len(stop_features)} hållplatser")


if __name__ == "__main__":
    main()
