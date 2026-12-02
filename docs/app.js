/* Giveaway Scanner – frontend. Funguje na GitHub Pages (statický JSON)
 * i v lokálním .exe (navíc endpoint api/refresh pro okamžité přeskenování). */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const STORAGE_KEY = 'giveaway-scanner-v2';
  const STORE_ORDER = ['steam', 'epic', 'gog', 'itch', 'ubisoft', 'ea', 'battlenet', 'prime',
                       'humble', 'fanatical', 'indiegala', 'gmg', 'other'];

  let data = null;
  const state = loadState();

  function loadState() {
    const defaults = { stores: [], type: 'game', minworth: '0', sort: 'worth', search: '',
                       hideClaimed: false, claimed: {} };
    try {
      return Object.assign(defaults, JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'));
    } catch { return defaults; }
  }
  function saveState() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* private mode */ }
  }

  // ------------------------------------------------------------------ helpers
  const fmtUsd = (n) => '$' + Math.round(n).toLocaleString('cs-CZ');

  function relTime(iso) {
    const diff = (Date.now() - new Date(iso).getTime()) / 60000;
    if (diff < 1) return 'právě teď';
    if (diff < 60) return `před ${Math.round(diff)} min`;
    if (diff < 60 * 24) return `před ${Math.round(diff / 60)} h`;
    return `před ${Math.round(diff / 1440)} dny`;
  }

  function countdown(iso) {
    const ms = new Date(iso).getTime() - Date.now();
    if (ms <= 0) return null;
    const h = Math.floor(ms / 3600000);
    const d = Math.floor(h / 24);
    if (d >= 1) return `${d} d ${h % 24} h`;
    const m = Math.floor((ms % 3600000) / 60000);
    return `${h} h ${m} min`;
  }

  const fmtDate = (iso) => new Date(iso).toLocaleString('cs-CZ',
    { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });

  const itemKey = (it) => `${it.store}|${it.title.toLowerCase()}`;

  function safeUrl(url) {
    try {
      const u = new URL(url, location.href);
      return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : '#';
    } catch { return '#'; }
  }

  // ------------------------------------------------------------------ data
  async function load(forceRescan = false) {
    const btn = $('refresh');
    btn.disabled = true;
    btn.textContent = forceRescan ? 'Skenuji…' : 'Načítám…';
    try {
      let json = null;
      if (forceRescan) {
        // Lokální .exe umí přeskenovat zdroje okamžitě; na GitHub Pages endpoint neexistuje.
        try {
          const r = await fetch('api/refresh', { method: 'POST' });
          if (r.ok) json = await r.json();
        } catch { /* statický hosting */ }
      }
      if (!json) {
        const r = await fetch('data/giveaways.json?t=' + Date.now(), { cache: 'no-store' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        json = await r.json();
      }
      data = json;
      $('error').hidden = true;
      render();
    } catch (e) {
      $('error').hidden = false;
      $('error').textContent = 'Nepodařilo se načíst data: ' + e.message + '. Zkus to za chvíli znovu.';
    } finally {
      btn.disabled = false;
      btn.textContent = '↻ Aktualizovat';
    }
  }

  // ------------------------------------------------------------------ render
  function render() {
    if (!data) return;
    const all = data.items || [];
    const active = all.filter((i) => i.status === 'active' && (!i.end || new Date(i.end) > new Date()));
    const upcoming = all.filter((i) => i.status === 'upcoming');

    $('updated').textContent = `Data aktualizována ${relTime(data.generated_at)} (${fmtDate(data.generated_at)}) · ${
      (data.sources || []).filter((s) => s.ok).length}/${(data.sources || []).length} zdrojů OK`;

    // typ + hodnota jako základ pro počty na čipech
    const base = active.filter((i) =>
      (state.type === 'all' || i.type === state.type) && (i.worth_usd || 0) >= Number(state.minworth));
    renderChips(base);

    const q = state.search.trim().toLowerCase();
    let list = base.filter((i) =>
      (!state.stores.length || state.stores.includes(i.store)) &&
      (!q || i.title.toLowerCase().includes(q) || i.store_name.toLowerCase().includes(q)) &&
      (!state.hideClaimed || !state.claimed[itemKey(i)]));

    const sorters = {
      worth: (a, b) => (b.worth_usd || 0) - (a.worth_usd || 0),
      end: (a, b) => (a.end || '9999').localeCompare(b.end || '9999'),
      title: (a, b) => a.title.localeCompare(b.title, 'cs'),
      store: (a, b) => STORE_ORDER.indexOf(a.store) - STORE_ORDER.indexOf(b.store) || (b.worth_usd - a.worth_usd),
    };
    list.sort(sorters[state.sort] || sorters.worth);

    $('stat-count').textContent = list.length;
    $('stat-worth').textContent = fmtUsd(list.reduce((s, i) => s + (i.worth_usd || 0), 0));
    $('stat-stores').textContent = new Set(list.map((i) => i.store_name)).size;

    const box = $('games');
    box.replaceChildren(...list.map((i) => card(i)));
    if (!list.length) {
      box.innerHTML = '<div class="empty"><div>🕹️</div><h3>Nic tu není</h3>' +
        '<p>Zkus upravit filtry nebo se vrať později – nabídky se rychle mění.</p></div>';
    }

    $('upcoming-wrap').hidden = !upcoming.length;
    $('upcoming').replaceChildren(...upcoming.map((i) => card(i)));

    $('sources').replaceChildren(...(data.sources || []).map((s) => {
      const el = document.createElement('span');
      el.className = 'src ' + (s.ok ? 'ok' : 'fail');
      el.textContent = s.ok ? `${s.name}: ${s.count}` : `${s.name}: nedostupné`;
      if (!s.ok && s.error) el.title = s.error;
      return el;
    }));
  }

  function renderChips(items) {
    const counts = {};
    const names = {};
    for (const i of items) {
      counts[i.store] = (counts[i.store] || 0) + 1;
      names[i.store] = i.store === 'other' ? 'Ostatní' : i.store_name;
    }
    const stores = Object.keys(counts).sort((a, b) => STORE_ORDER.indexOf(a) - STORE_ORDER.indexOf(b));
    const chips = [chip('Vše', items.length, null, !state.stores.length)];
    for (const s of stores) chips.push(chip(names[s], counts[s], s, state.stores.includes(s)));
    $('store-chips').replaceChildren(...chips);
  }

  function chip(label, n, store, on) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (on ? ' on' : '');
    if (store) {
      b.dataset.store = store;
      const dot = document.createElement('span');
      dot.className = 'dot';
      b.append(dot);
    }
    b.append(label + ' ');
    const c = document.createElement('span');
    c.className = 'n';
    c.textContent = n;
    b.append(c);
    b.addEventListener('click', () => {
      if (!store) state.stores = [];
      else if (state.stores.includes(store)) state.stores = state.stores.filter((s) => s !== store);
      else state.stores = [...state.stores, store];
      saveState();
      render();
    });
    return b;
  }

  const tpl = $('card-tpl');
  function card(i) {
    const node = tpl.content.firstElementChild.cloneNode(true);
    const key = itemKey(i);
    node.dataset.store = i.store;
    if (state.claimed[key]) node.classList.add('claimed');

    const img = node.querySelector('img');
    if (i.image) {
      img.src = safeUrl(i.image);
      img.addEventListener('error', () => img.classList.add('broken'));
    } else img.classList.add('broken');

    node.querySelector('.store-badge').textContent = i.store_name;
    node.querySelector('.type-badge').hidden = i.type !== 'dlc';
    node.querySelector('h3').textContent = i.title;

    const worth = node.querySelector('.worth');
    worth.textContent = i.worth || '';
    if (i.status === 'upcoming') node.querySelector('.free').textContent = 'BRZY ZDARMA';

    const when = node.querySelector('.when');
    if (i.status === 'upcoming' && i.start) {
      when.textContent = `Zdarma od ${fmtDate(i.start)}`;
    } else if (i.end) {
      const left = countdown(i.end);
      when.textContent = left ? `⏱ Končí za ${left} (${fmtDate(i.end)})` : 'Skončilo';
      if (new Date(i.end) - Date.now() < 48 * 3600000) when.classList.add('soon');
    } else {
      when.textContent = 'Konec akce neuveden';
    }

    node.querySelector('.desc').textContent = i.description || '';

    const claim = node.querySelector('.claim');
    claim.href = safeUrl(i.url);
    claim.textContent = i.status === 'upcoming' ? 'Zobrazit v obchodě ↗' : `Získat (${i.store_name}) ↗`;

    node.querySelector('.own').addEventListener('click', () => {
      if (state.claimed[key]) delete state.claimed[key];
      else state.claimed[key] = Date.now();
      saveState();
      render();
    });

    const via = node.querySelector('.via');
    via.append('Zdroj: ');
    (i.sources || []).forEach((s, idx) => {
      if (idx) via.append(' · ');
      const a = document.createElement('a');
      a.href = safeUrl(s.url);
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = s.name;
      via.append(a);
    });
    return node;
  }

  // ------------------------------------------------------------------ UI wiring
  function bind(id, prop, evt = 'change') {
    const el = $(id);
    if (el.type === 'checkbox') el.checked = state[prop];
    else el.value = state[prop];
    el.addEventListener(evt, () => {
      state[prop] = el.type === 'checkbox' ? el.checked : el.value;
      saveState();
      render();
    });
  }
  bind('type', 'type');
  bind('minworth', 'minworth');
  bind('sort', 'sort');
  bind('search', 'search', 'input');
  bind('hide-claimed', 'hideClaimed');
  $('refresh').addEventListener('click', () => load(true));

  load(false);
  setInterval(render, 60000); // odpočty
})();
