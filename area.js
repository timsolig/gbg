/* Bo i Göteborg – områdesprofil och restidskarta
 * Profil: räknas lokalt från service-, grönområdes- och hållplatsdata (fågelvägen).
 * Restidskarta: Valhalla isochrone-API (FOSSGIS, valhalla1.openstreetmap.de).
 */
(() => {
  "use strict";
  const { map } = window.gbg;
  const T = window.gbg.transit;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const NOMINATIM = "https://nominatim.openstreetmap.org";
  const VALHALLA = "https://valhalla1.openstreetmap.de/isochrone";
  const VIEWBOX = "11.55,57.90,12.35,57.50";
  const ISO_COLOURS = ["#1a9e55", "#e6b422", "#e07b24", "#c0392b"];

  map.createPane("iso").style.zIndex = 405; // under kollektivtrafiken
  const isoGroup = L.layerGroup();
  const markGroup = L.layerGroup();
  const st = { origin: null, label: "", iso: { mode: "bicycle", times: [10, 20, 30], reverse: false }, reqId: 0, active: false };
  let green = null, greenLoading = null;

  const homeIcon = L.divIcon({ className: "", html: '<div class="pin home"><span>⌂</span></div>', iconSize: [26, 26], iconAnchor: [13, 30] });

  // ---------- Data ----------
  function loadGreen() {
    if (green) return Promise.resolve(green);
    if (greenLoading) return greenLoading;
    greenLoading = (async () => {
      for (const u of ["data/green.json", "https://raw.githubusercontent.com/timsolig/gbg/main/data/green.json"]) {
        try { const r = await fetch(u); if (r.ok) { green = await r.json(); return green; } } catch { /* nästa */ }
      }
      green = { items: [], missing: true };
      return green;
    })();
    return greenLoading;
  }

  const toR = Math.PI / 180;
  function dist(lat1, lon1, lat2, lon2) {
    const dLat = (lat2 - lat1) * toR, dLon = (lon2 - lon1) * toR;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin(dLon / 2) ** 2;
    return 2 * 6371008.8 * Math.asin(Math.sqrt(s));
  }
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const near = (d, full, zero) => clamp01((zero - d) / (zero - full)); // 1 inom "full" m, 0 vid "zero" m

  // ---------- Profil ----------
  async function profile(ll) {
    const [poi, gr] = await Promise.all([window.gbg.poi.load().catch(() => null), loadGreen()]);
    const lat = ll.lat, lon = ll.lng;
    const P = { poi: null, transit: null, green: null, uso: null };
    P.uso = await window.gbg.uso?.lookup(ll).catch(() => null);

    if (poi) {
      const cats = poi.categories.map((c) => ({ ...c, n500: 0, n1000: 0, nearest: null }));
      for (const it of poi.items) {
        if (Math.abs(it[0] - lat) > 0.03 || Math.abs(it[1] - lon) > 0.06) continue;
        const d = dist(lat, lon, it[0], it[1]);
        const c = cats[it[2]];
        if (d <= 500) c.n500++;
        if (d <= 1000) c.n1000++;
        if (!c.nearest || d < c.nearest.d) c.nearest = { d, name: it[3], lat: it[0], lon: it[1] };
      }
      P.poi = Object.fromEntries(cats.map((c) => [c.id, c]));
    }

    if (T.ready) {
      const byMode = {};
      const lines500 = new Set();
      for (const s of T.stops) {
        if (Math.abs(s.latlng.lat - lat) > 0.04 || Math.abs(s.latlng.lng - lon) > 0.08) continue;
        const d = dist(lat, lon, s.latlng.lat, s.latlng.lng);
        if (d <= 500) s.p.lines.forEach((id) => lines500.add(id));
        for (const id of s.p.lines) {
          const m = T.line(id)?.mode;
          if (m && (!byMode[m] || d < byMode[m].d)) byMode[m] = { d, name: s.p.name, stop: s };
        }
      }
      P.transit = { byMode, lines500: [...lines500].map((id) => T.line(id)).filter(Boolean) };
    }

    if (gr && !gr.missing) {
      let area1k = 0, nearestBig = null;
      for (const g of gr.items) {
        if (Math.abs(g[0] - lat) > 0.04 || Math.abs(g[1] - lon) > 0.08) continue;
        const d = dist(lat, lon, g[0], g[1]);
        if (d <= 1000) area1k += g[2];
        if (g[2] >= 20000 && (!nearestBig || d < nearestBig.d)) nearestBig = { d, name: g[3], area: g[2], kind: g[4] };
      }
      P.green = { area1k, nearestBig };
    }
    return P;
  }

  function scores(P) {
    const S = [];
    if (P.transit) {
      const m = P.transit.byMode;
      const any = Math.min(...Object.values(m).map((x) => x.d), Infinity);
      const rail = Math.min(m.tram?.d ?? Infinity, m.train?.d ?? Infinity);
      const v = 0.4 * near(any, 200, 900) + 0.3 * near(rail, 300, 1500) + 0.3 * clamp01(P.transit.lines500.length / 8);
      S.push({ id: "transit", name: "Kollektivtrafik", icon: "🚋", v,
        why: `${P.transit.lines500.length} linjer inom 500 m · närmaste spårvagn/tåg ${isFinite(rail) ? fmtM(rail) : "–"}` });
    }
    if (P.poi) {
      const n = (id) => P.poi[id]?.nearest?.d ?? Infinity;
      const v = (near(n("grocery"), 300, 1200) + near(n("preschool"), 300, 1000) + near(n("school"), 500, 1500) +
        near(Math.min(n("health"), n("pharmacy")), 600, 2500)) / 4;
      S.push({ id: "service", name: "Vardagsservice", icon: "🛒", v,
        why: `mataffär ${fmtM(n("grocery"))} · förskola ${fmtM(n("preschool"))} · skola ${fmtM(n("school"))}` });
      const nLife = ["restaurant", "cafe", "bar"].reduce((a, id) => a + (P.poi[id]?.n1000 || 0), 0);
      S.push({ id: "life", name: "Restauranger & caféer", icon: "☕", v: clamp01(nLife / 40),
        why: `${nLife} inom 1 km` });
    }
    if (P.green) {
      const g = P.green;
      const v = 0.5 * clamp01(g.area1k / 400000) + 0.5 * near(g.nearestBig?.d ?? Infinity, 250, 1500);
      S.push({ id: "green", name: "Grönska", icon: "🌳", v,
        why: `${(g.area1k / 10000).toFixed(0)} ha park/natur inom 1 km${g.nearestBig ? ` · ${g.nearestBig.name ? esc(g.nearestBig.name) + " " : "större grönområde "}${fmtM(g.nearestBig.d)}` : ""}` });
    }
    if (P.uso) {
      const { inside, nearest } = P.uso;
      let v, why;
      if (inside) {
        const sv = inside.category.startsWith("Särskilt");
        v = sv ? 0.15 : 0.35;
        why = `Ligger i ${esc(inside.name)} – ${esc(inside.category.toLowerCase())}`;
      } else if (nearest && nearest.d < 3000) {
        v = 0.6 + 0.4 * clamp01(nearest.d / 1500);
        why = `${fmtM(nearest.d)} till ${esc(nearest.name)} (${esc(nearest.category.toLowerCase())})`;
      } else {
        v = 1;
        why = "Inget utsatt område inom 3 km";
      }
      S.push({ id: "safety", name: "Trygghet", icon: "🛡️", v, why: why + ` · <a href="#" data-show-uso>visa på kartan</a>` });
    }
    return S;
  }

  const fmtM = (m) => (!isFinite(m) ? "–" : m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1).replace(".", ",")} km`);
  const MODE_SV = { tram: "🚋 Spårvagn", bus: "🚌 Buss", ferry: "⛴️ Båt", train: "🚆 Tåg" };

  async function renderProfile() {
    const el = $("#area-profile");
    if (!st.origin) { el.innerHTML = ""; return; }
    const id = st.reqId;
    el.innerHTML = `<p class="hint">Räknar…</p>`;
    const P = await profile(st.origin);
    if (id !== st.reqId) return;
    const S = scores(P);
    const total = S.length ? S.reduce((a, s) => a + s.v, 0) / S.length : 0;
    const grade = (v) => (v * 10).toFixed(1).replace(".", ",");
    let html = `<div class="score-head">
        <div class="score-big" style="--p:${total}"><b>${grade(total)}</b><span>av 10</span></div>
        <div><h3>Vardagsbetyg</h3><p class="muted small">Sammanvägt av närhet till kollektivtrafik, service, restauranger, grönska och polisens lägesbild över utsatta områden (fågelvägen).</p></div>
      </div>
      <div class="score-bars">${S.map((s) => `<div class="sb">
          <div class="sb-top"><span>${s.icon} ${s.name}</span><b>${grade(s.v)}</b></div>
          <div class="sb-bar"><i style="width:${Math.round(s.v * 100)}%"></i></div>
          <div class="muted small">${s.why}</div></div>`).join("")}</div>`;

    if (P.transit) {
      const rows = Object.keys(MODE_SV).filter((m) => P.transit.byMode[m] && P.transit.byMode[m].d < 5000).map((m) => {
        const x = P.transit.byMode[m];
        return `<tr><td>${MODE_SV[m]}</td><td>${esc(x.name)}</td><td class="num">${fmtM(x.d)}</td></tr>`;
      }).join("");
      const lines = P.transit.lines500.sort((a, b) => T.MODES[a.mode].order - T.MODES[b.mode].order || T.cmpRef(a.p.ref, b.p.ref));
      html += `<h4>Närmaste hållplats</h4><table class="ptable">${rows}</table>
        ${lines.length ? `<div class="nb-lines" style="margin-top:6px">${lines.map((l) => T.badge(l.p, "button", `data-line="${esc(l.id)}" title="${esc(T.describe(l.p))}"`)).join("")}</div>
        <p class="muted small">Linjer med hållplats inom 500 m.</p>` : ""}`;
    }
    if (P.poi) {
      const cats = Object.values(P.poi);
      html += `<h4>Service</h4><table class="ptable"><tr><th></th><th>Närmast</th><th class="num">500 m</th><th class="num">1 km</th></tr>
        ${cats.map((c) => `<tr data-cat="${c.id}" class="${c.nearest ? "clickable" : ""}"><td>${c.icon} ${esc(c.name)}</td>
          <td class="num">${c.nearest ? fmtM(c.nearest.d) : "–"}</td><td class="num">${c.n500 || ""}</td><td class="num">${c.n1000 || ""}</td></tr>`).join("")}
        </table>`;
    } else {
      html += `<p class="hint">Servicedata saknas.</p>`;
    }
    el.innerHTML = html;
    el.querySelector("[data-show-uso]")?.addEventListener("click", (e) => {
      e.preventDefault();
      if (!map.hasLayer(window.gbg.uso.layer)) map.addLayer(window.gbg.uso.layer); // kontrollen skickar overlayadd
    });
    el.querySelectorAll("[data-line]").forEach((b) => b.addEventListener("click", () => {
      const item = T.line(b.dataset.line);
      if (item) { document.querySelector('.tab[data-tab="transit"]').click(); T.selectLine(item); }
    }));
    el.querySelectorAll("tr[data-cat].clickable").forEach((tr) => tr.addEventListener("click", () => {
      const c = P.poi[tr.dataset.cat];
      if (!c?.nearest) return;
      markGroup.eachLayer((l) => l.options.className === "nearest-poi" && markGroup.removeLayer(l));
      const m = L.circleMarker([c.nearest.lat, c.nearest.lon], { radius: 9, color: c.colour, weight: 3, fillOpacity: 0.2, className: "nearest-poi" })
        .bindTooltip(`${c.icon} ${esc(c.nearest.name || c.name)} · ${fmtM(c.nearest.d)}`, { permanent: true, direction: "top", offset: [0, -8], className: "line-tip" });
      markGroup.addLayer(m);
      map.flyToBounds(L.latLngBounds([st.origin, [c.nearest.lat, c.nearest.lon]]), { padding: [80, 80], paddingTopLeft: [$("#panel").offsetWidth + 60, 60], maxZoom: 16, duration: 0.5 });
    }));
  }

  // ---------- Restidskarta ----------
  async function renderIso() {
    isoGroup.clearLayers();
    const el = $("#iso-legend");
    if (!st.origin) { el.innerHTML = ""; return; }
    const id = st.reqId;
    const times = [...st.iso.times].sort((a, b) => a - b).slice(0, 4);
    if (!times.length) { el.innerHTML = ""; return; }
    el.innerHTML = `<span class="muted">Beräknar restidskarta…</span>`;
    const speed = st.iso.mode === "bicycle" ? (window.gbg.route?.speed?.() || 18) : 5;
    const body = {
      locations: [{ lat: st.origin.lat, lon: st.origin.lng }],
      costing: st.iso.mode,
      costing_options: st.iso.mode === "bicycle" ? { bicycle: { cycling_speed: speed, bicycle_type: "Hybrid" } } : { pedestrian: { walking_speed: speed } },
      contours: times.map((t) => ({ time: t })),
      polygons: true,
      denoise: 0.3,
      generalize: 30,
      reverse: st.iso.reverse,
    };
    try {
      const r = await fetch(`${VALHALLA}?json=${encodeURIComponent(JSON.stringify(body))}`);
      if (!r.ok) throw new Error((await r.text()).slice(0, 120));
      const gj = await r.json();
      if (id !== st.reqId) return;
      // Störst först så att mindre ytor hamnar överst
      const feats = gj.features.filter((f) => f.geometry.type !== "Point").sort((a, b) => b.properties.contour - a.properties.contour);
      feats.forEach((f) => {
        const k = times.indexOf(f.properties.contour);
        const col = ISO_COLOURS[Math.max(0, k)];
        L.geoJSON(f, {
          pane: "iso",
          style: { color: col, weight: 2, opacity: 0.9, fillColor: col, fillOpacity: 0.13 },
          interactive: false,
        }).addTo(isoGroup);
      });
      const verb = st.iso.reverse ? "hit" : "härifrån";
      el.innerHTML = `${times.map((t, k) => `<span><i style="background:${ISO_COLOURS[k]}"></i>${t} min</span>`).join("")}
        <span class="muted">${st.iso.mode === "bicycle" ? `🚲 ${speed} km/h` : "🚶 5 km/h"} ${verb}</span>`;
    } catch (e) {
      if (id === st.reqId) el.innerHTML = `<span class="status error">Kunde inte beräkna restidskartan.</span>`;
    }
  }

  // ---------- Origin ----------
  function setOrigin(ll, label, { fly = true } = {}) {
    st.reqId++;
    st.origin = L.latLng(ll);
    st.label = label || "";
    $("#area-q").value = label || `${st.origin.lat.toFixed(5)}, ${st.origin.lng.toFixed(5)}`;
    window.gbg.lastPlace = { latlng: st.origin, label: st.label };
    markGroup.clearLayers();
    markGroup.addLayer(L.marker(st.origin, { icon: homeIcon, pane: "iso", interactive: false }));
    $("#area-body").hidden = false;
    $("#area-hint").hidden = true;
    renderProfile();
    renderIso();
    if (fly) map.flyTo(st.origin, Math.max(13, Math.min(map.getZoom(), 14)), { duration: 0.6 });
    if (!label) reverseLabel(st.origin);
  }

  async function reverseLabel(ll) {
    try {
      const j = await (await fetch(`${NOMINATIM}/reverse?format=jsonv2&lat=${ll.lat}&lon=${ll.lng}&zoom=18&accept-language=sv`)).json();
      const a = j.address || {};
      const label = [[a.road, a.house_number].filter(Boolean).join(" "), a.suburb || a.quarter || a.city_district].filter(Boolean).join(", ");
      if (label && st.origin?.equals(ll)) { $("#area-q").value = label; st.label = label; window.gbg.lastPlace = { latlng: ll, label }; }
    } catch { /* behåll koordinater */ }
  }

  function clear() {
    st.reqId++;
    st.origin = null;
    $("#area-q").value = "";
    isoGroup.clearLayers();
    markGroup.clearLayers();
    $("#area-body").hidden = true;
    $("#area-hint").hidden = false;
    $("#area-profile").innerHTML = "";
    $("#iso-legend").innerHTML = "";
  }

  // Adressök
  const inp = $("#area-q");
  const list = inp.parentElement.querySelector(".suggest");
  let timer, ctrl, results = [], active = -1;
  const hideList = () => { list.hidden = true; active = -1; };
  inp.addEventListener("input", () => {
    clearTimeout(timer);
    const q = inp.value.trim();
    if (!q) { clear(); return hideList(); }
    if (q.length < 3) return hideList();
    timer = setTimeout(async () => {
      ctrl?.abort(); ctrl = new AbortController();
      try {
        const url = `${NOMINATIM}/search?format=jsonv2&addressdetails=1&limit=6&countrycodes=se&accept-language=sv&viewbox=${VIEWBOX}&bounded=1&q=${encodeURIComponent(q)}`;
        const j = await (await fetch(url, { signal: ctrl.signal })).json();
        results = j.map((r) => {
          const a = r.address || {};
          const street = [a.road, a.house_number].filter(Boolean).join(" ");
          const short = r.name && r.name !== a.road ? r.name : (street || r.display_name.split(",")[0]);
          const area = a.suburb || a.quarter || a.city_district || a.city || "";
          return { lat: +r.lat, lon: +r.lon, short: area && !short.includes(area) ? `${short}, ${area}` : short, full: r.display_name };
        });
        active = -1;
        list.innerHTML = results.length
          ? results.map((r, i) => `<li data-i="${i}">${esc(r.short)}<small>${esc(r.full)}</small></li>`).join("")
          : `<li class="empty">Inga träffar</li>`;
        list.hidden = false;
      } catch (e) { if (e.name !== "AbortError") hideList(); }
    }, 350);
  });
  list.addEventListener("mousedown", (e) => {
    const li = e.target.closest("li[data-i]");
    if (li) { e.preventDefault(); hideList(); const r = results[+li.dataset.i]; setOrigin([r.lat, r.lon], r.short); }
  });
  inp.addEventListener("keydown", (e) => {
    if (e.key === "Escape") return hideList();
    if (list.hidden || !results.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      active = (active + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
      list.querySelectorAll("li").forEach((li, i) => li.classList.toggle("active", i === active));
    } else if (e.key === "Enter") {
      e.preventDefault();
      hideList();
      const r = results[Math.max(0, active)];
      setOrigin([r.lat, r.lon], r.short);
    }
  });
  inp.addEventListener("blur", () => setTimeout(hideList, 150));

  // I områdesfliken sätter ett klick i kartan platsen direkt
  map.on("click", (e) => { if (st.active) setOrigin(e.latlng, "", { fly: false }); });

  $("#area-locate").addEventListener("click", () => {
    if (!navigator.geolocation) return window.gbg.toast("Din webbläsare stöder inte positionering.");
    navigator.geolocation.getCurrentPosition(
      (p) => setOrigin([p.coords.latitude, p.coords.longitude], "Min position"),
      () => window.gbg.toast("Kunde inte hämta din position."),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });

  // Restidsinställningar
  document.querySelectorAll("#iso-mode button").forEach((b) => b.addEventListener("click", () => {
    st.iso.mode = b.dataset.mode;
    document.querySelectorAll("#iso-mode button").forEach((x) => x.setAttribute("aria-pressed", x === b));
    renderIso();
  }));
  document.querySelectorAll("#iso-times input").forEach((cb) => cb.addEventListener("change", () => {
    st.iso.times = [...document.querySelectorAll("#iso-times input:checked")].map((x) => +x.value);
    if (st.iso.times.length > 4) { cb.checked = false; st.iso.times = st.iso.times.filter((t) => t !== +cb.value); window.gbg.toast("Högst fyra tider åt gången."); }
    renderIso();
  }));
  $("#iso-dir").addEventListener("change", (e) => { st.iso.reverse = e.target.value === "to"; renderIso(); });
  $("#iso-show").addEventListener("change", (e) => { if (e.target.checked) isoGroup.addTo(map); else map.removeLayer(isoGroup); });

  // ---------- Flikbyte ----------
  document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => {
    st.active = t.dataset.tab === "area";
    map.getContainer().classList.toggle("area-mode", st.active);
    if (st.active) {
      if ($("#iso-show").checked) isoGroup.addTo(map);
      markGroup.addTo(map);
      const lp = window.gbg.lastPlace;
      if (lp && (!st.origin || !st.origin.equals(lp.latlng))) setOrigin(lp.latlng, lp.label, { fly: !st.origin });
    } else {
      map.removeLayer(isoGroup);
      map.removeLayer(markGroup);
    }
  }));

  window.gbg.area = { setOrigin };
})();
