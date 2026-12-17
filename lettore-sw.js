/* Lettore di pacchetti cifrati: service worker. Serve il catalogo da Cache Storage sotto «catalogo/», così la pagina
   del catalogo (sfoglia.html) gira com'è, anche senza rete, e tiene aggiornato il pacchetto.
   - «catalogo/<file>»: solo dal cassetto in uso, mai dalla rete. File fuori elenco (TENERE in lettore-comune.js) → 404.
     Le HEAD rispondono con le intestazioni del file (la pagina guarda l'ETag di immagini.js).
   - Aggiornamenti: la pagina del catalogo chiede catalogo.json con cache «reload» ogni 2 minuti (e quando l'iPad si
     riaccende). A ogni domanda così questo worker guarda versione.txt (al massimo ogni RITMO_MS) e prepara il pacchetto
     nuovo in un cassetto a parte. Il pacchetto pronto entra in uso solo lì, all'inizio di un controllo della pagina:
     così catalogo.json, la pagina e la HEAD di immagini.js dello stesso controllo vengono dalla stessa versione.
     Il primo controllo dopo l'apertura della pagina non cambia mai versione: fissa il punto di partenza della pagina.
     Quali pagine l'hanno già fatto sta nello stato (IndexedDB), non nella memoria del worker, che il browser spegne
     fra due controlli (giro).
   - Quando si apre la pagina del catalogo (navigazione) un pacchetto già pronto entra subito in uso: la pagina parte da zero.
   - Alla pagina del catalogo si aggiungono lettore-comune.js e lettore-pannello.js: pannello nascosto (tocco lungo sul
     marchio in alto) e guardia, che aggiorna dalla pagina se il service worker non ci riesce. Su Safari un iPad con l'app della
     Home è rimasto fermo per ore con il gist già avanti (17/12): il primo pacchetto, scaricato dalla pagina, arrivava;
     gli altri, lasciati al service worker, no.
   - Il codice del lettore (index.html, lettore.js, lettore-comune.js, lettore-pannello.js) e manifest.webmanifest: prima la
     rete (5 s), poi la copia.
   - Il vecchio sfoglia-sw.js del catalogo prova a registrarsi in «catalogo/», ma su questo sito non esiste: niente. */
'use strict';
importScripts('lettore-comune.js');
const L = self.Lettore;
const RITMO_MS = 90 * 1000;     // la pagina controlla ogni 120 s: ogni suo controllo guarda versione.txt
const ATTESA_MS = 20 * 1000;    // quanto può aspettare un controllo della pagina mentre arriva un pacchetto nuovo
const CODICE = 'lettore-codice';
const FILE_CODICE = ['', 'lettore.js', 'lettore-comune.js', 'lettore-pannello.js', 'manifest.webmanifest'];   // '' = index.html
const AGGIUNTA = '<script defer src="../lettore-comune.js"></script><script defer src="../lettore-pannello.js"></script>';

const vuoto = (stato, testo) => new Response(testo || '', {status: stato, headers: {'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store'}});
/* Per le pagine intere (app della Home, senza tasto Ricarica): mai una schermata ferma, si riprova da soli. */
const riprova = () => new Response('<!DOCTYPE html><html lang="it"><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="15">' +
  '<title>Un momento…</title><body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;' +
  'background:#182026;color:#F6F3EC;font:17px/1.45 -apple-system,Helvetica,Arial,sans-serif;text-align:center">' +
  '<p>Manca la rete.<br>Riprovo da solo tra 15 secondi.</p></body></html>',
  {status: 503, headers: {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'}});
const pausa = ms => new Promise(ok => setTimeout(ok, ms));
// prove sul PC (?senzasw=1 del lettore, solo localhost): il service worker non scarica e non cambia versione ai
// controlli della pagina, come sull'iPad del 17/12. Così si prova la guardia del catalogo.
const finto = s => L.locale() && s.provaSenzaSw;
async function ritmo() {   // sul PC, per le prove, la pagina del lettore può accorciarlo (?ritmo=secondi)
  const s = await L.stato();
  return L.locale() && s.ritmo > 0 ? s.ritmo * 1000 : RITMO_MS;
}

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CODICE).then(c => Promise.all(FILE_CODICE.map(p => {
    const u = new URL(p, self.registration.scope).href;
    return fetch(u, {cache: 'no-cache'}).then(r => (r.status === 200 ? c.put(u, r) : null)).catch(() => null);
  }))));
});
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url), base = new URL(self.registration.scope);
  if (u.origin !== base.origin || !u.pathname.startsWith(base.pathname)) return;
  const rel = u.pathname.slice(base.pathname.length);
  if (rel === 'catalogo' || rel.startsWith('catalogo/'))
    return e.respondWith(catalogo(e, rel.slice(9)).catch(() => (r.mode === 'navigate' ? riprova() : vuoto(503))));
  const p = rel === 'index.html' ? '' : rel;
  if (r.method === 'GET' && FILE_CODICE.includes(p)) e.respondWith(codice(e, p));
});

