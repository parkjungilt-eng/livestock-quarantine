import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { SEED_REGIONS } from '../src/seed-data.js';

const sqlValue = (value) => value === null || value === undefined
  ? 'NULL'
  : typeof value === 'number'
    ? String(value)
    : `'${String(value).replaceAll("'", "''")}'`;

const columns = [
  'region_id', 'province', 'city', 'latitude', 'longitude',
  'hanwoo_farms', 'hanwoo_heads', 'beef_farms', 'beef_heads',
  'total_farms', 'total_heads', 'as_of', 'source', 'data_quality',
];

const statements = SEED_REGIONS.map((row) =>
  `INSERT OR REPLACE INTO cattle_stats (${columns.join(', ')}) VALUES (${columns.map((key) => sqlValue(row[key])).join(', ')});`
);

statements.push(
  "INSERT INTO ingestion_logs (ingestion_type, source_detail, source_rows, applied_regions, status, message) VALUES ('SEED', 'DEMO_SYNTHETIC coordinates and illustrative counts', 42, 42, 'SUCCESS', 'Demo-only seed; replace through verified CSV or MAFRA ingestion before operational use.');"
);

const here = path.dirname(fileURLToPath(import.meta.url));
await writeFile(path.join(here, '..', 'seed.sql'), `-- DEMO ONLY: synthetic animal counts and approximate regional centers; not official statistics.\n${statements.join('\n')}\n`, 'utf8');
console.log(`Wrote ${SEED_REGIONS.length} demo rows to seed.sql`);
