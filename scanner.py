"""
Games Giveaway Scanner – sběr nabídek "placená hra zdarma" z více zdrojů.

Používá jen standardní knihovnu Pythonu (žádné pip závislosti), takže běží
v GitHub Actions i v zabaleném .exe.

Použití z příkazové řádky:
    python scanner.py                       # vypíše souhrn
    python scanner.py --out docs/data/giveaways.json
"""
from __future__ import annotations

import argparse
import html
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/130.0 Safari/537.36 GiveawayScanner/2.0"
)
TIMEOUT = 25
COUNTRY = "CZ"

# Přibližné kurzy jen pro řazení podle hodnoty (zobrazuje se původní cena).
USD_RATES = {"USD": 1.0, "EUR": 1.08, "CZK": 0.043, "GBP": 1.27, "PLN": 0.25}

# Obchody: klíč -> zobrazovaný název. Barvy řeší frontend podle klíče.
STORES = {
    "steam": "Steam",
    "epic": "Epic Games",
    "gog": "GOG",
    "itch": "itch.io",
    "ubisoft": "Ubisoft",
    "ea": "EA App",
    "battlenet": "Battle.net",
    "prime": "Prime Gaming",
    "humble": "Humble",
    "fanatical": "Fanatical",
    "indiegala": "IndieGala",
    "gmg": "Green Man Gaming",
    "other": "Jiný obchod",
}

# Pořadí důvěryhodnosti zdrojů při slučování duplicit (nižší = lepší).
SOURCE_PRIORITY = {"Epic Games": 0, "Steam": 0, "GOG": 0, "itch.io": 0, "GamerPower": 1, "CheapShark": 2}


# --------------------------------------------------------------------------- utils

def http_get(url: str, *, accept: str = "*/*", retries: int = 1) -> str:
    last_exc: Exception | None = None
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": accept})
            with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
                return resp.read().decode("utf-8", "replace")
        except Exception as exc:  # noqa: BLE001 – chceme zachytit vše a zkusit znovu
            last_exc = exc
            if attempt < retries:
                time.sleep(1.5)
    raise last_exc  # type: ignore[misc]


def http_json(url: str):
    return json.loads(http_get(url, accept="application/json"))


def parse_money(raw) -> tuple[float, str | None]:
    """'$3.99' -> (3.99, 'USD'), '59,99€' -> (59.99, 'EUR'), '420 Kč' -> (420, 'CZK')."""
    if raw is None:
        return 0.0, None
    text = html.unescape(str(raw)).strip()
    currency = None
    if "$" in text or "USD" in text:
        currency = "USD"
    elif "€" in text or "EUR" in text:
        currency = "EUR"
    elif "Kč" in text or "CZK" in text:
        currency = "CZK"
    elif "£" in text or "GBP" in text:
        currency = "GBP"
    elif "zł" in text or "PLN" in text:
        currency = "PLN"
    m = re.search(r"\d[\d\s.,]*", text)
    if not m:
        return 0.0, currency
    num = re.sub(r"\s", "", m.group()).rstrip(".,")
    if "," in num and "." in num:
        num = num.replace(",", "") if num.rfind(".") > num.rfind(",") else num.replace(".", "").replace(",", ".")
    elif "," in num:
        head, _, tail = num.rpartition(",")
        num = f"{head.replace(',', '')}.{tail}" if len(tail) <= 2 else num.replace(",", "")
    try:
        return float(num), currency
    except ValueError:
        return 0.0, currency


def format_money(amount: float, currency: str | None) -> str:
    if not amount:
        return ""
    if currency == "USD":
        return f"${amount:,.2f}"
    if currency == "EUR":
        return f"{amount:,.2f} €".replace(",", " ").replace(".", ",")
    if currency == "CZK":
        return f"{amount:,.0f} Kč".replace(",", " ")
    if currency == "GBP":
        return f"£{amount:,.2f}"
    return f"{amount:,.2f} {currency or ''}".strip()


def to_usd(amount: float, currency: str | None) -> float:
    return round(amount * USD_RATES.get(currency or "USD", 1.0), 2)


