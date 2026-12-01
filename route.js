/* Bo i Göteborg – cykel- och löpruttplanerare
 *
 * Rutter: BRouter (brouter.de), som även levererar höjddata (SRTM) per punkt
 * och OSM-taggar för varje nod längs rutten – därifrån räknas trafikljusen.
 * Adressök: Nominatim (OpenStreetMap).
 */
(() => {
  "use strict";
  const { map } = window.gbg;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const BROUTER = "https://brouter.de/brouter";
  const NOMINATIM = "https://nominatim.openstreetmap.org";
  const GBG_VIEWBOX = "11.55,57.90,12.35,57.50"; // väst,nord,öst,syd

  const ACTIVITIES = {
    bike: {
      speed: 18, unit: "km/h", label: "Fart",
      climb: 2.5,          // extra sekunder per höjdmeter uppför
      signalWait: 20,      // förväntad väntetid per trafikljus (s)
      profiles: [
        { id: "trekking", name: "Allround" },
        { id: "fastbike", name: "Snabbast (mer bilväg)" },
        { id: "safety", name: "Tryggast (cykelbanor)" },
        { id: "shortest", name: "Kortast" },
      ],
    },
    run: {
      pace: 5.5, unit: "min/km", label: "Tempo",
      climb: 4,
      signalWait: 25,
      profiles: [
        { id: "hiking-beta", name: "Löpning (gångvägar & stigar)" },
        { id: "shortest", name: "Kortast" },
      ],
    },
  };
  const ALTERNATIVES = 3; // BRouter alternativeidx 0..n-1
  const SIGNAL_CLUSTER_M = 40; // ljus inom så här kort sträcka räknas som en korsning

  const state = {
    active: false,
    activity: "bike",
    profile: "trekking",
    speed: { bike: 18, run: 5.5 },
    wps: [],                   // {ll, label, marker}
    loadedFav: null,
    routes: [],
    sel: 0,
    reqId: 0,
    gradeColour: true,
  };

  // ---------- Map layers ----------
  map.createPane("route").style.zIndex = 455;
  map.createPane("routeTop").style.zIndex = 465;
  const routeRenderer = L.svg({ pane: "route" });
  const altGroup = L.layerGroup().addTo(map);
  const selGroup = L.layerGroup().addTo(map);
  const signalGroup = L.layerGroup().addTo(map);
  const hoverMarker = L.marker([0, 0], {
    icon: L.divIcon({ className: "", html: '<div class="hover-dot"></div>', iconSize: [14, 14], iconAnchor: [7, 7] }),
    interactive: false, pane: "routeTop",
  });

  const pinIcon = (i, n) => {
    const cls = i === 0 ? "a" : i === n - 1 ? "b" : "via";
    return L.divIcon({
      className: "", html: `<div class="pin ${cls}"><span>${letter(i)}</span></div>`,
      iconSize: [26, 26], iconAnchor: [13, 30],
    });
  };
  const letter = (i) => String.fromCharCode(65 + (i % 26));

  // ---------- Tabs ----------
  document.querySelectorAll(".tab").forEach((t) => {
    t.addEventListener("click", () => setTab(t.dataset.tab));
  });
  function setTab(tab) {
    document.querySelectorAll(".tab").forEach((t) => t.setAttribute("aria-selected", t.dataset.tab === tab));
    $("#tab-transit").hidden = tab !== "transit";
    $("#tab-route").hidden = tab !== "route";
    state.active = tab === "route";
    window.gbg.setTransitDim(state.active);
    // Rutten och dess punkter ligger kvar i kollektivtrafikfliken (nedtonade);
    // bara de alternativa rutterna göms.
    if (state.active) altGroup.addTo(map); else map.removeLayer(altGroup);
    map.getContainer().classList.toggle("route-mode", state.active);
    // En adress från "närmaste hållplatser" blir start om rutten saknar start
    if (state.active && !state.wps[0].ll) {
      const o = window.gbg.nearby?.getOrigin();
      if (o) { setWp(0, o.latlng, o.label); if (filled().length >= 2) route(); }
    }
    if (state.active) writeHash(); else if (/rutt=/.test(location.hash)) history.replaceState(null, "", location.pathname + location.search);
  }

  // ---------- Activity / profile / speed ----------
  function renderOptions() {
    const act = ACTIVITIES[state.activity];
    document.querySelectorAll("#activity button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.activity === state.activity));
    const sel = $("#profile");
    sel.innerHTML = act.profiles.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("");
    if (!act.profiles.some((p) => p.id === state.profile)) state.profile = act.profiles[0].id;
    sel.value = state.profile;
    $("#speed-label").textContent = act.label;
    $("#speed-unit").textContent = act.unit;
    const inp = $("#speed");
    inp.value = state.speed[state.activity];
    inp.step = state.activity === "bike" ? 1 : 0.25;
  }
  document.querySelectorAll("#activity button").forEach((b) => b.addEventListener("click", () => {
    if (state.activity === b.dataset.activity) return;
    state.activity = b.dataset.activity;
    renderOptions();
    route();
  }));
  $("#profile").addEventListener("change", (e) => { state.profile = e.target.value; route(); });
  $("#speed").addEventListener("input", (e) => {
    const v = parseFloat(e.target.value);
    if (v > 0) { state.speed[state.activity] = v; renderRoutes(); }
  });
  $("#grade-colour").addEventListener("change", (e) => { state.gradeColour = e.target.checked; drawSelected(); });

  // ---------- Waypoints (start, valfritt antal stopp, mål) ----------
  const MAX_WPS = 20;
  const emptyWp = () => ({ ll: null, label: "", marker: null });
  state.wps = [emptyWp(), emptyWp()];

  const fmtLatLng = (ll) => `${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}`;
  const filled = () => state.wps.filter((w) => w.ll);

  function syncMarkers() {
    const n = state.wps.length;
    state.wps.forEach((w, i) => {
      if (!w.ll) { if (w.marker) { map.removeLayer(w.marker); w.marker = null; } return; }
      if (!w.marker) {
        w.marker = L.marker(w.ll, { icon: pinIcon(i, n), draggable: true, pane: "routeTop", autoPan: true });
        w.marker.on("dragend", () => { w.ll = w.marker.getLatLng(); w.label = ""; setInput(w); reverse(w); route({ fit: false }); });
        w.marker.on("click", L.DomEvent.stop);
        w.marker.addTo(map);
      } else {
        w.marker.setLatLng(w.ll);
        w.marker.setIcon(pinIcon(i, n));
      }
      w.marker.options.title = `${letter(i)}: ${w.label || fmtLatLng(w.ll)}`;
    });
  }

  function setInput(w) {
    const i = state.wps.indexOf(w);
    const inp = document.querySelector(`#waypoints input[data-i="${i}"]`);
    if (inp) inp.value = w.ll ? (w.label || fmtLatLng(w.ll)) : "";
  }

  function setWp(i, ll, label) {
    const w = state.wps[i];
    w.ll = L.latLng(ll);
    w.label = label || "";
    syncMarkers();
    setInput(w);
    if (!label) reverse(w);
  }

  function insertWp(i, ll) {
    if (state.wps.length >= MAX_WPS) return status(`Max ${MAX_WPS} punkter.`, true);
    const w = emptyWp();
    state.wps.splice(i, 0, w);
    renderWaypoints();
    if (ll) setWp(i, ll);
    syncMarkers();
    return w;
  }

  function removeWp(i) {
    const w = state.wps[i];
    if (w.marker) map.removeLayer(w.marker);
    if (state.wps.length > 2) state.wps.splice(i, 1);
    else state.wps[i] = emptyWp();
    renderWaypoints();
    syncMarkers();
    route({ fit: false });
  }

  function renderWaypoints() {
    const n = state.wps.length;
    const el = $("#waypoints");
    el.innerHTML = state.wps.map((w, i) => {
      const cls = i === 0 ? "a" : i === n - 1 ? "b" : "via";
      const ph = i === 0 ? "Start – sök eller klicka i kartan" : i === n - 1 ? "Mål – sök eller klicka i kartan" : "Stopp – sök eller klicka i kartan";
      return `<div class="wp" data-i="${i}">
        <span class="wp-dot ${cls}">${letter(i)}</span>
        <div class="geo"><input type="search" data-i="${i}" placeholder="${ph}" autocomplete="off" value="${w.ll ? esc(w.label || fmtLatLng(w.ll)) : ""}"><ul class="suggest" hidden></ul></div>
        ${n > 2 || w.ll ? `<button class="icon-btn small" data-remove="${i}" title="Ta bort" aria-label="Ta bort punkt ${letter(i)}">×</button>` : `<span class="icon-spacer"></span>`}
      </div>`;
    }).join("");
    el.querySelectorAll("input[data-i]").forEach((inp) => setupSearch(inp));
    el.querySelectorAll("[data-remove]").forEach((b) => b.addEventListener("click", () => removeWp(+b.dataset.remove)));
    $("#add-stop").disabled = n >= MAX_WPS;
  }

  map.on("click", (e) => {
    if (!state.active || dragging) return;
    const i = state.wps.findIndex((w) => !w.ll);
    if (i >= 0) setWp(i, e.latlng);
    else insertWp(state.wps.length, e.latlng); // nytt mål, tidigare mål blir ett stopp
    route({ fit: false });
  });

  $("#add-stop").addEventListener("click", () => {
    insertWp(state.wps.length - 1);
    document.querySelector(`#waypoints input[data-i="${state.wps.length - 2}"]`)?.focus();
  });

  $("#swap").addEventListener("click", () => {
    state.wps.reverse();
    renderWaypoints();
    syncMarkers();
    route({ fit: false });
  });

  $("#locate").addEventListener("click", () => {
    if (!navigator.geolocation) return status("Din webbläsare stöder inte positionering.", true);
    status("Hämtar position…");
    navigator.geolocation.getCurrentPosition(
      (p) => { status(""); const ll = L.latLng(p.coords.latitude, p.coords.longitude); setWp(0, ll); map.panTo(ll); route(); },
      () => status("Kunde inte hämta din position.", true),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });

  $("#clear-route").addEventListener("click", clearAll);
  function clearAll() {
    state.wps.forEach((w) => w.marker && map.removeLayer(w.marker));
    state.wps = [emptyWp(), emptyWp()];
    state.loadedFav = null;
    renderWaypoints();
    state.routes = [];
    state.reqId++;
    renderRoutes();
    status("");
    writeHash();
  }

  function setWaypoints(points) {
    state.wps.forEach((w) => w.marker && map.removeLayer(w.marker));
    state.wps = points.map((p) => ({ ll: L.latLng(p[0], p[1]), label: "", marker: null }));
    while (state.wps.length < 2) state.wps.push(emptyWp());
    renderWaypoints();
    syncMarkers();
    state.wps.forEach((w, i) => w.ll && setTimeout(() => reverse(w), i * 1100)); // Nominatim: max 1 anrop/s
  }

  // ---------- Geocoding (Nominatim) ----------
  async function reverse(w) {
    if (!w.ll) return;
    const ll = w.ll;
    try {
      const r = await fetch(`${NOMINATIM}/reverse?format=jsonv2&lat=${ll.lat}&lon=${ll.lng}&zoom=17&accept-language=sv`);
      const j = await r.json();
      if (!w.ll || !w.ll.equals(ll) || w.label) return;
      const a = j.address || {};
      const street = [a.road || a.pedestrian || a.cycleway || a.footway || a.path, a.house_number].filter(Boolean).join(" ");
      const area = a.suburb || a.quarter || a.neighbourhood || a.city_district || a.city || "";
      const label = [street || j.name, area].filter(Boolean).join(", ");
      if (label) { w.label = label; setInput(w); syncMarkers(); }
    } catch { /* behåll koordinater */ }
  }

  function setupSearch(inp) {
    const list = inp.parentElement.querySelector(".suggest");
    let timer, results = [], active = -1, ctrl;
    const hide = () => { list.hidden = true; active = -1; };
    const choose = (r) => {
      const i = +inp.dataset.i;
      setWp(i, L.latLng(+r.lat, +r.lon), r.short);
      hide();
      if (filled().length >= 2) route(); else map.flyTo([+r.lat, +r.lon], Math.max(map.getZoom(), 14), { duration: 0.5 });
    };
    inp.addEventListener("input", () => {
      clearTimeout(timer);
      const q = inp.value.trim();
      if (q.length < 3) return hide();
      timer = setTimeout(async () => {
        ctrl?.abort(); ctrl = new AbortController();
        try {
          const url = `${NOMINATIM}/search?format=jsonv2&addressdetails=1&limit=6&countrycodes=se&accept-language=sv&viewbox=${GBG_VIEWBOX}&bounded=1&q=${encodeURIComponent(q)}`;
          const j = await (await fetch(url, { signal: ctrl.signal })).json();
          results = j.map((r) => {
            const a = r.address || {};
            const street = [a.road, a.house_number].filter(Boolean).join(" ");
            const short = r.name && r.name !== a.road ? r.name : (street || r.display_name.split(",")[0]);
            const area = a.suburb || a.quarter || a.city_district || a.city || a.town || "";
            return { ...r, short: area && !short.includes(area) ? `${short}, ${area}` : short };
          });
          active = -1;
          list.innerHTML = results.length
            ? results.map((r, i) => `<li data-i="${i}">${esc(r.short)}<small>${esc(r.display_name)}</small></li>`).join("")
            : `<li class="empty">Inga träffar</li>`;
          list.hidden = false;
        } catch (e) { if (e.name !== "AbortError") hide(); }
      }, 350);
    });
    list.addEventListener("mousedown", (e) => {
      const li = e.target.closest("li[data-i]");
      if (li) { e.preventDefault(); choose(results[+li.dataset.i]); }
    });
    inp.addEventListener("keydown", (e) => {
      if (list.hidden || !results.length) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        active = (active + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
        list.querySelectorAll("li").forEach((li, i) => li.classList.toggle("active", i === active));
      } else if (e.key === "Enter") {
        e.preventDefault();
        choose(results[Math.max(0, active)]);
      } else if (e.key === "Escape") hide();
    });
    inp.addEventListener("blur", () => setTimeout(hide, 150));
  }

  // ---------- Routing ----------
  function status(msg, error = false) {
    const el = $("#route-status");
    el.hidden = !msg;
    el.textContent = msg;
    el.classList.toggle("error", error);
  }

  async function route({ fit = true } = {}) {
    writeHash();
    const pts = filled();
    if (pts.length < 2) { state.reqId++; state.routes = []; renderRoutes(); return; }
    const id = ++state.reqId;
    const lonlats = pts.map((w) => `${w.ll.lng.toFixed(6)},${w.ll.lat.toFixed(6)}`).join("|");
    status("Beräknar rutter…");
    // Med många stopp blir alternativen sällan meningsfulla – fråga bara efter en
    const nAlt = pts.length > 3 ? 1 : ALTERNATIVES;
    const reqs = [];
    for (let i = 0; i < nAlt; i++) {
      const url = `${BROUTER}?lonlats=${lonlats}&profile=${state.profile}&alternativeidx=${i}&format=geojson`;
      reqs.push(fetch(url).then(async (r) => {
        if (!r.ok) throw new Error((await r.text()).slice(0, 200));
        return r.json();
      }));
    }
    const res = await Promise.allSettled(reqs);
    if (id !== state.reqId) return; // en nyare förfrågan har startats
    const routes = [];
    const seen = new Set();
    for (const r of res) {
      if (r.status !== "fulfilled") continue;
      const parsed = parseRoute(r.value.features[0]);
      const key = Math.round(parsed.length / 20) + ":" + parsed.signals.length;
      if (seen.has(key)) continue;
      seen.add(key);
      routes.push(parsed);
    }
    if (!routes.length) {
      const err = res.find((r) => r.status === "rejected");
      status("Kunde inte hitta någon rutt" + (err ? `: ${err.reason.message}` : "."), true);
      state.routes = [];
      renderRoutes();
      return;
    }
    status("");
    state.routes = routes;
    state.sel = 0;
    renderRoutes();
    const bounds = L.latLngBounds(routes.flatMap((r) => r.latlngs));
    if (fit || !map.getBounds().contains(bounds)) fitRoute(bounds);
  }

  // Vilket ben (mellan punkt k och k+1) ligger ruttindex i på?
  function legAt(r, i) {
    const pts = filled();
    let from = 0, leg = 0;
    for (let k = 1; k < pts.length - 1; k++) {
      let best = from, bd = Infinity;
      for (let j = from; j < r.latlngs.length; j++) {
        const d = (r.latlngs[j][0] - pts[k].ll.lat) ** 2 + (r.latlngs[j][1] - pts[k].ll.lng) ** 2;
        if (d < bd) { bd = d; best = j; }
      }
      if (best <= i) leg = k;
      from = best;
    }
    return state.wps.indexOf(pts[leg]); // index i state.wps för benets startpunkt
  }

  // ---------- Dra i rutten för att lägga till ett stopp ----------
  let dragging = false;
  function attachRouteDrag(hit, r) {
    hit.on("click", L.DomEvent.stop);
    const el = hit.getElement();
    if (!el) return;
    el.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0 || !state.active) return;
      ev.preventDefault();
      ev.stopPropagation();
      const start = map.mouseEventToContainerPoint(ev);
      const startLL = map.containerPointToLatLng(start);
      let idx = 0, bd = Infinity;
      r.latlngs.forEach((p, j) => { const d = (p[0] - startLL.lat) ** 2 + (p[1] - startLL.lng) ** 2; if (d < bd) { bd = d; idx = j; } });
      const insertAt = legAt(r, idx) + 1;
      const ghost = L.marker(startLL, { icon: pinIcon(1, 3), pane: "routeTop", interactive: false });
      let moved = false;
      map.dragging.disable();
      dragging = true;
      const move = (e) => {
        const p = map.mouseEventToContainerPoint(e);
        if (!moved && p.distanceTo(start) > 4) { moved = true; ghost.addTo(map); hideHover(); }
        if (moved) ghost.setLatLng(map.containerPointToLatLng(p));
      };
      const up = () => {
        document.removeEventListener("pointermove", move);
        document.removeEventListener("pointerup", up);
        document.removeEventListener("pointercancel", up);
        map.dragging.enable();
        map.removeLayer(ghost);
        setTimeout(() => { dragging = false; }, 0);
        if (!moved) return;
        insertWp(insertAt, ghost.getLatLng());
        route({ fit: false });
      };
      document.addEventListener("pointermove", move);
      document.addEventListener("pointerup", up);
      document.addEventListener("pointercancel", up);
    });
  }

  function fitRoute(bounds) {
    const panel = $("#panel");
    const mobile = window.innerWidth <= 720;
    map.flyToBounds(bounds, {
      duration: 0.6, maxZoom: 16,
      paddingTopLeft: mobile ? [30, 30] : [panel.offsetWidth + 50, 50],
      paddingBottomRight: mobile ? [30, (panel.classList.contains("collapsed") ? 140 : panel.offsetHeight) + 20] : [60, 50],
    });
  }

  const R = 6371008.8;
  function hav(a, b) {
    const toR = Math.PI / 180;
    const dLat = (b[1] - a[1]) * toR, dLon = (b[0] - a[0]) * toR;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * toR) * Math.cos(b[1] * toR) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
  }

  function parseRoute(f) {
    const coords = f.geometry.coordinates;
    const props = f.properties;
    const n = coords.length;
    const dist = new Float64Array(n);
    for (let i = 1; i < n; i++) dist[i] = dist[i - 1] + hav(coords[i - 1], coords[i]);
    const rawEle = coords.map((c) => (c.length > 2 ? c[2] : 0));

    // Jämna ut höjden (SRTM är brusig): viktat medelvärde inom ±40 m
    const ele = new Float64Array(n);
    for (let i = 0, lo = 0, hi = 0; i < n; i++) {
      while (dist[i] - dist[lo] > 40) lo++;
      while (hi + 1 < n && dist[hi + 1] - dist[i] <= 40) hi++;
      let s = 0, w = 0;
      for (let j = lo; j <= hi; j++) { const wt = 1 - Math.abs(dist[j] - dist[i]) / 45; s += rawEle[j] * wt; w += wt; }
      ele[i] = s / w;
    }

    // Stigning/fall med hysteres (3 m) för att inte räkna brus
    let up = 0, down = 0, ref = ele[0];
    for (let i = 1; i < n; i++) {
      const d = ele[i] - ref;
      if (d >= 3) { up += d; ref = ele[i]; } else if (d <= -3) { down -= d; ref = ele[i]; }
    }

    // Lutning per punkt, över ett fönster på ~60 m
    const grade = new Float64Array(n);
    for (let i = 0, lo = 0, hi = 0; i < n; i++) {
      while (dist[i] - dist[lo] > 50) lo++;
      while (hi + 1 < n && dist[hi + 1] - dist[i] <= 50) hi++;
      const dd = dist[hi] - dist[lo];
      grade[i] = dd > 30 ? ((ele[hi] - ele[lo]) / dd) * 100 : 0;
    }
    let maxGrade = 0;
    for (let i = 0; i < n; i++) if (Math.abs(grade[i]) > Math.abs(maxGrade)) maxGrade = grade[i];

    // Trafikljus ur BRouters nodtaggar
    const idx = new Map(coords.map((c, i) => [c[0].toFixed(6) + "," + c[1].toFixed(6), i]));
    const messages = props.messages || [];
    const head = messages[0] || [];
    const col = (name) => head.indexOf(name);
    const cLon = col("Longitude"), cLat = col("Latitude"), cNode = col("NodeTags"), cWay = col("WayTags");
    const nodes = [];
    for (const row of messages.slice(1)) {
      const tags = row[cNode] || "";
      if (!/(^|\s)(highway|crossing)=traffic_signals(\s|$)/.test(tags)) continue;
      const lon = +row[cLon] / 1e6, lat = +row[cLat] / 1e6;
      // Ljus som bara gäller motsatt färdriktning
      const dir = /traffic_signals:direction=(forward|backward)/.exec(tags);
      const rev = /reversedirection=yes/.test(row[cWay] || "");
      if (dir && ((dir[1] === "forward") === rev)) continue;
      let i = idx.get(lon.toFixed(6) + "," + lat.toFixed(6));
      if (i === undefined) i = nearestIndex(coords, lon, lat);
      nodes.push({
        i, d: dist[i], lat, lon,
        kind: /highway=traffic_signals/.test(tags) ? "intersection" : "crossing",
        tram: /railway=(crossing|level_crossing|tram)/.test(tags) || /tram_priority/.test(tags),
      });
    }
    nodes.sort((x, y) => x.d - y.d);
    const signals = [];
    for (const nd of nodes) {
      const last = signals[signals.length - 1];
      if (last && nd.d - last.dEnd < SIGNAL_CLUSTER_M) {
        last.dEnd = nd.d; last.count++;
        if (nd.kind === "intersection") last.kind = "intersection";
        last.tram ||= nd.tram;
      } else {
        signals.push({ ...nd, dEnd: nd.d, count: 1 });
      }
    }

    // Underlag (asfalt vs grus m.m.) per sträcka – används i statistiken
    const surf = { paved: 0, unpaved: 0 };
    const cDist = col("Distance");
    for (const row of messages.slice(1)) {
      const w = row[cWay] || "", d = +row[cDist] || 0;
      const s = /surface=([a-z_:]+)/.exec(w)?.[1];
      if (!s || /asphalt|paved|concrete|paving_stones|sett|metal|wood/.test(s) && !/unpaved/.test(s)) surf.paved += d;
      else surf.unpaved += d;
    }

    return {
      coords, ele, rawEle, grade, up, down, maxGrade,
      cum: dist,
      length: dist[n - 1],
      latlngs: coords.map((c) => [c[1], c[0]]),
      signals,
      unpavedShare: surf.paved + surf.unpaved > 0 ? surf.unpaved / (surf.paved + surf.unpaved) : 0,
      brouterTime: +props["total-time"] || 0,
    };
  }

  function nearestIndex(coords, lon, lat) {
    let best = 0, bd = Infinity;
    for (let i = 0; i < coords.length; i++) {
      const d = (coords[i][0] - lon) ** 2 + (coords[i][1] - lat) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  // ---------- Time estimates ----------
  function movingSeconds(r) {
    const act = ACTIVITIES[state.activity];
    const v = state.speed[state.activity];
    const base = state.activity === "bike" ? r.length / (v / 3.6) : (r.length / 1000) * v * 60;
    return base + r.up * act.climb;
  }
  const signalSeconds = (r) => r.signals.length * ACTIVITIES[state.activity].signalWait;
  function fmtTime(s) {
    s = Math.round(s / 60);
    return s < 60 ? `${s} min` : `${Math.floor(s / 60)} h ${String(s % 60).padStart(2, "0")} min`;
  }
  const fmtKm = (m) => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10000 ? 2 : 1).replace(".", ",")} km`);
  const fmtPct = (g) => `${g.toFixed(1).replace(".", ",")} %`;

  // ---------- Rendering ----------
  function renderRoutes() {
    const has = state.routes.length > 0;
    if (typeof renderFavorites === "function") renderFavorites();
    $("#route-hint").hidden = has;
    $("#route-detail").hidden = !has;
    const alts = $("#alts");
    if (!has) {
      alts.innerHTML = "";
      altGroup.clearLayers(); selGroup.clearLayers(); signalGroup.clearLayers();
      map.removeLayer(hoverMarker);
      return;
    }
    const minSig = Math.min(...state.routes.map((r) => r.signals.length));
    const minTime = Math.min(...state.routes.map((r) => movingSeconds(r) + signalSeconds(r)));
    const minUp = Math.min(...state.routes.map((r) => r.up));
    alts.innerHTML = state.routes.map((r, i) => {
      const t = movingSeconds(r) + signalSeconds(r);
      const tags = [];
      if (state.routes.length > 1) {
        if (Math.abs(t - minTime) < 1) tags.push("snabbast");
        if (r.signals.length === minSig) tags.push("färst ljus");
        if (Math.abs(r.up - minUp) < 1) tags.push("plattast");
      }
      return `<button class="alt${i === state.sel ? " active" : ""}" data-i="${i}">
        <span class="t">${fmtTime(t)}${tags.map((x) => `<span class="tag">${x}</span>`).join("")}</span>
        <span class="tl"><span class="tl-dot"></span>${r.signals.length}</span>
        <span class="d">${fmtKm(r.length)} · ↑ ${Math.round(r.up)} m · ↓ ${Math.round(r.down)} m</span>
      </button>`;
    }).join("");
    alts.querySelectorAll(".alt").forEach((b) => b.addEventListener("click", () => selectRoute(+b.dataset.i)));
    drawAlternatives();
    drawSelected();
    renderDetail();
  }

  function selectRoute(i) {
    state.sel = i;
    document.querySelectorAll(".alt").forEach((b) => b.classList.toggle("active", +b.dataset.i === i));
    drawAlternatives();
    drawSelected();
    renderDetail();
  }

  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  function gradeColour(g) {
    const a = Math.abs(g);
    if (g < 0 && a >= 3) return css("--g0"); // nedför: grönt
    return a < 3 ? css("--g0") : a < 6 ? css("--g1") : a < 10 ? css("--g2") : css("--g3");
  }

  function drawAlternatives() {
    altGroup.clearLayers();
    state.routes.forEach((r, i) => {
      if (i === state.sel) return;
      const casing = L.polyline(r.latlngs, { renderer: routeRenderer, color: css("--bg") || "#fff", weight: 8, opacity: 0.9 });
      const line = L.polyline(r.latlngs, { renderer: routeRenderer, color: "#8a94a6", weight: 5, opacity: 0.9 });
      const t = movingSeconds(r) + signalSeconds(r);
      line.bindTooltip(`Alternativ: ${fmtTime(t)} · ${fmtKm(r.length)} · ${r.signals.length} trafikljus`, { sticky: true, className: "line-tip" });
      [casing, line].forEach((l) => l.on("click", (e) => { L.DomEvent.stop(e); selectRoute(i); }));
      altGroup.addLayer(casing).addLayer(line);
    });
  }

  function drawSelected() {
    selGroup.clearLayers();
    signalGroup.clearLayers();
    const r = state.routes[state.sel];
    if (!r) return;
    selGroup.addLayer(L.polyline(r.latlngs, { renderer: routeRenderer, color: css("--bg") || "#fff", weight: 10, opacity: 1, interactive: false }));
    if (state.gradeColour) {
      // Dela upp i delsträckor med samma lutningsklass
      let start = 0, cls = gradeColour(r.grade[0]);
      for (let i = 1; i <= r.latlngs.length; i++) {
        const c = i < r.latlngs.length ? gradeColour(r.grade[i]) : null;
        if (c !== cls) {
          selGroup.addLayer(L.polyline(r.latlngs.slice(start, i + (i < r.latlngs.length ? 1 : 0)), {
            renderer: routeRenderer, color: cls, weight: 6, opacity: 1, interactive: false, lineCap: "round",
          }));
          start = i; cls = c;
        }
      }
    } else {
      selGroup.addLayer(L.polyline(r.latlngs, { renderer: routeRenderer, color: css("--route"), weight: 6, opacity: 1, interactive: false }));
    }
    // Osynlig, bred linje att greppa när man drar i rutten
    const hit = L.polyline(r.latlngs, { renderer: routeRenderer, color: "#000", weight: 18, opacity: 0, className: "route-hit" });
    selGroup.addLayer(hit);
    attachRouteDrag(hit, r);
    r.signals.forEach((s, k) => {
      const m = L.marker([s.lat, s.lon], {
        pane: "routeTop",
        icon: L.divIcon({ className: "", html: `<div class="tl-icon ${s.kind === "crossing" ? "cross" : ""}"><i></i><i></i><i></i></div>`, iconSize: [12, 22], iconAnchor: [6, 11] }),
      });
      m.bindTooltip(`${k + 1}. ${signalLabel(s)} · ${fmtKm(s.d)}`, { direction: "top", offset: [0, -10], className: "line-tip" });
      m.on("click", L.DomEvent.stop);
      signalGroup.addLayer(m);
    });
  }

  function signalLabel(s) {
    if (s.kind === "intersection") return s.tram ? "Korsning med trafikljus (spårvagn)" : "Korsning med trafikljus";
    return s.tram ? "Signalreglerad spårövergång" : "Övergångsställe med trafikljus";
  }

  function renderDetail() {
    const r = state.routes[state.sel];
    if (!r) return;
    const move = movingSeconds(r), wait = signalSeconds(r);
    const act = ACTIVITIES[state.activity];
    const nInter = r.signals.filter((s) => s.kind === "intersection").length;
    $("#stats").innerHTML = `
      <div class="stat"><b>${fmtKm(r.length)}</b><span>Distans</span></div>
      <div class="stat"><b>${fmtTime(move + wait)}</b><span>varav ~${fmtTime(wait)} rödljus</span></div>
      <div class="stat"><b>${r.signals.length}</b><span>trafikljus</span></div>
      <div class="stat"><b>↑ ${Math.round(r.up)} m</b><span>stigning</span></div>
      <div class="stat"><b>↓ ${Math.round(r.down)} m</b><span>fall</span></div>
      <div class="stat"><b>${fmtPct(r.maxGrade)}</b><span>brantast</span></div>`;
    const sig = $("#signals");
    if (!r.signals.length) {
      sig.innerHTML = `<h3>Inga trafikljus på den här rutten 🎉</h3>`;
    } else {
      sig.innerHTML = `<h3>${r.signals.length} trafikljus <span style="font-weight:400;color:var(--muted)">(${nInter} korsningar, ${r.signals.length - nInter} övergångsställen · antagen väntan ${act.signalWait} s/st)</span></h3>
        <ol>${r.signals.map((s, k) => `<li data-k="${k}"><span class="tl-dot"></span>${esc(signalLabel(s))}<span class="km">${fmtKm(s.d)}</span></li>`).join("")}</ol>`;
      sig.querySelectorAll("li").forEach((li) => {
        const s = r.signals[+li.dataset.k];
        li.addEventListener("click", () => map.flyTo([s.lat, s.lon], 17, { duration: 0.5 }));
        li.addEventListener("mouseenter", () => showHover(s.i));
        li.addEventListener("mouseleave", hideHover);
      });
    }
    if (r.unpavedShare > 0.05) {
      sig.insertAdjacentHTML("afterbegin", `<p class="hint">Cirka ${Math.round(r.unpavedShare * 100)} % av sträckan är grus eller annat obelagt underlag.</p>`);
    }
    drawChart(r);
  }

  // ---------- Elevation chart ----------
  let chartHover = null;
  function drawChart(r) {
    const el = $("#chart");
    const W = el.clientWidth || 320, H = el.clientHeight || 150;
    const pad = { l: 34, r: 6, t: 18, b: 18 };
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const total = r.length;
    let lo = Infinity, hi = -Infinity;
    for (const e of r.ele) { lo = Math.min(lo, e); hi = Math.max(hi, e); }
    // Minst 30 m i y-led så att platta rutter inte ser dramatiska ut
    const span = Math.max(30, hi - lo);
    const yMin = Math.floor((lo - (span - (hi - lo)) / 2 - 2) / 5) * 5;
    const yMax = yMin + Math.ceil((span + 4) / 5) * 5;
    const x = (d) => pad.l + (d / total) * iw;
    const y = (e) => pad.t + ih - ((e - yMin) / (yMax - yMin)) * ih;

    // Glesa ut punkter till ungefär en per pixel
    const pts = [];
    let lastX = -1;
    for (let i = 0; i < r.ele.length; i++) {
      const px = x(r.cum[i]);
      if (px - lastX >= 1 || i === r.ele.length - 1) { pts.push([px, y(r.ele[i]), i]); lastX = px; }
    }
    const line = pts.map(([px, py], k) => `${k ? "L" : "M"}${px.toFixed(1)},${py.toFixed(1)}`).join("");
    const area = `${line}L${x(total).toFixed(1)},${pad.t + ih}L${pad.l},${pad.t + ih}Z`;

    // Gradient längs x efter lutning
    let stops = "";
    if (state.gradeColour) {
      let prev = null;
      for (const [px, , i] of pts) {
        const c = gradeColour(r.grade[i]);
        const off = ((px - pad.l) / iw) * 100;
        if (c !== prev) {
          if (prev) stops += `<stop offset="${off.toFixed(2)}%" stop-color="${prev}"/>`;
          stops += `<stop offset="${off.toFixed(2)}%" stop-color="${c}"/>`;
          prev = c;
        }
      }
      stops += `<stop offset="100%" stop-color="${prev}"/>`;
    } else {
      const c = css("--route");
      stops = `<stop offset="0" stop-color="${c}"/><stop offset="1" stop-color="${c}"/>`;
    }

    // Axlar
    const yTicks = [];
    const step = niceStep((yMax - yMin) / 3);
    for (let v = Math.ceil(yMin / step) * step; v <= yMax; v += step) yTicks.push(v);
    const xStep = niceStep(total / 1000 / 4) * 1000;
    const xTicks = [];
    for (let v = 0; v <= total + 1; v += xStep) xTicks.push(v);

    const sigMarks = r.signals.map((s) => `<circle cx="${x(s.d).toFixed(1)}" cy="${pad.t + ih + 0.5}" r="3.2" fill="#e3342f" style="stroke:var(--bg-2)" stroke-width="1.5"/>`).join("");

    el.innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Höjdprofil">
        <defs>
          <linearGradient id="gfill" x1="${pad.l}" x2="${pad.l + iw}" y1="0" y2="0" gradientUnits="userSpaceOnUse">${stops}</linearGradient>
        </defs>
        ${yTicks.map((v) => `<line class="grid" x1="${pad.l}" x2="${pad.l + iw}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${pad.l - 5}" y="${y(v) + 3}" text-anchor="end">${v} m</text>`).join("")}
        ${xTicks.map((v) => `<text class="axis" x="${x(v)}" y="${H - 3}" text-anchor="${v === 0 ? "start" : "middle"}">${v === 0 ? "0" : (v / 1000).toLocaleString("sv-SE")} ${v === 0 ? "" : "km"}</text>`).join("")}
        <path d="${area}" fill="url(#gfill)" fill-opacity="0.35"/>
        <path d="${line}" fill="none" stroke="url(#gfill)" stroke-width="2.2" stroke-linejoin="round"/>
        ${sigMarks}
        <line class="cursor" id="chart-cursor" x1="0" x2="0" y1="${pad.t}" y2="${pad.t + ih}" visibility="hidden"/>
        <circle id="chart-dot" r="4" style="fill:var(--bg);stroke:var(--fg)" stroke-width="2" visibility="hidden"/>
      </svg>
      <div class="chart-tip" hidden></div>`;

    chartHover = { r, x, y, pad, iw, ih, W };
    const svg = el.querySelector("svg");
    const onMove = (ev) => {
      const rect = svg.getBoundingClientRect();
      const cx = ((ev.clientX - rect.left) / rect.width) * W;
      const d = Math.max(0, Math.min(total, ((cx - pad.l) / iw) * total));
      showHover(indexAtDist(r, d));
    };
    svg.addEventListener("pointermove", onMove);
    svg.addEventListener("pointerdown", onMove);
    svg.addEventListener("pointerleave", hideHover);
  }

  function niceStep(raw) {
    const p = Math.pow(10, Math.floor(Math.log10(raw || 1)));
    const f = raw / p;
    return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p;
  }

  function indexAtDist(r, d) {
    let lo = 0, hi = r.cum.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (r.cum[m] < d) lo = m; else hi = m; }
    return d - r.cum[lo] < r.cum[hi] - d ? lo : hi;
  }

  function showHover(i) {
    const h = chartHover;
    if (!h) return;
    const r = h.r;
    const px = h.x(r.cum[i]), py = h.y(r.ele[i]);
    const cur = $("#chart-cursor"), dot = $("#chart-dot"), tip = document.querySelector(".chart-tip");
    if (!cur) return;
    cur.setAttribute("x1", px); cur.setAttribute("x2", px); cur.setAttribute("visibility", "visible");
    dot.setAttribute("cx", px); dot.setAttribute("cy", py); dot.setAttribute("visibility", "visible");
    tip.hidden = false;
    tip.textContent = `${fmtKm(r.cum[i])} · ${Math.round(r.ele[i])} m ö.h. · ${fmtPct(r.grade[i])}`;
    const svgW = $("#chart").clientWidth;
    const left = (px / h.W) * svgW;
    tip.style.left = Math.max(70, Math.min(svgW - 70, left)) + "px";
    hoverMarker.setLatLng(r.latlngs[i]);
    if (!map.hasLayer(hoverMarker)) hoverMarker.addTo(map);
  }
  function hideHover() {
    $("#chart-cursor")?.setAttribute("visibility", "hidden");
    $("#chart-dot")?.setAttribute("visibility", "hidden");
    const tip = document.querySelector(".chart-tip");
    if (tip) tip.hidden = true;
    map.removeLayer(hoverMarker);
  }

  // Hovra över rutten i kartan → markera i höjdgrafen
  let movePending = false, moveEvt = null;
  map.on("mousemove", (e) => {
    if (!state.active || !state.routes.length || dragging) return;
    moveEvt = e;
    if (movePending) return;
    movePending = true;
    requestAnimationFrame(() => { movePending = false; hoverRouteAt(moveEvt.latlng); });
  });
  function hoverRouteAt(latlng) {
    const r = state.routes[state.sel];
    if (!r) return;
    const p = map.latLngToContainerPoint(latlng);
    let best = -1, bd = 12 * 12;
    for (let i = 0; i < r.latlngs.length; i += 1) {
      const q = map.latLngToContainerPoint(r.latlngs[i]);
      const d = (q.x - p.x) ** 2 + (q.y - p.y) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    if (best >= 0) showHover(best); else if (chartHover) hideHover();
  }

  window.addEventListener("resize", () => { if (state.routes.length && !$("#route-detail").hidden) drawChart(state.routes[state.sel]); });

  // ---------- URL-hash: #rutt=lat,lng;lat,lng;…&typ=bike&profil=trekking ----------
  function writeHash() {
    if (!state.active) return;
    const pts = filled().map((w) => `${w.ll.lat.toFixed(5)},${w.ll.lng.toFixed(5)}`);
    const parts = [`rutt=${pts.join(";")}`, `typ=${state.activity}`, `profil=${state.profile}`];
    history.replaceState(null, "", "#" + parts.join("&"));
  }
  function readHash() {
    const h = location.hash.slice(1);
    if (!/(^|&)rutt=/.test(h)) return false;
    const q = new URLSearchParams(h);
    if (ACTIVITIES[q.get("typ")]) state.activity = q.get("typ");
    if (q.get("profil")) state.profile = q.get("profil");
    renderOptions();
    const pts = (q.get("rutt") || "").split(";").map((s) => s.split(",").map(Number))
      .filter((p) => p.length === 2 && !p.some(isNaN)).slice(0, MAX_WPS);
    setTab("route");
    setWaypoints(pts);
    route();
    return true;
  }

  // ---------- Favoriter (delas av alla, lagras i GitHub-repot) ----------
  // Läsning: data/favorites.json på main via GitHub-API (färskast), annars sidans egen kopia.
  // Ändring: ett förifyllt GitHub-ärende; en GitHub Action validerar och committar.
  const REPO = (() => {
    const m = /^([^.]+)\.github\.io$/.exec(location.hostname);
    const seg = location.pathname.split("/").filter(Boolean)[0];
    return m && seg ? `${m[1]}/${seg}` : "timsolig/gbg";
  })();
  const favState = { list: [], loading: false, error: null, poll: null };

  async function loadFavorites() {
    favState.loading = true;
    renderFavorites();
    const sources = [
      { url: `https://api.github.com/repos/${REPO}/contents/data/favorites.json?ref=main`, headers: { Accept: "application/vnd.github.raw+json" } },
      { url: `data/favorites.json?t=${Date.now()}`, headers: {} },
    ];
    favState.error = null;
    for (const s of sources) {
      try {
        const r = await fetch(s.url, { headers: s.headers, cache: "no-store" });
        if (!r.ok) throw new Error(r.status);
        const j = await r.json();
        favState.list = Array.isArray(j.favorites) ? j.favorites : [];
        favState.loading = false;
        renderFavorites();
        return;
      } catch (e) { favState.error = e; }
    }
    favState.loading = false;
    renderFavorites();
  }

  function renderFavorites() {
    const el = $("#fav-list");
    $("#fav-save").disabled = !state.routes.length;
    if (favState.loading && !favState.list.length) { el.innerHTML = `<p class="hint">Laddar favoriter…</p>`; return; }
    if (!favState.list.length) {
      el.innerHTML = `<p class="hint">${favState.error ? "Kunde inte ladda favoriterna." : "Inga favoriter ännu. Planera en rutt och klicka ☆ Spara."}</p>`;
      return;
    }
    const sorted = [...favState.list].sort((a, b) => a.name.localeCompare(b.name, "sv"));
    el.innerHTML = sorted.map((f) => {
      const s = f.stats || {};
      const meta = [
        f.activity === "run" ? "🏃" : "🚲",
        s.dist ? fmtKm(s.dist) : null,
        s.signals != null ? `${s.signals} ljus` : null,
        s.up != null ? `↑ ${Math.round(s.up)} m` : null,
        `${f.points.length - 2 > 0 ? f.points.length - 2 + " stopp · " : ""}av ${esc(f.updated_by || f.created_by || "?")}`,
      ].filter(Boolean).join(" · ");
      return `<div class="fav${state.loadedFav === f.id ? " active" : ""}" data-id="${esc(f.id)}">
        <button class="fav-main" data-act="load" title="Visa rutten">
          <b>${esc(f.name)}</b><span class="meta">${meta}</span>
          ${f.note ? `<span class="note">${esc(f.note)}</span>` : ""}
        </button>
        <div class="fav-actions">
          <button class="icon-btn small" data-act="edit" title="Byt namn / anteckning" aria-label="Redigera">✎</button>
          <button class="icon-btn small" data-act="replace" title="Ersätt med rutten som visas nu" aria-label="Ersätt rutt" ${state.routes.length ? "" : "disabled"}>⟳</button>
          <button class="icon-btn small" data-act="delete" title="Ta bort" aria-label="Ta bort">🗑</button>
        </div>
      </div>`;
    }).join("");
    el.querySelectorAll(".fav").forEach((row) => {
      const f = favState.list.find((x) => x.id === row.dataset.id);
      row.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", () => favAction(b.dataset.act, f)));
    });
  }

  function currentFavorite(base = {}) {
    const r = state.routes[state.sel];
    return {
      name: base.name || "",
      note: base.note || "",
      activity: state.activity,
      profile: state.profile,
      points: filled().map((w) => [+w.ll.lat.toFixed(6), +w.ll.lng.toFixed(6)]),
      stats: r ? {
        dist: Math.round(r.length), up: Math.round(r.up), down: Math.round(r.down),
        signals: r.signals.length, time: Math.round(movingSeconds(r) + signalSeconds(r)),
      } : {},
    };
  }

  function openIssue(title, payload) {
    const body = [
      "<!-- Skapat från kartsidan. Klicka på \"Submit new issue\" så sparas ändringen automatiskt och ärendet stängs. Ändra inte JSON-blocket. -->",
      "Ändring av en favoritrutt från kartsidan. Klicka **Submit new issue** för att spara.",
      "",
      "```json",
      JSON.stringify(payload),
      "```",
    ].join("\n");
    const url = `https://github.com/${REPO}/issues/new?title=${encodeURIComponent("[favorit] " + title)}&body=${encodeURIComponent(body)}`;
    window.open(url, "_blank", "noopener");
    window.gbg.toast("Ett GitHub-ärende öppnades i en ny flik. Skicka det (Submit new issue) – ändringen syns här inom ungefär en minut.", 9000);
    // Kolla efter ändringen en stund framöver
    clearInterval(favState.poll);
    let n = 0;
    favState.poll = setInterval(() => { loadFavorites(); if (++n >= 12) clearInterval(favState.poll); }, 20000);
  }

  function favAction(act, f) {
    if (act === "load") {
      state.activity = f.activity;
      state.profile = f.profile;
      state.loadedFav = f.id;
      renderOptions();
      setWaypoints(f.points);
      route();
      renderFavorites();
    } else if (act === "edit") {
      favForm({ title: "Redigera favorit", name: f.name, note: f.note, submit: "Spara ändring" }, (v) =>
        openIssue(`Ändra: ${v.name}`, { op: "update", id: f.id, favorite: { ...f, name: v.name, note: v.note } }));
    } else if (act === "replace") {
      if (!confirm(`Ersätt rutten i "${f.name}" med rutten som visas nu?`)) return;
      openIssue(`Uppdatera rutt: ${f.name}`, { op: "update", id: f.id, favorite: currentFavorite(f) });
    } else if (act === "delete") {
      if (!confirm(`Ta bort favoriten "${f.name}" för alla?`)) return;
      openIssue(`Ta bort: ${f.name}`, { op: "delete", id: f.id });
    }
  }

  function favForm(opts, onSubmit) {
    window.gbg.modal({
      title: opts.title,
      html: `<form class="form" id="fav-form">
          <label>Namn<input name="name" required maxlength="80" value="${esc(opts.name || "")}" placeholder="t.ex. Hem → jobbet via Slottsskogen"></label>
          <label>Anteckning (valfri)<textarea name="note" maxlength="500" rows="3" placeholder="t.ex. Lugnast på morgonen">${esc(opts.note || "")}</textarea></label>
          <p class="hint">Favoriter är gemensamma för alla. Att spara kräver ett (gratis) GitHub-konto: ett förifyllt ärende öppnas, och när du skickar det sparas ändringen automatiskt.</p>
          <div class="form-actions"><button type="button" class="btn ghost" data-close>Avbryt</button><button class="btn primary">${esc(opts.submit)}</button></div>
        </form>`,
      onOpen(root, close) {
        const form = root.querySelector("#fav-form");
        form.name.focus();
        form.addEventListener("submit", (e) => {
          e.preventDefault();
          const name = form.name.value.trim();
          if (!name) return;
          close();
          onSubmit({ name, note: form.note.value.trim() });
        });
      },
    });
  }

  $("#fav-save").addEventListener("click", () => {
    if (!state.routes.length) return;
    favForm({ title: "Spara som favorit", submit: "Spara" }, (v) =>
      openIssue(`Spara: ${v.name}`, { op: "add", favorite: currentFavorite(v) }));
  });
  $("#fav-refresh").addEventListener("click", loadFavorites);

  window.gbg.route = {
    getStart: () => (state.wps[0].ll ? { latlng: state.wps[0].ll, label: state.wps[0].label } : null),
  };

  renderOptions();
  renderWaypoints();
  if (!readHash()) renderRoutes();
  loadFavorites();
})();
