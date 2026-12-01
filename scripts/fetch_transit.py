#!/usr/bin/env python3
"""Hämtar kollektivtrafiklinjer och hållplatser i Göteborgsområdet från
OpenStreetMap (Overpass API) och skriver kompakt GeoJSON till data/.

Körs:  python3 scripts/fetch_transit.py
Data © OpenStreetMap-bidragsgivare, ODbL.
"""
import json
import math
import os
import ssl
import sys
import time
import urllib.parse
import urllib.request
from collections import defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "data")
CACHE = os.path.join(ROOT, "scripts", ".overpass_cache.json")

ENDPOINT = "https://overpass-api.de/api/interpreter"

# Område där en linje måste ha minst en del för att tas med (Göteborg + närområde)
QUERY_BBOX = (57.60, 11.75, 57.82, 12.15)  # syd, väst, nord, öst
# Geometri klipps mot ett större område så att pendeltåg till t.ex. Alingsås syns
CLIP_BBOX = (57.30, 11.40, 58.10, 12.70)

MODES = ["tram", "bus", "ferry", "train", "light_rail"]

QUERY = f"""
[out:json][timeout:300];
rel["type"="route"]["route"~"^({'|'.join(MODES)})$"]({','.join(map(str, QUERY_BBOX))})->.r;
.r out geom;
node(r.r)->.n;
.n out;
"""


def fetch():
    if os.path.exists(CACHE) and "--refresh" not in sys.argv:
        with open(CACHE) as f:
            return json.load(f)
    ctx = ssl.create_default_context()
    ca = "/root/.ccr/ca-bundle.crt"
    if os.path.exists(ca):
        ctx.load_verify_locations(ca)
    body = urllib.parse.urlencode({"data": QUERY}).encode()
    for attempt in range(4):
        try:
            req = urllib.request.Request(
                ENDPOINT, data=body, headers={"User-Agent": "gbg-transit-map/1.0"}
            )
            with urllib.request.urlopen(req, context=ctx, timeout=400) as r:
                data = json.load(r)
            with open(CACHE, "w") as f:
                json.dump(data, f)
            return data
        except Exception as e:  # noqa: BLE001
            print(f"Försök {attempt + 1} misslyckades: {e}", file=sys.stderr)
            time.sleep(10 * (attempt + 1))
    sys.exit("Kunde inte hämta data från Overpass")


def in_bbox(lat, lon, b):
    return b[0] <= lat <= b[2] and b[1] <= lon <= b[3]


def simplify(pts, tol):
    """Douglas–Peucker på (lon, lat)-punkter, tolerans i grader."""
    if len(pts) < 3:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    k = math.cos(math.radians(57.7))
    while stack:
        a, b = stack.pop()
        ax, ay = pts[a][0] * k, pts[a][1]
        bx, by = pts[b][0] * k, pts[b][1]
        dx, dy = bx - ax, by - ay
        norm = dx * dx + dy * dy
        best, idx = 0.0, -1
        for i in range(a + 1, b):
            px, py = pts[i][0] * k, pts[i][1]
            if norm == 0:
                d = math.hypot(px - ax, py - ay)
            else:
                t = max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / norm))
                d = math.hypot(px - (ax + t * dx), py - (ay + t * dy))
            if d > best:
                best, idx = d, i
        if best > tol and idx > 0:
            keep[idx] = True
            stack += [(a, idx), (idx, b)]
    return [p for p, kk in zip(pts, keep) if kk]


def chain(segments):
    """Slår ihop segment som delar ändpunkter till längre polylinjer."""
    segs = [list(s) for s in segments if len(s) >= 2]
    ends = defaultdict(list)
    for i, s in enumerate(segs):
        ends[tuple(s[0])].append(i)
        ends[tuple(s[-1])].append(i)
    used = [False] * len(segs)
    out = []
    for i in range(len(segs)):
        if used[i]:
            continue
        used[i] = True
        line = segs[i][:]
        for direction in (0, 1):
            while True:
                tip = tuple(line[-1])
                nxt = None
                for j in ends[tip]:
                    if not used[j] and len(ends[tip]) == 2:
                        nxt = j
                        break
                if nxt is None:
                    break
                used[nxt] = True
                s = segs[nxt]
                line += (s if tuple(s[0]) == tip else s[::-1])[1:]
            line.reverse()
        out.append(line)
    return out


def clip(line):
    """Delar upp en polylinje i delar som ligger inom CLIP_BBOX."""
    parts, cur = [], []
    for lon, lat in line:
        if in_bbox(lat, lon, CLIP_BBOX):
            cur.append([lon, lat])
        elif cur:
            parts.append(cur)
            cur = []
    if cur:
        parts.append(cur)
    return [p for p in parts if len(p) >= 2]


def mode_of(tags):
    m = tags.get("route")
    return "tram" if m == "light_rail" else m