def parse_date(raw) -> datetime | None:
    if not raw:
        return None
    value = str(raw).strip()
    if value.lower() in ("n/a", "nan", "none", "null", ""):
        return None
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d"):
        try:
            return datetime.strptime(value, fmt).replace(tzinfo=timezone.utc)
        except ValueError:
            pass
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        pass
    try:
        return parsedate_to_datetime(value)
    except (TypeError, ValueError):
        return None


def iso(dt: datetime | None) -> str | None:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if dt else None


def clean_text(raw, limit: int = 320) -> str:
    text = re.sub(r"<[^>]+>", " ", html.unescape(str(raw or "")))
    text = re.sub(r"\s+", " ", text).strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def detect_store(*hints: str) -> str:
    """Rozpozná obchod z textových nápověd (platformy, URL, název)."""
    text = " ".join(h for h in hints if h).lower()
    rules = (
        ("epic", ("epic games", "epicgames", "epic-games")),
        ("steam", ("steam",)),
        ("gog", ("gog",)),
        ("itch", ("itch.io", "itchio")),
        ("ubisoft", ("ubisoft", "uplay")),
        ("ea", ("origin", "ea app", "ea.com")),
        ("battlenet", ("battle.net", "battlenet")),
        ("prime", ("prime gaming", "amazon games", "amazon luna")),
        ("humble", ("humble",)),
        ("fanatical", ("fanatical",)),
        ("indiegala", ("indiegala",)),
        ("gmg", ("green man gaming", "greenmangaming")),
    )
    for key, words in rules:
        if any(w in text for w in words):
            return key
    return "other"


JUNK_RE = re.compile(r"welcome gift|free \$\d|in-game currency|gift code", re.I)
ROMAN = {"ii": "2", "iii": "3", "iv": "4", "v": "5", "vi": "6", "vii": "7", "viii": "8", "ix": "9", "x": "10"}


def title_key(title: str) -> str:
    t = title.lower().replace("&", " and ")
    t = re.sub(r"\b(ii|iii|iv|v|vi|vii|viii|ix|x)\b", lambda m: ROMAN[m.group(1)], t)
    t = re.sub(r"\((?:steam|epic games?|gog|itch\.io|pc|drm-free|ubisoft|prime gaming)[^)]*\)", " ", t)
    t = re.sub(r"\b(key giveaway|giveaway|free|standard edition|game)\b", " ", t)
    t = re.sub(r"[^a-z0-9]+", "", t)
    return t


def make_item(**kw) -> dict:
    worth_amount = kw.pop("worth_amount", 0.0) or 0.0
    worth_currency = kw.pop("worth_currency", None)
    item = {
        "title": kw["title"].strip(),
        "store": kw.get("store", "other"),
        "type": kw.get("type", "game"),
        "status": kw.get("status", "active"),
        "worth": kw.get("worth") or format_money(worth_amount, worth_currency),
        "worth_usd": to_usd(worth_amount, worth_currency),
        "image": kw.get("image") or "",
        "url": kw.get("url") or "",
        "description": clean_text(kw.get("description")),
        "start": iso(kw.get("start")),
        "end": iso(kw.get("end")),
        "sources": [{"name": kw["source"], "url": kw.get("source_url") or kw.get("url") or ""}],
    }
    item["store_name"] = kw.get("store_name") or STORES.get(item["store"], STORES["other"])
    return item


# --------------------------------------------------------------------------- zdroje

