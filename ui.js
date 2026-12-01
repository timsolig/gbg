/* Bo i Göteborg – gemensamma UI-delar: modal, toast och hjälp */
(() => {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const HELP_KEY = "gbg-help-hidden";

  // ---------- Modal ----------
  let current = null;
  function modal({ title, html, onOpen, onClose, wide = false }) {
    close();
    const root = $("#modal-root");
    root.innerHTML = `
      <div class="modal-backdrop" data-close></div>
      <div class="modal${wide ? " wide" : ""}" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <header class="modal-head">
          <h2 id="modal-title"></h2>
          <button class="modal-x" data-close aria-label="Stäng">×</button>
        </header>
        <div class="modal-body">${html}</div>
      </div>`;
    root.querySelector("#modal-title").textContent = title;
    const prevFocus = document.activeElement;
    const doClose = () => {
      if (current !== doClose) return;
      current = null;
      root.innerHTML = "";
      document.removeEventListener("keydown", onKey);
      onClose?.();
      prevFocus?.focus?.();
    };
    const onKey = (e) => { if (e.key === "Escape") doClose(); };
    document.addEventListener("keydown", onKey);
    root.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", doClose));
    current = doClose;
    onOpen?.(root.querySelector(".modal"), doClose);
    if (!root.querySelector(".modal :focus")) root.querySelector(".modal-x").focus();
    return doClose;
  }
  function close() { current?.(); }

  // ---------- Toast ----------
  let toastTimer;
  function toast(msg, ms = 4000) {
    const el = $("#toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, ms);
  }

  // ---------- Hjälp ----------
  const HELP = `
    <p class="lead">En karta för att jämföra var i Göteborg det är bra att bo – med fokus på hur man tar sig fram och vad som finns nära.</p>

    <h3>🚋 Kollektivtrafik</h3>
    <ul>
      <li>Alla spårvagns-, buss-, båt- och tåglinjer ritas i sina egna färger.</li>
      <li><b>Hovra</b> över en sträcka för att se vilka linjer som går där, <b>klicka</b> för att markera en linje och se dess hållplatser.</li>
      <li>Skriv in en <b>adress</b> (eller klicka 📍 och peka i kartan) för att se de <b>närmaste hållplatserna med gångväg och gångtid</b>, och vilka linjer som går därifrån.</li>
      <li>Slå av och på trafikslag med knapparna och sök på linje eller hållplats.</li>
    </ul>

    <h3>🚲 Cykel- &amp; löprutt</h3>
    <ul>
      <li><b>Klicka i kartan</b> för start och mål – eller sök på en adress. Varje nytt klick lägger till ett nytt mål; <b>＋ Lägg till stopp</b> lägger in ett stopp före målet.</li>
      <li><b>Dra i rutten</b> för att få den att gå en annan väg, och dra i markörerna för att flytta dem.</li>
      <li>Du får upp till tre alternativ med tid, distans, stigning och <b>antal trafikljus</b>. Höjdprofilen är färgad efter lutning – hovra i den för att se var i kartan du är.</li>
      <li>Ange din egen fart eller ditt löptempo; tiden räknar med backar och en uppskattad väntan vid rödljus.</li>
      <li>Adressen i webbläsaren uppdateras med rutten, så du kan dela länken direkt.</li>
    </ul>

    <h3>🏡 Område</h3>
    <ul>
      <li>Sök en adress eller klicka i kartan för ett <b>vardagsbetyg</b> (kollektivtrafik, service, restauranger, grönska) och avstånd till närmaste förskola, skola, mataffär m.m.</li>
      <li><b>Restidskartan</b> visar hur långt du når på t.ex. 10, 20 och 30 minuter med cykel eller till fots – härifrån, eller varifrån man når hit.</li>
      <li>Delbetyget <b>Trygghet</b> bygger på Polisens lägesbild över utsatta och särskilt utsatta områden (områdesnivå). Lagret <b>🚨 Utsatta områden</b> i lagerväljaren visar gränserna.</li>
      <li>Den plats du väljer följer med mellan flikarna.</li>
    </ul>

    <h3>🏪 Service</h3>
    <ul>
      <li>Knappen <b>Service</b> i kartans övre högra hörn visar mataffärer, restauranger, förskolor, skolor, vård, apotek, träning, lekplatser och mer. Klicka på en punkt för namn, adress och öppettider.</li>
    </ul>

    <h3>🗺️ Karta och data</h3>
    <ul>
      <li>Byt bakgrundskarta med lagerknappen uppe till höger – <i>CyclOSM</i> visar cykelbanor och underlag. Där finns också lagret <b>⛰️ Backighet</b> som färgar backar efter lutning.</li>
      <li>Data från <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> (uppdateras varje vecka), rutter och höjddata från <a href="https://brouter.de" target="_blank" rel="noopener">BRouter</a>. Trafikljus och höjder kan ibland vara fel eller saknas.</li>
    </ul>

    <div class="help-foot">
      <label class="toggle"><input type="checkbox" id="help-hide"> Visa inte igen</label>
      <button class="btn primary" data-close>Kom igång</button>
    </div>`;

  function readHidden() { try { return localStorage.getItem(HELP_KEY) === "1"; } catch { return false; } }
  function writeHidden(v) { try { v ? localStorage.setItem(HELP_KEY, "1") : localStorage.removeItem(HELP_KEY); } catch { /* ignore */ } }

  function showHelp() {
    modal({
      title: "Välkommen till Bo i Göteborg",
      html: HELP,
      wide: true,
      onOpen(root) {
        const cb = root.querySelector("#help-hide");
        cb.checked = readHidden();
        cb.addEventListener("change", () => writeHidden(cb.checked));
        root.querySelector(".help-foot .btn").focus();
      },
    });
  }
  $("#help-btn").addEventListener("click", showHelp);

  Object.assign(window.gbg, { modal, closeModal: close, toast, showHelp });

  if (!readHidden()) showHelp();
})();
