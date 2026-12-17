import { SEED_REGIONS } from './seed-data.js';

const encoder = new TextEncoder();
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const DEMO_NOTICE = '초기 통계는 임의의 데모값입니다. 공식 자료를 적재하기 전에는 방역 조치 판단에 사용하지 마세요.';
const API_ORIGIN = 'http://211.237.50.150:7080/openapi';

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: JSON_HEADERS });
const fail = (status, message) => json({ error: message }, status);
const clamp = (n, min, max) => Math.min(max, Math.max(min, Number.isFinite(n) ? n : min));
const asNumber = (value, fallback = 0) => {
  const text = String(value ?? '').replaceAll(',', '').trim();
  if (!text) return fallback;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : fallback;
};
const normal = (value) => String(value ?? '').replace(/[\s·ㆍ]/g, '').toLowerCase()
  .replace(/(특별자치도|특별자치시|광역시|특별시|도|시|군|구)$/g, '');
const normalizeColumn = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9가-힣]/g, '');
const slug = (value) => encodeURIComponent(normal(value)).replaceAll('%', '_').slice(0, 60);

function requireDb(env) {
  if (!env.DB) throw new HttpError(503, 'D1 데이터베이스가 연결되지 않았습니다. wrangler.jsonc의 DB 바인딩을 확인하세요.');
  return env.DB;
}

function headersFor(request) {
  const headers = new Headers(JSON_HEADERS);
  const origin = request.headers.get('Origin');
  const ownOrigin = new URL(request.url).origin;
  if (origin && origin === ownOrigin) headers.set('access-control-allow-origin', origin);
  headers.set('vary', 'Origin');
  return headers;
}

async function requestJson(request) {
  try { return await request.json(); }
  catch { throw new HttpError(400, '올바른 JSON 요청이 아닙니다.'); }
}

async function getRegions(db, { province = '', q = '' } = {}) {
  const result = await db.prepare(`
    SELECT region_id, province, city, latitude, longitude,
      hanwoo_farms, hanwoo_heads, beef_farms, beef_heads,
      total_farms, total_heads, as_of, source, data_quality, updated_at
    FROM (
      SELECT *, ROW_NUMBER() OVER (
        PARTITION BY region_id
        ORDER BY CASE data_quality WHEN 'OFFICIAL' THEN 0 WHEN 'USER_UPLOAD' THEN 1 ELSE 2 END,
                 updated_at DESC, as_of DESC
      ) AS rank_no
      FROM cattle_stats
    )
    WHERE rank_no = 1
    ORDER BY province, city
  `).all();
  const provinceKey = normal(province);
  const queryKey = normal(q);
  return (result.results || []).filter((row) =>
    (!provinceKey || normal(row.province) === provinceKey) &&
    (!queryKey || normal(row.city).includes(queryKey) || normal(row.province).includes(queryKey))
  );
}

