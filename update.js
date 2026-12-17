/* update.js (da cm-update.js dei Cantina Manager) — avviso "nuova versione disponibile".
   Identico per tutti i locali, nessuna config. Mostra un banner con "Ricarica"
   quando il CONTENUTO di index.html o degli script locali (manager.js…) è diverso
   da quello caricato. Mai reload automatico (non si perde lavoro non salvato).

   Perché non basta l'ETag: GitHub Pages usa ETag W/"<mtime>-<size>" e il mtime
   differisce di 1-2 s tra i server del CDN a parità di contenuto, quindi l'ETag
   "oscilla" e generava falsi avvisi. Ora:
   - ETag già visto con contenuto identico        → nessun download;
   - dimensione (parte <size> dell'ETag) diversa  → cambiato, nessun download;
   - stessa dimensione ma ETag nuovo              → scarica e confronta l'hash SHA-256,
                                                     se identico memorizza l'ETag come buono. */
(function () {
  "use strict";
  if (window.__cmUpdate) return;
  window.__cmUpdate = true;

  var INTERVAL = 60 * 1000;
  var files = [{ head: location.pathname, src: location.pathname + location.search }];
  Array.prototype.forEach.call(document.querySelectorAll("script[src], link[rel=stylesheet][href]"), function (s) {
    var u = new URL(s.getAttribute("src") || s.getAttribute("href"), location.href);
    if (u.origin === location.origin && !/update\.js$/.test(u.pathname))
      files.push({ head: u.pathname, src: u.pathname + u.search });
  });

  var ready = false, shown = false, busy = false;

  function etagSize(e) {
    var m = /-([0-9a-f]+)"?$/i.exec(e || "");
    return m ? m[1] : null;
  }

  function digest(text) {
    if (!(window.crypto && crypto.subtle && window.TextEncoder)) return Promise.resolve(text);
    return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)).then(function (b) {
      return Array.prototype.map.call(new Uint8Array(b), function (x) {
        return ("0" + x.toString(16)).slice(-2);
      }).join("");
    });
  }

  function getHash(url, mode) {
    return fetch(url, { cache: mode }).then(function (r) {
      if (!r.ok) throw 0;
      var tag = r.headers.get("etag") || "";
      return r.text().then(digest).then(function (h) { return { tag: tag, hash: h }; });
    });
  }

  // Riferimento = la copia effettivamente caricata (cache HTTP del browser, di norma senza rete).
  function init() {
    return Promise.all(files.map(function (f) {
      return getHash(f.src, "force-cache").then(function (x) {
        f.hash = x.hash;
        f.size = etagSize(x.tag);
        f.ok = {};
        if (x.tag) f.ok[x.tag] = 1;
      });
    })).then(function () { ready = true; });
  }

  // Risolve true se il file sul server è diverso da quello caricato.
  function changed(f) {
    return fetch(f.head, { method: "HEAD", cache: "no-store" }).then(function (r) {
      if (!r.ok) throw 0;
      var tag = r.headers.get("etag") || "";
      if (tag && f.ok[tag]) return false;
      var sz = etagSize(tag);
      if (sz && f.size && sz !== f.size) return true;
      return getHash(f.head, "no-store").then(function (x) {
        if (x.hash !== f.hash) return true;
        if (tag) f.ok[tag] = 1;
        if (x.tag) f.ok[x.tag] = 1;
        return false;
      });
    });
  }

  function check() {
    if (busy || shown || document.hidden || navigator.onLine === false) return;
    busy = true;
    (ready ? Promise.resolve() : init()).then(function () {
      return Promise.all(files.map(changed));
    }).then(function (res) {
      if (res.indexOf(true) >= 0) show();
    }).catch(function () {}).then(function () { busy = false; });
  }

  function reload(btn) {
    btn.disabled = true;
    btn.textContent = "Aggiorno…";
    // Rinfresca la cache HTTP (max-age 600 di GitHub Pages) prima del reload.
    var seen = {}, list = [];
    files.forEach(function (f) {
      [f.head, f.src].forEach(function (u) { if (!seen[u]) { seen[u] = 1; list.push(u); } });
    });
    Promise.all(list.map(function (u) { return fetch(u, { cache: "reload" }).catch(function () {}); }))
      .then(function () { location.reload(); });
  }

  function show() {
    shown = true;
    var st = document.createElement("style");
    st.textContent =
      "#cm-upd{position:fixed;left:50%;bottom:calc(16px + env(safe-area-inset-bottom));transform:translateX(-50%);" +
      "z-index:2147483000;display:flex;align-items:center;gap:12px;max-width:calc(100vw - 32px);box-sizing:border-box;" +
      "padding:10px 10px 10px 16px;border-radius:12px;background:#1c1c1e;color:#fff;font:500 14px/1.35 system-ui,-apple-system,sans-serif;" +
      "box-shadow:0 8px 28px rgba(0,0,0,.28)}" +
      "#cm-upd b{font-weight:600}" +
      "@media (max-width:899px){#cm-upd{bottom:calc(76px + env(safe-area-inset-bottom))}}" +
      "#cm-upd button{flex:none;border:0;border-radius:8px;padding:8px 14px;font:600 14px system-ui,-apple-system,sans-serif;cursor:pointer}" +
      "#cm-upd .go{background:#fff;color:#1c1c1e}#cm-upd .x{background:transparent;color:#aaa;padding:8px;display:inline-flex}";
    var el = document.createElement("div");
    el.id = "cm-upd";
    el.setAttribute("role", "status");
    el.innerHTML = "<span><b>Nuova versione disponibile.</b> Salva quello che stai facendo e ricarica.</span>" +
      "<button class='go' type='button'>Ricarica</button><button class='x' type='button' aria-label='Più tardi'><svg width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='1.7' stroke-linecap='round' aria-hidden='true'><path d='M6 6l12 12M18 6 6 18'/></svg></button>";
    el.querySelector(".go").onclick = function () { reload(this); };
    // "Più tardi": nasconde e ripropone tra 10 minuti.
    el.querySelector(".x").onclick = function () {
      el.remove();
      setTimeout(function () { document.body.appendChild(el); }, 10 * 60 * 1000);
    };
    document.head.appendChild(st);
    document.body.appendChild(el);
  }

  check();
  setInterval(check, INTERVAL);
  document.addEventListener("visibilitychange", check);
  window.addEventListener("pageshow", check);
  window.addEventListener("focus", check);
  window.addEventListener("online", check);
})();
