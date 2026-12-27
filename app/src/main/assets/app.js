'use strict';
/* Interface do Sintonia. O lado Android chama onKey(tecla) e onNative(tipo, dados). */

const COUNTRIES = [['br','Brasil'],['pt','Portugal'],['ao','Angola'],['mz','Moçambique'],['ar','Argentina'],
  ['uy','Uruguai'],['py','Paraguai'],['cl','Chile'],['co','Colômbia'],['mx','México'],['us','Estados Unidos'],
  ['ca','Canadá'],['es','Espanha'],['it','Itália'],['fr','França'],['de','Alemanha'],['uk','Reino Unido'],['jp','Japão'],['kr','Coreia do Sul']];
const GROUPS = {Animation:'Animação',Auto:'Automóveis',Business:'Negócios',Classic:'Clássicos',Comedy:'Comédia',Cooking:'Culinária',
  Culture:'Cultura',Documentary:'Documentários',Education:'Educação',Entertainment:'Entretenimento',Family:'Família',General:'Geral',
  Interactive:'Interativo',Kids:'Infantil',Legislative:'Legislativo',Lifestyle:'Estilo de vida',Movies:'Filmes',Music:'Música',News:'Notícias',
  Outdoor:'Ar livre',Public:'Públicos',Relax:'Relaxar',Religious:'Religiosos',Science:'Ciência',Series:'Séries',Shop:'Compras',
  Sports:'Esportes',Travel:'Viagem',Weather:'Clima',Undefined:'Outros'};

const $ = id => document.getElementById(id);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
};

let country = store.get('country', 'br');
let favs = store.get('favs', []), recents = store.get('recents', []);
let channels = [], cats = [], catIdx = 0, items = [], itemIdx = 0;
let pane = 'list', guideOpen = false, loadingList = true, listError = false;
let playing = null, zapList = [], zapIdx = 0;
const off = new Set();
let tuneTimer, dialTimer, failTimer, digitTimer, toastTimer, digits = '', lastBack = 0;

/* ---------- lista M3U ---------- */
function parseM3U(text) {
  const out = []; let cur = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      const at = {}; let end = 0, m; const re = /([\w-]+)="([^"]*)"/g;
      while ((m = re.exec(line))) { at[m[1].toLowerCase()] = m[2]; end = re.lastIndex; }
      let title = line.slice(line.indexOf(',', end) + 1).trim();
      const q = title.match(/\((\d{3,4}[pi])\)/);
      const geo = /\[Geo-blocked\]/i.test(title), part = /\[Not 24\/7\]/i.test(title);
      title = title.replace(/\s*\(\d{3,4}[pi]\)/g, '').replace(/\s*\[[^\]]*\]/g, '').trim();
      cur = {name: title || at['tvg-id'] || 'Sem nome', logo: at['tvg-logo'] || '', groups: (at['group-title'] || 'Undefined').split(';'),
        q: q ? q[1] : '', geo, part, ua: at['http-user-agent'] || '', ref: at['http-referrer'] || ''};
    } else if (line.startsWith('#EXTVLCOPT:') && cur) {
      const i = line.indexOf('='), k = line.slice(11, i).toLowerCase(), v = line.slice(i + 1);
      if (k === 'http-user-agent') cur.ua = v;
      if (k === 'http-referrer') cur.ref = v;
    } else if (line[0] !== '#' && cur) {
      cur.url = line; out.push(cur); cur = null;
    }
  }
  out.sort((a, b) => a.name.localeCompare(b.name, 'pt'));
  out.forEach((c, i) => { c.n = i + 1; });
  return out;
}
const countryName = () => (COUNTRIES.find(c => c[0] === country) || ['', country])[1];
const groupName = g => GROUPS[g] || g;

