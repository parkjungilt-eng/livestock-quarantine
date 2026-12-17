const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const number = (value) => Number(value || 0).toLocaleString('ko-KR');
const shortNumber = (value) => {
  const n = Number(value || 0);
  if (n >= 100000) return `${(n / 10000).toFixed(1)}만`;
  return n.toLocaleString('ko-KR');
};
const state = { regions: [], map: null, markers: null, heat: null, overlays: null, markerById: new Map(), mapMode: 'heat', selected: null, chartHerd: null, chartProvince: null, adminToken: '', simulation: null };

async function api(path, options = {}) {
  const response = await fetch(path, { ...options, headers: { ...(options.body instanceof FormData ? {} : { 'content-type': 'application/json' }), ...(options.headers || {}) } });
  let data;
  try { data = await response.json(); } catch { data = {}; }
  if (!response.ok) throw new Error(data.error || `요청 실패 (${response.status})`);
  return data;
}

function isDemo(region) { return region.data_quality === 'DEMO'; }
function setNotice(message, tone = 'info') {
  const node = $('#ingest-message');
  if (!node) return;
  node.textContent = message;
  node.dataset.tone = tone;
}

function renderStats() {
  const regions = state.regions;
  const totals = regions.reduce((sum, row) => ({
    hanwoo: sum.hanwoo + Number(row.hanwoo_heads || 0),
    beef: sum.beef + Number(row.beef_heads || 0),
    farms: sum.farms + Number(row.total_farms || 0),
    heads: sum.heads + Number(row.total_heads || 0),
  }), { hanwoo: 0, beef: 0, farms: 0, heads: 0 });
  $('#region-count').textContent = `${regions.length}개 시군`;
  $('#hero-heads').textContent = shortNumber(totals.heads);
  $('#kpi-regions').textContent = `${regions.length}`;
  $('#kpi-hanwoo').textContent = shortNumber(totals.hanwoo);
  $('#kpi-beef').textContent = shortNumber(totals.beef);
  $('#donut-total').textContent = shortNumber(totals.heads);
  $('#legend-hanwoo').textContent = shortNumber(totals.hanwoo);
  $('#legend-beef').textContent = shortNumber(totals.beef);
  $('#kpi-hanwoo-label').textContent = regions.some((row) => !isDemo(row)) ? '적재 자료 기준 · 기준월 확인' : '시연용 임의 수치';
  $('#kpi-beef-label').textContent = regions.some((row) => !isDemo(row)) ? '적재 자료 기준 · 기준월 확인' : '시연용 임의 수치';
  $('#last-updated').textContent = regions.some((row) => !isDemo(row)) ? '적재 자료의 기준월 참조' : '시연용 임의 데이터';
  const locatedCount = regions.filter((row) => row.latitude != null && row.longitude != null).length;
  $('#map-subtitle').textContent = `${locatedCount}개 좌표 지역 · ${regions.length}개 데이터 행`;
  $('#db-status').textContent = regions.length ? '연결됨' : '자료 없음';
  $('#kpi-simulations').textContent = $('#kpi-simulations').dataset.value || '0';
  const demoPresent = regions.some(isDemo);
  $('#data-notice').classList.toggle('is-verified', !demoPresent);
  $('#data-notice strong').textContent = demoPresent ? '시연 데이터 포함' : '자료 출처 확인';
  $('#data-notice p').textContent = demoPresent
    ? '일부 지역의 수치는 실제 통계가 아닌 임의 예시입니다. 공식 자료를 적재하고 출처·기준년월을 확인하기 전에는 방역 판단에 사용하지 마세요.'
    : '적재한 자료의 출처와 기준년월을 확인하세요. 시군별 좌표는 일부 지역에서 근사 중심점일 수 있습니다.';
  const asOf = regions.find((row) => !isDemo(row))?.as_of;
  if (asOf && asOf !== 'UNSPECIFIED') {
    $('#kpi-hanwoo-label').textContent = `자료 기준 ${asOf}`;
    $('#kpi-beef-label').textContent = `자료 기준 ${asOf}`;
    $('#last-updated').textContent = asOf;
  }
  renderCharts(totals);
  renderRanking();
  fillRegionSelects();
}

