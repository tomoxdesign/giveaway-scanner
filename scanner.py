"""
Udavač slev – sběr her zdarma a slev z více obchodů.

Výstup obsahuje dva druhy položek:
  kind = "free"  – placená hra je dočasně zdarma (giveaway, sleva 100 %)
  kind = "deal"  – hra je ve slevě (cena > 0)

Používá jen standardní knihovnu Pythonu (žádné pip závislosti), takže běží
v GitHub Actions i v zabaleném .exe.

Použití:
    python scanner.py                               # vypíše souhrn
    python scanner.py --out docs/data/giveaways.json
"""
from __future__ import annotations

import argparse
import html
import json
import os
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
    "(KHTML, like Gecko) Chrome/130.0 Safari/537.36 UdavacSlev/3.0"
)
TIMEOUT = 30
COUNTRY = "CZ"

# Kolik slev stáhnout z jednotlivých obchodů (seřazeno podle popularity).
LIMIT_PS_DEALS = 1000
LIMIT_XBOX_PAGES = 40       # × 25 her seřazených podle popularity, ponechají se jen zlevněné
LIMIT_STEAM_DEALS = 500
LIMIT_GOG_DEALS = 300
LIMIT_CHEAPSHARK_PAGES = 8  # × 60 (Steam/GOG se odfiltrují)
ITCH_MAX_REGULAR = 150      # dražší „plná cena“ na itch.io je téměř vždy vymyšlená

# Kurzy CZK za 1 jednotku – přepíšou se aktuálními kurzy ČNB.
CZK_RATES = {"CZK": 1.0, "EUR": 24.4, "USD": 22.3, "GBP": 29.2, "PLN": 5.5}