function buildCats() {
  const count = {};
  channels.forEach(c => c.groups.forEach(g => { count[g] = (count[g] || 0) + 1; }));
  cats = [{k: 'country', t: 'País: ' + countryName()}, {k: 'favs', t: 'Favoritos'}, {k: 'recents', t: 'Recentes'}, {k: 'all', t: 'Todos'}]
    .concat(Object.keys(count).sort((a, b) => (a === 'Undefined') - (b === 'Undefined') || groupName(a).localeCompare(groupName(b), 'pt'))
      .map(g => ({k: 'g', g, t: groupName(g)})));
}
function selectCat(i) {
  catIdx = i; const c = cats[i];
  items = c.k === 'country' ? COUNTRIES.map(x => ({country: x[0], name: x[1]}))
    : c.k === 'favs' ? favs.slice() : c.k === 'recents' ? recents.slice()
    : c.k === 'all' ? channels : channels.filter(x => x.groups.includes(c.g));
  const at = c.k === 'country' ? items.findIndex(x => x.country === country)
    : playing ? items.findIndex(x => x.url === playing.url) : -1;
  itemIdx = Math.max(0, at);
}

/* ---------- desenho ---------- */
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

function drawCats() {
  const track = $('cats').firstElementChild; track.textContent = '';
  cats.forEach((c, i) => track.append(el('div', 'row' + (i === catIdx ? ' on' : ''), c.t)));
  // 54rem de altura; mantém o item ativo na zona central
  const max = Math.max(0, cats.length * 4.4 - 48);
  const y = Math.min(max, Math.max(0, catIdx * 4.4 - 22));
  track.style.transform = `translateY(${3 - y}rem)`;
  $('cats').classList.toggle('focus', pane === 'cats');
}
const ROW = 5.6, VISIBLE = 7;
function drawList() {
  const cat = cats[catIdx];
  $('list').classList.toggle('focus', pane === 'list');
  $('list').querySelector('h1').textContent = cat.k === 'country' ? 'Escolha o país' : cat.k === 'all' ? countryName() : cat.t;
  $('list').querySelector('header span').textContent = cat.k === 'country' || !items.length ? '' : items.length + (items.length === 1 ? ' canal' : ' canais');
  const track = $('list').querySelector('.track');
  const first = Math.min(Math.max(0, itemIdx - 3), Math.max(0, items.length - VISIBLE));
  track.style.transform = `translateY(${-first * ROW}rem)`;
  // só as linhas próximas existem no DOM: listas grandes continuam rápidas
  const keep = new Map([...track.children].map(r => [r.dataset.key, r]));
  const from = Math.max(0, first - 4), to = Math.min(items.length, first + VISIBLE + 4);
  const used = new Set();
  for (let i = from; i < to; i++) {
    const it = items[i], state = it.country ? '' : (isFav(it) ? 'f' : '') + (off.has(it.url) ? 'x' : '') + (playing && playing.url === it.url ? 'p' : '');
    const key = [catIdx, country, i, it.url || it.country, state].join('|');
    let r = keep.get(key);
    if (!r) { r = makeRow(it, i); r.dataset.key = key; track.append(r); }
    r.classList.toggle('on', i === itemIdx); used.add(key);
  }
  keep.forEach((r, k) => { if (!used.has(k)) r.remove(); });

  let msg = '';
  if (!items.length) msg = cat.k === 'favs' ? 'Nenhum favorito ainda. Em qualquer canal da lista, aperte → para guardar aqui.'
    : cat.k === 'recents' ? 'Os canais que você assistir aparecem aqui.'
    : loadingList ? 'Buscando canais…' : listError ? 'Não consegui baixar a lista. Confira a internet e aperte OK para tentar de novo.' : 'Nenhum canal nesta lista.';
  $('empty').textContent = msg; $('empty').hidden = !msg;
  $('list').querySelector('.view').hidden = !!msg;

  const h = $('hints'); h.textContent = '';
  const hint = pane === 'cats' ? [['→', 'canais'], ['Voltar', 'fechar']]
    : !items.length ? (listError ? [['OK', 'tentar de novo']] : []).concat([['←', 'categorias']])
    : cat.k === 'country' ? [['OK', 'escolher'], ['←', 'categorias']]
    : [['OK', 'assistir'], ['→', items[itemIdx] && isFav(items[itemIdx]) ? 'tirar dos favoritos' : 'favoritar'], ['←', 'categorias']];
  hint.forEach(([k, t]) => { h.append(el('b', '', k), ' ' + t + '\u2003'); });
}
function makeRow(it, i) {
  const r = el('div', 'row'); r.style.top = i * ROW + 'rem';
  if (it.country) { r.append(el('div', 't', it.name)); if (it.country === country) r.append(el('div', 'tag live', 'atual')); return r; }
  r.append(el('div', 'n', it.n));
  const logo = el('div', 'logo', it.name.slice(0, 2).toUpperCase());
  if (/^https?:/.test(it.logo)) {
    const img = new Image();
    img.onload = () => { logo.textContent = ''; logo.append(img); };
    img.src = it.logo;
  }
  r.append(logo, el('div', 't', it.name));
  if (isFav(it)) r.append(el('div', 'star', '★'));
  if (off.has(it.url)) r.append(el('div', 'tag off', 'fora do ar'));
  else if (playing && playing.url === it.url) r.append(el('div', 'tag live', 'no ar'));
  else if (it.geo) r.append(el('div', 'tag', 'restrito'));
  else if (it.q) r.append(el('div', 'tag', it.q));
  return r;
}
function draw() { drawCats(); drawList(); }