function renderCharts(totals) {
  if (!window.Chart) return;
  const colors = { blue: '#287be6', orange: '#ff9b60', grid: '#edf0f2', muted: '#7d8993' };
  const herdCanvas = $('#herd-chart');
  state.chartHerd?.destroy();
  state.chartHerd = new Chart(herdCanvas, {
    type: 'doughnut',
    data: { labels: ['한우', '육우'], datasets: [{ data: [totals.hanwoo, totals.beef], backgroundColor: [colors.blue, colors.orange], borderWidth: 0, hoverOffset: 4 }] },
    options: { responsive: true, maintainAspectRatio: false, cutout: '79%', plugins: { legend: { display: false }, tooltip: { callbacks: { label: (ctx) => `${ctx.label}: ${number(ctx.raw)}두` } } } },
  });
  const byProvince = new Map();
  for (const row of state.regions) {
    const entry = byProvince.get(row.province) || { hanwoo: 0, beef: 0 };
    entry.hanwoo += Number(row.hanwoo_heads || 0);
    entry.beef += Number(row.beef_heads || 0);
    byProvince.set(row.province, entry);
  }
  const entries = [...byProvince.entries()].sort((a, b) => (b[1].hanwoo + b[1].beef) - (a[1].hanwoo + a[1].beef));
  state.chartProvince?.destroy();
  state.chartProvince = new Chart($('#province-chart'), {
    type: 'bar',
    data: { labels: entries.map(([name]) => name.replace(/특별자치도|특별자치시|광역시|특별시/g, '').replace(/도$/, '')), datasets: [
      { label: '한우', data: entries.map(([, value]) => value.hanwoo), backgroundColor: colors.blue, borderRadius: 4, barThickness: 10 },
      { label: '육우', data: entries.map(([, value]) => value.beef), backgroundColor: colors.orange, borderRadius: 4, barThickness: 10 },
    ] },
    options: { indexAxis: 'y', responsive: true, maintainAspectRatio: false, scales: {
      x: { stacked: true, grid: { color: colors.grid }, ticks: { color: colors.muted, font: { size: 8 }, callback: (value) => shortNumber(value) }, border: { display: false } },
      y: { stacked: true, grid: { display: false }, ticks: { color: colors.muted, font: { size: 8 } }, border: { display: false } },
    }, plugins: { legend: { display: true, position: 'bottom', align: 'end', labels: { boxWidth: 7, boxHeight: 7, color: colors.muted, font: { size: 8 }, usePointStyle: true, pointStyle: 'circle' } }, tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${number(ctx.raw)}두` } } } },
  });
}

function fillRegionSelects() {
  const provinces = [...new Set(state.regions.map((row) => row.province))];
  const filter = $('#province-filter');
  const previous = filter.value;
  filter.innerHTML = '<option value="">전체 시도</option>' + provinces.map((province) => `<option value="${escapeHtml(province)}">${escapeHtml(province)}</option>`).join('');
  if (provinces.includes(previous)) filter.value = previous;
  const scenario = $('#scenario-region');
  const selectedId = scenario.value || state.regions.find((row) => row.total_heads > 0)?.region_id || state.regions[0]?.region_id;
  scenario.innerHTML = state.regions.map((row) => `<option value="${escapeHtml(row.region_id)}">${escapeHtml(row.province)} ${escapeHtml(row.city)}${isDemo(row) ? ' · 예시' : ''}</option>`).join('');
  if (selectedId) scenario.value = selectedId;
  state.selected = state.regions.find((row) => row.region_id === scenario.value) || null;
  if (state.selected) updateAverageHerd(state.selected);
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function visibleRegions() {
  const q = $('#region-search').value.trim().replace(/\s/g, '');
  const province = $('#province-filter').value;
  return state.regions.filter((row) => (!province || row.province === province) && (!q || `${row.province}${row.city}`.replace(/\s/g, '').includes(q)));
}

function renderRanking() {
  const rows = visibleRegions().slice().sort((a, b) => Number(b.total_heads || 0) - Number(a.total_heads || 0)).slice(0, 8);
  const max = Math.max(1, ...rows.map((row) => Number(row.total_heads || 0)));
  const container = $('#ranking-list');
  if (!rows.length) { container.innerHTML = '<p class="empty-state">검색 결과가 없습니다.</p>'; return; }
  container.innerHTML = rows.map((row, i) => `<button class="rank-row ${state.selected?.region_id === row.region_id ? 'is-selected' : ''}" data-region="${escapeHtml(row.region_id)}"><span class="rank-number">${String(i + 1).padStart(2, '0')}</span><span class="rank-name">${escapeHtml(row.city)}</span><span class="rank-track"><i style="width:${Math.max(3, Number(row.total_heads || 0) / max * 100)}%"></i></span><span class="rank-value">${shortNumber(row.total_heads)}두</span></button>`).join('');
  $$('.rank-row', container).forEach((button) => button.addEventListener('click', () => selectRegion(button.dataset.region, true)));
}

function initMap() {
  if (!window.L || !$('#map')) { $('#map').innerHTML = '<div class="map-unavailable">지도를 불러오지 못했습니다. 네트워크 또는 지도 서비스 상태를 확인하세요.</div>'; return; }
  state.map = L.map('map', { zoomControl: false, scrollWheelZoom: false }).setView([36.35, 127.85], 7);
  L.control.zoom({ position: 'topright' }).addTo(state.map);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '&copy; OpenStreetMap contributors' }).addTo(state.map);
  state.markers = L.layerGroup().addTo(state.map);
  state.overlays = L.layerGroup().addTo(state.map);
  renderMap();
  setTimeout(() => state.map.invalidateSize(), 100);
}

function renderMap() {
  if (!state.map || !state.markers) return;
  state.markers.clearLayers();
  if (state.heat) { state.map.removeLayer(state.heat); state.heat = null; }
  state.markerById.clear();
  const rows = visibleRegions().filter((row) => row.latitude != null && row.longitude != null);
  const weights = rows.map((row) => Number(row.total_heads || 0));
  const max = Math.max(1, ...weights);
  const points = rows.map((row) => [Number(row.latitude), Number(row.longitude), Math.max(.15, Number(row.total_heads || 0) / max)]);
  if (state.mapMode !== 'markers' && window.L.heatLayer) {
    state.heat = L.heatLayer(points, { radius: 26, blur: 23, maxZoom: 10, gradient: { .15: '#66c8a3', .45: '#ffcf64', .8: '#f18a58', 1: '#d94b4b' } }).addTo(state.map);
  }
  if (state.mapMode !== 'heat') rows.forEach((row) => {
    const isSelected = state.selected?.region_id === row.region_id;
    const marker = L.circleMarker([row.latitude, row.longitude], {
      radius: isSelected ? 8 : 5, color: '#fff', weight: 2,
      fillColor: isSelected ? '#f07848' : '#2678dc', fillOpacity: .92,
    }).bindPopup(`<div class="map-popup"><b>${escapeHtml(row.province)} ${escapeHtml(row.city)}</b><span>한우 ${shortNumber(row.hanwoo_heads)}두 · 육우 ${shortNumber(row.beef_heads)}두</span><small>${isDemo(row) ? '시연용 임의 수치' : `${escapeHtml(row.as_of)} · ${escapeHtml(row.source)}`}</small><button data-popup-region="${escapeHtml(row.region_id)}">시나리오 지역으로 선택</button></div>`);
    marker.addTo(state.markers);
    marker.on('click', () => { state.selected = row; $('#scenario-region').value = row.region_id; updateAverageHerd(row); renderRanking(); });
    state.markerById.set(row.region_id, marker);
  });
  drawScenarioOverlays();
}

function drawScenarioOverlays() {
  if (!state.overlays) return;
  state.overlays.clearLayers();
  const selected = state.selected;
  if (!selected || selected.latitude == null || selected.longitude == null) return;
  L.circle([selected.latitude, selected.longitude], { radius: 3000, color: '#f07f4b', weight: 1, dashArray: '4 5', fillColor: '#f07f4b', fillOpacity: .12 }).addTo(state.overlays);
  L.circle([selected.latitude, selected.longitude], { radius: 10000, color: '#3583d8', weight: 1, dashArray: '5 6', fillColor: '#3583d8', fillOpacity: .06 }).addTo(state.overlays);
  for (const neighbor of state.simulation?.neighbors || []) {
    const row = state.regions.find((item) => item.region_id === neighbor.regionId);
    if (!row || row.latitude == null) continue;
    L.polyline([[selected.latitude, selected.longitude], [row.latitude, row.longitude]], { color: '#4d90d8', weight: 1, opacity: .7, dashArray: '5 6' }).addTo(state.overlays);
  }
}

function selectRegion(regionId, zoom = false) {
  const region = state.regions.find((row) => row.region_id === regionId);
  if (!region) return;
  state.selected = region;
  $('#scenario-region').value = regionId;
  updateAverageHerd(region);
  renderRanking(); renderMap();
  if (zoom && region.latitude != null && state.map) state.map.flyTo([region.latitude, region.longitude], 9, { duration: .5 });
}

function updateAverageHerd(region) {
  const farms = Number(region.total_farms || 0), heads = Number(region.total_heads || 0);
  const input = $('#scenario-form [name="averageHerd"]');
  if (farms > 0 && heads > 0) input.value = Math.max(1, Math.round(heads / farms));
}

function renderSimulation(result) {
  state.simulation = result;
  $('#result-placeholder').classList.add('hidden');
  $('#result-content').classList.remove('hidden');
  $('#result-state').textContent = '계산 완료';
  $('#result-cull').textContent = `${number(result.cullHeads)}두`;
  $('#result-doses').textContent = number(result.vaccineDoses);
  $('#result-vials').textContent = number(result.vialCount);
  $('#result-staff').textContent = `${number(result.staffCount)}명`;
  $('#result-disinfectant').textContent = `${number(result.disinfectionLiters)}L`;
  $('#result-environment').textContent = result.environmentalIndex == null ? '—' : `${result.environmentalIndex}`;
  $('#environment-fill').style.width = `${result.environmentalIndex ?? 0}%`;
  const current = result.weather?.current;
  const rain = current?.precipitation;
  $('#result-weather-text').textContent = current ? `${current.temperature_2m ?? '—'}°C · 강수 ${rain ?? '—'}mm` : '기상 API 연결을 확인하세요';
  $('#result-pm10').textContent = result.weather?.airQuality?.pm10 == null ? '—' : `${result.weather.airQuality.pm10.toFixed(1)}μg/m³`;
  $('#result-pm25').textContent = result.weather?.airQuality?.pm25 == null ? '—' : `${result.weather.airQuality.pm25.toFixed(1)}μg/m³`;
  $('#result-workday').textContent = result.workWindowHint || '자료 없음';
  $('#neighbor-count').textContent = `${result.neighbors.length}개 지역`;
  $('#neighbor-chips').innerHTML = result.neighbors.length
    ? result.neighbors.slice(0, 8).map((item) => `<span class="neighbor-chip">${escapeHtml(item.city)}<small>${item.distanceKm}km</small></span>`).join('')
    : '<span class="empty-small">좌표가 있는 인접 시군이 없습니다.</span>';
  $('#result-budget').textContent = result.estimatedBudget == null ? '단가 미입력' : `${number(result.estimatedBudget)}원`;
  $('#result-notice').textContent = result.notice;
  drawScenarioOverlays();
}

async function runScenario(event) {
  event.preventDefault();
  const form = $('#scenario-form');
  const values = Object.fromEntries(new FormData(form).entries());
  for (const key of ['outbreakFarms','averageHerd','cullingPercent','vaccineCoveragePercent','dosesPerAnimal','vialCapacity','wastagePercent','staffPerFarm','disinfectionLitersPerFarm','workDays','vaccineCostPerDose','compensationPerHead','staffCostPerPersonDay','disinfectionCostPerLiter']) values[key] = Number(values[key] || 0);
  $('#result-state').textContent = '계산 중';
  $('#result-placeholder').classList.remove('hidden'); $('#result-content').classList.add('hidden');
  $('#result-placeholder strong').textContent = '시나리오를 계산하고 있습니다';
  try { renderSimulation(await api('/api/calculate', { method: 'POST', body: JSON.stringify(values) })); }
  catch (error) { $('#result-state').textContent = '오류'; $('#result-placeholder').classList.remove('hidden'); $('#result-placeholder strong').textContent = error.message; }
}

async function loadNews() {
  const container = $('#news-list');
  try {
    const { items = [] } = await api('/api/news');
    container.innerHTML = items.length ? items.map((item) => {
      const date = item.publishedAt ? new Date(item.publishedAt) : null;
      const dateLabel = date && !Number.isNaN(date.valueOf()) ? date.toLocaleDateString('ko-KR', { year: 'numeric', month: 'short', day: 'numeric' }) : '';
      return `<a class="news-card" href="${escapeHtml(item.link)}" target="_blank" rel="noopener noreferrer"><h3>${escapeHtml(item.title)}</h3><div class="news-meta"><span>${escapeHtml(item.source || 'Google News')}</span><span>${dateLabel}</span></div></a>`;
    }).join('') : '<div class="news-loading">표시할 뉴스가 없습니다. 전체 뉴스 링크를 이용하세요.</div>';
  } catch { container.innerHTML = '<div class="news-loading">뉴스 피드를 가져오지 못했습니다. 잠시 후 다시 시도하세요.</div>'; }
}

async function loadData() {
  $('#db-status').textContent = '불러오는 중';
  try {
    const data = await api('/api/regions');
    state.regions = data.regions || [];
    const overview = await api('/api/stats').catch(() => null);
    $('#kpi-simulations').dataset.value = overview?.simulations ?? '0';
    renderStats();
    renderMap();
  } catch (error) {
    $('#db-status').textContent = '연결 오류';
    $('#ranking-list').innerHTML = `<p class="empty-state">${escapeHtml(error.message)}</p>`;
    $('#data-notice p').textContent = 'D1 데이터베이스를 아직 연결할 수 없습니다. 배포 설정에서 D1 스키마와 seed.sql을 적용하세요.';
  }
}

function initMotion() {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const targets = $$('.kpi-card,.map-card,.side-stack .panel,.province-chart,.scenario-form,.results-panel,.news-card');
  if (!reduced && 'IntersectionObserver' in window) {
    const observer = new IntersectionObserver((entries) => entries.forEach((entry) => {
      if (entry.isIntersecting) { entry.target.classList.add('is-visible'); observer.unobserve(entry.target); }
    }), { threshold: .08 });
    targets.forEach((target) => { target.classList.add('reveal-on-scroll'); observer.observe(target); });
  } else targets.forEach((target) => target.classList.add('is-visible'));
  if (!reduced && matchMedia('(pointer:fine)').matches) {
    document.addEventListener('pointermove', (event) => {
      const art = $('.hero-art');
      const x = (event.clientX / innerWidth - .5) * 8;
      const y = (event.clientY / innerHeight - .5) * 6;
      art?.style.setProperty('--float-x', `${x}px`);
      art?.style.setProperty('--float-y', `${y}px`);
      const card = event.target.closest('.kpi-card,.panel,.map-card');
      if (!card) return;
      const bounds = card.getBoundingClientRect();
      card.style.setProperty('--spot-x', `${event.clientX - bounds.left}px`);
      card.style.setProperty('--spot-y', `${event.clientY - bounds.top}px`);
    }, { passive: true });
  }
}

function openDataDialog() { $('#data-dialog').showModal(); }

async function inlineLogin() {
  const password = $('#inline-admin-password').value;
  const label = $('#inline-admin-state');
  label.textContent = '인증 중…';
  try {
    const result = await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ password }) });
    state.adminToken = result.token;
    label.textContent = '인증 완료'; label.classList.add('authenticated');
    $('#upload-csv').disabled = false; $('#ingest-mafra').disabled = false;
    $('#inline-admin-password').value = '';
  } catch (error) { label.textContent = error.message; label.classList.remove('authenticated'); }
}

async function uploadCsv() {
  const file = $('#csv-file').files[0];
  if (!file) { setNotice('먼저 CSV 파일을 선택하세요.', 'error'); return; }
  const form = new FormData(); form.set('file', file); form.set('species', $('#csv-species').value);
  $('#upload-csv').disabled = true; setNotice('CSV 데이터를 처리하고 있습니다…');
  try {
    const result = await api('/api/ingest/csv', { method: 'POST', body: form, headers: { authorization: `Bearer ${state.adminToken}` } });
    setNotice(`${number(result.importedRows)}행 적재 완료 · ${result.message}`, 'success'); await loadData();
  } catch (error) { setNotice(error.message, 'error'); }
  finally { $('#upload-csv').disabled = false; }
}

async function ingestMafra() {
  const gridId = $('#grid-id').value.trim();
  if (!gridId) { setNotice('Grid ID를 입력하세요.', 'error'); return; }
  $('#ingest-mafra').disabled = true; setNotice('MAFRA API 자료를 가져오고 있습니다…');
  try {
    const result = await api('/api/ingest/mafra', { method: 'POST', body: JSON.stringify({ gridId, species: $('#mafra-species').value }), headers: { authorization: `Bearer ${state.adminToken}` } });
    setNotice(`${number(result.importedRows)}행 적재 완료. ${result.notice}`, 'success'); await loadData();
  } catch (error) { setNotice(error.message, 'error'); }
  finally { $('#ingest-mafra').disabled = false; }
}

function setMapMode(mode) {
  state.mapMode = mode;
  $$('[data-map-mode]').forEach((button) => button.classList.toggle('active', button.dataset.mapMode === mode));
  renderMap();
}

function locateMe() {
  if (!navigator.geolocation) { alert('이 브라우저는 위치 확인을 지원하지 않습니다.'); return; }
  navigator.geolocation.getCurrentPosition((position) => {
    const { latitude, longitude } = position.coords;
    const nearest = state.regions.filter((row) => row.latitude != null).map((row) => {
      const rad = (n) => n * Math.PI / 180;
      const dLat = rad(row.latitude - latitude), dLon = rad(row.longitude - longitude);
      const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(latitude)) * Math.cos(rad(row.latitude)) * Math.sin(dLon / 2) ** 2;
      return { row, km: 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) };
    }).sort((a, b) => a.km - b.km)[0];
    if (!nearest) { alert('좌표가 등록된 시군이 없습니다.'); return; }
    selectRegion(nearest.row.region_id, true);
    L.circleMarker([latitude, longitude], { radius: 6, color: '#fff', weight: 2, fillColor: '#e75e71', fillOpacity: 1 }).addTo(state.overlays).bindPopup('현재 위치').openPopup();
    $('#map-subtitle').textContent = `${nearest.row.city}이(가) 가장 가까운 시군 · 직선거리 ${nearest.km.toFixed(1)}km`;
  }, (error) => alert(error.code === 1 ? '위치 권한이 허용되지 않았습니다.' : '현재 위치를 확인하지 못했습니다.'), { enableHighAccuracy: false, timeout: 8000, maximumAge: 300000 });
}

function bindEvents() {
  $('#scenario-form').addEventListener('submit', runScenario);
  $('#open-data').addEventListener('click', openDataDialog);
  $('#alert-connect').addEventListener('click', openDataDialog);
  $('#refresh-data').addEventListener('click', loadData);
  $('#locate-me').addEventListener('click', locateMe);
  $('#region-search').addEventListener('input', () => { renderRanking(); renderMap(); });
  $('#province-filter').addEventListener('change', () => { renderRanking(); renderMap(); });
  $('#scenario-region').addEventListener('change', (event) => selectRegion(event.target.value));
  $$('[data-map-mode]').forEach((button) => button.addEventListener('click', () => setMapMode(button.dataset.mapMode)));
  $('#inline-admin-login').addEventListener('click', inlineLogin);
  $('#upload-csv').addEventListener('click', uploadCsv);
  $('#ingest-mafra').addEventListener('click', ingestMafra);
  $$('.dialog-tabs button').forEach((button) => button.addEventListener('click', () => {
    $$('.dialog-tabs button').forEach((tab) => tab.classList.toggle('active', tab === button));
    $$('.dialog-pane').forEach((pane) => pane.classList.toggle('active', pane.id === `tab-${button.dataset.tab}`));
    setNotice('');
  }));
  $('#reset-scenario').addEventListener('click', () => { $('#scenario-form').reset(); $('#scenario-region').dispatchEvent(new Event('change')); state.simulation = null; drawScenarioOverlays(); });
  $$('[data-preset]').forEach((button) => button.addEventListener('click', () => {
    const values = { small: [1, 10, 0], medium: [5, 35, 0], large: [20, 80, 0] }[button.dataset.preset];
    const form = $('#scenario-form'); form.elements.outbreakFarms.value = values[0]; form.elements.averageHerd.value = values[1]; form.elements.cullingPercent.value = values[2];
    form.elements.vaccineCoveragePercent.value = button.dataset.preset === 'small' ? 50 : 70;
    form.elements.wastagePercent.value = 5;
  }));
  $('#map').addEventListener('click', (event) => {
    const button = event.target.closest('[data-popup-region]');
    if (button) { selectRegion(button.dataset.popupRegion, true); state.map.closePopup(); }
  });
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && $('#data-dialog').open) setNotice(''); });
}

async function init() {
  bindEvents();
  initMotion();
  initMap();
  await loadData();
  loadNews();
}

init();
