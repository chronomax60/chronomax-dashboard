'use strict';
const $ = i => document.getElementById(i);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const r3 = n => Math.round(n * 1000) / 1000;
const num = n => n.toLocaleString('fr-FR', { maximumFractionDigits: 3 });
const eur = n => n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
const fold = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const KEY = 'carnet-inventaire-v1';
const PRESETS = ['Épicerie salée', 'Épicerie sucrée', 'Boissons', 'Vins et alcools', 'Hygiène et beauté', 'Entretien', 'Bébé', 'Animalerie', 'Crèmerie', 'Frais libre-service', 'Surgelés', 'Fruits et légumes', 'Boucherie', 'Boulangerie', 'Bazar', 'Textile', 'Saisonnier', 'Têtes de gondole', 'Caisses', 'Réserve'];

/* ---------- Données ---------- */
// known : produits déjà vus (code -> nom, prix, unité), conservés d'un inventaire à l'autre
// rec : recomptage en cours { zone, by, lines } ; theo : stock attendu par produit ; brief : consignes du magasin
const blank = () => ({ zones: [], lines: [], cur: null, known: {}, draft: {}, rec: null, theo: {}, brief: {} });
const REASONS = ['Abîmé', 'Périmé', 'Sans étiquette', 'Mal rangé', 'Casse à retirer'];
const BRIEF = ['Téléphone autorisé pour noter ?', 'On compte à l\'unité ou au colis ?', 'Que faire des produits abîmés ou périmés ?', 'Et des produits sans étiquette ?', 'Qui recompte, et à partir de quel écart ?', 'Qui valide les zones ?'];
let S = blank(), undoState = null, expr = '', view = 'compter', shown = 100;
function load() {
  try { const d = JSON.parse(localStorage.getItem(KEY)); if (d && Array.isArray(d.lines)) S = { ...blank(), ...d }; } catch {}
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(S)); $('storeWarn').hidden = true; }
  catch { $('storeWarn').hidden = false; }
}
// Applique une modification annulable
function change(msg, fn) {
  undoState = JSON.stringify(S); fn(); save(); render(); toast(msg, true);
}
const zoneOf = id => S.zones.find(z => z.id === id);
const sum = (ls, u) => r3(ls.filter(l => l.unit === u).reduce((a, l) => a + l.qty, 0));
const value = ls => ls.reduce((a, l) => a + (l.price ?? 0) * l.qty, 0);
const pkey = l => (l.ean || 'n:' + fold(l.name)) + '|' + l.unit;
// Deux saisies désignent la même ligne si produit, unité et motif sont identiques
const sameLine = (a, b) => a.unit === b.unit && (a.reason || '') === (b.reason || '') && (b.ean ? a.ean === b.ean : !a.ean && fold(a.name) === fold(b.name));
const hidden = l => S.rec?.zone === l.zone && !S.rec.lines.includes(l);
const gapOf = l => l.c2 != null && !l.settled;
const signed = n => (n > 0 ? '+' : '') + num(n);
const unvalidate = id => { const z = zoneOf(id); if (z) z.ok = null; };
const qtyText = l => num(l.qty) + (l.unit === 'kg' ? ' kg' : '');
const qtySum = ls => { const k = sum(ls, 'kg'); return num(sum(ls, 'pc')) + ' pièces' + (k ? ` et ${num(k)} kg` : ''); };

/* ---------- Calcul et codes-barres ---------- */
// « 3×12+5 » -> 41 ; null si incomplet ou invalide
function calc(s) {
  if (!/^\d+(,\d+)?([×+]\d+(,\d+)?)*$/.test(s)) return null;
  return r3(s.replace(/,/g, '.').split('+').reduce((a, t) => a + t.split('×').reduce((x, y) => x * +y, 1), 0));
}
const parsePrice = s => { s = s.trim().replace(',', '.'); return s === '' ? null : /^\d+(\.\d{1,3})?$/.test(s) ? +s : NaN; };
function eanOk(c) {
  if (!/^(\d{8}|\d{12,14})$/.test(c)) return false;
  const d = [...c].map(Number), k = d.pop();
  return (10 - d.reverse().reduce((a, x, i) => a + x * (i % 2 ? 1 : 3), 0) % 10) % 10 === k;
}
const norm = c => { c = c.replace(/\D/g, ''); return c.length === 12 && eanOk(c) ? '0' + c : c; };
// Dessin du code pour pouvoir le rescanner depuis l'écran
function bars(c) {
  if (!eanOk(c) || (c.length !== 13 && c.length !== 8)) return '';
  const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
  const R = d => L[d].replace(/./g, b => 1 - b), G = d => [...R(d)].reverse().join('');
  const P = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
  const t = c.length === 13 ? c.slice(1) : c, h = t.length / 2, p = c.length === 13 ? P[c[0]] : 'LLLL';
  const b = '101' + [...t.slice(0, h)].map((d, i) => p[i] === 'L' ? L[d] : G(d)).join('') + '01010' + [...t.slice(h)].map(R).join('') + '101';
  return `<div class="bc"><svg viewBox="-9 0 ${b.length + 18} 40" preserveAspectRatio="none" shape-rendering="crispEdges" role="img" aria-label="Code-barres ${c}">${[...b].map((x, i) => x === '1' ? `<rect x="${i}" width="1" height="40"/>` : '').join('')}</svg>${c}</div>`;
}

