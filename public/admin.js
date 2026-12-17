const $ = (selector) => document.querySelector(selector);
const TOKEN_KEY = 'aegisfarm_admin_session';
const number = (value) => Number(value || 0).toLocaleString('ko-KR');
let token = sessionStorage.getItem(TOKEN_KEY) || '';

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

async function api(path, options = {}) {
  const response = await fetch(path, { ...options, headers: { ...(options.body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...(options.headers || {}) } });
  let data = {};
  try { data = await response.json(); } catch { /* handled below */ }
  if (!response.ok) throw new Error(data.error || `요청 실패 (${response.status})`);
  return data;
}

function setMessage(id, message, error = false) {
  const node = $(id);
  node.textContent = message;
  node.classList.toggle('error', error);
}

function showAdmin(visible) {
  $('#login-panel').classList.toggle('hidden', visible);
  $('#admin-content').classList.toggle('hidden', !visible);
}

function dateLabel(value) {
  if (!value) return '—';
  const date = new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
  return Number.isNaN(date.valueOf()) ? escapeHtml(value) : date.toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function emptyRow(columns, label = '표시할 기록이 없습니다.') {
  return `<tr><td colspan="${columns}" class="table-empty">${label}</td></tr>`;
}

function renderOverview(data) {
  const regionRows = data.regionRows || [];
  const demoRows = regionRows.filter((row) => row.data_quality === 'DEMO').length;
  $('#admin-region-count').textContent = number(data.regions?.total);
  $('#admin-demo-count').textContent = `데모 행 ${number(demoRows)}개 · 실제 통계 아님`;
  $('#admin-simulation-count').textContent = number(data.simulations?.length);
  $('#admin-ingestion-count').textContent = number(data.ingestions?.length);
  $('#admin-weather-count').textContent = number(data.weather?.length);
  $('#regions-table').innerHTML = regionRows.length ? regionRows.map((row) => `<tr><td>${escapeHtml(row.province)}</td><td>${escapeHtml(row.city)}</td><td>${number(row.hanwoo_farms)}</td><td>${number(row.hanwoo_heads)}</td><td>${number(row.beef_farms)}</td><td>${number(row.beef_heads)}</td><td>${escapeHtml(row.as_of)}</td><td><span class="quality-pill ${row.data_quality === 'DEMO' ? 'quality-demo' : 'quality-live'}">${escapeHtml(row.data_quality)}</span><small class="table-subline">${escapeHtml(row.source)}</small></td></tr>`).join('') : emptyRow(8);
  $('#ingestions-table').innerHTML = data.ingestions?.length ? data.ingestions.map((row) => `<tr><td>${dateLabel(row.created_at)}</td><td>${escapeHtml(row.ingestion_type)}</td><td>${number(row.source_rows)} / ${number(row.applied_regions)}</td><td><span class="quality-pill ${row.status === 'SUCCESS' ? 'quality-live' : 'quality-demo'}">${escapeHtml(row.status)}</span></td><td>${escapeHtml(row.message)}</td></tr>`).join('') : emptyRow(5);
  $('#simulations-table').innerHTML = data.simulations?.length ? data.simulations.map((row) => `<tr><td>${dateLabel(row.created_at)}</td><td>${escapeHtml(row.disease_type)}</td><td>${escapeHtml(row.city)}</td><td>${number(row.outbreak_farms)}</td><td>${number(row.cull_heads)} / ${number(row.vaccine_doses)}</td></tr>`).join('') : emptyRow(5);
  $('#weather-table').innerHTML = data.weather?.length ? data.weather.map((row) => `<tr><td>${dateLabel(row.fetched_at)}</td><td>${escapeHtml(row.region_id)}</td><td>${row.temperature_c == null ? '—' : `${row.temperature_c}°C`}</td><td>${row.precipitation_mm == null ? '—' : `${row.precipitation_mm}mm`}</td><td>${row.wind_kmh == null ? '—' : `${row.wind_kmh}km/h`}</td><td>${row.pm10 == null ? '—' : row.pm10}</td><td>${row.pm25 == null ? '—' : row.pm25}</td></tr>`).join('') : emptyRow(7);
}

async function refresh() {
  setMessage('#admin-action-message', '관리자 데이터를 불러오는 중…');
  try {
    const data = await api('/api/admin/overview');
    renderOverview(data);
    setMessage('#admin-action-message', '최신 자료를 불러왔습니다.');
  } catch (error) {
    if (/인증/.test(error.message)) { logout(); return; }
    setMessage('#admin-action-message', error.message, true);
  }
}

async function login(event) {
  event.preventDefault();
  setMessage('#login-message', '인증 중…');
  try {
    const result = await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ password: $('#admin-password').value }) });
    token = result.token;
    sessionStorage.setItem(TOKEN_KEY, token);
    $('#admin-password').value = '';
    showAdmin(true);
    await refresh();
  } catch (error) { setMessage('#login-message', error.message, true); }
}

function logout() {
  token = '';
  sessionStorage.removeItem(TOKEN_KEY);
  showAdmin(false);
  setMessage('#login-message', '세션이 종료됐습니다. 다시 인증하세요.');
}

async function runAction(path, label) {
  setMessage('#admin-action-message', `${label} 진행 중…`);
  try {
    const result = await api(path, { method: 'POST', body: '{}' });
    setMessage('#admin-action-message', result.message || `${label} 완료 · ${number(result.collected ?? result.regions)}건`);
    await refresh();
  } catch (error) { setMessage('#admin-action-message', error.message, true); }
}

$('#admin-login-form').addEventListener('submit', login);
$('#refresh-overview').addEventListener('click', refresh);
$('#logout-admin').addEventListener('click', logout);
$('#reseed-demo').addEventListener('click', () => runAction('/api/admin/reseed', '데모 시드 재적재'));
$('#collect-weather').addEventListener('click', () => runAction('/api/admin/collect-weather', '기상·대기질 수집'));

if (token) { showAdmin(true); refresh(); }
