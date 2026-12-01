# Bo i Göteborg

En sida för att utvärdera olika aspekter av var man väljer att bosätta sig i Göteborg.
- **Kollektivtrafik** – interaktiv karta över spårvagn, buss, båt och tåg.
- **Cykel- & löprutt** – planera en rutt mellan två valfria platser och få
  - upp till tre alternativa rutter,
  - höjdprofil (färgad efter lutning, synkad med kartan),
  - antal trafikljus/rödljus längs rutten (korsningar och signalreglerade övergångsställen),
  - tidsuppskattning med din egen fart/ditt tempo, inklusive stigning och förväntad väntan vid rödljus.

  Rutter och höjddata kommer från [BRouter](https://brouter.de), adressök från Nominatim. Rutten sparas i URL:en så att den går att dela.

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