def source_epic() -> list[dict]:
    """Oficiální backend Epic Games Store – aktuální i nadcházející hry zdarma."""
    url = (
        "https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions"
        f"?locale=en-US&country={COUNTRY}&allowCountries={COUNTRY}"
    )
    data = http_json(url)
    elements = data["data"]["Catalog"]["searchStore"]["elements"]
    now = datetime.now(timezone.utc)
    items = []
    for el in elements:
        promos = el.get("promotions") or {}
        price = (el.get("price") or {}).get("totalPrice") or {}
        original = (price.get("originalPrice") or 0) / 100
        if original <= 0:
            continue  # free-to-play, ne placená hra

        def free_window(groups):
            for group in groups or []:
                for offer in group.get("promotionalOffers") or []:
                    if (offer.get("discountSetting") or {}).get("discountPercentage") == 0:
                        return parse_date(offer.get("startDate")), parse_date(offer.get("endDate"))
            return None

        status = None
        window = free_window(promos.get("promotionalOffers"))
        if window and (not window[0] or window[0] <= now) and (not window[1] or window[1] > now):
            status = "active"
        else:
            window = free_window(promos.get("upcomingPromotionalOffers"))
            if window:
                status = "upcoming"
        if not status:
            continue

        slug = None
        for mapping in (el.get("catalogNs") or {}).get("mappings") or []:
            if mapping.get("pageType") in (None, "productHome") and mapping.get("pageSlug"):
                slug = mapping["pageSlug"]
                break
        if not slug:
            for mapping in el.get("offerMappings") or []:
                if mapping.get("pageSlug"):
                    slug = mapping["pageSlug"]
                    break
        slug = slug or (el.get("productSlug") or "").replace("/home", "") or el.get("urlSlug")
        kind = "bundles" if el.get("offerType") == "BUNDLE" else "p"
        link = f"https://store.epicgames.com/en-US/{kind}/{slug}" if slug else "https://store.epicgames.com/free-games"

        images = {img.get("type"): img.get("url") for img in el.get("keyImages") or []}
        image = next((images[k] for k in ("OfferImageWide", "DieselStoreFrontWide", "featuredMedia", "Thumbnail", "OfferImageTall") if images.get(k)), "")

        items.append(make_item(
            title=el.get("title") or "Neznámá hra",
            store="epic",
            type="dlc" if el.get("offerType") == "ADD_ON" else "game",
            status=status,
            worth_amount=original,
            worth_currency=price.get("currencyCode"),
            image=image,
            url=link,
            description=el.get("description"),
            start=window[0],
            end=window[1],
            source="Epic Games",
        ))
    return items


def _steam_search(category: str, kind: str) -> list[dict]:
    params = {
        "query": "", "start": 0, "count": 100, "maxprice": "free", "specials": 1,
        "infinite": 1, "cc": COUNTRY.lower(), "l": "english", "category1": category,
    }
    data = http_json("https://store.steampowered.com/search/results/?" + urllib.parse.urlencode(params))
    html_rows = data.get("results_html") or ""
    items = []
    for row in re.split(r'(?=<a\s+href="https://store\.steampowered\.com/)', html_rows):
        discount = re.search(r'data-discount="(\d+)"', row)
        if not discount or discount.group(1) != "100":
            continue
        href = re.search(r'<a\s+href="([^"?]+)', row)
        title = re.search(r'<span class="title">(.*?)</span>', row, re.S)
        if not href or not title:
            continue
        appid = re.search(r'data-ds-appid="(\d+)', row)
        img = re.search(r'<img src="([^"]+)"', row)
        orig = re.search(r'class="discount_original_price">([^<]+)<', row)
        amount, currency = parse_money(orig.group(1) if orig else None)
        image = (
            f"https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/{appid.group(1)}/header.jpg"
            if appid else (img.group(1) if img else "")
        )
        items.append(make_item(
            title=html.unescape(title.group(1)),
            store="steam",
            type=kind,
            worth_amount=amount,
            worth_currency=currency or "EUR",
            image=image,
            url=href.group(1),
            source="Steam",
        ))
    return items


def source_steam() -> list[dict]:
    """Steam vyhledávání: zlevněné položky s cenou 0 (= sleva 100 %)."""
    return _steam_search("998", "game") + _steam_search("21", "dlc")


def source_gog() -> list[dict]:
    """GOG katalog: zlevněné hry s konečnou cenou 0."""
    params = {
        "limit": 48, "discounted": "eq:true", "productType": "in:game,pack,dlc",
        "order": "asc:price", "countryCode": COUNTRY, "locale": "en-US", "currencyCode": "EUR",
    }
    data = http_json("https://catalog.gog.com/v1/catalog?" + urllib.parse.urlencode(params, safe=":,"))
    items = []
    for p in data.get("products") or []:
        price = p.get("price") or {}
        final = float((price.get("finalMoney") or {}).get("amount") or 1)
        base = float((price.get("baseMoney") or {}).get("amount") or 0)
        if final > 0 or base <= 0:
            continue
        items.append(make_item(
            title=p.get("title") or "Neznámá hra",
            store="gog",
            type="dlc" if p.get("productType") == "dlc" else "game",
            worth_amount=base,
            worth_currency=(price.get("baseMoney") or {}).get("currency") or "EUR",
            image=p.get("coverHorizontal") or p.get("coverVertical") or "",
            url=p.get("storeLink") or f"https://www.gog.com/en/game/{p.get('slug')}",
            source="GOG",
        ))
    return items


