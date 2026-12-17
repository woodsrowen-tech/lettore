/* Lettore di pacchetti cifrati: parte comune alla pagina (lettore.js) e al service worker (lettore-sw.js).
   Questo sito contiene solo codice. Chiave e indirizzo dei pacchetti arrivano una volta sola con il link del QR,
   nella parte dopo «#» (che non va mai ai server), e restano nel dispositivo (IndexedDB).
   - versione.txt (accanto ai pacchetti): «versione=N», «file=pacchetto-N.txt», «sha256=…» del file.
   - Pacchetto: testo base64 di «VNG1» + 12 byte IV + AES-256-GCM (controllo da 16 byte), AAD «vetrina-negozio:<N>»;
     dentro c'è uno zip.
   - Dallo zip si tengono SOLO i file del catalogo (TENERE qui sotto). Il resto non viene nemmeno decompresso, e lo zip
     aperto si lascia andare subito.
   - Ogni versione sta in un cassetto di Cache Storage («lettore-catalogo-v<N>»): il service worker serve i file da lì
     sotto «catalogo/». Un pacchetto nuovo si prepara in un cassetto a parte («pronta») e diventa quello in uso
     («versione») a un controllo della pagina (lettore-sw.js, funzione giro), quando si apre l'app, oppure, se il
     service worker non ci riesce (Safari, 17/12), dalla guardia nella pagina del catalogo (lettore-pannello.js).
   - Ogni controllo lascia nello stato (IndexedDB) chi l'ha fatto, quando e com'è andato: lo mostra il pannello
     nascosto del catalogo (tocco lungo sul marchio in alto). */
