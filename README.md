# 🎮 Games Giveaway Scanner

Najde **placené PC hry, které jsou právě zdarma**, a zobrazí je na jedné stránce
se štítkem obchodu (Steam, Epic Games, GOG, itch.io, IndieGala, Prime Gaming, Humble…).

## Zdroje dat

| Zdroj | Co přináší |
|---|---|
| **Epic Games Store** (oficiální backend) | týdenní hry zdarma + **nadcházející** („Brzy zdarma“) |
| **Steam** (vyhledávání ve slevách) | hry a DLC se slevou 100 % |
| **GOG** (katalog) | hry se slevou 100 % |
| **itch.io** (RSS výprodejů) | hry se slevou 100 % a nenulovou cenou |
| **GamerPower** API | giveawaye klíčů, IndieGala, Stove, Prime Gaming, GOG giveaway… |
| **CheapShark** API | agregátor ~30 obchodů (Humble, Fanatical, GMG, GamersGate…) |

Každý zdroj běží samostatně. Když jeden vypadne, ostatní fungují dál (stav zdrojů
je vidět dole na stránce). Duplicity ze stejného obchodu se sloučí a u karty je
vidět, které zdroje hru našly.

## 3 způsoby použití

### 1) GitHub Pages (nejlepší, bez instalace, i na mobilu)
1. Vytvoř na GitHubu repozitář a nahraj do něj tuto složku.
2. **Settings → Pages → Build and deployment → Source: „GitHub Actions“**.
3. V záložce **Actions** spusť workflow „Aktualizace a nasazení stránky“ (Run workflow).
4. Stránka poběží na `https://<tvuj-ucet>.github.io/<repozitar>/`
   a sama se aktualizuje **každé 2 hodiny**.

> GitHub po 60 dnech bez commitu v repozitáři pozastaví plánované workflowy –
> stačí je v záložce Actions znovu povolit (nebo občas něco commitnout).

### 2) GiveawayScanner.exe (pro kamaráda bez Pythonu)
- Hotové exe je v `dist/GiveawayScanner.exe`. Stačí ho poslat a spustit.
- Otevře se prohlížeč; černé okno nech otevřené, zavřením se program ukončí.
- Tlačítko **Aktualizovat** v exe přeskenuje všechny zdroje okamžitě.
- Exe můžeš sestavit znovu přes `build_exe.bat`, nebo na GitHubu:
  **Actions → Build EXE → Run workflow** (exe pak najdeš v „Artifacts“).
  Při pushnutí tagu `v*` (např. `v2.0`) se exe přiloží k Release.
- Windows SmartScreen může u neznámého exe ukázat varování →
  „Další informace → Přesto spustit“. Je to běžné u exe z PyInstalleru.

### 3) S Pythonem
```
py app.py              # lokální stránka
py scanner.py          # jen výpis do konzole
```
Nepotřebuje žádné knihovny, používá jen standardní knihovnu Pythonu 3.10+.

## Instalace jako aplikace (mobil / PC)
Stránka je PWA – nainstaluje se jako normální aplikace s ikonou a funguje i offline
(zobrazí naposledy stažená data).
- **Android (Chrome):** otevři stránku → tlačítko **Instalovat** v aplikaci, nebo menu ⋮ → *Nainstalovat aplikaci*.
- **iPhone (Safari):** tlačítko **Instalovat** ukáže návod: *Sdílet → Přidat na plochu*.
- **PC (Chrome/Edge):** tlačítko **Instalovat** nebo ikona instalace v adresním řádku.

## Ikony
Všechny ikony jsou uložené v projektu (`docs/icons/`) – nic se nenačítá z cizích serverů.
- UI ikony: [Lucide](https://lucide.dev) (ISC licence)
- loga obchodů: [Simple Icons](https://simpleicons.org) (CC0)
- znovu stáhnout / přidat ikonu: uprav seznam v `tools/fetch_icons.py` a spusť `py tools/fetch_icons.py`

Po změně souborů aplikace zvyš `VERSION` v `docs/sw.js`, aby se nainstalovaným aplikacím stáhla nová verze.

## Funkce stránky
- štítky obchodů s barvami + filtr podle obchodu (lze kombinovat více)
- filtr Hry / DLC, minimální hodnota, hledání, řazení (hodnota, brzy končí, název, obchod)
- odpočet do konce akce (žlutě, když zbývá méně než 48 h)
- sekce **Brzy zdarma** (nadcházející hry na Epicu)
- tlačítko ✓ = „už mám“ (uloží se v prohlížeči) + možnost vyzvednuté skrýt

## Struktura
```
scanner.py                 sběr ze všech zdrojů → JSON
app.py                     lokální server pro exe / Python
docs/                      statická stránka (GitHub Pages)
.github/workflows/         automatická aktualizace Pages + build exe
build_exe.bat              lokální sestavení exe
```

Ceny jsou orientační (běžná cena v daném obchodě, přepočet na $ je přibližný a slouží jen k řazení).
Před vyzvednutím ověř podmínky přímo v obchodě.
