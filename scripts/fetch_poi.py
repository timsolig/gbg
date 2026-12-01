#!/usr/bin/env python3
"""Hämtar service (butiker, restauranger, förskolor m.m.) i Göteborgsområdet från
OpenStreetMap via Overpass och skriver en kompakt data/poi.json.

Körs:  python3 scripts/fetch_poi.py
Data © OpenStreetMap-bidragsgivare, ODbL.
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from overpass import query  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "poi.json")
BBOX = "57.55,11.70,57.86,12.18"  # syd,väst,nord,öst

# id, namn, färg, emoji, Overpass-filter (ett eller flera)
CATEGORIES = [
    ("grocery", "Mataffärer", "#2e9e44", "🛒", ['["shop"~"^(supermarket|convenience|greengrocer)$"]']),
    ("restaurant", "Restauranger", "#e0582b", "🍽️", ['["amenity"~"^(restaurant|fast_food)$"]']),
    ("cafe", "Caféer & bagerier", "#a0673a", "☕", ['["amenity"="cafe"]', '["shop"="bakery"]']),
    ("bar", "Barer & pubar", "#8e3fb0", "🍺", ['["amenity"~"^(bar|pub)$"]']),
    ("preschool", "Förskolor", "#f2a900", "🧸", ['["amenity"="kindergarten"]']),
    ("school", "Skolor", "#d4880f", "🏫", ['["amenity"="school"]']),
    ("health", "Vård & tandvård", "#d93b3b", "🩺", ['["amenity"~"^(doctors|clinic|hospital|dentist)$"]', '["healthcare"="centre"]']),
    ("pharmacy", "Apotek", "#1aa391", "💊", ['["amenity"="pharmacy"]']),
    ("gym", "Träning & bad", "#2f6fdb", "🏋️", ['["leisure"~"^(fitness_centre|sports_centre|swimming_pool)$"]["access"!~"private"]']),
    ("playground", "Lekplatser", "#5bb318", "🛝", ['["leisure"="playground"]']),
    ("library", "Bibliotek", "#6b5bd6", "📚", ['["amenity"="library"]']),
    ("alcohol", "Systembolaget", "#c0392b", "🍷", ['["shop"="alcohol"]']),
    ("bike", "Cykelservice & -uthyrning", "#0a84c6", "🚲", ['["shop"="bicycle"]', '["amenity"~"^(bicycle_rental|bicycle_repair_station)$"]']),
    ("recycling", "Återvinning", "#5c7a3a", "♻️", ['["amenity"="recycling"]["recycling_type"~"^(centre|container)$"]']),
    ("parcel", "Post & paketombud", "#e3b505", "📦", ['["amenity"="post_office"]', '["amenity"="parcel_locker"]']),
]


def build_query():
    parts = []
    for _id, _n, _c, _e, filters in CATEGORIES:
        for f in filters:
            parts.append(f"nwr{f}({BBOX});")
    return "[out:json][timeout:300];(" + "".join(parts) + ");out center tags;"


def matches(tags, flt):
    """Enkel tolkning av våra egna filter (tillräcklig för listan ovan)."""
    import re
    for key, op, val in re.findall(r'\["([^"]+)"(=|~|!~)"([^"]+)"\]', flt):
        v = tags.get(key)
        if op == "=" and v != val:
            return False
        if op == "~" and (v is None or not re.search(val, v)):
            return False
        if op == "!~" and v is not None and re.search(val, v):
            return False
    return True


GREEN_OUT = os.path.join(ROOT, "data", "green.json")
GREEN_QUERY = (
    "[out:json][timeout:300];("
    f'way["leisure"~"^(park|nature_reserve|recreation_ground)$"]({BBOX});'
    f'relation["leisure"~"^(park|nature_reserve)$"]({BBOX});'
    f'way["landuse"~"^(forest|recreation_ground|meadow)$"]({BBOX});'
    f'relation["landuse"="forest"]({BBOX});'
    f'way["natural"="wood"]({BBOX});'
    f'relation["natural"="wood"]({BBOX});'
    ");out tags bb;"
)


def fetch_green():
    """Parker och natur som [lat, lon, ungefärlig yta m², namn, typ]. Ytan uppskattas
    från omslutande rektangel (×0,6) – tillräckligt för att jämföra områden."""
    import math
    data = query(GREEN_QUERY, cache=os.path.join(ROOT, "scripts", ".green_cache.json"))
    out = []
    for e in data["elements"]:
        b = e.get("bounds")
        if not b:
            continue
        lat = (b["minlat"] + b["maxlat"]) / 2
        lon = (b["minlon"] + b["maxlon"]) / 2
        h = (b["maxlat"] - b["minlat"]) * 111320
        w = (b["maxlon"] - b["minlon"]) * 111320 * math.cos(math.radians(lat))
        area = h * w * 0.6
        if area < 5000:
            continue
        t = e.get("tags", {})
        kind = t.get("leisure") or t.get("landuse") or t.get("natural") or ""
        out.append([round(lat, 5), round(lon, 5), int(area), t.get("name", "")[:60], kind])
    out.sort(key=lambda x: -x[2])
    with open(GREEN_OUT, "w") as f:
        json.dump({"generated": time.strftime("%Y-%m-%d"), "items": out}, f, ensure_ascii=False, separators=(",", ":"))
    print(f"{len(out)} grönområden")


def main():
    fetch_green()
    data = query(build_query(), cache=os.path.join(ROOT, "scripts", ".poi_cache.json"))
    items = []
    seen = set()
    for e in data["elements"]:
        tags = e.get("tags", {})
        lat = e.get("lat") or (e.get("center") or {}).get("lat")
        lon = e.get("lon") or (e.get("center") or {}).get("lon")
        if lat is None or lon is None:
            continue
        cat = None
        for i, c in enumerate(CATEGORIES):
            if any(matches(tags, f) for f in c[4]):
                cat = i
                break
        if cat is None:
            continue
        key = (e["type"], e["id"])
        if key in seen:
            continue
        seen.add(key)
        name = tags.get("name") or tags.get("brand") or tags.get("operator") or ""
        addr = " ".join(x for x in (tags.get("addr:street"), tags.get("addr:housenumber")) if x)
        extra = {}
        for k_out, k_in in (("h", "opening_hours"), ("w", "website"), ("o", "operator"), ("c", "cuisine")):
            if tags.get(k_in):
                extra[k_out] = tags[k_in][:200]
        if not extra.get("w") and tags.get("contact:website"):
            extra["w"] = tags["contact:website"][:200]
        kind = tags.get("shop") or tags.get("amenity") or tags.get("leisure") or tags.get("healthcare") or ""
        items.append([round(lat, 5), round(lon, 5), cat, name, addr, kind, extra] if extra else
                     [round(lat, 5), round(lon, 5), cat, name, addr, kind])
    items.sort(key=lambda x: (x[2], x[0]))
    out = {
        "generated": time.strftime("%Y-%m-%d"),
        "source": "© OpenStreetMap contributors (ODbL)",
        "categories": [{"id": c[0], "name": c[1], "colour": c[2], "icon": c[3]} for c in CATEGORIES],
        "items": items,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    counts = {}
    for it in items:
        counts[CATEGORIES[it[2]][0]] = counts.get(CATEGORIES[it[2]][0], 0) + 1
    print(f"{len(items)} platser: {counts}")


if __name__ == "__main__":
    main()