def main():
    data = fetch()
    elements = data["elements"]
    nodes = {e["id"]: e for e in elements if e["type"] == "node"}
    rels = [e for e in elements if e["type"] == "relation"]
    print(f"{len(rels)} relationer, {len(nodes)} noder")

    lines = {}  # (mode, ref) -> info
    for r in rels:
        t = r.get("tags", {})
        net = (t.get("network", "") + " " + t.get("operator", "")).lower()
        mode = mode_of(t)
        ref = t.get("ref") or t.get("name", "?")
        # Behåll Västtrafik + ev. otaggade färjor/pendeltåg i området
        if "västtrafik" not in net and "vasttrafik" not in net and mode not in ("ferry", "train"):
            continue
        key = (mode, ref)
        L = lines.setdefault(
            key,
            {
                "mode": mode,
                "ref": ref,
                "names": set(),
                "termini": set(),
                "colour": None,
                "text_colour": None,
                "network": t.get("network") or t.get("operator") or "",
                "ways": {},
                "stops": [],
            },
        )
        if t.get("name"):
            L["names"].add(t["name"])
        for k in ("from", "to"):
            if t.get(k):
                L["termini"].add(t[k])
        if t.get("colour") and not L["colour"]:
            L["colour"] = t["colour"]
        if t.get("text_colour") and not L["text_colour"]:
            L["text_colour"] = t["text_colour"]
        for m in r.get("members", []):
            if m["type"] == "way" and m.get("geometry") and m["role"] in ("", "forward", "backward", "route"):
                L["ways"][m["ref"]] = [[round(p["lon"], 6), round(p["lat"], 6)] for p in m["geometry"] if p]
            elif m["type"] == "node" and m["role"].startswith(("stop", "platform")):
                n = nodes.get(m["ref"])
                if n and n.get("tags", {}).get("name"):
                    L["stops"].append(n)

    # Hållplatser: gruppera på namn + närhet
    stops = []  # {name, lat, lon, n, lines:set}
    def find_stop(name, lat, lon):
        for s in stops:
            if s["name"] == name and abs(s["lat"] - lat) < 0.004 and abs(s["lon"] - lon) < 0.007:
                return s
        return None

    features = []
    for (mode, ref), L in sorted(lines.items(), key=lambda kv: (kv[0][0], kv[0][1])):
        polys = []
        for line in chain(L["ways"].values()):
            for part in clip(line):
                part = simplify(part, 0.000035)
                polys.append([[round(x, 5), round(y, 5)] for x, y in part])
        if not polys:
            continue
        line_id = f"{mode}-{ref}"
        stop_names = []
        for n in L["stops"]:
            name = n["tags"]["name"]
            if not in_bbox(n["lat"], n["lon"], CLIP_BBOX):
                continue
            s = find_stop(name, n["lat"], n["lon"])
            if s is None:
                s = {"name": name, "lat": n["lat"], "lon": n["lon"], "n": 1, "lines": set(), "modes": set()}
                stops.append(s)
            else:  # glidande medelpunkt
                s["lat"] = (s["lat"] * s["n"] + n["lat"]) / (s["n"] + 1)
                s["lon"] = (s["lon"] * s["n"] + n["lon"]) / (s["n"] + 1)
                s["n"] += 1
            s["lines"].add(line_id)
            s["modes"].add(mode)
            if name not in stop_names:
                stop_names.append(name)
        termini = sorted(L["termini"])
        features.append(
            {
                "type": "Feature",
                "properties": {
                    "id": line_id,
                    "mode": mode,
                    "ref": ref,
                    "name": sorted(L["names"], key=len)[0] if L["names"] else ref,
                    "termini": termini,
                    "colour": L["colour"],
                    "text_colour": L["text_colour"],
                    "network": L["network"],
                    "stops": stop_names,
                },
                "geometry": {"type": "MultiLineString", "coordinates": polys},
            }
        )

    stop_features = []
    for i, s in enumerate(sorted(stops, key=lambda s: s["name"])):
        stop_features.append(
            {
                "type": "Feature",
                "properties": {
                    "id": i,
                    "name": s["name"],
                    "lines": sorted(s["lines"]),
                    "modes": sorted(s["modes"]),
                },
                "geometry": {"type": "Point", "coordinates": [round(s["lon"], 5), round(s["lat"], 5)]},
            }
        )

    os.makedirs(OUT_DIR, exist_ok=True)
    meta = {"source": "© OpenStreetMap contributors (ODbL)", "generated": time.strftime("%Y-%m-%d")}
    with open(os.path.join(OUT_DIR, "lines.geojson"), "w") as f:
        json.dump({"type": "FeatureCollection", "metadata": meta, "features": features}, f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(OUT_DIR, "stops.geojson"), "w") as f:
        json.dump({"type": "FeatureCollection", "metadata": meta, "features": stop_features}, f, ensure_ascii=False, separators=(",", ":"))
    by_mode = defaultdict(int)
    for ft in features:
        by_mode[ft["properties"]["mode"]] += 1
    print(f"{len(features)} linjer {dict(by_mode)}, {len(stop_features)} hållplatser")


if __name__ == "__main__":
    main()