STORES = {
    "steam": "Steam",
    "epic": "Epic Games",
    "gog": "GOG",
    "itch": "itch.io",
    "playstation": "PlayStation",
    "xbox": "Xbox",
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

# Důvěryhodnost zdrojů při slučování duplicit (nižší = lepší).
SOURCE_PRIORITY = {"Epic Games": 0, "Steam": 0, "GOG": 0, "itch.io": 0, "PlayStation Store": 0, "Xbox Store": 0,
                   "GamerPower": 1, "CheapShark": 2}


# =========================================================================== utils

def http_get(url: str, *, accept: str = "*/*", headers: dict | None = None, retries: int = 1) -> str:
    last_exc: Exception | None = None
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": accept, **(headers or {})})
            with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
                charset = resp.headers.get_content_charset() or "utf-8"
                return resp.read().decode(charset, "replace")
        except Exception as exc:  # noqa: BLE001
            last_exc = exc
            if attempt < retries:
                time.sleep(1.5)
    raise last_exc  # type: ignore[misc]


def http_json(url: str, headers: dict | None = None):
    return json.loads(http_get(url, accept="application/json", headers=headers))


def load_cnb_rates() -> str:
    """Aktuální kurzy ČNB → CZK_RATES. Vrací datum kurzovního lístku."""
    txt = http_get("https://www.cnb.cz/cs/financni-trhy/devizovy-trh/kurzy-devizoveho-trhu/"
                   "kurzy-devizoveho-trhu/denni_kurz.txt")
    lines = txt.strip().splitlines()
    for line in lines[2:]:
        parts = line.split("|")
        if len(parts) == 5 and parts[3] in CZK_RATES:
            CZK_RATES[parts[3]] = float(parts[4].replace(",", ".")) / float(parts[2])
    return lines[0].split(" ")[0]


def parse_money(raw) -> tuple[float, str | None]:
    """'$3.99' → (3.99,'USD'), '59,99€' → (59.99,'EUR'), '1 899,00 Kč' → (1899.0,'CZK')."""
    if raw is None:
        return 0.0, None
    text = html.unescape(str(raw)).replace("\xa0", " ").strip()
    currency = None
    for cur, marks in (("USD", ("$", "USD")), ("EUR", ("€", "EUR")), ("CZK", ("Kč", "CZK")),
                       ("GBP", ("£", "GBP")), ("PLN", ("zł", "PLN"))):
        if any(m in text for m in marks):
            currency = cur
            break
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


def to_czk(amount: float, currency: str | None) -> float:
    return round(amount * CZK_RATES.get(currency or "USD", CZK_RATES["USD"]), 1)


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
    text = " ".join(h for h in hints if h).lower()
    rules = (
        ("epic", ("epic games", "epicgames", "epic-games")),
        ("steam", ("steam",)),
        ("gog", ("gog",)),
        ("itch", ("itch.io", "itchio")),
        ("playstation", ("playstation", "ps4", "ps5")),
        ("xbox", ("xbox", "microsoft store")),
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


JUNK_RE = re.compile(r"welcome gift|free \$\d|in-game currency|gift code|primogems", re.I)
ROMAN = {"ii": "2", "iii": "3", "iv": "4", "v": "5", "vi": "6", "vii": "7", "viii": "8", "ix": "9", "x": "10"}


def title_key(title: str) -> str:
    t = title.lower().replace("&", " and ")
    t = re.sub(r"[™®©]", "", t)
    t = re.sub(r"\b(ii|iii|iv|v|vi|vii|viii|ix|x)\b", lambda m: ROMAN[m.group(1)], t)
    t = re.sub(r"\((?:steam|epic games?|gog|itch\.io|pc|drm-free|ubisoft|prime gaming)[^)]*\)", " ", t)
    t = re.sub(r"\b(key giveaway|giveaway|free|standard edition|game)\b", " ", t)
    return re.sub(r"[^a-z0-9]+", "", t)


def make_item(**kw) -> dict:
    """Jednotný formát položky (zdarma i sleva)."""
    regular = kw.pop("regular_amount", 0.0) or 0.0
    price = kw.pop("price_amount", 0.0) or 0.0
    currency = kw.pop("currency", None)
    kind = kw.get("kind", "free")
    regular_czk = to_czk(regular, currency)
    price_czk = to_czk(price, currency) if kind == "deal" else 0.0
    discount = kw.get("discount")
    if discount is None:
        discount = 100 if kind == "free" else (round(100 * (1 - price / regular)) if regular else 0)
    item = {
        "kind": kind,
        "title": html.unescape(kw["title"]).strip(),
        "store": kw.get("store", "other"),
        "platform": kw.get("platform", "pc"),
        "type": kw.get("type", "game"),
        "status": kw.get("status", "active"),
        "regular": kw.get("regular") or format_money(regular, currency),
        "regular_czk": regular_czk,
        "price": "" if kind == "free" else (kw.get("price") or format_money(price, currency)),
        "price_czk": price_czk,
        "currency": currency or "",
        "discount": int(discount),
        "image": kw.get("image") or "",
        "url": kw.get("url") or "",
        "start": iso(kw.get("start")),
        "end": iso(kw.get("end")),
        "sources": [{"name": kw["source"], "url": kw.get("source_url") or kw.get("url") or ""}],
        "rank": kw.get("rank", 9999),
    }
    if kw.get("appid"):
        item["appid"] = int(kw["appid"])  # jen interně pro doplnění obrázků, před uložením se odstraní
    if kw.get("cover"):
        item["cover"] = kw["cover"]  # obal na výšku / čtverec pro dlaždice
    if kw.get("description"):
        item["description"] = clean_text(kw["description"])
    if kw.get("platforms"):
        item["platforms"] = kw["platforms"]
    if kw.get("plus"):
        item["plus"] = True
    if kw.get("gamepass"):
        item["gamepass"] = True
    item["store_name"] = kw.get("store_name") or STORES.get(item["store"], STORES["other"])
    return item


# =========================================================================== zdroje

def source_epic() -> list[dict]:
    """Oficiální backend Epic Games Store – aktuální i nadcházející hry zdarma."""
    url = ("https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions"
           f"?locale=en-US&country={COUNTRY}&allowCountries={COUNTRY}")
    elements = http_json(url)["data"]["Catalog"]["searchStore"]["elements"]
    now = datetime.now(timezone.utc)
    items = []
    for el in elements:
        promos = el.get("promotions") or {}
        price = (el.get("price") or {}).get("totalPrice") or {}
        original = (price.get("originalPrice") or 0) / 100
        if original <= 0:
            continue  # free-to-play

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
            slug = next((m["pageSlug"] for m in el.get("offerMappings") or [] if m.get("pageSlug")), None)
        slug = slug or (el.get("productSlug") or "").replace("/home", "") or el.get("urlSlug")
        kind = "bundles" if el.get("offerType") == "BUNDLE" else "p"
        link = f"https://store.epicgames.com/en-US/{kind}/{slug}" if slug else "https://store.epicgames.com/free-games"
        images = {img.get("type"): img.get("url") for img in el.get("keyImages") or []}
        image = next((images[k] for k in ("OfferImageWide", "DieselStoreFrontWide", "featuredMedia",
                                          "Thumbnail", "OfferImageTall") if images.get(k)), "")
        cover = images.get("OfferImageTall") or images.get("Thumbnail") or ""
        items.append(make_item(
            kind="free", title=el.get("title") or "Neznámá hra", store="epic", cover=cover,
            type="dlc" if el.get("offerType") == "ADD_ON" else "game", status=status,
            regular_amount=original, currency=price.get("currencyCode"),
            image=image, url=link, description=el.get("description"),
            start=window[0], end=window[1], source="Epic Games",
        ))
    return items


def _steam_search(category: str, kind: str, *, free: bool, limit: int) -> list[dict]:
    items, start = [], 0
    while start < limit:
        params = {"query": "", "start": start, "count": 100, "specials": 1, "infinite": 1,
                  "cc": COUNTRY.lower(), "l": "english", "category1": category}
        if free:
            params["maxprice"] = "free"
        data = http_json("https://store.steampowered.com/search/results/?" + urllib.parse.urlencode(params))
        rows = re.split(r'(?=<a\s+href="https://store\.steampowered\.com/)', data.get("results_html") or "")[1:]
        if not rows:
            break
        for row in rows:
            disc = re.search(r'data-discount="(\d+)"', row)
            pct = int(disc.group(1)) if disc else 0
            if pct <= 0 or (pct == 100) != free:
                continue
            href = re.search(r'<a\s+href="([^"?]+)', row)
            title = re.search(r'<span class="title">(.*?)</span>', row, re.S)
            if not href or not title:
                continue
            appid = re.search(r'data-ds-appid="(\d+)', row)
            img = re.search(r'<img src="([^"]+)"', row)
            orig = re.search(r'discount_original_price">([^<]+)<', row)
            final = re.search(r'data-price-final="(\d+)"', row)
            regular, currency = parse_money(orig.group(1) if orig else None)
            image = (f"https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/{appid.group(1)}/header.jpg"
                     if appid else (img.group(1) if img else ""))
            items.append(make_item(
                kind="free" if free else "deal", title=title.group(1), store="steam", type=kind,
                regular_amount=regular, price_amount=(int(final.group(1)) / 100 if final else 0),
                currency=currency or "EUR", discount=pct,
                cover=(f"https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/{appid.group(1)}/library_600x900.jpg"
                       if appid else None),
                appid=appid.group(1) if appid else None,
                image=image, url=href.group(1), source="Steam", rank=start + len(items),
            ))
        start += len(rows)
        if data.get("total_count", 0) <= start:
            break
    return items


def source_steam() -> list[dict]:
    """Steam: hry/DLC se slevou 100 % + nejoblíbenější slevy."""
    return (_steam_search("998", "game", free=True, limit=100)
            + _steam_search("21", "dlc", free=True, limit=100)
            + _steam_search("998", "game", free=False, limit=LIMIT_STEAM_DEALS))


def source_gog() -> list[dict]:
    """GOG katalog: zlevněné hry (cena 0 → zdarma, jinak sleva)."""
    items = []
    for page in range(1, LIMIT_GOG_DEALS // 100 + 1):
        params = {"limit": 100, "page": page, "discounted": "eq:true", "productType": "in:game,pack,dlc",
                  "order": "desc:trending", "countryCode": COUNTRY, "locale": "en-US", "currencyCode": "EUR"}
        data = http_json("https://catalog.gog.com/v1/catalog?" + urllib.parse.urlencode(params, safe=":,"))
        for p in data.get("products") or []:
            price = p.get("price") or {}
            final = float((price.get("finalMoney") or {}).get("amount") or 0)
            base = float((price.get("baseMoney") or {}).get("amount") or 0)
            if base <= 0 or final >= base:
                continue
            items.append(make_item(
                kind="free" if final == 0 else "deal",
                title=p.get("title") or "Neznámá hra", store="gog",
                type="dlc" if p.get("productType") == "dlc" else "game",
                regular_amount=base, price_amount=final,
                currency=(price.get("baseMoney") or {}).get("currency") or "EUR",
                image=p.get("coverHorizontal") or p.get("coverVertical") or "",
                cover=p.get("coverVertical"),
                url=p.get("storeLink") or f"https://www.gog.com/en/game/{p.get('slug')}",
                source="GOG", rank=len(items),
            ))
        if page >= (data.get("pages") or 1):
            break
    return items


PS_GRAPHQL = "https://web.np.playstation.com/api/graphql/v1/op"
PS_GRID_HASH = "257713466fc3264850aa473409a29088e3a4115e6e69e9fb3e061c8dd5b9f5c6"
PS_DEALS_CATEGORY = "3f772501-f6f8-49b7-abac-874a88ca4897"   # „All Deals“
PS_LOCALE = "en-CZ"                                           # český obchod, ceny v Kč
PS_DLC_CLASSES = {"ADD_ON_PACK", "ADD_ON", "SEASON_PASS", "LEVEL", "VEHICLE", "CHARACTER", "COSTUME",
                  "VIRTUAL_CURRENCY", "THEME", "AVATAR", "SOUNDTRACK", "MAP", "ITEM", "CONSUMABLE"}


def source_playstation() -> list[dict]:
    """PlayStation Store (GraphQL webu obchodu) – nejprodávanější zlevněné položky."""
    items, offset, page_size = [], 0, 250
    while offset < LIMIT_PS_DEALS:
        variables = {"id": PS_DEALS_CATEGORY, "pageArgs": {"size": page_size, "offset": offset},
                     "sortBy": {"name": "sales30", "isAscending": False}, "filterBy": [], "facetOptions": []}
        url = PS_GRAPHQL + "?" + urllib.parse.urlencode({
            "operationName": "categoryGridRetrieve",
            "variables": json.dumps(variables),
            "extensions": json.dumps({"persistedQuery": {"version": 1, "sha256Hash": PS_GRID_HASH}}),
        })
        grid = http_json(url, headers={"x-psn-store-locale-override": PS_LOCALE,
                                       "content-type": "application/json"})["data"]["categoryGridRetrieve"]
        products = grid.get("products") or []
        for idx, p in enumerate(products):
            price = p.get("price") or {}
            regular, currency = parse_money(price.get("basePrice"))
            final, _ = parse_money(price.get("discountedPrice"))
            if price.get("isFree") and regular > 0:
                final = 0.0
            if regular <= 0 or final >= regular:
                continue  # bez skutečné slevy (např. sleva jen jako nabídka PS Plus)
            media = {}
            for m in (p.get("media") or []) + ((p.get("personalizedMeta") or {}).get("media") or []):
                if m.get("type") == "IMAGE":
                    media.setdefault(m.get("role"), m.get("url"))
            image = next((media[r] for r in ("SIXTEEN_BY_NINE_BANNER", "BACKGROUND", "GAMEHUB_COVER_ART", "MASTER")
                          if media.get(r)), "")
            if image:
                image += "?w=480"
            cover = media.get("MASTER") or media.get("GAMEHUB_COVER_ART") or ""
            if cover:
                cover += "?w=440"
            pid = p.get("id") or ""
            platforms = [x for x in p.get("platforms") or [] if x.startswith("PS")]
            items.append(make_item(
                kind="free" if final == 0 else "deal",
                title=p.get("name") or "Neznámá hra", store="playstation", platform="ps",
                platforms=platforms,
                type="dlc" if p.get("storeDisplayClassification") in PS_DLC_CLASSES else "game",
                regular_amount=regular, price_amount=final, currency=currency or "CZK",
                plus=bool(price.get("isExclusive") or price.get("isTiedToSubscription")),
                image=image, cover=cover, url=f"https://store.playstation.com/cs-cz/product/{pid}",
                source="PlayStation Store", rank=offset + idx,
            ))
        offset += len(products)
        if not products or (grid.get("pageInfo") or {}).get("isLast"):
            break
    return items


XBOX_BROWSE = "https://emerald.xboxservices.com/xboxcomfd/browse?locale=cs-CZ"
XBOX_PLATFORMS = {"XboxOne": "Xbox One", "XboxSeriesX": "Xbox Series X|S"}


def source_xbox() -> list[dict]:
    """Xbox Store (API webu xbox.com) – nejoblíbenější hry, ponechají se jen zlevněné a zdarma."""
    items, body = [], {"Filters": "e30=", "ReturnFilters": False, "ChannelKeyToBeUsedInResponse": "X", "ChannelId": ""}
    rank = 0
    for _ in range(LIMIT_XBOX_PAGES):
        req = urllib.request.Request(XBOX_BROWSE, data=json.dumps(body).encode(), method="POST", headers={
            "User-Agent": USER_AGENT, "Content-Type": "application/json", "Accept": "application/json",
            "x-ms-api-version": "1.1", "ms-cv": "UdavacSlev.1"})
        with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        for p in data.get("productSummaries") or []:
            rank += 1
            platforms = [XBOX_PLATFORMS[x] for x in p.get("availableOn") or [] if x in XBOX_PLATFORMS]
            if not platforms or p.get("productKind") != "Game":
                continue
            offer = next((o for o in (p.get("specificPrices") or {}).get("purchaseable") or []
                          if (o.get("msrp") or 0) > (o.get("listPrice") or 0) >= 0 and o.get("discountPercentage")), None)
            if not offer:
                continue
            end = parse_date(datetime.strptime(offer["endDateUtc"], "%m/%d/%Y %H:%M:%S").isoformat())                 if offer.get("endDateUtc") and not offer["endDateUtc"].endswith("9998 00:00:00") else None
            images = p.get("images") or {}
            img = lambda key, w: (images.get(key) or {}).get("url", "") and f'{images[key]["url"]}?w={w}'
            pid = p.get("productId") or ""
            slug = re.sub(r"[^a-z0-9]+", "-", (p.get("title") or "").lower()).strip("-") or "hra"
            items.append(make_item(
                kind="free" if not offer["listPrice"] else "deal",
                title=p.get("title") or "Neznámá hra", store="xbox", platform="xbox", platforms=platforms,
                regular_amount=float(offer["msrp"]), price_amount=float(offer["listPrice"]),
                currency=offer.get("currency") or "CZK", discount=round(offer["discountPercentage"]),
                image=img("superHeroArt", 480) or img("boxArt", 400), cover=img("poster", 360) or img("boxArt", 400),
                url=f"https://www.xbox.com/cs-CZ/games/store/{slug}/{pid}", end=end,
                gamepass=bool(p.get("includedWithPassesProductIds")),
                description=p.get("shortDescription"), source="Xbox Store", rank=rank,
            ))
        ct = ((data.get("channels") or {}).get("X") or {}).get("encodedCT")
        if not ct:
            break
        body["EncodedCT"] = ct
    return items


def source_itch(max_pages: int = 10) -> list[dict]:
    """itch.io RSS 'on sale' – sleva 100 % (zdarma) i ostatní slevy."""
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
            pct = int(tag("discountpercent") or 0)
            regular, currency = parse_money(tag("fullPrice"))
            price, _ = parse_money(tag("price"))
            if pct <= 0 or regular <= 0:
                continue
            if regular > ITCH_MAX_REGULAR:
                continue  # vymyšlená „plná cena“ (např. $9 999,99), aby sleva vypadala jako 100 %
            desc = tag("description").replace("<![CDATA[", "").replace("]]>", "")
            items.append(make_item(
                kind="free" if pct == 100 else "deal",
                title=tag("plainTitle") or tag("title"), store="itch",
                regular_amount=regular, price_amount=0.0 if pct == 100 else price,
                currency=currency or tag("currency") or "USD", discount=pct,
                image=tag("imageurl"), url=tag("link"), description=desc if pct == 100 else None,
                end=parse_date(tag("saleends")), source="itch.io", rank=len(items),
            ))
    return items


def source_gamerpower() -> list[dict]:
    """GamerPower API – giveawaye klíčů (PC, PlayStation i Xbox)."""
    seen, items = set(), []
    now = datetime.now(timezone.utc)
    for platform_filter in ("pc", "ps4", "ps5", "xbox-one", "xbox-series-xs"):
        data = http_json(f"https://www.gamerpower.com/api/giveaways?platform={platform_filter}&sort-by=date")
        if isinstance(data, dict):
            continue
        for g in data:
            if g.get("id") in seen:
                continue
            seen.add(g.get("id"))
            kind = str(g.get("type", "")).lower()
            if kind not in ("game", "dlc"):
                continue
            regular, currency = parse_money(g.get("worth"))
            if regular <= 0:
                continue  # bez hodnoty = obvykle free-to-play
            raw_title = g.get("title") or ""
            if JUNK_RE.search(raw_title):
                continue
            end = parse_date(g.get("end_date"))
            if end and end < now:
                continue
            platforms = str(g.get("platforms") or "")
            is_pc = "pc" in platforms.lower()
            is_xbox = not is_pc and "xbox" in platforms.lower()
            console = "xbox" if is_xbox else "playstation"
            title = re.sub(r"\s*(Steam\s+)?(Key\s+)?(Giveaway|Keys)\s*$", "", raw_title, flags=re.I).strip()
            paren = re.search(r"\(([^)]+)\)\s*$", title)
            store_hint = paren.group(1) if paren else ""
            if paren:
                title = title[: paren.start()].strip()
            title = re.sub(r"\s+Steam$", "", title).strip()
            pc_hint = re.sub(r"xbox[^,]*", "", platforms, flags=re.I)  # PC hra s Xbox verzí není z obchodu Xbox
            store = detect_store(store_hint, pc_hint if is_pc else console, raw_title)
            store_name = None
            if store == "other":
                store_name = store_hint or ("DRM-free" if "drm-free" in platforms.lower() else None)
            items.append(make_item(
                kind="free", title=title, store=store, store_name=store_name,
                platform="pc" if is_pc else ("xbox" if is_xbox else "ps"),
                platforms=[p.strip() for p in platforms.split(",")
                           if p.strip().startswith(("PS", "Playstation", "Xbox"))] or None,
                type=kind, regular=g.get("worth"), regular_amount=regular, currency=currency or "USD",
                image=g.get("image") or g.get("thumbnail"),
                url=g.get("open_giveaway_url") or g.get("gamerpower_url"), source_url=g.get("gamerpower_url"),
                description=g.get("description"), start=parse_date(g.get("published_date")), end=end,
                source="GamerPower",
            ))
    return items


def source_cheapshark() -> list[dict]:
    """CheapShark – ~30 PC obchodů (Epic, Humble, Fanatical, GMG…): zdarma + top slevy.

    Každá část je samostatná: když jeden dotaz selže (CheapShark občas vrací 400/429
    při rychlých dotazech), ostatní části doběhnou. Chyba se hlásí, jen když nevyjde nic.
    """
    api = "https://www.cheapshark.com/api/1.0/"
    errors: list[str] = []

    def get(path: str):
        for attempt in range(3):
            try:
                return http_json(api + path, headers={"Accept": "application/json"})
            except Exception as exc:  # noqa: BLE001
                last = exc
                time.sleep(2 + attempt * 3)
        errors.append(f"{path.split('?')[0]}: {last}")
        return None

    stores = {s["storeID"]: s["storeName"] for s in (get("stores") or []) if s.get("isActive")}
    skip_names = ("Steam", "GOG")  # ty bereme přímo z jejich obchodů (CZ ceny)
    items = []

    def add(deal, kind, rank):
        try:
            sale, normal = float(deal.get("salePrice") or 0), float(deal.get("normalPrice") or 0)
        except ValueError:
            return
        if normal <= 0 or sale >= normal or (kind == "free") != (sale == 0):
            return
        store_name = stores.get(deal.get("storeID"), "Jiný obchod")
        store = detect_store(store_name)
        appid = deal.get("steamAppID")
        image = (f"https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/{appid}/header.jpg"
                 if appid else deal.get("thumb") or "")
        items.append(make_item(
            kind=kind, title=deal.get("title") or "Neznámá hra", store=store,
            store_name=None if store != "other" else store_name,
            regular_amount=normal, price_amount=sale, currency="USD",
            discount=round(float(deal.get("savings") or 0)),
            image=image, url="https://www.cheapshark.com/redirect?dealID=" + str(deal.get("dealID")),
            cover=(f"https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/{appid}/library_600x900.jpg"
                   if appid else None),
            source="CheapShark", rank=rank, appid=appid or None,
        ))

    # zdarma
    for page in range(3):
        deals = get(f"deals?upperPrice=0&pageSize=60&pageNumber={page}")
        for d in deals or []:
            add(d, "free", 0)
        if not deals or len(deals) < 60:
            break
        time.sleep(1)

    # slevy – stejná hra bývá v mnoha obchodech, necháme jen nejlevnější nabídku (podle gameID)
    best: dict[str, tuple[int, dict]] = {}
    rank = 0
    for page in range(LIMIT_CHEAPSHARK_PAGES):
        time.sleep(1)
        deals = get("deals?" + urllib.parse.urlencode(
            {"onSale": 1, "sortBy": "Deal Rating", "pageSize": 60, "pageNumber": page}))
        if not deals:
            break
        for d in deals:
            if stores.get(d.get("storeID")) in skip_names:
                continue
            gid = d.get("gameID") or d.get("dealID")
            if gid not in best:
                best[gid] = (rank, d)
                rank += 1
            elif float(d.get("salePrice") or 0) < float(best[gid][1].get("salePrice") or 0):
                best[gid] = (best[gid][0], d)
        if len(deals) < 60:
            break
    for r, d in best.values():
        add(d, "deal", r * 2)  # agregátor řadíme za přímé obchody se stejnou popularitou

    if not items and errors:
        raise RuntimeError("; ".join(errors)[:200])
    return items


SOURCES = {
    "Epic Games": source_epic,
    "Steam": source_steam,
    "GOG": source_gog,
    "PlayStation Store": source_playstation,
    "Xbox Store": source_xbox,
    "itch.io": source_itch,
    "GamerPower": source_gamerpower,
    "CheapShark": source_cheapshark,
}


def steam_assets(items: list[dict]) -> int:
    """Doplní správné adresy obrázků ze Steamu (nové hry mají obrázky v adresářích s hashem)."""
    appids = sorted({i["appid"] for i in items if i.get("appid")})
    found = {}
    for chunk in range(0, len(appids), 100):
        req = {"ids": [{"appid": a} for a in appids[chunk:chunk + 100]],
               "context": {"country_code": COUNTRY, "language": "english"},
               "data_request": {"include_assets": True}}
        data = http_json("https://api.steampowered.com/IStoreBrowseService/GetItems/v1?input_json="
                         + urllib.parse.quote(json.dumps(req)))
        for it in (data.get("response") or {}).get("store_items") or []:
            assets = it.get("assets") or {}
            fmt = assets.get("asset_url_format")
            if not fmt or not it.get("appid"):
                continue
            url = lambda f: "https://shared.fastly.steamstatic.com/store_item_assets/" + fmt.replace("${FILENAME}", f)
            found[it["appid"]] = (
                url(assets["library_capsule"]) if assets.get("library_capsule") else None,
                url(assets.get("header") or assets.get("main_capsule")) if (assets.get("header") or assets.get("main_capsule")) else None,
            )
    for i in items:
        cover, header = found.get(i.get("appid"), (None, None))
        if cover:
            i["cover"] = cover
        if header:
            i["image"] = header
    return len(found)


# =========================================================================== sloučení

def merge(items: list[dict]) -> list[dict]:
    """Sloučí duplicity (stejná hra ve stejném obchodě, stejný druh nabídky)."""
    items = sorted(items, key=lambda i: SOURCE_PRIORITY.get(i["sources"][0]["name"], 5))
    merged: dict[str, dict] = {}
    for item in items:
        key = f'{item["kind"]}|{item["store"]}|{item["platform"]}|{title_key(item["title"]) or item["url"]}'
        if key not in merged:
            merged[key] = item
            continue
        base = merged[key]
        known = {s["name"] for s in base["sources"]}
        base["sources"] += [s for s in item["sources"] if s["name"] not in known]
        for field in ("image", "cover", "description", "end", "start", "regular", "platforms"):
            if not base.get(field) and item.get(field):
                base[field] = item[field]
        if not base["regular_czk"] and item["regular_czk"]:
            base["regular_czk"] = item["regular_czk"]
        if base["store"] == "other" and item["store"] != "other":
            base["store"], base["store_name"] = item["store"], item["store_name"]
    result = list(merged.values())
    result.sort(key=lambda i: (i["kind"] != "free", i["status"] != "active", -i["regular_czk"]))
    for idx, item in enumerate(result):
        item["id"] = idx + 1
    return result


def scan(log=print) -> dict:
    started = time.time()
    status, collected = [], []
    try:
        rates_date = load_cnb_rates()
        log(f"  [OK]    Kurzy ČNB ({rates_date}): EUR {CZK_RATES['EUR']:.2f}, USD {CZK_RATES['USD']:.2f}")
    except Exception as exc:  # noqa: BLE001
        rates_date = None
        log(f"  [CHYBA] Kurzy ČNB – použiji záložní ({exc})")
    with ThreadPoolExecutor(max_workers=len(SOURCES)) as pool:
        futures = {name: pool.submit(fn) for name, fn in SOURCES.items()}
        for name, fut in futures.items():
            try:
                found = fut.result()
                collected += found
                free = sum(1 for i in found if i["kind"] == "free")
                status.append({"name": name, "ok": True, "count": len(found), "free": free,
                               "deals": len(found) - free})
                log(f"  [OK]    {name:<18} zdarma {free:>3} · slevy {len(found) - free:>4}")
            except Exception as exc:  # noqa: BLE001
                status.append({"name": name, "ok": False, "count": 0, "error": str(exc)[:200]})
                log(f"  [CHYBA] {name:<18} {exc}")
    try:
        n = steam_assets(collected)
        log(f"  [OK]    Obrázky Steam      {n} her")
    except Exception as exc:  # noqa: BLE001
        log(f"  [CHYBA] Obrázky Steam – {exc}")
    for i in collected:
        i.pop("appid", None)
    items = merge(collected)
    free = sum(1 for i in items if i["kind"] == "free")
    log(f"  Celkem {free} zdarma + {len(items) - free} slev za {time.time() - started:.1f} s")
    return {
        "generated_at": iso(datetime.now(timezone.utc)),
        "country": COUNTRY,
        "currency": "CZK",
        "rates": {k: round(v, 3) for k, v in CZK_RATES.items()},
        "rates_date": rates_date,
        "sources": status,
        "items": items,
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Najde hry zdarma a slevy.")
    parser.add_argument("--out", help="cesta k výstupnímu JSON souboru")
    args = parser.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    print("Skenuji zdroje…")
    result = scan()
    if args.out:
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        with open(args.out, "w", encoding="utf-8") as fh:
            json.dump(result, fh, ensure_ascii=False, separators=(",", ":"))
        print(f"Uloženo do {args.out} ({os.path.getsize(args.out) // 1024} KB)")
    else:
        for it in result["items"]:
            if it["kind"] == "free":
                print(f'  {it["status"]:<8} {it["store_name"]:<14} {it["regular"]:>10}  {it["title"]}')
    return 0 if any(s["ok"] for s in result["sources"]) else 1


if __name__ == "__main__":
    sys.exit(main())