/* ---------- Messages et fenêtres ---------- */
let toastT;
function toast(msg, undo) {
  const t = $('toast'); t.firstElementChild.textContent = msg; t.lastElementChild.hidden = !undo; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, undo ? 7000 : 4000);
}
$('toast').lastElementChild.onclick = () => {
  if (undoState) { S = JSON.parse(undoState); undoState = null; expr = S.draft.expr || ''; fillDraft(); fillBrief(); save(); render(); toast('Annulé'); }
};
// Ouvre une fenêtre à boutons ; renvoie la valeur du bouton, ou '' si fermée
function ask(html, btns) {
  const d = $('dlg');
  d.innerHTML = `<form method="dialog">${html}<div class="acts">${btns.map(([v, t, c]) => `<button value="${v}" class="${c}"${v ? '' : ' formnovalidate'}>${esc(t)}</button>`).join('')}</div></form>`;
  d.returnValue = ''; d.showModal();
  return new Promise(r => d.onclose = () => r(d.returnValue));
}

/* ---------- Affichage ---------- */
const TABS = { compter: 'Compter', zones: 'Zones', liste: 'Liste', controle: 'Contrôle', bilan: 'Bilan' };
function go(v) { view = v; shown = 100; render(); document.querySelector('main').scrollTop = 0; }
const item = l => `<div class="item"><button class="grow" data-edit="${esc(l.id)}"><b>${esc(l.name || l.ean)}</b><small>${esc([zoneOf(l.zone)?.name, l.name && l.ean, l.reason, l.note].filter(Boolean).join(' · '))}${l.flag ? ' <span class="fl">À vérifier</span>' : ''}${!hidden(l) && gapOf(l) ? ' <span class="fl">Écart à trancher</span>' : ''}</small></button><span class="n">${hidden(l) ? 'caché' : esc(qtyText(l))}</span></div>`;
function render() {
  const z = zoneOf(S.cur), done = S.zones.filter(x => x.done).length;
  $('zoneName').textContent = z ? (S.rec ? 'Recomptage : ' : '') + z.name + (z.done && !S.rec ? ' (terminée)' : '') : 'Choisir une zone';
  $('progress').textContent = S.zones.length ? `${done} / ${S.zones.length} zones finies` : '';
  for (const k in TABS) $('v-' + k).hidden = k !== view;
  $('nav').innerHTML = Object.entries(TABS).map(([k, t]) => `<button data-go="${k}"${k === view ? ' aria-current="page"' : ''}>${t}</button>`).join('');
  if (view === 'compter') renderCount();
  if (view === 'zones') renderZones();
  if (view === 'liste') renderList();
  if (view === 'controle') renderControl();
  if (view === 'bilan') renderStats();
}
function renderQty() {
  const t = calc(expr); $('expr').textContent = expr || '0';
  $('total').textContent = /[×+]/.test(expr) ? '= ' + (t === null ? '…' : num(t)) : '';
}
function renderCount() {
  renderQty(); eanInfo();
  const rec = S.rec, left = rec ? S.lines.filter(l => l.zone === rec.zone && !rec.lines.some(r => sameLine(l, r))) : [];
  $('recBar').hidden = !rec; $('todo').hidden = !left.length;
  if (rec) $('recT').textContent = `Recomptage de ${zoneOf(rec.zone)?.name} : ${rec.lines.length} fait${rec.lines.length > 1 ? 's' : ''}, ${left.length} restant${left.length > 1 ? 's' : ''}`;
  $('todoL').innerHTML = left.slice(0, 100).map(l => `<div class="item"><button class="grow" data-pick="${esc(l.id)}"><b>${esc(l.name || l.ean)}</b><small>${esc([l.name && l.ean, l.reason].filter(Boolean).join(' · '))}</small></button></div>`).join('');
  const ls = (rec ? rec.lines : S.lines).slice(-4).reverse();
  $('lastT').hidden = !ls.length; $('last').innerHTML = ls.map(item).join('');
  $('names').innerHTML = [...new Set([...Object.values(S.known), ...S.lines].map(k => k.name).filter(Boolean))].slice(-300).map(n => `<option value="${esc(n)}">`).join('');
}
function renderZones() {
  $('zonesIntro').hidden = S.zones.length > 0;
  $('zoneList').innerHTML = S.zones.map(z => {
    const ls = S.lines.filter(l => l.zone === z.id), i = esc(z.id);
    return `<div class="item"><button class="grow" data-zone="${i}"><b>${esc(z.name)}</b><small>${z.id === S.cur ? 'En cours · ' : ''}${ls.length} ligne${ls.length > 1 ? 's' : ''} · ${S.rec?.zone === z.id ? 'recomptage en cours' : qtySum(ls)}${z.ok ? ' · validée' + (z.ok.by ? ' par ' + esc(z.ok.by) : '') : ''}</small></button><label class="check"><input type="checkbox" data-done="${i}"${z.done ? ' checked' : ''}> Finie</label><button data-zedit="${i}" aria-label="Modifier ${esc(z.name)}">Modifier</button></div>`;
  }).join('');
  $('presets').innerHTML = PRESETS.filter(p => !S.zones.some(z => fold(z.name) === fold(p))).map(p => `<button class="plain" data-preset="${p}">${p}</button>`).join('');
}
function renderList() {
  const cur = $('fz').value;
  $('fz').innerHTML = '<option value="">Toutes</option>' + S.zones.map(z => `<option value="${esc(z.id)}">${esc(z.name)}</option>`).join('');
  $('fz').value = zoneOf(cur) ? cur : '';
  const q = fold($('q').value), fz = $('fz').value;
  const ls = S.lines.filter(l => (!fz || l.zone === fz) && (!$('ff').checked || l.flag) && fold(`${l.name} ${l.ean} ${l.note} ${l.reason || ''}`).includes(q)).reverse();
  $('count').textContent = !S.lines.length ? 'Rien de compté pour le moment.' : ls.length ? `${ls.length} ligne${ls.length > 1 ? 's' : ''}, ${qtySum(ls)}` : 'Aucune ligne ne correspond.';
  $('lines').innerHTML = ls.slice(0, shown).map(item).join(''); $('moreLines').hidden = ls.length <= shown;
}
function renderStats() {
  const kg = sum(S.lines, 'kg'), priced = S.lines.filter(l => l.price != null);
  const rows = [['Lignes', num(S.lines.length)], ['Pièces', num(sum(S.lines, 'pc'))], ['À vérifier', num(S.lines.filter(l => l.flag).length)], ['Écarts à trancher', num(S.lines.filter(gapOf).length)]];
  for (const r of REASONS) { const n = S.lines.filter(l => l.reason === r); if (n.length) rows.push([r, n.some(l => l.unit === 'kg') ? qtySum(n) : num(sum(n, 'pc'))]); }
  if (kg) rows.push(['Kilos', num(kg)]);
  if (priced.length) rows.push([`Valeur (${priced.length} ligne${priced.length > 1 ? 's' : ''} avec prix)`, eur(value(priced))]);
  $('stats').innerHTML = rows.map(([t, v]) => `<div><dt>${t}</dt><dd>${esc(v)}</dd></div>`).join('');
  const by = S.zones.map(z => [z.name, S.lines.filter(l => l.zone === z.id).length]).filter(b => b[1]), m = Math.max(1, ...by.map(b => b[1]));
  $('bars').innerHTML = by.map(([n, c]) => `<div><span>${esc(n)}<b>${c} ligne${c > 1 ? 's' : ''}</b></span><i style="width:${c / m * 100}%"></i></div>`).join('');
  for (const b of ['file', 'copy', 'copySum']) $(b).disabled = !S.lines.length;
}

