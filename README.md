# Bo i Göteborg

En sida för att utvärdera olika aspekter av var man väljer att bosätta sig i Göteborg.
Första delen: en interaktiv karta över kollektivtrafiken (spårvagn, buss, båt, tåg).

## Köra lokalt

```bash
python3 -m http.server 8000
```

Öppna sedan http://localhost:8000.

## Uppdatera trafikdata

```bash
python3 scripts/fetch_transit.py --refresh
```

Hämtar linjer och hållplatser från OpenStreetMap (Overpass API) och skriver `data/lines.geojson` och `data/stops.geojson`.

Data © OpenStreetMap-bidragsgivare (ODbL).