function haversineKm(aLat, aLon, bLat, bLon) {
  const rad = (n) => n * Math.PI / 180;
  const dLat = rad(bLat - aLat), dLon = rad(bLon - aLon);
  const value = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

async function getWeather(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const weatherUrl = new URL('https://api.open-meteo.com/v1/forecast');
  weatherUrl.search = new URLSearchParams({
    latitude: String(lat), longitude: String(lon),
    current: 'temperature_2m,precipitation,wind_speed_10m',
    daily: 'temperature_2m_max,precipitation_sum,wind_speed_10m_max',
    forecast_days: '7', timezone: 'Asia/Seoul',
  }).toString();
  const airUrl = new URL('https://air-quality-api.open-meteo.com/v1/air-quality');
  airUrl.search = new URLSearchParams({
    latitude: String(lat), longitude: String(lon), hourly: 'pm10,pm2_5',
    forecast_days: '5', timezone: 'Asia/Seoul',
  }).toString();
  const options = { signal: AbortSignal.timeout(8500), headers: { accept: 'application/json' } };
  const [weatherResponse, airResponse] = await Promise.allSettled([fetch(weatherUrl, options), fetch(airUrl, options)]);
  const takeJson = async (settled) => {
    if (settled.status !== 'fulfilled' || !settled.value.ok) return null;
    try { return await settled.value.json(); } catch { return null; }
  };
  const [weather, air] = await Promise.all([takeJson(weatherResponse), takeJson(airResponse)]);
  if (!weather && !air) return null;
  const daily = (weather?.daily?.time || []).map((date, i) => ({
    date,
    temperatureMax: weather?.daily?.temperature_2m_max?.[i] ?? null,
    precipitationMm: weather?.daily?.precipitation_sum?.[i] ?? null,
    windKmh: weather?.daily?.wind_speed_10m_max?.[i] ?? null,
  }));
  const mean = (values) => {
    const valid = (values || []).slice(0, 24).filter(Number.isFinite);
    return valid.length ? valid.reduce((sum, value) => sum + value, 0) / valid.length : null;
  };
  return {
    current: weather?.current || null,
    daily,
    airQuality: { pm10: mean(air?.hourly?.pm10), pm25: mean(air?.hourly?.pm2_5), unit: 'μg/m³' },
    attribution: 'Weather and air quality forecast: Open-Meteo; air-quality model data: CAMS ENSEMBLE.',
  };
}

function scenarioMath(body, region, weather) {
  const outbreakFarms = Math.round(clamp(asNumber(body.outbreakFarms), 0, 100000));
  const averageHerd = clamp(asNumber(body.averageHerd), 0, 1000000);
  const cullingPercent = clamp(asNumber(body.cullingPercent), 0, 100);
  const vaccineCoveragePercent = clamp(asNumber(body.vaccineCoveragePercent), 0, 100);
  const dosesPerAnimal = clamp(asNumber(body.dosesPerAnimal, 1), 0.1, 20);
  const vialCapacity = Math.max(1, Math.round(clamp(asNumber(body.vialCapacity, 10), 1, 10000)));
  const wastagePercent = clamp(asNumber(body.wastagePercent), 0, 100);
  const affectedHeads = Math.round(outbreakFarms * averageHerd);
  const cullHeads = Math.round(affectedHeads * cullingPercent / 100);
  const vaccineDoses = Math.ceil(affectedHeads * vaccineCoveragePercent / 100 * dosesPerAnimal * (1 + wastagePercent / 100));
  const vialCount = Math.ceil(vaccineDoses / vialCapacity);
  const staffPerFarm = clamp(asNumber(body.staffPerFarm), 0, 100);
  const disinfectionPerFarm = clamp(asNumber(body.disinfectionLitersPerFarm), 0, 100000);
  const staffCount = Math.ceil(outbreakFarms * staffPerFarm);
  const disinfectionLiters = Math.ceil(outbreakFarms * disinfectionPerFarm);
  const unitVaccineCost = clamp(asNumber(body.vaccineCostPerDose), 0, 100000000);
  const cullCompensation = clamp(asNumber(body.compensationPerHead), 0, 1000000000);
  const staffDailyCost = clamp(asNumber(body.staffCostPerPersonDay), 0, 100000000);
  const disinfectionUnitCost = clamp(asNumber(body.disinfectionCostPerLiter), 0, 100000000);
  const workDays = clamp(asNumber(body.workDays, 1), 1, 365);
  const costInputsProvided = [unitVaccineCost, cullCompensation, staffDailyCost, disinfectionUnitCost].some((v) => v > 0);
  const estimatedBudget = costInputsProvided
    ? Math.round(vaccineDoses * unitVaccineCost + cullHeads * cullCompensation + staffCount * staffDailyCost * workDays + disinfectionLiters * disinfectionUnitCost)
    : null;
  const neighbors = region?.latitude == null ? [] : (body.regions || [])
    .filter((candidate) => candidate.region_id !== region.region_id && candidate.latitude != null && candidate.longitude != null)
    .map((candidate) => ({ regionId: candidate.region_id, province: candidate.province, city: candidate.city,
      distanceKm: Number(haversineKm(region.latitude, region.longitude, candidate.latitude, candidate.longitude).toFixed(1)) }))
    .filter((candidate) => candidate.distanceKm <= 40)
    .sort((a, b) => a.distanceKm - b.distanceKm);
  const suitableDay = weather?.daily?.filter((day) => day.precipitationMm != null && day.windKmh != null)
    .sort((a, b) => (a.precipitationMm + a.windKmh * 0.1) - (b.precipitationMm + b.windKmh * 0.1))[0]?.date || null;
  const firstForecast = weather?.daily?.[0];
  const environmentalIndex = firstForecast
    ? Math.round(clamp(100 - Math.max(0, firstForecast.precipitationMm || 0) * 1.4 - Math.max(0, firstForecast.windKmh || 0) * 0.7, 0, 100))
    : null;
  return {
    diseaseType: body.diseaseType === 'LSD' ? 'LSD' : 'FMD',
    regionId: region?.region_id || String(body.regionId || ''),
    province: region?.province || '', city: region?.city || '',
    assumptions: { outbreakFarms, averageHerd, cullingPercent, vaccineCoveragePercent, dosesPerAnimal, vialCapacity, wastagePercent, staffPerFarm, disinfectionPerFarm, workDays },
    affectedHeads, cullHeads, vaccineDoses, vialCount, staffCount, disinfectionLiters, estimatedBudget,
    neighbors,
    weather,
    environmentalIndex,
    workWindowHint: suitableDay,
    notice: '산술 시나리오와 환경 참고정보일 뿐 역학예측·수의학적 처방·공식 살처분/접종 명령이 아닙니다. 실제 방역은 관할 기관과 수의사의 지침을 따르세요.',
    demoData: region?.data_quality === 'DEMO',
  };
}

function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  const input = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') { field += '"'; i++; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(field); field = ''; }
    else if (char === '\n') { row.push(field.replace(/\r$/, '')); if (row.some((value) => value.trim())) rows.push(row); row = []; field = ''; }
    else field += char;
    if (rows.length > 5001) throw new HttpError(413, 'CSV는 5,000행 이하만 적재할 수 있습니다.');
  }
  row.push(field.replace(/\r$/, ''));
  if (row.some((value) => value.trim())) rows.push(row);
  if (quoted) throw new HttpError(400, 'CSV 따옴표가 닫히지 않았습니다.');
  return rows;
}

