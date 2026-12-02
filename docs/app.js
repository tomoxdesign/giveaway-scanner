/* Hry zdarma – frontend (PWA).
 * Funguje na GitHub Pages (statický JSON) i v lokálním .exe (navíc POST api/refresh). */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const SPRITE = 'icons/sprite.svg';
  const STORAGE_KEY = 'hry-zdarma-v3';
  const STORE_ORDER = ['steam', 'epic', 'gog', 'itch', 'ubisoft', 'ea', 'battlenet', 'prime',
                       'humble', 'fanatical', 'indiegala', 'gmg', 'other'];
  const STORE_LOGOS = new Set(['steam', 'epic', 'gog', 'itch', 'ubisoft', 'ea', 'battlenet', 'humble']);
  const DEFAULTS = { tab: 'now', stores: [], type: 'game', minworth: '0', sort: 'worth',
                     search: '', hideClaimed: false, claimed: {} };

  let data = null;
  const state = loadState();

  // ------------------------------------------------------------------ storage
  function loadState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      return { ...structuredClone(DEFAULTS), ...saved, search: '' };
    } catch { return structuredClone(DEFAULTS); }
  }
  function saveState() {
    try {
      const { search, ...rest } = state;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(rest));
    } catch { /* soukromý režim */ }
  }

  // ------------------------------------------------------------------ helpers
  function icon(id) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'ico');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `${SPRITE}#${id}`);
    svg.append(use);
    return svg;
  }
  const setIcon = (svg, id) => svg.replaceChildren(icon(id).firstChild);
  const storeIcon = (store) => (STORE_LOGOS.has(store) ? `s-${store}` : 'i-store');

  const fmtUsd = (n) => '$' + Math.round(n).toLocaleString('cs-CZ');
  const fmtDate = (iso) => new Date(iso).toLocaleString('cs-CZ',
    { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });

  function relTime(iso) {
    const min = (Date.now() - new Date(iso).getTime()) / 60000;
    if (min < 1) return 'právě teď';
    if (min < 60) return `před ${Math.round(min)} min`;
    if (min < 1440) return `před ${Math.round(min / 60)} h`;
    const d = Math.round(min / 1440);
    return `před ${d} ${d === 1 ? 'dnem' : 'dny'}`;
  }

  function duration(ms) {
    const h = Math.floor(ms / 3600000);
    const d = Math.floor(h / 24);
    if (d >= 1) return `${d} d ${h % 24} h`;
    if (h >= 1) return `${h} h ${Math.floor((ms % 3600000) / 60000)} min`;
    return `${Math.max(1, Math.floor(ms / 60000))} min`;
  }

  const keyOf = (it) => `${it.store}|${it.title.toLowerCase()}`;
  const isLive = (it) => it.status === 'active' && (!it.end || new Date(it.end) > new Date());

  function safeUrl(url) {
    try {
      const u = new URL(url, location.href);
      return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : '#';
    } catch { return '#'; }
  }

  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
  }

  // ------------------------------------------------------------------ data
  async function load(rescan = false) {
    const btn = $('#refresh');
    btn.classList.add('spinning');
    btn.disabled = true;
    if (!data) renderSkeleton();
    try {
      let json = null;
      if (rescan) {
        try {  // lokální .exe umí přeskenovat zdroje hned; na GitHub Pages endpoint neexistuje
          const r = await fetch('api/refresh', { method: 'POST' });
          if (r.ok && (r.headers.get('content-type') || '').includes('json')) json = await r.json();
        } catch { /* statický hosting */ }
      }
      if (!json) {
        const r = await fetch('data/giveaways.json?t=' + Date.now(), { cache: 'no-store' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        json = await r.json();
      }
      data = json;
      $('#banner').hidden = true;
      render();
      if (rescan) toast(`Aktualizováno · ${data.items.filter(isLive).length} nabídek`);
    } catch (e) {
      showBanner(navigator.onLine
        ? `Nepodařilo se načíst data (${e.message}). Zkus to za chvíli znovu.`
        : 'Jsi offline. Zobrazuji naposledy uložená data.');
      if (!data) renderEmpty('i-wifi-off', 'Data nejsou k dispozici', 'Zkontroluj připojení a zkus to znovu.', true);
    } finally {
      btn.classList.remove('spinning');
      btn.disabled = false;
    }
  }

  function showBanner(msg) {
    const b = $('#banner');
    b.replaceChildren(icon('i-triangle-alert'), document.createTextNode(msg));
    b.hidden = false;
  }

  // ------------------------------------------------------------------ render
  function itemsForTab() {
    const items = data?.items || [];
    if (state.tab === 'soon') return items.filter((i) => i.status === 'upcoming');
    if (state.tab === 'owned') return items.filter((i) => state.claimed[keyOf(i)]);
    return items.filter(isLive);
  }

  function render() {
    if (!data) return;
    const all = data.items || [];
    const okSources = (data.sources || []).filter((s) => s.ok).length;
    $('#updated').textContent = `Aktualizováno ${relTime(data.generated_at)}`;
    $('#updated').title = `${fmtDate(data.generated_at)} · ${okSources}/${(data.sources || []).length} zdrojů OK`;

    // počty v záložkách (respektují typ a minimální hodnotu, aby seděly s výpisem)
    const passes = (i) => (state.type === 'all' || i.type === state.type) && (i.worth_usd || 0) >= Number(state.minworth);
    const counts = {
      now: all.filter((i) => isLive(i) && passes(i) && !(state.hideClaimed && state.claimed[keyOf(i)])).length,
      soon: all.filter((i) => i.status === 'upcoming' && passes(i)).length,
      owned: all.filter((i) => state.claimed[keyOf(i)]).length,
    };
    $$('[data-count]').forEach((el) => { el.textContent = counts[el.dataset.count] || ''; });
    $$('.tab').forEach((t) => {
      if (t.dataset.tab === state.tab) t.setAttribute('aria-current', 'page');
      else t.removeAttribute('aria-current');
    });

    // základ = záložka + typ + hodnota (+ skrytí vyzvednutých na hlavní záložce)
    const base = itemsForTab().filter((i) =>
      (state.type === 'all' || i.type === state.type) &&
      (i.worth_usd || 0) >= Number(state.minworth) &&
      !(state.hideClaimed && state.tab === 'now' && state.claimed[keyOf(i)]));
    renderChips(base);

    const q = state.search.trim().toLowerCase();
    const list = base.filter((i) =>
      (!state.stores.length || state.stores.includes(i.store)) &&
      (!q || i.title.toLowerCase().includes(q) || i.store_name.toLowerCase().includes(q)));

    const sorters = {
      worth: (a, b) => (b.worth_usd || 0) - (a.worth_usd || 0),
      end: (a, b) => (a.end || a.start || '9999').localeCompare(b.end || b.start || '9999'),
      title: (a, b) => a.title.localeCompare(b.title, 'cs'),
      store: (a, b) => STORE_ORDER.indexOf(a.store) - STORE_ORDER.indexOf(b.store) || (b.worth_usd - a.worth_usd),
    };
    list.sort(sorters[state.sort] || sorters.worth);

    $('#stat-count').textContent = list.length;
    $('#stat-worth').textContent = fmtUsd(list.reduce((s, i) => s + (i.worth_usd || 0), 0));
    $('#stat-stores').textContent = new Set(list.map((i) => i.store_name)).size;

    const box = $('#list');
    if (list.length) {
      box.replaceChildren(...list.map((it, idx) => card(it, idx)));
    } else if (state.tab === 'owned' && !counts.owned) {
      renderEmpty('i-bookmark-check', 'Zatím nic', 'Hry, které si vyzvedneš, označ tlačítkem ✓ – uvidíš je tady.');
    } else if (state.tab === 'soon' && !counts.soon) {
      renderEmpty('i-calendar-clock', 'Žádné ohlášené hry', 'Jakmile Epic zveřejní další hry zdarma, objeví se tady.');
    } else {
      renderEmpty('i-search', 'Nic nenalezeno', 'Zkus upravit hledání nebo filtry.', false, true);
    }

    $('#sources').replaceChildren(...(data.sources || []).map((s) => {
      const el = document.createElement('span');
      el.className = 'src' + (s.ok ? '' : ' fail');
      el.textContent = s.ok ? `${s.name} · ${s.count}` : `${s.name} · nedostupné`;
      if (!s.ok && s.error) el.title = s.error;
      return el;
    }));

    updateFilterBadge();
  }

  function renderChips(items) {
    const counts = {}, names = {};
    for (const i of items) {
      counts[i.store] = (counts[i.store] || 0) + 1;
      names[i.store] = i.store === 'other' ? 'Ostatní' : i.store_name;
    }
    // vybrané obchody, které teď nemají položky, ponecháme viditelné (aby šly odznačit)
    for (const s of state.stores) if (!counts[s]) { counts[s] = 0; names[s] = names[s] || s; }
    const stores = Object.keys(counts).sort((a, b) => STORE_ORDER.indexOf(a) - STORE_ORDER.indexOf(b));
    $('#store-chips').replaceChildren(
      chip('Vše', items.length, null, !state.stores.length),
      ...stores.map((s) => chip(names[s], counts[s], s, state.stores.includes(s))),
    );
  }

  function chip(label, n, store, on) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.setAttribute('aria-pressed', String(on));
    if (store) {
      b.dataset.store = store;
      const logo = document.createElement('span');
      logo.className = 'logo';
      logo.append(icon(storeIcon(store)));
      b.append(logo);
    }
    const name = document.createElement('span');
    name.textContent = label;
    const count = document.createElement('span');
    count.className = 'n';
    count.textContent = n;
    b.append(name, count);
    b.addEventListener('click', () => {
      if (!store) state.stores = [];
      else if (state.stores.includes(store)) state.stores = state.stores.filter((s) => s !== store);
      else state.stores = [...state.stores, store];
      saveState();
      render();
    });
    return b;
  }

  const tpl = $('#card-tpl');
  function card(it, idx) {
    const node = tpl.content.firstElementChild.cloneNode(true);
    const key = keyOf(it);
    const owned = !!state.claimed[key];
    const url = safeUrl(it.url);
    node.dataset.store = it.store;
    node.style.animationDelay = `${Math.min(idx, 12) * 25}ms`;
    node.classList.toggle('is-owned', owned);

    const media = $('.card-media', node);
    media.href = url;
    media.setAttribute('aria-label', it.title);
    const img = $('img', media);
    if (it.image) {
      img.src = safeUrl(it.image);
      img.addEventListener('error', () => img.classList.add('broken'), { once: true });
    } else img.classList.add('broken');

    const pill = $('.store-pill', node);
    setIcon($('.ico', pill), storeIcon(it.store));
    $('span', pill).textContent = it.store_name;
    $('.dlc-pill', node).hidden = it.type !== 'dlc';

    $('.card-title', node).textContent = it.title;
    $('.card-title', node).title = it.title;

    const free = $('.free-pill', node);
    free.textContent = it.status === 'upcoming' ? 'Brzy zdarma' : 'Zdarma';
    free.classList.toggle('soon', it.status === 'upcoming');
    $('.was', node).textContent = it.worth || '';

    const time = $('.card-time', node);
    const now = Date.now();
    if (it.status === 'upcoming' && it.start) {
      setIcon($('.ico', time), 'i-calendar-clock');
      const ms = new Date(it.start) - now;
      $('span', time).textContent = ms > 0 ? `Začíná za ${duration(ms)} · ${fmtDate(it.start)}` : `Od ${fmtDate(it.start)}`;
    } else if (it.end) {
      const ms = new Date(it.end) - now;
      setIcon($('.ico', time), 'i-timer');
      $('span', time).textContent = ms > 0 ? `Končí za ${duration(ms)}` : 'Akce skončila';
      time.title = fmtDate(it.end);
      if (ms < 6 * 3600000) time.classList.add('urgent');
      else if (ms < 48 * 3600000) time.classList.add('warn');
    } else {
      setIcon($('.ico', time), 'i-clock');
      $('span', time).textContent = 'Konec neuveden';
    }

    $('.card-desc', node).textContent = it.description || '';

    const claim = $('.claim', node);
    claim.href = url;
    $('span', claim).textContent = it.status === 'upcoming' ? 'Zobrazit' : 'Získat';
    claim.title = `Otevřít v obchodě ${it.store_name}`;

    const own = $('.own', node);
    own.setAttribute('aria-pressed', String(owned));
    own.title = owned ? 'Odebrat z „Mám“' : 'Označit jako „Mám“';
    own.addEventListener('click', () => {
      if (state.claimed[key]) delete state.claimed[key];
      else state.claimed[key] = Date.now();
      saveState();
      toast(state.claimed[key] ? `„${it.title}“ přidáno do Mám` : 'Odebráno z Mám');
      render();
    });

    const via = $('.card-via', node);
    via.append('Zdroj: ');
    (it.sources || []).forEach((s, i) => {
      if (i) via.append(', ');
      const a = document.createElement('a');
      a.href = safeUrl(s.url);
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = s.name;
      via.append(a);
    });
    return node;
  }

  function renderSkeleton() {
    const box = $('#list');
    box.replaceChildren(...Array.from({ length: 8 }, () => {
      const c = document.createElement('div');
      c.className = 'card skeleton';
      c.innerHTML = '<div class="card-media"></div><div class="card-body">' +
        '<div class="sk" style="width:75%;height:18px"></div><div class="sk" style="width:40%"></div>' +
        '<div class="sk" style="width:55%"></div><div class="sk" style="width:100%;height:38px;margin-top:auto"></div></div>';
      return c;
    }));
  }

  function renderEmpty(iconId, title, text, retry = false, reset = false) {
    const el = document.createElement('div');
    el.className = 'empty';
    const h = document.createElement('h3');
    h.textContent = title;
    const p = document.createElement('p');
    p.textContent = text;
    el.append(icon(iconId), h, p);
    if (retry || reset) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn btn-outline';
      b.textContent = retry ? 'Zkusit znovu' : 'Zrušit filtry';
      b.addEventListener('click', () => (retry ? load(true) : resetFilters(true)));
      el.append(b);
    }
    $('#list').replaceChildren(el);
  }

  // ------------------------------------------------------------------ filtry
  function syncFilterForm() {
    for (const name of ['type', 'minworth', 'sort']) {
      const input = $(`#filters input[name="${name}"][value="${state[name]}"]`);
      if (input) input.checked = true;
    }
    $('#hide-claimed').checked = state.hideClaimed;
  }

  function updateFilterBadge() {
    const n = (state.type !== DEFAULTS.type) + (state.minworth !== DEFAULTS.minworth) +
              (state.sort !== DEFAULTS.sort) + (state.hideClaimed !== DEFAULTS.hideClaimed);
    const badge = $('#filter-badge');
    badge.textContent = n;
    badge.hidden = !n;
  }

  function resetFilters(alsoSearchAndStores = false) {
    Object.assign(state, { type: DEFAULTS.type, minworth: DEFAULTS.minworth, sort: DEFAULTS.sort,
                           hideClaimed: DEFAULTS.hideClaimed });
    if (alsoSearchAndStores) {
      state.stores = [];
      state.search = '';
      $('#search').value = '';
      $('#search-clear').hidden = true;
    }
    syncFilterForm();
    saveState();
    render();
  }

  $('#filters').addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'hide-claimed') state.hideClaimed = t.checked;
    else if (t.name in state) state[t.name] = t.value;
    saveState();
    render();
  });
  $('#open-filters').addEventListener('click', () => { syncFilterForm(); $('#filters').showModal(); });
  $('#reset-filters').addEventListener('click', () => resetFilters());

  // zavření klepnutím na pozadí
  $$('dialog.sheet').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));

  // ------------------------------------------------------------------ hledání, záložky
  const search = $('#search');
  let searchTimer;
  search.addEventListener('input', () => {
    $('#search-clear').hidden = !search.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { state.search = search.value; render(); }, 120);
  });
  $('#search-clear').addEventListener('click', () => {
    search.value = '';
    state.search = '';
    $('#search-clear').hidden = true;
    search.focus();
    render();
  });

  $$('.tab').forEach((t) => t.addEventListener('click', () => {
    state.tab = t.dataset.tab;
    saveState();
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }));

  $('#refresh').addEventListener('click', () => load(true));

  // ------------------------------------------------------------------ PWA: instalace + offline
  let deferredPrompt = null;
  const isStandalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
                (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    $('#install').hidden = false;
  });
  if (isIos && !isStandalone) $('#install').hidden = false;

  $('#install').addEventListener('click', async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      deferredPrompt = null;
      if (outcome === 'accepted') $('#install').hidden = true;
    } else if (isIos) {
      $('#ios-install').showModal();
    }
  });
  window.addEventListener('appinstalled', () => {
    $('#install').hidden = true;
    toast('Aplikace nainstalována');
  });

  window.addEventListener('offline', () => toast('Jsi offline – zobrazuji uložená data'));
  window.addEventListener('online', () => { toast('Zpět online'); load(); });

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === '127.0.0.1' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* bez SW to funguje taky */ });
  }

  // ------------------------------------------------------------------ start
  const tabParam = new URLSearchParams(location.search).get('tab');  // zkratky z manifestu
  if (['now', 'soon', 'owned'].includes(tabParam)) state.tab = tabParam;
  syncFilterForm();
  load();
  setInterval(render, 60000);                                   // odpočty
  document.addEventListener('visibilitychange', () => {        // po návratu do aplikace načti čerstvá data
    if (!document.hidden && data && Date.now() - new Date(data.generated_at) > 30 * 60000) load();
  });
})();
