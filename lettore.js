/* Lettore di pacchetti cifrati: la pagina. Prende chiave e indirizzo dal link del QR (dopo «#»), avvia il service worker,
   scarica il primo pacchetto e poi apre il catalogo («catalogo/sfoglia.html», servito dal service worker).
   - Aperta dalla schermata Home (app a tutto schermo): prende il codice nuovo del lettore se c'è, guarda se sul gist c'è
     un pacchetto nuovo (al massimo 25 s, poi continua la guardia nel catalogo), lo mette in uso e va al catalogo.
     Lo scaricamento si fa qui, nella pagina: su Safari dal service worker non arrivava (17/12).
   - Aperta in Safari: si ferma su «Pronto» e spiega come aggiungerla alla Home. L'app della Home ha una memoria sua,
     separata da Safari: per questo il link con la chiave resta nell'indirizzo (la Home lo salva con l'icona). Se l'app
     parte senza chiave, chiede di incollare il link del QR.
   Prove sul PC: ?vai=1 apre il catalogo anche fuori dalla Home; ?ritmo=secondi accorcia i controlli (solo localhost);
   ?senzasw=1 fa finta che il service worker non riesca ad aggiornare, come su Safari (solo localhost; =0 lo toglie);
   gli altri parametri passano alla pagina del catalogo (per esempio ?controllo=20). */
