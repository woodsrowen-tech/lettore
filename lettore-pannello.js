/* Lettore di pacchetti cifrati: guardia e pannello nascosto nella pagina del catalogo (catalogo/sfoglia.html).
   Li aggiunge il service worker in fondo alla pagina, insieme a lettore-comune.js: funzionano con qualunque sfoglia.html.
   - Guardia: ogni 30 s guarda lo stato del lettore (IndexedDB).
     · Se da 2 minuti e mezzo nessuno ha finito un controllo del gist, o l'ultimo è andato male, lo fa lei, da questa
       pagina. Sull'iPad (Safari, app della Home) il service worker non portava i pacchetti nuovi (17/12); dalla pagina sì.
     · Se un pacchetto è pronto da 3 minuti e nessun controllo della pagina l'ha messo in uso, lo mette in uso lei e
       ricarica, ma solo con 30 s senza tocchi, scheda chiusa e ricerca non attiva.
   - Pannello: tenere premuto il marchio (`.marchio`, in alto a sinistra) per 3 secondi. Mostra versione in uso, versione sul gist,
     ultimo controllo e com'è andato. «Aggiorna ora» prende il codice nuovo del lettore, controlla subito il gist,
     mette in uso e ricarica. Si chiude da solo dopo 2 minuti senza tocchi. Niente chiave e niente indirizzi a schermo.
   Prove sul PC: window.lettorePannello.apri() / .chiudi() / .giro(); ?ritmo=secondi del lettore accorcia anche la guardia. */
