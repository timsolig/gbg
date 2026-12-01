/* Bo i Göteborg – Polisens utsatta områden (lägesbild)
 * Data: data/uso.geojson, genererad av scripts/fetch_uso.py från polisen.se.
 * Områdesnivå: klassningen avser kriminella nätverks påverkan på lokalsamhället.
 */
(() => {
  "use strict";
  const { map, layersControl } = window.gbg;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const COL = { "Särskilt utsatt område": "#b91c1c", "Utsatt område": "#ea7a14" };

  map.createPane("uso").style.zIndex = 404;
  let data = null, loading = null;
  const layer = L.layerGroup();

  function load() {
    if (data) return Promise.resolve(data);
    if (loading) return loading;
    loading = (async () => {
      for (const u of ["data/uso.geojson", "https://raw.githubusercontent.com/timsolig/gbg/main/data/uso.geojson"]) {
        try { const r = await fetch(u); if (r.ok) { data = await r.json(); return data; } } catch { /* nästa */ }
      }
      data = { features: [], missing: true };
      return data;
    })();
    return loading;
  }

  const fmtSince = (s) => (s ? s.slice(0, 7) : "");
  function build() {
    L.geoJSON(data, {
      pane: "uso",
      style: (f) => {
        const c = COL[f.properties.category] || "#ea7a14";
        return { color: c, weight: 2, opacity: 0.9, dashArray: "6 4", fillColor: c, fillOpacity: 0.12 };
      },
      onEachFeature: (f, l) => {
        const p = f.properties;
        l.bindTooltip(`<div class="tip-title">${esc(p.name)}</div><div>${esc(p.category)}${p.since ? ` · sedan ${fmtSince(p.since)}` : ""}</div>`,
          { sticky: true, className: "line-tip" });
      },
    }).addTo(layer);
  }

  const Legend = L.Control.extend({
    options: { position: "bottomright" },
    onAdd() {
      const el = L.DomUtil.create("div", "leaflet-control hill-legend");
      el.innerHTML = `<b>Polisens lägesbild</b>
        <span><i style="background:${COL["Särskilt utsatt område"]}"></i>Särskilt utsatt område</span>
        <span><i style="background:${COL["Utsatt område"]}"></i>Utsatt område</span>
        <a class="small" href="https://polisen.se/om-polisen/polisens-arbete/utsatta-omraden/" target="_blank" rel="noopener">Om klassningen ↗</a>`;
      return el;
    },
  });
  const legend = new Legend();

  map.on("overlayadd", async (e) => {
    if (e.layer !== layer) return;
    await load();
    if (!layer.getLayers().length && !data.missing) build();
    legend.addTo(map);
  });
  map.on("overlayremove", (e) => { if (e.layer === layer) legend.remove(); });
  layersControl.addOverlay(layer, "🚨 Utsatta områden (polisen)");

  // ---------- Geometri ----------
  function inRing(pt, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  const polys = (g) => (g.type === "Polygon" ? [g.coordinates] : g.coordinates);
  function contains(g, pt) {
    return polys(g).some((poly) => inRing(pt, poly[0]) && !poly.slice(1).some((h) => inRing(pt, h)));
  }
  // Avstånd i meter från punkt till polygonkant (lokal plan approximation)
  function edgeDist(g, pt) {
    const kx = 111320 * Math.cos((pt[1] * Math.PI) / 180), ky = 110540;
    let best = Infinity;
    for (const poly of polys(g)) for (const ring of poly) {
      for (let i = 1; i < ring.length; i++) {
        const ax = (ring[i - 1][0] - pt[0]) * kx, ay = (ring[i - 1][1] - pt[1]) * ky;
        const bx = (ring[i][0] - pt[0]) * kx, by = (ring[i][1] - pt[1]) * ky;
        const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
        const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
        best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
      }
    }
    return best;
  }

  /** Läge i förhållande till utsatta områden: { inside, nearest: {name, category, d} } */
  async function lookup(ll) {
    await load();
    if (data.missing) return null;
    const pt = [ll.lng, ll.lat];
    let inside = null, nearest = null;
    for (const f of data.features) {
      if (contains(f.geometry, pt)) { inside = f.properties; continue; }
      const d = edgeDist(f.geometry, pt);
      if (!nearest || d < nearest.d) nearest = { ...f.properties, d };
    }
    return { inside, nearest };
  }

  window.gbg.uso = { load, lookup, layer };
})();