function openGuide() {
  if (guideOpen) return;
  guideOpen = true; hideDial(); $('status').hidden = true; $('guide').hidden = false;
  if (cats[catIdx].k === 'country') catIdx = cats.findIndex(c => c.k === 'all');
  selectCat(catIdx); pane = 'list'; draw();
}
function closeGuide() { guideOpen = false; $('guide').hidden = true; if (playing) showDial(); }

/* ---------- troca de canal ---------- */
const at = d => zapList[(zapIdx + d + zapList.length) % zapList.length];
function showDial() {
  if (!playing) return;
  const near = c => c && zapList.length > 1 ? c.n + '\u2002' + c.name : '';
  $('dialUp').textContent = near(at(1)); $('dialDown').textContent = near(at(-1));
  $('dialNum').textContent = playing.n; $('dialName').textContent = playing.name;
  $('dialMeta').textContent = [playing.groups.map(groupName).join(', '), playing.q, playing.geo && 'pode ser restrito por região',
    playing.part && 'nem sempre no ar', isFav(playing) && '★ favorito'].filter(Boolean).join(' · ');
  $('dial').hidden = false;
  clearTimeout(dialTimer);
  dialTimer = setTimeout(() => { if (!$('dial').classList.contains('loading')) hideDial(); }, 4500);
}
function hideDial() { clearTimeout(dialTimer); $('dial').hidden = true; }

function tune(list, i, delay) {
  zapList = list; zapIdx = i; playing = list[i];
  $('status').hidden = true; $('dial').classList.add('loading'); showDial();
  clearTimeout(tuneTimer); clearTimeout(failTimer);
  // espera um instante: ao passar rápido pelos canais, só o último é aberto
  tuneTimer = setTimeout(() => {
    const c = playing;
    Native.play(c.url, c.ua, c.ref);
    failTimer = setTimeout(() => failed(), 20000);
    store.set('last', c);
  }, delay || 0);
}
// lista com um canal só (ex.: único favorito): ↑ ↓ percorrem todos os canais
function watch(it) {
  const i = channels.findIndex(c => c.url === it.url);
  if (items.length < 2 && i >= 0) tune(channels, i); else tune(items.slice(), itemIdx);
}
const zap = d => { if (zapList.length) tune(zapList, (zapIdx + d + zapList.length) % zapList.length, 450); };

function onState(s) {
  if (!playing) return;
  if (s === 'playing') {
    clearTimeout(failTimer); off.delete(playing.url); $('status').hidden = true;
    $('dial').classList.remove('loading');
    recents = [playing].concat(recents.filter(c => c.url !== playing.url)).slice(0, 30); store.set('recents', recents);
    if (!guideOpen) showDial(); else drawList();
  } else if (s === 'buffering') {
    $('dial').classList.add('loading');
    clearTimeout(failTimer); failTimer = setTimeout(() => failed(), 20000);
  } else if (s === 'error') failed();
}
function failed() {
  clearTimeout(failTimer); off.add(playing.url); $('dial').classList.remove('loading');
  if (guideOpen) return drawList();
  $('status').querySelector('b').textContent = playing.name + ' está fora do ar';
  $('status').querySelector('span').textContent = '↑ ↓ para outro canal · OK para abrir o guia';
  $('status').hidden = false; showDial();
}