async function catalogo(e, nome) {
  const r = e.request, pagina = r.mode === 'navigate';
  if (r.method !== 'GET' && r.method !== 'HEAD') return vuoto(405);
  if (nome === '') return Response.redirect(L.indirizzo(L.PAGINA), 302);
  if (!L.TENERE.test(nome)) return vuoto(404, 'non c\'è');
  let s = await L.stato();
  if (nome === 'catalogo.json' && r.cache === 'reload') s = await giro(e, s);
  else if (pagina) {
    // la pagina riparte da zero: se c'è un pacchetto pronto, si usa subito quello
    if (s.pronta > s.versione) s = (await L.attivaPronta(true).catch(() => null)) || s;
    e.waitUntil(L.cambia(x => { x.pagina = Date.now(); }).then(ritmo).then(m => (finto(s) ? null : L.controllaSeDovuto(m, 'service worker'))).catch(() => {}));
  }
  let x = s.versione ? await L.prendi(nome, s.versione) : null;
  if (!x && s.versione) {   // la versione è appena cambiata e il cassetto vecchio non c'è più: si prova quella nuova
    const n = await L.stato();
    if (n.versione && n.versione !== s.versione) { s = n; x = await L.prendi(nome, n.versione); }
  }
  // la pagina aperta può chiedere un file della versione di prima (per esempio una foto tolta) finché non si ricarica
  if (!x && !pagina && s.prima && s.prima !== s.versione) x = await L.prendi(nome, s.prima);
  if (!x) {
    // niente catalogo (primo avvio, o memoria svuotata dal sistema): la pagina va al lettore, che lo riscarica
    if (pagina) return Response.redirect(L.base(), 302);
    return vuoto(s.versione ? 404 : 503);
  }
  if (r.method === 'HEAD') return new Response(null, {status: 200, headers: x.headers});
  return nome === L.PAGINA ? conPannello(x) : x;
}

/* La pagina del catalogo con in fondo gli script del lettore (sempre uguale: la pagina confronta la sua firma). */
async function conPannello(x) {
  const t = await x.text(), i = t.lastIndexOf('</body>');
  const h = new Headers(x.headers);
  h.delete('Content-Length'); h.delete('ETag');
  return new Response(i >= 0 ? t.slice(0, i) + AGGIUNTA + t.slice(i) : t + AGGIUNTA, {status: 200, headers: h});
}

/* Un controllo della pagina (catalogo.json con cache «reload»): l'unico momento in cui il pacchetto in uso cambia.
   Le pagine (clientId) che hanno già fatto il primo controllo stanno nello stato, non in memoria: il browser spegne il
   worker quando resta fermo (Chrome dopo 30 s) e la pagina controlla ogni 2 minuti. Con l'elenco in memoria ogni
   controllo sembrava il primo e il pacchetto nuovo restava «pronto» per sempre (provato su Chrome, 16/12). */
async function giro(e, s) {
  const id = e.clientId || '';
  let primo = true;
  try {
    const vive = id ? new Set((await self.clients.matchAll({type: 'window', includeUncontrolled: true})).map(c => c.id)) : null;
    await L.cambia(x => {
      x.giro = Date.now();
      if (!id) { primo = Date.now() - (x.pagina || 0) < 60000; return; }   // senza clientId: un minuto dall'apertura
      const prima = Array.isArray(x.visti) ? x.visti : [];
      primo = !prima.includes(id);
      x.visti = prima.filter(v => v !== id && vive.has(v)).concat(id);   // le pagine chiuse si tolgono
    });
  } catch (err) {}
  if (finto(s)) return s;
  // un pacchetto già pronto entra subito, senza aspettare la rete (se la rete è appesa, il lucchetto resta occupato)
  if (!primo) s = (await L.attivaPronta(true).catch(() => null)) || s;
  const lavoro = ritmo().then(m => L.controllaSeDovuto(m, 'service worker')).catch(() => null);
  e.waitUntil(lavoro);
  if (primo) return s;
  await Promise.race([lavoro, pausa(ATTESA_MS)]);
  return (await L.attivaPronta(true).catch(() => null)) || s;
}

async function codice(e, p) {
  const u = new URL(p, self.registration.scope).href;
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), 5000);
  try {
    const x = await fetch(u, {cache: 'no-cache', signal: ac.signal});
    clearTimeout(t);
    if (x.status !== 200) throw new Error('risposta ' + x.status);
    const c = await caches.open(CODICE);
    await c.put(u, x.clone());
    return x;
  } catch (err) {
    clearTimeout(t);
    const y = await caches.match(u, {cacheName: CODICE});
    return y || (e.request.mode === 'navigate' ? riprova() : vuoto(503, 'Senza rete e senza copia del lettore.'));
  }
}
