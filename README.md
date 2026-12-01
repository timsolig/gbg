# Bo i Göteborg

En sida för att utvärdera olika aspekter av var man väljer att bosätta sig i Göteborg.
- **Kollektivtrafik** – interaktiv karta över spårvagn, buss, båt och tåg.
- **Cykel- & löprutt** – planera en rutt mellan två valfria platser och få
  - upp till tre alternativa rutter,
  - höjdprofil (färgad efter lutning, synkad med kartan),
  - antal trafikljus/rödljus längs rutten (korsningar och signalreglerade övergångsställen),
  - tidsuppskattning med din egen fart/ditt tempo, inklusive stigning och förväntad väntan vid rödljus.

  - flera stopp, och möjlighet att dra i rutten för att ändra den,
  - gemensamma favoriter (se nedan).

  Rutter och höjddata kommer från [BRouter](https://brouter.de), adressök från Nominatim. Rutten sparas i URL:en så att den går att dela.

- **Service** – lager med mataffärer, restauranger, förskolor, skolor, vård, apotek, träning, lekplatser m.m.

## Favoriter

Favoritrutter är gemensamma och lagras i `data/favorites.json`. Sidan öppnar ett förifyllt
GitHub-ärende med titeln `[favorit] …`; arbetsflödet `.github/workflows/favorites.yml`
validerar det (`scripts/apply_favorite.py`), committar ändringen till `main` och stänger ärendet.
Alla med ett GitHub-konto kan alltså lägga till, ändra och ta bort favoriter, och historiken finns i git.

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
