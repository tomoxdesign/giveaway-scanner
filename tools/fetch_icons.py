"""
Stáhne ikony do docs/icons/ a složí z nich jeden SVG sprite (docs/icons/sprite.svg).

- UI ikony: Lucide (ISC licence)  – https://lucide.dev
- Loga obchodů: Simple Icons (CC0) – https://simpleicons.org

Verze jsou zafixované, výsledek se commituje – stránka pak nic nestahuje z cizích serverů.
Spuštění:  py tools/fetch_icons.py
"""
import os
import re
import urllib.request

LUCIDE = "https://cdn.jsdelivr.net/npm/lucide-static@1.86.0/icons/{}.svg"
SIMPLE = "https://cdn.jsdelivr.net/npm/simple-icons@16.39.0/icons/{}.svg"

UI_ICONS = [
    "refresh-cw", "search", "sliders-horizontal", "clock", "external-link", "check",
    "gamepad-2", "calendar-clock", "gift", "x", "layers", "triangle-alert", "download",
    "store", "circle-check", "timer", "share", "square-plus", "arrow-down-up", "info",
    "wifi-off", "sparkles", "bookmark-check", "eye-off", "badge-percent", "monitor", "crown",
    "sun", "moon", "sun-moon",
]
# klíč obchodu ve scanner.py -> slug v Simple Icons
STORE_ICONS = {
    "steam": "steam",
    "epic": "epicgames",
    "gog": "gogdotcom",
    "itch": "itchdotio",
    "ubisoft": "ubisoft",
    "ea": "ea",
    "battlenet": "battledotnet",
    "humble": "humblebundle",
    "playstation": "playstation",
}

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "docs", "icons")


def get(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": "icon-fetch/1.0"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read().decode("utf-8")


def inner(svg: str) -> str:
    body = re.search(r"<svg[^>]*>(.*)</svg>", svg, re.S).group(1)
    body = re.sub(r"<title>.*?</title>", "", body, flags=re.S)
    return re.sub(r"\s+", " ", body).strip()


def main():
    os.makedirs(os.path.join(ROOT, "ui"), exist_ok=True)
    os.makedirs(os.path.join(ROOT, "stores"), exist_ok=True)
    symbols = []
    for name in UI_ICONS:
        svg = get(LUCIDE.format(name))
        open(os.path.join(ROOT, "ui", f"{name}.svg"), "w", encoding="utf-8").write(svg)
        symbols.append(
            f'<symbol id="i-{name}" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
            f'stroke-width="2" stroke-linecap="round" stroke-linejoin="round">{inner(svg)}</symbol>'
        )
        print("ui     ", name)
    for key, slug in STORE_ICONS.items():
        svg = get(SIMPLE.format(slug))
        open(os.path.join(ROOT, "stores", f"{key}.svg"), "w", encoding="utf-8").write(svg)
        symbols.append(f'<symbol id="s-{key}" viewBox="0 0 24 24" fill="currentColor">{inner(svg)}</symbol>')
        print("store  ", key, "<-", slug)
    sprite = '<svg xmlns="http://www.w3.org/2000/svg">\n' + "\n".join(symbols) + "\n</svg>\n"
    open(os.path.join(ROOT, "sprite.svg"), "w", encoding="utf-8").write(sprite)
    print("Sprite:", os.path.normpath(os.path.join(ROOT, "sprite.svg")))


if __name__ == "__main__":
    main()