function renderControl() {
  $('recOn').hidden = !S.rec; $('ctl').hidden = !!S.rec; if (S.rec) return;
  const old = $('recZ').value, zs = S.zones.filter(z => S.lines.some(l => l.zone === z.id));
  $('recZ').innerHTML = zs.map(z => `<option value="${esc(z.id)}">${esc(z.name)}</option>`).join('') || '<option value="">Aucune zone comptée</option>';
  if (zs.some(z => z.id === old)) $('recZ').value = old;
  const gaps = S.lines.filter(gapOf), u = l => l.unit === 'kg' ? ' kg' : '';
  $('gapMsg').textContent = gaps.length ? 'Retourne voir le rayon, puis garde le bon chiffre.' : S.lines.some(l => l.c2 != null) ? 'Tous les écarts sont réglés.' : 'Aucune zone recomptée pour le moment.';
  $('gaps').innerHTML = gaps.map(l => `<div class="item gap"><b>${esc(l.name || l.ean)}</b><p>${esc([zoneOf(l.zone)?.name, l.reason].filter(Boolean).join(' · '))}, écart de ${signed(r3(l.c2 - l.c1))}${u(l)}${l.extra ? ', absent du premier comptage' : ''}</p><div class="acts"><button class="plain" data-keep="1" data-line="${esc(l.id)}">Garder le 1er : ${num(l.c1)}${u(l)}</button><button class="dark" data-keep="2" data-line="${esc(l.id)}">Garder le 2e : ${num(l.c2)}${u(l)}</button></div></div>`).join('');
  const prods = new Map(); for (const l of S.lines) if (S.theo[pkey(l)] != null) prods.set(pkey(l), [...(prods.get(pkey(l)) || []), l]);
  $('theoBox').hidden = !prods.size;
  $('theo').innerHTML = [...prods].map(([k, ls]) => { const q = r3(ls.reduce((a, l) => a + l.qty, 0)), d = r3(q - S.theo[k]); return `<div class="item"><div class="grow"><b>${esc(ls[0].name || ls[0].ean)}</b><small>Compté ${num(q)}${u(ls[0])} toutes zones, attendu ${num(S.theo[k])}${u(ls[0])}</small></div><span class="n${d ? ' fl' : ''}">${signed(d)}</span></div>`; }).join('');
  const ready = S.zones.filter(z => z.done);
  $('valMsg').textContent = ready.length ? 'Fais valider chaque zone finie. Toute modification ensuite annule la validation.' : 'Coche d\'abord une zone comme finie dans « Zones ».';
  $('vals').innerHTML = ready.map(z => `<div class="item"><div class="grow"><b>${esc(z.name)}</b><small>${z.ok ? `Validée${z.ok.by ? ' par ' + esc(z.ok.by) : ''} le ${new Date(z.ok.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}` : 'En attente'}</small></div>${z.ok ? '' : `<button class="dark" data-valid="${esc(z.id)}">Valider</button>`}</div>`).join('');
}

/* ---------- Saisie d'un comptage ---------- */
const FIELDS = ['ean', 'name', 'price', 'unit', 'note', 'reason'];
function keepDraft() { S.draft = { expr, flag: $('flag').checked }; for (const f of FIELDS) S.draft[f] = $(f).value; save(); }
function fillDraft() {
  for (const f of FIELDS) $(f).value = S.draft[f] || (f === 'unit' ? 'pc' : '');
  $('flag').checked = !!S.draft.flag; expr = S.draft.expr || ''; $('more').open = !!(S.draft.price || S.draft.note || S.draft.reason || S.draft.unit === 'kg');
}
function eanInfo() {
  const c = norm($('ean').value), m = $('eanMsg'); let t = '', bad = false;
  const seen = c ? (S.rec ? S.rec.lines : S.lines).filter(l => l.ean === c) : [];
  if (seen.length) t = 'Déjà compté : ' + seen.map(l => `${qtyText(l)}${l.reason ? ' (' + l.reason.toLowerCase() + ')' : ''} en ${zoneOf(l.zone)?.name}`).join(', ');
  else if (c.length >= 8 && [8, 12, 13, 14].includes(c.length) && !eanOk(c)) { t = 'Ce code semble mal recopié, vérifie les chiffres.'; bad = true; }
  else if (c.length === 13 && c[0] === '2') t = 'Code interne au magasin (souvent poids variable) : il peut changer d\'une étiquette à l\'autre.';
  m.textContent = t; m.hidden = !t; m.classList.toggle('bad', bad);
}
let autoName = '';
function onEan() {
  const c = norm($('ean').value), k = S.known[c];
  // Un nom rempli automatiquement ne doit pas rester quand le code change
  if (autoName && $('name').value === autoName) { $('name').value = ''; $('price').value = ''; $('unit').value = 'pc'; }
  autoName = '';
  if (k) {
    if (!$('name').value) $('name').value = autoName = k.name;
    if (k.price != null && !$('price').value) $('price').value = String(k.price).replace('.', ',');
    $('unit').value = k.unit;
  } else if (eanOk(c)) lookup(c);
  eanInfo(); keepDraft();
}
// Nom du produit via Open Food Facts quand il y a du réseau ; sans effet sinon
async function lookup(c) {
  if (c[0] === '2' || !navigator.onLine || self !== top) return;
  try {
    const r = await fetch(`https://world.openfoodfacts.org/api/v2/product/${c}.json?fields=product_name_fr,product_name,brands,quantity`, { signal: AbortSignal.timeout(6000), referrerPolicy: 'no-referrer' });
    const p = (await r.json()).product, n = p && (p.product_name_fr || p.product_name);
    if (n && norm($('ean').value) === c && !$('name').value) { $('name').value = autoName = [n, p.brands?.split(',')[0], p.quantity].filter(Boolean).join(' ').slice(0, 120); keepDraft(); }
  } catch {}
}
function press(k) {
  if (k === 'C') expr = '';
  else if (k === '⌫') expr = expr.slice(0, -1);
  else if (k === 'ok') return submit();
  else if (/[×+]/.test(k)) { if (/\d$/.test(expr)) expr += k; else if (/[×+]$/.test(expr)) expr = expr.slice(0, -1) + k; }
  else if (k === ',') { const t = expr.split(/[×+]/).pop(); if (/^\d+$/.test(t)) expr += k; }
  else if (expr.length < 40) { const t = expr.split(/[×+]/).pop(); if (t === '0') expr = expr.slice(0, -1); if (t.length < 7) expr += k; }
  renderQty(); keepDraft();
}
async function submit() {
  const ean = norm($('ean').value), name = $('name').value.trim(), unit = $('unit').value, qty = calc(expr), price = parsePrice($('price').value);
  if (!zoneOf(S.cur)) { toast('Choisis d\'abord une zone'); return go('zones'); }
  if (!ean && !name) return toast('Scanne un code ou écris un nom');
  if (qty === null) return toast(expr ? 'Le calcul n\'est pas fini' : 'Indique la quantité');
  if (unit === 'pc' && !Number.isInteger(qty)) return toast('Une quantité à virgule se compte en kilos');
  if (Number.isNaN(price)) return toast('Le prix n\'est pas valide');
  const note = $('note').value.trim(), flag = $('flag').checked, reason = $('reason').value;
  const same = (S.rec ? S.rec.lines : S.lines).find(l => l.zone === S.cur && sameLine(l, { ean, name, unit, reason }));
  let mode = 'new';
  if (same) {
    const u = unit === 'kg' ? ' kg' : '';
    mode = await ask(`<h2>${esc(name || same.name || ean)}</h2><p>Déjà ${esc(qtyText(same))} ${S.rec ? 'dans ce recomptage' : 'dans cette zone'}.</p>`, [['add', `Ajouter : ${num(r3(same.qty + qty))}${u} en tout`, 'red'], ['set', `Remplacer par ${num(qty)}${u}`, 'dark'], ['', 'Annuler', 'plain']]);
    if (!mode) return;
  }
  const z = zoneOf(S.cur), reopened = z.done && !S.rec;
  change(`${name || ean} : ${num(same && mode === 'add' ? r3(same.qty + qty) : qty)}${unit === 'kg' ? ' kg' : ''}${reopened ? ', zone rouverte' : ''}`, () => {
    const at = Date.now();
    const into = S.rec ? S.rec.lines : S.lines;
    if (same) {
      const l = into.splice(into.indexOf(same), 1)[0];
      delete l.c1; delete l.c2; delete l.by2; delete l.settled; delete l.extra; // l'ancien recomptage ne vaut plus
      Object.assign(l, { qty: mode === 'add' ? r3(l.qty + qty) : qty, expr: mode === 'add' ? l.expr + '+' + expr : expr, name: name || l.name, price: price ?? l.price, note: [...new Set([l.note, note].filter(Boolean))].join(' ; '), flag: l.flag || flag, at });
      into.push(l);
    } else into.push({ id: uid(), zone: S.cur, ean, name, qty, expr, unit, price, note, reason, flag, at });
    if (ean && (name || price != null)) S.known[ean] = { name: name || S.known[ean]?.name || '', price: price ?? S.known[ean]?.price ?? null, unit };
    if (!S.rec) { z.done = false; z.ok = null; }
    S.draft = {}; autoName = ''; fillDraft();
  });
  document.querySelector('main').scrollTop = 0;
}
async function edit(id) {
  if (S.rec?.lines.some(x => x.id === id)) {
    const r = S.rec.lines.find(x => x.id === id);
    if (await ask(`<h2>${esc(r.name || r.ean)}</h2><p>Recompté : ${esc(qtyText(r))} (${esc(r.expr)})</p>`, [['del', 'Supprimer ce recomptage', 'red'], ['', 'Fermer', 'plain']])) change('Recomptage supprimé', () => S.rec.lines = S.rec.lines.filter(x => x.id !== id));
    return;
  }
  const l = S.lines.find(x => x.id === id); if (!l) return;
  if (hidden(l)) return toast('Quantité cachée pendant le recomptage');
  const theo = S.theo[pkey(l)];
  const v = await ask(`<h2>${esc(l.name || l.ean)}</h2>${bars(l.ean)}<small>Compté ${esc(l.expr)}, le ${new Date(l.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}${l.c2 != null ? `. 1er comptage ${num(l.c1)}, 2e ${num(l.c2)}${l.by2 ? ' par ' + esc(l.by2) : ''}` : ''}</small>
    <label>Quantité (${l.unit === 'kg' ? 'kilos' : 'pièces'})<input id="eQ" value="${String(l.qty).replace('.', ',')}" inputmode="decimal" required pattern="${l.unit === 'kg' ? '\\d+(,\\d{1,3})?' : '\\d+'}"></label>
    <label>Produit<input id="eN" value="${esc(l.name)}" maxlength="120"></label>
    <label>Code-barres<input id="eC" value="${esc(l.ean)}" inputmode="numeric" maxlength="14"></label>
    <label>Prix unitaire (€)<input id="eP" value="${l.price == null ? '' : String(l.price).replace('.', ',')}" inputmode="decimal" pattern="\\d+([.,]\\d{1,3})?"></label>
    <label>Zone<select id="eZ">${S.zones.map(z => `<option value="${esc(z.id)}"${z.id === l.zone ? ' selected' : ''}>${esc(z.name)}</option>`).join('')}</select></label>
    <label>Motif<select id="eM">${reasonOpts(l.reason)}</select></label>
    <label>Stock attendu par le magasin, toutes zones<input id="eT" value="${theo == null ? '' : fr(theo)}" inputmode="decimal" pattern="\\d+([.,]\\d{1,3})?"></label>
    <label>Remarque<input id="eR" value="${esc(l.note)}" maxlength="200"></label>
    <label class="check"><input type="checkbox" id="eF"${l.flag ? ' checked' : ''}> À vérifier plus tard</label>`, [['ok', 'Enregistrer', 'red'], ['del', 'Supprimer', 'plain'], ['', 'Fermer', 'plain']]);
  if (v === 'del') return change('Ligne supprimée', () => { unvalidate(l.zone); S.lines = S.lines.filter(x => x.id !== id); });
  if (v !== 'ok') return;
  const name = $('eN').value.trim(), ean = norm($('eC').value);
  if (!name && !ean) return toast('Il faut un nom ou un code : rien n\'a été modifié');
  if (S.rec && $('eZ').value === S.rec.zone) return toast('Cette zone est en cours de recomptage');
  change('Ligne modifiée', () => {
    const q = +$('eQ').value.replace(',', '.'), t = S.lines.find(x => x.id === id);
    if (q !== t.qty) { t.expr = $('eQ').value; if (t.c2 != null) t.settled = true; }
    unvalidate(t.zone); unvalidate($('eZ').value);
    Object.assign(t, { qty: q, name, ean, price: parsePrice($('eP').value), zone: $('eZ').value, note: $('eR').value.trim(), reason: $('eM').value, flag: $('eF').checked });
    const th = parsePrice($('eT').value); if (th == null) delete S.theo[pkey(t)]; else S.theo[pkey(t)] = th;
    if (ean) S.known[ean] = { name, price: t.price, unit: t.unit };
  });
}

/* ---------- Recomptage, écarts, validation ---------- */
const reasonOpts = v => ['', ...REASONS].map(r => `<option value="${r}"${r === (v || '') ? ' selected' : ''}>${r || 'Aucun'}</option>`).join('');
$('reason').innerHTML = reasonOpts('');
$('briefL').innerHTML = BRIEF.map((q, i) => `<label>${q}<input id="b${i}" data-b="${i}" maxlength="200"></label>`).join('');
const fillBrief = () => BRIEF.forEach((_, i) => $('b' + i).value = S.brief[i] || '');
$('briefL').oninput = e => { S.brief[e.target.dataset.b] = e.target.value; save(); };
const busy = () => S.rec && (toast('Termine ou abandonne d\'abord le recomptage'), true);
$('recForm').onsubmit = async e => {
  e.preventDefault(); const zone = $('recZ').value, by = $('recBy').value.trim(); if (!zoneOf(zone)) return toast('Compte d\'abord une zone');
  if (S.lines.some(l => l.zone === zone && gapOf(l))) return toast('Tranche d\'abord les écarts de cette zone');
  if ((S.draft.expr || S.draft.ean || S.draft.name) && !await ask('<h2>Saisie en cours</h2><p>Le comptage non enregistré sera effacé.</p>', [['ok', 'Continuer', 'red'], ['', 'Annuler', 'plain']])) return;
  change('Recomptage commencé', () => { S.rec = { zone, by, lines: [] }; S.cur = zone; S.draft = {}; autoName = ''; fillDraft(); });
  go('compter');
};
$('recStop').onclick = async () => { if (await ask('<h2>Abandonner le recomptage ?</h2><p>Le premier comptage reste inchangé.</p>', [['ok', 'Abandonner', 'red'], ['', 'Continuer', 'plain']])) change('Recomptage abandonné', () => { S.rec = null; S.draft = {}; fillDraft(); }); };
$('recEnd').onclick = async () => {
  const { zone, by, lines } = S.rec, mine = S.lines.filter(l => l.zone === zone), left = mine.filter(l => !lines.some(r => sameLine(l, r))).length;
  if (!lines.length) return toast('Rien n\'a encore été recompté');
  if (expr) return toast('Enregistre ou efface la saisie en cours');
  if (left && !await ask(`<h2>Il reste ${left} ligne${left > 1 ? 's' : ''}</h2><p>Ce qui n'est pas recompté garde sa première quantité. Si un produit n'est plus en rayon, recompte-le à 0.</p>`, [['ok', 'Terminer quand même', 'red'], ['', 'Continuer à recompter', 'plain']])) return;
  const gap = r => mine.find(l => sameLine(l, r))?.qty !== r.qty, n = lines.filter(gap).length;
  change(n ? `${n} écart${n > 1 ? 's' : ''} à trancher` : 'Aucun écart', () => {
    for (const r of lines) {
      let l = mine.find(x => sameLine(x, r));
      if (!l) { l = { ...r, id: uid(), qty: 0, expr: '0', extra: true }; S.lines.push(l); }
      else { l.note = [...new Set([l.note, r.note].filter(Boolean))].join(' ; '); l.flag ||= r.flag; }
      Object.assign(l, { c1: l.qty, c2: r.qty, expr2: r.expr, by2: by, settled: l.qty === r.qty });
    }
    unvalidate(zone); S.rec = null; S.draft = {}; fillDraft(); view = 'controle';
  });
  document.querySelector('main').scrollTop = 0;
};
function keep(id, n) {
  change('Écart réglé', () => { const l = S.lines.find(x => x.id === id); if (n === '2') { l.qty = l.c2; l.expr = l.expr2; } else l.qty = l.c1; l.settled = true; unvalidate(l.zone); });
}
async function validate(id) {
  if (S.lines.some(l => l.zone === id && gapOf(l))) return toast('Tranche d\'abord les écarts de cette zone');
  const ls = S.lines.filter(l => l.zone === id), f = ls.filter(l => l.flag).length;
  if (await ask(`<h2>Valider ${esc(zoneOf(id).name)}</h2><p>${ls.length} ligne${ls.length > 1 ? 's' : ''}, ${qtySum(ls)}${f ? `, dont ${f} à vérifier` : ''}.</p><label>Nom du responsable<input id="vN" maxlength="40"></label>`, [['ok', 'Valider la zone', 'red'], ['', 'Annuler', 'plain']]))
    change('Zone validée', () => zoneOf(id).ok = { by: $('vN').value.trim(), at: Date.now() });
}

/* ---------- Zones ---------- */
function addZone(name) {
  name = name.trim(); if (!name || busy()) return;
  const old = S.zones.find(z => fold(z.name) === fold(name));
  if (old) { S.cur = old.id; save(); return go('compter'); }
  const first = !S.zones.length;
  change(`Zone « ${name} » ajoutée`, () => { const z = { id: uid(), name, done: false }; S.zones.push(z); if (first) S.cur = z.id; });
  if (first) go('compter');
}
async function editZone(id) {
  if (busy()) return;
  const z = zoneOf(id), n = S.lines.filter(l => l.zone === id).length;
  const v = await ask(`<h2>Modifier la zone</h2><label>Nom<input id="zN" value="${esc(z.name)}" maxlength="60" required></label>`, [['ok', 'Enregistrer', 'red'], ['del', n ? `Supprimer avec ses ${n} ligne${n > 1 ? 's' : ''}` : 'Supprimer', 'plain'], ['', 'Fermer', 'plain']]);
  const name = v === 'ok' && $('zN').value.trim();
  if (name) change('Zone renommée', () => zoneOf(id).name = name);
  if (v === 'del') change('Zone supprimée', () => { S.zones = S.zones.filter(x => x.id !== id); S.lines = S.lines.filter(l => l.zone !== id); if (S.cur === id) S.cur = null; });
}

/* ---------- Export ---------- */
const HEAD = ['Zone', 'Code-barres', 'Produit', 'Quantité', 'Unité', 'Motif', 'Détail du comptage', '1er comptage', '2e comptage', 'Recompté par', 'Stock attendu (toutes zones)', 'Zone validée par', 'Prix unitaire', 'Valeur', 'À vérifier', 'Remarque', 'Date'];
const fr = n => n == null ? '' : String(n).replace('.', ',');
const safe = s => (/^[=+\-@]/.test(s) ? "'" : '') + String(s).replace(/[\t\r\n]+/g, ' ');
function table(code) {
  const order = new Map(S.zones.map((z, i) => [z.id, i]));
  return [HEAD, ...[...S.lines].sort((a, b) => order.get(a.zone) - order.get(b.zone) || a.at - b.at).map(l => [safe(zoneOf(l.zone)?.name ?? ''), code(l.ean), safe(l.name), fr(l.qty), l.unit === 'kg' ? 'kg' : 'pièce', l.reason || '', l.expr, fr(l.c1), fr(l.c2), safe(l.by2 || ''), fr(S.theo[pkey(l)]), safe(zoneOf(l.zone)?.ok ? zoneOf(l.zone).ok.by || 'oui' : ''), fr(l.price), l.price == null ? '' : fr(Math.round(l.price * l.qty * 100) / 100), l.flag ? 'oui' : '', safe(l.note), new Date(l.at).toLocaleString('fr-FR')])];
}
// ="…" empêche Excel d'afficher les codes en 3,25E+12
const csv = () => '\ufeff' + table(c => c ? `="${c}"` : '').map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(';')).join('\r\n');
function summary() {
  const fl = S.lines.filter(l => l.flag), v = S.lines.filter(l => l.price != null);
  return [`Inventaire du ${new Date().toLocaleDateString('fr-FR')}`, `${S.lines.length} lignes, ${qtySum(S.lines)}`, ...(v.length ? [`Valeur des lignes avec prix : ${eur(value(v))}`] : []), '', ...S.zones.map(z => `${z.ok ? '[validé]' : z.done ? '[fini]' : '[à finir]'} ${z.name} : ${qtySum(S.lines.filter(l => l.zone === z.id))}`), ...(S.lines.some(gapOf) ? ['', 'Écarts à trancher :', ...S.lines.filter(gapOf).map(l => `- ${l.name || l.ean} (${zoneOf(l.zone)?.name}) : 1er ${num(l.c1)}, 2e ${num(l.c2)}`)] : []), ...(fl.length ? ['', 'À vérifier :', ...fl.map(l => `- ${l.name || l.ean} (${zoneOf(l.zone)?.name}) : ${qtyText(l)}${l.note ? ', ' + l.note : ''}`)] : [])].join('\n');
}
async function copy(t) {
  try { await navigator.clipboard.writeText(t); toast('Copié, tu peux coller'); }
  catch { await ask(`<h2>Copie à la main</h2><p>Appuie longuement, puis « Tout sélectionner » et « Copier ».</p><textarea rows="10" style="width:100%" readonly>${esc(t)}</textarea>`, [['', 'Fermer', 'plain']]); }
}
let dl = null; // enregistrement de fichier fourni par l'hébergeur quand la page est dans un cadre
if (self !== top) { $('file').hidden = true; window.claude?.use?.('downloads').then(d => { dl = d; $('file').hidden = !d; }).catch(() => {}); }
$('file').onclick = async () => {
  const d = new Date(), filename = `inventaire-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.csv`;
  const blob = new Blob([csv()], { type: 'text/csv;charset=utf-8' });
  try {
    if (dl) return void await dl.save({ filename, data: blob });
    const f = new File([blob], filename, { type: 'text/csv' });
    if (matchMedia('(pointer:coarse)').matches && navigator.canShare?.({ files: [f] })) return void await navigator.share({ files: [f] });
  } catch (e) { if (e.name === 'AbortError') return; if (dl) return toast('Fichier non enregistré. Utilise « Copier le tableau ».'); }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
};
$('copy').onclick = () => copy(table(c => c).map(r => r.join('\t')).join('\n'));
$('copySum').onclick = () => copy(summary());
$('reset').onclick = async () => {
  if (await ask(`<h2>Effacer cet inventaire ?</h2><p>${S.lines.length} lignes et ${S.zones.length} zones seront effacées. Les noms de produits restent connus.</p>`, [['yes', 'Tout effacer', 'red'], ['', 'Garder', 'plain']]))
    change('Inventaire effacé', () => { S = { ...blank(), known: S.known }; fillDraft(); fillBrief(); view = 'zones'; });
};