def source_itch(max_pages: int = 10) -> list[dict]:
    """itch.io RSS 'on sale' – položky se slevou 100 % a nenulovou plnou cenou."""
    items = []
    for page in range(1, max_pages + 1):
        xml = http_get(f"https://itch.io/games/on-sale.xml?page={page}", accept="application/rss+xml")
        rows = re.findall(r"<item>(.*?)</item>", xml, re.S)
        if not rows:
            break
        for row in rows:
            def tag(name):
                m = re.search(rf"<{name}>(.*?)</{name}>", row, re.S)
                return html.unescape(m.group(1).strip()) if m else ""
            if tag("discountpercent") != "100":
                continue
            amount, currency = parse_money(tag("fullPrice"))
            if amount <= 0:
                continue
            desc = tag("description").replace("<![CDATA[", "").replace("]]>", "")
            items.append(make_item(
                title=tag("plainTitle") or tag("title"),
                store="itch",
                worth_amount=amount,
                worth_currency=currency or tag("currency") or "USD",
                image=tag("imageurl"),
                url=tag("link"),
                description=desc,
                end=parse_date(tag("saleends")),
                source="itch.io",
            ))
    return items


def source_gamerpower() -> list[dict]:
    """GamerPower API – giveawaye klíčů, Prime Gaming, GOG/Epic/Steam akce apod."""
    data = http_json("https://www.gamerpower.com/api/giveaways?platform=pc&sort-by=date")
    if isinstance(data, dict):  # API vrací dict s chybou, když nic nenajde
        return []
    items = []
    now = datetime.now(timezone.utc)
    for g in data:
        kind = str(g.get("type", "")).lower()
        if kind not in ("game", "dlc"):
            continue  # beta / early access přeskočíme
        amount, currency = parse_money(g.get("worth"))
        if amount <= 0:
            continue  # bez uvedené hodnoty bývá free-to-play
        end = parse_date(g.get("end_date"))
        if end and end < now:
            continue
        platforms = str(g.get("platforms") or "")
        raw_title = g.get("title") or ""
        if JUNK_RE.search(raw_title):
            continue  # herní měna / dárkové balíčky v F2P hrách
        title = re.sub(r"\s*(Steam\s+)?(Key\s+)?(Giveaway|Keys)\s*$", "", raw_title, flags=re.I).strip()
        paren = re.search(r"\(([^)]+)\)\s*$", title)
        store_hint = paren.group(1) if paren else ""
        if paren:
            title = title[: paren.start()].strip()
        title = re.sub(r"\s+Steam$", "", title).strip()
        store = detect_store(store_hint, platforms, raw_title)
        store_name = None
        if store == "other":
            store_name = store_hint or ("DRM-free" if "drm-free" in platforms.lower() else None)
        items.append(make_item(
            title=title,
            store=store,
            store_name=store_name,
            type=kind,
            worth=g.get("worth"),
            worth_amount=amount,
            worth_currency=currency or "USD",
            image=g.get("image") or g.get("thumbnail"),
            url=g.get("open_giveaway_url") or g.get("gamerpower_url"),
            source_url=g.get("gamerpower_url"),
            description=g.get("description"),
            start=parse_date(g.get("published_date")),
            end=end,
            source="GamerPower",
        ))
    return items