'use strict';
(function () {
const L = window.Lettore;
// L.CODICE c'è solo nel lettore-comune.js nuovo: con quello vecchio (copie di GitHub Pages ancora vecchie per qualche
// minuto dopo una pubblicazione) L.base() qui sarebbe sbagliata, e la guardia scriverebbe i file nel posto sbagliato
if (!L || !L.CODICE || window.lettorePannello) return;
const pausa = ms => new Promise(ok => setTimeout(ok, ms));
const ora = ms => (ms ? new Date(ms).toLocaleTimeString('it-IT', {hour: '2-digit', minute: '2-digit'}) : '—');
const quanto = ms => { const m = Math.round(ms / 60000); return m < 1 ? 'meno di un minuto' : m === 1 ? '1 minuto' : m < 120 ? m + ' minuti' : Math.round(m / 60) + ' ore'; };

/* ---------- tocchi: la guardia ricarica solo quando nessuno usa lo schermo ---------- */
let tocco = Date.now();
for (const ev of ['pointerdown', 'touchstart', 'keydown', 'input', 'wheel', 'scroll'])
  addEventListener(ev, () => { tocco = Date.now(); }, {passive: true, capture: true});

async function lucchettoOccupato() {   // null: il browser non lo dice
  try { return navigator.locks && navigator.locks.query ? (await navigator.locks.query()).held.some(l => l.name === 'lettore-catalogo') : null; }
  catch (e) { return null; }
}

async function ritmo() {   // come nel service worker: 90 s, sul PC accorciabile per le prove
  const s = await L.stato();
  return L.locale() && s.ritmo > 0 ? s.ritmo * 1000 : 90000;
}

/* ---------- codice nuovo del lettore: come in lettore.js ---------- */
async function codiceNuovo() {
  if (!navigator.serviceWorker) return;
  const reg = await navigator.serviceWorker.getRegistration(L.base()).catch(() => null);
  if (!reg) return;
  try { await Promise.race([reg.update(), pausa(6000)]); } catch (e) { return; }
  const w = reg.installing || reg.waiting;
  if (w) await Promise.race([pausa(8000), new Promise(ok => {
    const f = () => { if (w.state === 'activated' || w.state === 'redundant') ok(); };
    w.addEventListener('statechange', f); f();
  })]);
}

/* ---------- guardia ---------- */
let occupata = false;
async function giro() {
  if (occupata || document.hidden || aperto) return;
  occupata = true;
  try {
    const R = await ritmo(), adesso = Date.now();
    let s = await L.stato();
    const mio = s.chi === 'guardia nel catalogo', da = adesso - (s.quando || 0);
    // nessuno ha finito un controllo da un po', oppure l'ultimo è andato male (se l'ha fatto il service worker, subito)
    const fermo = da > R * 1.7 || (s.ok === false && (!mio || da > R * 0.67));
    // non si accoda a un controllo in corso; un lucchetto tenuto da più di 3 minuti si considera abbandonato
    const occ = await lucchettoOccupato();
    const libero = occ === null ? adesso - (s.controllo || 0) > R * 0.67 : !occ || adesso - (s.controllo || 0) > R * 2;
    if (fermo && libero) {
      await L.controlla('guardia nel catalogo', {aspetta: R * 2});
      s = await L.stato();
    }
    const vel = document.getElementById('velo'), att = document.activeElement;
    const quieto = Date.now() - tocco > 30000 && (!vel || vel.hidden) && !(att && /^(INPUT|TEXTAREA|SELECT)$/.test(att.tagName));
    if (s.pronta > s.versione && Date.now() - (s.prontaDa || s.quando || 0) > R * 2 && quieto && !aperto) {
      const n = await L.attivaPronta(true);
      if (n && n.versione !== s.versione && !aperto) { location.reload(); return; }
    }
  } catch (e) {
    console.warn('lettore: guardia', e);
  } finally { occupata = false; }
}
(async () => {
  await pausa(20000);   // la pagina prima si sistema
  giro();
  setInterval(giro, Math.max(5000, (await ritmo()) / 3));
})();

/* ---------- pannello ---------- */
let aperto = null, tChiudi = null, lavora = false;
const CSS = `
:host{all:initial}
.velo{position:fixed;inset:0;z-index:2147483000;background:rgba(10,14,18,.72);display:flex;align-items:center;justify-content:center;
 font:16px/1.4 -apple-system,BlinkMacSystemFont,"Helvetica Neue",Helvetica,Arial,sans-serif;color:#F6F3EC;-webkit-text-size-adjust:100%}
.carta{background:#182026;border:1px solid #2F3A42;border-radius:18px;
 width:min(560px,calc(100vw - 32px));max-height:calc(100vh - 48px);overflow:auto;padding:22px 24px 20px;box-sizing:border-box}
h2{margin:0 0 14px;font-size:21px;font-weight:650}
dl{margin:0;display:grid;grid-template-columns:auto 1fr;gap:7px 16px}
dt{color:#A9B3BA;white-space:nowrap}
dd{margin:0;font-weight:550;word-break:break-word}
.no{color:#FF9C8A}.si{color:#9EE0A8}.piano{color:#A9B3BA;font-weight:400}
.stato{min-height:1.4em;margin:16px 0 0;font-weight:600}
.tasti{display:flex;gap:12px;margin-top:16px}
button{font:inherit;font-weight:650;border:0;border-radius:12px;padding:14px 18px;cursor:pointer;-webkit-tap-highlight-color:transparent}
.primo{flex:1;background:#F6F3EC;color:#182026}
.primo[disabled]{opacity:.55}
.altro{background:#2F3A42;color:#F6F3EC}`;

function el(tag, cls, testo) { const x = document.createElement(tag); if (cls) x.className = cls; if (testo != null) x.textContent = testo; return x; }

function apri() {
  if (aperto) return;
  const host = el('div');
  host.id = 'lettore-pannello';
  const r = host.attachShadow({mode: 'open'});
  const st = el('style'); st.textContent = CSS;
  const velo = el('div', 'velo'), carta = el('div', 'carta');
  carta.setAttribute('role', 'dialog');
  carta.setAttribute('aria-label', 'Aggiornamenti del catalogo');
  const dl = el('dl'), stato = el('p', 'stato');
  stato.setAttribute('aria-live', 'polite');
  const bAgg = el('button', 'primo', 'Aggiorna ora'), bChiudi = el('button', 'altro', 'Chiudi');
  bAgg.type = bChiudi.type = 'button';
  const tasti = el('div', 'tasti'); tasti.append(bAgg, bChiudi);
  carta.append(el('h2', null, 'Aggiornamenti del catalogo'), dl, stato, tasti);
  velo.append(carta);
  r.append(st, velo);
  document.body.append(host);
  aperto = {host, dl, stato, bAgg, gist: null};
  velo.addEventListener('click', e => { if (e.target === velo) chiudi(); });
  bChiudi.addEventListener('click', chiudi);
  bAgg.addEventListener('click', aggiornaOra);
  r.addEventListener('pointerdown', rimanda, true);
  rimanda();
  disegna();
  leggiGist();
}
function chiudi() {
  if (!aperto || lavora) return;
  clearTimeout(tChiudi);
  aperto.host.remove();
  aperto = null;
}
function rimanda() { clearTimeout(tChiudi); tChiudi = setTimeout(() => (lavora ? rimanda() : chiudi()), 120000); }
function scrivi(testo, cls) { if (aperto) { aperto.stato.textContent = testo; aperto.stato.className = 'stato ' + (cls || ''); } }

async function leggiGist() {
  const p = aperto;
  try {
    // a schermo solo testi fissi: i messaggi del browser possono contenere l'indirizzo del gist
    const sorgente = await L.leggi('sorgente');
    if (!sorgente) { p.gist = {errore: 'manca l\'indirizzo dei pacchetti'}; return; }
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), 10000);
    let r;
    try {
      r = await fetch(sorgente + 'versione.txt?t=' + Date.now(), {cache: 'no-store', credentials: 'omit', mode: 'cors',
        referrerPolicy: 'no-referrer', signal: ac.signal});
    } catch (e) { p.gist = {errore: ac.signal.aborted ? 'nessuna risposta in 10 s' : 'non raggiungibile (rete?)'}; return; }
    finally { clearTimeout(t); }
    if (r.status !== 200) { p.gist = {errore: 'il server risponde ' + r.status}; return; }
    const m = /(?:^|\n)\s*versione\s*=\s*(\d{1,9})/.exec(await r.text().catch(() => ''));
    p.gist = m ? {v: +m[1]} : {errore: 'versione.txt non leggibile'};
  } catch (e) {
    p.gist = {errore: 'non raggiungibile'};
  } finally {
    if (aperto === p) disegna();
  }
}