function parseCsvRows(text, species = 'both') {
  const matrix = parseCsv(text);
  if (matrix.length < 2) throw new HttpError(400, '헤더와 한 행 이상의 데이터가 필요합니다.');
  const headers = matrix[0].map((header) => normalizeColumn(header));
  const find = (row, aliases) => {
    const index = headers.findIndex((header) => aliases.some((alias) => header === normalizeColumn(alias) || header.includes(normalizeColumn(alias))));
    return index < 0 ? '' : row[index] ?? '';
  };
  const provinceAliases = ['시도', '시도명', '광역시도', 'SIDO_NM', 'CTPRVN_NM', 'PROVINCE'];
  const cityAliases = ['시군', '시군구', '시군구명', '시군명', 'SIGUNGU_NM', 'SGG_NM', 'CITY', 'COUNTY'];
  const farmsAliases = ['농가수', '호수', '농장수', 'FARM_CNT', 'FARM_COUNT', 'FARM'];
  const headsAliases = ['두수', '사육두수', '사육마릿수', 'HEAD_CNT', 'CATTLE_CNT', 'ANIMAL_CNT', 'HEADS'];
  const hanwooFarmAliases = ['한우농가수', '한우농가', 'HANWOO_FARM_CNT'];
  const hanwooHeadAliases = ['한우두수', '한우사육두수', 'HANWOO_HEAD_CNT'];
  const beefFarmAliases = ['육우농가수', '육우농가', 'BEEF_FARM_CNT'];
  const beefHeadAliases = ['육우두수', '육우사육두수', 'BEEF_HEAD_CNT'];
  const asOfAliases = ['기준년월', '기준월', '기준일자', '기준연도', '통계년월', '년도', 'YEAR', 'STD_YM', 'BASE_YM', 'AS_OF'];
  const breedAliases = ['품종', '축종', 'breed', 'species'];
  return matrix.slice(1).map((row) => {
    const province = find(row, provinceAliases).trim();
    const city = find(row, cityAliases).trim();
    if (!city) return null;
    const genericFarms = asNumber(find(row, farmsAliases), NaN);
    const genericHeads = asNumber(find(row, headsAliases), NaN);
    const splitHeaders = [...hanwooFarmAliases, ...hanwooHeadAliases, ...beefFarmAliases, ...beefHeadAliases].map(normalizeColumn);
    const hasSplit = headers.some((header) => splitHeaders.some((alias) => header === alias || header.includes(alias)));
    const breedValue = normal(find(row, breedAliases));
    const rowSpecies = species === 'both' ? (breedValue.includes('육우') || breedValue.includes('beef') ? 'beef' : 'hanwoo') : species;
    const genericHanwoo = !hasSplit && rowSpecies === 'hanwoo';
    const genericBeef = !hasSplit && rowSpecies === 'beef';
    const hf = asNumber(find(row, hanwooFarmAliases), genericHanwoo ? genericFarms : 0);
    const hh = asNumber(find(row, hanwooHeadAliases), genericHanwoo ? genericHeads : 0);
    const bf = asNumber(find(row, beefFarmAliases), genericBeef ? genericFarms : 0);
    const bh = asNumber(find(row, beefHeadAliases), genericBeef ? genericHeads : 0);
    const region = matchSeedRegion(province, city);
    return {
      region_id: region?.region_id || `CSV-${slug(province || 'UNKNOWN')}-${slug(city)}`,
      province: province || region?.province || '미상', city,
      latitude: region?.latitude ?? null, longitude: region?.longitude ?? null,
      hanwoo_farms: Number.isFinite(hf) ? Math.max(0, Math.round(hf)) : 0,
      hanwoo_heads: Number.isFinite(hh) ? Math.max(0, Math.round(hh)) : 0,
      beef_farms: Number.isFinite(bf) ? Math.max(0, Math.round(bf)) : 0,
      beef_heads: Number.isFinite(bh) ? Math.max(0, Math.round(bh)) : 0,
      as_of: find(row, asOfAliases).trim().replace(/[^0-9-]/g, '').slice(0, 10) || 'UNSPECIFIED',
    };
  }).filter(Boolean);
}

