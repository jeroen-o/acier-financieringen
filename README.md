# Acier Financieringen

Website van Acier Financieringen, gepubliceerd via GitHub Pages, met een beheerpagina voor de rentetarieven.
Alles draait binnen GitHub: geen server, geen dependencies.

## Hoe het werkt

| Pad | Inhoud |
| --- | --- |
| `public/` | Pagina's en assets van de site |
| `public/beheer/` | Beheerpagina voor de rentetarieven |
| `data/rates.json` | De actuele tarieven (bron voor `/onze-rentetarieven/`) |
| `build.js` | Bouwt `dist/`: tarieven invoegen, basispad zetten, pagina's versleutelen |
| `.github/workflows/pages.yml` | Test, bouwt en publiceert bij elke wijziging op `main` |

Bij elke push naar `main` bouwt GitHub Actions de site en zet die op GitHub Pages.

## Eenmalig instellen

1. **Pages**: Settings → Pages → Source: **GitHub Actions**.
2. Start de publicatie: Actions → "Publiceer naar GitHub Pages" → Run workflow.
3. **Optioneel wachtwoord**: Settings → Secrets and variables → Actions → New repository secret,
   naam `SITE_PASSWORD`, waarde minimaal 12 tekens. Daarna wordt de site versleuteld achter een wachtwoord gepubliceerd.

De site is standaard **zonder wachtwoord** openbaar (wel met `noindex`/`robots.txt`). Wil je hem achter een wachtwoord zetten, voeg dan secret `SITE_PASSWORD` toe (stap 1); zonder dat secret wordt onversleuteld gepubliceerd.

## Afscherming

Elke pagina wordt versleuteld gepubliceerd (AES-256-GCM, sleutel via PBKDF2 uit `SITE_PASSWORD`).
Bezoekers voeren het wachtwoord één keer per browsersessie in. Daarnaast: `noindex` op elke pagina en
een `robots.txt` die alles uitsluit.

Let op:
- De versleutelde bestanden zijn openbaar op te halen; de bescherming is zo sterk als het wachtwoord.
  Gebruik een lang, willekeurig wachtwoord.
- Afbeeldingen, stylesheets en pdf's zijn niet versleuteld en via hun directe adres bereikbaar.
- De bronbestanden in deze repository zijn niet versleuteld. Zet de repository op privé als de
  inhoud niet openbaar mag zijn (GitHub Pages op een privé-repository vereist een betaald GitHub-pakket).

## Tarieven aanpassen

1. Open de site, klik rechtsboven op "Inloggen beheer".
2. Log in met een GitHub-toegangstoken (fine-grained, alleen deze repository, permissie
   "Contents: Read and write"). Het token wordt nergens opgeslagen.
3. Pas de tarieven aan en kies "Opslaan en publiceren".

Opslaan maakt een commit op `data/rates.json`; ongeveer een minuut later staat de wijziging op de site.
De wijzigingshistorie is de git-geschiedenis van dat bestand. Ongeldige tarieven (buiten 0–25%, ontbrekende
velden) worden bij het bouwen geweigerd; de vorige versie blijft dan online.

## Lokaal bouwen

```bash
SITE_PASSWORD="<wachtwoord>" node build.js
```

```bash
node test.js
```