'use strict';
(function (G) {
const L = G.Lettore = {};
L.CODICE = '17/12 c';                  // versione di questo codice, si vede nel pannello

L.TENERE = /^(?:sfoglia\.html|sfoglia-icona\.png|catalogo\.json|immagini\.js|(?:foto|caratteri)\/[A-Za-z0-9][A-Za-z0-9._-]{0,120})$/;
L.SERVONO = ['sfoglia.html', 'catalogo.json'];
L.PAGINA = 'sfoglia.html';
L.PREFISSO = 'lettore-catalogo-v';
L.MAX_PACCHETTO = 40 * 1024 * 1024;   // scaricato
L.MAX_APERTO = 120 * 1024 * 1024;     // file tenuti, una volta aperti
const SEGNO = '__lettore__/completo';  // ultimo file scritto in un cassetto: c'è solo se il cassetto è intero
const TIPI = {html: 'text/html; charset=utf-8', json: 'application/json; charset=utf-8',
  js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', txt: 'text/plain; charset=utf-8',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  svg: 'image/svg+xml', woff2: 'font/woff2', woff: 'font/woff'};

L.locale = () => ['localhost', '127.0.0.1', '[::1]'].includes(G.location.hostname);
// la cartella del lettore: nel service worker è la sua portata; nelle pagine è dove sta questo file (anche quando lo
// carica la pagina del catalogo, che sta in «catalogo/»)
const QUI = G.document && G.document.currentScript && G.document.currentScript.src;
L.base = () => (G.registration ? G.registration.scope : new URL('./', QUI || G.location.href).href);
L.indirizzo = nome => L.base() + 'catalogo/' + nome;

/* ---------- IndexedDB: «chiave» (CryptoKey non estraibile), «sorgente» (indirizzo dei pacchetti), «stato» ---------- */
let dbp = null;
function apriDb() {
  if (!dbp) dbp = new Promise((ok, ko) => {
    const r = G.indexedDB.open('lettore-catalogo', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('cose');
    r.onsuccess = () => { const d = r.result; d.onversionchange = d.onclose = () => { try { d.close(); } catch (e) {} dbp = null; }; ok(d); };
    r.onerror = r.onblocked = () => { dbp = null; ko(r.error || new Error('IndexedDB bloccato')); };
  });
  return dbp;
}
async function idb(modo, fn, ancora = true) {
  try {
    const d = await apriDb();
    return await new Promise((ok, ko) => {
      const t = d.transaction('cose', modo);
      let esito;
      fn(t.objectStore('cose'), x => { esito = x; });
      t.oncomplete = () => ok(esito);
      t.onerror = t.onabort = () => ko(t.error || new Error('IndexedDB'));
    });
  } catch (e) {
    dbp = null;                       // Safari a volte chiude la connessione quando l'app va in pausa: si riapre una volta
    if (ancora) return idb(modo, fn, false);
    throw e;
  }
}
L.leggi = k => idb('readonly', (s, fine) => { const r = s.get(k); r.onsuccess = () => fine(r.result); });
L.scrivi = (k, v) => idb('readwrite', s => { s.put(v, k); });
const VUOTO = {versione: 0, pronta: 0, controllo: 0, esito: '', quando: 0};
// altri campi: ok (l'ultimo controllo è andato bene), chi (chi l'ha fatto), prontaDa, attivata, giro (ultimo controllo
// della pagina visto dal service worker), scarico (pacchetto che si sta scaricando e da quando), visti, pagina, ritmo
L.stato = async () => Object.assign({}, VUOTO, await L.leggi('stato'));
L.cambia = f => idb('readwrite', (s, fine) => {   // leggi-cambia-scrivi in una sola transazione
  const r = s.get('stato');
  r.onsuccess = () => { const x = Object.assign({}, VUOTO, r.result); f(x); s.put(x, 'stato'); fine(x); };
});

/* ---------- chiave e indirizzo dal link del QR: …/#k=<chiave base64url>&g=<utente>/<gist> ---------- */
function daBase64(s, perLink) {
  s = String(s);
  // la chiave del link è base64url, e URLSearchParams trasforma un «+» in spazio; il pacchetto è base64 normale
  if (perLink) s = s.replace(/ /g, '+').replace(/-/g, '+').replace(/_/g, '/');
  s = s.replace(/[\s=]+/g, '');
  while (s.length % 4) s += '=';
  const b = G.atob(s), u = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i);
  return u;
}
L.leggiLink = testo => {
  testo = String(testo || '').trim();
  const i = testo.indexOf('#');
  const p = new URLSearchParams(i >= 0 ? testo.slice(i + 1) : testo);
  return {k: p.get('k') || '', g: p.get('g') || '', u: p.get('u') || ''};
};
L.salvaAccesso = async ({k, g, u}) => {
  let grezza;
  try { grezza = daBase64(k, true); } catch (e) { grezza = new Uint8Array(0); }
  if (grezza.length !== 32) throw new Error('la chiave non è giusta');
  let sorgente;
  if (/^[A-Za-z0-9-]{1,39}\/[0-9a-f]{20,40}$/.test(g)) sorgente = 'https://gist.githubusercontent.com/' + g + '/raw/';
  else if (u && L.locale()) sorgente = new URL(u).href.replace(/\/?$/, '/');   // solo per le prove sul PC
  else throw new Error('manca l\'indirizzo dei pacchetti');
  // impronta di chiave e indirizzo: con un QR diverso il catalogo scaricato prima si butta (non si mescolano)
  const sb = new TextEncoder().encode(sorgente), tutto = new Uint8Array(grezza.length + sb.length);
  tutto.set(grezza); tutto.set(sb, grezza.length);
  const impronta = esa(await G.crypto.subtle.digest('SHA-256', tutto));
  tutto.fill(0);
  const chiave = await G.crypto.subtle.importKey('raw', grezza, {name: 'AES-GCM'}, false, ['decrypt']);
  grezza.fill(0);
  const prima = await L.leggi('impronta');
  try { await L.scrivi('chiave', chiave); }
  catch (e) { await L.scrivi('chiave', {grezza: k}); }      // IndexedDB che non tiene le CryptoKey (non dovrebbe succedere)
  await L.scrivi('sorgente', sorgente);
  if (prima !== impronta) {
    if (prima) await L.azzera();
    await L.scrivi('impronta', impronta);
  }
};
L.chiave = async () => {
  const c = await L.leggi('chiave');
  if (!c) return null;
  if (c.grezza) return G.crypto.subtle.importKey('raw', daBase64(c.grezza, true), {name: 'AES-GCM'}, false, ['decrypt']);
  return c;
};
L.haAccesso = async () => !!((await L.leggi('sorgente')) && (await L.leggi('chiave')));

/* ---------- lucchetto: un solo lavoro sui cassetti alla volta, fra pagina e service worker ----------
   libero: se è occupato non aspetta (→ null). aspetta: dopo tanti ms lo prende lo stesso (un service worker spento a
   metà lavoro potrebbe non averlo lasciato). */
let coda = Promise.resolve();
function conLucchetto(fn, {libero = false, aspetta = 0} = {}) {
  const nl = G.navigator && G.navigator.locks, NOME = 'lettore-catalogo';
  if (nl && libero) return nl.request(NOME, {ifAvailable: true}, l => (l ? fn() : null));
  if (nl && aspetta) {
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), aspetta);
    return nl.request(NOME, {signal: ac.signal}, () => { clearTimeout(t); return fn(); }).catch(e => {
      if (ac.signal.aborted && e && e.name === 'AbortError') return nl.request(NOME, {steal: true}, fn);
      throw e;
    });
  }
  if (nl) return nl.request(NOME, fn);
  const giro = coda.then(fn, fn);
  coda = giro.catch(() => {});
  return giro;
}

/* ---------- controllo: versione.txt → pacchetto → sha256 → decifra → zip → cassetto «pronta» ---------- */
class Errore extends Error {}
async function scarica(url, max, ms) {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), ms);
  try {
    let r;
    try { r = await G.fetch(url, {cache: 'no-store', credentials: 'omit', mode: 'cors', referrerPolicy: 'no-referrer', signal: ac.signal}); }
    catch (e) { throw new Errore('nessuna connessione a internet'); }
    if (r.status !== 200) throw new Errore('il server risponde ' + r.status);
    if (+r.headers.get('content-length') > max) throw new Errore('file troppo grande');
    let b;
    try { b = new Uint8Array(await r.arrayBuffer()); } catch (e) { throw new Errore('scaricamento interrotto'); }
    if (b.length > max) throw new Errore('file troppo grande');
    return b;
  } finally { clearTimeout(t); }
}
const esa = buf => Array.from(new Uint8Array(buf), x => x.toString(16).padStart(2, '0')).join('');