def source_cheapshark() -> list[dict]:
    """CheapShark – agregátor ~30 obchodů (Humble, Fanatical, GMG, …), cena 0."""
    stores = {s["storeID"]: s["storeName"] for s in http_json("https://www.cheapshark.com/api/1.0/stores")}
    items = []
    for page in range(0, 3):
        deals = http_json(f"https://www.cheapshark.com/api/1.0/deals?upperPrice=0&pageSize=60&pageNumber={page}")
        for d in deals:
            try:
                sale, normal = float(d.get("salePrice") or 1), float(d.get("normalPrice") or 0)
            except ValueError:
                continue
            if sale > 0 or normal <= 0:
                continue
            store_name = stores.get(d.get("storeID"), "Jiný obchod")
            store = detect_store(store_name)
            appid = d.get("steamAppID")
            image = (
                f"https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/{appid}/header.jpg"
                if appid else d.get("thumb") or ""
            )
            deal_url = "https://www.cheapshark.com/redirect?dealID=" + str(d.get("dealID"))
            items.append(make_item(
                title=d.get("title") or "Neznámá hra",
                store=store,
                store_name=None if store != "other" else store_name,
                worth_amount=normal,
                worth_currency="USD",
                image=image,
                url=deal_url,
                source="CheapShark",
            ))
        if len(deals) < 60:
            break
    return items


SOURCES = {
    "Epic Games": source_epic,
    "Steam": source_steam,
    "GOG": source_gog,
    "itch.io": source_itch,
    "GamerPower": source_gamerpower,
    "CheapShark": source_cheapshark,
}


# --------------------------------------------------------------------------- sloučení

def merge(items: list[dict]) -> list[dict]:
    """Sloučí duplicity (stejná hra ve stejném obchodě z více zdrojů)."""
    items = sorted(items, key=lambda i: SOURCE_PRIORITY.get(i["sources"][0]["name"], 5))
    merged: dict[str, dict] = {}
    for item in items:
        key = f'{item["store"]}|{title_key(item["title"]) or item["url"]}'
        if key not in merged:
            merged[key] = item
            continue
        base = merged[key]
        known = {s["name"] for s in base["sources"]}
        base["sources"] += [s for s in item["sources"] if s["name"] not in known]
        for field in ("image", "description", "end", "start", "worth"):
            if not base.get(field) and item.get(field):
                base[field] = item[field]
        if not base["worth_usd"] and item["worth_usd"]:
            base["worth_usd"] = item["worth_usd"]
        if base["store"] == "other" and item["store"] != "other":
            base["store"], base["store_name"] = item["store"], item["store_name"]
    result = list(merged.values())
    result.sort(key=lambda i: (i["status"] != "active", -i["worth_usd"], i["end"] or "9999"))
    for idx, item in enumerate(result):
        item["id"] = idx + 1
    return result


def scan(log=print) -> dict:
    started = time.time()
    status, collected = [], []
    with ThreadPoolExecutor(max_workers=len(SOURCES)) as pool:
        futures = {name: pool.submit(fn) for name, fn in SOURCES.items()}
        for name, fut in futures.items():
            try:
                found = fut.result()
                collected += found
                status.append({"name": name, "ok": True, "count": len(found)})
                log(f"  [OK]    {name:<11} {len(found):>3} nabídek")
            except Exception as exc:  # noqa: BLE001
                status.append({"name": name, "ok": False, "count": 0, "error": str(exc)[:200]})
                log(f"  [CHYBA] {name:<11} {exc}")
    items = merge(collected)
    log(f"  Celkem {len(items)} unikátních nabídek za {time.time() - started:.1f} s")
    return {
        "generated_at": iso(datetime.now(timezone.utc)),
        "country": COUNTRY,
        "sources": status,
        "items": items,
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Najde placené hry, které jsou právě zdarma.")
    parser.add_argument("--out", help="cesta k výstupnímu JSON souboru")
    args = parser.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    print("Skenuji zdroje…")
    result = scan()
    if args.out:
        import os
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        with open(args.out, "w", encoding="utf-8") as fh:
            json.dump(result, fh, ensure_ascii=False, indent=1)
        print(f"Uloženo do {args.out}")
    else:
        for it in result["items"]:
            print(f'  {it["status"]:<8} {it["store_name"]:<14} {it["worth"]:>10}  {it["title"]}')
    # Chyba jen pokud selhaly všechny zdroje.
    return 0 if any(s["ok"] for s in result["sources"]) else 1


if __name__ == "__main__":
    sys.exit(main())
