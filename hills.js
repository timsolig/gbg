/* Bo i Göteborg – backighetslager
 * Lutningen räknas i webbläsaren från öppna höjdbrickor (Terrarium-format,
 * AWS Open Data "Terrain Tiles") och färgas med samma skala som höjdprofilen.
 */
(() => {
  "use strict";
  const { map, layersControl } = window.gbg;
  const URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";
  const MAX_NATIVE = 14;

  map.createPane("hills").style.zIndex = 250; // ovanför bakgrundskartan, under allt annat

  // [gräns i %, r, g, b, alfa] – <3 % lämnas genomskinligt
  const CLASSES = [
    [3, 230, 194, 41, 0.22],
    [6, 240, 138, 36, 0.36],
    [10, 217, 59, 59, 0.48],
    [15, 150, 20, 60, 0.6],
  ];

  const HillLayer = L.GridLayer.extend({
    createTile(coords, done) {
      const tile = document.createElement("canvas");
      const size = this.getTileSize();
      tile.width = size.x;
      tile.height = size.y;
      // Över MAX_NATIVE: rita uppskalat från förälderbrickan
      const dz = Math.max(0, coords.z - MAX_NATIVE);
      const z = coords.z - dz;
      const x = coords.x >> dz, y = coords.y >> dz;
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        try {
          render(tile, img, z, y, dz, coords);
          done(null, tile);
        } catch (e) { done(e, tile); }
      };
      img.onerror = () => done(null, tile);
      img.src = L.Util.template(URL, { z, x, y });
      return tile;
    },
  });

  function render(tile, img, z, ty, dz, coords) {
    const N = 256;
    const src = document.createElement("canvas");
    src.width = src.height = N;
    const sctx = src.getContext("2d", { willReadFrequently: true });
    sctx.drawImage(img, 0, 0);
    const px = sctx.getImageData(0, 0, N, N).data;
    const h = new Float32Array(N * N);
    for (let i = 0; i < N * N; i++) h[i] = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768;

    // Markstorlek per pixel (m) på brickans breddgrad
    const n = Math.PI - (2 * Math.PI * (ty + 0.5)) / 2 ** z;
    const lat = Math.atan(Math.sinh(n));
    const res = (40075016.686 * Math.cos(lat)) / (N * 2 ** z);

    const out = sctx.createImageData(N, N);
    const o = out.data;
    const at = (x, y) => h[Math.min(N - 1, Math.max(0, y)) * N + Math.min(N - 1, Math.max(0, x))];
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        // Hornmetoden (3×3) för lutning
        const a = at(x - 1, y - 1), b = at(x, y - 1), c = at(x + 1, y - 1);
        const d = at(x - 1, y), f = at(x + 1, y);
        const g = at(x - 1, y + 1), hh = at(x, y + 1), i2 = at(x + 1, y + 1);
        const dzdx = ((c + 2 * f + i2) - (a + 2 * d + g)) / (8 * res);
        const dzdy = ((g + 2 * hh + i2) - (a + 2 * b + c)) / (8 * res);
        const slope = Math.sqrt(dzdx * dzdx + dzdy * dzdy) * 100;
        let cls = null;
        for (const k of CLASSES) if (slope >= k[0]) cls = k;
        const j = (y * N + x) * 4;
        if (cls) { o[j] = cls[1]; o[j + 1] = cls[2]; o[j + 2] = cls[3]; o[j + 3] = cls[4] * 255; }
      }
    }
    sctx.putImageData(out, 0, 0);

    const ctx = tile.getContext("2d");
    if (dz === 0) {
      ctx.drawImage(src, 0, 0);
    } else {
      const s = N >> dz;
      const ox = (coords.x - ((coords.x >> dz) << dz)) * s;
      const oy = (coords.y - ((coords.y >> dz) << dz)) * s;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(src, ox, oy, s, s, 0, 0, tile.width, tile.height);
    }
  }

  const layer = new HillLayer({
    pane: "hills",
    minZoom: 10,
    maxZoom: 19,
    opacity: 1,
    attribution: 'Höjddata: <a href="https://registry.opendata.aws/terrain-tiles/" target="_blank" rel="noopener">AWS Terrain Tiles</a>',
  });

  // Teckenförklaring som visas när lagret är på
  const Legend = L.Control.extend({
    options: { position: "bottomright" },
    onAdd() {
      const el = L.DomUtil.create("div", "leaflet-control hill-legend");
      el.innerHTML = `<b>Lutning</b>
        <span><i style="background:rgba(230,194,41,.6)"></i>3–6 %</span>
        <span><i style="background:rgba(240,138,36,.7)"></i>6–10 %</span>
        <span><i style="background:rgba(217,59,59,.8)"></i>10–15 %</span>
        <span><i style="background:rgba(150,20,60,.85)"></i>&gt;15 %</span>`;
      return el;
    },
  });
  const legend = new Legend();
  map.on("overlayadd", (e) => { if (e.layer === layer) legend.addTo(map); });
  map.on("overlayremove", (e) => { if (e.layer === layer) legend.remove(); });

  layersControl.addOverlay(layer, "⛰️ Backighet (lutning)");
  window.gbg.hills = layer;
})();
