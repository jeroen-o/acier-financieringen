# Acier Financieringen

Website van Acier Financieringen met een beveiligde beheerpagina voor de rentetarieven.
Geen dependencies en geen build-step; alleen Node.js 18 of hoger.

## Starten

```bash
cp .env.example .env
```

```bash
node server.js
```

De site draait daarna op http://localhost:3000, het beheer op `/beheer/`.

## Opbouw

| Pad | Inhoud |
| --- | --- |
| `public/` | Statische pagina's en assets van de site |
| `public/beheer/` | Beheerpagina voor de rentetarieven |
| `data/rates.json` | De actuele tarieven (bron voor `/onze-rentetarieven/`) |
| `data/history.jsonl` | Wijzigingslog: wie, wanneer, welke tarieven (niet in git) |
| `server.js` | Webserver, inloggen en tarieven-API |
| `test.js` | Rooktest (`node test.js`) |

De tabellen op `/onze-rentetarieven/` worden bij elk verzoek door de server opgebouwd uit
`data/rates.json`. Na "Opslaan en publiceren" staan wijzigingen dus direct live.

## Inloggen instellen

Zonder ingestelde inlogmethode is het beheer niet bereikbaar. Beide methoden kunnen naast elkaar.

### Wachtwoord

```bash
node server.js hash "<wachtwoord van minimaal 12 tekens>"
```

Zet de hash in `.env` als `ADMIN_PASSWORD_HASH`. De gebruikersnaam is `ADMIN_USERNAME` (standaard `beheer`).
Na 5 mislukte pogingen is inloggen vanaf dat IP-adres 15 minuten geblokkeerd.

### Microsoft (Entra ID)

1. Maak in het Entra-beheercentrum een app-registratie aan (single tenant).
2. Voeg als redirect-URI (type Web) toe: `<BASE_URL>/api/auth/microsoft/callback`.
3. Maak een client secret aan.
4. Vul in `.env`: `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET`, `BASE_URL` en
   `ENTRA_ALLOWED_USERS` (kommagescheiden accounts die mogen beheren).

Alleen accounts uit de eigen tenant die in `ENTRA_ALLOWED_USERS` staan krijgen toegang.

## Testomgeving

Zet `STAGING_PASSWORD_HASH` (zelfde `hash`-commando) en eventueel `STAGING_USERNAME` (standaard `test`).
Dan geldt voor de hele site, inclusief assets, API en beheer:

- de browser vraagt eerst om gebruikersnaam en wachtwoord (HTTP Basic, alleen gebruiken over https);
- elke respons krijgt `X-Robots-Tag: noindex, nofollow, noarchive`, elke pagina een `noindex`-metatag,
  en `/robots.txt` sluit alles uit.

Laat `STAGING_PASSWORD_HASH` leeg op productie.

## Hosting

- Zet `NODE_ENV=production` (cookies alleen over https) en een vaste `SESSION_SECRET`.
- `data/` moet beschrijfbaar en persistent zijn. Op hosting met een vluchtig bestandssysteem:
  wijs `DATA_DIR` naar een gekoppelde schijf, anders gaan wijzigingen bij een herstart verloren.
- Draai de server achter https (reverse proxy of platform-TLS).