function matchSeedRegion(province, city) {
  const p = normal(province), c = normal(city);
  return SEED_REGIONS.find((region) => normal(region.city) === c && (!p || normal(region.province) === p))
    || SEED_REGIONS.find((region) => normal(region.city) === c);
}

function rowStatement(db, row, source, quality, species = 'both') {
  const hanwooFarms = species === 'beef' ? 'cattle_stats.hanwoo_farms' : 'excluded.hanwoo_farms';
  const hanwooHeads = species === 'beef' ? 'cattle_stats.hanwoo_heads' : 'excluded.hanwoo_heads';
  const beefFarms = species === 'hanwoo' ? 'cattle_stats.beef_farms' : 'excluded.beef_farms';
  const beefHeads = species === 'hanwoo' ? 'cattle_stats.beef_heads' : 'excluded.beef_heads';
  return db.prepare(`INSERT INTO cattle_stats (
      region_id, province, city, latitude, longitude, hanwoo_farms, hanwoo_heads,
      beef_farms, beef_heads, total_farms, total_heads, as_of, source, data_quality
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(region_id, as_of, source) DO UPDATE SET
      province=excluded.province, city=excluded.city,
      latitude=COALESCE(excluded.latitude, cattle_stats.latitude), longitude=COALESCE(excluded.longitude, cattle_stats.longitude),
      hanwoo_farms=${hanwooFarms}, hanwoo_heads=${hanwooHeads},
      beef_farms=${beefFarms}, beef_heads=${beefHeads},
      total_farms=${hanwooFarms}+${beefFarms}, total_heads=${hanwooHeads}+${beefHeads},
      data_quality=excluded.data_quality, updated_at=CURRENT_TIMESTAMP`
  ).bind(row.region_id, row.province, row.city, row.latitude, row.longitude,
    row.hanwoo_farms, row.hanwoo_heads, row.beef_farms, row.beef_heads,
    row.hanwoo_farms + row.beef_farms, row.hanwoo_heads + row.beef_heads,
    row.as_of, source, quality);
}

async function batchStatements(db, statements) {
  for (let i = 0; i < statements.length; i += 100) await db.batch(statements.slice(i, i + 100));
}

