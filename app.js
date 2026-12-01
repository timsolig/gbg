/* Bo i Göteborg – kollektivtrafikkarta */
(() => {
  "use strict";

  const MODES = {
    tram:  { label: "Spårvagn", plural: "Spårvagnar", color: "#1d6fd1", weight: 4,   pane: "tram",  order: 0 },
    train: { label: "Tåg",      plural: "Pendel- & regiontåg", color: "#7a3fb0", weight: 4.5, pane: "train", order: 1 },
    ferry: { label: "Båt",      plural: "Båtar & färjor", color: "#0096b4", weight: 3, pane: "ferry", order: 2, dash: "6 6" },
    bus:   { label: "Buss",     plural: "Bussar",   color: "#d9642b", weight: 2.2, pane: "bus",   order: 3 },
  };

  const state = {
    lines: [],            // {f, layer, casing, mode, id}
    byId: new Map(),
    stops: [],            // {f, marker}
    enabled: new Set(Object.keys(MODES)),
    selected: null,
    hovered: [],
    query: "",
    showStops: true,
    dim: false,           // ruttläge: tona ner kollektivtrafiken
  };

  // ---------- Map ----------
  const map = L.map("map", {
    zoomControl: false,
    preferCanvas: true,
    minZoom: 9,
    maxBounds: [[56.9, 10.8], [58.6, 13.4]],
  }).setView([57.7, 11.97], 12);
  L.control.zoom({ position: "topright" }).addTo(map);

  // Bakgrundskartor utan API-nyckel. "Nedtonad" är OSM:s standardkarta med ett
  // CSS-filter (se .tiles-muted i style.css) så att linjer och rutter syns tydligt.
  const OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
  const osmUrl = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
  const baseLayers = {
    "OpenStreetMap": L.tileLayer(osmUrl, { maxZoom: 19, attribution: OSM_ATTR }),
    "Nedtonad": L.tileLayer(osmUrl, { maxZoom: 19, attribution: OSM_ATTR, className: "tiles-muted" }),
    "CyclOSM (cykel)": L.tileLayer("https://{s}.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png", {
      subdomains: "abc", maxZoom: 20,
      attribution: OSM_ATTR + ' · <a href="https://www.cyclosm.org">CyclOSM</a>',
    }),
  };
  let baseName = "OpenStreetMap";
  try { if (baseLayers[localStorage.getItem("gbg-base")]) baseName = localStorage.getItem("gbg-base"); } catch { /* ignore */ }
  baseLayers[baseName].addTo(map);
  const layersControl = L.control.layers(baseLayers, null, { position: "topright" }).addTo(map);
  map.on("baselayerchange", (e) => { try { localStorage.setItem("gbg-base", e.name); } catch { /* ignore */ } });

  // Panes styr ritordningen: buss längst ner, spårvagn överst
  [["bus", 410], ["ferry", 420], ["train", 430], ["tram", 440], ["focus", 450], ["stops", 460]]
    .forEach(([name, z]) => { map.createPane(name).style.zIndex = z; });
  const renderers = {};
  for (const p of ["bus", "ferry", "train", "tram", "focus"]) renderers[p] = L.canvas({ pane: p, tolerance: 5 });
  const stopRenderer = L.canvas({ pane: "stops", tolerance: 4 });

  // ---------- Helpers ----------
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function normColour(c) {
    if (!c) return null;
    c = c.trim();
    if (/^[0-9a-f]{6}$/i.test(c)) c = "#" + c;
    return c;
  }
  function luminance(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
    if (!m) return 0.3;
    const n = parseInt(m[1], 16);
    const ch = [n >> 16, (n >> 8) & 255, n & 255].map((v) => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  }
  const lineColour = (p) => normColour(p.colour) || MODES[p.mode].color;
  const textColour = (p) => normColour(p.text_colour) || (luminance(lineColour(p)) > 0.45 ? "#111" : "#fff");

  function badge(p, tag = "span", extra = "") {
    return `<${tag} class="badge ${p.mode}" style="--c:${lineColour(p)};--t:${textColour(p)}" ${extra}>${esc(p.ref)}</${tag}>`;
  }
  const refKey = (r) => {
    const m = /^(\d+)(.*)$/.exec(r);
    return m ? [0, +m[1], m[2]] : [1, 0, r];
  };
  const cmpRef = (a, b) => {
    const x = refKey(a), y = refKey(b);
    return x[0] - y[0] || x[1] - y[1] || String(x[2]).localeCompare(String(y[2]), "sv");
  };
  const describe = (p) => p.termini && p.termini.length ? p.termini.join(" – ") : p.name;

  // ---------- Load ----------
  Promise.all([
    fetch("data/lines.geojson").then((r) => r.json()),
    fetch("data/stops.geojson").then((r) => r.json()),
  ]).then(([lines, stops]) => {
    buildLines(lines.features);
    buildStops(stops.features);
    buildModeChips();
    renderList();
    restyle();
    $("#loading").hidden = true;
    applyHash();
  }).catch((err) => {
    $("#loading").textContent = "Kunde inte ladda kollektivtrafikdata.";
    setTimeout(() => { $("#loading").hidden = true; }, 3500);
    console.error(err);
  });

  function buildLines(features) {
    features.sort((a, b) =>
      MODES[a.properties.mode].order - MODES[b.properties.mode].order || cmpRef(a.properties.ref, b.properties.ref));
    for (const f of features) {
      const p = f.properties;
      const cfg = MODES[p.mode];
      if (!cfg) continue;
      const latlngs = f.geometry.coordinates.map((part) => part.map(([x, y]) => [y, x]));
      const layer = L.polyline(latlngs, {
        renderer: renderers[cfg.pane],
        color: lineColour(p),
        weight: cfg.weight,
        opacity: 0.9,
        dashArray: cfg.dash,
        lineCap: "round",
        lineJoin: "round",
        interactive: false,
      });
      // Ljusa linjefärger (t.ex. vita spårvagn 1) får en mörk kontur för att synas
      const light = luminance(lineColour(p)) > 0.6;
      const casing = light ? L.polyline(latlngs, {
        renderer: renderers[cfg.pane], color: "#4b5563", weight: cfg.weight + 2, opacity: 0.9,
        lineCap: "round", lineJoin: "round", interactive: false,
      }) : null;
      const item = { f, p, layer, casing, light, mode: p.mode, id: p.id, bounds: layer.getBounds() };
      state.lines.push(item);
      state.byId.set(p.id, item);
      casing?.addTo(map);
      layer.addTo(map);
    }
  }

  function buildStops(features) {
    for (const f of features) {
      const p = f.properties;
      p.lines = p.lines.filter((id) => state.byId.has(id));
      if (!p.lines.length) continue;
      const [x, y] = f.geometry.coordinates;
      const major = p.lines.length >= 4 || p.modes.length > 1;
      const marker = L.circleMarker([y, x], {
        renderer: stopRenderer,
        radius: major ? 5 : 3.5,
        weight: major ? 2.5 : 2,
        color: getComputedStyle(document.documentElement).getPropertyValue("--fg").trim() || "#222",
        fillColor: getComputedStyle(document.documentElement).getPropertyValue("--bg").trim() || "#fff",
        fillOpacity: 1,
      });
      marker.bindTooltip(() => stopTip(item), { direction: "top", offset: [0, -6], className: "line-tip" });
      marker.on("click", (e) => { L.DomEvent.stop(e); marker.closeTooltip(); openStop(item); });
      const item = { f, p, marker, major, latlng: L.latLng(y, x) };
      state.stops.push(item);
    }
  }

  function stopLines(s) {
    return s.p.lines.map((id) => state.byId.get(id)).filter(Boolean)
      .sort((a, b) => MODES[a.mode].order - MODES[b.mode].order || cmpRef(a.p.ref, b.p.ref));
  }
  function stopTip(s) {
    const items = stopLines(s);
    return `<div class="tip-title">${esc(s.p.name)}</div><div class="popup-badges">${items.map((h) => badge(h.p)).join("")}</div>`;
  }
  // Finns en synlig hållplats under muspekaren? Då har den företräde framför linjerna.
  function stopAt(latlng) {
    const p = map.latLngToContainerPoint(latlng);
    for (const s of state.stops) {
      if (!map.hasLayer(s.marker)) continue;
      const q = map.latLngToContainerPoint(s.latlng);
      const r = s.marker.getRadius() + 5;
      if ((q.x - p.x) ** 2 + (q.y - p.y) ** 2 <= r * r) return s;
    }
    return null;
  }

  // ---------- Visibility ----------
  function lineVisible(item) { return state.enabled.has(item.mode); }

  function restyle() {
    const sel = state.selected;
    const hov = new Set(state.hovered.map((h) => h.id));
    for (const item of state.lines) {
      const cfg = MODES[item.mode];
      const vis = lineVisible(item);
      if (!vis) {
        if (map.hasLayer(item.layer)) map.removeLayer(item.layer);
        if (item.casing && map.hasLayer(item.casing)) map.removeLayer(item.casing);
        continue;
      }
      if (item.casing && !map.hasLayer(item.casing)) item.casing.addTo(map);
      if (!map.hasLayer(item.layer)) { item.layer.addTo(map); item.layer.bringToFront(); }
      let opacity = state.dim ? 0.22 : 0.9, weight = cfg.weight;
      if (sel) {
        opacity = item === sel ? 1 : 0.12;
        if (item === sel) weight = cfg.weight + 2.5;
      }
      if (hov.size) {
        if (hov.has(item.id)) { opacity = 1; weight = cfg.weight + 2; }
        else if (!sel) opacity = 0.35;
      }
      item.layer.setStyle({ opacity, weight });
      item.casing?.setStyle({ opacity, weight: weight + 2 });
    }
    // markerad linje ritas i fokus-panelen överst, med kontur
    if (focusLayers) { focusLayers.forEach((l) => map.removeLayer(l)); focusLayers = null; }
    if (sel && lineVisible(sel)) {
      const cfg = MODES[sel.mode];
      const ll = sel.layer.getLatLngs();
      const casing = L.polyline(ll, { renderer: renderers.focus, color: sel.light ? "#374151" : (getCss("--bg") || "#fff"), weight: cfg.weight + (sel.light ? 5 : 7), opacity: 1, interactive: false, lineCap: "round", lineJoin: "round" });
      const top = L.polyline(ll, { renderer: renderers.focus, color: lineColour(sel.p), weight: cfg.weight + 2.5, opacity: 1, dashArray: cfg.dash, interactive: false, lineCap: "round", lineJoin: "round" });
      focusLayers = [casing.addTo(map), top.addTo(map)];
    }
    updateStopVisibility();
  }
  let focusLayers = null;
  const getCss = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

  function updateStopVisibility() {
    const z = map.getZoom();
    const sel = state.selected;
    for (const s of state.stops) {
      let show = false;
      if (state.dim) show = false;
      else if (sel) show = s.p.lines.includes(sel.id) && z >= 11;
      else if (state.showStops) {
        const anyMode = s.p.lines.some((id) => state.enabled.has(state.byId.get(id).mode));
        show = anyMode && (z >= 14 || (z >= 12 && s.major));
      }
      if (show && !map.hasLayer(s.marker)) s.marker.addTo(map);
      else if (!show && map.hasLayer(s.marker)) map.removeLayer(s.marker);
      if (show) s.marker.setRadius((s.major ? 4 : 3) + Math.max(0, z - 13) * 0.8);
    }
  }
  map.on("zoomend", updateStopVisibility);

  // ---------- Hover / click on lines ----------
  const hoverTip = L.tooltip({ className: "line-tip", sticky: true, direction: "right", offset: [14, 0] });
  let rafPending = false, lastEvt = null;

  function linesAt(latlng) {
    const pt = map.latLngToLayerPoint(latlng);
    const hits = [];
    const seen = new Set();
    const pad = 0.002;
    for (const item of state.lines) {
      if (!lineVisible(item) || !map.hasLayer(item.layer)) continue;
      if (state.selected && item !== state.selected) continue;
      const b = item.bounds;
      if (latlng.lat < b.getSouth() - pad || latlng.lat > b.getNorth() + pad ||
          latlng.lng < b.getWest() - pad || latlng.lng > b.getEast() + pad) continue;
      if (item.layer._containsPoint && item.layer._containsPoint(pt)) {
        const key = item.mode + ":" + item.p.ref;
        if (!seen.has(key)) { seen.add(key); hits.push(item); }
      }
    }
    return hits;
  }

  map.on("mousemove", (e) => {
    if (state.dim) return;
    lastEvt = e;
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      if (stopAt(lastEvt.latlng)) { setHovered([]); map.getContainer().style.cursor = "pointer"; return; }
      const hits = linesAt(lastEvt.latlng);
      setHovered(hits, lastEvt.latlng);
    });
  });
  map.on("mouseout", () => setHovered([]));

  function setHovered(hits, latlng) {
    const same = hits.length === state.hovered.length && hits.every((h, i) => h === state.hovered[i]);
    if (!same) {
      state.hovered = hits;
      restyle();
      document.querySelectorAll(".row.hover").forEach((r) => r.classList.remove("hover"));
      hits.forEach((h) => document.querySelector(`.row[data-id="${CSS.escape(h.id)}"]`)?.classList.add("hover"));
    }
    map.getContainer().style.cursor = hits.length ? "pointer" : "";
    if (hits.length && latlng) {
      const shown = hits.slice(0, 8);
      hoverTip.setContent(
        shown.map((h) => `<div class="tip-row">${badge(h.p)} <span>${esc(describe(h.p))}</span></div>`).join("") +
        (hits.length > shown.length ? `<div class="tip-row" style="opacity:.7">+${hits.length - shown.length} till</div>` : "")
      );
      hoverTip.setLatLng(latlng);
      if (!map.hasLayer(hoverTip)) hoverTip.addTo(map);
    } else if (map.hasLayer(hoverTip)) {
      map.removeLayer(hoverTip);
    }
  }

  map.on("click", (e) => {
    if (state.dim || window.gbg.picking) return;
    const st = stopAt(e.latlng);
    if (st) { openStop(st); return; }
    const hits = linesAt(e.latlng);
    if (hits.length === 1) select(hits[0], { fit: false });
    else if (hits.length > 1) {
      L.popup({ maxWidth: 280 })
        .setLatLng(e.latlng)
        .setContent(`<h3>Välj linje</h3><div class="popup-badges">${hits.map((h) => badge(h.p, "button", `data-line="${esc(h.id)}" title="${esc(describe(h.p))}"`)).join("")}</div>`)
        .openOn(map);
    } else if (state.selected) {
      select(null);
    }
  });

  // Klick på knappar i popups
  map.getContainer().addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-line]");
    if (!b) return;
    map.closePopup();
    const item = state.byId.get(b.dataset.line);
    if (item) select(item, { fit: true });
  });

  // ---------- Stops ----------
  function openStop(s) {
    setHovered([]);
    const items = stopLines(s);
    L.popup({ maxWidth: 280, offset: [0, -4] })
      .setLatLng(s.latlng)
      .setContent(`<h3>${esc(s.p.name)}</h3><div class="popup-badges">${items.map((h) => badge(h.p, "button", `data-line="${esc(h.id)}" title="${esc(describe(h.p))}"`)).join("")}</div>`)
      .openOn(map);
  }

  // ---------- Selection ----------
  function select(item, { fit = true } = {}) {
    if (item && !state.enabled.has(item.mode)) {
      state.enabled.add(item.mode);
      document.querySelector(`.chip[data-mode="${item.mode}"]`)?.setAttribute("aria-pressed", "true");
      renderList();
    }
    state.selected = item;
    restyle();
    renderDetail();
    document.querySelectorAll(".row.active").forEach((r) => r.classList.remove("active"));
    if (item) {
      document.querySelector(`.row[data-id="${CSS.escape(item.id)}"]`)?.classList.add("active");
      if (fit) fitLine(item.bounds);
      history.replaceState(null, "", "#linje=" + encodeURIComponent(item.id));
    } else {
      history.replaceState(null, "", location.pathname + location.search);
    }
  }

  // Zooma till en linje med hänsyn till sidopanelen / bottenpanelen
  function fitLine(bounds) {
    const panel = $("#panel");
    const mobile = window.innerWidth <= 720;
    const bottom = mobile ? (panel.classList.contains("collapsed") ? 140 : panel.offsetHeight) + 20 : 40;
    map.flyToBounds(bounds, {
      duration: 0.6,
      paddingTopLeft: mobile ? [30, 30] : [panel.offsetWidth + 40, 40],
      paddingBottomRight: [mobile ? 30 : 60, bottom],
      maxZoom: 15,
    });
  }

  function renderDetail() {
    const el = $("#detail");
    const item = state.selected;
    if (!item) { el.hidden = true; el.innerHTML = ""; return; }
    const p = item.p;
    const c = lineColour(p);
    el.hidden = false;
    el.innerHTML = `
      <div class="top">${badge(p)}<h2>${esc(MODES[p.mode].label)} ${esc(p.ref)}</h2>
        <button class="close" aria-label="Stäng">×</button></div>
      <div class="meta">${esc(describe(p))}${p.network ? " · " + esc(p.network) : ""}</div>
      ${p.stops.length ? `<ul class="stops-line" style="--c:${c}">${p.stops.map((s) => `<li data-stop="${esc(s)}">${esc(s)}</li>`).join("")}</ul>` : ""}`;
    el.querySelector(".close").onclick = () => select(null);
    el.querySelectorAll("[data-stop]").forEach((li) => {
      li.onclick = () => {
        const s = state.stops.find((s) => s.p.name === li.dataset.stop && s.p.lines.includes(p.id));
        if (s) { map.flyTo(s.latlng, Math.max(map.getZoom(), 15), { duration: 0.5 }); openStop(s); }
      };
    });
  }

  // ---------- Sidebar ----------
  function buildModeChips() {
    const counts = {};
    state.lines.forEach((l) => { counts[l.mode] = (counts[l.mode] || 0) + 1; });
    const el = $("#modes");
    el.innerHTML = Object.entries(MODES)
      .filter(([m]) => counts[m])
      .map(([m, cfg]) => `<button class="chip" data-mode="${m}" aria-pressed="true" style="--c:${cfg.color}">
          <span class="dot"></span>${cfg.label} <span class="count">${counts[m]}</span></button>`).join("");
    el.querySelectorAll(".chip").forEach((b) => {
      b.onclick = () => {
        const m = b.dataset.mode;
        if (state.enabled.has(m)) state.enabled.delete(m); else state.enabled.add(m);
        b.setAttribute("aria-pressed", state.enabled.has(m));
        if (state.selected && !state.enabled.has(state.selected.mode)) select(null);
        restyle();
        renderList();
      };
    });
  }

  function renderList() {
    const q = state.query.trim().toLowerCase();
    const el = $("#list");
    let html = "";

    if (q) {
      const matchStops = state.stops.filter((s) => s.p.name.toLowerCase().includes(q)).slice(0, 12);
      if (matchStops.length) {
        html += `<div class="group-title">Hållplatser</div>`;
        html += matchStops.map((s, i) => `<button class="row" data-stop-idx="${state.stops.indexOf(s)}">
            <span class="stop-ico"></span><span>${esc(s.p.name)}</span>
            <span class="desc" style="text-align:right">${s.p.lines.length} linjer</span></button>`).join("");
      }
    }

    for (const [m, cfg] of Object.entries(MODES)) {
      if (!state.enabled.has(m)) continue;
      const items = state.lines.filter((l) => l.mode === m && (!q ||
        l.p.ref.toLowerCase().includes(q) || describe(l.p).toLowerCase().includes(q) || l.p.name.toLowerCase().includes(q)));
      if (!items.length) continue;
      html += `<div class="group-title">${cfg.plural}</div>`;
      html += items.map((l) => `<button class="row${state.selected === l ? " active" : ""}" data-id="${esc(l.id)}" role="listitem">
          ${badge(l.p)}<span class="desc">${esc(describe(l.p))}</span></button>`).join("");
    }
    el.innerHTML = html || `<p style="padding:16px;color:var(--muted)">Inga träffar.</p>`;

    el.querySelectorAll(".row[data-id]").forEach((r) => {
      const item = state.byId.get(r.dataset.id);
      r.onclick = () => select(state.selected === item ? null : item);
      r.onmouseenter = () => { state.hovered = [item]; restyle(); };
      r.onmouseleave = () => { state.hovered = []; restyle(); };
    });
    el.querySelectorAll(".row[data-stop-idx]").forEach((r) => {
      const s = state.stops[+r.dataset.stopIdx];
      r.onclick = () => {
        select(null);
        map.flyTo(s.latlng, 15, { duration: 0.6 });
        map.once("moveend", () => openStop(s));
        if (window.innerWidth <= 720) $("#panel").classList.add("collapsed");
      };
    });
  }

  let searchTimer;
  $("#search").addEventListener("input", (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { state.query = e.target.value; renderList(); }, 80);
  });
  $("#show-stops").addEventListener("change", (e) => { state.showStops = e.target.checked; updateStopVisibility(); });
  $("#panel-handle").addEventListener("click", () => $("#panel").classList.toggle("collapsed"));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && state.selected) select(null); });

  function applyHash() {
    const m = /linje=([^&]+)/.exec(location.hash);
    if (m) {
      const item = state.byId.get(decodeURIComponent(m[1]));
      if (item) select(item, { fit: true });
    }
  }
  window.addEventListener("hashchange", applyHash);

  // Gränssnitt mot andra moduler (t.ex. ruttplaneraren)
  window.gbg = {
    map,
    layersControl,
    picking: false,
    // För närmaste-hållplats-sökningen
    transit: {
      get stops() { return state.stops; },
      get ready() { return state.stops.length > 0; },
      line: (id) => state.byId.get(id),
      badge, describe, cmpRef, MODES,
      selectLine: (item) => select(item, { fit: true }),
      openStop,
    },
    setTransitDim(on) {
      state.dim = on;
      if (on) { select(null); setHovered([]); }
      restyle();
    },
  };
})();