'use strict';
(function () {
const L = window.Lettore, q = new URLSearchParams(location.search);
const $ = id => document.getElementById(id);
const app = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const vai = app || q.get('vai') === '1';

function el(tag, testo) { const x = document.createElement(tag); if (testo) x.textContent = testo; return x; }
function mostra(titolo, righe, {attesa = false, incolla = false, passi = null, nota = ''} = {}) {
  $('anello').hidden = !attesa;
  $('titolo').textContent = titolo;
  const t = $('testo');
  t.replaceChildren(...(righe || []).map(r => el('p', r)));
  if (passi) {
    const ol = el('ol');
    for (const p of passi) {
      const li = el('li');
      for (const [i, pezzo] of p.split('**').entries()) li.append(i % 2 ? el('b', pezzo) : document.createTextNode(pezzo));
      ol.append(li);
    }
    t.append(ol);
  }
  $('incolla').hidden = !incolla;
  $('nota').textContent = nota;
}
const pausa = ms => new Promise(ok => setTimeout(ok, ms));
const ora = ms => (ms ? new Date(ms).toLocaleTimeString('it-IT', {hour: '2-digit', minute: '2-digit'}) : '');

function chiedi(titolo, perche) {
  mostra(titolo, [perche,
    'Inquadra il QR del catalogo con la Fotocamera, tieni premuto il riquadro giallo e scegli «Copia link». Poi incollalo qui sotto.'],
  {incolla: true});
}
$('incolla').addEventListener('submit', async ev => {
  ev.preventDefault();
  const link = L.leggiLink($('link').value);
  if (!link.k) return chiedi('Link non valido', 'Nel link manca la chiave: copia il link intero del QR.');
  try { await L.salvaAccesso(link); }
  catch (e) { return chiedi('Link non valido', 'Il link non va bene: ' + e.message + '.'); }
  $('link').value = '';
  // la chiave resta nell'indirizzo, così «Aggiungi alla schermata Home» la porta con sé
  const h = new URLSearchParams();
  for (const k of ['k', 'g', 'u']) if (link[k]) h.set(k, link[k]);
  history.replaceState(null, '', location.pathname + location.search + '#' + h.toString());
  await L.dimentica();
  avvio();
});

/* Nome e icona per «Aggiungi alla schermata Home»: dal pacchetto, così questo sito resta solo codice. */
async function vesti(v) {
  try {
    const d = new DOMParser().parseFromString(await (await L.prendi(L.PAGINA, v)).text(), 'text/html');
    const m = d.querySelector('meta[name="apple-mobile-web-app-title"]');
    const nome = (m && m.content) || d.title;
    if (nome) { document.title = nome; document.querySelector('meta[name="apple-mobile-web-app-title"]').content = nome; }
  } catch (e) {}
  try {
    const b = await (await L.prendi('sfoglia-icona.png', v)).blob();
    const url = await new Promise((ok, ko) => { const f = new FileReader(); f.onload = () => ok(f.result); f.onerror = ko; f.readAsDataURL(b); });
    for (const rel of ['apple-touch-icon', 'icon']) {
      let l = document.querySelector('link[rel="' + rel + '"]');
      if (!l) { l = el('link'); l.rel = rel; document.head.append(l); }
      l.href = url;
    }
  } catch (e) {}
}

function vaiAlCatalogo() {
  const p = new URLSearchParams(q);
  p.delete('vai'); p.delete('ritmo'); p.delete('senzasw');
  const s = p.toString();
  location.replace('catalogo/' + L.PAGINA + (s ? '?' + s : ''));
}

/* Codice nuovo del lettore pubblicato: lo prende adesso (il browser da solo lo guarderebbe solo ogni tanto). */
async function codiceNuovo(reg) {
  try { await Promise.race([reg.update(), pausa(4000)]); } catch (e) { return; }   // senza rete: va bene la copia
  const w = reg.installing || reg.waiting;
  if (w) await Promise.race([pausa(8000), new Promise(ok => {
    const f = () => { if (w.state === 'activated' || w.state === 'redundant') ok(); };
    w.addEventListener('statechange', f); f();
  })]);
}

function sgonfiaOk() { try { new DecompressionStream('deflate-raw'); return true; } catch (e) { return false; } }

let attesa = null, turno = 0;
async function avvio() {
  clearTimeout(attesa);
  const mio = ++turno, vecchio = () => mio !== turno;   // un avvio nuovo (link cambiato) ferma quello prima
  if (!window.isSecureContext || !window.crypto || !crypto.subtle || !('serviceWorker' in navigator) || !window.caches ||
      !window.indexedDB || !sgonfiaOk())
    return mostra('Questo browser non va bene', ['Serve Safari su iPadOS 16.4 o più recente, aperto da un indirizzo https.']);
  try {
    const link = L.leggiLink(location.hash);
    if (link.k) {
      try { await L.salvaAccesso(link); }
      catch (e) { return vecchio() || chiedi('Link non valido', 'Il link del QR non va bene: ' + e.message + '.'); }
    } else if (!await L.haAccesso()) {
      if (vecchio()) return;
      return chiedi('Manca la chiave', app
        ? 'Questa app non ha ancora la chiave del catalogo.'
        : 'Apri questa pagina dal QR del catalogo: il link porta con sé la chiave.');
    }
    if (L.locale() && +q.get('ritmo') > 0) await L.cambia(s => { s.ritmo = +q.get('ritmo'); });
    if (L.locale() && q.has('senzasw')) await L.cambia(s => { s.provaSenzaSw = q.get('senzasw') === '1'; });
    if (vecchio()) return;

    mostra('Un momento…', [], {attesa: true});
    // con la rete appesa register() può aspettare a lungo: se il lettore c'è già, si va avanti con quello
    const reg = await Promise.race([navigator.serviceWorker.register('lettore-sw.js', {scope: './', updateViaCache: 'none'}),
      pausa(10000).then(() => null)]);
    if (reg) await codiceNuovo(reg);
    else if (!navigator.serviceWorker.controller) throw new Error('il lettore non si avvia (rete lenta?)');
    await Promise.race([navigator.serviceWorker.ready, pausa(10000)]);
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    if (vecchio()) return;

    let s = await L.stato();
    if (s.versione && !(await L.cassettoIntero(s.versione) && await L.prendi(L.PAGINA, s.versione))) s = await L.dimentica();
    // un pacchetto già pronto entra subito, così c'è almeno quello anche se il controllo qui sotto non fa in tempo
    if (s.versione && s.pronta > s.versione) s = (await L.attivaPronta(true).catch(() => null)) || s;
    // l'app si apre: prima di entrare guarda se c'è un pacchetto nuovo (se non l'ha appena fatto qualcun altro).
    // Al massimo 90 s: uscire da questa pagina interrompe lo scaricamento; quel che resta lo fa la guardia nel catalogo.
    if (s.versione && vai && (s.ok === false || Date.now() - (s.quando || 0) > 60000)) {
      mostra('Cerco aggiornamenti…', ['Se c\'è un catalogo nuovo lo scarico adesso.'], {attesa: true});
      await Promise.race([L.controlla('apertura dell\'app', {aspetta: 30000}).catch(() => null), pausa(90000)]);
      if (vecchio()) return;
    }
    // un pacchetto pronto entra adesso: la pagina del catalogo deve ancora partire
    s = (await L.attivaPronta(!!s.versione).catch(() => null)) || (await L.stato());
    if (vecchio()) return;
    if (!s.versione) {
      mostra('Scarico il catalogo…', ['Serve internet solo la prima volta.'], {attesa: true});
      const r = await L.controlla('prima apertura');
      s = (await L.attivaPronta()) || (await L.stato());
      if (vecchio()) return;
      if (!s.versione) {
        if (r && r.senzaChiave) return chiedi('Manca la chiave', 'Questa app non ha ancora la chiave del catalogo.');
        if (r && r.chiaveSbagliata) return chiedi('La chiave non apre il catalogo', 'Serve il QR giusto, quello fatto per questo catalogo.');
        mostra('Non riesco a scaricare il catalogo', [(r && r.esito ? r.esito.charAt(0).toUpperCase() + r.esito.slice(1) + '. ' : '') +
          'Riprovo da solo tra 20 secondi.'], {attesa: true});
        attesa = setTimeout(avvio, 20000);
        return;
      }
    }
    await vesti(s.versione);
    if (vecchio()) return;
    if (vai) return vaiAlCatalogo();
    mostra('Pronto', ['Catalogo scaricato e aperto in questo iPad (versione ' + s.versione + ').'], {
      passi: [
        'Tocca **Condividi** (il quadrato con la freccia in su) → **Aggiungi alla schermata Home** → **Aggiungi**.',
        'Apri il catalogo dall\'icona nuova. La prima volta lo riscarica: l\'app della Home ha una memoria sua.',
        'Se l\'icona chiede la chiave: inquadra il QR con la Fotocamera, tieni premuto il riquadro giallo → **Copia link**, poi incollalo.',
      ],
      nota: 'Questa pagina in Safari serve solo per aggiungere l\'icona. Ultimo controllo: ' + (ora(s.quando) || '—') + '.',
    });
  } catch (e) {
    console.warn('lettore', e);
    if (vecchio()) return;
    mostra('Qualcosa non va', [String(e && e.message || e), 'Riprovo da solo tra 20 secondi.'], {attesa: true});
    attesa = setTimeout(avvio, 20000);
  }
}
addEventListener('hashchange', avvio);
avvio();
})();
