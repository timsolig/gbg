"""Gemensam Overpass-klient med reservservrar och enkel cache."""
import json
import os
import ssl
import sys
import time
import urllib.parse
import urllib.request

ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]


def query(q, cache=None):
    if cache and os.path.exists(cache) and "--refresh" not in sys.argv:
        with open(cache) as f:
            return json.load(f)
    ctx = ssl.create_default_context()
    ca = "/root/.ccr/ca-bundle.crt"
    if os.path.exists(ca):
        ctx.load_verify_locations(ca)
    body = urllib.parse.urlencode({"data": q}).encode()
    last = None
    for attempt in range(3):
        for url in ENDPOINTS:
            try:
                req = urllib.request.Request(url, data=body, headers={"User-Agent": "gbg-map/1.0 (github.com/timsolig/gbg)"})
                with urllib.request.urlopen(req, context=ctx, timeout=400) as r:
                    data = json.load(r)
                if cache:
                    with open(cache, "w") as f:
                        json.dump(data, f)
                return data
            except Exception as e:  # noqa: BLE001
                last = e
                print(f"{url}: {e}", file=sys.stderr)
        time.sleep(20 * (attempt + 1))
    sys.exit(f"Kunde inte hämta data från Overpass: {last}")
