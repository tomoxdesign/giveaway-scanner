/* Udavač slev – frontend (PWA).
 * Funguje na GitHub Pages (statický JSON) i v lokálním .exe (navíc POST api/refresh). */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const SPRITE = 'icons/sprite.svg';
  const STORAGE_KEY = 'hry-zdarma-v4';
  const PAGE = 48;
  const PRICE_MAX = 2550;           // pozice posuvníku = „bez limitu“
  const STORE_ORDER = ['steam', 'epic', 'gog', 'playstation', 'itch', 'ubisoft', 'ea', 'battlenet', 'prime',
                       'humble', 'fanatical', 'indiegala', 'gmg', 'other'];
  const STORE_LOGOS = new Set(['steam', 'epic', 'gog', 'itch', 'ubisoft', 'ea', 'battlenet', 'humble', 'playstation']);
  const TABS = ['now', 'deals', 'soon', 'owned'];
  const DEFAULTS = {
    tab: 'now', stores: [], platform: 'all', type: 'game', search: '', hideClaimed: false, claimed: {},
    minworth: '0', sort: 'worth',                               // zdarma
    maxPrice: 0, minDiscount: '0', dealSort: 'popular',          // slevy (maxPrice 0 = bez limitu)
  };

  let data = null;
  let shown = PAGE;
  let currentList = [];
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

  const fmtCzk = (n) => Math.round(n).toLocaleString('cs-CZ') + ' Kč';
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

  const keyOf = (it) => `${it.kind}|${it.store}|${it.title.toLowerCase()}`;
  const isLiveFree = (it) => it.kind === 'free' && it.status === 'active' && (!it.end || new Date(it.end) > new Date());
  const tabKind = (tab) => (tab === 'deals' ? 'deals' : 'free');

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
      if (rescan) toast(`Aktualizováno · ${data.items.filter(isLiveFree).length} zdarma`);
      liveFallbacks(data);
    } catch (e) {
      showBanner(navigator.onLine
        ? `Nepodařilo se načíst data (${e.message}). Zkus to za chvíli znovu.`
        : 'Jsi offline. Zobrazuji naposledy uložená data.');
      if (!data) renderEmpty('i-wifi-off', 'Data nejsou k dispozici', 'Zkontroluj připojení a zkus to znovu.', 'retry');
    } finally {
      btn.classList.remove('spinning');
      btn.disabled = false;
    }
  }

  // ------------------------------------------------------------------ živé doplnění zdrojů
  /* Některé API blokují servery GitHubu, ale povolují dotazy z prohlížeče (CORS).
   * Když zdroj při sestavení selhal, stáhne si ho přímo aplikace. */
  const normTitle = (t) => t.toLowerCase().replace(/[™®©]/g, '').replace(/[^a-z0-9]+/g, '');
  const STORE_RULES = [['epic', /epic/i], ['steam', /steam/i], ['gog', /gog/i], ['itch', /itch/i],
    ['ubisoft', /ubisoft|uplay/i], ['ea', /origin|ea app/i], ['battlenet', /battle\.?net/i],
    ['humble', /humble/i], ['fanatical', /fanatical/i], ['indiegala', /indiegala/i], ['gmg', /green ?man/i]];
  const detectStore = (name) => (STORE_RULES.find(([, re]) => re.test(name)) || ['other'])[0];
  const STORE_NAMES = { epic: 'Epic Games', ubisoft: 'Ubisoft', ea: 'EA App', battlenet: 'Battle.net',
    humble: 'Humble', fanatical: 'Fanatical', indiegala: 'IndieGala', gmg: 'Green Man Gaming', itch: 'itch.io' };

  async function liveFallbacks(snapshot) {
    const src = (snapshot.sources || []).find((s) => s.name === 'CheapShark');
    if (!src || src.ok || src.live) return;
    src.live = true;
    try {
      const api = 'https://www.cheapshark.com/api/1.0/';
      const getJson = async (path) => { const r = await fetch(api + path); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };
      const stores = Object.fromEntries((await getJson('stores')).filter((s) => s.isActive).map((s) => [s.storeID, s.storeName]));
      const usd = snapshot.rates?.USD || 22;
      const existing = new Set(snapshot.items.map((i) => `${i.kind}|${i.store}|${normTitle(i.title)}`));
      const added = [];
      const best = new Map();
      const pages = [await getJson('deals?upperPrice=0&pageSize=60')];
      for (let p = 0; p < 5; p++) {
        pages.push(await getJson(`deals?onSale=1&sortBy=Deal%20Rating&pageSize=60&pageNumber=${p}`));
        await new Promise((r) => setTimeout(r, 300));
      }
      pages.flat().forEach((d, idx) => {
        const name = stores[d.storeID] || 'Jiný obchod';
        if (name === 'Steam' || name === 'GOG') return;
        const sale = Number(d.salePrice), normal = Number(d.normalPrice);
        if (!(normal > 0) || !(sale < normal)) return;
        const prev = best.get(d.gameID);
        if (!prev || sale < Number(prev.d.salePrice)) best.set(d.gameID, { d, name, rank: prev ? prev.rank : idx });
      });
      for (const { d, name, rank } of best.values()) {
        const sale = Number(d.salePrice), normal = Number(d.normalPrice);
        const kind = sale === 0 ? 'free' : 'deal';
        const store = detectStore(name);
        const key = `${kind}|${store}|${normTitle(d.title)}`;
        if (existing.has(key)) continue;
        existing.add(key);
        added.push({
          kind, title: d.title, store, store_name: store === 'other' ? name : (STORE_NAMES[store] || name),
          platform: 'pc', type: 'game', status: 'active',
          regular: '$' + normal.toFixed(2), regular_czk: Math.round(normal * usd * 10) / 10,
          price: kind === 'free' ? '' : '$' + sale.toFixed(2), price_czk: kind === 'free' ? 0 : Math.round(sale * usd * 10) / 10,
          discount: Math.round(Number(d.savings) || 100),
          image: d.steamAppID ? `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${d.steamAppID}/header.jpg` : (d.thumb || ''),
          cover: d.steamAppID ? `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${d.steamAppID}/library_600x900.jpg` : '',
          url: 'https://www.cheapshark.com/redirect?dealID=' + d.dealID,
          start: null, end: null, rank: rank * 2,
          sources: [{ name: 'CheapShark', url: 'https://www.cheapshark.com/redirect?dealID=' + d.dealID }],
        });
      }
      if (data !== snapshot) return;  // mezitím se načetla jiná data
      snapshot.items.push(...added);
      Object.assign(src, { ok: true, count: added.length, name: 'CheapShark (živě)' });
      render({ keepPage: true });
    } catch { /* zdroj zůstane označen jako nedostupný */ }
  }

  function showBanner(msg) {
    const b = $('#banner');
    b.replaceChildren(icon('i-triangle-alert'), document.createTextNode(msg));
    b.hidden = false;
  }

  // ------------------------------------------------------------------ filtrování
  function itemsForTab(tab) {
    const items = data?.items || [];
    if (tab === 'deals') return items.filter((i) => i.kind === 'deal');
    if (tab === 'soon') return items.filter((i) => i.kind === 'free' && i.status === 'upcoming');
    if (tab === 'owned') return items.filter((i) => state.claimed[keyOf(i)]);
    return items.filter(isLiveFree);
  }

  /** Filtry kromě obchodu a hledání (podle nich se počítají čipy obchodů). */
  function baseFilter(tab) {
    const deals = tab === 'deals';
    const maxPrice = Number(state.maxPrice) || 0;
    return (i) =>
      (state.platform === 'all' || i.platform === state.platform) &&
      (tab === 'owned' || state.type === 'all' || i.type === state.type) &&
      !(state.hideClaimed && tab !== 'owned' && state.claimed[keyOf(i)]) &&
      (deals
        ? (!maxPrice || i.price_czk <= maxPrice) && i.discount >= Number(state.minDiscount)
        : tab === 'owned' || (i.regular_czk || 0) >= Number(state.minworth));
  }

  const SORTERS = {
    worth: (a, b) => (b.regular_czk || 0) - (a.regular_czk || 0),
    end: (a, b) => (a.end || a.start || '9999').localeCompare(b.end || b.start || '9999'),
    title: (a, b) => a.title.localeCompare(b.title, 'cs'),
    store: (a, b) => STORE_ORDER.indexOf(a.store) - STORE_ORDER.indexOf(b.store) || (b.regular_czk - a.regular_czk),
    popular: (a, b) => (a.rank ?? 9999) - (b.rank ?? 9999) || b.discount - a.discount,
    discount: (a, b) => b.discount - a.discount || a.price_czk - b.price_czk,
    price_asc: (a, b) => a.price_czk - b.price_czk || b.discount - a.discount,
    price_desc: (a, b) => b.price_czk - a.price_czk,
    saving: (a, b) => (b.regular_czk - b.price_czk) - (a.regular_czk - a.price_czk),
  };

  // ------------------------------------------------------------------ render
  function render({ keepPage = false } = {}) {
    if (!data) return;
    if (!keepPage) shown = PAGE;
    const tab = state.tab;
    const deals = tab === 'deals';

    $('#updated').textContent = `Aktualizováno ${relTime(data.generated_at)}`;
    const okSources = (data.sources || []).filter((s) => s.ok).length;
    $('#updated').title = `${fmtDate(data.generated_at)} · ${okSources}/${(data.sources || []).length} zdrojů OK`;
    if (data.rates) $('#rates').textContent = `(EUR ${data.rates.EUR?.toFixed(2)} Kč, USD ${data.rates.USD?.toFixed(2)} Kč${data.rates_date ? ', ' + data.rates_date : ''})`;

    // záložky + počty
    for (const t of TABS) {
      const n = itemsForTab(t).filter(baseFilter(t)).length;
      $$(`[data-count="${t}"]`).forEach((el) => {
        el.textContent = !n ? '' : (n > 999 && el.closest('.tabs-bottom')) ? '999+' : n;
      });
    }
    $$('.tab').forEach((t) => {
      if (t.dataset.tab === tab) t.setAttribute('aria-current', 'page');
      else t.removeAttribute('aria-current');
    });
    $$('.platform-switch button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.platform === state.platform)));
    $('#price-quick-wrap').hidden = !deals;
    $$('#price-quick [data-max]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.max) === Number(state.maxPrice))));
    $$('#price-quick [data-disc]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.disc === state.minDiscount)));

    const base = itemsForTab(tab).filter(baseFilter(tab));
    renderChips(base);

    const q = state.search.trim().toLowerCase();
    const list = base.filter((i) =>
      (!state.stores.length || state.stores.includes(i.store)) &&
      (!q || i.title.toLowerCase().includes(q) || i.store_name.toLowerCase().includes(q)));
    list.sort(SORTERS[deals ? state.dealSort : state.sort] || SORTERS.worth);
    currentList = list;

    // souhrn
    $('#stat-count').textContent = list.length.toLocaleString('cs-CZ');
    $('#stat-count-label').textContent = deals ? 'slev' : 'nabídek';
    if (deals) {
      const avg = list.length ? list.reduce((s, i) => s + i.discount, 0) / list.length : 0;
      $('#stat-worth').textContent = `${Math.round(avg)} %`;
      $('#stat-worth-label').textContent = 'průměrná sleva';
    } else {
      $('#stat-worth').textContent = fmtCzk(list.reduce((s, i) => s + (i.regular_czk || 0), 0));
      $('#stat-worth-label').textContent = 'celková hodnota';
    }
    $('#stat-stores').textContent = new Set(list.map((i) => i.store_name)).size;

    renderList();

    $('#sources').replaceChildren(...(data.sources || []).map((s) => {
      const el = document.createElement('span');
      el.className = 'src' + (s.ok ? '' : ' fail');
      el.textContent = s.ok ? `${s.name} · ${s.count}` : `${s.name} · nedostupné`;
      if (!s.ok && s.error) el.title = s.error;
      return el;
    }));
    updateFilterBadge();
  }

  function renderList() {
    const box = $('#list');
    const list = currentList;
    if (list.length) {
      box.replaceChildren(...list.slice(0, shown).map((it, idx) => card(it, idx)));
    } else if (state.tab === 'owned' && !Object.keys(state.claimed).length) {
      renderEmpty('i-bookmark-check', 'Zatím nic', 'Co už máš, označ na kartě tlačítkem ✓ – uvidíš to tady.');
    } else if (state.tab === 'soon' && !itemsForTab('soon').length) {
      renderEmpty('i-calendar-clock', 'Žádné ohlášené hry', 'Jakmile Epic zveřejní další hry zdarma, objeví se tady.');
    } else {
      renderEmpty('i-search', 'Nic nenalezeno', 'Zkus upravit hledání nebo filtry.', 'reset');
    }
    const more = list.length - shown;
    $('#more-wrap').hidden = more <= 0;
    $('#more').textContent = `Zobrazit další (${more.toLocaleString('cs-CZ')})`;
  }

  function showMore() {
    if (shown >= currentList.length) return;
    const box = $('#list');
    const next = currentList.slice(shown, shown + PAGE);
    box.append(...next.map((it, idx) => card(it, idx)));
    shown += next.length;
    const more = currentList.length - shown;
    $('#more-wrap').hidden = more <= 0;
    $('#more').textContent = `Zobrazit další (${more.toLocaleString('cs-CZ')})`;
  }

  function renderChips(items) {
    const counts = {}, names = {};
    for (const i of items) {
      counts[i.store] = (counts[i.store] || 0) + 1;
      names[i.store] = i.store === 'other' ? 'Ostatní' : i.store_name;
    }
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
    count.textContent = n.toLocaleString('cs-CZ');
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
    const isDeal = it.kind === 'deal';
    node.dataset.store = it.store;
    node.style.animationDelay = `${Math.min(idx, 12) * 25}ms`;
    node.classList.toggle('is-owned', owned);

    const link = $('.tile-link', node);
    link.href = safeUrl(it.url);
    link.title = `${it.title} – otevřít v obchodě ${it.store_name}`;

    // obal: nejdřív obal na výšku/čtverec, při chybě široký obrázek, pak ikona
    const img = $('img', node);
    const sources = [it.cover, it.image].filter(Boolean).map(safeUrl);
    const nextImg = () => {
      const src = sources.shift();
      if (src) img.src = src; else img.classList.add('broken');
    };
    img.addEventListener('error', nextImg);
    img.addEventListener('load', () => img.classList.add('loaded'));
    nextImg();

    const badge = $('.store-badge', node);
    setIcon($('.ico', badge), storeIcon(it.store));
    $('span', badge).textContent = it.store_name;
    badge.title = it.store_name;
    $('.dlc-pill', node).hidden = it.type !== 'dlc';

    // meta řádek: platformy (PS4 · PS5) nebo obchod, + PS Plus
    const meta = $('.tile-meta', node);
    meta.textContent = (it.platforms && it.platforms.length) ? it.platforms.join(' · ') : it.store_name;
    if (it.plus) {
      const plus = document.createElement('span');
      plus.className = 'plus';
      plus.textContent = ' · PS Plus';
      meta.append(plus);
    }

    $('.tile-title', node).textContent = it.title;

    // cenovka pod obrázkem
    const disc = $('.disc', node);
    if (isDeal) {
      disc.textContent = `−${it.discount} %`;
      $('.now', node).textContent = it.price;
    } else if (it.status === 'upcoming') {
      disc.textContent = 'Brzy zdarma';
      disc.classList.add('soon');
    } else {
      disc.textContent = 'Zdarma';
      disc.classList.add('free');
    }
    $('.was', node).textContent = it.regular || '';

    // řádek pod cenou: odpočet / přepočet na Kč
    const sub = $('.tile-sub', node);
    const now = Date.now();
    if (it.status === 'upcoming' && it.start) {
      const ms = new Date(it.start) - now;
      sub.append(icon('i-calendar-clock'), ms > 0 ? `za ${duration(ms)}` : `od ${fmtDate(it.start)}`);
      sub.title = fmtDate(it.start);
    } else if (it.end) {
      const ms = new Date(it.end) - now;
      sub.append(icon('i-timer'), ms > 0 ? `končí za ${duration(ms)}` : 'akce skončila');
      sub.title = fmtDate(it.end);
      if (ms < 6 * 3600000) sub.classList.add('urgent');
      else if (ms < 48 * 3600000) sub.classList.add('warn');
    }
    if (isDeal && it.price && !/Kč/.test(it.price) && it.price_czk && !it.end) {
      sub.textContent = `≈ ${fmtCzk(it.price_czk)}`;
    }

    const own = $('.own', node);
    own.setAttribute('aria-pressed', String(owned));
    own.title = owned ? 'Odebrat z „Mám“' : 'Označit jako „Mám“';
    own.setAttribute('aria-label', own.title);
    own.addEventListener('click', () => {
      if (state.claimed[key]) delete state.claimed[key];
      else state.claimed[key] = Date.now();
      saveState();
      toast(state.claimed[key] ? `„${it.title}“ přidáno do Mám` : 'Odebráno z Mám');
      render({ keepPage: true });
    });
    return node;
  }

  function renderSkeleton() {
    $('#list').replaceChildren(...Array.from({ length: 10 }, () => {
      const c = document.createElement('div');
      c.className = 'tile skeleton';
      c.innerHTML = '<div class="tile-media"></div><div class="sk" style="width:40%"></div>' +
        '<div class="sk" style="width:85%;height:14px"></div><div class="sk" style="width:60%;height:18px"></div>';
      return c;
    }));
  }

  function renderEmpty(iconId, title, text, action = null) {
    const el = document.createElement('div');
    el.className = 'empty';
    const h = document.createElement('h3');
    h.textContent = title;
    const p = document.createElement('p');
    p.textContent = text;
    el.append(icon(iconId), h, p);
    if (action) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn btn-outline';
      b.textContent = action === 'retry' ? 'Zkusit znovu' : 'Zrušit filtry';
      b.addEventListener('click', () => (action === 'retry' ? load(true) : resetFilters(true)));
      el.append(b);
    }
    $('#list').replaceChildren(el);
    $('#more-wrap').hidden = true;
  }

  // ------------------------------------------------------------------ filtry
  function priceLabel(v) { return !v || v >= PRICE_MAX ? 'bez limitu' : `do ${Number(v).toLocaleString('cs-CZ')} Kč`; }

  function syncFilterForm() {
    for (const name of ['platform', 'type', 'minworth', 'sort', 'dealSort', 'minDiscount']) {
      const input = $(`#filters input[name="${name}"][value="${state[name]}"]`);
      if (input) input.checked = true;
    }
    $('#hide-claimed').checked = state.hideClaimed;
    $('#max-price').value = state.maxPrice || PRICE_MAX;
    $('#max-price-out').textContent = priceLabel(state.maxPrice);
    const kind = tabKind(state.tab);
    $$('#filters [data-only]').forEach((el) => { el.hidden = el.dataset.only !== kind; });
  }

  function activeFilterCount() {
    const deals = state.tab === 'deals';
    let n = (state.platform !== DEFAULTS.platform) + (state.type !== DEFAULTS.type) + (state.hideClaimed !== DEFAULTS.hideClaimed);
    if (deals) n += (Number(state.maxPrice) > 0) + (state.minDiscount !== DEFAULTS.minDiscount) + (state.dealSort !== DEFAULTS.dealSort);
    else n += (state.minworth !== DEFAULTS.minworth) + (state.sort !== DEFAULTS.sort);
    return n;
  }

  function updateFilterBadge() {
    const n = activeFilterCount();
    const badge = $('#filter-badge');
    badge.textContent = n;
    badge.hidden = !n;
  }

  function resetFilters(alsoSearchAndStores = false) {
    for (const k of ['platform', 'type', 'minworth', 'sort', 'maxPrice', 'minDiscount', 'dealSort', 'hideClaimed']) {
      state[k] = DEFAULTS[k];
    }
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
    else if (t.id === 'max-price') state.maxPrice = Number(t.value) >= PRICE_MAX ? 0 : Number(t.value);
    else if (t.name in state) state[t.name] = t.value;
    saveState();
    render();
  });
  $('#max-price').addEventListener('input', (e) => {
    $('#max-price-out').textContent = priceLabel(Number(e.target.value));
  });
  $('#open-filters').addEventListener('click', () => { syncFilterForm(); $('#filters').showModal(); });
  $('#reset-filters').addEventListener('click', () => resetFilters());
  $$('dialog.sheet').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));

  // rychlé cenové čipy (záložka Slevy)
  $('#price-quick').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.max !== undefined) state.maxPrice = Number(b.dataset.max);
    if (b.dataset.disc !== undefined) state.minDiscount = state.minDiscount === b.dataset.disc ? '0' : b.dataset.disc;
    saveState();
    render();
  });

  // platforma
  $$('.platform-switch button').forEach((b) => b.addEventListener('click', () => {
    state.platform = b.dataset.platform;
    saveState();
    render();
  }));

  // ------------------------------------------------------------------ hledání, záložky, stránkování
  const search = $('#search');
  let searchTimer;
  search.addEventListener('input', () => {
    $('#search-clear').hidden = !search.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { state.search = search.value; render(); }, 150);
  });
  $('#search-clear').addEventListener('click', () => {
    search.value = '';
    state.search = '';
    $('#search-clear').hidden = true;
    search.focus();
    render();
  });

  $$('.tab').forEach((t) => t.addEventListener('click', () => {
    if (state.tab === t.dataset.tab) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    state.tab = t.dataset.tab;
    state.stores = [];
    saveState();
    render();
    window.scrollTo({ top: 0 });
  }));

  $('#more').addEventListener('click', showMore);
  if ('IntersectionObserver' in window) {
    new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) showMore();
    }, { rootMargin: '600px' }).observe($('#more-wrap'));
  }

  $('#refresh').addEventListener('click', () => load(true));

  // ------------------------------------------------------------------ vzhled (auto / světlý / tmavý)
  const THEMES = {
    auto:  { icon: 'i-sun-moon', label: 'Vzhled: podle systému' },
    light: { icon: 'i-sun',      label: 'Vzhled: světlý' },
    dark:  { icon: 'i-moon',     label: 'Vzhled: tmavý' },
  };
  const themeBtn = $('#theme');
  const metaThemes = [...document.querySelectorAll('meta[name="theme-color"]')];
  const metaMedia = metaThemes.map((m) => m.getAttribute('media'));
  function applyTheme(theme) {
    if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
    else { theme = 'auto'; delete document.documentElement.dataset.theme; }
    // barva systémové lišty (mobil) podle zvoleného vzhledu
    metaThemes.forEach((m, i) => {
      const isDark = metaMedia[i].includes('dark');
      if (theme === 'auto') m.setAttribute('media', metaMedia[i]);
      else m.setAttribute('media', (theme === 'dark') === isDark ? 'all' : 'not all');
    });
    const t = THEMES[theme];
    themeBtn.querySelector('use').setAttribute('href', `icons/sprite.svg#${t.icon}`);
    themeBtn.setAttribute('aria-label', t.label);
    themeBtn.title = t.label;
    return theme;
  }
  let theme = 'auto';
  try { theme = localStorage.getItem('theme') || 'auto'; } catch (e) { /* soukromý režim */ }
  theme = applyTheme(theme);
  themeBtn.addEventListener('click', () => {
    const order = ['auto', 'light', 'dark'];
    theme = applyTheme(order[(order.indexOf(theme) + 1) % order.length]);
    try { if (theme === 'auto') localStorage.removeItem('theme'); else localStorage.setItem('theme', theme); } catch (e) { /* nic */ }
  });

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

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['127.0.0.1', 'localhost'].includes(location.hostname))) {
    // Když se nainstaluje nová verze service workeru, stránku jednou obnovíme,
    // aby se hned projevil nový vzhled, název i manifest.
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloaded) return;
      reloaded = true;
      location.reload();
    });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
      .then((reg) => reg.update())
      .catch(() => { /* bez SW to funguje taky */ });
  }

  // ------------------------------------------------------------------ start
  const tabParam = new URLSearchParams(location.search).get('tab');  // zkratky z manifestu
  if (TABS.includes(tabParam)) state.tab = tabParam;
  if (!TABS.includes(state.tab)) state.tab = 'now';
  syncFilterForm();
  load();
  setInterval(() => render({ keepPage: true }), 60000);         // odpočty
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && data && Date.now() - new Date(data.generated_at) > 30 * 60000) load();
  });
})();