/* ---------- favoritos, números, avisos ---------- */
const isFav = c => favs.some(f => f.url === c.url);
function toggleFav(c) {
  const had = isFav(c);
  favs = had ? favs.filter(f => f.url !== c.url) : favs.concat([c]);
  store.set('favs', favs); toast(had ? 'Removido dos favoritos' : '★ ' + c.name + ' nos favoritos');
  if (cats[catIdx].k === 'favs') { items = favs.slice(); itemIdx = Math.max(0, Math.min(itemIdx, items.length - 1)); }
}
function toast(t) { $('toast').textContent = t; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 2200); }
function digit(d) {
  digits = (digits + d).slice(-4); $('number').textContent = digits; $('number').hidden = false;
  clearTimeout(digitTimer);
  digitTimer = setTimeout(() => {
    const i = channels.findIndex(c => c.n === +digits), n = digits; digits = ''; $('number').hidden = true;
    if (i < 0) return toast('Não existe canal ' + n);
    if (guideOpen) { guideOpen = false; $('guide').hidden = true; }
    tune(channels, i);
  }, 1400);
}

/* ---------- entradas ---------- */
function loadCountry(c) {
  country = c; store.set('country', c); channels = []; loadingList = true; listError = false;
  buildCats(); selectCat(cats.findIndex(x => x.k === 'all')); pane = 'list'; if (guideOpen) draw();
  Native.playlist(c);
}
window.onNative = (type, data, extra) => {
  if (type === 'state') return onState(data);
  if (type === 'playlistError') { if (data !== country) return; loadingList = false; listError = true; if (guideOpen) draw(); else if (!playing) openGuide(); return; }
  if (type !== 'playlist' || extra !== country) return;
  loadingList = false; channels = parseM3U(data);
  const wasAll = cats[catIdx].k === 'all', k = cats[catIdx].k;
  buildCats(); catIdx = Math.max(0, cats.findIndex(c => c.k === (wasAll ? 'all' : k)));
  selectCat(catIdx);
  if (playing) { const i = channels.findIndex(c => c.url === playing.url); if (i >= 0) { zapList = channels; zapIdx = i; playing = channels[i]; } }
  if (guideOpen) draw(); else if (!playing) openGuide(); else if (!$('dial').hidden) showDial();
};
window.onKey = k => {
  if (/^\d$/.test(k)) return digit(k);
  if (k === 'chup' || k === 'chdown') { if (!guideOpen) return zap(k === 'chup' ? 1 : -1); }
  if (!guideOpen) {
    if (k === 'up') zap(1);
    else if (k === 'down') zap(-1);
    else if (k === 'ok' || k === 'left') openGuide();
    else if (k === 'right') showDial();
    else if (k === 'back') {
      if (Date.now() - lastBack < 2500) return Native.exit();
      lastBack = Date.now(); toast('Aperte Voltar de novo para sair');
    }
    return;
  }
  if (k === 'back') {
    if (playing) return closeGuide();
    if (Date.now() - lastBack < 2500) return Native.exit();
    lastBack = Date.now(); return toast('Aperte Voltar de novo para sair');
  }
  if (pane === 'cats') {
    if (k === 'up' && catIdx > 0) selectCat(catIdx - 1);
    else if (k === 'down' && catIdx < cats.length - 1) selectCat(catIdx + 1);
    else if (k === 'right' || k === 'ok') pane = 'list';
    return draw();
  }
  const it = items[itemIdx], step = {up: -1, down: 1, chup: -VISIBLE, chdown: VISIBLE}[k];
  if (step) itemIdx = Math.max(0, Math.min(items.length - 1, itemIdx + step));
  else if (k === 'left') pane = 'cats';
  else if (k === 'right' && it && !it.country) toggleFav(it);
  else if (k === 'ok') {
    if (it && it.country) return loadCountry(it.country);
    if (it) { guideOpen = false; $('guide').hidden = true; return playing && playing.url === it.url && !off.has(it.url) ? showDial() : watch(it); }
    if (listError) return loadCountry(country);
  }
  draw();
};

/* ---------- início: volta ao último canal ---------- */
buildCats(); catIdx = 3; selectCat(3);
const last = store.get('last', null);
if (last && last.url) tune([last], 0); else openGuide();
Native.playlist(country);