async function disegna() {
  const p = aperto;
  if (!p) return;
  const s = await L.stato(), adesso = Date.now(), righe = [];
  const riga = (nome, testo, cls) => righe.push([nome, testo, cls]);
  riga('In uso', 'versione ' + (s.versione || '—') + (s.attivata ? ' · dalle ' + ora(s.attivata) : ''));
  const g = p.gist;
  if (!g) riga('Sul gist', 'controllo…', 'piano');
  else if (g.errore) riga('Sul gist', g.errore, 'no');
  else riga('Sul gist', 'versione ' + g.v + (g.v > s.versione ? ' (più nuova)' : ' (uguale)'), g.v > s.versione ? 'no' : 'si');
  riga('Pronta', s.pronta > s.versione ? 'versione ' + s.pronta + ', scaricata alle ' + ora(s.prontaDa || s.quando) : 'nessuna', 'piano');
  riga('Ultimo controllo', s.quando ? ora(s.quando) + ' (' + quanto(adesso - s.quando) + ' fa)' + (s.chi ? ' · ' + s.chi : '') : 'mai');
  riga('Esito', s.esito || '—', s.ok === false ? 'no' : s.ok ? 'si' : '');
  if (s.scarico && s.scarico.v && adesso - s.scarico.da > 180000)
    riga('Interrotto', 'pacchetto ' + s.scarico.v + ', iniziato alle ' + ora(s.scarico.da) + ' e mai finito', 'no');
  riga('Controlli pagina', s.giro ? 'ultimo visto alle ' + ora(s.giro) : 'mai visti dal service worker', s.giro ? '' : 'no');
  try { const x = window.sfoglia && window.sfoglia.stato(); if (x) riga('Prodotti', String(x.prodotti)); } catch (e) {}
  riga('Lettore', 'codice ' + L.CODICE + ' · service worker ' + (navigator.serviceWorker && navigator.serviceWorker.controller ? 'attivo' : 'assente'));
  // come la vede la pagina: con «con la barra» la pagina è uscita dall'app della Home (scope del manifest, 17/12)
  const app = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  riga('Schermo', app ? 'app a tutto schermo' : 'con la barra del browser', app ? 'si' : 'no');
  try {
    if (navigator.locks && navigator.locks.query) {
      const q = await navigator.locks.query(), occ = (q.held || []).some(l => l.name === 'lettore-catalogo');
      riga('Lucchetto', occ ? 'occupato (un controllo è in corso)' : 'libero', 'piano');
    }
  } catch (e) {}
  try {
    const e = await navigator.storage.estimate();
    riga('Spazio', Math.round(e.usage / 1048576) + ' MB usati su ' + (e.quota > 2 ** 30 ? (e.quota / 2 ** 30).toFixed(1).replace('.', ',') + ' GB' : Math.round(e.quota / 1048576) + ' MB'), 'piano');
  } catch (e) {}
  const ua = navigator.userAgent, os = /OS (\d+)_(\d+)/.exec(ua), sa = /Version\/([\d.]+)/.exec(ua);
  riga('Sistema', (os ? 'iPadOS ' + os[1] + '.' + os[2] : (/Mac OS X/.test(ua) ? 'iPadOS (o Mac)' : navigator.platform || '?')) + (sa ? ' · Safari ' + sa[1] : ''), 'piano');
  if (aperto !== p) return;
  p.dl.replaceChildren(...righe.flatMap(([n, t, c]) => [el('dt', null, n), el('dd', c || null, t)]));
}

