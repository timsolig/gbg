/* Bo i Göteborg – närmaste hållplatser med gångväg från en adress
 * Adressök: Nominatim. Gångvägar: BRouter (profil hiking-beta).
 */
(() => {
  "use strict";
  const { map } = window.gbg;
  const T = window.gbg.transit;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const NOMINATIM = "https://nominatim.openstreetmap.org";
  const BROUTER = "https://brouter.de/brouter";
  const VIEWBOX = "11.55,57.90,12.35,57.50";
  const WALK_KMH = 5;
  const NEAREST = 6;         // antal närmaste hållplatser (fågelvägen) att räkna gångväg till
  const MAX_DIST = 2000;     // m fågelvägen
  const MODE_DIST = 3000;    // närmaste hållplats per trafikslag tas med inom detta avstånd
  const SHOW = 6;

  map.createPane("walk").style.zIndex = 452;
  const walkRenderer = L.svg({ pane: "walk" });
  const group = L.layerGroup().addTo(map);
  const st = { origin: null, label: "", results: [], reqId: 0, hover: null };

  const homeIcon = L.divIcon({ className: "", html: '<div class="pin home"><span>⌂</span></div>', iconSize: [26, 26], iconAnchor: [13, 30] });

  // ---------- Input ----------
  const inp = $("#nearby-q");
  const list = inp.parentElement.querySelector(".suggest");
  let timer, ctrl, results = [], active = -1;
  const hideList = () => { list.hidden = true; active = -1; };

  inp.addEventListener("input", () => {
    clearTimeout(timer);
    const q = inp.value.trim();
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
    if (li) { e.preventDefault(); choose(results[+li.dataset.i]); }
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
      choose(results[Math.max(0, active)]);
    }
  });
  inp.addEventListener("blur", () => setTimeout(hideList, 150));
  inp.addEventListener("search", () => { if (!inp.value) clear(); }); // ×-knappen i sökfältet

  function choose(r) {
    hideList();
    inp.value = r.short;
    findNearby(L.latLng(r.lat, r.lon), r.short);
  }

  // Välj punkt i kartan
  const pickBtn = $("#nearby-pick");
  pickBtn.addEventListener("click", () => setPicking(!window.gbg.picking));
  function setPicking(on) {
    window.gbg.picking = on;
    pickBtn.setAttribute("aria-pressed", on);
    map.getContainer().classList.toggle("picking", on);
    if (on) window.gbg.toast("Klicka i kartan där du bor (eller vill bo).", 3500);
  }
  map.on("click", (e) => {
    if (!window.gbg.picking) return;
    setPicking(false);
    inp.value = `${e.latlng.lat.toFixed(5)}, ${e.latlng.lng.toFixed(5)}`;
    findNearby(e.latlng, "");
    reverseLabel(e.latlng);
  });

  $("#nearby-locate").addEventListener("click", () => {
    if (!navigator.geolocation) return window.gbg.toast("Din webbläsare stöder inte positionering.");
    navigator.geolocation.getCurrentPosition(
      (p) => { const ll = L.latLng(p.coords.latitude, p.coords.longitude); inp.value = "Min position"; findNearby(ll, "Min position"); },
      () => window.gbg.toast("Kunde inte hämta din position."),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });

  async function reverseLabel(ll) {
    try {
      const j = await (await fetch(`${NOMINATIM}/reverse?format=jsonv2&lat=${ll.lat}&lon=${ll.lng}&zoom=18&accept-language=sv`)).json();
      const a = j.address || {};
      const label = [[a.road, a.house_number].filter(Boolean).join(" "), a.suburb || a.quarter || a.city_district].filter(Boolean).join(", ");
      if (label && st.origin && st.origin.equals(ll)) { inp.value = label; st.label = label; }
    } catch { /* behåll koordinater */ }
  }

  // ---------- Search ----------
  function hav(a, b) {
    const toR = Math.PI / 180, R = 6371008.8;
    const dLat = (b.lat - a.lat) * toR, dLon = (b.lng - a.lng) * toR;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
  }

  function modesOf(stop) {
    return [...new Set(stop.p.lines.map((id) => T.line(id)?.mode).filter(Boolean))];
  }

  async function findNearby(origin, label) {
    const id = ++st.reqId;
    st.origin = origin;
    st.label = label;
    st.results = [];
    window.gbg.lastPlace = { latlng: origin, label };
    if (!T.ready) {
      render("Kollektivtrafikdata saknas ännu – försök igen om en stund.");
      return;
    }
    // Kandidater: de närmaste fågelvägen + närmaste för varje trafikslag
    const withD = T.stops.map((s) => ({ s, air: hav(origin, s.latlng) })).sort((a, b) => a.air - b.air);
    const cand = withD.filter((x) => x.air <= MAX_DIST).slice(0, NEAREST);
    for (const mode of Object.keys(T.MODES)) {
      if (cand.some((c) => modesOf(c.s).includes(mode))) continue;
      const best = withD.find((x) => x.air <= MODE_DIST && modesOf(x.s).includes(mode));
      if (best) cand.push(best);
    }
    if (!cand.length) { render("Inga hållplatser inom 2 km."); drawOrigin(); return; }
    render("Beräknar gångvägar…");
    drawOrigin();

    // BRouter hittar ibland ingen väg från exakt den klickade punkten (t.ex. mitt i ett
    // kvarter eller på en isolerad gångväg) – prova då närliggande startpunkter.
    const walkRoute = async (from, to) => {
      const url = `${BROUTER}?lonlats=${from.lng.toFixed(6)},${from.lat.toFixed(6)}|${to.lng.toFixed(6)},${to.lat.toFixed(6)}&profile=hiking-beta&alternativeidx=0&format=geojson`;
      const r = await fetch(url);
      if (!r.ok) throw new Error(r.status);
      return (await r.json()).features[0];
    };
    let start = origin;
    const offsets = [[0, 0]];
    for (const d of [0.0004, 0.0008]) for (let a = 0; a < 8; a++) offsets.push([d * Math.cos(a * Math.PI / 4), d * 1.85 * Math.sin(a * Math.PI / 4)]);
    for (const [dy, dx] of offsets) {
      const trial = L.latLng(origin.lat + dy, origin.lng + dx);
      try { await walkRoute(trial, cand[0].s.latlng); start = trial; break; } catch { /* nästa */ }
      if (id !== st.reqId) return;
    }

    // Högst tre samtidiga anrop mot BRouter
    const routed = new Array(cand.length);
    let next = 0;
    await Promise.all([0, 1, 2].map(async () => {
      while (next < cand.length) {
        const k = next++, c = cand[k];
        try {
          const f = await walkRoute(start, c.s.latlng);
          const ll = f.geometry.coordinates.map((p) => [p[1], p[0]]);
          const extra = start === origin ? 0 : hav(origin, start);
          if (extra) ll.unshift([origin.lat, origin.lng]);
          routed[k] = { ...c, walk: +f.properties["track-length"] + extra, up: +f.properties["filtered ascend"] || 0, latlngs: ll };
        } catch {
          // Reserv: fågelvägen × 1,3
          routed[k] = { ...c, walk: c.air * 1.3, up: 0, latlngs: [[origin.lat, origin.lng], [c.s.latlng.lat, c.s.latlng.lng]], approx: true };
        }
      }
    }));
    if (id !== st.reqId) return;
    routed.sort((a, b) => a.walk - b.walk);
    // Behåll de närmaste, men alltid närmaste per trafikslag
    const keep = [];
    const seenModes = new Set();
    for (const r of routed) {
      const ms = modesOf(r.s);
      const newMode = ms.some((m) => !seenModes.has(m));
      if (keep.length < SHOW || newMode) { keep.push(r); ms.forEach((m) => seenModes.add(m)); }
    }
    st.results = keep;
    render();
    draw();
    const b = L.latLngBounds([origin]);
    keep.forEach((r) => r.latlngs.forEach((p) => b.extend(p)));
    const panel = $("#panel");
    const mobile = window.innerWidth <= 720;
    map.flyToBounds(b, {
      duration: 0.6, maxZoom: 17,
      paddingTopLeft: mobile ? [30, 30] : [panel.offsetWidth + 50, 50],
      paddingBottomRight: mobile ? [30, (panel.classList.contains("collapsed") ? 140 : panel.offsetHeight) + 20] : [60, 50],
    });
  }

  // ---------- Rendering ----------
  const walkMin = (m, up) => Math.max(1, Math.round((m / 1000 / WALK_KMH) * 60 + up * 0.1));
  const fmtM = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1).replace(".", ",")} km`);
  const MODE_ICON = { tram: "🚋", bus: "🚌", ferry: "⛴️", train: "🚆" };

  function render(msg) {
    const el = $("#nearby-results");
    if (!st.origin) { el.hidden = true; el.innerHTML = ""; return; }
    el.hidden = false;
    const head = `<div class="nearby-head"><b>Närmaste hållplatser</b>${st.label ? ` <span class="muted">från ${esc(st.label)}</span>` : ""}
      <button class="icon-btn small" id="nearby-clear" aria-label="Stäng" title="Stäng">×</button></div>`;
    if (msg) {
      el.innerHTML = head + `<p class="hint">${esc(msg)}</p>`;
    } else {
      el.innerHTML = head + `<ol class="nearby-list">${st.results.map((r, k) => {
        const lines = r.s.p.lines.map((id) => T.line(id)).filter(Boolean)
          .sort((a, b) => T.MODES[a.mode].order - T.MODES[b.mode].order || T.cmpRef(a.p.ref, b.p.ref));
        const icons = modesOf(r.s).map((m) => MODE_ICON[m] || "").join("");
        return `<li data-k="${k}">
          <div class="nb-top"><span class="nb-name">${icons} ${esc(r.s.p.name)}</span>
            <span class="nb-walk">🚶 ${walkMin(r.walk, r.up)} min<small>${r.approx ? "ca " : ""}${fmtM(r.walk)}</small></span></div>
          <div class="nb-lines">${lines.map((l) => T.badge(l.p, "button", `data-line="${esc(l.id)}" title="${esc(T.describe(l.p))}"`)).join("")}</div>
        </li>`;
      }).join("")}</ol>
      <p class="muted small">Gångtid vid ${WALK_KMH} km/h längs gångvägar.</p>`;
      el.querySelectorAll("li[data-k]").forEach((li) => {
        const r = st.results[+li.dataset.k];
        li.addEventListener("mouseenter", () => highlight(r));
        li.addEventListener("mouseleave", () => highlight(null));
        li.addEventListener("click", (e) => {
          if (e.target.closest("[data-line]")) return;
          map.flyTo(r.s.latlng, Math.max(map.getZoom(), 16), { duration: 0.5 });
          T.openStop(r.s);
        });
      });
      el.querySelectorAll("[data-line]").forEach((b) => b.addEventListener("click", () => {
        const item = T.line(b.dataset.line);
        if (item) T.selectLine(item);
      }));
    }
    el.querySelector("#nearby-clear").addEventListener("click", clear);
  }

  function drawOrigin() {
    group.clearLayers();
    if (st.origin) group.addLayer(L.marker(st.origin, { icon: homeIcon, pane: "walk", interactive: false }));
  }

  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  function draw() {
    drawOrigin();
    st.results.forEach((r) => {
      r.lines = [
        L.polyline(r.latlngs, { renderer: walkRenderer, color: css("--bg") || "#fff", weight: 7, opacity: 0.9, interactive: false }),
        L.polyline(r.latlngs, { renderer: walkRenderer, color: css("--route") || "#0a6cff", weight: 4, opacity: 0.85, dashArray: "1 7", lineCap: "round", interactive: false }),
      ];
      r.dot = L.circleMarker(r.s.latlng, { renderer: walkRenderer, radius: 6, color: css("--fg") || "#222", weight: 2.5, fillColor: css("--bg") || "#fff", fillOpacity: 1 });
      r.dot.bindTooltip(`${esc(r.s.p.name)} · 🚶 ${walkMin(r.walk, r.up)} min`, { direction: "top", offset: [0, -6], className: "line-tip" });
      r.dot.on("click", (e) => { L.DomEvent.stop(e); T.openStop(r.s); });
      r.lines.forEach((l) => group.addLayer(l));
      group.addLayer(r.dot);
    });
  }

  function highlight(r) {
    st.results.forEach((x) => {
      const on = !r || x === r;
      x.lines?.[1].setStyle({ opacity: on ? 0.95 : 0.25, weight: x === r ? 5 : 4 });
      x.lines?.[0].setStyle({ opacity: on ? 0.9 : 0.2 });
    });
    if (r) r.lines?.forEach((l) => l.bringToFront());
  }

  function clear() {
    st.reqId++;
    st.origin = null;
    st.results = [];
    inp.value = "";
    group.clearLayers();
    render();
  }

  // Visa bara i kollektivtrafikfliken
  document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => {
    const on = t.dataset.tab === "transit";
    if (on) group.addTo(map); else { map.removeLayer(group); setPicking(false); }
    // Ruttens start följer med hit om ingen adress är vald
    if (on && !st.origin) {
      const s = window.gbg.lastPlace;
      if (s) { inp.value = s.label || `${s.latlng.lat.toFixed(5)}, ${s.latlng.lng.toFixed(5)}`; findNearby(s.latlng, s.label); }
    }
  }));

  window.gbg.nearby = { getOrigin: () => (st.origin ? { latlng: st.origin, label: st.label || inp.value } : null) };
})();
