/* Bo i Göteborg – servicelager (butiker, restauranger, förskolor m.m.)
 * Data: data/poi.json, genererad av scripts/fetch_poi.py från OpenStreetMap.
 */
(() => {
  "use strict";
  const { map } = window.gbg;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const KEY = "gbg-poi-on";

  map.createPane("poi").style.zIndex = 448;
  const renderer = L.canvas({ pane: "poi", tolerance: 4 });

  let data = null, loading = null;
  const groups = new Map(); // kategoriindex -> L.LayerGroup
  let enabled = new Set();
  try { enabled = new Set(JSON.parse(localStorage.getItem(KEY) || "[]")); } catch { /* ignore */ }

  function load() {
    if (loading) return loading;
    const tryUrls = ["data/poi.json", "https://raw.githubusercontent.com/timsolig/gbg/main/data/poi.json"];
    loading = (async () => {
      for (const u of tryUrls) {
        try {
          const r = await fetch(u);
          if (r.ok) { data = await r.json(); return data; }
        } catch { /* nästa */ }
      }
      throw new Error("Ingen servicedata");
    })();
    loading.catch(() => { loading = null; });
    return loading;
  }

  const radius = () => { const z = map.getZoom(); return z >= 16 ? 7 : z >= 14 ? 5.5 : z >= 12 ? 4 : 2.8; };

  function buildGroup(ci) {
    const cat = data.categories[ci];
    const g = L.layerGroup();
    for (const it of data.items) {
      if (it[2] !== ci) continue;
      const m = L.circleMarker([it[0], it[1]], {
        renderer, radius: radius(), color: "#fff", weight: 1.5, fillColor: cat.colour, fillOpacity: 0.95,
      });
      m.bindTooltip(`${cat.icon} ${esc(it[3] || cat.name)}`, { direction: "top", offset: [0, -4], className: "line-tip" });
      m.on("click", (e) => { L.DomEvent.stop(e); popup(it, cat); });
      g.addLayer(m);
    }
    groups.set(ci, g);
    return g;
  }

  const KIND_SV = {
    supermarket: "Livsmedelsbutik", convenience: "Närbutik", greengrocer: "Frukt & grönt",
    restaurant: "Restaurang", fast_food: "Snabbmat", cafe: "Café", bakery: "Bageri", bar: "Bar", pub: "Pub",
    kindergarten: "Förskola", school: "Skola", doctors: "Läkare / vårdcentral", clinic: "Klinik / vårdcentral",
    hospital: "Sjukhus", dentist: "Tandläkare", centre: "Vårdcentral", pharmacy: "Apotek",
    fitness_centre: "Gym", sports_centre: "Sporthall", swimming_pool: "Simhall / bad", playground: "Lekplats",
    library: "Bibliotek", alcohol: "Systembolaget", bicycle: "Cykelbutik", bicycle_rental: "Cykeluthyrning",
    bicycle_repair_station: "Cykelpump / reparationsställ", recycling: "Återvinning",
    post_office: "Postombud", parcel_locker: "Paketskåp",
  };

  function popup(it, cat) {
    const [lat, lon, , name, addr, kind, extra = {}] = it;
    const rows = [];
    if (addr) rows.push(`<div>${esc(addr)}</div>`);
    if (extra.h) rows.push(`<div class="muted">🕒 ${esc(extra.h)}</div>`);
    if (extra.c) rows.push(`<div class="muted">${esc(extra.c.replace(/;/g, ", ").replace(/_/g, " "))}</div>`);
    if (extra.o && extra.o !== name) rows.push(`<div class="muted">${esc(extra.o)}</div>`);
    if (extra.w && /^https?:\/\//i.test(extra.w)) rows.push(`<div><a href="${esc(extra.w)}" target="_blank" rel="noopener">Webbplats ↗</a></div>`);
    L.popup({ maxWidth: 260, offset: [0, -4] })
      .setLatLng([lat, lon])
      .setContent(`<div class="poi-pop"><div class="poi-kind" style="--c:${cat.colour}">${cat.icon} ${esc(KIND_SV[kind] || cat.name)}</div>
        <h3>${esc(name || KIND_SV[kind] || cat.name)}</h3>${rows.join("")}</div>`)
      .openOn(map);
  }

  async function setEnabled(ci, on) {
    if (on) enabled.add(data.categories[ci].id); else enabled.delete(data.categories[ci].id);
    try { localStorage.setItem(KEY, JSON.stringify([...enabled])); } catch { /* ignore */ }
    const g = groups.get(ci) || (on ? buildGroup(ci) : null);
    if (!g) return;
    if (on) g.addTo(map); else map.removeLayer(g);
    updateBadge();
  }

  map.on("zoomend", () => {
    const r = radius();
    groups.forEach((g) => map.hasLayer(g) && g.eachLayer((m) => m.setRadius(r)));
  });

  // ---------- Kontroll ----------
  let btn, panel;
  const Control = L.Control.extend({
    options: { position: "topright" },
    onAdd() {
      const box = L.DomUtil.create("div", "leaflet-control poi-control");
      box.innerHTML = `<button class="poi-toggle" aria-expanded="false" title="Visa service på kartan">🏪 Service <span class="poi-badge" hidden></span></button>
        <div class="poi-panel" hidden></div>`;
      btn = box.querySelector(".poi-toggle");
      panel = box.querySelector(".poi-panel");
      L.DomEvent.disableClickPropagation(box);
      L.DomEvent.disableScrollPropagation(box);
      btn.addEventListener("click", togglePanel);
      return box;
    },
  });
  new Control().addTo(map);

  async function togglePanel() {
    const open = panel.hidden;
    panel.hidden = !open;
    btn.setAttribute("aria-expanded", open);
    if (!open) return;
    if (!data) {
      panel.innerHTML = `<p class="muted">Laddar…</p>`;
      try { await load(); } catch {
        panel.innerHTML = `<p class="muted">Servicedata saknas ännu – den hämtas automatiskt från OpenStreetMap.</p>`;
        return;
      }
    }
    renderPanel();
  }

  function renderPanel() {
    const counts = new Array(data.categories.length).fill(0);
    data.items.forEach((it) => counts[it[2]]++);
    panel.innerHTML = `<div class="poi-head"><b>Service</b>
        <button class="link-btn" data-all="1">Alla</button><button class="link-btn" data-all="0">Inga</button></div>
      ${data.categories.map((c, i) => `<label class="poi-row">
        <input type="checkbox" data-ci="${i}" ${enabled.has(c.id) ? "checked" : ""}>
        <span class="poi-dot" style="background:${c.colour}"></span>
        <span class="poi-name">${c.icon} ${esc(c.name)}</span><span class="muted">${counts[i]}</span>
      </label>`).join("")}
      <p class="muted small">© OpenStreetMap · ${esc(data.generated || "")}</p>`;
    panel.querySelectorAll("input[data-ci]").forEach((cb) => cb.addEventListener("change", () => setEnabled(+cb.dataset.ci, cb.checked)));
    panel.querySelectorAll("[data-all]").forEach((b) => b.addEventListener("click", () => {
      const on = b.dataset.all === "1";
      panel.querySelectorAll("input[data-ci]").forEach((cb) => { if (cb.checked !== on) { cb.checked = on; setEnabled(+cb.dataset.ci, on); } });
    }));
  }

  function updateBadge() {
    const b = btn.querySelector(".poi-badge");
    b.hidden = !enabled.size;
    b.textContent = enabled.size;
  }

  window.gbg.poi = { load };

  // Återställ tidigare valda lager
  if (enabled.size) {
    load().then(() => {
      data.categories.forEach((c, i) => { if (enabled.has(c.id)) buildGroup(i).addTo(map); });
      updateBadge();
    }).catch(() => {});
  }
})();