async function logIngestion(db, type, source, rows, regions, status, message) {
  await db.prepare(`INSERT INTO ingestion_logs
    (ingestion_type, source_detail, source_rows, applied_regions, status, message)
    VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(type, source.slice(0, 160), rows, regions, status, message.slice(0, 500)).run();
}

function base64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/g, '');
}

async function signToken(password, payloadText) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(payloadText));
  return base64Url(new Uint8Array(signature));
}

async function verifyAdmin(request, env) {
  const authorization = request.headers.get('authorization') || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  const [payload, signature] = token.split('.');
  if (!env.ADMIN_PASSWORD || !payload || !signature) return false;
  const expected = await signToken(env.ADMIN_PASSWORD, payload);
  if (expected.length !== signature.length) return false;
  let different = 0;
  for (let i = 0; i < expected.length; i++) different |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  if (different) return false;
  try { return JSON.parse(atob(payload.replaceAll('-', '+').replaceAll('_', '/'))).exp > Date.now(); }
  catch { return false; }
}

async function guardAdmin(request, env) {
  if (!env.ADMIN_PASSWORD) throw new HttpError(503, '관리자 로그인은 설정되어 있지 않습니다. Cloudflare에서 ADMIN_PASSWORD 시크릿을 등록하세요.');
  if (!(await verifyAdmin(request, env))) throw new HttpError(401, '관리자 인증이 필요합니다.');
}

async function adminLogin(request, env) {
  if (!env.ADMIN_PASSWORD) return fail(503, 'ADMIN_PASSWORD 시크릿을 설정한 뒤 관리자 기능을 사용할 수 있습니다.');
  if (env.ADMIN_PASSWORD.length < 14) return fail(503, 'ADMIN_PASSWORD는 14자 이상의 비밀번호로 설정해야 합니다.');
  const body = await requestJson(request);
  const supplied = String(body.password || '');
  const [expectedHash, suppliedHash] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(env.ADMIN_PASSWORD)),
    crypto.subtle.digest('SHA-256', encoder.encode(supplied)),
  ]);
  const a = new Uint8Array(expectedHash), b = new Uint8Array(suppliedHash);
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a[i] ^ b[i];
  if (mismatch || supplied.length > 256) return fail(401, '비밀번호가 올바르지 않습니다.');
  const payload = base64Url(encoder.encode(JSON.stringify({ sub: 'admin', exp: Date.now() + 4 * 60 * 60 * 1000 })));
  return json({ token: `${payload}.${await signToken(env.ADMIN_PASSWORD, payload)}`, expiresIn: 14400 });
}

function extractMafraRows(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];
  const value = Object.values(payload).find((item) => item && typeof item === 'object' && ('row' in item || 'rows' in item));
  const container = value || payload;
  const rows = container.row || container.rows || container.data || [];
  if (Array.isArray(rows)) return rows;
  return rows && typeof rows === 'object' ? [rows] : [];
}

function findObjectValue(object, aliases) {
  const keys = Object.keys(object).map((key) => [normalizeColumn(key), key]);
  const entry = keys.find(([key]) => aliases.some((alias) => key === normalizeColumn(alias) || key.includes(normalizeColumn(alias))));
  return entry ? object[entry[1]] : '';
}

async function fetchMafra(body, env) {
  if (!env.MAFRA_API_KEY) throw new HttpError(503, 'MAFRA_API_KEY 시크릿이 등록되지 않았습니다.');
  const gridId = String(body.gridId || '').trim();
  if (!/^Grid_[A-Za-z0-9_]+$/.test(gridId)) throw new HttpError(400, 'Grid ID 형식이 올바르지 않습니다.');
  const species = body.species === 'beef' ? 'beef' : 'hanwoo';
  const rows = [];
  let total = Infinity;
  const pageSize = 500;
  for (let start = 1; start <= 5000 && start <= total; start += pageSize) {
    const end = Math.min(start + pageSize - 1, 5000);
    const url = `${API_ORIGIN}/${encodeURIComponent(env.MAFRA_API_KEY)}/json/${encodeURIComponent(gridId)}/${start}/${end}`;
    let response;
    try { response = await fetch(url, { signal: AbortSignal.timeout(10000), headers: { accept: 'application/json' } }); }
    catch { throw new HttpError(502, 'MAFRA API 연결에 실패했습니다. Grid ID와 서버 접근성을 확인하세요.'); }
    const text = await response.text();
    if (!response.ok) throw new HttpError(502, `MAFRA API 응답 오류 (${response.status})`);
    let payload;
    try { payload = JSON.parse(text); } catch { throw new HttpError(502, 'MAFRA JSON 응답을 읽을 수 없습니다. Grid ID와 API 응답 형식을 확인하세요.'); }
    const root = payload && typeof payload === 'object' ? Object.values(payload).find((item) => item && typeof item === 'object' && ('totalCnt' in item || 'totalCount' in item)) || payload : {};
    total = asNumber(root.totalCnt ?? root.totalCount, rows.length);
    rows.push(...extractMafraRows(payload));
    if (extractMafraRows(payload).length < pageSize) break;
  }
  const mapped = rows.map((raw) => {
    const province = String(findObjectValue(raw, ['SIDO_NM', 'SIDO', 'CTPRVN_NM', '시도명', '시도'])).trim();
    const city = String(findObjectValue(raw, ['SIGUNGU_NM', 'SGG_NM', 'SIGUNGU', '시군구명', '시군명', '시군구'])).trim();
    const farms = Math.max(0, Math.round(asNumber(findObjectValue(raw, ['FARM_CNT', 'FARM_COUNT', 'FARM_CO', 'HO_CNT', '농가수', '호수']))));
    const heads = Math.max(0, Math.round(asNumber(findObjectValue(raw, ['HEAD_CNT', 'ANIMAL_CNT', 'CATTLE_CNT', 'SU_CNT', '두수', '사육두수']))));
    const period = String(findObjectValue(raw, ['STD_YM', 'STDR_YM', 'BASE_YM', '기준년월', '기준월', '기준년도', '년도', 'YEAR'])).trim().replace(/[^0-9-]/g, '').slice(0, 10) || 'UNSPECIFIED';
    const seed = matchSeedRegion(province, city);
    const region_id = seed?.region_id || `MAFRA-${slug(province || 'UNKNOWN')}-${slug(city)}`;
    return {
      region_id, province: province || seed?.province || '미상', city: city || '미상',
      latitude: seed?.latitude ?? null, longitude: seed?.longitude ?? null,
      hanwoo_farms: species === 'hanwoo' ? farms : 0,
      hanwoo_heads: species === 'hanwoo' ? heads : 0,
      beef_farms: species === 'beef' ? farms : 0,
      beef_heads: species === 'beef' ? heads : 0,
      as_of: period,
    };
  }).filter((row) => row.city !== '미상');
  if (!mapped.length) throw new HttpError(502, '응답에서 시도·시군과 사육규모 필드를 찾지 못했습니다. 현재 Grid ID의 열 이름을 확인하세요.');
  return { rows: mapped, total };
}

async function ingestMafra(request, env) {
  await guardAdmin(request, env);
  const body = await requestJson(request);
  const db = requireDb(env);
  try {
    const result = await fetchMafra(body, env);
    const species = body.species === 'beef' ? 'beef' : 'hanwoo';
    const statements = result.rows.map((row) => rowStatement(db, row, 'MAFRA', 'OFFICIAL', species));
    await batchStatements(db, statements);
    const partial = result.total > result.rows.length;
    await logIngestion(db, 'MAFRA', `Grid ${body.gridId}; ${species}`, result.total, result.rows.length, partial ? 'PARTIAL' : 'SUCCESS', partial ? '5,000행 한도까지 적재했습니다. 나머지 행은 별도 적재가 필요합니다.' : 'API key was used transiently and was not stored.');
    return json({ importedRows: result.rows.length, sourceRows: result.total, partial, notice: '공식 원본의 기준연월을 확인하세요. 미등록 시군은 좌표가 없을 수 있습니다.' });
  } catch (error) {
    const safeMessage = env.MAFRA_API_KEY ? String(error.message).replaceAll(env.MAFRA_API_KEY, '[redacted]') : error.message;
    await logIngestion(db, 'MAFRA', `Grid ${String(body.gridId || '').slice(0, 80)}`, 0, 0, 'FAILED', safeMessage);
    throw error;
  }
}

async function ingestCsv(request, env) {
  await guardAdmin(request, env);
  const form = await request.formData();
  const file = form.get('file');
  if (!(file instanceof File)) throw new HttpError(400, 'CSV 파일을 선택하세요.');
  if (file.size > 5 * 1024 * 1024) throw new HttpError(413, 'CSV는 5MB 이하만 업로드할 수 있습니다.');
  const kind = ['hanwoo', 'beef', 'both'].includes(form.get('species')) ? form.get('species') : 'both';
  const bytes = await file.arrayBuffer();
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { try { text = new TextDecoder('euc-kr').decode(bytes); } catch { throw new HttpError(400, 'UTF-8 또는 EUC-KR CSV만 지원합니다.'); } }
  const rows = parseCsvRows(text, kind);
  if (!rows.length) throw new HttpError(400, 'CSV에서 시군 데이터를 찾지 못했습니다.');
  const db = requireDb(env);
  const statements = rows.map((row) => rowStatement(db, row, 'CSV_USER', 'USER_UPLOAD', kind));
  await batchStatements(db, statements);
  await logIngestion(db, 'CSV', `${file.name.slice(0, 100)} (${kind})`, rows.length, rows.length, 'SUCCESS', '사용자 업로드 자료; 보고기간과 출처를 확인하세요.');
  return json({ importedRows: rows.length, message: 'CSV 적재가 완료됐습니다. 업로드한 원본의 기준년월과 출처를 확인하세요.' });
}

function decodeXml(value) {
  return value.replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"').replaceAll('&apos;', "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

async function newsFeed() {
  const url = 'https://news.google.com/rss/search?q=%EA%B5%AC%EC%A0%9C%EC%97%AD+OR+%EB%9F%BC%ED%94%BC%EC%8A%A4%ED%82%A8%EB%B3%91&hl=ko&gl=KR&ceid=KR%3Ako';
  const response = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { accept: 'application/rss+xml, application/xml, text/xml' } });
  if (!response.ok) throw new HttpError(502, '뉴스 피드를 가져오지 못했습니다.');
  const xml = await response.text();
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 6).map((match) => {
    const get = (tag) => decodeXml(match[1].match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`))?.[1] || '').replace(/<[^>]+>/g, '').trim();
    const link = match[1].match(/<link>([\s\S]*?)<\/link>/)?.[1]?.trim() || '';
    return { title: get('title'), link: decodeXml(link), publishedAt: get('pubDate'), source: get('source') };
  }).filter((item) => item.title && /^https:\/\//.test(item.link));
  return json({ items, source: 'Google News RSS', fetchedAt: new Date().toISOString() });
}

