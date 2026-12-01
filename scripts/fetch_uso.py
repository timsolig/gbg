#!/usr/bin/env python3
"""Hämtar Polisens gränser för utsatta områden (lägesbild, GeoJSON i SWEREF 99 TM)
och skriver data/uso.geojson i WGS84, filtrerat till region Väst.

Källa: https://polisen.se/om-polisen/polisens-arbete/utsatta-omraden/
Körs:  pip install pyproj && python3 scripts/fetch_uso.py
Listan uppdateras ungefär vartannat år, så skriptet körs vid behov.
"""
import io
import json
import os
import re
import ssl
import sys
import urllib.request
import zipfile

from pyproj import Transformer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "uso.geojson")
PAGE = "https://polisen.se/om-polisen/polisens-arbete/utsatta-omraden/"
REGION = "Väst"


def get(url):
    ctx = ssl.create_default_context()
    ca = "/root/.ccr/ca-bundle.crt"
    if os.path.exists(ca):
        ctx.load_verify_locations(ca)
    req = urllib.request.Request(url, headers={"User-Agent": "gbg-map/1.0 (github.com/timsolig/gbg)"})
    with urllib.request.urlopen(req, context=ctx, timeout=60) as r:
        return r.read()


def main():
    html = get(PAGE).decode("utf-8", "replace")
    links = re.findall(r'href="([^"]*uso_(\d{4})_geojson\.zip)"', html)
    if not links:
        sys.exit("Hittade ingen GeoJSON-länk på polisens sida")
    href, year = max(links, key=lambda x: x[1])
    url = href if href.startswith("http") else "https://polisen.se" + href
    with zipfile.ZipFile(io.BytesIO(get(url))) as z:
        name = next(n for n in z.namelist() if n.lower().endswith((".geojson", ".json")))
        src = json.loads(z.read(name))

    crs = (src.get("crs") or {}).get("properties", {}).get("name", "EPSG:3006")
    tr = Transformer.from_crs(crs, "EPSG:4326", always_xy=True)

    def ring(r):
        out, last = [], None
        for x, y in r:
            lon, lat = tr.transform(x, y)
            p = [round(lon, 5), round(lat, 5)]
            if p != last:
                out.append(p)
                last = p
        return out

    feats = []
    for f in src["features"]:
        p = f["properties"]
        if p.get("REGION") != REGION:
            continue
        g = f["geometry"]
        if g["type"] == "Polygon":
            coords = [ring(r) for r in g["coordinates"]]
        elif g["type"] == "MultiPolygon":
            coords = [[ring(r) for r in poly] for poly in g["coordinates"]]
        else:
            continue
        feats.append({
            "type": "Feature",
            "properties": {
                "name": p.get("NAMN", "").strip(),
                "category": p.get("KATEGORI", "").strip(),
                "place": p.get("ORT", "").strip(),
                "since": (p.get("AKTUALITET_START") or "").strip(),
            },
            "geometry": {"type": g["type"], "coordinates": coords},
        })
    out = {
        "type": "FeatureCollection",
        "metadata": {"source": "Polisen, lägesbild över utsatta områden " + year, "url": PAGE},
        "features": feats,
    }
    with open(OUT, "w") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print(f"{len(feats)} områden i region {REGION} ({year})")
    for ft in feats:
        print(" -", ft["properties"]["name"], "·", ft["properties"]["category"])


if __name__ == "__main__":
    main()
