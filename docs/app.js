/* Udavač slev – frontend (PWA).
 * Funguje na GitHub Pages (statický JSON) i v lokálním .exe (navíc POST api/refresh). */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const SPRITE = 'icons/sprite.svg';
  const STORAGE_KEY = 'hry-zdarma-v4';
  const PAGE = 48;
  const STORE_ORDER = ['steam', 'epic', 'gog', 'playstation', 'xbox', 'itch', 'ubisoft', 'ea', 'battlenet', 'prime',
                       'humble', 'fanatical', 'indiegala', 'gmg', 'other'];
  const STORE_LOGOS = new Set(['steam', 'epic', 'gog', 'itch', 'ubisoft', 'ea', 'battlenet', 'humble', 'playstation', 'xbox']);
  const TABS = ['now', 'deals', 'soon', 'owned'];
  const PLATFORMS = ['pc', 'ps', 'xbox'];
  const DEFAULTS = {
    tab: 'now', stores: [], platforms: [], type: 'game', search: '', hideClaimed: false, claimed: {},
    currency: 'CZK',
    priceLevel: 0, minDiscount: '0',   // slevy: index z PRICE_LEVELS (0 = bez limitu)
    worthLevel: 0,                     // zdarma: index z WORTH_LEVELS
    sorts: {},                         // { [záložka]: { key, dir } }, výchozí v SORTS
  };

  // měny: přepočet z Kč kurzem ČNB (data.rates = Kč za 1 jednotku)
  const CURRENCIES = ['CZK', 'EUR', 'USD', 'GBP', 'PLN'];
  const LOCALES = { CZK: 'cs-CZ', EUR: 'cs-CZ', USD: 'en-US', GBP: 'en-GB', PLN: 'pl-PL' };
  const FALLBACK_RATES = { CZK: 1, EUR: 24.4, USD: 22.3, GBP: 29.2, PLN: 5.5 };
  const PRICE_LEVELS = { CZK: [100, 250, 500, 1000], EUR: [5, 10, 20, 40], USD: [5, 10, 20, 40],
                         GBP: [5, 10, 20, 40], PLN: [20, 50, 100, 200] };
  const WORTH_LEVELS = { CZK: [50, 125, 250, 500], EUR: [2, 5, 10, 20], USD: [2, 5, 10, 20],
                         GBP: [2, 5, 10, 20], PLN: [10, 25, 50, 100] };

  // řazení: [klíč, popisek, výchozí směr (1 = vzestupně, -1 = sestupně)]
  const SORTS = {
    deals: [['popular', 'Oblíbenost', -1], ['discount', 'Sleva', -1], ['price', 'Cena', 1]],
    now:   [['worth', 'Hodnota', -1], ['end', 'Končí', 1], ['title', 'Název', 1]],
    soon:  [['end', 'Termín', 1], ['worth', 'Hodnota', -1], ['title', 'Název', 1]],
    owned: [['title', 'Název', 1], ['worth', 'Hodnota', -1]],
  };
  const SORT_HINTS = {  // [vzestupně, sestupně]
    popular: ['nejméně oblíbené první', 'nejoblíbenější první'],
    discount: ['nejmenší sleva první', 'největší sleva první'],
    price: ['nejlevnější první', 'nejdražší první'],
    worth: ['nejlevnější první', 'nejcennější první'],
    end: ['nejbližší termín první', 'nejvzdálenější termín první'],
    title: ['podle názvu A → Z', 'podle názvu Z → A'],
  };

  let data = null;
  let shown = PAGE;
  let currentList = [];
  const state = loadState();

  // ------------------------------------------------------------------ storage
  function loadState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      const st = { ...structuredClone(DEFAULTS), ...saved, search: '' };
      // starší verze měly jednu platformu a jiné filtry
      if (!Array.isArray(st.platforms)) st.platforms = [];
      if (!saved.platforms && PLATFORMS.includes(saved.platform)) st.platforms = [saved.platform];
      st.platforms = st.platforms.filter((p) => PLATFORMS.includes(p));
      if (![...CURRENCIES, 'orig'].includes(st.currency)) st.currency = DEFAULTS.currency;
      if (!st.sorts || typeof st.sorts !== 'object') st.sorts = {};
      for (const k of ['platform', 'maxPrice', 'dealSort', 'sort', 'minworth']) delete st[k];
      return st;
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

  const viewCur = () => (CURRENCIES.includes(state.currency) ? state.currency : 'CZK');  // „Obchod“ → součty a filtry v Kč
  const rate = (cur) => data?.rates?.[cur] || FALLBACK_RATES[cur] || 1;
  const fromCzk = (czk, cur = viewCur()) => (czk || 0) / rate(cur);
  function fmtMoney(amount, cur = viewCur(), whole = cur === 'CZK') {
    const digits = whole ? 0 : 2;
    return new Intl.NumberFormat(LOCALES[cur] || 'cs-CZ', {
      style: 'currency', currency: cur, minimumFractionDigits: digits, maximumFractionDigits: digits,
    }).format(amount);
  }
  function origCur(it) {
    if (it.currency) return it.currency;
    const t = it.price || it.regular || '';
    return /Kč/.test(t) ? 'CZK' : /€/.test(t) ? 'EUR' : /£/.test(t) ? 'GBP' : /zł/.test(t) ? 'PLN' : /\$/.test(t) ? 'USD' : '';
  }
  /** Cena k zobrazení ('price' nebo 'regular'): v měně obchodu, nebo přepočtená do zvolené měny. */
  function priceText(it, which) {
    const orig = it[which];
    const czk = which === 'price' ? it.price_czk : it.regular_czk;
    if (state.currency === 'orig' || !czk || (orig && origCur(it) === state.currency)) return orig || '';
    return fmtMoney(fromCzk(czk, state.currency), state.currency);
  }
  const isConverted = (it) => state.currency !== 'orig' && !!it.price && origCur(it) !== state.currency;
  const plural = (n, one, few, many) => (n === 1 ? one : n >= 2 && n <= 4 ? few : many);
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
          kind, title: d.title, currency: 'USD', store, store_name: store === 'other' ? name : (STORE_NAMES[store] || name),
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
    const cur = viewCur();
    const maxPrice = deals && state.priceLevel ? PRICE_LEVELS[cur][state.priceLevel - 1] : 0;
    const minWorth = !deals && tab !== 'owned' && state.worthLevel ? WORTH_LEVELS[cur][state.worthLevel - 1] : 0;
    return (i) =>
      (!state.platforms.length || state.platforms.includes(i.platform)) &&
      (tab === 'owned' || state.type === 'all' || i.type === state.type) &&
      !(state.hideClaimed && tab !== 'owned' && state.claimed[keyOf(i)]) &&
      (!maxPrice || fromCzk(i.price_czk, cur) <= maxPrice) &&
      (!deals || i.discount >= Number(state.minDiscount)) &&
      (!minWorth || fromCzk(i.regular_czk, cur) >= minWorth);
  }

  const endOf = (i) => i.end || i.start || '';
  const COMPARE = {  // vzestupně
    popular: (a, b) => (b.rank ?? 9999) - (a.rank ?? 9999),
    discount: (a, b) => a.discount - b.discount,
    price: (a, b) => a.price_czk - b.price_czk,
    worth: (a, b) => (a.regular_czk || 0) - (b.regular_czk || 0),
    end: (a, b) => endOf(a).localeCompare(endOf(b)),
    title: (a, b) => a.title.localeCompare(b.title, 'cs'),
  };

  function currentSort(tab) {
    const saved = state.sorts[tab];
    const def = SORTS[tab].find(([k]) => k === saved?.key) || SORTS[tab][0];
    return { key: def[0], dir: saved?.key === def[0] && (saved.dir === 1 || saved.dir === -1) ? saved.dir : def[2] };
  }

  function sortList(list, tab) {
    const { key, dir } = currentSort(tab);
    list.sort((a, b) => {
      if (key === 'end' && !endOf(a) !== !endOf(b)) return endOf(a) ? -1 : 1;  // bez termínu vždy na konec
      return dir * COMPARE[key](a, b) || -COMPARE.popular(a, b);
    });
  }

  // ------------------------------------------------------------------ render
  function render({ keepPage = false } = {}) {
    if (!data) return;
    if (!keepPage) shown = PAGE;
    const tab = state.tab;
    const deals = tab === 'deals';

    $('#updated').textContent = `Aktualizováno ${relTime(data.generated_at)}`;
    const okSources = (data.sources || []).filter((s) => s.ok).length;
    $('#updated').title = `${fmtDate(data.generated_at)} · ${okSources}/${(data.sources || []).length} zdrojů OK`;
    if (data.rates) {
      const r = (c) => data.rates[c]?.toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      $('#rates').textContent = ` (EUR ${r('EUR')} Kč, USD ${r('USD')} Kč${data.rates_date ? ', ' + data.rates_date : ''})`;
    }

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
    $$('.platform-switch button').forEach((b) => b.setAttribute('aria-pressed', String(state.platforms.includes(b.dataset.platform))));
    $('#row-price').hidden = tab === 'owned';
    $('#row-discount').hidden = !deals;
    $$('#discount-chips [data-disc]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.disc === state.minDiscount)));
    renderPriceChips(tab);
    renderSortChips(tab);

    const base = itemsForTab(tab).filter(baseFilter(tab));
    renderChips(base);

    const q = state.search.trim().toLowerCase();
    const list = base.filter((i) =>
      (!state.stores.length || state.stores.includes(i.store)) &&
      (!q || i.title.toLowerCase().includes(q) || i.store_name.toLowerCase().includes(q)));
    sortList(list, tab);
    currentList = list;

    // souhrn v jednom řádku
    const n = list.length;
    const nf = n.toLocaleString('cs-CZ');
    const worth = fmtMoney(fromCzk(list.reduce((s, i) => s + (i.regular_czk || 0), 0)), viewCur(), true);
    let summary;
    if (deals) {
      const avg = n ? Math.round(list.reduce((s, i) => s + i.discount, 0) / n) : 0;
      summary = `${nf} ${plural(n, 'sleva', 'slevy', 'slev')}` + (n ? ` · průměrně −${avg} %` : '');
    } else if (tab === 'owned') {
      summary = `${nf} ${plural(n, 'položka', 'položky', 'položek')} v Mám`;
    } else {
      summary = `${nf} ${plural(n, 'hra', 'hry', 'her')} ${tab === 'soon' ? 'brzy ' : ''}zdarma` + (n ? ` · v hodnotě ${worth}` : '');
    }
    $('#summary').textContent = summary;

    renderList();
    renderList();

    $('#sources').replaceChildren(...(data.sources || []).map((s) => {
      const el = document.createElement('span');
      el.className = 'src' + (s.ok ? '' : ' fail');
      el.textContent = s.ok ? `${s.name} · ${s.count}` : `${s.name} · nedostupné`;
      if (!s.ok && s.error) el.title = s.error;
      return el;
    }));
    updateSettingsBadge();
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

  function simpleChip(label, attrs, on) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.textContent = label;
    Object.assign(b.dataset, attrs);
    b.setAttribute('aria-pressed', String(on));
    return b;
  }

  function renderPriceChips(tab) {
    const deals = tab === 'deals';
    const cur = viewCur();
    const sel = deals ? state.priceLevel : state.worthLevel;
    $('#price-label').textContent = deals ? 'Cena' : 'Hodnota';
    $('#price-chips').replaceChildren(
      simpleChip('Vše', { level: 0 }, !sel),
      ...(deals ? PRICE_LEVELS : WORTH_LEVELS)[cur].map((v, i) =>
        simpleChip(deals ? `do ${fmtMoney(v, cur, true)}` : `${fmtMoney(v, cur, true)}+`, { level: i + 1 }, sel === i + 1)),
    );
  }

  function renderSortChips(tab) {
    const { key, dir } = currentSort(tab);
    $('#sort-chips').replaceChildren(...SORTS[tab].map(([k, label, defDir]) => {
      const on = k === key;
      const d = on ? dir : defDir;
      const b = simpleChip(label, { sort: k }, on);
      b.title = SORT_HINTS[k][d < 0 ? 1 : 0] + (on ? ' – klepnutím otočíš pořadí' : '');
      if (on) {
        const arrow = document.createElement('span');
        arrow.className = 'dir';
        arrow.textContent = d < 0 ? '↓' : '↑';
        arrow.setAttribute('aria-hidden', 'true');
        b.append(arrow);
      }
      return b;
    }));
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
    for (const [flag, text] of [['plus', ' · PS Plus'], ['gamepass', ' · Game Pass']]) {
      if (!it[flag]) continue;
      const tag = document.createElement('span');
      tag.className = flag;
      tag.textContent = text;
      meta.append(tag);
    }

    $('.tile-title', node).textContent = it.title;

    // cenovka pod obrázkem
    const disc = $('.disc', node);
    if (isDeal) {
      disc.textContent = `−${it.discount} %`;
      $('.now', node).textContent = priceText(it, 'price');
    } else if (it.status === 'upcoming') {
      disc.textContent = 'Brzy zdarma';
      disc.classList.add('soon');
    } else {
      disc.textContent = 'Zdarma';
      disc.classList.add('free');
    }
    $('.was', node).textContent = priceText(it, 'regular');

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
    if (isDeal && !it.end) {
      if (isConverted(it)) sub.textContent = `v obchodě ${it.price}`;
      else if (state.currency === 'orig' && origCur(it) !== 'CZK' && it.price_czk) sub.textContent = `≈ ${fmtMoney(it.price_czk, 'CZK')}`;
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
      b.addEventListener('click', () => (action === 'retry' ? load(true) : resetFilters()));
      el.append(b);
    }
    $('#list').replaceChildren(el);
    $('#more-wrap').hidden = true;
  }

  // ------------------------------------------------------------------ nastavení a filtry
  function syncSettingsForm() {
    for (const name of ['currency', 'type']) {
      const input = $(`#settings input[name="${name}"][value="${state[name]}"]`);
      if (input) input.checked = true;
    }
    $('#hide-claimed').checked = state.hideClaimed;
  }

  function updateSettingsBadge() {
    const n = (state.type !== DEFAULTS.type) + (state.hideClaimed !== DEFAULTS.hideClaimed);
    const badge = $('#settings-badge');
    badge.textContent = n;
    badge.hidden = !n;
  }

  /** Zruší filtry a řazení (měna a „Mám“ zůstanou). */
  function resetFilters() {
    for (const k of ['platforms', 'stores', 'type', 'hideClaimed', 'priceLevel', 'worthLevel', 'minDiscount', 'sorts']) {
      state[k] = structuredClone(DEFAULTS[k]);
    }
    state.search = '';
    $('#search').value = '';
    $('#search-clear').hidden = true;
    syncSettingsForm();
    saveState();
    render();
  }

  $('#settings').addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'hide-claimed') state.hideClaimed = t.checked;
    else if (t.name === 'currency' || t.name === 'type') state[t.name] = t.value;
    saveState();
    render();
  });
  $('#open-settings').addEventListener('click', () => { syncSettingsForm(); $('#settings').showModal(); });
  $('#reset-filters').addEventListener('click', () => { resetFilters(); toast('Filtry zrušeny'); });
  $$('dialog.sheet').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));

  // cena / hodnota
  $('#price-chips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-level]');
    if (!b) return;
    const lvl = Number(b.dataset.level);
    const k = state.tab === 'deals' ? 'priceLevel' : 'worthLevel';
    state[k] = state[k] === lvl ? 0 : lvl;
    saveState();
    render();
  });

  // sleva
  $('#discount-chips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-disc]');
    if (!b) return;
    state.minDiscount = state.minDiscount === b.dataset.disc ? '0' : b.dataset.disc;
    saveState();
    render();
  });

  // řazení: klepnutí na vybrané otočí směr
  $('#sort-chips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-sort]');
    if (!b) return;
    const tab = state.tab;
    const cur = currentSort(tab);
    const def = SORTS[tab].find(([k]) => k === b.dataset.sort);
    const next = cur.key === def[0] ? { key: def[0], dir: -cur.dir } : { key: def[0], dir: def[2] };
    state.sorts = { ...state.sorts, [tab]: next };
    saveState();
    render();
    toast(`Řazení: ${SORT_HINTS[next.key][next.dir < 0 ? 1 : 0]}`);
  });

  // platformy: lze vybrat víc; nic vybraného = všechny
  $$('.platform-switch button').forEach((b) => b.addEventListener('click', () => {
    const p = b.dataset.platform;
    state.platforms = state.platforms.includes(p) ? state.platforms.filter((x) => x !== p) : [...state.platforms, p];
    if (state.platforms.length === PLATFORMS.length) state.platforms = [];
    state.stores = [];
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

  // mobil: při scrollu dolů se hlavička schová, při scrollu nahoru vrátí
  const appbar = $('.appbar');
  const narrow = matchMedia('(max-width: 760px)');
  let lastY = window.scrollY;
  window.addEventListener('scroll', () => {
    const y = window.scrollY;
    if (Math.abs(y - lastY) < 8) return;
    appbar.classList.toggle('is-hidden', narrow.matches && y > 160 && y > lastY);
    lastY = y;
  }, { passive: true });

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
  syncSettingsForm();
  load();
  setInterval(() => render({ keepPage: true }), 60000);         // odpočty
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && data && Date.now() - new Date(data.generated_at) > 30 * 60000) load();
  });
})();