async function adminOverview(env) {
  const db = requireDb(env);
  const [regions, simulations, ingestions, weather] = await Promise.all([
    db.prepare("SELECT COUNT(DISTINCT region_id) AS total, SUM(CASE WHEN data_quality='DEMO' THEN 1 ELSE 0 END) AS demo_rows FROM cattle_stats").first(),
    db.prepare('SELECT * FROM simulation_logs ORDER BY id DESC LIMIT 30').all(),
    db.prepare('SELECT * FROM ingestion_logs ORDER BY id DESC LIMIT 30').all(),
    db.prepare('SELECT * FROM weather_snapshots ORDER BY fetched_at DESC LIMIT 30').all(),
  ]);
  return json({ regions, regionRows: await getRegions(db), simulations: simulations.results || [], ingestions: ingestions.results || [], weather: weather.results || [], demoNotice: DEMO_NOTICE });
}

async function publicStats(env) {
  const db = requireDb(env);
  const row = await db.prepare('SELECT COUNT(*) AS simulations FROM simulation_logs').first();
  return json({ simulations: Number(row?.simulations || 0) });
}

async function reseed(env) {
  const db = requireDb(env);
  await db.prepare("DELETE FROM cattle_stats WHERE source='DEMO_SYNTHETIC'").run();
  await batchStatements(db, SEED_REGIONS.map((row) => rowStatement(db, row, row.source, 'DEMO')));
  await logIngestion(db, 'SEED', 'DEMO_SYNTHETIC 42 regions', 42, 42, 'SUCCESS', DEMO_NOTICE);
  return json({ regions: SEED_REGIONS.length, message: DEMO_NOTICE });
}

