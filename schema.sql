PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS cattle_stats (
  region_id TEXT NOT NULL,
  province TEXT NOT NULL,
  city TEXT NOT NULL,
  latitude REAL,
  longitude REAL,
  hanwoo_farms INTEGER NOT NULL DEFAULT 0,
  hanwoo_heads INTEGER NOT NULL DEFAULT 0,
  beef_farms INTEGER NOT NULL DEFAULT 0,
  beef_heads INTEGER NOT NULL DEFAULT 0,
  total_farms INTEGER NOT NULL DEFAULT 0,
  total_heads INTEGER NOT NULL DEFAULT 0,
  as_of TEXT NOT NULL,
  source TEXT NOT NULL,
  data_quality TEXT NOT NULL DEFAULT 'DEMO',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (region_id, as_of, source)
);

CREATE INDEX IF NOT EXISTS idx_cattle_stats_region ON cattle_stats(province, city);
CREATE INDEX IF NOT EXISTS idx_cattle_stats_quality ON cattle_stats(data_quality);

CREATE TABLE IF NOT EXISTS simulation_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  disease_type TEXT NOT NULL CHECK (disease_type IN ('FMD', 'LSD')),
  region_id TEXT NOT NULL,
  province TEXT NOT NULL,
  city TEXT NOT NULL,
  outbreak_farms INTEGER NOT NULL,
  cull_heads INTEGER NOT NULL,
  vaccine_doses INTEGER NOT NULL,
  vial_count INTEGER NOT NULL,
  estimate_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ingestion_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ingestion_type TEXT NOT NULL CHECK (ingestion_type IN ('SEED', 'CSV', 'MAFRA', 'WEATHER')),
  source_detail TEXT NOT NULL,
  source_rows INTEGER NOT NULL DEFAULT 0,
  applied_regions INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('SUCCESS', 'PARTIAL', 'FAILED')),
  message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS weather_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  region_id TEXT NOT NULL,
  temperature_c REAL,
  precipitation_mm REAL,
  wind_kmh REAL,
  pm10 REAL,
  pm25 REAL,
  fetched_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_weather_region_time ON weather_snapshots(region_id, fetched_at DESC);