/* ---------- Scanner ---------- */
let zx, stream, scanning = 0;
const loadZx = () => zx ??= new Promise((ok, ko) => { const s = document.createElement('script'); s.src = 'zxing.js'; s.onload = () => ok(window.ZXing); s.onerror = () => { zx = null; ko(Error('zxing')); }; document.head.append(s); });
let native; // détecteur intégré (Android), sinon bibliothèque ZXing (iPhone)
async function detector() {
  if (native === undefined) try { native = (await BarcodeDetector.getSupportedFormats()).includes('ean_13') ? new BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a'] }) : null; } catch { native = null; }
  return native;
}
async function decode(cv) {
  const d = await detector();
  if (d) try { const c = (await d.detect(cv)).map(r => r.rawValue).find(eanOk); if (c) return c; } catch {}
  const Z = await loadZx(), r = new Z.MultiFormatReader(), F = Z.BarcodeFormat;
  r.setHints(new Map([[Z.DecodeHintType.POSSIBLE_FORMATS, [F.EAN_13, F.EAN_8, F.UPC_A]], [Z.DecodeHintType.TRY_HARDER, true]]));
  try { const c = r.decode(new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(cv)))).getText(); return eanOk(c) ? c : null; } catch { return null; }
}
function paint(src, sx, sy, sw, sh, max, turn) {
  const k = Math.min(1, max / Math.max(sw, sh)), w = Math.round(sw * k), h = Math.round(sh * k), cv = document.createElement('canvas');
  cv.width = turn ? h : w; cv.height = turn ? w : h;
  const x = cv.getContext('2d', { willReadFrequently: true });
  if (turn) { x.translate(h, 0); x.rotate(Math.PI / 2); }
  x.drawImage(src, sx, sy, sw, sh, 0, 0, w, h); return cv;
}
function gotCode(c) { closeCam(); $('ean').value = c; navigator.vibrate?.(80); onEan(); toast('Code lu : ' + norm(c)); }
function closeCam() { scanning++; stream?.getTracks().forEach(t => t.stop()); stream = null; $('video').srcObject = null; if ($('cam').open) $('cam').close(); }
async function openCam() {
  // Dans un cadre (lien Claude) la caméra en direct est bloquée : on passe par l'appareil photo
  if (self !== top || !navigator.mediaDevices?.getUserMedia) return $('photo').click();
  const me = ++scanning; $('camMsg').textContent = 'Place le code-barres dans le cadre'; $('torch').hidden = true; $('cam').showModal();
  try {
    const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } });
    if (me !== scanning) return s.getTracks().forEach(t => t.stop());
    stream = s; const v = $('video'), t = s.getVideoTracks()[0]; v.srcObject = s; await v.play();
    if (t.getCapabilities?.().torch) { let on = false; $('torch').hidden = false; $('torch').onclick = () => t.applyConstraints({ advanced: [{ torch: on = !on }] }).catch(() => {}); }
    let prev = null;
    while (me === scanning) {
      const w = v.videoWidth, h = v.videoHeight;
      if (w) { const c = await decode(paint(v, w * .05, h * .2, w * .9, h * .6, 1000)); if (me !== scanning) return; if (c && c === prev) return gotCode(c); if (c) prev = c; }
      await new Promise(r => setTimeout(r, 90));
    }
  } catch { if (me === scanning) $('camMsg').textContent = 'La caméra n\'est pas disponible. Prends une photo du code, ou tape les chiffres.'; }
}
$('scan').onclick = openCam; $('camClose').onclick = closeCam; $('cam').onclose = () => stream && closeCam(); $('cam').oncancel = closeCam;
$('photoBtn').onclick = () => $('photo').click();
$('photo').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  closeCam(); toast('Lecture de la photo…');
  const img = new Image(), url = URL.createObjectURL(f);
  try {
    img.src = url; await img.decode(); const w = img.naturalWidth, h = img.naturalHeight;
    for (const [z, max] of [[1, 1600], [1, 900], [.6, 1400], [.35, 1000]]) for (const turn of [false, true]) {
      const c = await decode(paint(img, w * (1 - z) / 2, h * (1 - z) / 2, w * z, h * z, max, turn));
      if (c) return gotCode(c);
    }
    toast('Code non lu. Rapproche-toi, bien à plat, ou tape les chiffres.');
  } catch { toast('Photo illisible. Tape les chiffres du code.'); } finally { URL.revokeObjectURL(url); }
};