async function collectWeather(env) {
  const db = requireDb(env);
  const regions = await getRegions(db);
  const located = regions.filter((row) => row.latitude != null && row.longitude != null).slice(0, 100);
  if (!located.length) throw new HttpError(400, '좌표가 있는 시군이 없습니다.');
  const lat = located.map((row) => row.latitude).join(',');
  const lon = located.map((row) => row.longitude).join(',');
  const weatherUrl = new URL('https://api.open-meteo.com/v1/forecast');
  weatherUrl.search = new URLSearchParams({ latitude: lat, longitude: lon, current: 'temperature_2m,precipitation,wind_speed_10m', timezone: 'Asia/Seoul' }).toString();
  const airUrl = new URL('https://air-quality-api.open-meteo.com/v1/air-quality');
  airUrl.search = new URLSearchParams({ latitude: lat, longitude: lon, hourly: 'pm10,pm2_5', forecast_days: '1', timezone: 'Asia/Seoul' }).toString();
  const [wx, aq] = await Promise.all([fetch(weatherUrl, { signal: AbortSignal.timeout(12000) }), fetch(airUrl, { signal: AbortSignal.timeout(12000) })]);
  if (!wx.ok) throw new HttpError(502, `기상 API 응답 오류 (${wx.status})`);
  const weatherData = await wx.json();
  const airData = aq.ok ? await aq.json() : null;
  const wxRows = Array.isArray(weatherData) ? weatherData : [weatherData];
  const airRows = Array.isArray(airData) ? airData : airData ? [airData] : [];
  const statements = located.map((region, i) => {
    const current = wxRows[i]?.current || {};
    const average = (values) => {
      const valid = (values || []).slice(0, 24).filter(Number.isFinite);
      return valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null;
    };
    const air = airRows[i]?.hourly || {};
    return db.prepare(`INSERT INTO weather_snapshots (region_id, temperature_c, precipitation_mm, wind_kmh, pm10, pm25)
      VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(region.region_id, current.temperature_2m ?? null, current.precipitation ?? null,
        current.wind_speed_10m ?? null, average(air.pm10), average(air.pm2_5));
  });
  await batchStatements(db, statements);
  await logIngestion(db, 'WEATHER', 'Open-Meteo forecast and CAMS air quality', located.length, located.length,
    aq.ok ? 'SUCCESS' : 'PARTIAL', aq.ok ? '환경 관측 참고정보 저장 완료.' : '기상 저장 완료, 대기질 API는 응답하지 않음.');
  return json({ collected: located.length, airQualityAvailable: aq.ok, attribution: 'Open-Meteo; CAMS ENSEMBLE' });
}

async function calculate(request, env) {
  const body = await requestJson(request);
  const db = requireDb(env);
  const regions = await getRegions(db);
  const region = regions.find((item) => item.region_id === body.regionId);
  if (!region) throw new HttpError(404, '시군을 찾을 수 없습니다.');
  const weather = await getWeather(region.latitude, region.longitude).catch(() => null);
  const result = scenarioMath({ ...body, regions }, region, weather);
  await db.prepare(`INSERT INTO simulation_logs
    (disease_type, region_id, province, city, outbreak_farms, cull_heads, vaccine_doses, vial_count, estimate_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(result.diseaseType, region.region_id, region.province, region.city,
      result.assumptions.outbreakFarms, result.cullHeads, result.vaccineDoses, result.vialCount,
      JSON.stringify({ assumptions: result.assumptions, staffCount: result.staffCount, disinfectionLiters: result.disinfectionLiters, estimatedBudget: result.estimatedBudget }))
    .run();
  return json(result);
}

async function routeApi(request, env, url) {
  const path = url.pathname;
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...Object.fromEntries(headersFor(request)), 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type,authorization' } });
  if (path === '/api/regions' && request.method === 'GET') {
    const regions = await getRegions(requireDb(env), { province: url.searchParams.get('province') || '', q: url.searchParams.get('q') || '' });
    const demo = regions.length > 0 && regions.every((row) => row.data_quality === 'DEMO');
    return json({ regions, total: regions.length, dataQuality: demo ? 'DEMO' : 'MIXED_OR_IMPORTED', notice: demo ? DEMO_NOTICE : '원본의 출처와 기준년월을 확인하세요.' });
  }
  if (path === '/api/stats' && request.method === 'GET') return publicStats(env);
  if (path === '/api/calculate' && request.method === 'POST') return calculate(request, env);
  if (path === '/api/news' && request.method === 'GET') return newsFeed();
  if (path === '/api/ingest/csv' && request.method === 'POST') return ingestCsv(request, env);
  if (path === '/api/ingest/mafra' && request.method === 'POST') return ingestMafra(request, env);
  if (path === '/api/admin/login' && request.method === 'POST') return adminLogin(request, env);
  if (path === '/api/admin/overview' && request.method === 'GET') { await guardAdmin(request, env); return adminOverview(env); }
  if (path === '/api/admin/reseed' && request.method === 'POST') { await guardAdmin(request, env); return reseed(env); }
  if (path === '/api/admin/collect-weather' && request.method === 'POST') { await guardAdmin(request, env); return collectWeather(env); }
  return fail(404, '요청한 API를 찾을 수 없습니다.');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/admin' || url.pathname === '/admin/') {
      return env.ASSETS.fetch(new Request(new URL('/admin.html', url), request));
    }
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      const response = await routeApi(request, env, url);
      const headers = new Headers(response.headers);
      const origin = request.headers.get('Origin');
      if (origin && origin === url.origin) headers.set('access-control-allow-origin', origin);
      headers.set('vary', 'Origin');
      return new Response(response.body, { status: response.status, headers });
    } catch (error) {
      if (error instanceof HttpError) return fail(error.status, error.message);
      console.error('AegisFarm API failure', error?.message || 'unknown error');
      return fail(500, '요청 처리 중 오류가 발생했습니다. 잠시 후 다시 시도하세요.');
    }
  },
};
