# Bo i Göteborg

En sida för att utvärdera olika aspekter av var man väljer att bosätta sig i Göteborg.
- **Kollektivtrafik** – interaktiv karta över spårvagn, buss, båt och tåg.
- **Cykel- & löprutt** – planera en rutt mellan två valfria platser och få
  - upp till tre alternativa rutter,
  - höjdprofil (färgad efter lutning, synkad med kartan),
  - antal trafikljus/rödljus längs rutten (korsningar och signalreglerade övergångsställen),
  - tidsuppskattning med din egen fart/ditt tempo, inklusive stigning och förväntad väntan vid rödljus.

  - flera stopp, och möjlighet att dra i rutten för att ändra den.

  Rutter och höjddata kommer från [BRouter](https://brouter.de), adressök från Nominatim. Rutten sparas i URL:en så att den går att dela.

- **Område** – vardagsbetyg för en adress (kollektivtrafik, service, restauranger, grönska), närmaste service och en restidskarta för cykel/gång ([Valhalla](https://valhalla1.openstreetmap.de), FOSSGIS).
- **Utsatta områden** – lager och delbetyg "Trygghet" från [Polisens lägesbild](https://polisen.se/om-polisen/polisens-arbete/utsatta-omraden/) (`scripts/fetch_uso.py`, körs när polisen publicerar en ny lägesbild).
- **Backighet** – lager som färgar lutningen, beräknat i webbläsaren från [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/).
- **Service** – lager med mataffärer, restauranger, förskolor, skolor, vård, apotek, träning, lekplatser m.m.

## Kartdata

`.github/workflows/data.yml` hämtar kollektivtrafik (`scripts/fetch_transit.py`) och service
(`scripts/fetch_poi.py`) från OpenStreetMap varje måndag och committar till `main`. Kan även köras
manuellt under fliken Actions.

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

**Komplett kollektivtrafik från Västtrafik:** OpenStreetMap saknar vissa linjer och hållplatser.
Lägg en gratis nyckel för Trafiklab *GTFS Regional* (statisk) som repo-secret `TRAFIKLAB_KEY`,
så använder workflowen `scripts/fetch_gtfs.py` med Västtrafiks egna tidtabelldata i stället.
