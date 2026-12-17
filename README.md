# AegisFarm KR

Prototype dashboard for livestock-quarantine scenario planning, backed by Cloudflare Workers and D1.

## Data and operational limits

- The included 42-region `DEMO_SYNTHETIC` inventory is illustrative only. Coordinates are approximate city/district centers; animal and farm counts are fabricated demo values. It is not suitable for operational response.
- Load a verified MAFRA CSV or API dataset before relying on inventory figures. Official statistics can be annual; the app displays the supplied reporting period and source.
- Scenario outputs are arithmetic estimates and environmental context, not veterinary, epidemiological, vaccination, culling, or government instructions. PM10/PM2.5 are shown as environmental context and do not increase the animal-disease risk score.
- Admin access is disabled until a 14+ character `ADMIN_PASSWORD` is set as a Cloudflare secret. MAFRA credentials are also read only from the `MAFRA_API_KEY` secret and are never stored in D1 or returned to the browser.

## Local setup

1. Install Node.js 20+ and run `npm install`.
2. Create a local D1 database and load the schema/seed:

   ```sh
   npx wrangler d1 execute aegisfarm-db --local --file=./schema.sql
   npx wrangler d1 execute aegisfarm-db --local --file=./seed.sql
   npx wrangler dev
   ```

## Cloudflare setup

1. `npx wrangler login`
2. `npx wrangler d1 create aegisfarm-db`, then put the returned `database_id` in `wrangler.jsonc`.
3. `npx wrangler d1 execute aegisfarm-db --remote --yes --file=./schema.sql`
4. `npx wrangler d1 execute aegisfarm-db --remote --yes --file=./seed.sql`
5. Set admin access with `npx wrangler secret put ADMIN_PASSWORD`.
6. Optionally set the API credential with `npx wrangler secret put MAFRA_API_KEY`.
7. Deploy with `npx wrangler deploy`.

Use the MAFRA portal's current API URL/Grid ID for ingestion. API keys are secrets: do not put them in `wrangler.jsonc`, SQL, browser storage, or source control.

## API

- `GET /api/regions?province=&q=` — regional inventory and coordinates
- `POST /api/calculate` — scenario arithmetic, neighbor distances, and optional weather context
- `POST /api/ingest/csv` — authenticated CSV import
- `POST /api/ingest/mafra` — authenticated MAFRA Grid API import
- `GET /api/news` — Google News RSS headlines
- `POST /api/admin/login`, `GET /api/admin/overview`, `POST /api/admin/reseed`, `POST /api/admin/collect-weather`