async function aggiornaOra() {
  if (lavora || !aperto) return;
  lavora = true;
  aperto.bAgg.disabled = true;
  rimanda();
  try {
    scrivi('Prendo il codice nuovo del lettore…');
    await codiceNuovo();
    scrivi('Controllo il gist e scarico se serve…');
    const r = await L.controlla('a mano, dal pannello', {aspetta: 30000});
    if (aperto) { aperto.gist = r && r.v ? {v: r.v} : aperto.gist; await disegna(); }
    if (!r || !r.ok) { scrivi('Non riuscito: ' + ((r && r.esito) || 'nessuna risposta') + '. Riprova tra un minuto.', 'no'); return; }
    const s = await L.attivaPronta();
    if (!aperto) return;   // pannello chiuso nel frattempo: niente ricarica a sorpresa (ci pensa la guardia)
    scrivi('In uso la versione ' + s.versione + '. Ricarico il catalogo…', 'si');
    await pausa(900);
    location.reload();
  } catch (e) {
    scrivi('Errore: ' + ((e && e.message) || e), 'no');
  } finally {
    lavora = false;
    if (aperto) aperto.bAgg.disabled = false;
  }
}

/* ---------- tocco lungo sul marchio ---------- */
// senza questi, Safari può prendersi il tocco lungo (selezione, menu, trascinamento) e annullarlo dopo mezzo secondo
const stile = document.createElement('style');
stile.textContent = '.marchio,.marchio *{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;-webkit-user-drag:none}';
document.head.append(stile);
let tLungo = null, da = null;
const ferma = () => { clearTimeout(tLungo); tLungo = null; da = null; };
addEventListener('pointerdown', e => {
  ferma();
  if (aperto || !e.target || !e.target.closest || !e.target.closest('.marchio')) return;
  da = {x: e.clientX, y: e.clientY};
  tLungo = setTimeout(() => { ferma(); apri(); }, 3000);
}, true);
addEventListener('pointermove', e => { if (da && Math.hypot(e.clientX - da.x, e.clientY - da.y) > 15) ferma(); }, true);
for (const ev of ['pointerup', 'pointercancel']) addEventListener(ev, ferma, true);
addEventListener('keydown', e => { if (e.key === 'Escape') chiudi(); });

window.lettorePannello = {apri, chiudi, giro, aggiornaOra};
})();