/* ---------- Événements ---------- */
$('pad').innerHTML = ['7', '8', '9', '⌫', '4', '5', '6', '×', '1', '2', '3', '+', 'C', '0', ','].map(k => `<button type="button" data-k="${k}"${/\d/.test(k) ? '' : ' class="op"'}${k === '⌫' ? ' aria-label="Effacer le dernier chiffre"' : k === 'C' ? ' aria-label="Effacer la quantité"' : ''}>${k}</button>`).join('') + '<button type="button" data-k="00">00</button><button type="button" data-k="ok" class="red">Enregistrer</button>';
$('pad').onclick = e => { const k = e.target.dataset.k; if (k === '00') { if (/[1-9]\d*$/.test(expr)) { press('0'); press('0'); } } else if (k) press(k); };
$('form').onsubmit = e => { e.preventDefault(); document.activeElement.blur(); };
$('ean').oninput = onEan; $('name').oninput = $('price').oninput = $('note').oninput = $('unit').onchange = $('reason').onchange = $('flag').onchange = keepDraft;
$('zoneForm').onsubmit = e => { e.preventDefault(); const n = $('zoneNew').value; $('zoneNew').value = ''; addZone(n); };
$('zoneBtn').onclick = () => go('zones');
$('q').oninput = $('fz').onchange = $('ff').onchange = () => { shown = 100; renderList(); };
$('moreLines').onclick = () => { shown += 100; renderList(); };
document.addEventListener('click', e => {
  const d = e.target.closest('[data-go],[data-edit],[data-zone],[data-zedit],[data-preset],[data-keep],[data-valid],[data-pick]')?.dataset; if (!d) return;
  if (d.go) go(d.go); else if (d.edit) edit(d.edit); else if (d.keep) keep(d.line, d.keep); else if (d.valid) validate(d.valid);
  else if (d.pick) { const l = S.lines.find(x => x.id === d.pick); autoName = ''; S.draft = { ean: l.ean, name: l.name, unit: l.unit, reason: l.reason, expr: '' }; fillDraft(); save(); render(); document.querySelector('main').scrollTop = 0; } else if (d.zedit) editZone(d.zedit); else if (d.preset) addZone(d.preset);
  else if (d.zone) { if (S.rec && d.zone !== S.cur && busy()) return; S.cur = d.zone; save(); go('compter'); }
});
$('zoneList').onchange = e => { const z = zoneOf(e.target.dataset.done); if (!z) return; if (busy()) return render(); change(z.done ? 'Zone rouverte' : 'Zone finie', () => { z.done = !z.done; z.ok = null; }); };
document.addEventListener('keydown', e => { // clavier physique
  if (view !== 'compter' || document.querySelector('dialog[open]') || e.ctrlKey || e.metaKey || e.altKey || /INPUT|SELECT|BUTTON|SUMMARY/.test(e.target.tagName)) return;
  const k = { '*': '×', x: '×', '.': ',', Backspace: '⌫', Enter: 'ok' }[e.key] || e.key;
  if (/^([\d×+,⌫]|ok)$/.test(k)) { e.preventDefault(); press(k); }
});
window.addEventListener('storage', e => { if (e.key === KEY) { load(); fillDraft(); fillBrief(); render(); } });
document.addEventListener('visibilitychange', () => document.hidden && closeCam());

load(); fillDraft(); fillBrief(); if (!S.zones.length) view = 'zones'; save(); render();
if (self === top) { navigator.storage?.persist?.(); navigator.serviceWorker?.register('sw.js').catch(() => {}); }