async function decifra(testo, v, chiave) {
  const b = daBase64(new TextDecoder().decode(testo));
  if (b.length < 32 || b[0] !== 86 || b[1] !== 78 || b[2] !== 71 || b[3] !== 49) throw new Error('formato');  // «VNG1»
  return G.crypto.subtle.decrypt({name: 'AES-GCM', iv: b.subarray(4, 16), tagLength: 128,   // subarray: niente copie
    additionalData: new TextEncoder().encode('vetrina-negozio:' + v)}, chiave, b.subarray(16));
}

/* Decomprime al massimo «max» byte (la lunghezza dichiarata): uno zip che dice meno di quanto contiene si ferma subito. */
async function sgonfia(pezzo, max) {
  const r = new Blob([pezzo]).stream().pipeThrough(new G.DecompressionStream('deflate-raw')).getReader();
  const pezzi = [];
  let n = 0;
  for (;;) {
    const {done, value} = await r.read();
    if (done) break;
    n += value.length;
    if (n > max) { r.cancel().catch(() => {}); throw new Error('più lungo del dichiarato'); }
    pezzi.push(value);
  }
  const u = new Uint8Array(n);
  let o = 0;
  for (const x of pezzi) { u.set(x, o); o += x.length; }
  return u;
}
/* Legge lo zip dall'indice centrale e apre solo le voci di TENERE: le altre restano compresse dentro lo zip, che si butta. */
async function estrai(z) {
  const dv = new DataView(z.buffer, z.byteOffset, z.byteLength);
  let fine = -1;
  for (let i = z.length - 22; i >= Math.max(0, z.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { fine = i; break; }
  if (fine < 0) throw new Error('zip senza indice');
  const voci = dv.getUint16(fine + 10, true), testo = new TextDecoder();
  const file = new Map();
  let p = dv.getUint32(fine + 16, true), totale = 0;
  for (let k = 0; k < voci; k++) {
    if (p + 46 > z.length || dv.getUint32(p, true) !== 0x02014b50) throw new Error('indice dello zip rovinato');
    const bandiere = dv.getUint16(p + 8, true), metodo = dv.getUint16(p + 10, true), crc = dv.getUint32(p + 16, true),
      compresso = dv.getUint32(p + 20, true), aperto = dv.getUint32(p + 24, true), ln = dv.getUint16(p + 28, true),
      le = dv.getUint16(p + 30, true), lc = dv.getUint16(p + 32, true), dove = dv.getUint32(p + 42, true);
    if (p + 46 + ln + le + lc > z.length) throw new Error('indice dello zip rovinato');
    const nome = testo.decode(z.subarray(p + 46, p + 46 + ln));
    p += 46 + ln + le + lc;
    if (!L.TENERE.test(nome)) continue;                 // pagine e dati che qui non servono: non si aprono
    if (bandiere & 1) throw new Error('voce cifrata: ' + nome);
    if (file.has(nome)) throw new Error('voce doppia: ' + nome);
    if (dove + 30 > z.length || dv.getUint32(dove, true) !== 0x04034b50) throw new Error('voce rovinata: ' + nome);
    const inizio = dove + 30 + dv.getUint16(dove + 26, true) + dv.getUint16(dove + 28, true);
    if (inizio + compresso > z.length) throw new Error('voce tagliata: ' + nome);
    totale += aperto;
    if (totale > L.MAX_APERTO) throw new Error('troppo grande una volta aperto');
    const pezzo = z.subarray(inizio, inizio + compresso);
    const dati = metodo === 0 ? pezzo.slice() : metodo === 8 ? await sgonfia(pezzo, aperto) : null;
    if (!dati) throw new Error('compressione sconosciuta: ' + nome);
    if (dati.length !== aperto) throw new Error('lunghezza sbagliata: ' + nome);
    file.set(nome, {dati, crc});
  }
  return file;
}

const nomeCassetto = v => L.PREFISSO + v;
async function scriviCassetto(v, file) {
  // mai riscrivere il cassetto in uso (due controlli insieme dopo un lucchetto preso con steal)
  if ((await L.stato()).versione === v) throw new Error('il cassetto ' + v + ' è in uso');
  await pulisci();                           // prima si fa spazio: via i cassetti che non servono più
  await G.caches.delete(nomeCassetto(v));
  try {
    const c = await G.caches.open(nomeCassetto(v));
    for (const [nome, f] of file) {
      const tipo = TIPI[(nome.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';
      await c.put(L.indirizzo(nome), new Response(new Blob([f.dati], {type: tipo}), {status: 200, headers: {
        'Content-Type': tipo, 'Content-Length': String(f.dati.length), 'Cache-Control': 'no-cache',
        'Referrer-Policy': 'no-referrer',
        // la pagina confronta l'ETag di immagini.js (HEAD) per sapere se ricaricarsi: dipende solo dal contenuto del file
        'ETag': '"' + f.crc.toString(16).padStart(8, '0') + '-' + f.dati.length + '"', 'X-Lettore-Versione': String(v)}}));
    }
    await c.put(L.base() + SEGNO, new Response(String(v)));
  } catch (e) {
    await G.caches.delete(nomeCassetto(v)).catch(() => {});   // niente cassetti a metà (per esempio spazio finito)
    throw e;
  }
}
L.cassettoIntero = async v => {
  if (!v) return false;
  const r = await G.caches.match(L.base() + SEGNO, {cacheName: nomeCassetto(v)});
  return !!r && (await r.text()) === String(v);
};
L.prendi = (nome, v) => G.caches.match(L.indirizzo(nome), {cacheName: nomeCassetto(v)});
async function pulisci() {
  // si tiene anche la versione di prima: la pagina aperta la usa finché non si ricarica (foto tolte nella nuova)
  const s = await L.stato(), tieni = [nomeCassetto(s.versione), nomeCassetto(s.pronta), nomeCassetto(s.prima)];
  for (const k of await G.caches.keys()) if (k.startsWith(L.PREFISSO) && !tieni.includes(k)) await G.caches.delete(k);
}

async function esito(testo, extra, ok = false) {
  await L.cambia(s => { s.esito = testo; s.quando = Date.now(); s.ok = ok; s.scarico = null; });
  return Object.assign({esito: testo, ok}, extra);
}

/* Guarda versione.txt e, se c'è un numero più alto, prepara il pacchetto nel suo cassetto («pronta»). Non lo mette in uso.
   chi: chi controlla (si vede nel pannello). Un errore imprevisto finisce anche lui nello stato, non si perde. */
L.controlla = (chi = '', opzioni = {}) => conLucchetto(async () => {
  try { return await controlla(chi); }
  catch (e) { return esito('errore: ' + ((e && (e.name + ' ' + e.message)) || e)); }
}, opzioni);
async function controlla(chi) {
  await L.cambia(s => { s.controllo = Date.now(); s.chi = chi; });
  const sorgente = await L.leggi('sorgente'), chiave = await L.chiave();
  if (!sorgente || !chiave) return esito('manca la chiave', {senzaChiave: true});
  let m = {};
  try {
    const t = new TextDecoder().decode(await scarica(sorgente + 'versione.txt?t=' + Date.now(), 8192, 10000));   // < ATTESA_MS
    for (const riga of t.split('\n')) { const i = riga.indexOf('='); if (i > 0) m[riga.slice(0, i).trim()] = riga.slice(i + 1).trim(); }
  } catch (e) { if (e instanceof Errore) return esito(e.message); throw e; }
  const v = /^\d{1,9}$/.test(m.versione || '') ? +m.versione : 0;
  if (!v) return esito('versione.txt non leggibile');
  let s = await L.stato();
  // un cassetto sparito (memoria svuotata dal sistema, IndexedDB rimasta): quella versione si riscarica
  const via = [];
  for (const x of [s.versione, s.pronta]) if (x && !await L.cassettoIntero(x)) via.push(x);
  if (via.length) s = await L.cambia(x => { if (via.includes(x.versione)) x.versione = 0; if (via.includes(x.pronta)) x.pronta = 0; });
  if (v <= Math.max(s.versione, s.pronta)) return esito('nessuna novità', {v}, true);
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(m.file || '') || !/^[0-9a-fA-F]{64}$/.test(m.sha256 || '')) return esito('versione.txt incompleto');
  let dati;
  await L.cambia(x => { x.scarico = {v, da: Date.now()}; });   // se resta lì, lo scaricamento è stato interrotto
  try { dati = await scarica(sorgente + m.file + '?t=' + Date.now(), L.MAX_PACCHETTO, 180000); }
  catch (e) { if (e instanceof Errore) return esito(e.message + ' (pacchetto ' + v + ')'); throw e; }
  if (esa(await G.crypto.subtle.digest('SHA-256', dati)) !== m.sha256.toLowerCase()) return esito('pacchetto ' + v + ' non ancora completo, riprovo');
  let zip;
  try { zip = await decifra(dati, v, chiave); }
  catch (e) { return esito('pacchetto ' + v + ' rifiutato: non si apre con questa chiave', {chiaveSbagliata: true}); }
  dati = null;
  let file;
  try { file = await estrai(new Uint8Array(zip)); } catch (e) { return esito('pacchetto ' + v + ' rovinato: ' + e.message); }
  zip = null;   // lo zip aperto (con tutto il resto dentro) non serve più
  for (const n of L.SERVONO) if (!file.has(n)) return esito('pacchetto ' + v + ' senza ' + n + ', ignorato');
  try {
    const d = JSON.parse(new TextDecoder().decode(file.get('catalogo.json').dati));
    if (!d || !Array.isArray(d.prodotti)) throw new Error();
  } catch (e) { return esito('pacchetto ' + v + ': catalogo.json non valido, resta quello di prima'); }
  const ancora = await L.stato();   // nel frattempo un altro controllo può averlo già preparato o messo in uso
  if (v <= Math.max(ancora.versione, ancora.pronta)) return esito('nessuna novità', {v}, true);
  await scriviCassetto(v, file);
  await L.cambia(x => { x.pronta = v; x.prontaDa = Date.now(); });
  await pulisci();
  return esito('pronta la versione ' + v, {pronta: v, v}, true);
}
/* Come controlla, ma al massimo una volta ogni «ritmo» ms (contando anche i controlli fatti da altri). */
L.controllaSeDovuto = async (ritmo, chi) => ((Date.now() - (await L.stato()).controllo) < ritmo ? null : L.controlla(chi));

/* Mette in uso il pacchetto pronto. soloSeLibero: se c'è un lavoro in corso non aspetta e lascia tutto com'è (→ null). */
L.attivaPronta = soloSeLibero => conLucchetto(async () => {
  const s = await L.stato();
  if (!s.pronta || s.pronta <= s.versione) return s;
  if (!await L.cassettoIntero(s.pronta)) return L.cambia(x => { x.pronta = 0; });
  const n = await L.cambia(x => { x.prima = x.versione; x.versione = x.pronta; x.pronta = 0; x.attivata = Date.now(); });
  await pulisci();
  return n;
}, {libero: !!soloSeLibero});
/* QR con chiave o gist diversi: via stato e cassetti del catalogo di prima. */
L.azzera = () => conLucchetto(async () => {
  await L.cambia(s => { s.versione = 0; s.pronta = 0; s.prima = 0; s.controllo = 0; });
  for (const k of await G.caches.keys()) if (k.startsWith(L.PREFISSO)) await G.caches.delete(k);
});
/* Il cassetto in uso non c'è più (memoria svuotata dal sistema): si riparte da capo. */
L.dimentica = () => L.cambia(s => { s.versione = 0; s.pronta = 0; s.prima = 0; s.controllo = 0; });
})(self);
