/* ─── State ─────────────────────────────────────────────── */
/** Runs the calibration dashboard, including sensor loading, analysis, filtering, exceptions, and Job Info editing. */
let servers    = JSON.parse(localStorage.getItem('cal_servers') || '[]');
let thresholds = JSON.parse(localStorage.getItem('cal_thresholds') || 'null')
                 || { ...CONFIG.DEFAULT_THRESHOLDS };
let typeColors = JSON.parse(localStorage.getItem('cal_type_colors') || 'null')
                 || { ...CONFIG.DEFAULT_TYPE_COLORS };
// Load server metadata after authentication so server suggestions are available
// even when no servers have been added to the dashboard yet.
siteReady.then(() => {
  loadServerMeta({ syncServers: true });
  loadActiveCalibrationJobs();
}).catch(error => console.error('Failed to initialize dashboard metadata', error));
                 
let allSensors = [];
let activeCalibrationJobs = [];
let activeCalibrationPopoverOpen = false;
let activeCalibrationLoadPromise = null;
// Keep the list focused on nearby calendar work while allowing completion to
// reflect calibration activity from the previous ten days.
const ACTIVE_CALIBRATION_WINDOW_DAYS = 3;
const ACTIVE_CALIBRATION_COMPLETION_WINDOW_DAYS = 10;
let currentTab = 'left';
const tableResizeStates = new Map();
let sortCol    = null;
let sortDir    = 1;
let allExceptions = [];
let zoneSort   = { col: 'left',  dir: -1 };
let typeSort   = { col: 'left',  dir: -1 };
let apSort     = { col: 'left',  dir: -1 };
let checkSort  = { col: null,    dir:  1 };
let excSort    = { col: null,    dir:  1 };
let validationErrorSort = { col: 'severity', dir: 1 };
let activeServerOverview = null;
let activeZoneDetails = null;
let activeZoneServer = null;
let activeServerZoneDetails = null;
let activeTypeDetails = null;
let activeServerTypeDetails = null;
let activeApDetails = null;
let activeApServer = null;
let activeMapSensorDetails = null;
let activeServerApDetails = null;
let serverOverviewDetailScrollTop = null;
let apLocationsByServer = {};
let apLocationsLoadPromise = null;
let activeApLocationEdit = null;
let serverOverviewReturnFocus = null;
const detailSorts = {
  zone: { key: null, dir: 1 },
  type: { key: null, dir: 1 },
  ap: { key: null, dir: 1 },
  'map-sensors': { key: null, dir: 1 },
};
let hideCalibrated = false;
const historicalRunId = new URLSearchParams(window.location.search).get('run_id');
let historicalRun = null;
const serverOverviewSorts = {
  zones:      { key: 'remaining', dir: -1 },
  types:      { key: 'remaining', dir: -1 },
  aps:        { key: 'remaining', dir: -1 },
  calibrated: { key: 'calibrated_at', dir: -1 },
  remaining:  { key: 'zone', dir: 1 },
  failures:   { key: 'calibrated_at', dir: -1 },
  check:      { key: 'zone', dir: 1 },
  exceptions: { key: 'zone', dir: 1 },
};
const serverOverviewColumnKeys = {
  'CP Addr': 'cp_address',
  Sensor: 'sensor_name',
  Zone: 'zone',
  Type: 'sensor_type',
  Calibrated: 'calibrated_at',
  Offset: 'new_offset',
  Time: 'calibrated_at',
  Quality: 'quality',
  Reason: 'reason',
  Address: 'address',
};

const savedRollingDays = localStorage.getItem("rollingDays");

if (savedRollingDays !== null) {
    CONFIG.ROLLING_DAYS = Number(savedRollingDays);
}

// Status message turns red after not being updated for 20 minutes
let lastUpdated = null; // Assuming you set this to Date.now() when fetching data

function updateStatusColor() {
  // Target our new nested span instead of the main status-msg
  const timeEl = document.getElementById('time-display');
  
  const refreshButton = document.getElementById('refresh-btn');
  const needsRefresh = Boolean(lastUpdated && !historicalRunId && Date.now() - lastUpdated > 15 * 60 * 1000);
  if (refreshButton) {
    refreshButton.classList.toggle('refresh-reminder', needsRefresh);
    refreshButton.title = needsRefresh
      ? 'Data is over 15 minutes old. Refresh now or turn on auto-refresh.'
      : '';
  }
  if (!timeEl || !lastUpdated) return;
  
  const stale = Date.now() - lastUpdated > 20 * 60 * 1000;
  timeEl.style.color = stale ? 'var(--accent-red)' : 'var(--text-muted)';
}

setInterval(updateStatusColor, 30 * 1000); // check every 30 seconds
//==============================================================

let currentPage = "dashboard";

function showPage(page) {

    if (page !== 'dashboard' && tableResizeStates.size) {
        tableResizeStates.clear();
        if (currentPage === 'dashboard' && currentTab !== 'jobinfo') renderTable();
    }
    currentPage = page;
    document.body.classList.toggle('job-info-open', page === 'dashboard' && currentTab === 'jobinfo');
    closeServerOverview();

    document.querySelectorAll(".page").forEach(p => {
        p.style.display = "none";
    });

    document.getElementById("dashboard-page").style.display =
        page === "dashboard" ? "" : "none";

    document.getElementById("summary-page").style.display =
        page === "summary" ? "" : "none";

    document.getElementById("resources-page").style.display =
        page === "resources" ? "" : "none";

    document.querySelectorAll("#navbar .nav-btn[data-page]").forEach(b => {
        const isActive = b.dataset.page === 'dashboard'
            ? ['dashboard', 'resources'].includes(page)
            : b.dataset.page === page;
        b.classList.toggle("active", isActive);
        if (isActive) b.setAttribute('aria-current', 'page');
        else b.removeAttribute('aria-current');
    });
    document.getElementById("topbar").style.display =
        page === "dashboard" ? "" : "none";
}

function restoreTableColumnWidths(container) {
  container.querySelectorAll('table.rt[data-resize-key]').forEach(table => {
    const state = tableResizeStates.get(table.dataset.resizeKey);
    const headers = [...table.rows[0].cells];
    if (state) {
      table.style.width = `${state.tableWidth}px`;
      headers.forEach((header, index) => {
        if (state.columnWidths[index] !== undefined) {
          header.style.width = `${state.columnWidths[index]}px`;
        }
      });
      return;
    }
    if (table.classList.contains('sensor-detail-table') && table.dataset.resizeKey === 'sensors') {
      autoFitSensorTableColumns(table);
    }
  });
}

function autoFitSensorTableColumns(table) {
  const headers = [...table.rows[0].cells];
  const rows = [...table.rows].slice(1);
  const widths = headers.map((header, index) => {
    const headerStyle = getComputedStyle(header);
    const headerRange = document.createRange();
    headerRange.selectNodeContents(header);
    const sortIndicatorWidth = header.matches('.sort-asc, .sort-desc') ? 12 : 0;
    const headerContentWidth = headerRange.getBoundingClientRect().width
      + parseFloat(headerStyle.paddingLeft)
      + parseFloat(headerStyle.paddingRight)
      + sortIndicatorWidth;
    const cellContentWidth = rows.reduce((widest, row) => {
      const cell = row.cells[index];
      if (!cell) return widest;
      const range = document.createRange();
      range.selectNodeContents(cell);
      const style = getComputedStyle(cell);
      const contentWidth = range.getBoundingClientRect().width
        + parseFloat(style.paddingLeft)
        + parseFloat(style.paddingRight);
      return Math.max(widest, contentWidth);
    }, 0);
    return Math.min(
      SENSOR_COLS[index].defaultW,
      Math.max(40, Math.ceil(Math.max(headerContentWidth, cellContentWidth)))
    );
  });

  headers.forEach((header, index) => {
    header.style.width = `${widths[index]}px`;
  });
  table.style.width = `${widths.reduce((total, width) => total + width, 0)}px`;
}

function replaceTableMarkup(container, markup, preserveSearch = true) {
  const searchSlot = container.classList.contains('zone-detail-modal-body')
    ? container.previousElementSibling?.querySelector('[data-sensor-detail-search-slot]')
    : null;
  const searchRoot = searchSlot || container;
  const searches = new Map();
  if (preserveSearch) {
    searchRoot.querySelectorAll('[data-sensor-detail-search]').forEach(input => {
      searches.set(input.dataset.sensorDetailSearch, {
        value: input.value,
        focused: input === document.activeElement,
        start: input.selectionStart,
        end: input.selectionEnd,
      });
    });
  }
  container.innerHTML = markup;
  if (searchSlot) {
    const toolbar = container.querySelector('.sensor-detail-search-bar');
    searchSlot.replaceChildren();
    if (toolbar) {
      toolbar.querySelector('[data-sensor-detail-search]').dataset.sensorDetailTarget = container.id;
      searchSlot.append(toolbar);
    }
  }
  if (!searches.size) return;
  searchRoot.querySelectorAll('[data-sensor-detail-search]').forEach(input => {
    const previous = searches.get(input.dataset.sensorDetailSearch);
    if (!previous) return;
    input.value = previous.value;
    filterSensorDetailRows(input);
    if (previous.focused) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(previous.start, previous.end);
    }
  });
}

function setTableContent(container, markup, { preserveSearch = true } = {}) {
  replaceTableMarkup(container, markup, preserveSearch);
  restoreTableColumnWidths(container);
  container.querySelectorAll('table.rt td').forEach(cell => {
    if (cell.title) return;
    const text = cell.textContent.replace(/\s+/g, ' ').trim();
    if (text) cell.title = text;
  });
}

document.querySelectorAll("#navbar .nav-btn[data-page]").forEach(btn => {
    btn.onclick = () => showPage(btn.dataset.page);
});
const resourcesViewRequested = new URLSearchParams(window.location.search).get('view') === 'resources';
if (resourcesViewRequested || window.location.hash === '#resources-page' || window.location.hash === '#resources') {
    if (window.location.hash) history.replaceState(null, '', window.location.pathname + window.location.search);
    showPage('resources');
}



/* ─── Persistence ───────────────────────────────────────── */
function saveServers()    { localStorage.setItem('cal_servers',    JSON.stringify(servers)); }
function saveThresholds() { localStorage.setItem('cal_thresholds', JSON.stringify(thresholds)); }
function saveTypeColors() { localStorage.setItem('cal_type_colors', JSON.stringify(typeColors)); }

/* ─── Derived state helpers ─────────────────────────────── */
function getCutoff() {
  return getCutoffForDays(CONFIG.ROLLING_DAYS);
}

function getCutoffForDays(days) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d;
}

function isCalibrated(s) {
  if (!s.calibrated_at) return false;
  if (historicalRunId) return true;
  return new Date(s.calibrated_at) >= getCutoff();
}

function isQualityError(s) {
  return ['LINK', 'SENSOR', 'WIRE', 'INIT', 'NETWORK'].includes(String(s.quality || '').toUpperCase());
}

function getProgressBreakdown(sensors, { includeSensoNodes = false } = {}) {
  const sensoNodes = includeSensoNodes ? sensors.filter(isSensoNode) : [];
  sensors = getCalibrationSensors(sensors);
  const exceptions = sensors.filter(isExcepted);
  const failures = sensors.filter(sensor =>
    !isExcepted(sensor) && isCalibrated(sensor) && isFailed(sensor)
  );
  const calibrated = sensors.filter(sensor =>
    !isExcepted(sensor) && !isFailed(sensor) && isCalibrated(sensor)
  );
  const remaining = Math.max(0, sensors.length - calibrated.length - exceptions.length - failures.length)
    + sensoNodes.length;
  return {
    total: sensors.length + sensoNodes.length,
    calibrated: calibrated.length,
    exceptions: exceptions.length,
    failures: failures.length,
    remaining,
  };
}

function getProgressPercent(progress) {
  if (!progress.total) return 0;
  const percent = Math.round(((progress.total - progress.remaining) / progress.total) * 100);
  return progress.remaining === 0 ? 100 : Math.min(percent, 99);
}

function isFailed(s) {
  if (s.new_offset === null || s.new_offset === undefined) return false;
  const max = thresholds[s.sensor_type];
  if (max === undefined) return false;
  return Math.abs(parseFloat(s.new_offset)) > max;
}

function findSensor(sensor_id, server) {
  return allSensors.find(s =>
    String(s.sensor_id) === String(sensor_id) &&
    String(s.server) === String(server)
  );
}

function getActiveSensors() {
  const showDisabled = document.getElementById('show-disabled')?.checked;
  return getCalibrationSensors().filter(s =>
    (showDisabled || !isSensorDisabled(s)) &&
    !isExcepted(s)
  );
}

function getDisabledCalibratedSensors() {
  return getCalibrationSensors().filter(s =>
    isSensorDisabled(s) &&
    isCalibrated(s) &&
    !isExcepted(s)
  );
}

function getDisabledCalibrationTooltip(count) {
  if (!count) return '';
  return `Includes ${count} sensor${count === 1 ? '' : 's'} calibrated within the last ${CONFIG.ROLLING_DAYS} days that ${count === 1 ? 'is' : 'are'} now disabled.`;
}

const CURRENT_YEAR = new Date().getFullYear();

function isExcepted(s) {
  if (s.map_excepted !== undefined) return Boolean(s.map_excepted);
  if (historicalRunId && s.exception_reason) return true;
  return allExceptions.some(e =>
    e.sensor_id === String(s.sensor_id) &&
    e.server === s.server &&
    e.year === CURRENT_YEAR
  );
}

function wasExceptedLastYear(s) {
  if (s.map_previously_excepted !== undefined) return Boolean(s.map_previously_excepted);
  return allExceptions.some(e =>
    e.sensor_id === String(s.sensor_id) &&
    e.server === s.server &&
    e.year === CURRENT_YEAR - 1
  );
}

function getException(s) {
  if (historicalRunId && s.exception_reason) {
    return { sensor_id: s.sensor_id, server: s.server, reason: s.exception_reason, year: s.exception_year };
  }
  return allExceptions.find(e =>
    e.sensor_id === String(s.sensor_id) &&
    e.server === s.server &&
    e.year === CURRENT_YEAR
  );
}

/* ─── Formatting ────────────────────────────────────────── */
function fmtDate(iso) {
  if (!iso) return '<span class="muted">—</span>';

  const d = new Date(iso);

  return `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(-2)} `
       + `${String(d.getHours()).padStart(2, '0')}:`
       + `${String(d.getMinutes()).padStart(2, '0')}`;
}

function fmtOffset(v) {
  if (v === null || v === undefined || v === '') return '—';
  return parseFloat(v).toFixed(2);
}

// Hash a string to a stable hue for badge coloring
function strHue(str) {
  if (!str) return 200;
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = str.charCodeAt(i) + ((hash << 5) - hash);
  }
  return Math.abs(hash) % 360;
}

function badge(t) {
  if (!t) return '<span class="muted">—</span>';
  const color = typeColors[t];
  if (color) {
    return `<span class="badge" style="background:${color.bg};color:${color.fg};">${t}</span>`;
  }
  // fallback to hash for unknown types
  const hue = strHue(t);
  return `<span class="badge" style="background:hsl(${hue},30%,15%);color:hsl(${hue},60%,65%);">${t}</span>`;
}

function qualBadge(q) {
  if (!q) return '<span class="muted">—</span>';
  const map = { GOOD: 'qual-good', LINK: 'qual-link', NETWORK: 'qual-network', SENSOR: 'qual-sensor', WIRE: 'qual-sensor', INIT: 'qual-init' };
  const cls = map[q.toUpperCase()] || 'qual-network';
  return `<span class="qual ${cls}">${q}</span>`;
}

function statusCell(s) {
  const status = String(s ?? '').trim();
  if (!status) return '<span class="muted">—</span>';

  const normalized = status.toUpperCase();
  if (isDisabledStatus(status)) {
    return `<span class="status-disabled">DISABLED</span>`;
  }
  if (normalized === 'ENABLED') {
    return `<span class="status-enabled">${escapeHtml(status)}</span>`;
  }
  if (/\bIN[\s-]+RANGE\b/.test(normalized)) {
    return `<span class="status-in-range">${escapeHtml(status)}</span>`;
  }
  if (/\bTOO HOT\b/.test(normalized) || /\bHIGH\b/.test(normalized) || /^\s*\+/.test(status)) {
    return `<span class="status-too-hot">${escapeHtml(status)}</span>`;
  }
  if (/\bTOO COLD\b/.test(normalized) || /\bLOW\b/.test(normalized) || /^\s*-/.test(status)) {
    return `<span class="status-too-cold">${escapeHtml(status)}</span>`;
  }
  const errorStatus = status.replace(/^CHECK\s+/i, '');
  return `<span class="status-error">${escapeHtml(errorStatus)}</span>`;
}

function isDisabledStatus(status) {
  const normalized = String(status ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
  return normalized === 'DISABLED' || normalized === 'DISABLED SENSOR';
}

function isSensorDisabled(sensor) {
  return isDisabledStatus(sensor?.status);
}

function isSensoNode(sensor) {
  return /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}(?:\.\d+|-\d+)$/i
    .test(String(sensor?.cp_address || '').trim());
}

function getCalibrationSensors(sensors = allSensors) {
  return sensors.filter(sensor => !isSensoNode(sensor));
}

function showSensoNodes() {
  return document.getElementById('show-senso-nodes')?.checked === true;
}

const showSensoNodesInput = document.getElementById('show-senso-nodes');
if (showSensoNodesInput) {
  showSensoNodesInput.checked = localStorage.getItem('cal_show_senso_nodes') === 'true';
}

function setShowSensoNodes(enabled) {
  localStorage.setItem('cal_show_senso_nodes', String(enabled));
  const input = document.getElementById('show-senso-nodes');
  if (input) input.checked = enabled;
  populateFilters();
  renderTable();
  refreshDetailViews();
}

// Live View uses the ◈ marker for system/event sensors that are not part of
// the calibration workload. Keep them out of the dashboard's data set so
// they cannot affect tables, counts, progress, filters, or latest-calibration
// summaries while older ingestion scripts may still send them.
function isDashboardExcludedSensor(sensor) {
  const marker = '\u25c8';
  return String(sensor?.sensor_name ?? '').includes(marker)
    || String(sensor?.zone ?? '').includes(marker);
}

function filterDashboardSensors(sensors) {
  return (Array.isArray(sensors) ? sensors : []).filter(sensor =>
    !isDashboardExcludedSensor(sensor)
  );
}

function filterDashboardExceptions(exceptions, sensors) {
  const sensorKeys = new Set((sensors || []).map(sensor =>
    `${sensor.server}:${sensor.sensor_id}`
  ));
  return (Array.isArray(exceptions) ? exceptions : []).filter(exception =>
    sensorKeys.has(`${exception.server}:${exception.sensor_id}`)
  );
}

/* ─── Status bar ────────────────────────────────────────── */
let previousStatusTime = null;
let previousLatestCalibration = null;

function animateDashboardUpdate(element) {
  element.classList.remove('dashboard-value-updated');
  void element.offsetWidth;
  element.classList.add('dashboard-value-updated');
}

function setStatus(primaryText, timeString) {
  const container = document.getElementById('status-msg');
  
  // If we only passed one argument like setStatus('Loading...'))
  // timeString will be undefined. Just print the raw text.
  if (!timeString) {
    container.innerHTML = primaryText;
    return;
  }
  //if we have both, build formatted string
  container.innerHTML = `${primaryText} total sensors, <span id="time-display">updated ${timeString}</span>`;
  if (previousStatusTime !== null && previousStatusTime !== timeString && !historicalRunId) {
    animateDashboardUpdate(document.getElementById('time-display'));
  }
  previousStatusTime = timeString;
}

/* ─── Server tags ───────────────────────────────────────── */
function renderServerTags() {
  document.getElementById('loaded-job-notice')?.remove();
  const el = document.getElementById('server-tags');
  document.getElementById('server-input')?.classList.toggle('server-input-attention', !servers.length);
  if (!servers.length) {
    el.innerHTML = '<span style="color:var(--text-muted);font-size:12px;">No servers added yet.</span>';
    return;
  }
  el.innerHTML = servers.map(s => {
    const sensors = serverOverviewRows(s).filter(sensor =>
      !isSensorDisabled(sensor)
    );
    const complete = sensors.length > 0 && getProgressBreakdown(sensors).remaining === 0;
    const inactive = Number(serverMeta[s]?.active) === 0;
    return `
    <span class="server-tag${complete ? ' server-tag-complete' : ''}${inactive ? ' server-tag-inactive' : ''}">
      <button class="server-overview-trigger" data-server-overview="${escapeHtml(s)}" type="button"
              title="Open Server ${escapeHtml(s)} overview${complete ? ' — calibration complete' : ''}"
              aria-label="Open Server ${escapeHtml(s)} overview${complete ? ', calibration complete' : ''}">
        <i class="ti ti-server-2" style="font-size:13px;"></i>
         Server ${escapeHtml(s)}${inactive ? ' <span class="server-inactive-label">(inactive)</span>' : ''}
      </button>
      <button class="remove-btn" data-remove-server="${escapeHtml(s)}" type="button"
              title="Remove server ${escapeHtml(s)}" aria-label="Remove server ${escapeHtml(s)}">×</button>
    </span>`;
  }).join('');
}

function localIsoDate(offsetDays = 0) {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

function activeCalibrationDateLabel(event) {
  const start = String(event.start_date || '');
  const end = String(event.end_date || '');
  const format = value => {
    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return value;
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  };
  if (!start) return 'Date not set';
  if (!end || start === end) return format(start);
  return `${format(start)} – ${format(end)}`;
}

function getActiveCalibrationProgress(sensorRows, exceptionRows) {
  const sensors = filterDashboardSensors(sensorRows).filter(sensor => !isSensorDisabled(sensor));
  const activeCalibrationCutoff = getCutoffForDays(ACTIVE_CALIBRATION_COMPLETION_WINDOW_DAYS);
  const isActiveCalibrationCalibrated = sensor => sensor.calibrated_at
    && new Date(sensor.calibrated_at) >= activeCalibrationCutoff;
  const exceptionKeys = new Set((Array.isArray(exceptionRows) ? exceptionRows : [])
    .filter(exception => Number(exception.year) === CURRENT_YEAR)
    .map(exception => `${exception.server}:${exception.sensor_id}`));
  const isException = sensor => exceptionKeys.has(`${sensor.server}:${sensor.sensor_id}`);
  const calibrated = sensors.filter(sensor =>
    !isException(sensor) && isActiveCalibrationCalibrated(sensor) && !isFailed(sensor)
  ).length;
  const exceptions = sensors.filter(isException).length;
  const failures = sensors.filter(sensor =>
    !isException(sensor) && isActiveCalibrationCalibrated(sensor) && isFailed(sensor)
  ).length;
  const remaining = Math.max(0, sensors.length - calibrated - exceptions - failures);
  const progress = { total: sensors.length, calibrated, exceptions, failures, remaining };
  return {
    calibratedCount: calibrated,
    exceptionCount: exceptions,
    failureCount: failures,
    totalSensors: progress.total,
    percent: progress.total ? getProgressPercent(progress) : null,
  };
}

function chooseActiveCalibrationEvent(events, today) {
  return [...events].sort((a, b) => {
    const aCurrent = a.start_date <= today && a.end_date >= today;
    const bCurrent = b.start_date <= today && b.end_date >= today;
    if (aCurrent !== bCurrent) return aCurrent ? -1 : 1;
    const aDistance = aCurrent ? 0 : Math.min(Math.abs(new Date(`${a.start_date}T12:00:00`) - new Date(`${today}T12:00:00`)), Math.abs(new Date(`${a.end_date}T12:00:00`) - new Date(`${today}T12:00:00`)));
    const bDistance = bCurrent ? 0 : Math.min(Math.abs(new Date(`${b.start_date}T12:00:00`) - new Date(`${today}T12:00:00`)), Math.abs(new Date(`${b.end_date}T12:00:00`) - new Date(`${today}T12:00:00`)));
    return aDistance - bDistance || String(a.start_date).localeCompare(String(b.start_date));
  })[0];
}

async function loadActiveCalibrationJobs() {
  if (activeCalibrationLoadPromise) return activeCalibrationLoadPromise;
  activeCalibrationLoadPromise = (async () => {
    const today = localIsoDate();
    const start = localIsoDate(-ACTIVE_CALIBRATION_WINDOW_DAYS);
    const end = localIsoDate(ACTIVE_CALIBRATION_WINDOW_DAYS);
    try {
      const [eventsResponse, jobsResponse] = await Promise.all([
        fetch(`${CONFIG.WORKER_URL}/calendar/events?start=${start}&end=${end}`, { headers: siteApiHeaders() }),
        fetch(`${CONFIG.WORKER_URL}/jobinfo/all`, { headers: siteApiHeaders() }),
      ]);
      if (!eventsResponse.ok || !jobsResponse.ok) throw new Error('Could not load active calibration schedule');
      const [events, jobs] = await Promise.all([eventsResponse.json(), jobsResponse.json()]);
      const jobRows = Array.isArray(jobs) ? jobs : [];
      const jobById = new Map(jobRows.map(job => [String(job.id), job]));
      const candidates = (Array.isArray(events) ? events : []).filter(event => {
        const status = String(event.status || '').trim().toLowerCase();
        return String(event.event_type || '').trim().toLowerCase() === 'calibration'
          && status !== 'cancelled' && status !== 'canceled' && status !== 'deleted';
      });
      const grouped = new Map();
      candidates.forEach(event => {
        const job = event.job_info_id
          ? jobById.get(String(event.job_info_id))
          : jobRows.find(row => String(row.job_name || '').trim().toLowerCase() === String(event.title || '').trim().toLowerCase());
        if (!job || String(job.active ?? '1') === '0') return;
        const key = String(job.id || job.job_name);
        if (!grouped.has(key)) grouped.set(key, { job, events: [] });
        grouped.get(key).events.push(event);
      });

      activeCalibrationJobs = await Promise.all([...grouped.values()].map(async ({ job, events: jobEvents }) => {
        const event = chooseActiveCalibrationEvent(jobEvents, today);
        const serverIds = [...new Set(String(job.servers || '').split(',').map(server => server.trim()).filter(Boolean))];
        const serverResults = (await Promise.all(serverIds.map(async server => {
          const [calibrationsResponse, exceptionsResponse] = await Promise.all([
            fetch(`${CONFIG.WORKER_URL}/calibrations?server=${encodeURIComponent(server)}&limit=1000`, { headers: siteApiHeaders() }),
            fetch(`${CONFIG.WORKER_URL}/exceptions?server=${encodeURIComponent(server)}`, { headers: siteApiHeaders() }),
          ]);
          return {
            sensors: calibrationsResponse.ok ? await calibrationsResponse.json() : [],
            exceptions: exceptionsResponse.ok ? await exceptionsResponse.json() : [],
          };
        })));
        const sensorRows = serverResults.flatMap(result => result.sensors);
        const exceptionRows = serverResults.flatMap(result => result.exceptions);
        const progress = getActiveCalibrationProgress(sensorRows, exceptionRows);
        return {
          jobName: job.job_name || job.customer || 'Unnamed calibration',
          event,
          serverIds,
          calibratedCount: progress.calibratedCount,
          exceptionCount: progress.exceptionCount,
          failureCount: progress.failureCount,
          totalSensors: progress.totalSensors,
          percent: progress.percent,
        };
      }));
      activeCalibrationJobs.sort((a, b) => String(a.event.start_date).localeCompare(String(b.event.start_date)) || a.jobName.localeCompare(b.jobName));
      renderActiveCalibrationJobs();
    } catch (error) {
      console.error('Failed to load active calibration jobs', error);
      activeCalibrationJobs = [];
      renderActiveCalibrationJobs();
    } finally {
      activeCalibrationLoadPromise = null;
    }
  })();
  return activeCalibrationLoadPromise;
}

function renderActiveCalibrationJobs() {
  const wrapper = document.getElementById('active-calibrations');
  const label = document.getElementById('active-calibrations-label');
  const popover = document.getElementById('active-calibrations-popover');
  if (!wrapper || !label || !popover) return;
  wrapper.hidden = activeCalibrationJobs.length === 0;
  label.textContent = `${activeCalibrationJobs.length} ongoing calibration${activeCalibrationJobs.length === 1 ? '' : 's'}`;
  popover.innerHTML = `
    <div class="active-calibrations-heading"><span>Calibrations on Calendar</span><span>±${ACTIVE_CALIBRATION_WINDOW_DAYS} days</span></div>
    <div class="active-calibrations-list">
      ${activeCalibrationJobs.map((job, index) => {
        const progress = job.percent === null
          ? 'Progress unavailable'
          : `${job.percent}% · ${job.calibratedCount + job.exceptionCount + job.failureCount} / ${job.totalSensors}`;
        const tentative = String(job.event.status || '').toLowerCase() === 'tentative' ? ' · Tentative' : '';
        const completedClass = job.percent === 100 ? ' is-complete' : '';
        return `<button class="active-calibration-row${completedClass}" type="button" data-load-active-job="${index}" title="Load all servers for ${escapeHtml(job.jobName)}">
          <span><span class="active-calibration-name">${escapeHtml(job.jobName)}</span><span class="active-calibration-meta">${escapeHtml(activeCalibrationDateLabel(job.event))}${tentative} · ${job.serverIds.length} server${job.serverIds.length === 1 ? '' : 's'}</span></span>
          <span class="active-calibration-progress">${progress}</span>
        </button>`;
      }).join('')}
    </div>`;
}

function toggleActiveCalibrationPopover(force) {
  const trigger = document.getElementById('active-calibrations-trigger');
  const popover = document.getElementById('active-calibrations-popover');
  if (!trigger || !popover) return;
  activeCalibrationPopoverOpen = typeof force === 'boolean' ? force : !activeCalibrationPopoverOpen;
  popover.hidden = !activeCalibrationPopoverOpen;
  trigger.setAttribute('aria-expanded', String(activeCalibrationPopoverOpen));
}

async function loadActiveCalibrationJob(index) {
  const job = activeCalibrationJobs[Number(index)];
  if (!job) return;
  servers = [...job.serverIds];
  saveServers();
  renderServerTags();
  toggleActiveCalibrationPopover(false);
  await loadData();
}

function serverOverviewRows(server) {
  return getCalibrationSensors().filter(sensor => String(sensor.server) === String(server));
}

function formatOverviewDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return escapeHtml(value);
  return escapeHtml(date.toLocaleString([], {
    month: 'numeric', day: 'numeric', year: '2-digit',
    hour: 'numeric', minute: '2-digit',
  }));
}

function overviewSensorName(sensor) {
  const label = escapeHtml(sensor.sensor_name || `Sensor ${sensor.sensor_id || ''}`.trim());
  const url = sensorUrl(sensor.sensor_id, sensor.server);
  return url
    ? `<a class="server-overview-sensor-link" href="${escapeHtml(url)}" target="_blank" rel="noopener">${label}</a>`
    : label;
}

function compareServerOverviewValues(a, b) {
  const aEmpty = a === null || a === undefined || a === '';
  const bEmpty = b === null || b === undefined || b === '';
  if (aEmpty !== bEmpty) return aEmpty ? 1 : -1;
  if (aEmpty) return 0;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

function sortServerOverviewRows(rows, sectionKey, columns) {
  const sort = serverOverviewSorts[sectionKey];
  if (!sort) return [...rows];
  const column = columns.find(candidate => candidate.key === sort.key);
  if (!column) return [...rows];
  const numericKeys = new Set(['total', 'calibrated', 'exceptions', 'remaining', 'failures', 'new_offset']);
  const valueFor = row => {
    const value = column.sortValue ? column.sortValue(row) : row[column.key];
    if (!numericKeys.has(column.key) || value === null || value === undefined || value === '') return value;
    const numericValue = Number(value);
    return Number.isFinite(numericValue) ? numericValue : value;
  };

  return [...rows].sort((a, b) => {
    const aValue = valueFor(a);
    const bValue = valueFor(b);
    const aEmpty = aValue === null || aValue === undefined || aValue === '';
    const bEmpty = bValue === null || bValue === undefined || bValue === '';
    if (aEmpty !== bEmpty) return aEmpty ? 1 : -1;
    const primary = compareServerOverviewValues(aValue, bValue);
    if (primary) return primary * sort.dir;
    return String(a.zone || a.label || '').localeCompare(String(b.zone || b.label || ''), undefined, { numeric: true, sensitivity: 'base' })
      || String(a.sensor_name || '').localeCompare(String(b.sensor_name || ''), undefined, { numeric: true, sensitivity: 'base' });
  });
}

function buildServerOverviewTable(sectionKey, title, rows, columns, emptyText, modifier = '', rowClass = () => '', footer = '') {
  const sortableColumns = columns.map(column => ({
    ...column,
    key: column.key || serverOverviewColumnKeys[column.label],
  }));
  const sort = serverOverviewSorts[sectionKey];
  const sortedRows = sortServerOverviewRows(rows, sectionKey, sortableColumns);
  return `
    <section class="server-overview-card ${modifier}">
      <div class="server-overview-card-heading">
        <h3>${escapeHtml(title)}</h3>
        <span>${rows.length}</span>
      </div>
      <div class="server-overview-table-wrap">
        ${rows.length ? `
          <table class="server-overview-table">
            <thead><tr>${sortableColumns.map(column => {
              const active = sort?.key === column.key;
              const direction = active ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none';
              const columnClass = column.label === 'CP Addr' ? ' class="cp-address-column"' : '';
              return `<th${columnClass} aria-sort="${direction}"><button type="button" class="server-overview-sort${active ? ' is-active' : ''}" data-overview-section="${escapeHtml(sectionKey)}" data-overview-sort="${escapeHtml(column.key)}" title="Sort by ${escapeHtml(column.label)}">${escapeHtml(column.label)}<span aria-hidden="true">${active ? (sort.dir === 1 ? '&#9650;' : '&#9660;') : ''}</span></button></th>`;
            }).join('')}</tr></thead>
            <tbody>${sortedRows.map(row => {
              const qualityError = isQualityError(row);
              const classes = [rowClass(row), qualityError ? 'overview-quality-error-row' : ''].filter(Boolean).join(' ');
              const qualityTitle = qualityError ? `Qual: ${String(row.quality).toUpperCase()}` : '';
              return `<tr class="${escapeHtml(classes)}"${qualityTitle ? ` title="${escapeHtml(qualityTitle)}"` : ''}>${sortableColumns.map(column => `<td${column.label === 'CP Addr' ? ' class="cp-address-column"' : ''}>${column.render(row)}</td>`).join('')}</tr>`;
            }).join('')}</tbody>
          </table>` : `<div class="server-overview-empty">${escapeHtml(emptyText)}</div>`}
      </div>${footer}
    </section>`;
}

function getVisibleSensors(sensors = allSensors) {
  const showDisabled = document.getElementById('show-disabled')?.checked;
  const selectedServer = document.getElementById('server-filter')?.value || '';
  return getCalibrationSensors(sensors).filter(sensor =>
    (showDisabled || !isSensorDisabled(sensor)) &&
    (!selectedServer || String(sensor.server) === selectedServer)
  );
}

function getVisibleBreakdownSensors(sensors = allSensors) {
  const showDisabled = document.getElementById('show-disabled')?.checked;
  const selectedServer = document.getElementById('server-filter')?.value || '';
  return sensors.filter(sensor =>
    (!isSensoNode(sensor) || showSensoNodes()) &&
    (isSensoNode(sensor) || showDisabled || !isSensorDisabled(sensor)) &&
    (!selectedServer || String(sensor.server) === selectedServer)
  );
}

function isCompletedSensor(sensor) {
  return isCalibrated(sensor) && !isExcepted(sensor) && !isFailed(sensor);
}

function getBreakdownSensors(sensors = allSensors) {
  return getVisibleBreakdownSensors(sensors)
    .filter(sensor => isSensoNode(sensor) || !hideCalibrated || !isCompletedSensor(sensor));
}

function hasBreakdownWork(sensors) {
  return !hideCalibrated || getBreakdownSensors(sensors).length > 0;
}

function breakdownToggleHtml(id = '') {
  return `<button type="button" class="breakdown-toggle"${id ? ` id="${id}"` : ''} aria-pressed="${hideCalibrated}" onclick="toggleHideCalibrated()">${hideCalibrated ? 'Show calibrated' : 'Hide calibrated'}</button>`;
}

function updateBreakdownToggle(id) {
  const button = document.getElementById(id);
  if (!button) return;
  const hidden = id === 'zone-hide-calibrated' && activeMapSensorDetails
    ? activeMapSensorDetails.hideCalibrated : hideCalibrated;
  button.textContent = hidden ? 'Show calibrated' : 'Hide calibrated';
  button.setAttribute('aria-pressed', String(hidden));
}

function toggleHideCalibrated() {
  if (activeMapSensorDetails) {
    activeMapSensorDetails.hideCalibrated = !activeMapSensorDetails.hideCalibrated;
    renderMapSensorDetails();
    return;
  }
  hideCalibrated = !hideCalibrated;
  renderTable();
  refreshDetailViews();
}

function groupServerOverviewRows(sensors, key, includeSensoNodes = false) {
  const groups = new Map();
  sensors.forEach(sensor => {
    const label = String(sensor[key] || `No ${key === 'zone' ? 'zone' : 'type'}`).trim();
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(sensor);
  });
  return [...groups.entries()].filter(([, group]) => hasBreakdownWork(group)).map(([label, group]) => {
    const progress = getProgressBreakdown(group, { includeSensoNodes });
    return {
      label,
      total: progress.total,
      calibrated: progress.calibrated,
      exceptions: progress.exceptions,
      remaining: progress.remaining,
      failures: progress.failures,
    };
  }).sort((a, b) => a.label.localeCompare(b.label));
}

function groupServerOverviewApRows(sensors, server, includeSensoNodes = false) {
  const groups = new Map();
  sensors.forEach(sensor => {
    const label = String(sensor.access_point || '').trim() || 'No access point';
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(sensor);
  });
  const locations = apLocationsByServer[server] || {};
  return [...groups.entries()].filter(([, group]) => hasBreakdownWork(group)).map(([label, group]) => {
    const progress = getProgressBreakdown(group, { includeSensoNodes });
    return {
      label,
      syncInstruction: label === 'No access point' ? getApSyncInstruction(server, group) : '',
      location: locations[label] || {},
      address: apLocationDisplayAddress(locations[label]),
      floor: locations[label]?.floor || '',
      room: locations[label]?.room || '',
      total: progress.total,
      calibrated: progress.calibrated,
      exceptions: progress.exceptions,
      remaining: progress.remaining,
      failures: progress.failures,
    };
  }).sort((a, b) => a.label.localeCompare(b.label));
}

function getApSyncInstruction(server, sensors = allSensors) {
  const meta = serverMeta[String(server)] || {};
  const version = normalizeServerVersion(meta.version);
  const sid = String(server || '').trim() || 'requested server';
  if (version === 'ARMS') {
    return `View /debug/debug_query.php on SID ${sid}, then refresh the dashboard to sync AP data.`;
  }
  return `View the Calibration Summary on SID ${sid}, then refresh the dashboard to sync AP data.`;
}

const SOURCE_PAGE_FIELDS = [
  { key: 'cp_address', label: 'CP address' },
  { key: 'sensor_name', label: 'sensor name' },
  { key: 'zone', label: 'zone' },
  { key: 'sensor_type', label: 'type' },
  { key: 'quality', label: 'quality' },
  { key: 'access_point', label: 'AP' },
  { key: 'new_offset', label: 'offset' },
  { key: 'serial_number', label: 'serial' },
];

function isMissingSourcePageValue(value) {
  return value === null || value === undefined || String(value).trim() === '';
}

function getMissingSourcePageFields(sensor) {
  return SOURCE_PAGE_FIELDS.filter(field => isMissingSourcePageValue(sensor?.[field.key]));
}

function getSourcePageInstruction(sensor, missingFields = getMissingSourcePageFields(sensor)) {
  const server = String(sensor?.server || '').trim() || 'the affected server';
  const meta = serverMeta[server] || {};
  const sourcePage = normalizeServerVersion(meta.version) === 'ARMS'
    ? 'the Debug Query page (/debug/debug_query.php)'
    : 'the Calibration Summary page';
  const fields = missingFields.map(field => field.label).join(', ');
  return `Missing ${fields || 'source data'}. View ${sourcePage} on SID ${server}, then refresh the dashboard.`;
}

function summaryPagePath(meta, version) {
  if (version === 'ARMS') return '/arms/debug/debug_query.php';
  if (version === '2.0') {
    return calibrationPath(meta, version).startsWith('/arms/')
      ? '/arms/iserep1.php'
      : '/arms2/iserep1.php';
  }
  if (version === '2.1') return '/arms2/iserep1.php';
  return '/guardian/iserep1.php';
}

function sourcePageUrl(server) {
  const serverId = String(server || '').trim();
  if (!/^\d{3}$/.test(serverId)) return null;
  const meta = serverMeta[serverId] || {};
  const version = normalizeServerVersion(meta.version);
  const portForVersion = VERSION_PORTS[version];
  if (!portForVersion) return null;
  return `https://${tunnelHostname(meta.hostname)}:${portForVersion(serverId)}${summaryPagePath(meta, version)}`;
}

function renderSourcePageFlag(sensor, fieldKey = null, missingFields = getMissingSourcePageFields(sensor)) {
  if (!missingFields.length) return '';
  const field = fieldKey ? SOURCE_PAGE_FIELDS.find(item => item.key === fieldKey) : null;
  if (field && !missingFields.some(item => item.key === fieldKey)) return '';
  const instruction = getSourcePageInstruction(sensor, field ? [field] : missingFields);
  const url = sourcePageUrl(sensor?.server);
  const action = url
    ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">update</a>`
    : 'update';
  return `<span class="source-sync-flag" title="${escapeHtml(instruction)}" aria-label="${escapeHtml(instruction)}">ⓘ ${action}</span>`;
}

function renderApLabel(label, server, sensors = allSensors) {
  const value = escapeHtml(label);
  if (label !== 'No access point') return value;
  return `<span class="ap-missing-label">No access point ${renderSourcePageFlag({ server }, 'access_point', [{ key: 'access_point', label: 'AP' }])}</span>`;
}

function renderAccessPointCell(sensor) {
  const accessPoint = String(sensor.access_point || '').trim();
  if (accessPoint) return escapeHtml(accessPoint);
  return `<span class="ap-missing-label">No access point ${renderSourcePageFlag(sensor, 'access_point')}</span>`;
}

function apLocationHasCoordinates(location = {}) {
  const latitude = location.latitude;
  const longitude = location.longitude;
  return latitude !== null && latitude !== undefined && String(latitude).trim() !== ''
    && longitude !== null && longitude !== undefined && String(longitude).trim() !== ''
    && Number.isFinite(Number(latitude)) && Number.isFinite(Number(longitude));
}

function renderApLocationCell(location = {}) {
  const address = String(location.address || '').trim();
  if (!apLocationHasCoordinates(location)) {
    return `<span class="ap-address-cell">${escapeHtml(address || 'Address not entered')}</span>`;
  }
  const coordinates = `${Number(location.latitude).toFixed(6)}, ${Number(location.longitude).toFixed(6)}`;
  const label = address || 'Coordinates saved';
  return `<span class="ap-address-cell ap-location-complete" title="Coordinates saved: ${escapeHtml(coordinates)}"><span class="ap-location-check" aria-hidden="true">✓</span> ${escapeHtml(label)}</span>`;
}

function renderApLocationDisplayCell(location = {}) {
  const address = String(location.address || '').trim();
  return apLocationHasCoordinates(location)
    ? `✓ ${address || 'Coordinates saved'}`
    : address;
}

function apLocationDisplayAddress(location = {}) {
  const address = String(location.address || '').trim();
  return apLocationHasCoordinates(location)
    ? `${String.fromCodePoint(0x2705)} ${address || 'Coordinates saved'}`
    : address;
}

async function loadApLocations(server) {
  try {
    const response = await fetch(`${CONFIG.WORKER_URL}/ap-locations?server=${encodeURIComponent(server)}`, {
      headers: siteApiHeaders(),
    });
    if (!response.ok) throw new Error(`AP locations request failed (${response.status})`);
    const rows = await response.json();
    apLocationsByServer[server] = Object.fromEntries(
      (Array.isArray(rows) ? rows : []).map(row => [String(row.access_point), row])
    );
  } catch (error) {
    console.error(`Failed to load AP locations for ${server}`, error);
    apLocationsByServer[server] = {};
  }
}

function getApLocationServerIds() {
  return [...new Set(getVisibleBreakdownSensors()
    .map(sensor => String(sensor.server || '').trim())
    .filter(Boolean))];
}

async function loadAllApLocations() {
  const serverIds = getApLocationServerIds();
  await Promise.all(serverIds.map(server =>
    Object.prototype.hasOwnProperty.call(apLocationsByServer, server)
      ? Promise.resolve()
      : loadApLocations(server)
  ));
}

async function saveApLocation(server, accessPoint, location) {
  const response = await fetch(`${CONFIG.WORKER_URL}/ap-locations`, {
    method: 'POST',
    headers: { ...siteApiHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ server, access_point: accessPoint, ...location }),
  });
  if (!response.ok) throw new Error(`AP location save failed (${response.status})`);
  await loadApLocations(server);
}

function populateApAddressSuggestions() {
  const datalist = document.getElementById('ap-address-suggestions');
  if (!datalist) return;
  const addresses = [...new Set(Object.values(apLocationsByServer)
    .flatMap(locations => Object.values(locations || {}).map(location => String(location.address || '').trim()))
    .filter(Boolean))].sort();
  datalist.innerHTML = addresses.map(address => `<option value="${escapeHtml(address)}"></option>`).join('');
}

function openApLocationEditor(server, accessPoint, destinations = []) {
  const location = apLocationsByServer[server]?.[accessPoint] || {};
  activeApLocationEdit = {
    server,
    accessPoint,
    destinations,
    location: location.latitude != null && location.longitude != null
      ? {
        latitude: location.latitude,
        longitude: location.longitude,
        location_accuracy_m: location.location_accuracy_m,
        location_captured_at: location.location_captured_at,
         location_source: location.location_source,
      }
      : null,
  };
  document.getElementById('ap-location-context').textContent = `SID ${server} · ${accessPoint}`;
  document.getElementById('ap-location-address').value = location.address || '';
  document.getElementById('ap-location-floor').value = location.floor || '';
  document.getElementById('ap-location-room').value = location.room || '';
  document.getElementById('ap-location-notes').value = location.notes || '';
  const destinationSelect = document.getElementById('ap-location-destination');
  destinationSelect.replaceChildren(new Option('Choose a location to place the pin', ''),
    ...destinations.map((destination, index) => new Option(destination.label, String(index))));
  document.getElementById('ap-location-destination-row').hidden = !destinations.length;
  document.getElementById('ap-use-current-location').disabled = false;
  updateMainSiteAddressAction(server);
  document.getElementById('ap-current-location-status').textContent = location.latitude != null && location.longitude != null
    ? `Location captured${location.location_accuracy_m ? ` ±${Math.round(location.location_accuracy_m)} m` : ''}.`
    : 'Coordinates are optional.';
  document.getElementById('ap-clear-current-location').hidden = !(location.latitude != null && location.longitude != null);
  populateApAddressSuggestions();
  const modal = document.getElementById('ap-location-modal');
  modal.hidden = false;
  document.body.classList.add('server-overview-open');
  document.getElementById('ap-location-address').focus();
}

function getMainSiteAddressForServer(server) {
  const address = String(jobInfo?.site_address || '').trim();
  if (!address) return '';
  const jobServers = String(jobInfo?.servers || '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);
  return jobServers.includes(String(server)) ? address : '';
}

function canAssignMainSiteToAps() {
  return !historicalRunId && jobInfoLoaded && Number(jobInfo?.active) === 1 &&
    Number(jobInfo.id) > 0 && servers.length > 0 &&
    servers.every(server => getMainSiteAddressForServer(server));
}

function assignMainSiteButtonHtml() {
  return canAssignMainSiteToAps()
    ? '<button type="button" onclick="previewMainSiteApAssignment()">Assign main-site address</button>'
    : '';
}

let mainSiteApAssignment = null;

async function previewMainSiteApAssignment() {
  if (!canAssignMainSiteToAps()) return;
  const dialog = document.getElementById('ap-main-site-dialog');
  if (dialog.open) return;
  const status = document.getElementById('ap-main-site-preview-status');
  const list = document.getElementById('ap-main-site-preview-list');
  const save = document.getElementById('ap-main-site-save');
  const scope = { job_id: jobInfo.id, servers: [...servers] };
  mainSiteApAssignment = scope;
  status.textContent = 'Finding APs without a location…';
  list.replaceChildren();
  list.hidden = true;
  save.disabled = true;
  save.textContent = 'Assign address';
  dialog.showModal();
  try {
    const query = new URLSearchParams({ job_id: scope.job_id });
    scope.servers.forEach(server => query.append('server', server));
    const response = await fetch(`${CONFIG.WORKER_URL}/ap-locations/main-site?${query}`, { headers: siteApiHeaders() });
    const preview = await response.json();
    if (mainSiteApAssignment !== scope || !dialog.open) return;
    if (!response.ok) throw new Error(preview.error || 'Could not load eligible APs.');
    const { locations, address, job_name: jobName } = preview;
    Object.assign(scope, { address, locations });
    const count = locations.length;
    status.textContent = count
      ? `Assign ${address} to ${count} unlocated AP${count === 1 ? '' : 's'} for ${jobName}. Existing locations are kept.`
      : `All eligible APs for the selected servers already have a location, or no AP data is available for ${jobName}.`;
    list.innerHTML = locations.map(row =>
      `<li>SID ${escapeHtml(row.server)} · ${escapeHtml(row.access_point)}</li>`
    ).join('');
    list.hidden = !count;
    save.disabled = !count;
    if (count) save.textContent = `Assign ${count} AP${count === 1 ? '' : 's'}`;
  } catch (error) {
    if (mainSiteApAssignment === scope && dialog.open) status.textContent = error.message;
  }
}

async function saveMainSiteApAssignment(event) {
  event.preventDefault();
  const scope = mainSiteApAssignment;
  const dialog = document.getElementById('ap-main-site-dialog');
  const status = document.getElementById('ap-main-site-preview-status');
  const save = document.getElementById('ap-main-site-save');
  const cancel = document.getElementById('ap-main-site-cancel');
  if (!scope?.locations?.length || save.disabled) return;
  if (String(jobInfo.id) !== String(scope.job_id) || servers.join(',') !== scope.servers.join(',')) {
    status.textContent = 'The selected job or servers changed. Reopen the preview to continue.';
    save.disabled = true;
    return;
  }
  save.disabled = true;
  cancel.disabled = true;
  status.textContent = 'Saving main-site addresses…';
  let savedCount;
  try {
    const response = await fetch(`${CONFIG.WORKER_URL}/ap-locations/main-site`, {
      method: 'POST',
      headers: { ...siteApiHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(scope),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not assign the address.');
    if (!result.saved) {
      status.textContent = 'No APs were updated. Reopen the preview to check the latest locations.';
      return;
    }
    savedCount = result.saved;
    await Promise.all(scope.servers.map(loadApLocations));
  } catch (error) {
    status.textContent = error.message;
    save.disabled = false;
    return;
  } finally {
    cancel.disabled = false;
  }
  dialog.close();
  if (currentTab !== 'map') switchTab('map');
  await calibrationMapController?.showAssignedAddress(scope.address, savedCount);
}

function updateMainSiteAddressAction(server) {
  const button = document.getElementById('ap-use-main-site-address');
  const status = document.getElementById('ap-main-address-status');
  if (!button || !status) return;
  const address = getMainSiteAddressForServer(server);
  button.disabled = !address;
  status.textContent = address
    ? `Job Info: ${address}`
    : 'No main site address is available for this SID in Job Info.';
}

async function useMainSiteAddress() {
  if (!activeApLocationEdit) return;
  let address = getMainSiteAddressForServer(activeApLocationEdit.server);
  if (!address && !jobInfoLoaded) {
    await loadJobInfo();
    updateMainSiteAddressAction(activeApLocationEdit.server);
    address = getMainSiteAddressForServer(activeApLocationEdit.server);
  }
  if (!address) return;
  document.getElementById('ap-location-address').value = address;
  document.getElementById('ap-main-address-status').textContent = 'Main site address copied from Job Info.';
}

async function openApLocationMap(initialPoint = null, initialDestination = null) {
  if (!activeApLocationEdit) return;
  const { server, accessPoint } = activeApLocationEdit;
  const draft = readApLocationFields();
  let fallbackAddress = getMainSiteAddressForServer(server);
  const openPicker = point => {
    if (currentTab !== 'map') switchTab('map');
    window.setTimeout(async () => {
      if (!calibrationMapController?.pickApLocation) return;
      await calibrationMapController.pickApLocation({
        server,
        accessPoint,
        initialPoint: point,
        initialDestination,
        draft,
        fallbackAddress,
        preferFallback: true,
        onSaved: async () => {
          await loadApLocations(server);
          if (currentTab === 'aps') renderTable();
          if (activeServerOverview) renderServerOverview(activeServerOverview);
        },
      });
    }, 0);
  };

  closeApLocationEditor();
  if (activeServerOverview) closeServerOverview();
  if (!initialDestination && !fallbackAddress && !jobInfoLoaded) {
    await loadJobInfo();
    fallbackAddress = getMainSiteAddressForServer(server);
  }
  openPicker(initialPoint);
}

function readApLocationFields() {
  return Object.fromEntries(['address', 'floor', 'room', 'notes'].map(field =>
    [field, document.getElementById(`ap-location-${field}`).value.trim()]));
}

function captureCurrentLocation() {
  const status = document.getElementById('ap-current-location-status');
  const button = document.getElementById('ap-use-current-location');
  if (!navigator.geolocation) {
    status.textContent = 'Location is not available; opening the main-site map instead.';
    openApLocationMap(null);
    return;
  }
  button.disabled = true;
  status.textContent = 'Requesting location permission...';
  navigator.geolocation.getCurrentPosition(position => {
    openApLocationMap([position.coords.latitude, position.coords.longitude]);
  }, () => {
    status.textContent = 'Location unavailable; opening the main-site map instead.';
    openApLocationMap(null);
  }, { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 });
}

function pickApLocationOnMap() {
  openApLocationMap(null);
}

function clearCurrentLocation() {
  if (!activeApLocationEdit) return;
  activeApLocationEdit.location = {
    latitude: null,
    longitude: null,
    location_accuracy_m: null,
    location_captured_at: null,
      location_source: null,
  };
  document.getElementById('ap-clear-current-location').hidden = true;
  document.getElementById('ap-current-location-status').textContent = 'Coordinates will be cleared when you save.';
}

function closeApLocationEditor() {
  const modal = document.getElementById('ap-location-modal');
  if (!modal || modal.hidden) return;
  modal.hidden = true;
  activeApLocationEdit = null;
  if (!activeServerOverview) document.body.classList.remove('server-overview-open');
}

async function submitApLocationEditor(event) {
  event.preventDefault();
  if (!activeApLocationEdit) return;
  const { server, accessPoint } = activeApLocationEdit;
  const submit = event.target.querySelector('button[type="submit"]');
  submit.disabled = true;
  try {
    await saveApLocation(server, accessPoint, {
      ...readApLocationFields(),
      ...(activeApLocationEdit.location || {}),
    });
    closeApLocationEditor();
    if (activeServerOverview) renderServerOverview(activeServerOverview);
    if (currentTab === 'aps') renderTable();
  } catch (error) {
    console.error(error);
    alert('Could not save the AP location.');
  } finally {
    submit.disabled = false;
  }
}

function renderServerOverview(server) {
  const body = document.getElementById('server-overview-body');
  const title = document.getElementById('server-overview-title');
  if (!body || !title) return;

  const all = allSensors.filter(sensor => String(sensor.server) === String(server));
  const calibrationSensors = getCalibrationSensors(all);
  const enabled = calibrationSensors.filter(sensor => !isSensorDisabled(sensor));
  const calibrated = enabled.filter(sensor => isCalibrated(sensor) && !isExcepted(sensor));
  const remaining = enabled.filter(sensor => !isCalibrated(sensor) && !isExcepted(sensor));
  const failures = enabled.filter(isFailed);
  const check = enabled.filter(sensor => sensor.quality && sensor.quality.toUpperCase() !== 'GOOD');
  const exceptions = allExceptions
    .filter(exception => String(exception.server) === String(server) && exception.year === CURRENT_YEAR)
    .map(exception => ({
      ...exception,
      cp_address: all.find(sensor => String(sensor.sensor_id) === String(exception.sensor_id))?.cp_address || '',
    }));
  const latest = calibrationSensors.filter(sensor => sensor.calibrated_at)
    .sort((a, b) => new Date(b.calibrated_at) - new Date(a.calibrated_at))[0];
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const calibratedToday = calibrated.filter(sensor => new Date(sensor.calibrated_at) >= today).length;
  const calibratedYesterday = calibrated.filter(sensor => {
    const date = new Date(sensor.calibrated_at);
    return date >= yesterday && date < today;
  }).length;
  const meta = serverMeta[server] || {};
  const progress = getProgressBreakdown(enabled);
  const progressPercent = progress.total
    ? Math.round(((progress.total - progress.remaining) / progress.total) * 100)
    : 0;
  const breakdownSensors = getVisibleBreakdownSensors(all);
  const zones = groupServerOverviewRows(breakdownSensors, 'zone', showSensoNodes());
  const types = groupServerOverviewRows(breakdownSensors, 'sensor_type', showSensoNodes());
  const aps = groupServerOverviewApRows(breakdownSensors, server, showSensoNodes());
  const apBreakdown = buildServerOverviewTable('aps', 'APs', aps, [
    { label: 'SID', key: 'server', render: () => `<span class="mono">${escapeHtml(server)}</span>` },
        { label: 'AP', key: 'label', render: row => `<button type="button" class="zone-detail-trigger zone-row-trigger" data-server-ap-detail="${escapeHtml(row.label)}" title="Show sensors on ${escapeHtml(row.label)}"><span class="mono">${renderApLabel(row.label, server, all)}</span>${buildProgressBar(row)}</button>` },
        { label: 'Address', key: 'address', render: row => row.label === 'No access point'
          ? '<span class="muted">—</span>'
          : `${renderApLocationCell(row.location)}<button type="button" class="small-btn ap-edit-button" data-ap-edit="${escapeHtml(row.label)}" data-ap-server="${escapeHtml(server)}">Edit</button>` },
        { label: 'Floor / Room', key: 'floor', render: row => escapeHtml([row.floor, row.room].filter(Boolean).join(' / ') || '—') },
    { label: 'Sensors', key: 'total', render: row => row.total },
    { label: 'Cal.', key: 'calibrated', render: row => `<span class="green-val">${row.calibrated}</span>` },
    { label: 'Left', key: 'remaining', render: row => row.remaining ? `<span class="blue-val">${row.remaining}</span>` : '0' },
    { label: 'Exc.', key: 'exceptions', render: row => row.exceptions ? `<span class="orange-val">${row.exceptions}</span>` : '0' },
    { label: 'Fail', key: 'failures', render: row => row.failures ? `<span class="fail-val">${row.failures}</span>` : '0' },
  ], 'No enabled sensors have access-point information.', 'overview-breakdown overview-ap-breakdown',
    row => row.remaining === 0 ? 'overview-done-row' : '');

  const tunnelUrl = serverTunnelUrl(server);
  title.innerHTML = tunnelUrl
    ? `Server <a class="server-overview-title-link" href="${escapeHtml(tunnelUrl)}" target="_blank" rel="noopener" title="Open Server ${escapeHtml(server)}">${escapeHtml(server)}</a> overview`
    : `Server ${escapeHtml(server)} overview`;
  const serverToggle = document.getElementById('server-hide-calibrated');
  if (serverToggle) {
    serverToggle.textContent = hideCalibrated ? 'Show calibrated' : 'Hide calibrated';
    serverToggle.setAttribute('aria-pressed', String(hideCalibrated));
  }
  replaceTableMarkup(body, `
    <div class="server-overview-meta">
      <span><strong>${escapeHtml(meta.customer || 'Customer not assigned')}</strong></span>
      <span>Version <strong>${escapeHtml(meta.version || 'Unknown')}</strong></span>
      <span>Hardware <strong>${escapeHtml(detectHardware(all))}</strong></span>
      <span>Latest calibration <strong>${latest ? formatOverviewDate(latest.calibrated_at) : '—'}</strong></span>
      <span class="server-overview-progress"><strong>Progress</strong>${buildProgressBar(progress)}<span class="server-overview-progress-percent">${progressPercent}%</span></span>
    </div>

    <div class="server-overview-metrics">
      <div><span>Enabled</span><strong>${enabled.length}</strong></div>
      <div class="overview-success"><span>Calibrated (${CONFIG.ROLLING_DAYS}d)</span><strong>${calibrated.length}</strong></div>
      <div><span>Today</span><strong>${calibratedToday}</strong></div>
      <div><span>Yesterday</span><strong>${calibratedYesterday}</strong></div>
      <div class="overview-info"><span>Remaining</span><strong>${remaining.length}</strong></div>
      <div class="overview-danger"><span>Failures</span><strong>${failures.length}</strong></div>
      <div><span>In CHECK</span><strong>${check.length}</strong></div>
      <div class="overview-warning"><span>Exceptions</span><strong>${exceptions.length}</strong></div>
    </div>

    <div class="server-overview-grid">
      ${buildServerOverviewTable('zones', 'Zone breakdown', zones, [
        { label: 'Zone', key: 'label', render: row => `<button type="button" class="zone-detail-trigger zone-row-trigger" data-server-zone-detail="${escapeHtml(row.label)}" title="Show sensors in ${escapeHtml(row.label)}"><span>${escapeHtml(row.label)}</span>${buildProgressBar(row)}</button>` },
        { label: 'Sensors', key: 'total', render: row => row.total },
        { label: 'Cal.', key: 'calibrated', render: row => `<span class="green-val">${row.calibrated}</span>` },
        { label: 'Left', key: 'remaining', render: row => row.remaining ? `<span class="blue-val">${row.remaining}</span>` : '0' },
        { label: 'Exc.', key: 'exceptions', render: row => row.exceptions ? `<span class="orange-val">${row.exceptions}</span>` : '0' },
        { label: 'Fail', key: 'failures', render: row => row.failures ? `<span class="fail-val">${row.failures}</span>` : '0' },
      ], 'No enabled sensors have zone information.', 'overview-breakdown overview-zone-breakdown',
        row => row.remaining === 0 ? 'overview-done-row' : '',
        activeServerZoneDetails ? buildZoneDetailsContent(activeServerZoneDetails, getBreakdownSensors(all), 'zone', server) : '')}

      ${buildServerOverviewTable('types', 'Type breakdown', types, [
        { label: 'Type', key: 'label', render: row => `<button type="button" class="type-detail-trigger" data-server-type-detail="${escapeHtml(row.label)}" title="Show sensors of type ${escapeHtml(row.label)}"><span>${escapeHtml(row.label)}</span></button>` },
        { label: 'Sensors', key: 'total', render: row => row.total },
        { label: 'Cal.', key: 'calibrated', render: row => `<span class="green-val">${row.calibrated}</span>` },
        { label: 'Left', key: 'remaining', render: row => row.remaining ? `<span class="blue-val">${row.remaining}</span>` : '0' },
        { label: 'Exc.', key: 'exceptions', render: row => row.exceptions ? `<span class="orange-val">${row.exceptions}</span>` : '0' },
        { label: 'Fail', key: 'failures', render: row => row.failures ? `<span class="fail-val">${row.failures}</span>` : '0' },
      ], 'No enabled sensors have type information.', 'overview-breakdown overview-type-breakdown',
        row => row.remaining === 0 ? 'overview-done-row' : '',
        activeServerTypeDetails ? buildTypeDetailsContent(activeServerTypeDetails, getBreakdownSensors(all), 'type', server) : '')}

      ${buildServerOverviewTable('calibrated', `Calibrated in the last ${CONFIG.ROLLING_DAYS} days`, calibrated, [
        { label: 'CP Addr', render: sensor => `<span class="mono">${escapeHtml(sensor.cp_address || '—')}</span>` },
        { label: 'Sensor', render: overviewSensorName },
        { label: 'Zone', render: sensor => escapeHtml(sensor.zone || '—') },
        { label: 'Calibrated', render: sensor => formatOverviewDate(sensor.calibrated_at) },
      ], 'No sensors calibrated in the current window.', 'overview-calibrated')}

      ${remaining.length ? buildServerOverviewTable('remaining', 'Sensors remaining', remaining, [
        { label: 'CP Addr', render: sensor => `<span class="mono">${escapeHtml(sensor.cp_address || '—')}</span>` },
        { label: 'Sensor', render: overviewSensorName },
        { label: 'Zone', render: sensor => escapeHtml(sensor.zone || '—') },
        { label: 'Type', render: sensor => escapeHtml(sensor.sensor_type || '—') },
      ], 'No enabled sensors left to calibrate.', 'overview-remaining') : ''}

      ${failures.length ? buildServerOverviewTable('failures', 'Failed sensors', failures, [
        { label: 'CP Addr', render: sensor => `<span class="mono">${escapeHtml(sensor.cp_address || '—')}</span>` },
        { label: 'Sensor', render: overviewSensorName },
        { label: 'Zone', render: sensor => escapeHtml(sensor.zone || '—') },
        { label: 'Type', render: sensor => escapeHtml(sensor.sensor_type || '—') },
        { label: 'Offset', render: sensor => `<span class="fail-val">${escapeHtml(fmtOffset(sensor.new_offset))}</span>` },
        { label: 'Time', render: sensor => formatOverviewDate(sensor.calibrated_at) },
      ], 'No sensors exceed their offset threshold.', 'overview-failures') : ''}

      ${check.length ? buildServerOverviewTable('check', 'Enabled sensors in CHECK', check, [
        { label: 'CP Addr', render: sensor => `<span class="mono">${escapeHtml(sensor.cp_address || '—')}</span>` },
        { label: 'Sensor', render: overviewSensorName },
        { label: 'Zone', render: sensor => escapeHtml(sensor.zone || '—') },
        { label: 'Quality', render: sensor => qualBadge(sensor.quality) },
      ], 'No enabled sensors are in CHECK.', 'overview-check') : ''}

      ${exceptions.length ? buildServerOverviewTable('exceptions', `Exceptions ${CURRENT_YEAR}`, exceptions, [
        { label: 'CP Addr', render: exception => `<span class="mono">${escapeHtml(exception.cp_address || '—')}</span>` },
        { label: 'Sensor', render: exception => escapeHtml(exception.sensor_name || `Sensor ${exception.sensor_id}`) },
        { label: 'Zone', render: exception => escapeHtml(exception.zone || '—') },
        { label: 'Reason', render: exception => escapeHtml(exception.reason || '—') },
      ], `No exceptions logged for ${CURRENT_YEAR}.`, 'overview-exceptions') : ''}
      ${apBreakdown}
      ${activeServerApDetails ? buildApDetailsContent(activeServerApDetails, getBreakdownSensors(all), server) : ''}
     </div>`);
}

function scrollToServerOverviewDetail() {
  requestAnimationFrame(() => {
    const detail = document.querySelector('#server-overview-body .zone-details-content');
    if (!detail) return;
    detail.classList.remove('server-overview-detail-reveal');
    void detail.offsetWidth;
    detail.classList.add('server-overview-detail-reveal');
    detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

function rememberServerOverviewScrollPosition() {
  const body = document.getElementById('server-overview-body');
  if (body) serverOverviewDetailScrollTop = body.scrollTop;
}

function restoreServerOverviewScrollPosition() {
  const body = document.getElementById('server-overview-body');
  const scrollTop = serverOverviewDetailScrollTop;
  serverOverviewDetailScrollTop = null;
  if (!body || scrollTop === null) return;
  requestAnimationFrame(() => body.scrollTo({ top: scrollTop, behavior: 'smooth' }));
}

function openServerOverview(server) {
  const modal = document.getElementById('server-overview-modal');
  if (!modal) return;
  activeServerOverview = String(server);
  activeServerZoneDetails = null;
  activeServerTypeDetails = null;
  activeServerApDetails = null;
  serverOverviewDetailScrollTop = null;
  serverOverviewReturnFocus = document.activeElement;
  apLocationsByServer[activeServerOverview] = {};
  renderServerOverview(activeServerOverview);
  loadApLocations(activeServerOverview).then(() => {
    if (activeServerOverview === String(server)) renderServerOverview(activeServerOverview);
  });
  modal.hidden = false;
  document.body.classList.add('server-overview-open');
  document.getElementById('server-overview-close')?.focus();
}

function closeServerOverview() {
  const modal = document.getElementById('server-overview-modal');
  if (!modal || modal.hidden) return;
  modal.hidden = true;
  activeServerOverview = null;
  activeServerZoneDetails = null;
  activeServerTypeDetails = null;
  activeServerApDetails = null;
  serverOverviewDetailScrollTop = null;
  document.body.classList.remove('server-overview-open');
  serverOverviewReturnFocus?.focus?.();
  serverOverviewReturnFocus = null;
}

function sortServerOverviewTable(sectionKey, key) {
  const sort = serverOverviewSorts[sectionKey];
  if (!sort || !key) return;
  if (sort.key === key) sort.dir *= -1;
  else {
    sort.key = key;
    sort.dir = 1;
  }
  if (activeServerOverview) {
    renderServerOverview(activeServerOverview);
    requestAnimationFrame(() => {
      document.querySelector(`[data-overview-section="${sectionKey}"][data-overview-sort="${key}"]`)
        ?.focus({ preventScroll: true });
    });
  }
}

async function addServer() {
  const input = document.getElementById('server-input');
  const val = input.value.split('-')[0].trim(); // Handles both "150 - University..." and a plain server ID.
  if (!val || servers.includes(val)) { input.value = ''; return; }
  servers.push(val);
  saveServers();
  renderServerTags();
  input.value = '';

  try {
    if (!serverMeta[val]) await loadServerMeta();
    const customer = serverMeta[val]?.customer;
    if (customer) {
      const response = await fetch(
        `${CONFIG.WORKER_URL}/jobinfo/summary`,
        { headers: siteApiHeaders() }
      );
      if (!response.ok) throw new Error(`Could not load Job Info servers (${response.status})`);
      const jobs = await response.json();
      if (!Array.isArray(jobs)) throw new Error('Job Info server lookup returned an invalid response');
      const matchingJobs = jobs.filter(job =>
        String(job.servers || '')
          .split(',')
          .map(server => server.trim())
          .includes(val)
      );
      const relatedJob = matchingJobs.find(job =>
        String(job.customer || '').trim().toLowerCase() === customer.trim().toLowerCase()
      ) || matchingJobs[0];
      const jobServers = [...new Set(String(relatedJob?.servers || '')
        .split(',')
        .map(server => server.trim())
        .filter(Boolean))];
      const missingServers = jobServers.filter(server => !servers.includes(server));

      if (missingServers.length && window.confirm(
        `Would you like to add all servers for ${relatedJob.job_name || customer}?\n\n${jobServers.join(', ')}`
      )) {
        servers.push(...missingServers);
        saveServers();
        renderServerTags();
      }
    }
  } catch (error) {
    console.error('Failed to look up related Job Info servers', error);
  }

  loadData();
}

function removeServer(s) {
  if (String(activeServerOverview) === String(s)) closeServerOverview();
  servers = servers.filter(x => x !== s);
  saveServers();
  renderServerTags();
  if (!servers.length) clearDashboardHeader();
  loadData();
}

/* ─── Settings ──────────────────────────────────────────── */
/*function toggleSettings() {
    const panel = document.getElementById("settings-panel");

    const isOpen = panel.style.display === "block";

    panel.style.display = isOpen ? "none" : "block";

    if (!isOpen) {
        renderThresholdInputs();
        //renderColorInputs();
    }

    setButtonActive("threshold-btn", !isOpen);
} OLD TOGGLE SETTINGS */

function toggleSettings() {

    const panel = document.getElementById("settings-panel");
    const isOpen = panel.style.display === "block";
    panel.style.display = isOpen ? "none" : "block";
    setButtonActive("settings-btn", !isOpen);
    if (!isOpen) {
        renderThresholdInputs();
        renderServerConfig();
        document.getElementById("rolling-days").value =
            CONFIG.ROLLING_DAYS;
    }

}

function updateRollingDays() {
    const value = Number(document.getElementById("rolling-days").value);

    if (!Number.isFinite(value) || value < 1) return;

    CONFIG.ROLLING_DAYS = value;
    localStorage.setItem("rollingDays", value);

    renderMetrics();
    renderTable();
}

function toggleServerConfig() {
  const p = document.getElementById('server-config-panel');
  const isOpen = p.style.display === "block";
  p.style.display = isOpen ? 'none' : 'block';
  if (!isOpen) renderServerConfig();
  setButtonActive("server-config-btn", !isOpen);
}

function renderThresholdInputs() {
  document.getElementById('threshold-inputs').innerHTML =
    Object.entries(thresholds).map(([t, v]) => `
      <div class="threshold-row">
        <span class="threshold-type">${t}</span>
        <input type="number" step="0.01" value="${v}" style="width:90px;"
          onchange="thresholds['${t}']=parseFloat(this.value)||0;saveThresholds();renderTable();"/>
        <button class="danger" onclick="deleteThreshold('${t}')">Remove</button>
      </div>`).join('');
}

function addThreshold() {
  const t = document.getElementById('new-type-name').value.trim();
  const v = parseFloat(document.getElementById('new-type-val').value);
  if (!t || isNaN(v)) return;
  thresholds[t] = v;
  saveThresholds();
  document.getElementById('new-type-name').value = '';
  document.getElementById('new-type-val').value  = '';
  renderThresholdInputs();
  renderTable();
}

function deleteThreshold(t) {
  delete thresholds[t];
  saveThresholds();
  renderThresholdInputs();
  renderTable();
}

function renderColorInputs() {
  document.getElementById('color-inputs').innerHTML =
    Object.entries(typeColors).map(([t, c]) => `
      <div class="threshold-row">
        <span class="threshold-type">${badge(t)}</span>
        <label style="font-size:11px;color:var(--text-secondary);">BG</label>
        <input type="color" value="${c.bg}" style="width:44px;height:28px;padding:2px;"
          onchange="typeColors['${t}'].bg=this.value;saveTypeColors();renderColorInputs();renderTable();renderMetrics();"/>
        <label style="font-size:11px;color:var(--text-secondary);">FG</label>
        <input type="color" value="${c.fg}" style="width:44px;height:28px;padding:2px;"
          onchange="typeColors['${t}'].fg=this.value;saveTypeColors();renderColorInputs();renderTable();renderMetrics();"/>
        <button class="danger" onclick="deleteTypeColor('${t}')">Remove</button>
      </div>`).join('');
}

function addTypeColor() {
  const t  = document.getElementById('new-color-type').value.trim();
  const bg = document.getElementById('new-color-bg').value;
  const fg = document.getElementById('new-color-fg').value;
  if (!t) return;
  typeColors[t] = { bg, fg };
  saveTypeColors();
  document.getElementById('new-color-type').value = '';
  renderColorInputs();
  renderTable();
}

function deleteTypeColor(t) {
  delete typeColors[t];
  saveTypeColors();
  renderColorInputs();
  renderTable();
}


function setButtonActive(id, active) {
    document.getElementById(id)?.classList.toggle("active", active);
}

/* ─── Data loading ──────────────────────────────────────── */
async function loadData({ syncServers = false } = {}) {
  try { await siteAuth.ensure(); } catch (_) { return; }
  loadActiveCalibrationJobs();
  if (historicalRunId) {
    showEmpty(false);
    setStatus('Loading historical calibration…');
    try {
      const response = await fetch(`${CONFIG.WORKER_URL}/calibration-runs/${encodeURIComponent(historicalRunId)}`, {
        headers: siteApiHeaders()
      });
      if (!response.ok) throw new Error('Could not load historical calibration');
      const payload = await response.json();
      historicalRun = payload.run;
      allSensors = filterDashboardSensors(payload.sensors);
      try { servers = JSON.parse(historicalRun.servers_json || '[]'); } catch (_) { servers = []; }
      allExceptions = getCalibrationSensors().filter(sensor => sensor.exception_reason).map(sensor => ({
        sensor_id: String(sensor.sensor_id), server: sensor.server,
        reason: sensor.exception_reason, year: Number(sensor.exception_year) || CURRENT_YEAR,
      }));
      await loadServerMeta();
      renderServerTags();
      const customer = historicalRun.customer || historicalRun.job_name || 'Historical calibration';
      document.getElementById('customer-display').textContent = `${customer} · Historical`;
      document.getElementById('latest-cal-msg').textContent = `Run ${historicalRun.calibration_date || ''} · Read-only`;
      lastUpdated = Date.now();
      setStatus(`${getCalibrationSensors().length} historical`, new Date().toLocaleTimeString());
      populateFilters(); renderMetrics(); renderTable(); updateLatestCalibration();
      return;
    } catch (error) {
      setStatus('Error loading historical calibration');
      console.error(error);
      return;
    }
  }
  if (!servers.length) {
    clearDashboardHeader();
    allSensors = [];
    allExceptions = [];
    renderMetrics();
    showEmpty(true);
    return;
  }
  showEmpty(false);
  setStatus('Loading…');
  try {
    const [sensorResults] = await Promise.all([
      Promise.all(servers.map(s =>
        fetch(`${CONFIG.WORKER_URL}/calibrations?server=${s}`, {
          headers: siteApiHeaders()
        }).then(r => r.json())
      )),
      loadExceptions(),
      loadServerMeta({ syncServers }),
    ]);
    if (!servers.length) {
      clearDashboardHeader();
      allSensors = [];
      allExceptions = [];
      renderMetrics();
      showEmpty(true);
      return;
    }
    // Job info needs server metadata in order to determine the customer.
    await loadJobInfo();
    allSensors = filterDashboardSensors(sensorResults.flat());
    allExceptions = filterDashboardExceptions(allExceptions, getCalibrationSensors());
    renderServerTags();

    lastUpdated = Date.now();
    //setStatus(`${allSensors.length} total sensors — updated ${new Date().toLocaleTimeString()}`);
    setStatus(getCalibrationSensors().length, new Date().toLocaleTimeString());
    updateStatusColor(); // reset to normal immediately after a fresh load

    populateFilters();
    renderMetrics();
    renderTable();
    updateLatestCalibration();
    if (activeServerOverview) renderServerOverview(activeServerOverview);
  } catch (e) {
    setStatus('Error loading data');
    console.error(e);
  }
}

function clearDashboardHeader() {
  currentCustomer = null;
  jobInfo = {};
  jobInfoLoaded = false;
  lastUpdated = null;
  updateStatusColor();
  previousStatusTime = null;
  previousLatestCalibration = null;
  document.getElementById('customer-display').textContent = '';
  document.getElementById('status-msg').textContent = '';
  document.getElementById('latest-cal-msg').textContent = '';
}

async function loadExceptions() {
  try {
    const results = await Promise.all(
      servers.map(s =>
        fetch(`${CONFIG.WORKER_URL}/exceptions?server=${s}`, {
          headers: siteApiHeaders()
        }).then(r => r.json())
      )
    );
    allExceptions = results.flat();
  } catch (e) {
    console.error('Failed to load exceptions', e);
  }
}

function showEmpty(b) {
  document.getElementById('empty-state').style.display  = b ? 'block' : 'none';
  document.getElementById('main-panel').style.display   = b ? 'none'  : 'block';
  //document.getElementById('filter-bar').style.display   = b ? 'none'  : 'flex';
}


function updateLatestCalibration() {
  const el = document.getElementById('latest-cal-msg');
  if (!el) return;
  const calibrated = getCalibrationSensors().filter(s => s.calibrated_at);
  if (!calibrated.length) { el.textContent = ''; el.removeAttribute('title'); previousLatestCalibration = null; return; }
  const latest = calibrated.reduce((a, b) =>
    a.calibrated_at > b.calibrated_at ? a : b
  );
  el.textContent = ` Last Calibration: ${latest.sensor_name || '#' + latest.sensor_id} (${fmtDate(latest.calibrated_at)})`;
  el.title = el.textContent.trim();
  const selection = JSON.stringify([...servers].map(String).sort());
  const value = JSON.stringify([latest.server, latest.sensor_id, latest.calibrated_at]);
  if (!historicalRunId && previousLatestCalibration?.selection === selection && previousLatestCalibration.value !== value) {
    animateDashboardUpdate(el);
  }
  previousLatestCalibration = { selection, value };
}

let hasCelebratedCompletion = false;

let dashboardAnnouncementMessages = [];
let dashboardAnnouncementIndex = -1;
let dashboardAnnouncementTimer = null;
let dashboardAnnouncementTransitionTimer = null;
let dashboardAnnouncementDeadline = 0;
let dashboardAnnouncementRemaining = 0;
let currentDashboardAnnouncement = null;
const dismissedDashboardMessageIds = new Set();
let previousDashboardMilestoneSnapshot = null;
const announcedDashboardMilestones = new Set();
const dashboardEasterEggStorageKey = 'cal_dashboard_easter_egg';
let dashboardEasterEggState = null;

function getDashboardLocalDate(now = new Date()) {
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return date;
}

function isDashboardMessageActive(message, now = new Date()) {
  const date = getDashboardLocalDate(now);
  const monthDay = date.slice(5);
  return (!message.startsOn || message.startsOn <= date) &&
    (!message.endsOn || message.endsOn >= date) &&
    (!message.annualDate || message.annualDate === monthDay);
}

function clearDashboardAnnouncementTimer() {
  if (dashboardAnnouncementTimer !== null) clearTimeout(dashboardAnnouncementTimer);
  dashboardAnnouncementTimer = null;
}

function hideDashboardAnnouncement() {
  clearDashboardAnnouncementTimer();
  currentDashboardAnnouncement = null;
  const banner = document.getElementById('dashboard-announcement');
  if (!banner || banner.hidden) return;
  if (dashboardAnnouncementTransitionTimer !== null) {
    clearTimeout(dashboardAnnouncementTransitionTimer);
    dashboardAnnouncementTransitionTimer = null;
  }
  if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    banner.classList.add('is-changing');
    dashboardAnnouncementTransitionTimer = setTimeout(() => {
      dashboardAnnouncementTransitionTimer = null;
      banner.hidden = true;
      banner.classList.remove('is-changing');
    }, 600);
    return;
  }
  banner.hidden = true;
}

function scheduleDashboardAnnouncementAdvance(duration) {
  dashboardAnnouncementRemaining = duration;
  dashboardAnnouncementDeadline = Date.now() + duration;
  if (document.visibilityState === 'hidden') return;
  clearDashboardAnnouncementTimer();
  dashboardAnnouncementTimer = setTimeout(() => {
    dashboardAnnouncementTimer = null;
    advanceDashboardAnnouncement();
  }, duration);
}

function showDashboardAnnouncement(message, priority = Boolean(message.priority)) {
  const banner = document.getElementById('dashboard-announcement');
  const text = document.getElementById('dashboard-announcement-text');
  if (!banner || !text) return;

  clearDashboardAnnouncementTimer();
  if (dashboardAnnouncementTransitionTimer !== null) {
    clearTimeout(dashboardAnnouncementTransitionTimer);
    dashboardAnnouncementTransitionTimer = null;
  }
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const shouldFade = !reducedMotion && !banner.hidden && text.textContent !== message.text;
  const renderMessage = () => {
    currentDashboardAnnouncement = message;
    banner.hidden = false;
    banner.classList.toggle('dashboard-announcement--priority', priority);
    text.textContent = message.text;
    text.title = message.text;
    if (message.isEasterEgg && dashboardEasterEggState) {
      dashboardEasterEggState.shown = true;
      localStorage.setItem(dashboardEasterEggStorageKey, JSON.stringify(dashboardEasterEggState));
      dismissedDashboardMessageIds.add(message.id);
    }
    const duration = priority
      ? CONFIG.DASHBOARD_PRIORITY_MESSAGE_INTERVAL_MS
      : CONFIG.DASHBOARD_MESSAGE_INTERVAL_MS;
    scheduleDashboardAnnouncementAdvance(duration);
  };

  if (shouldFade) {
    banner.classList.add('is-changing');
    dashboardAnnouncementTransitionTimer = setTimeout(() => {
      dashboardAnnouncementTransitionTimer = null;
      renderMessage();
      requestAnimationFrame(() => banner.classList.remove('is-changing'));
    }, 600);
  } else {
    const shouldFadeIn = !reducedMotion && banner.hidden;
    banner.classList.toggle('is-changing', shouldFadeIn);
    renderMessage();
    if (shouldFadeIn) requestAnimationFrame(() => banner.classList.remove('is-changing'));
  }
}

function advanceDashboardAnnouncement() {
  if (!dashboardAnnouncementMessages.length) {
    hideDashboardAnnouncement();
    return;
  }
  for (let offset = 1; offset <= dashboardAnnouncementMessages.length; offset++) {
    const index = (dashboardAnnouncementIndex + offset) % dashboardAnnouncementMessages.length;
    const message = dashboardAnnouncementMessages[index];
    if (dismissedDashboardMessageIds.has(message.id)) continue;
    dashboardAnnouncementIndex = index;
    showDashboardAnnouncement(message);
    return;
  }
  hideDashboardAnnouncement();
}

function initializeDashboardAnnouncements() {
  dashboardAnnouncementMessages = (CONFIG.DASHBOARD_MESSAGES || [])
    .filter(message => message.id && message.text && isDashboardMessageActive(message));
  const today = getDashboardLocalDate();
  const savedEasterEggState = JSON.parse(localStorage.getItem(dashboardEasterEggStorageKey) || 'null');
  if (savedEasterEggState?.date === today) {
    dashboardEasterEggState = savedEasterEggState;
  } else {
    const chance = Math.min(1, Math.max(0, Number(CONFIG.DASHBOARD_EASTER_EGG_DAILY_CHANCE) || 0));
    const availableEasterEggs = (CONFIG.DASHBOARD_EASTER_EGGS || [])
      .filter(message => message.id && message.text && isDashboardMessageActive(message));
    const selectedEasterEgg = availableEasterEggs.length && Math.random() < chance
      ? availableEasterEggs[Math.floor(Math.random() * availableEasterEggs.length)]
      : null;
    dashboardEasterEggState = {
      date: today,
      id: selectedEasterEgg?.id || null,
      shown: false,
    };
    localStorage.setItem(dashboardEasterEggStorageKey, JSON.stringify(dashboardEasterEggState));
  }
  if (dashboardEasterEggState.id && !dashboardEasterEggState.shown) {
    const selectedEasterEgg = (CONFIG.DASHBOARD_EASTER_EGGS || [])
      .find(message => message.id === dashboardEasterEggState.id &&
        message.text && isDashboardMessageActive(message));
    if (selectedEasterEgg) {
      const message = { ...selectedEasterEgg, id: `easter-egg-${selectedEasterEgg.id}`, isEasterEgg: true };
      const position = Math.floor(Math.random() * (dashboardAnnouncementMessages.length + 1));
      dashboardAnnouncementMessages.splice(position, 0, message);
    }
  }
  if (dashboardAnnouncementMessages.length) {
    const firstIndex = Math.floor(Math.random() * dashboardAnnouncementMessages.length);
    dashboardAnnouncementIndex = (firstIndex - 1 + dashboardAnnouncementMessages.length) %
      dashboardAnnouncementMessages.length;
  }
  document.getElementById('dashboard-announcement-dismiss')?.addEventListener('click', () => {
    if (currentDashboardAnnouncement?.id) {
      dismissedDashboardMessageIds.add(currentDashboardAnnouncement.id);
    }
    advanceDashboardAnnouncement();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (dashboardAnnouncementTimer !== null) {
        dashboardAnnouncementRemaining = Math.max(0, dashboardAnnouncementDeadline - Date.now());
        clearDashboardAnnouncementTimer();
      }
    } else if (currentDashboardAnnouncement && dashboardAnnouncementTimer === null) {
      scheduleDashboardAnnouncementAdvance(dashboardAnnouncementRemaining);
    }
  });
  advanceDashboardAnnouncement();
}

function evaluateDashboardMilestones(progress) {
  if (!progress.total) return;
  const currentSnapshot = {
    percent: getProgressPercent(progress),
    calibrated: progress.calibrated,
    completedServers: new Map(),
  };

  servers.forEach(server => {
    const enabled = serverOverviewRows(server).filter(sensor => !isSensorDisabled(sensor));
    const serverProgress = getProgressBreakdown(enabled);
    currentSnapshot.completedServers.set(
      String(server),
      serverProgress.total > 0 && serverProgress.remaining === 0
    );
  });

  if (!previousDashboardMilestoneSnapshot) {
    previousDashboardMilestoneSnapshot = currentSnapshot;
    return;
  }

  const reached = [];
  (CONFIG.DASHBOARD_PROGRESS_MILESTONES || []).forEach(milestone => {
    if (milestone.type === 'percent' &&
        previousDashboardMilestoneSnapshot.percent < milestone.value &&
        currentSnapshot.percent >= milestone.value &&
        !announcedDashboardMilestones.has(milestone.id)) {
      reached.push({ ...milestone });
      announcedDashboardMilestones.add(milestone.id);
    } else if (milestone.type === 'calibrated-count' &&
        previousDashboardMilestoneSnapshot.calibrated < milestone.value &&
        currentSnapshot.calibrated >= milestone.value &&
        !announcedDashboardMilestones.has(milestone.id)) {
      reached.push({ ...milestone });
      announcedDashboardMilestones.add(milestone.id);
    } else if (milestone.type === 'server-complete') {
      currentSnapshot.completedServers.forEach((complete, server) => {
        const key = `${milestone.id}:${server}`;
        if (complete &&
            previousDashboardMilestoneSnapshot.completedServers.get(server) === false &&
            !announcedDashboardMilestones.has(key)) {
          reached.push({
            ...milestone,
            id: key,
            text: milestone.text.replaceAll('{server}', server),
          });
          announcedDashboardMilestones.add(key);
        }
      });
    }
  });
  previousDashboardMilestoneSnapshot = currentSnapshot;

  const milestone = reached.find(item => item.type === 'percent' && item.value === 100)
    || reached.find(item => item.type === 'server-complete')
    || reached.find(item => item.type === 'calibrated-count')
    || reached.filter(item => item.type === 'percent').sort((a, b) => b.value - a.value)[0];
  if (!milestone) return;

  const accompanyingMessages = reached
    .filter(item => item !== milestone && ['server-complete', 'calibrated-count'].includes(item.type))
    .map(item => item.text);
  const announcement = {
    ...milestone,
    text: [milestone.text, ...accompanyingMessages].join(' '),
    priority: true,
  };
  showDashboardAnnouncement(announcement, true);
  if (reached.some(item => item.celebrate) &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    fireConfettiFromElement('#dashboard-announcement', 50);
  }
}


/* ─── Metrics ───────────────────────────────────────────── */
function renderMetrics() {
  const calibrationSensors = getCalibrationSensors();
  const sensors = calibrationSensors.filter(s =>
    !isSensorDisabled(s) && !isExcepted(s)
  );
  const enabledSensors = calibrationSensors.filter(s => !isSensorDisabled(s));
  const progressSensors = calibrationSensors.filter(s =>
    !isSensorDisabled(s)
  );
  const progress = getProgressBreakdown(progressSensors);
  const total = enabledSensors.length;
  const enabledCalibrated = sensors.filter(isCalibrated);
  const disabledCalibrated = getDisabledCalibratedSensors();
  const calibratedSensors = [...enabledCalibrated, ...disabledCalibrated];
  const cal   = calibratedSensors.length; // includes sensors calibrated in-window that are now disabled
  const left  = total - enabledCalibrated.length - enabledSensors.filter(isExcepted).length;
  const fail  = sensors.filter(isFailed).length;
  const pct   = getProgressPercent(progress);
  const r = 26, circ = 2 * Math.PI * r;
  const track = 'var(--bg-progress-remaining)';
  let arcOffset = 0;
  const progressArcs = [
    { count: progress.calibrated, color: 'var(--accent-green)', label: 'Calibrated' },
    { count: progress.exceptions, color: 'var(--accent-orange)', label: 'Exceptions' },
    { count: progress.failures, color: 'var(--accent-red)', label: 'Failures' },
  ].filter(segment => segment.count > 0).map(segment => {
    const length = (segment.count / progress.total) * circ;
    const arc = `<circle cx="32" cy="32" r="${r}" fill="none" stroke="${segment.color}" stroke-width="7"
      stroke-dasharray="${length.toFixed(1)} ${circ.toFixed(1)}"
      stroke-dashoffset="-${arcOffset.toFixed(1)}" stroke-linecap="butt" transform="rotate(-90 32 32)">
      <title>${segment.label}: ${segment.count}</title>
    </circle>`;
    arcOffset += length;
    return arc;
  }).join('');
  const calibrationTooltip = getDisabledCalibrationTooltip(disabledCalibrated.length);
  const calibrationTooltipAttr = calibrationTooltip ? ` title="${calibrationTooltip}"` : '';
  const excepted = calibrationSensors.filter(isExcepted).length;
  const check = getCheckSensorRows().length;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);

  const calToday = calibratedSensors.filter(s =>
    s.calibrated_at && new Date(s.calibrated_at) >= today
  ).length;

  const calYesterday = calibratedSensors.filter(s => {
    if (!s.calibrated_at) return false;
    const d = new Date(s.calibrated_at);
    return d >= yesterday && d < today;
  }).length;

  


  document.getElementById('metrics').innerHTML = `
    <div class="metric-card" data-tab="all" role="button" tabindex="0" aria-label="Open All Sensors tab">
      <div class="metric-label">Enabled Sensors</div>
      <div class="metric-value" title="Total enabled sensors across all added servers">${total}</div>
      <div class="metric-sub">${servers.length} server${servers.length !== 1 ? 's' : ''}</div>
    </div>
    <div class="metric-card" data-tab="calibrated" role="button" tabindex="0"${calibrationTooltipAttr} aria-label="Open Calibrated tab${calibrationTooltip ? `. ${calibrationTooltip}` : ''}">
  <div class="metric-label">Calibrated (${CONFIG.ROLLING_DAYS}d)</div>
  <div class="metric-value green">${cal}</div>
  <div style="margin-top:3px; padding-top:3px; display:flex; justify-content: center; gap:10px; font-size:13px; color:var(--text-secondary);">
    <span>Today: <span style="color:var(--accent-green); font-weight:500;">${calToday}</span></span>
    <span>Yesterday: <span style="color:var(--text-primary); font-weight:500;">${calYesterday}</span></span>
  </div>
</div>
    <div class="metric-card" data-tab="left" role="button" tabindex="0" aria-label="Open Sensors left tab">
      <div class="metric-label">Remaining</div>
      <div class="metric-value blue">${left}</div>
      <div class="metric-sub">not yet calibrated</div>
    </div>
    <div class="metric-card" data-tab="failures" role="button" tabindex="0" aria-label="Open Failures tab">
      <div class="metric-label">Failures</div>
      <div class="metric-value red">${fail}</div>
      <div class="metric-sub">offset exceeded</div>
    </div>
    <div class="metric-card" data-tab="check" role="button" tabindex="0" aria-label="Open In CHECK tab">
      <div class="metric-label">In CHECK</div>
      <div class="metric-value" style="color:var(--accent-check);">${check}</div>
      <div class="metric-sub">sensors with problems</div>
    </div>
    <div class="metric-card" data-tab="exceptions" role="button" tabindex="0" aria-label="Open Exceptions tab">
      <div class="metric-label">Exceptions</div>
      <div class="metric-value orange" style="color:var(--accent-orange);">${excepted}</div>
      <div class="metric-sub">this year</div>
    </div>
    <div id="donut-card" class="metric-card donut-card" data-tab="calibrated" role="button" tabindex="0" aria-label="Open Calibrated tab">
      <svg width="64" height="64" viewBox="0 0 64 64" role="img" aria-label="Progress ${pct}% complete">
        <circle cx="32" cy="32" r="${r}" fill="none" stroke="${track}" stroke-width="7"/>
        ${progressArcs}
        <text x="32" y="37" text-anchor="middle" font-size="12" font-weight="600"
          fill="var(--text-primary)">${pct}%</text>
      </svg>
      <div class="donut-legend">
        <div class="metric-label">Progress</div>
        <div class="donut-legend-item">
          <span class="donut-dot" style="background:var(--accent-green)"></span>Done(${progress.calibrated})
        </div>
        <div class="donut-legend-item">
          <span class="donut-dot" style="background:var(--accent-orange)"></span>Exceptions(${progress.exceptions})
        </div>
        <div class="donut-legend-item">
          <span class="donut-dot" style="background:var(--accent-red)"></span>Failures(${progress.failures})
        </div>
        <div class="donut-legend-item">
          <span class="donut-dot" style="background:${track}"></span>Left(${progress.remaining})
        </div>
      </div>
    </div>`;

    evaluateDashboardMilestones(progress);

    if (left === 0 && cal > 0) {
      if (!hasCelebratedCompletion) {
        hasCelebratedCompletion = true;
        fireConfettiFromElement('#donut-card');
      }
      const completionKey = JSON.stringify([currentCustomer, [...servers].sort()]);
      if (autoSavedCompletionKey !== completionKey && jobInfoCoversSelectedServers()) {
        autoSavedCompletionKey = completionKey;
        const latestCalibration = sensors
          .map(sensor => sensor.calibrated_at)
          .filter(Boolean)
          .sort()
          .at(-1);
        const lastCalibrated = String(latestCalibration || '').match(/^\d{4}-\d{2}-\d{2}/)?.[0] || null;
        saveJobInfo({ silent: true, lastCalibrated });
      }
    }
}

/* ─── Filters ───────────────────────────────────────────── */
function populateFilters() {
  const filterSensors = showSensoNodes() ? allSensors : getCalibrationSensors();
  const types = [...new Set(filterSensors.map(s => s.sensor_type).filter(Boolean))].sort();
  const tf = document.getElementById('type-filter');
  const curType = tf.value;
  tf.innerHTML = '<option value="">All Types</option>'
    + types.map(t => `<option value="${t}"${t === curType ? ' selected' : ''}>${t}</option>`).join('');

  const sf = document.getElementById('server-filter');
  const curSrv = sf.value;
  sf.innerHTML = '<option value="">All Servers</option>'
    + servers.map(s => `<option value="${s}"${s === curSrv ? ' selected' : ''}>${s}</option>`).join('');

}

function getSensorRowsForTab(tab) {
  let rows = tab === 'calibrated'
    ? getCalibrationSensors().filter(sensor => isCalibrated(sensor) && !isExcepted(sensor))
    : tab === 'all'
      ? (showSensoNodes() ? allSensors : getCalibrationSensors())
      : tab === 'left' && showSensoNodes()
        ? [...getActiveSensors(), ...allSensors.filter(isSensoNode)]
        : getActiveSensors();

  if (tab === 'left') rows = rows.filter(sensor => isSensoNode(sensor) || !isCalibrated(sensor));
  else if (tab === 'calibrated') rows = rows.filter(isCalibrated);
  else if (tab === 'failures') rows = rows.filter(isFailed);

  return rows;
}

function updateTechFilterOptions() {
  const techFilter = document.getElementById('tech-filter');
  const curTech = techFilter.value.trim().toLowerCase();
  const matchingRows = getCalibrationSensors(
    applyFilters(getSensorRowsForTab(currentTab), { includeTech: false })
  );
  const techCounts = new Map();
  getCalibrationSensors().forEach(sensor => {
    const technician = displayCalibratedBy(sensor.calibrated_by).trim();
    if (!technician) return;
    const key = technician.toLowerCase();
    if (!techCounts.has(key)) techCounts.set(key, { name: technician, count: 0 });
  });
  matchingRows.forEach(sensor => {
    const technician = displayCalibratedBy(sensor.calibrated_by).trim();
    if (!technician) return;
    const key = technician.toLowerCase();
    const entry = techCounts.get(key) || { name: technician, count: 0 };
    entry.count++;
    techCounts.set(key, entry);
  });
  const technicians = [...techCounts.values()].sort((a, b) =>
    b.count - a.count || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  );
  techFilter.innerHTML = '<option value="">All Techs</option>'
    + technicians.map(({ name, count }) =>
      `<option value="${escapeHtml(name)}"${name.toLowerCase() === curTech.toLowerCase() ? ' selected' : ''}>${escapeHtml(name)} (${count})</option>`
    ).join('');
}

function updateExceptionAddedByOptions() {
  const filter = document.getElementById('exception-added-by-filter');
  const selected = filter.value.toLowerCase();
  const counts = new Map();
  getCurrentExceptionRows()
    .filter(exception => matchesExceptionFilters(exception, { includeAddedBy: false }))
    .forEach(exception => {
      const name = String(exception.added_by || '').trim();
      if (!name) return;
      const key = name.toLowerCase();
      const entry = counts.get(key) || { name, count: 0 };
      entry.count++;
      counts.set(key, entry);
    });
  const options = [...counts.values()].sort((a, b) =>
    b.count - a.count || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  );
  filter.innerHTML = '<option value="">All Added By</option>'
    + options.map(({ name, count }) =>
      `<option value="${escapeHtml(name)}"${name.toLowerCase() === selected ? ' selected' : ''}>${escapeHtml(name)} (${count})</option>`
    ).join('');
}

function updateCheckQualityOptions() {
  const filter = document.getElementById('check-quality-filter');
  const selected = filter.value.toLowerCase();
  const counts = new Map();
  getCheckSensorRows()
    .filter(sensor => matchesCheckFilters(sensor, { includeQuality: false }))
    .forEach(sensor => {
      const quality = String(sensor.quality || '').trim();
      if (!quality) return;
      const key = quality.toLowerCase();
      const entry = counts.get(key) || { quality, count: 0 };
      entry.count++;
      counts.set(key, entry);
    });
  const options = [...counts.values()].sort((a, b) =>
    b.count - a.count || a.quality.localeCompare(b.quality, undefined, { sensitivity: 'base' })
  );
  filter.innerHTML = '<option value="">All Quality</option>'
    + options.map(({ quality, count }) =>
      `<option value="${escapeHtml(quality)}"${quality.toLowerCase() === selected ? ' selected' : ''}>${escapeHtml(quality)} (${count})</option>`
    ).join('');
}

function updatePanelFilterOptions() {
  if (['left', 'calibrated', 'failures', 'all'].includes(currentTab)) {
    updateTechFilterOptions();
  } else if (currentTab === 'exceptions') {
    updateExceptionAddedByOptions();
  } else if (currentTab === 'check') {
    updateCheckQualityOptions();
  }
}

function getCurrentExceptionRows() {
  const prevYear = allExceptions.filter(e =>
    e.year === CURRENT_YEAR - 1 && !isSensoNode(findSensor(e.sensor_id, e.server))
  );
  const prevIds = new Set(prevYear.map(e => `${e.sensor_id}|${e.server}`));
  return allExceptions.filter(e =>
    e.year === CURRENT_YEAR && !isSensoNode(findSensor(e.sensor_id, e.server))
  ).map(exception => {
    const sensor = findSensor(exception.sensor_id, exception.server);
    return {
      ...exception,
      cp_address: sensor?.cp_address || exception.cp_address || '',
      _sensor_type: sensor?.sensor_type || '',
      _disabled: isSensorDisabled(sensor),
      _failed: sensor ? isFailed(sensor) : false,
      _calibrated: sensor ? isCalibrated(sensor) : false,
      _repeat: prevIds.has(`${exception.sensor_id}|${exception.server}`),
    };
  });
}

function matchesExceptionFilters(exception, { includeAddedBy = true } = {}) {
  const selectedServer = document.getElementById('server-filter').value;
  const selectedType = document.getElementById('type-filter').value;
  const selectedAddedBy = document.getElementById('exception-added-by-filter').value.trim().toLowerCase();
  const sensor = findSensor(exception.sensor_id, exception.server);
  return (!selectedServer || String(exception.server) === selectedServer)
    && (!selectedType || sensor?.sensor_type === selectedType)
    && (!includeAddedBy || !selectedAddedBy || String(exception.added_by || '').trim().toLowerCase() === selectedAddedBy)
    && exceptionMatchesPanelSearch(exception);
}

function getCheckSensorRows() {
  return getCalibrationSensors().filter(sensor =>
    !isSensorDisabled(sensor) &&
    sensor.quality &&
    sensor.quality.toUpperCase() !== 'GOOD'
  );
}

function matchesCheckFilters(sensor, { includeQuality = true } = {}) {
  const selectedServer = document.getElementById('server-filter').value;
  const selectedType = document.getElementById('type-filter').value;
  const selectedQuality = document.getElementById('check-quality-filter').value.trim().toLowerCase();
  return (!selectedServer || String(sensor.server) === selectedServer)
    && (!selectedType || sensor.sensor_type === selectedType)
    && (!includeQuality || !selectedQuality || String(sensor.quality || '').trim().toLowerCase() === selectedQuality)
    && matchesPanelSearch([
      sensor.sensor_id, sensor.cp_address, sensor.sensor_name, sensor.zone, sensor.server,
      sensor.sensor_type, sensor.serial_number, sensor.access_point, sensor.quality,
    ]);
}

function applyFilters(rows, { includeTech = true } = {}) {
  const tf = document.getElementById('type-filter').value;
  const sf = document.getElementById('server-filter').value;
  const tech = document.getElementById('tech-filter').value.trim().toLowerCase();
  const q  = getPanelSearchQuery();
  const showDisabled = document.getElementById('show-disabled').checked;

  return rows.filter(s =>
    (!isSensoNode(s) || (['left', 'all'].includes(currentTab) && showSensoNodes())) &&
    (showDisabled || !isSensorDisabled(s)) &&
    (!tf || s.sensor_type === tf) &&
    (!sf || s.server === sf) &&
    (!includeTech || !tech || displayCalibratedBy(s.calibrated_by).trim().toLowerCase() === tech) &&
    (!q  || (s.sensor_name  || '').toLowerCase().includes(q)
          || (s.zone         || '').toLowerCase().includes(q)
          || (s.cp_address   || '').toLowerCase().includes(q)
          || (s.access_point || '').toLowerCase().includes(q)
          || String(s.sensor_id).includes(q))
  );
}

function getPanelSearchQuery() {
  return document.getElementById('search-input').value.trim().toLowerCase();
}

function matchesPanelSearch(values) {
  const query = getPanelSearchQuery();
  return !query || values.some(value => String(value ?? '').toLowerCase().includes(query));
}

function clearPanelSearch() {
  const search = document.getElementById('search-input');
  search.value = '';
  renderTable();
  if (document.getElementById('panel-search-wrap').style.display !== 'none') {
    search.focus();
  }
}

function applySort(rows) { //sort for main tables
  if (!sortCol) return rows;
  return [...rows].sort((a, b) => {
    let av = sortCol === 'status' && isSensorDisabled(a) ? 'DISABLED' : a[sortCol] ?? '';
    let bv = sortCol === 'status' && isSensorDisabled(b) ? 'DISABLED' : b[sortCol] ?? '';
    const an = parseFloat(av), bn = parseFloat(bv);
    if (!isNaN(an) && !isNaN(bn)) { av = an; bv = bn; }
    if (av < bv) return -sortDir;
    if (av > bv) return  sortDir;
    return 0;
  });
}

function buildSearchableSensorDetails(rows, detailKey, scope, emptyMessage) {
  const searchKey = escapeHtml(JSON.stringify([detailKey, ...scope]));
  return `
    <div class="sensor-detail-search-bar">
      <input type="search" data-sensor-detail-search="${searchKey}" placeholder="Search this sensor list…" aria-label="Search this sensor list">
      <span class="sensor-detail-search-count muted" role="status"></span>
    </div>
    <div class="zone-details-table-wrap">
      ${rows.length ? buildSensorTable(rows, detailKey) : `<div class="server-overview-empty">${escapeHtml(emptyMessage)}</div>`}
      <div class="server-overview-empty" data-sensor-detail-no-matches hidden>No sensors match your search.</div>
    </div>`;
}

function filterSensorDetailRows(input) {
  const detail = input.dataset.sensorDetailTarget
    ? document.getElementById(input.dataset.sensorDetailTarget)
    : input.closest('.zone-details-content');
  const query = input.value.trim().toLowerCase();
  const rows = detail.querySelectorAll('.sensor-detail-table tbody tr');
  let visibleCount = 0;
  rows.forEach(row => {
    const matches = !query || Array.from(row.cells).some(cell => cell.textContent.toLowerCase().includes(query));
    row.hidden = !matches;
    if (matches) visibleCount++;
  });
  input.classList.toggle('search-active', Boolean(query));
  input.parentElement.querySelector('.sensor-detail-search-count').textContent = query && rows.length
    ? `${visibleCount.toLocaleString()} of ${rows.length.toLocaleString()} sensors` : '';
  detail.querySelector('[data-sensor-detail-no-matches]').hidden = !query || !rows.length || visibleCount > 0;
}

function buildZoneDetailsContent(zone, sensors, detailKey = 'zone', server = null) {
  const matching = sensors.filter(sensor =>
    String(sensor.zone || `No zone`).trim() === String(zone) &&
    (server === null || String(sensor.server ?? '') === String(server))
  );
  const serverLabel = server === null ? '' : ` on SID ${server || '—'}`;
  return `
    <div class="zone-details-content">
      <div class="zone-details-heading">
        <h3>Sensors in zone ${escapeHtml(zone)}${escapeHtml(serverLabel)}</h3>
        <button type="button" class="zone-details-close" data-zone-detail-close aria-label="Close zone details">&times;</button>
      </div>
      ${buildSearchableSensorDetails(matching, detailKey, [server, zone], 'No sensors found in this zone.')}
    </div>`;
}

function buildApDetailsContent(accessPoint, sensors, server = null) {
  const matching = sensors.filter(sensor =>
    String(sensor.access_point || 'No access point').trim() === String(accessPoint) &&
    (server === null || String(sensor.server ?? '') === String(server))
  );
  const serverLabel = server === null ? '' : ` on SID ${server || '—'}`;
  const closeButton = server === null
    ? '<button type="button" class="zone-details-close" data-ap-detail-close aria-label="Close AP details">&times;</button>'
    : '<button type="button" class="zone-details-close" data-server-ap-detail-close aria-label="Close AP details">&times;</button>';
  return `
    <div class="zone-details-content ap-details-content">
      <div class="zone-details-heading">
        <h3>Sensors on AP ${renderApLabel(accessPoint, server, sensors)}${escapeHtml(serverLabel)}</h3>
        ${closeButton}
      </div>
      ${buildSearchableSensorDetails(matching, 'ap', [server, accessPoint], 'No sensors found on this AP.')}
    </div>`;
}

function openZoneDetails(zone, server = null) {
  const modal = document.getElementById('zone-detail-modal');
  const body = document.getElementById('zone-detail-body');
  const title = document.getElementById('zone-detail-title');
  if (!modal || !body || !title) return;
  document.getElementById('zone-detail-kind').textContent = 'Zones';
  activeZoneDetails = String(zone);
  activeZoneServer = server === null ? null : String(server);
  title.textContent = `Zone ${activeZoneDetails}${activeZoneServer === null ? '' : ` (SID ${activeZoneServer || '—'})`}`;
  updateBreakdownToggle('zone-hide-calibrated');
  setTableContent(body, buildZoneDetailsContent(activeZoneDetails, getBreakdownSensors(), 'zone', activeZoneServer), { preserveSearch: false });
  modal.hidden = false;
  document.body.classList.add('server-overview-open');
  document.getElementById('zone-detail-close')?.focus();
}

function closeZoneDetails({ restoreFocus = true } = {}) {
  const modal = document.getElementById('zone-detail-modal');
  if (!modal || modal.hidden) return;
  modal.hidden = true;
  activeZoneDetails = null;
  activeZoneServer = null;
  activeApDetails = null;
  activeApServer = null;
  const mapDetails = activeMapSensorDetails;
  activeMapSensorDetails = null;
  modal.classList.remove('map-sensor-details-open');
  document.getElementById('zone-hide-calibrated').disabled = false;
  document.body.classList.remove('server-overview-open');
  if (restoreFocus && mapDetails?.trigger?.isConnected) mapDetails.trigger.focus({ preventScroll: true });
}

function openApDetails(accessPoint, server = null) {
  const modal = document.getElementById('zone-detail-modal');
  const body = document.getElementById('zone-detail-body');
  const title = document.getElementById('zone-detail-title');
  if (!modal || !body || !title) return;
  document.getElementById('zone-detail-kind').textContent = 'Access points';
  activeApDetails = String(accessPoint);
  activeApServer = server === null ? null : String(server);
  activeZoneDetails = null;
  activeZoneServer = null;
  title.textContent = `AP ${activeApDetails}${activeApServer === null ? '' : ` (SID ${activeApServer || '—'})`}`;
  updateBreakdownToggle('zone-hide-calibrated');
  setTableContent(body, buildApDetailsContent(activeApDetails, getBreakdownSensors(), activeApServer), { preserveSearch: false });
  modal.hidden = false;
  document.body.classList.add('server-overview-open');
  document.getElementById('zone-detail-close')?.focus();
}

async function fetchMapApSensors(rows, signal) {
  const response = await fetch(`${CONFIG.WORKER_URL}/map/ap-sensors`, {
    method: 'POST',
    headers: siteApiHeaders({ 'Content-Type': 'application/json' }),
    signal,
    body: JSON.stringify({ aps: rows.map(({ server, access_point }) => ({
      server: String(server), access_point: String(access_point),
    })) }),
  });
  if (!response.ok) throw new Error(`Could not load sensors (${response.status}).`);
  const sensors = await response.json();
  if (!Array.isArray(sensors)) throw new Error('Invalid sensor response.');
  return sensors;
}

async function openMapSensorDetails(rows, trigger, isLocation) {
  if (historicalRunId || !rows.length) return;
  const modal = document.getElementById('zone-detail-modal');
  const body = document.getElementById('zone-detail-body');
  const first = rows[0];
  const expectedCount = rows.reduce((total, row) => total + (Number(row.sensor_count) || 0), 0);
  const label = isLocation ? 'Sensors at this location' : `AP ${first.access_point} (SID ${first.server})`;
  const state = { trigger, expectedCount, sensors: null, hideCalibrated: false };
  activeMapSensorDetails = state;
  document.getElementById('zone-detail-kind').textContent = 'Calibration map';
  document.getElementById('zone-detail-title').textContent = label;
  modal.classList.add('map-sensor-details-open');
  modal.hidden = false;
  document.body.classList.add('server-overview-open');
  document.getElementById('zone-hide-calibrated').disabled = true;
  updateBreakdownToggle('zone-hide-calibrated');
  replaceTableMarkup(body, '<div class="server-overview-empty" role="status">Loading sensors…</div>', false);
  document.getElementById('zone-detail-close').focus();
  try {
    const sensors = await fetchMapApSensors(rows);
    if (activeMapSensorDetails !== state) return;
    state.sensors = sensors;
    document.getElementById('zone-hide-calibrated').disabled = !sensors.length;
    renderMapSensorDetails();
  } catch (error) {
    if (activeMapSensorDetails !== state) return;
    body.innerHTML = '<div class="server-overview-empty" role="alert">Could not load sensors. Close this view and select the count to retry.</div>';
    console.error(error);
  }
}

function renderMapSensorDetails() {
  const state = activeMapSensorDetails;
  if (!state?.sensors) return;
  const { sensors, expectedCount } = state;
  const visible = state.hideCalibrated ? sensors.filter(sensor => !isCompletedSensor(sensor)) : sensors;
  const countLabel = visible.length === sensors.length
    ? `${sensors.length.toLocaleString()} sensors`
    : `${visible.length.toLocaleString()} of ${sensors.length.toLocaleString()} sensors shown`;
  const mapCount = expectedCount === sensors.length ? '' : ` · ${expectedCount.toLocaleString()} on the map`;
  updateBreakdownToggle('zone-hide-calibrated');
  setTableContent(document.getElementById('zone-detail-body'), `
    <div class="zone-details-content ap-details-content">
      <div class="zone-details-heading"><h3>${countLabel}${mapCount}</h3></div>
      ${buildSearchableSensorDetails(visible, 'map-sensors', [], 'No matching sensors to display.')}
    </div>`);
}

function buildTypeDetailsContent(type, sensors, detailKey = 'type', server = null) {
  const matching = sensors.filter(sensor => String(sensor.sensor_type || `No type`).trim() === String(type));
  return `
    <div class="zone-details-content type-details-content">
      <div class="zone-details-heading">
        <h3>Sensors of type ${escapeHtml(type)}</h3>
        <button type="button" class="zone-details-close" data-type-detail-close aria-label="Close type details">&times;</button>
      </div>
      ${buildSearchableSensorDetails(matching, detailKey, [server, type], 'No sensors found of this type.')}
    </div>`;
}

function openTypeDetails(type) {
  const modal = document.getElementById('type-detail-modal');
  const body = document.getElementById('type-detail-body');
  const title = document.getElementById('type-detail-title');
  if (!modal || !body || !title) return;
  activeTypeDetails = String(type);
  title.textContent = `Type ${activeTypeDetails}`;
  updateBreakdownToggle('type-hide-calibrated');
  setTableContent(body, buildTypeDetailsContent(activeTypeDetails, getBreakdownSensors(), 'type'), { preserveSearch: false });
  modal.hidden = false;
  document.body.classList.add('server-overview-open');
  document.getElementById('type-detail-close')?.focus();
}

function closeTypeDetails() {
  const modal = document.getElementById('type-detail-modal');
  if (!modal || modal.hidden) return;
  modal.hidden = true;
  activeTypeDetails = null;
  document.body.classList.remove('server-overview-open');
}

function refreshDetailViews() {
  updateBreakdownToggle('zone-hide-calibrated');
  updateBreakdownToggle('type-hide-calibrated');
  updateBreakdownToggle('server-hide-calibrated');
  if (activeZoneDetails && !document.getElementById('zone-detail-modal')?.hidden) {
    setTableContent(document.getElementById('zone-detail-body'), buildZoneDetailsContent(activeZoneDetails, getBreakdownSensors(), 'zone', activeZoneServer));
  }
  if (activeApDetails && !document.getElementById('zone-detail-modal')?.hidden) {
    setTableContent(document.getElementById('zone-detail-body'), buildApDetailsContent(activeApDetails, getBreakdownSensors(), activeApServer));
  }
  if (activeTypeDetails && !document.getElementById('type-detail-modal')?.hidden) {
    setTableContent(document.getElementById('type-detail-body'), buildTypeDetailsContent(activeTypeDetails, getBreakdownSensors(), 'type'));
  }
  if (activeServerOverview) renderServerOverview(activeServerOverview);
}
//sort for the other tables
function sortZone(col)  { toggleSummarySort(zoneSort,  col); }
function sortType(col)  { toggleSummarySort(typeSort,  col); }
function sortCheck(col) { toggleSummarySort(checkSort, col); }
function sortExc(col)   { toggleSummarySort(excSort,   col); }

/* ─── Tab switching ─────────────────────────────────────── */
function switchTab(tab) {
  if (tab === 'jobinfo' && currentTab !== 'jobinfo') tableResizeStates.clear();
  currentTab = tab;
  sortCol = null;
  sortDir = 1;
  document.querySelectorAll('.tab-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.tab === tab));
  if(tab === 'jobinfo') {
    loadData(); //refresh job info when switching to that tab
  }
  renderTable();
}

function sortBy(col) {
  if (sortCol === col) sortDir *= -1;
  else { sortCol = col; sortDir = 1; }
  renderTable();
}

//shared sort toggler for summary tables ====================
function toggleSummarySort(state, col) {
  if (state.col === col) state.dir *= -1;
  else { state.col = col; state.dir = 1; }
  renderTable();
}

function applySummarySort(rows, state, key) {
  if (!state.col) return rows;
  return rows.filter(Boolean).sort((a, b) => {
    let av = a[state.col] ?? '', bv = b[state.col] ?? '';
    const an = parseFloat(av), bn = parseFloat(bv);
    if (!isNaN(an) && !isNaN(bn)) { av = an; bv = bn; }
    if (av < bv) return -state.dir;
    if (av > bv) return  state.dir;
    return 0;
  });
}

function thSort(label, col, state, toggleFn) {
  const cls = state.col === col ? (state.dir === 1 ? 'sort-asc' : 'sort-desc') : '';
  return `<th class="${cls}" onclick="${toggleFn}('${col}')" style="cursor:pointer;">
    ${label}<span class="rt-resizer" onmousedown="startResize(event,this)" onclick="event.stopPropagation()"></span>
  </th>`;
}
//==============================================================

const SERIAL_TYPE_PREFIXES = [
  { prefix: 'GTMC', type: 'TMC Guardian' },
  { prefix: 'TMC', type: 'TMC ARMS' },
  { prefix: 'GRE', type: 'Temp-RE' },
  { prefix: 'GRM', type: 'Temp-RM' },
  { prefix: 'GHU', type: 'Humidity' },
  { prefix: 'GTC', type: 'Temp-TC' },
  { prefix: 'GSC', type: 'Temp-SC' },
  { prefix: 'RE', type: 'Temp-RE' },
  { prefix: 'RM', type: 'Temp-RM' },
  { prefix: 'HU', type: 'Humidity' },
  { prefix: 'TC', type: 'Temp-TC' },
  { prefix: 'SC', type: 'Temp-SC' },
  { prefix: 'DP', type: 'DiffPress' },
  { prefix: 'GDP', type: 'DiffPress' },
];

const SERIAL_CHECKED_TYPES = [...new Set(SERIAL_TYPE_PREFIXES.map(({ type }) => type))];

const METER_RULES = [
  { keywords: ['HUMIDITY'], validValues: ['Vaisala'] },
  { keywords: ['CO2_A_20'], validValues: ['Vaisala CO2', 'ViaSensor'] },
  { keywords: ['DIFFPRESS'], validValues: ['Dwyer'] },
  { keywords: ['RE', 'RM', 'TMC', 'SC', 'TC'], validValues: ['Oakton', 'Fluke', 'Digisense'] },
];
const RECOGNIZED_METERS = [...new Set(METER_RULES.flatMap(rule => rule.validValues))]
  .sort((a, b) => b.length - a.length);
const VALID_CANNED_MESSAGES = new Set([
  'Proper functionality has been verified.',
  'Sensor failed calibration/verification, needs to be replaced.',
  'Replaced sensor.',
]);

function getSerialTypeCheck(sensor) {
  const sensorType = String(sensor.sensor_type || '').trim().toLowerCase();
  const expectedType = SERIAL_CHECKED_TYPES.find(type => type.toLowerCase() === sensorType);
  if (!expectedType) return { status: 'not-applicable' };

  const serial = String(sensor.serial_number || '').trim();
  const serialType = SERIAL_TYPE_PREFIXES.find(({ prefix }) => {
    const upperSerial = serial.toUpperCase();
    return upperSerial.startsWith(prefix) && !/[A-Z]/.test(upperSerial[prefix.length] || '');
  })?.type;

  if (!serialType) return { status: 'unknown' };
  return serialType === expectedType
    ? { status: 'match' }
    : { status: 'mismatch', serialType };
}

function getMeterTypeCheck(sensor) {
  const sensorType = String(sensor.sensor_type || '').toUpperCase();
  const rule = METER_RULES.find(({ keywords }) =>
    keywords.some(keyword => sensorType.includes(keyword))
  );
  if (!rule) return { status: 'not-applicable' };

  const certificate = String(sensor.cal_cert || '');
  const meter = RECOGNIZED_METERS.find(value =>
    certificate.toLowerCase().includes(value.toLowerCase())
  );
  if (!meter) return { status: 'unknown' };
  const meterMatchesType = rule.validValues.some(value => value.toLowerCase() === meter.toLowerCase());
  return {
    status: meterMatchesType ? 'match' : 'mismatch',
    meter,
    validValues: rule.validValues,
  };
}

function getSensorValidationIssues(sensor) {
  const issues = [];
  const serialCheck = getSerialTypeCheck(sensor);
  if (serialCheck.status === 'mismatch') {
    issues.push({
      key: 'serial-mismatch',
      severity: 'high',
      field: 'Serial',
      value: sensor.serial_number,
      message: `Serial indicates ${serialCheck.serialType}; listed sensor type is ${sensor.sensor_type}.`,
    });
  } else if (serialCheck.status === 'unknown') {
    issues.push({
      key: 'serial-unknown',
      severity: 'low',
      field: 'Serial',
      value: sensor.serial_number,
      message: 'Sensor type cannot be determined from this serial.',
    });
  }

  const meterCheck = getMeterTypeCheck(sensor);
  if (meterCheck.status === 'mismatch') {
    issues.push({
      key: 'meter-mismatch',
      severity: 'high',
      field: 'Certificate',
      value: sensor.cal_cert,
      message: `${meterCheck.meter} is not valid for ${sensor.sensor_type}. Use ${meterCheck.validValues.join(', ')}.`,
    });
  }

  const cannedMessage = String(sensor.canned_msg ?? '');
  if (cannedMessage && !VALID_CANNED_MESSAGES.has(cannedMessage)) {
    issues.push({
      key: 'canned-message',
      severity: 'high',
      field: 'Calibration message',
      value: cannedMessage,
      message: 'Calibration message does not exactly match an approved message.',
    });
  }
  return issues;
}

function getSensorErrorRows(sensors = getCalibrationSensors()) {
  return getCalibrationSensors(sensors).flatMap(sensor =>
    getSensorValidationIssues(sensor).map(issue => ({ sensor, issue }))
  );
}

function getActionableSensorErrorCount() {
  return getSensorErrorRows(getVisibleSensors())
    .filter(({ issue }) => issue.key !== 'serial-unknown').length;
}

function renderSerialNumber(sensor) {
  const serial = String(sensor.serial_number || '').trim();
  const check = getSerialTypeCheck(sensor);
  const underWarranty = isFailed(sensor) && isUnderWarranty(serial);
  const displayedSerial = serial || '—';

  if (check.status === 'mismatch') {
    return `<span class="serial-type-mismatch" title="Serial indicates ${escapeHtml(check.serialType)}; sensor type is ${escapeHtml(sensor.sensor_type)}">${escapeHtml(displayedSerial)}</span>`;
  }
  if (check.status === 'unknown') {
    return `<span class="serial-type-unknown${underWarranty ? ' warranty-serial' : ''}" title="Sensor type cannot be determined from this serial">${escapeHtml(displayedSerial)}</span>`;
  }
  if (underWarranty) {
    return `<span class="warranty-serial" title="Under warranty — sensor should be replaced at no charge">${escapeHtml(displayedSerial)}</span>`;
  }
  return `<span class="mono muted">${escapeHtml(displayedSerial)}</span>`;
}


function isUnderWarranty(serial) {
  if (!serial) return false;
  // Find 4-digit group after a dash: matches "1225" in "RM-1225-4234"
  const m = serial.match(/-(\d{2})(\d{2})-/);
  if (!m) return false;
  const month = parseInt(m[1], 10);
  const year  = 2000 + parseInt(m[2], 10);
  if (month < 1 || month > 12) return false;
  const manufactured = new Date(year, month - 1, 1);
  const cutoff = new Date();
  cutoff.setFullYear(cutoff.getFullYear() - 1); // 1 year warranty
  return manufactured >= cutoff;
}


/* ─── Sensor columns definition ─────────────────────────── */
const SENSOR_COLS = [
  { key: 'sensor_id',    label: 'ID',          defaultW: 42  },
  { key: 'cp_address',   label: 'CP Addr',      defaultW: 62  },
  { key: 'sensor_name',  label: 'Sensor name',  defaultW: 320 },
  { key: 'zone',         label: 'Zone',         defaultW: 210 },
  { key: 'server',       label: 'SID',          defaultW: 36  },
  { key: 'sensor_type',  label: 'Type',         defaultW: 79 },
  { key: 'serial_number',label: 'Serial',       defaultW: 110 },
  { key: 'access_point', label: 'Access point', defaultW: 180 },
  { key: 'quality',      label: 'Qual',         defaultW: 70  },
  { key: 'status',       label: 'Status',       defaultW: 66  },
  { key: 'old_offset',   label: 'Old',          defaultW: 40  },
  { key: 'new_offset',   label: 'New',          defaultW: 40  },
  { key: 'calibrated_at',label: 'Calibrated',   defaultW: 98 },
  { key: 'calibrated_by',label: 'By',           defaultW: 130 },
  { key: 'cal_cert',     label: 'Certificate',  defaultW: 215 },
  { key: 'canned_msg',   label: 'Cal. message', defaultW: 245 },
  { key: '_exception',   label: 'Exception',    defaultW: 90  },
];

function displayCalibratedBy(value) {
  return String(value ?? '').replace(/\s*[,-]\s*Isensix[\s\S]*$/i, '');
}

function sensorDetailSortValue(sensor, key) {
  if (key === '_exception') return isExcepted(sensor) ? 1 : 0;
  if (key === 'status' && isSensorDisabled(sensor)) return 'DISABLED';
  return sensor[key] ?? '';
}

function sortSensorDetailRows(rows, detailKey) {
  const sort = detailSorts[detailKey];
  if (!sort?.key) return [...rows];
  return [...rows].sort((a, b) => {
    let av = sensorDetailSortValue(a, sort.key);
    let bv = sensorDetailSortValue(b, sort.key);
    const an = parseFloat(av);
    const bn = parseFloat(bv);
    if (!Number.isNaN(an) && !Number.isNaN(bn)) {
      av = an;
      bv = bn;
    }
    if (av < bv) return -sort.dir;
    if (av > bv) return sort.dir;
    return 0;
  });
}

function sortDetailTable(detailKey, column) {
  const sort = detailSorts[detailKey];
  if (!sort) return;
  if (sort.key === column) sort.dir *= -1;
  else {
    sort.key = column;
    sort.dir = 1;
  }
  if (detailKey === 'map-sensors') {
    renderMapSensorDetails();
    return;
  }
  if (activeServerOverview && (
    detailKey === 'zone' ? activeServerZoneDetails
      : detailKey === 'type' ? activeServerTypeDetails
        : activeServerApDetails
  )) {
    renderServerOverview(activeServerOverview);
    return;
  }
  if (detailKey === 'zone' && activeZoneDetails) {
    setTableContent(document.getElementById('zone-detail-body'), buildZoneDetailsContent(activeZoneDetails, getBreakdownSensors(), 'zone', activeZoneServer));
  } else if (detailKey === 'type' && activeTypeDetails) {
    setTableContent(document.getElementById('type-detail-body'), buildTypeDetailsContent(activeTypeDetails, getBreakdownSensors(), 'type'));
  } else if (detailKey === 'ap' && activeApDetails) {
    setTableContent(document.getElementById('zone-detail-body'), buildApDetailsContent(activeApDetails, getBreakdownSensors(), activeApServer));
  }
}

function buildSensorTable(rows, detailKey = null) {
  const sort = detailKey ? detailSorts[detailKey] : null;
  const displayRows = detailKey ? sortSensorDetailRows(rows, detailKey) : rows;
  const defaultTableWidth = SENSOR_COLS.reduce((width, column) => width + column.defaultW, 0);
  const resizeKey = detailKey && detailKey !== 'map-sensors'
    ? `${detailKey}:${detailKey === 'zone' ? `${activeZoneDetails}:${activeZoneServer ?? ''}` : detailKey === 'ap' ? `${activeApDetails}:${activeApServer ?? ''}` : activeTypeDetails}`
    : detailKey || 'sensors';
  const thead = `<thead><tr>${SENSOR_COLS.map(c => `
    <th style="width:${c.defaultW}px;"
        class="${(sort ? sort.key === c.key : sortCol === c.key) ? ((sort ? sort.dir : sortDir) === 1 ? 'sort-asc' : 'sort-desc') : ''}"
        onclick="${detailKey ? `sortDetailTable('${detailKey}','${c.key}')` : `sortBy('${c.key}')`}">
      ${c.label}
      <span class="rt-resizer" onmousedown="startResize(event,this)" onclick="event.stopPropagation()"></span>
    </th>`).join('')}</tr></thead>`;

  const tbody = `<tbody>${displayRows.map(s => {
    const url = sensorUrl(s.sensor_id, s.server);
    const exceptionArgs = escapeHtml([String(s.sensor_id), String(s.server)].map(value => JSON.stringify(value)).join(','));
    const nameCell = url
      ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener" style="color:var(--text-primary);text-decoration:underline;border-bottom:0.5px solid var(--border);" title="Open Calibration for ${escapeHtml(s.sensor_name || '—')}">${escapeHtml(s.sensor_name || '—')}</a>`
      : (s.sensor_name ? escapeHtml(s.sensor_name) : '<span class="muted">—</span>');
    const excepted = isExcepted(s);
    const repeated = wasExceptedLastYear(s);
    const disabled = isSensorDisabled(s);
    const excBtn = disabled
      ? `<span class="qual exception-disabled-flag" style="cursor:default;">${excepted ? 'disabled exception' : 'disabled'}</span>`
      : excepted
      ? `<span class="qual qual-warn" style="cursor:default;">excepted</span>`
      : `<button onclick="openExceptionModal(${exceptionArgs})"
          style="font-size:11px;padding:3px 8px;">+ exception</button>`;
    const repeatBadge = !excepted && repeated
      ? `<span class="qual qual-warn" style="margin-left:4px;" title="Was an exception in ${CURRENT_YEAR-1}">repeat</span>`
      : '';
    const qualityError = isQualityError(s);
    const fail = isFailed(s);
    const done = isCalibrated(s) && !fail && !qualityError;
    const calibratedBy = displayCalibratedBy(s.calibrated_by);
    const validationIssues = getSensorValidationIssues(s);
    const missingSourceFields = getMissingSourcePageFields(s);
    const meterIssue = validationIssues.find(issue => issue.field === 'Certificate');
    const cannedIssue = validationIssues.find(issue => issue.field === 'Calibration message');
    const validationSeverity = validationIssues.some(issue => issue.severity === 'high') ? 'high' : 'low';
    const validationBadge = validationIssues.length
      ? `<span class="sensor-validation-flag sensor-validation-flag-${validationSeverity}" title="${escapeHtml(validationIssues.map(issue => issue.message).join(' '))}">⚠ ${validationIssues.length} issue${validationIssues.length === 1 ? '' : 's'}</span>`
      : '';
    const rowClasses = [
      qualityError ? 'quality-error-row' : fail ? 'failure-row' : done ? 'done-row' : '',
      validationIssues.length ? 'sensor-validation-row' : '',
    ].filter(Boolean).join(' ');
    return `<tr class="${rowClasses}">
       <td class="muted mono">#${escapeHtml(s.sensor_id)}</td>
       <td class="mono muted" title="${escapeHtml(s.cp_address || '')}">${escapeHtml(s.cp_address || '—')}${renderSourcePageFlag(s, 'cp_address', missingSourceFields)}</td>
       <td title="${escapeHtml(s.sensor_name || '')}">${nameCell}${renderSourcePageFlag(s, 'sensor_name', missingSourceFields)}${repeatBadge}${validationBadge}</td>
       <td class="muted" title="${escapeHtml(s.zone || '')}">${escapeHtml(s.zone || '—')}${renderSourcePageFlag(s, 'zone', missingSourceFields)}</td>
      <td class="muted mono">${escapeHtml(s.server || '—')}</td>
       <td>${badge(s.sensor_type)}${renderSourcePageFlag(s, 'sensor_type', missingSourceFields)}</td>
      <td title="${escapeHtml(s.serial_number || '')}">
         ${renderSerialNumber(s)}${renderSourcePageFlag(s, 'serial_number', missingSourceFields)}
      </td>
       <td class="muted" title="${escapeHtml(s.access_point || '')}">${renderAccessPointCell(s)}</td>
       <td>${qualBadge(s.quality)}${renderSourcePageFlag(s, 'quality', missingSourceFields)}</td>
      <td>${statusCell(s.status)}</td>
      <td class="mono muted">${fmtOffset(s.old_offset)}</td>
       <td class="${fail ? 'fail-val' : 'mono muted'}">${fmtOffset(s.new_offset)}${renderSourcePageFlag(s, 'new_offset', missingSourceFields)}</td>
       <td>${fmtDate(s.calibrated_at)}${renderSourcePageFlag(s, 'calibrated_at', missingSourceFields)}</td>
      <td class="muted" title="${escapeHtml(calibratedBy)}">${escapeHtml(calibratedBy) || '—'}</td>
      <td title="${escapeHtml(s.cal_cert || '')}"><span class="${meterIssue ? 'sensor-validation-error' : 'muted'}">${escapeHtml(s.cal_cert || '—')}</span></td>
      <td title="${escapeHtml(s.canned_msg || '')}"><span class="${cannedIssue ? 'sensor-validation-error' : 'muted'}">${escapeHtml(s.canned_msg || '—')}</span></td>
      <td>${excBtn}</td>
    </tr>`;
  }).join('')}</tbody>`;

  return `<div class="rt-wrap"><table class="rt sensor-detail-table" data-resize-key="${escapeHtml(resizeKey)}" style="width:${defaultTableWidth}px;">${thead}${tbody}</table></div>`;
}

function getFilteredValidationErrors(errors = getSensorErrorRows(getVisibleSensors())) {
  const selectedType = document.getElementById('type-filter').value;
  const selectedError = document.getElementById('validation-error-filter').value;
  return errors
    .filter(({ sensor }) => !selectedType || sensor.sensor_type === selectedType)
    .filter(({ issue }) => !selectedError || issue.key === selectedError)
    .filter(({ sensor, issue }) => matchesPanelSearch([
      sensor.sensor_id, sensor.cp_address, sensor.sensor_name, sensor.zone, sensor.server,
      sensor.sensor_type, issue.field, issue.value, issue.message,
    ]))
    .sort((a, b) => {
      if (validationErrorSort.col !== 'severity') {
        const severityComparison = Number(a.issue.severity === 'low') - Number(b.issue.severity === 'low');
        if (severityComparison) return severityComparison;
      }
      const values = {
        sensor: [a.sensor.sensor_name || `Sensor ${a.sensor.sensor_id}`, b.sensor.sensor_name || `Sensor ${b.sensor.sensor_id}`],
        cp_address: [a.sensor.cp_address || '', b.sensor.cp_address || ''],
        zone: [a.sensor.zone || '', b.sensor.zone || ''],
        server: [a.sensor.server || '', b.sensor.server || ''],
        sensor_type: [a.sensor.sensor_type || '', b.sensor.sensor_type || ''],
        error: [a.issue.field, b.issue.field],
        value: [a.issue.value || '', b.issue.value || ''],
        details: [a.issue.message, b.issue.message],
        calibrated_at: [a.sensor.calibrated_at || '', b.sensor.calibrated_at || ''],
        severity: [a.issue.severity === 'low' ? 1 : 0, b.issue.severity === 'low' ? 1 : 0],
      }[validationErrorSort.col] || ['', ''];
      const [left, right] = values;
      const comparison = typeof left === 'number' && typeof right === 'number'
        ? left - right
        : String(left).localeCompare(String(right), undefined, { numeric: true, sensitivity: 'base' });
      if (comparison) return comparison * validationErrorSort.dir;
      return a.sensor.zone?.localeCompare(b.sensor.zone || '', undefined, { numeric: true, sensitivity: 'base' })
        || String(a.sensor.sensor_id).localeCompare(String(b.sensor.sensor_id), undefined, { numeric: true });
    });
}

function sortValidationErrors(column) {
  if (validationErrorSort.col === column) validationErrorSort.dir *= -1;
  else {
    validationErrorSort.col = column;
    validationErrorSort.dir = 1;
  }
  renderTable();
}

function validationErrorSortHeader(label, column) {
  const active = validationErrorSort.col === column;
  const direction = active ? (validationErrorSort.dir === 1 ? 'ascending' : 'descending') : 'none';
  const indicator = active ? (validationErrorSort.dir === 1 ? '&#9650;' : '&#9660;') : '';
  return `<th aria-sort="${direction}"><button type="button" class="validation-error-sort${active ? ' is-active' : ''}" onclick="sortValidationErrors('${column}')">${label}<span aria-hidden="true">${indicator}</span></button></th>`;
}

function buildValidationErrorsTable(rows) {
  if (!rows.length) {
    const selectedType = document.getElementById('type-filter').value;
    const selectedError = document.getElementById('validation-error-filter').value;
    return `<div class="validation-errors-empty">
      ${getPanelSearchQuery() || selectedType || selectedError || document.getElementById('server-filter').value
        ? 'No validation errors match the selected filters.'
        : 'No validation errors found.'}
    </div>`;
  }

  return `<div class="rt-wrap"><table class="rt validation-errors-table">
    <thead><tr>
      ${validationErrorSortHeader('Sensor', 'sensor')}
      ${validationErrorSortHeader('CP Addr', 'cp_address')}
      ${validationErrorSortHeader('Zone', 'zone')}
      ${validationErrorSortHeader('SID', 'server')}
      ${validationErrorSortHeader('Type', 'sensor_type')}
      ${validationErrorSortHeader('Error', 'error')}
      ${validationErrorSortHeader('Value', 'value')}
      ${validationErrorSortHeader('Details', 'details')}
      ${validationErrorSortHeader('Calibrated', 'calibrated_at')}
    </tr></thead>
    <tbody>${rows.map(({ sensor, issue }) => {
      const url = sensorUrl(sensor.sensor_id, sensor.server);
      const sensorName = escapeHtml(sensor.sensor_name || `Sensor ${sensor.sensor_id}`);
      const linkedName = url
        ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${sensorName}</a>`
        : sensorName;
      return `<tr class="validation-error-${issue.severity}">
        <td>${linkedName}</td>
        <td class="mono">${escapeHtml(sensor.cp_address || '—')}</td>
        <td>${escapeHtml(sensor.zone || '—')}</td>
        <td class="mono">${escapeHtml(sensor.server || '—')}</td>
        <td>${escapeHtml(sensor.sensor_type || '—')}</td>
        <td><strong>${escapeHtml(issue.field)}</strong></td>
        <td class="validation-error-value">${escapeHtml(issue.value || '—')}</td>
        <td>${escapeHtml(issue.message)}</td>
        <td>${fmtDate(sensor.calibrated_at)}</td>
      </tr>`;
    }).join('')}</tbody>
  </table></div>`;
}

/* ─── Type breakdown table ──────────────────────────────── */
function buildTypesTable() {
  const sensors = getVisibleBreakdownSensors();
  const types = [...new Set(sensors.map(s => s.sensor_type).filter(Boolean))].sort();
  let rows = types.map(t => {
    const g   = sensors.filter(s => s.sensor_type === t);
    if (!hasBreakdownWork(g)) return null;
    const progress = getProgressBreakdown(g, { includeSensoNodes: showSensoNodes() });
    const cal = progress.calibrated;
    const exc = progress.exceptions;
    const fail= progress.failures;
    const left= progress.remaining;
    const srv = [...new Set(g.map(s => s.server).filter(Boolean))].join(', ');
    return { t, total: g.length, cal, exc, left, fail, srv, done: left === 0 };
  }).filter(Boolean);
  rows = rows.filter(row => matchesPanelSearch([
    row.t, row.total, row.cal, row.exc, row.left, row.fail, row.srv,
  ]));
  rows = applySummarySort(rows, typeSort, 't');

  return `<div class="rt-wrap"><table class="rt" data-resize-key="types">
    <thead><tr>
      ${thSort('Type',       't',     typeSort, 'sortType')}
      ${thSort('Total',      'total', typeSort, 'sortType')}
      ${thSort('Calibrated', 'cal',   typeSort, 'sortType')}
      ${thSort('Exceptions', 'exc',   typeSort, 'sortType')}
      ${thSort('Remaining',  'left',  typeSort, 'sortType')}
      ${thSort('Failures',   'fail',  typeSort, 'sortType')}
      ${thSort('Servers',    'srv',   typeSort, 'sortType')}
    </tr></thead>
    <tbody>${rows.length ? rows.map(r => {
      return `<tr class="${r.done ? 'done-row' : ''}">
        <td><button type="button" class="type-detail-trigger" data-type-detail="${escapeHtml(r.t)}" title="Show sensors of type ${escapeHtml(r.t)}">${badge(r.t)}</button></td>
        <td>${r.total}</td>
        <td class="green-val">${r.cal}</td>
        <td class="${r.exc  > 0 ? 'orange-val' : 'muted'}">${r.exc}</td>
        <td class="${r.left > 0 ? 'blue-val' : 'muted'}">${r.left}</td>
        <td class="${r.fail > 0 ? 'fail-val'   : 'muted'}">${r.fail}</td>
        <td class="muted">${r.srv}</td>
      </tr>`;
    }).join('') : `<tr><td colspan="7" class="muted" style="text-align:center;">${getPanelSearchQuery() ? 'No types match your search.' : 'No type breakdown available.'}</td></tr>`}</tbody>
  </table></div>`;
}

/* ─── Zones table ───────────────────────────────────────── */
function buildProgressBar(row) {
  const total = row.total || 1;
  const calibrated = row.calibrated ?? row.cal ?? 0;
  const exceptions = row.exceptions ?? row.exc ?? 0;
  const failures = row.failures ?? row.fail ?? 0;
  const remaining = row.remaining ?? row.left ?? 0;
  const segments = [
    { count: calibrated, className: 'progress-calibrated', label: 'calibrated' },
    { count: exceptions, className: 'progress-exception', label: 'exceptions' },
    { count: failures, className: 'progress-failure', label: 'failures' },
  ];
  const summary = `${calibrated} calibrated, ${exceptions} exception${exceptions === 1 ? '' : 's'}, ${failures} failure${failures === 1 ? '' : 's'}, ${remaining} remaining`;
  return `<div class="status-progress" role="img" aria-label="${escapeHtml(summary)}" title="${escapeHtml(summary)}">
    <span class="status-progress-track">${segments.filter(segment => segment.count > 0).map(segment =>
      `<span class="status-progress-segment ${segment.className}" style="width:${((segment.count / total) * 100).toFixed(2)}%" title="${segment.count} ${segment.label}"></span>`
    ).join('')}</span>
  </div>`;
}

function buildZonesTable() {
  const selectedType = document.getElementById('type-filter')?.value || '';
  const sensors = getVisibleBreakdownSensors().filter(sensor =>
    !selectedType || sensor.sensor_type === selectedType
  );
  const zoneGroups = new Map();
  sensors.forEach(sensor => {
    if (!sensor.zone) return;
    const z = String(sensor.zone);
    const server = String(sensor.server ?? '');
    const key = JSON.stringify([z, server]);
    if (!zoneGroups.has(key)) zoneGroups.set(key, { z, server, sensors: [] });
    zoneGroups.get(key).sensors.push(sensor);
  });
  let rows = [...zoneGroups.values()].map(({ z, server, sensors: group }) => {
    const g = group;
    if (!hasBreakdownWork(g)) return null;
    const progress = getProgressBreakdown(g, { includeSensoNodes: showSensoNodes() });
    const cal = progress.calibrated;
    const exc = progress.exceptions;
    const fail= progress.failures;
    const left= progress.remaining;
    return { z, server, total: g.length, cal, exc, left, fail, done: left <= 0 };
  }).filter(Boolean);
  rows.sort((a, b) =>
    a.z.localeCompare(b.z, undefined, { numeric: true, sensitivity: 'base' }) ||
    a.server.localeCompare(b.server, undefined, { numeric: true })
  );
  rows = applySummarySort(rows, zoneSort, 'z');
  rows = rows.filter(row => matchesPanelSearch([
    row.z, row.server, row.total, row.cal, row.exc, row.left, row.fail,
  ]));

  return `<div class="rt-wrap"><table class="rt zones-table" data-resize-key="zones">
    <thead><tr>
      ${thSort('Zone',       'z',     zoneSort, 'sortZone')}
      ${thSort('SID',        'server',zoneSort, 'sortZone')}
      ${thSort('Sensors',    'total', zoneSort, 'sortZone')}
      ${thSort('Calibrated', 'cal',   zoneSort, 'sortZone')}
      ${thSort('Exceptions', 'exc',   zoneSort, 'sortZone')}
      ${thSort('Remaining',  'left',  zoneSort, 'sortZone')}
      ${thSort('Failures',   'fail',  zoneSort, 'sortZone')}
    </tr></thead>
    <tbody>${rows.length ? rows.map(r => `<tr class="${r.done ? 'done-row' : ''}">
      <td title="${escapeHtml(r.z)}"><button type="button" class="zone-detail-trigger zone-row-trigger" data-zone-detail="${escapeHtml(r.z)}" data-zone-server="${escapeHtml(r.server)}" title="Show sensors in ${escapeHtml(r.z)} on SID ${escapeHtml(r.server || '—')}"><span>${escapeHtml(r.z)}</span>${buildProgressBar(r)}</button></td>
      <td class="muted">${escapeHtml(r.server || '—')}</td>
      <td>${r.total}</td>
      <td class="green-val">${r.cal}</td>
      <td class="${r.exc  > 0 ? 'orange-val' : 'muted'}">${r.exc}</td>
      <td class="${r.left > 0 ? 'blue-val' : 'muted'}">${r.left}</td>
      <td class="${r.fail > 0 ? 'fail-val'   : 'muted'}">${r.fail}</td>
    </tr>`).join('') : `<tr><td colspan="7" class="muted" style="text-align:center;">${getPanelSearchQuery() ? 'No zones match your search.' : 'No zones available.'}</td></tr>`}</tbody>
  </table></div>`;
}

/* ─── renderTable ───────────────────────────────────────── */
function buildApsTable() {
  const selectedType = document.getElementById('type-filter')?.value || '';
  const sensors = getVisibleBreakdownSensors().filter(sensor =>
    !selectedType || sensor.sensor_type === selectedType
  );
  const apGroups = new Map();
  sensors.forEach(sensor => {
    const accessPoint = String(sensor.access_point || '').trim() || 'No access point';
    const server = String(sensor.server ?? '');
    const key = JSON.stringify([accessPoint, server]);
    if (!apGroups.has(key)) apGroups.set(key, { accessPoint, server, sensors: [] });
    apGroups.get(key).sensors.push(sensor);
  });
  let rows = [...apGroups.values()].map(({ accessPoint, server, sensors: group }) => {
    if (!hasBreakdownWork(group)) return null;
    const progress = getProgressBreakdown(group, { includeSensoNodes: showSensoNodes() });
    return {
      accessPoint,
      server,
      location: apLocationsByServer[server]?.[accessPoint] || {},
      address: apLocationDisplayAddress(apLocationsByServer[server]?.[accessPoint]),
      floor: apLocationsByServer[server]?.[accessPoint]?.floor || '',
      room: apLocationsByServer[server]?.[accessPoint]?.room || '',
      total: group.length,
      cal: progress.calibrated,
      exc: progress.exceptions,
      left: progress.remaining,
      fail: progress.failures,
      done: progress.remaining <= 0,
    };
  }).filter(Boolean);
  rows = rows.filter(row => matchesPanelSearch([
    row.accessPoint, row.server, row.address, row.total, row.cal, row.exc, row.left, row.fail,
  ]));
  rows = applySummarySort(rows, apSort, 'accessPoint');

  return `<div class="rt-wrap"><table class="rt aps-table" data-resize-key="aps">
    <thead><tr>
      ${thSort('AP', 'accessPoint', apSort, 'sortAp')}
      ${thSort('Address', 'address', apSort, 'sortAp')}
      ${thSort('Floor / Room', 'floor', apSort, 'sortAp')}
      ${thSort('SID', 'server', apSort, 'sortAp')}
      ${thSort('Sensors', 'total', apSort, 'sortAp')}
      ${thSort('Calibrated', 'cal', apSort, 'sortAp')}
      ${thSort('Exceptions', 'exc', apSort, 'sortAp')}
      ${thSort('Remaining', 'left', apSort, 'sortAp')}
      ${thSort('Failures', 'fail', apSort, 'sortAp')}
    </tr></thead>
    <tbody>${rows.length ? rows.map(row => `<tr class="${row.done ? 'done-row' : ''}">
      <td><button type="button" class="zone-detail-trigger zone-row-trigger" data-ap-detail="${escapeHtml(row.accessPoint)}" data-ap-server="${escapeHtml(row.server)}" title="Show sensors on ${escapeHtml(row.accessPoint)}"><span class="mono">${renderApLabel(row.accessPoint, row.server, sensors)}</span>${buildProgressBar(row)}</button></td>
      <td>${row.accessPoint === 'No access point' ? '<span class="muted">—</span>' : `<span class="ap-address-cell">${escapeHtml(row.address || 'Address not entered')}</span><button type="button" class="small-btn ap-edit-button" data-ap-edit="${escapeHtml(row.accessPoint)}" data-ap-server="${escapeHtml(row.server)}">Edit</button>${
        apLocationHasCoordinates(row.location) || String(row.location.address || '').trim() || row.location.location_id
          ? `<button type="button" class="small-btn ap-edit-button" data-ap-view-map="${escapeHtml(row.accessPoint)}" data-ap-server="${escapeHtml(row.server)}">View on Map</button>` : ''}`}</td>
      <td>${escapeHtml([row.floor, row.room].filter(Boolean).join(' / ') || '—')}</td>
      <td class="muted">${escapeHtml(row.server || '—')}</td>
      <td>${row.total}</td>
      <td class="green-val">${row.cal}</td>
      <td class="${row.exc > 0 ? 'orange-val' : 'muted'}">${row.exc}</td>
      <td class="${row.left > 0 ? 'blue-val' : 'muted'}">${row.left}</td>
      <td class="${row.fail > 0 ? 'fail-val' : 'muted'}">${row.fail}</td>
    </tr>`).join('') : `<tr><td colspan="9" class="muted" style="text-align:center;">${getPanelSearchQuery() ? 'No APs match your search.' : 'No AP breakdown available.'}</td></tr>`}</tbody>
  </table></div>`;
}

function sortAp(column) {
  if (apSort.col === column) apSort.dir *= -1;
  else {
    apSort.col = column;
    apSort.dir = 1;
  }
  renderTable();
}

function renderTable() {
  const title = document.getElementById('panel-title');
  const count = document.getElementById('panel-count');
  const area  = document.getElementById('table-area');
  const mainPanel = document.getElementById('main-panel');
  const mapView = document.getElementById('calibration-map-view');
  title.dataset.tab = currentTab;
  const panelActions = document.getElementById('panel-actions');
  panelActions.innerHTML = '';
  const errorTabCount = document.getElementById('error-tab-count');
  const actionableErrorCount = getActionableSensorErrorCount();
  errorTabCount.textContent = actionableErrorCount;
  errorTabCount.hidden = actionableErrorCount === 0;
  if (currentTab === 'types' || currentTab === 'zones' || currentTab === 'aps') {
    panelActions.innerHTML = breakdownToggleHtml();
  }
  if (currentTab === 'aps') panelActions.insertAdjacentHTML('afterbegin', assignMainSiteButtonHtml());
  mainPanel?.classList.toggle('job-info-panel-active', currentTab === 'jobinfo');
  if (mainPanel) mainPanel.hidden = currentTab === 'map';
  if (mapView) mapView.hidden = currentTab !== 'map';
  document.getElementById('dashboard-page')?.classList.toggle('calibration-map-open', currentTab === 'map');
  document.body.classList.toggle('job-info-open', currentPage === 'dashboard' && currentTab === 'jobinfo');
  const panelHeader = title.closest('.panel-hdr');
  panelHeader?.removeAttribute('title');

  const showFilter = ['left','calibrated','failures','all'].includes(currentTab);
  const showErrorFilters = currentTab === 'errors';
  const showBreakdownFilters = currentTab === 'types' || currentTab === 'zones' || currentTab === 'aps';
  const showSharedFilters = showFilter || showErrorFilters || showBreakdownFilters || currentTab === 'exceptions' || currentTab === 'check';
  document.getElementById('filter-bar').style.display = showSharedFilters ? 'flex' : 'none';
  document.querySelector('#server-filter option[value=""]').textContent = 'All Servers';
  document.getElementById('type-filter').style.display =
    showFilter || showErrorFilters || currentTab === 'zones' || currentTab === 'aps' ? 'inline-block' : 'none';
  document.getElementById('tech-filter').style.display = showFilter ? 'inline-block' : 'none';
  document.getElementById('exception-added-by-filter').style.display = currentTab === 'exceptions' ? 'inline-block' : 'none';
  document.getElementById('check-quality-filter').style.display = currentTab === 'check' ? 'inline-block' : 'none';
  document.getElementById('validation-error-filter').style.display = showErrorFilters ? 'inline-block' : 'none';
  const showSearch = showFilter || ['errors', 'exceptions', 'check', 'zones', 'types', 'aps'].includes(currentTab);
  const searchWrap = document.getElementById('panel-search-wrap');
  const searchInput = document.getElementById('search-input');
  const searchQuery = searchInput.value.trim();
  searchWrap.style.display = showSearch ? 'flex' : 'none';
  searchInput.classList.toggle('search-active', Boolean(searchQuery));
  document.getElementById('search-filter-indicator').style.display = searchQuery ? 'flex' : 'none';
  document.getElementById('search-filter-value').textContent = searchQuery;
  searchInput.placeholder = showFilter
    ? 'Search name, zone, CP addr, AP…'
    : 'Search this table…';
  if (showSharedFilters) updatePanelFilterOptions();
  document.querySelectorAll('#filter-bar select').forEach(filter => {
    filter.classList.toggle('filter-active', Boolean(filter.value.trim()));
  });

  if (currentTab === 'types') {
    title.textContent = 'Sensor type breakdown';
    count.textContent = '';
    setTableContent(area, buildTypesTable());
    return;
  }
  if (currentTab === 'map') {
    title.textContent = 'Calibration map';
    count.textContent = servers.length ? `${servers.length} selected server${servers.length === 1 ? '' : 's'}` : 'No servers selected';
    mountCalibrationMap();
    return;
  }
  if (currentTab === 'aps') {
    title.textContent = 'Access Points';
    count.textContent = '';
    setTableContent(area, buildApsTable());
    const missingApLocations = getApLocationServerIds()
      .some(server => !Object.prototype.hasOwnProperty.call(apLocationsByServer, server));
    if (missingApLocations && !apLocationsLoadPromise) {
      apLocationsLoadPromise = loadAllApLocations().finally(() => { apLocationsLoadPromise = null; });
      apLocationsLoadPromise.then(() => {
        if (currentTab === 'aps') renderTable();
      });
    }
    return;
  }
  if (currentTab === 'errors') {
    const matchingErrors = getFilteredValidationErrors();
    const sensorCount = new Set(matchingErrors.map(({ sensor }) =>
      `${sensor.server}:${sensor.sensor_id}`
    )).size;
    title.textContent = 'Calibration validation errors';
    count.textContent = `${matchingErrors.length} issue${matchingErrors.length === 1 ? '' : 's'} · ${sensorCount} sensor${sensorCount === 1 ? '' : 's'}`;
    setTableContent(area, buildValidationErrorsTable(matchingErrors));
    return;
  }
  if (currentTab === 'zones') {
    title.textContent = 'Zones';
    count.textContent = '';
    setTableContent(area, buildZonesTable());
    return;
  }
  if (currentTab === 'exceptions') {
    const matchingExceptions = getCurrentExceptionRows().filter(matchesExceptionFilters);
    const disabledExceptionCount = matchingExceptions.filter(e =>
      isSensorDisabled(findSensor(e.sensor_id, e.server))
    ).length;
    title.textContent = `Exceptions ${CURRENT_YEAR}`;
    count.textContent = `${matchingExceptions.length} sensor${matchingExceptions.length === 1 ? '' : 's'} ${disabledExceptionCount ? ` · ${disabledExceptionCount} disabled — remove` : ''}`;
    panelActions.innerHTML = historicalRunId
      ? ''
      : '<button class="primary" onclick="openAddExceptionModal()">Add Exception</button>';
    setTableContent(area, buildExceptionsTable());
    return;
  }
    if (currentTab === 'jobinfo') {
    title.textContent = 'Job Information';
    count.textContent = currentCustomer || 'No customer assigned';
    area.innerHTML = buildJobInfoHTML();
    buildJobInfoTab();
    return;
  }
  if (currentTab === 'check') {
  title.textContent = 'Sensors in CHECK';
  const checkSensors = getCheckSensorRows().filter(matchesCheckFilters);
  count.textContent = `${checkSensors.length} sensor${checkSensors.length !== 1 ? 's' : ''}`;
  setTableContent(area, buildCheckTable(checkSensors));
  return;
  }

  let rows = applyFilters(getSensorRowsForTab(currentTab));

  if (!sortCol) {
    if (currentTab === 'calibrated')
      rows = [...rows].sort((a,b) => new Date(b.calibrated_at) - new Date(a.calibrated_at));
    else
      rows = [...rows].sort((a,b) => (a.zone||'').localeCompare(b.zone||''));
  } else {
    rows = applySort(rows);
  }

  const labels = {
    left: 'Remaining', calibrated: `Calibrated in the past ${CONFIG.ROLLING_DAYS} days`,
    failures: 'Failures', all: 'All sensors',
  };
  title.textContent = labels[currentTab] || '';
  count.textContent = `${rows.length} sensor${rows.length !== 1 ? 's' : ''}`;

  if (currentTab === 'calibrated') {
    const disabledCalibratedCount = rows.filter(s =>
      isSensorDisabled(s)
    ).length;
    const calibrationTooltip = getDisabledCalibrationTooltip(disabledCalibratedCount);
    if (calibrationTooltip) {
      count.textContent += ` · ${disabledCalibratedCount} now disabled`;
      if (panelHeader) panelHeader.title = calibrationTooltip;
    }
  }

  if (!rows.length) {
    area.innerHTML = `<div style="padding:2.5rem;text-align:center;color:var(--text-muted);font-size:13px;">
      No sensors in this view.</div>`;
    return;
  }
  setTableContent(area, buildSensorTable(rows));
}

/* ─── Column resizing ───────────────────────────────────── */
function startResize(e, handle) {
  e.stopPropagation();
  e.preventDefault();
  const th     = handle.closest('th');
  const startX = e.clientX;
  const startW = th.offsetWidth;
  const table = th.closest('table.rt');
  const tableWidth = table.offsetWidth;
  const headers = [...table.rows[0].cells];
  const headerWidths = headers.map(header => header.offsetWidth);
  const resizeKey = table.dataset.resizeKey;
  table.style.width = `${tableWidth}px`;
  headers.forEach((header, index) => {
    header.style.width = `${headerWidths[index]}px`;
  });
  handle.classList.add('resizing');

  function onMove(e) {
    const width = Math.max(40, startW + e.clientX - startX);
    const nextTableWidth = Math.max(
      tableWidth + width - startW,
      table.parentElement.clientWidth
    );
    th.style.width = `${width}px`;
    table.style.width = `${nextTableWidth}px`;
    const columnWidths = headerWidths.slice();
    columnWidths[headers.indexOf(th)] = width;
    tableResizeStates.set(resizeKey, {
      tableWidth: nextTableWidth,
      columnWidths,
    });
  }
  function onUp() {
    handle.classList.remove('resizing');
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
  }
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

let serverMeta = {}; // populated on load, keyed by server ID
let serverRosterSyncPromise = null;
let serverRosterSyncedAt = 0;
const SERVER_ROSTER_SYNC_CACHE_MS = 15 * 60 * 1000;

function compareServerMeta(left, right) {
  const activeDifference = Number(right.active ?? 1) - Number(left.active ?? 1);
  if (activeDifference) return activeDifference;
  const numericDifference = Number(left.server) - Number(right.server);
  return Number.isFinite(numericDifference) && numericDifference !== 0
    ? numericDifference
    : String(left.server).localeCompare(String(right.server));
}

async function syncServersFromJobInfo(force = false) {
  const now = Date.now();
  if (!force && serverRosterSyncedAt && now - serverRosterSyncedAt < SERVER_ROSTER_SYNC_CACHE_MS) return;
  if (serverRosterSyncPromise) return serverRosterSyncPromise;
  serverRosterSyncPromise = fetch(`${CONFIG.WORKER_URL}/servers/sync-jobinfo`, {
    method: 'POST',
    headers: siteApiHeaders()
  }).then(response => {
    if (!response.ok) throw new Error(`Could not sync Job Info servers (${response.status})`);
    serverRosterSyncedAt = Date.now();
  }).catch(error => {
    console.error('Failed to sync Job Info servers', error);
  }).finally(() => {
    serverRosterSyncPromise = null;
  });
  return serverRosterSyncPromise;
}

async function loadServerMeta({ syncServers = false } = {}) {
  try {
    await syncServersFromJobInfo(syncServers);
    const res = await fetch(`${CONFIG.WORKER_URL}/servers`, {
      headers: siteApiHeaders()
    });
    const rows = await res.json();
    serverMeta = Object.fromEntries(rows.map(r => [r.server, r]));

    // --- NEW DATALIST LOGIC ---
    const datalist = document.getElementById('server-suggestions');
    if (datalist) {
      datalist.innerHTML = ''; // Clear just in case it runs twice
      
      Object.values(serverMeta).sort(compareServerMeta).forEach(s => {
        // Fallback to notes if customer is null/empty
        const displayName = `${s.customer || s.notes || 'Unknown Location'}${Number(s.active) === 0 ? ' (inactive)' : ''}`;
        
        const option = document.createElement('option');
        // Setting the value to "ID - Name" allows searching by both!
        option.value = `${s.server} - ${displayName}`;
        datalist.appendChild(option);
      });
    }
    // --------------------------
  } catch (e) {
    console.error('Failed to load server metadata', e);
  }
}

const VERSION_PATHS = {
  '3.0': '/guardian/calibration/calsensor.php',
  '2.1': '/arms2/calibration/calsensor.php',
  '2.0': '/arms2/calsensor.php',
  'ARMS': '/arms/admin/index.php?mode=11',
};

const VERSION_PORTS = {
  '3.0': (server) => `7${server}`,
  '2.1': (server) => `7${server}`,
  '2.0': (server) => `7${server}`,
  'ARMS': (server) => `7${server}`,
  // if port format ever differs by version, handle it here
};

const G2_CALIBRATION_PATHS = new Set([
  '/arms2/calsensor.php',
  '/arms/calsensor.php',
]);

const DEFAULT_TUNNEL_HOSTNAME = 'ics1.ca.isensix.com';
const TUNNEL_HOSTNAMES = new Set([
  DEFAULT_TUNNEL_HOSTNAME,
  'ics3.isensix.com',
]);

function normalizeHostname(hostname) {
  return String(hostname || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split(/[/:?#]/)[0];
}

function tunnelHostname(hostname) {
  const normalized = normalizeHostname(hostname);
  return TUNNEL_HOSTNAMES.has(normalized)
    ? normalized
    : DEFAULT_TUNNEL_HOSTNAME;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function contactEmailLinksHtml(value) {
  const emails = String(value ?? '').match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [];
  const unique = [...new Map(emails.map(email => [email.toLowerCase(), email])).values()];
  return unique.map(email =>
    `<a class="contact-email-link" href="mailto:${encodeURIComponent(email)}">Email ${escapeHtml(email)}</a>`
  ).join('<span class="contact-email-separator"> · </span>');
}

function urlLinksHtml(value) {
  const text = String(value ?? '');
  const urlPattern = /https?:\/\/[^\s<]+/gi;
  const urls = [];
  let match;
  while ((match = urlPattern.exec(text))) {
    let url = match[0];
    const trailing = url.match(/[.,;:!?)}\]]+$/)?.[0] || '';
    url = url.slice(0, url.length - trailing.length);
    if (url && !urls.includes(url)) urls.push(url);
  }
  return urls.map(url =>
    `<a class="job-info-url-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`
  ).join('<span class="job-info-url-separator"> · </span>');
}

function updateJobInfoContactLinks() {
  ['ji-main-contact', 'ji-other-contacts', 'ji-contact-notes'].forEach(id => {
    const input = document.getElementById(id);
    const links = document.getElementById(`${id}-email-links`);
    if (!input || !links) return;
    const update = () => {
      links.innerHTML = contactEmailLinksHtml(input.value);
      links.hidden = !links.innerHTML;
    };
    input.addEventListener('input', update);
    update();
  });
}

function updateJobInfoUrlLinks() {
  ['ji-offsites', 'ji-comments'].forEach(id => {
    const input = document.getElementById(id);
    const links = document.getElementById(`${id}-url-links`);
    if (!input || !links) return;
    const update = () => {
      links.innerHTML = urlLinksHtml(input.value);
      links.hidden = !links.innerHTML;
    };
    input.addEventListener('input', update);
    update();
  });
}

function normalizeServerVersion(version) {
  const normalized = String(version || '3.0').trim().toUpperCase();
  if (normalized === 'ARMS') return 'ARMS';
  if (/^G?3(?:\.|$)/.test(normalized)) return '3.0';
  if (/^G?2\.1(?:\.|$)/.test(normalized)) return '2.1';
  if (/^G?2(?:\.0)?(?:\.|$)/.test(normalized)) return '2.0';
  return '3.0';
}

function calibrationPath(meta, version) {
  if (version === '2.0' && G2_CALIBRATION_PATHS.has(meta.calibration_path)) {
    return meta.calibration_path;
  }
  return VERSION_PATHS[version];
}

function serverTunnelUrl(server) {
  const serverId = String(server || '').trim();
  if (!/^\d{3}$/.test(serverId)) return null;
  const meta = serverMeta[serverId] || {};
  const version = normalizeServerVersion(meta.version);
  const portForVersion = VERSION_PORTS[version];
  if (!portForVersion) return null;
  return `https://${tunnelHostname(meta.hostname)}:${portForVersion(serverId)}`;
}

function sensorUrl(sensor_id, server) {
  const meta = serverMeta[server];
  if (!meta) return null;
  const version = normalizeServerVersion(meta.version);
  const path = calibrationPath(meta, version);
  const portForVersion = VERSION_PORTS[version];
  const port = portForVersion(server);
  const hostname = tunnelHostname(meta.hostname);
  const separator = path.includes('?') ? '&' : '?';

  return `https://${hostname}:${port}${path}${separator}id=${encodeURIComponent(sensor_id)}`;
}

async function renderServerConfig() {
  const el = document.getElementById('server-config-list');

  if (!Object.keys(serverMeta).length) {
    el.innerHTML = '<div style="font-size:12px;color:var(--text-muted);margin-bottom:8px;">No servers configured yet.</div>';
    return;
  }

  el.innerHTML = `
    <div class="threshold-row server-header">
      <span class="threshold-type">Server</span>
      <span class="badge server-version-header">Version</span>
      <span class="server-customer">Customer</span>
      <span class="server-notes">Notes</span>
      <span class="server-hostname">Tunnel</span>
      <span class="server-calibration-path">Calibration page</span>
      <span class="server-actions">Actions</span>
    </div>

    ${Object.values(serverMeta).sort(compareServerMeta).map(r => {
      const configuredHostname = normalizeHostname(r.hostname);
      const usedFallback = !TUNNEL_HOSTNAMES.has(configuredHostname);
      return `
        <div class="threshold-row server-config-row${Number(r.active) === 0 ? ' server-config-row-inactive' : ''}">
          <span class="threshold-type">${r.server}${Number(r.active) === 0 ? ' <span class="server-inactive-label">(inactive)</span>' : ''}</span>
          <span class="badge">v${r.version}</span>
          <span class="server-customer">${r.customer || '<span class="muted">No customer</span>'}</span>
          <span class="server-notes">${r.notes || '—'}</span>
          <span class="server-hostname">
            ${tunnelHostname(r.hostname)}${usedFallback ? ' <span class="muted">(fallback)</span>' : ''}
          </span>
          <span class="server-calibration-path">${calibrationPath(r, normalizeServerVersion(r.version))}</span>
          <span class="server-actions">
            <button onclick="editServerConfig('${r.server}')">Edit</button>
            <button class="danger" onclick="deleteServerConfig('${r.server}')">Remove</button>
          </span>
        </div>
      `;
    }).join('')}
  `;
}

function updateCalibrationPathAvailability(
  versionId = 'sc-version',
  pathId = 'sc-calibration-path'
) {
  const version = document.getElementById(versionId).value;
  const pathSelect = document.getElementById(pathId);
  pathSelect.disabled = version !== '2.0';
  if (pathSelect.disabled) pathSelect.value = '';
}

function editServerConfig(server) {
  const meta = serverMeta[server];
  if (!meta) return;

  closeServerEditModal();
  const version = normalizeServerVersion(meta.version);
  const hostname = tunnelHostname(meta.hostname);
  const selectedPath = G2_CALIBRATION_PATHS.has(meta.calibration_path)
    ? meta.calibration_path
    : '';
  const modal = document.createElement('div');
  modal.id = 'server-edit-modal';
  modal.className = 'server-edit-overlay';
  modal.dataset.server = server;
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'server-edit-title');
  modal.innerHTML = `
    <form class="server-edit-dialog" onsubmit="event.preventDefault();saveEditedServerConfig()">
      <div class="server-edit-heading">
        <div>
          <div id="server-edit-title" class="server-edit-title">Edit server ${escapeHtml(server)}</div>
          <div class="muted">Update this server's link and display settings.</div>
        </div>
        <button type="button" class="server-edit-close" onclick="closeServerEditModal()" aria-label="Close">&times;</button>
      </div>
      <div class="server-edit-grid">
        <label>Server ID
          <input id="edit-server-id" value="${escapeHtml(server)}" disabled>
        </label>
        <label>Version
          <select id="edit-server-version" onchange="updateCalibrationPathAvailability('edit-server-version','edit-server-calibration-path')">
            <option value="3.0"${version === '3.0' ? ' selected' : ''}>G3.0</option>
            <option value="2.1"${version === '2.1' ? ' selected' : ''}>G2.1</option>
            <option value="2.0"${version === '2.0' ? ' selected' : ''}>G2.0</option>
            <option value="ARMS"${version === 'ARMS' ? ' selected' : ''}>ARMS</option>
          </select>
        </label>
        <label>Tunnel
          <select id="edit-server-hostname">
            <option value="ics1.ca.isensix.com"${hostname === 'ics1.ca.isensix.com' ? ' selected' : ''}>ics1.ca.isensix.com</option>
            <option value="ics3.isensix.com"${hostname === 'ics3.isensix.com' ? ' selected' : ''}>ics3.isensix.com</option>
          </select>
        </label>
        <label>Calibration page
          <select id="edit-server-calibration-path">
            <option value=""${selectedPath === '' ? ' selected' : ''}>Automatic by version</option>
            <option value="/arms2/calsensor.php"${selectedPath === '/arms2/calsensor.php' ? ' selected' : ''}>/arms2/calsensor.php</option>
            <option value="/arms/calsensor.php"${selectedPath === '/arms/calsensor.php' ? ' selected' : ''}>/arms/calsensor.php</option>
          </select>
        </label>
        <label class="server-edit-wide">Customer
          <input id="edit-server-customer" value="${escapeHtml(meta.customer || '')}">
        </label>
        <label class="server-edit-wide">Notes
          <textarea id="edit-server-notes" rows="3">${escapeHtml(meta.notes || '')}</textarea>
        </label>
      </div>
      <div class="server-edit-buttons">
        <button type="button" onclick="closeServerEditModal()">Cancel</button>
        <button type="submit" class="primary">Update server</button>
      </div>
    </form>`;

  modal.addEventListener('click', event => {
    if (event.target === modal) closeServerEditModal();
  });
  modal.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeServerEditModal();
  });
  document.body.appendChild(modal);
  updateCalibrationPathAvailability('edit-server-version', 'edit-server-calibration-path');
  document.getElementById('edit-server-customer').focus();
}

function resetServerConfigForm() {
  document.getElementById('sc-server').value = '';
  document.getElementById('sc-version').value = '3.0';
  document.getElementById('sc-hostname').value = DEFAULT_TUNNEL_HOSTNAME;
  updateCalibrationPathAvailability();
  document.getElementById('sc-customer').value = '';
  document.getElementById('sc-notes').value = '';
}

function closeServerEditModal() {
  document.getElementById('server-edit-modal')?.remove();
}

async function saveEditedServerConfig() {
  const modal = document.getElementById('server-edit-modal');
  if (!modal) return;

  const server = modal.dataset.server;
  const version = document.getElementById('edit-server-version').value;
  const hostname = document.getElementById('edit-server-hostname').value;
  const calibration_path = document.getElementById('edit-server-calibration-path').value || null;
  const customer = document.getElementById('edit-server-customer').value.trim() || null;
  const notes = document.getElementById('edit-server-notes').value.trim();

  const response = await fetch(`${CONFIG.WORKER_URL}/servers`, {
    method: 'POST',
    headers: siteApiHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ server, version, hostname, calibration_path, notes, customer })
  });
  if (!response.ok) {
    alert(`Could not save server: ${await response.text()}`);
    return;
  }

  closeServerEditModal();
  await loadServerMeta();
  renderServerConfig();
  renderTable();
}

async function saveServerConfig() {
  if (historicalRunId) return;
  const server   = document.getElementById('sc-server').value.trim();
  const version  = document.getElementById('sc-version').value;
  const hostname = document.getElementById('sc-hostname').value.trim();
  const calibration_path = document.getElementById('sc-calibration-path').value || null;
  const customer = document.getElementById('sc-customer').value.trim() || null;
  const notes    = document.getElementById('sc-notes').value.trim();
  if (!server || !hostname) return;

  const response = await fetch(`${CONFIG.WORKER_URL}/servers`, {
    method: 'POST',
    headers: siteApiHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ server, version, hostname, calibration_path, notes, customer })
  });
  if (!response.ok) {
    alert(`Could not save server: ${await response.text()}`);
    return;
  }

  resetServerConfigForm();

  await loadServerMeta();
  renderServerConfig();
  renderTable();
}

async function deleteServerConfig(server) {
  const response = await fetch(`${CONFIG.WORKER_URL}/servers/${server}`, {
    method: 'DELETE',
      headers: siteApiHeaders()
  });
  if (!response.ok) {
    alert(`Could not remove server: ${await response.text()}`);
    return;
  }
  if (document.getElementById('server-edit-modal')?.dataset.server === server) {
    closeServerEditModal();
  }
  await loadServerMeta();
  renderServerConfig();
  renderTable();
}


//Exception modal and save functions ======================
let exceptionModalSensor = null;

function openExceptionModal(sensor_id, server) {
  if (historicalRunId) return;
  const mapSensor = activeMapSensorDetails?.sensors?.find(s =>
    String(s.sensor_id) === String(sensor_id) && String(s.server) === String(server)
  );
  const sensor = mapSensor || findSensor(sensor_id, server);
  if (!sensor) return;
  if (isSensorDisabled(sensor)) {
    alert('Disabled sensors cannot be added as exceptions.');
    return;
  }
  if (activeServerOverview) closeServerOverview();
  if (!document.getElementById('zone-detail-modal')?.hidden) closeZoneDetails({ restoreFocus: false });
  if (activeTypeDetails || !document.getElementById('type-detail-modal')?.hidden) closeTypeDetails();
  exceptionModalSensor = sensor;

  const lastYear = wasExceptedLastYear(sensor);
  const lastYearEx = allExceptions.find(e =>
    e.sensor_id === String(sensor_id) &&
    e.server === server &&
    e.year === CURRENT_YEAR - 1
  );
  const lastYearReason = mapSensor ? mapSensor.map_prior_exception_reason : lastYearEx?.reason;
  const exceptionArgs = escapeHtml([String(sensor_id), String(server)].map(value => JSON.stringify(value)).join(','));

  const techOptions = CONFIG.TECHNICIANS
    .map(t => `<option value="${t}">${t}</option>`)
    .join('');

  const modal = document.createElement('div');
  modal.id = 'exception-modal';
  modal.style.cssText = `
    position:fixed;inset:0;background:rgba(0,0,0,0.7);
    display:flex;align-items:center;justify-content:center;z-index:1000;
  `;
  modal.innerHTML = `
    <div style="background:var(--bg-panel);border:0.5px solid var(--border);
      border-radius:var(--radius-lg);padding:24px;width:420px;display:flex;
      flex-direction:column;gap:14px;">
      <div style="font-size:14px;font-weight:600;">Mark as Exception</div>
      <div style="font-size:12px;color:var(--text-secondary);">
        <span style="color:var(--text-primary);font-weight:500;">${escapeHtml(sensor.cp_address || '')}</span>
        ${escapeHtml(sensor.sensor_name || '')}
        <span class="muted"> — ${escapeHtml(sensor.zone || '')}</span>
      </div>
      ${lastYear ? `
        <div style="background:rgba(196,122,26,0.1);border:0.5px solid rgba(196,122,26,0.3);
          border-radius:var(--radius-sm);padding:8px 10px;font-size:12px;color:var(--accent-orange);">
          ⚠ This sensor was also an exception in ${CURRENT_YEAR - 1}
          ${lastYearReason ? `— "${escapeHtml(lastYearReason)}"` : ''}
        </div>` : ''}
      <div style="display:flex;flex-direction:column;gap:8px;">
        <label style="font-size:11px;color:var(--text-secondary);text-transform:uppercase;letter-spacing:.04em;">Reason</label>
        <input id="exc-reason" type="text" placeholder="e.g. No access, customer declined..."
          style="width:100%;" list="options"/>
        <datalist id="options">
          <option value="Sensor Removed">
          <option value="Not in Use">
          <option value="Check Network">
          <option value="Check Sensor">
          <option value="Bad CP">
          <option value="No access to sensor">
          <option value="Replacement sensor not arrived">
          <option value="Will be calibrated by customer">
        </datalist>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px;">
        <label style="font-size:11px;color:var(--text-secondary);text-transform:uppercase;letter-spacing:.04em;">Added by</label>
        <select id="exc-added-by" style="width:100%;">
          <option value="">Select technician...</option>
          ${techOptions}
        </select>
      </div>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:4px;">
        <button onclick="closeExceptionModal()">Cancel</button>
        <button class="primary" onclick="saveException(${exceptionArgs})">Save exception</button>
      </div>
    </div>`;
  (document.fullscreenElement || document.body).appendChild(modal);
  document.getElementById('exc-reason').focus();
}

function closeExceptionModal() {
  document.getElementById('exception-modal')?.remove();
  exceptionModalSensor = null;
}

async function saveException(sensor_id, server) {
  if (historicalRunId) return;
  const sensor = exceptionModalSensor || findSensor(sensor_id, server);
  if (isSensorDisabled(sensor)) {
    alert('This sensor is now disabled and cannot be saved as an exception.');
    closeExceptionModal();
    return;
  }
  const reason   = document.getElementById('exc-reason').value.trim();
  const added_by = document.getElementById('exc-added-by').value;
  if (!reason || !added_by) {
    document.getElementById('exc-reason').style.borderColor =
      !reason ? 'var(--accent-red)' : '';
    return;
  }

  await fetch(`${CONFIG.WORKER_URL}/exceptions`, {
    method: 'POST',
    headers: siteApiHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      sensor_id:   String(sensor_id),
      server,
      sensor_name: sensor?.sensor_name ?? null,
      zone:        sensor?.zone ?? null,
      reason,
      year:        CURRENT_YEAR,
      added_by,
    })
  });

  closeExceptionModal();
  window.location.reload();
}

// exception table for CHECK tab ==========================
function buildCheckTable(sensors) {
  if (!sensors.length) {
    return `<div style="padding:2.5rem;text-align:center;color:var(--text-muted);font-size:13px;">
      ${getPanelSearchQuery() ? 'No CHECK sensors match your search.' : 'No sensors in CHECK.'}</div>`;
  }

  let rows = sensors.map(s => ({
    ...s,
    _excepted:  isExcepted(s),
    _calibrated: isCalibrated(s),
    _resolved:  isExcepted(s) || isCalibrated(s),
  }));
  rows = applySummarySort(rows, checkSort, 'sensor_id');
  if (!checkSort.col) {
    rows.sort((a, b) => a._resolved - b._resolved || (a.zone||'').localeCompare(b.zone||''));
  }

  return `<div class="rt-wrap"><table class="rt" data-resize-key="check">
    <thead><tr>
      ${thSort('ID',         'sensor_id',  checkSort, 'sortCheck')}
      ${thSort('CP Addr',    'cp_address', checkSort, 'sortCheck')}
      ${thSort('Sensor',     'sensor_name',checkSort, 'sortCheck')}
      ${thSort('Zone',       'zone',       checkSort, 'sortCheck')}
      ${thSort('SID',        'server',     checkSort, 'sortCheck')}
      ${thSort('Quality',    'quality',    checkSort, 'sortCheck')}
      ${thSort('Exception',  '_excepted',  checkSort, 'sortCheck')}
      ${thSort('Calibrated', '_calibrated',checkSort, 'sortCheck')}
      <th></th>
    </tr></thead>
    <tbody>${rows.map(s => `<tr class="${isQualityError(s) ? 'quality-error-row' : s._resolved ? 'done-row' : ''}">
      <td class="muted mono">#${s.sensor_id}</td>
      <td class="mono muted">${s.cp_address || '—'}</td>
      <td title="${s.sensor_name||''}">${s.sensor_name || '—'}</td>
      <td class="muted">${s.zone || '—'}</td>
      <td class="muted mono">${s.server || '—'}</td>
      <td>${qualBadge(s.quality)}</td>
      <td style="color:${s._excepted  ? 'var(--accent-green)' : s._resolved ? 'var(--accent-green)' : 'var(--accent-red)'};font-weight:500;">${s._excepted  ? 'YES' : 'NO'}</td>
      <td style="color:${s._calibrated? 'var(--accent-green)' : s._resolved ? 'var(--accent-green)' : 'var(--accent-red)'};font-weight:500;">${s._calibrated? 'YES' : 'NO'}</td>
      <td>${s._excepted
        ? `<span class="qual qual-good" style="cursor:default;">excepted</span>`
        : `<button onclick="openExceptionModal('${s.sensor_id}','${s.server}')" style="font-size:11px;padding:3px 8px;">+ exception</button>`
      }</td>
    </tr>`).join('')}</tbody>
  </table></div>`;
}


// exception tab rendering ==========================
function openAddExceptionModal() {
  if (historicalRunId) return;

  const cpAddresses = [...new Set(getCalibrationSensors()
    .filter(sensor => !isSensorDisabled(sensor) && sensor.cp_address)
    .map(sensor => String(sensor.cp_address).trim())
    .filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const techOptions = CONFIG.TECHNICIANS
    .map(t => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`)
    .join('');

  const modal = document.createElement('div');
  modal.id = 'exception-modal';
  modal.style.cssText = `
    position:fixed;inset:0;background:rgba(0,0,0,0.7);
    display:flex;align-items:center;justify-content:center;z-index:1000;
  `;
  modal.innerHTML = `
    <div style="background:var(--bg-panel);border:0.5px solid var(--border);
      border-radius:var(--radius-lg);padding:24px;width:420px;display:flex;
      flex-direction:column;gap:14px;">
      <div style="font-size:14px;font-weight:600;">Add Exception</div>
      <div style="font-size:12px;color:var(--text-secondary);">
        Enter the CP address for the sensor you want to mark as an exception.
      </div>
      <div style="display:flex;flex-direction:column;gap:8px;">
        <label style="font-size:11px;color:var(--text-secondary);text-transform:uppercase;letter-spacing:.04em;">CP address</label>
        <input id="new-exc-cp" type="text" placeholder="e.g. 62.4a.34" list="new-exc-cp-options" style="width:100%;"/>
        <datalist id="new-exc-cp-options">
          ${cpAddresses.map(cp => `<option value="${escapeHtml(cp)}">`).join('')}
        </datalist>
        <div id="new-exc-error" style="display:none;color:var(--accent-red);font-size:12px;"></div>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px;">
        <label style="font-size:11px;color:var(--text-secondary);text-transform:uppercase;letter-spacing:.04em;">Reason</label>
        <input id="new-exc-reason" type="text" placeholder="e.g. No access, customer declined..." style="width:100%;" list="options"/>
        <datalist id="options">
          <option value="Sensor Removed">
          <option value="Not in Use">
          <option value="Check Network">
          <option value="Check Sensor">
          <option value="Bad CP">
          <option value="No access to sensor">
          <option value="Replacement sensor not arrived">
          <option value="Will be calibrated by customer">
        </datalist>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px;">
        <label style="font-size:11px;color:var(--text-secondary);text-transform:uppercase;letter-spacing:.04em;">Added by</label>
        <select id="new-exc-added-by" style="width:100%;">
          <option value="">Select technician...</option>
          ${techOptions}
        </select>
      </div>
      <div id="new-exc-server-wrap" style="display:none;flex-direction:column;gap:8px;">
        <label style="font-size:11px;color:var(--text-secondary);text-transform:uppercase;letter-spacing:.04em;">Server</label>
        <select id="new-exc-server" style="width:100%;"></select>
      </div>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:4px;">
        <button onclick="closeExceptionModal()">Cancel</button>
        <button class="primary" onclick="saveNewException()">Save exception</button>
      </div>
    </div>`;
  document.body.appendChild(modal);
  document.getElementById('new-exc-cp').addEventListener('input', updateNewExceptionServers);
  document.getElementById('new-exc-cp').focus();
}

function updateNewExceptionServers() {
  const cp = document.getElementById('new-exc-cp')?.value.trim().toLowerCase();
  const matches = getCalibrationSensors().filter(sensor =>
    String(sensor.cp_address || '').trim().toLowerCase() === cp &&
    !isSensorDisabled(sensor)
  );
  const wrap = document.getElementById('new-exc-server-wrap');
  const select = document.getElementById('new-exc-server');
  if (!wrap || !select) return;
  if (matches.length > 1) {
    select.innerHTML = matches.map(sensor =>
      `<option value="${escapeHtml(String(sensor.server))}">${escapeHtml(String(sensor.server))}</option>`
    ).join('');
    wrap.style.display = 'flex';
  } else {
    wrap.style.display = 'none';
    select.innerHTML = '';
  }
}

async function saveNewException() {
  if (historicalRunId) return;
  const cpInput = document.getElementById('new-exc-cp');
  const reasonInput = document.getElementById('new-exc-reason');
  const addedByInput = document.getElementById('new-exc-added-by');
  const error = document.getElementById('new-exc-error');
  const cp = cpInput.value.trim();
  const reason = reasonInput.value.trim();
  const added_by = addedByInput.value;
  const matches = getCalibrationSensors().filter(sensor =>
    String(sensor.cp_address || '').trim().toLowerCase() === cp.toLowerCase() &&
    !isSensorDisabled(sensor)
  );
  const selectedServer = document.getElementById('new-exc-server')?.value;
  const sensor = matches.length > 1
    ? matches.find(candidate => String(candidate.server) === selectedServer)
    : matches[0];

  if (!sensor || !reason || !added_by) {
    error.textContent = !sensor
      ? (matches.length ? 'Select a server for this CP address.' : 'No enabled sensor found with that CP address.')
      : 'Enter a reason and select a technician.';
    error.style.display = 'block';
    if (!sensor) cpInput.style.borderColor = 'var(--accent-red)';
    return;
  }

  const response = await fetch(`${CONFIG.WORKER_URL}/exceptions`, {
    method: 'POST',
    headers: siteApiHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      sensor_id: String(sensor.sensor_id),
      server: sensor.server,
      sensor_name: sensor.sensor_name ?? null,
      zone: sensor.zone ?? null,
      reason,
      year: CURRENT_YEAR,
      added_by,
    })
  });
  if (!response.ok) {
    error.textContent = 'Could not save exception. Please try again.';
    error.style.display = 'block';
    return;
  }
  closeExceptionModal();
  window.location.reload();
}

function exceptionMatchesPanelSearch(exception) {
  const sensor = findSensor(exception.sensor_id, exception.server);
  return matchesPanelSearch([
    exception.sensor_id, exception.cp_address, sensor?.cp_address,
    exception.sensor_name, sensor?.sensor_name, exception.zone, sensor?.zone,
    exception.server, exception.reason, exception.added_by, exception.added_at,
  ]);
}

function buildExceptionsTable() {
  let rows = getCurrentExceptionRows();

  if (!rows.length) {
    return `<div style="padding:2.5rem;text-align:center;color:var(--text-muted);font-size:13px;">
      No exceptions logged for ${CURRENT_YEAR}.</div>`;
  }

  rows = rows.filter(matchesExceptionFilters);
  if (!rows.length) {
    return `<div style="padding:2.5rem;text-align:center;color:var(--text-muted);font-size:13px;">
      No exceptions match the selected filters.</div>`;
  }
  rows = applySummarySort(rows, excSort, 'sensor_id');
  if (!excSort.col) {
    rows.sort((a, b) =>
      Number(b._disabled) - Number(a._disabled) ||
      String(a.cp_address || '').localeCompare(String(b.cp_address || ''), undefined, { numeric: true })
    );
  }

  return `<div class="rt-wrap"><table class="rt" data-resize-key="exceptions">
    <thead><tr>
      ${thSort('ID',       'sensor_id',  excSort, 'sortExc')}
      ${thSort('CP Addr',  'cp_address', excSort, 'sortExc')}
      ${thSort('Sensor',   'sensor_name',excSort, 'sortExc')}
      ${thSort('Zone',     'zone',       excSort, 'sortExc')}
      ${thSort('SID',      'server',     excSort, 'sortExc')}
      ${thSort('Reason',   'reason',     excSort, 'sortExc')}
      ${thSort('Added by', 'added_by',   excSort, 'sortExc')}
      ${thSort('Date',     'added_at',   excSort, 'sortExc')}
      ${thSort('Repeat',   '_repeat',    excSort, 'sortExc')}
      ${thSort('Status',   '_disabled',  excSort, 'sortExc')}
      <th></th>
    </tr></thead>
    <tbody>${rows.map(e => `<tr class="${e._disabled ? 'disabled-exception-row' : e._failed ? 'failure-row' : e._calibrated ? 'done-row' : ''}">
      <td class="muted mono">#${e.sensor_id}</td>
      <td class="mono muted" title="${e.cp_address || ''}">${e.cp_address || '—'}</td>
      <td>${e.sensor_name || '—'}</td>
      <td class="muted">${e.zone || '—'}</td>
      <td class="muted mono">${e.server}</td>
      <td>${e.reason}</td>
      <td class="muted">${e.added_by || '—'}</td>
      <td class="muted">${fmtDate(e.added_at)}</td>
      <td>${e._repeat
        ? `<span class="qual qual-warn" title="Also excepted in ${CURRENT_YEAR-1}">repeat</span>`
        : '<span class="muted">—</span>'}</td>
      <td>${e._disabled
        ? '<span class="qual exception-disabled-flag" title="Disabled sensors should not remain exceptions">Disabled — remove exception</span>'
        : '<span class="muted">—</span>'}</td>
      <td><button class="danger" onclick="removeException(${e.id})">Remove</button></td>
    </tr>`).join('')}</tbody>
  </table></div>`;
}

async function removeException(id) {
  if (historicalRunId) return;
  await fetch(`${CONFIG.WORKER_URL}/exceptions/${id}`, {
    method: 'DELETE',
      headers: siteApiHeaders()
  });
  window.location.reload();
}


const AUTO_REFRESH_INTERVAL_MS = 3 * 60 * 1000;
const AUTO_REFRESH_MAX_RUNTIME_MS = 8 * 60 * 60 * 1000;
let autoRefreshInterval = null;
let autoRefreshTimeout = null;

function stopAutoRefresh(expired = false) {
  clearInterval(autoRefreshInterval);
  clearTimeout(autoRefreshTimeout);
  autoRefreshInterval = null;
  autoRefreshTimeout = null;

  const btn = document.getElementById('auto-refresh-btn');
  btn.textContent = '⏱ Auto-refresh: Off';
  btn.classList.remove('active');
  btn.title = expired
    ? 'Stopped automatically after 8 hours'
    : 'Reload every 3 minutes (automatically stops after 8 hours)';
}

function toggleAutoRefresh() {
  if (autoRefreshInterval) {
    stopAutoRefresh();
  } else {
    const btn = document.getElementById('auto-refresh-btn');
    autoRefreshInterval = setInterval(() => {
      if (document.visibilityState === 'visible') loadData();
    }, AUTO_REFRESH_INTERVAL_MS);
    autoRefreshTimeout = setTimeout(
      () => stopAutoRefresh(true),
      AUTO_REFRESH_MAX_RUNTIME_MS,
    );
    btn.textContent = '⏱ Auto-refresh: On';
    btn.classList.add('active');
    btn.title = 'Reload every 3 minutes; automatically stops after 8 hours';
  }
}

document.addEventListener('visibilitychange', () => {
  if (
    document.visibilityState === 'visible' &&
    autoRefreshInterval &&
    (!lastUpdated || Date.now() - lastUpdated >= AUTO_REFRESH_INTERVAL_MS)
  ) {
    loadData();
  }
});




// -===================== JOB INFO STUFF =========================
let jobInfo = {};
let currentCustomer = null;
let jobInfoLoaded = false;
let autoSavedCompletionKey = null;
let calibrationMapController = null;
let calibrationMapKey = '';

function detectHardware(sourceSensors = allSensors) {
  const active = getCalibrationSensors(sourceSensors).filter(s => !isSensorDisabled(s));
  let hasArms = false, hasGuardian = false;
  for (const s of active) {
    const cp = s.cp_address || '';
    if (/^\d{4,6}$/.test(cp)) hasArms = true;
    if (/\d{2}\.\w{2}\.\w{2}/.test(cp)) hasGuardian = true;
  }
  if (hasArms && hasGuardian) return 'Mix';
  if (hasArms) return 'ARMS';
  if (hasGuardian) return 'Guardian';
  return '—';
}

function detectMeters() {
  const types = new Set(getCalibrationSensors()
    .filter(s => !isSensorDisabled(s))
    .map(s => (s.sensor_type || '').toUpperCase())
  );
  const meters = ['RE'];
  if ([...types].some(t => t.includes('HUMID') || t === 'HU')) meters.push('HU');
  if ([...types].some(t => t.includes('CO2'))) meters.push('CO2');
  if ([...types].some(t => t.includes('DIFF') || t.includes('DP'))) meters.push('DP');
  return meters;
}

function detectO2Count() {
  return getCalibrationSensors().filter(s =>
    !isSensorDisabled(s) &&
    (s.sensor_type || '').toUpperCase().includes('O2')
  ).length;
}

function getCustomerWarning() {
  const counts = {};
  servers.forEach(s => {
    const c = serverMeta[s]?.customer;
    if (c) counts[c] = (counts[c] || 0) + 1;
  });
  const entries = Object.entries(counts).sort((a,b) => b[1]-a[1]);
  if (entries.length <= 1) return null;
  const majority = entries[0][0];
  const mismatched = servers.filter(s =>
    serverMeta[s]?.customer && serverMeta[s].customer !== majority
  );
  if (!mismatched.length) return null;
  return `⚠ Servers ${mismatched.join(', ')} appear to belong to a different customer (${[...new Set(mismatched.map(s => serverMeta[s]?.customer))].join(', ')})`;
}

async function loadJobInfo() {
  jobInfoLoaded = false;
  const counts = {};
  servers.forEach(s => {
    const c = serverMeta[s]?.customer;
    if (c) counts[c] = (counts[c] || 0) + 1;
  });
  currentCustomer = Object.entries(counts).sort((a,b) => b[1]-a[1])[0]?.[0] || null;
  if (!currentCustomer) { jobInfo = {}; return; }
  try {
    const res = await fetch(
      `${CONFIG.WORKER_URL}/jobinfo/${encodeURIComponent(currentCustomer)}`,
      { headers: siteApiHeaders() }
    );
    if (!res.ok) throw new Error(`Could not load job info (${res.status})`);
    jobInfo = await res.json();
    jobInfoLoaded = true;
  } catch(e) {
    console.error('Failed to load job info', e);
    jobInfo = {};
  }

  const el = document.getElementById('customer-display');
  if (!el) return;
  if (currentCustomer === null || currentCustomer === undefined || currentCustomer === '') return;
  if (   el.textContent = currentCustomer || '—');
  
}

function jobInfoCoversSelectedServers() {
  if (!jobInfoLoaded) return false;
  const recordedServers = String(jobInfo.servers || '')
    .split(',')
    .map(server => server.trim())
    .filter(Boolean);
  const selectedServers = new Set(servers.map(server => String(server).trim()));
  return recordedServers.every(server => selectedServers.has(server));
}

async function saveJobInfo({ silent = false, lastCalibrated = null } = {}) {
  if (historicalRunId) return;
  if (silent && !jobInfoCoversSelectedServers()) return;
  if (!currentCustomer) {
    if (!silent) {
      alert('No customer assigned to these servers. Set a customer in the Servers panel first.');
    }
    return;
  }
  let editorToken = siteAuth.token();
  if (!editorToken && silent) return;
  if (!editorToken) {
    try { editorToken = await siteReady; } catch (_) { return; }
  }

  const get = (id, key) => {
    const el = document.getElementById(id);
    return el ? (el.value.trim() || null) : (jobInfo[key] ?? null);
  };
  const getNum = (id, key) => {
    const el = document.getElementById(id);
    if (!el) return jobInfo[key] ?? null;
    const value = parseInt(el.value, 10);
    return Number.isNaN(value) ? null : value;
  };
  const active  = getCalibrationSensors().filter(s => !isSensorDisabled(s));
  const meters  = detectMeters();
  const hardware = detectHardware();
  const versions = [...new Set(servers.map(s => serverMeta[s]?.version).filter(Boolean))];
  const body = {
    id:             jobInfo.id ?? null,
    customer:        currentCustomer,
    job_name:        get('ji-job-name', 'job_name') || currentCustomer,
    servers:         servers.join(', '),
    sensors:         active.length || null,
    meters:          meters.join(', '),
    o2:              detectO2Count(),
    server_version:  versions.join(', ') || null,
    hardware:        hardware !== '—' ? hardware : null,
    num_tech:        getNum('ji-num-tech', 'num_tech'),
    active:          1,
    estimated_days:  getNum('ji-estimated-days', 'estimated_days'),
    site_address:    get('ji-site-address', 'site_address'),
    offsites:        get('ji-offsites', 'offsites'),
    main_contact:    get('ji-main-contact', 'main_contact'),
    other_contacts:  get('ji-other-contacts', 'other_contacts'),
    contact_notes:   get('ji-contact-notes', 'contact_notes'),
    vpn_works:       get('ji-vpn', 'vpn_works'),
    airport_info:    get('ji-airport', 'airport_info'),
    emerald_aisle:   get('ji-emerald', 'emerald_aisle'),
    prev_hotel:      get('ji-hotel', 'prev_hotel'),
    hotel_comments:  get('ji-hotel-comments', 'hotel_comments'),
    restaurants:     get('ji-restaurants', 'restaurants'),
    report:          get('ji-report', 'report'),
    credentials:     get('ji-credentials', 'credentials'),
    comments:        get('ji-comments', 'comments'),
    other_notes:     get('ji-other', 'other_notes'),
    primary_tech:    get('ji-primary-tech', 'primary_tech'),
  };
  if (lastCalibrated) body.last_calibrated = lastCalibrated;

  try {
    const res = await fetch(`${CONFIG.WORKER_URL}/jobinfo`, {
      method: 'POST',
      headers: siteApiHeaders({
        'Content-Type': 'application/json',
        'X-Editor-Token': editorToken,
      }),
      body: JSON.stringify(body),
    });
    console.log('Saved job info');
    if (!res.ok) throw new Error(await res.text());
    if (lastCalibrated) jobInfo.last_calibrated = lastCalibrated;
    const el = document.getElementById('ji-save-status');
    if (el) {
      el.textContent = `Saved ${new Date().toLocaleTimeString()}`;
      setTimeout(() => { if (el) el.textContent = ''; }, 3000);
    }
  } catch(e) {
    if (e.message.includes('401') || e.message.includes('403')) sessionStorage.removeItem('cal_site_token');
    if (!silent) alert(e.message.includes('401') || e.message.includes('403')
      ? 'Site password was rejected. Please reload and try again.'
      : 'Failed to save job info');
    console.error(e);
  }
}

 // Helper: set input value only if element exists and value is non-null
  const setVal = (id, val) => {
  const el = document.getElementById(id);
  if (!el) return;
  if (val === null || val === undefined || val === '') return;
  if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') {
    el.value = val;
  } else {
    el.textContent = val;
  }
};

function buildJobInfoTab() {
  const active   = getCalibrationSensors().filter(s => !isSensorDisabled(s));
  const meters   = detectMeters();
  const hardware = detectHardware();
  const warning  = getCustomerWarning();
  const versions = [...new Set(servers.map(s => serverMeta[s]?.version).filter(Boolean))];
  const o2count  = detectO2Count();

  // Warning banner
  const warnEl = document.getElementById('ji-warning');
  if (warnEl) {
    warnEl.textContent = warning || '';
    warnEl.style.display = warning ? 'block' : 'none';
  }

 

  // Auto-detected fields — always overwrite with fresh values
  setVal('ji-servers',        servers.join(', ') || '—');
  setVal('ji-sensor-count',   active.length);
  setVal('ji-hardware',       hardware !== '—' ? hardware : '');
  setVal('ji-server-version', versions.join(', '));
  setVal('ji-meters',         meters.join(', '));
  setVal('ji-o2',             o2count || 0);
  setVal('ji-last-calibrated', jobInfo.last_calibrated || '—');
  setVal('ji-customer-display', currentCustomer || '—');

  // Meter flags
  setVal('ji-re',  'TRUE');
  setVal('ji-hu',  meters.includes('HU')  ? 'TRUE' : 'FALSE');
  setVal('ji-co2', meters.includes('CO2') ? 'TRUE' : 'FALSE');
  setVal('ji-dp',  meters.includes('DP')  ? 'TRUE' : 'FALSE');

  // Manual / stored fields — populate from jobInfo
  setVal('ji-job-name',       jobInfo.job_name);
  setVal('ji-num-tech',       jobInfo.num_tech);
  setVal('ji-calendar-status', jobInfo.status);
  setVal('ji-estimated-days', jobInfo.estimated_days);
  const scheduleDates = jobInfo.scheduled_start_date
    ? (jobInfo.scheduled_start_date === jobInfo.scheduled_end_date
      ? jobInfo.scheduled_start_date
      : `${jobInfo.scheduled_start_date} – ${jobInfo.scheduled_end_date}`)
    : null;
  setVal('ji-scheduled-dates', scheduleDates);
  setVal('ji-scheduled-with-display', jobInfo.scheduled_with);
  setVal('ji-site-address',   jobInfo.site_address);
  setVal('ji-offsites',       jobInfo.offsites);
  setVal('ji-main-contact',   jobInfo.main_contact);
  setVal('ji-other-contacts', jobInfo.other_contacts);
  setVal('ji-contact-notes',  jobInfo.contact_notes);
  updateJobInfoContactLinks();
  setVal('ji-vpn',            jobInfo.vpn_works);
  setVal('ji-airport',        jobInfo.airport_info);
  setVal('ji-emerald',        jobInfo.emerald_aisle);
  setVal('ji-hotel',          jobInfo.prev_hotel);
  setVal('ji-hotel-comments', jobInfo.hotel_comments);
  setVal('ji-restaurants',    jobInfo.restaurants);
  setVal('ji-report',         jobInfo.report);
  setVal('ji-credentials',    jobInfo.credentials);
  setVal('ji-comments',       jobInfo.comments);
  updateJobInfoUrlLinks();
  setVal('ji-other',          jobInfo.other_notes);
  setVal('ji-primary-tech',   jobInfo.primary_tech);
  // The calibration map is a separate dashboard view next to Job Info.
}

function buildCalibrationMapHTML() {
  return `<section class="calibration-map-panel" aria-labelledby="calibration-map-title">
      <div class="map-panel-heading">
        <div><h2 id="calibration-map-title">Calibration map</h2><p>Mapped sensor locations for the currently selected servers. Use the popup pages to review every AP at a location.</p></div>
        <div class="map-actions"><span id="calibration-map-status" role="status">Loading AP locations…</span><span id="calibration-map-main-site-action">${assignMainSiteButtonHtml()}</span><button id="calibration-map-geocode" type="button" hidden>Map saved addresses</button><button id="calibration-map-refresh" type="button">Refresh</button><button id="calibration-map-worklist-toggle" type="button" aria-controls="calibration-map-footer" aria-expanded="false" hidden>Show AP list</button><button id="calibration-map-fullscreen" type="button" aria-controls="calibration-map-view" title="Press Esc to exit fullscreen">Fullscreen</button></div>
      </div>
      <div class="calibration-map-search" id="calibration-map-search">
        <input class="map-ap-search" type="search" placeholder="${historicalRunId ? 'Search mapped APs' : 'Search mapped APs, sensors, or zones'}" aria-label="${historicalRunId ? 'Search mapped APs' : 'Search mapped APs, sensors, or zones'}" autocomplete="off">
        <button type="button" disabled>Zoom to matches</button>
        <span role="status"></span>
      </div>
      <div id="calibration-map" class="isensix-map" role="application" aria-label="Calibration map for selected servers"></div>
      <div class="map-legend" role="group" aria-label="Map legend">
        <span><i class="map-legend-marker map-status-complete"></i>Complete</span>
        <span><i class="map-legend-marker map-status-complete-with-exceptions"></i>Complete with exceptions</span>
        <span><i class="map-legend-marker map-status-in-progress"></i>In progress</span>
        <span><i class="map-legend-marker map-status-pending"></i>Awaiting calibration</span>
        <span><i class="map-legend-marker map-legend-estimate"></i>Address estimate</span>
        <span>Marker size represents sensors</span>
        <div class="map-grouping" id="calibration-map-grouping" title="Zoom in to see nearby pins separately.">
          <label for="calibration-map-group-meters">Grouping distance</label>
          <input id="calibration-map-group-meters" type="range" min="10" max="250" step="5" value="75">
          <output for="calibration-map-group-meters">75 m</output>
        </div>
      </div>
      <div id="calibration-map-footer">
        <div id="calibration-map-list" class="map-details"></div>
        <p class="map-attribution-note">Address-based points are estimates. GPS coordinates are used when available.</p>
      </div>
    </section>`;
}

function resizeCalibrationMap() {
  requestAnimationFrame(() => calibrationMapController?.map.invalidateSize({ animate: false }));
}

function calibrationMapDataUrl(serverQuery) {
  const cutoff = getCutoff();
  // Stored calibration times are local wall-clock values, as are the dashboard's comparisons.
  const localCutoff = new Date(cutoff.getTime() - cutoff.getTimezoneOffset() * 60_000)
    .toISOString().slice(0, 23);
  return `${CONFIG.WORKER_URL}/map/ap-locations${serverQuery}&calibrated_since=${encodeURIComponent(localCutoff)}`;
}

function bindCalibrationMapFullscreen(view, panel) {
  const fullscreenButton = panel.querySelector('#calibration-map-fullscreen');
  const listButton = panel.querySelector('#calibration-map-worklist-toggle');
  const footer = panel.querySelector('#calibration-map-footer');

  function setListVisible(visible) {
    footer.hidden = !visible;
    listButton.setAttribute('aria-expanded', String(visible));
    listButton.textContent = visible ? 'Hide AP list' : 'Show AP list';
    resizeCalibrationMap();
  }

  function syncFullscreen() {
    const fullscreen = document.fullscreenElement === view;
    fullscreenButton.textContent = fullscreen ? 'Exit fullscreen' : 'Fullscreen';
    listButton.hidden = !fullscreen;
    setListVisible(!fullscreen);
    // A native fullscreen element only displays its own descendants.
    for (const modal of [apLocationModal, zoneDetailModal, document.getElementById('exception-modal')]) {
      if (!modal) continue;
      const parent = fullscreen ? view : modal === apLocationModal ? apLocationModalHome : document.body;
      if (modal.parentElement !== parent) {
        const focused = modal.contains(document.activeElement) ? document.activeElement : null;
        parent.append(modal);
        focused?.focus({ preventScroll: true });
      }
    }
  }

  fullscreenButton.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement === view) await document.exitFullscreen();
      else await view.requestFullscreen();
    } catch {
      panel.querySelector('#calibration-map-status').textContent = 'Fullscreen is unavailable in this browser window.';
    }
  });
  listButton.addEventListener('click', () => setListVisible(footer.hidden));
  view.addEventListener('fullscreenchange', syncFullscreen);
  if (document.fullscreenElement === view) syncFullscreen();
  return () => view.removeEventListener('fullscreenchange', syncFullscreen);
}

let unbindCalibrationMapFullscreen = null;

function mountCalibrationMap() {
  const view = document.getElementById('calibration-map-view');
  if (!view || !window.IsensixMap) return;
  const serverQuery = servers.length
    ? `?servers=${servers.map(server => encodeURIComponent(server)).join(',')}`
    : '?servers=__none__';
  const key = servers.join('\u0000');
  if (calibrationMapController && calibrationMapKey === key) {
    document.getElementById('calibration-map-main-site-action').innerHTML = assignMainSiteButtonHtml();
    calibrationMapController.refresh(true);
    return;
  }
  calibrationMapController?.map?.remove();
  unbindCalibrationMapFullscreen?.();
  view.querySelector('.calibration-map-panel')?.remove();
  view.insertAdjacentHTML('afterbegin', buildCalibrationMapHTML());
  unbindCalibrationMapFullscreen = bindCalibrationMapFullscreen(view, view.firstElementChild);
  const container = document.getElementById('calibration-map');
  if (!container) return;
  calibrationMapController = window.IsensixMap.mount({
    container: 'calibration-map',
    status: 'calibration-map-status',
    list: 'calibration-map-list',
    refresh: 'calibration-map-refresh',
    geocode: 'calibration-map-geocode',
    grouping: 'calibration-map-grouping',
    mappedSearch: 'calibration-map-search',
    jobName: jobInfo.job_name || currentCustomer || '',
    mainSiteAddress: getMainSiteAddressForServer,
    dataUrl: () => calibrationMapDataUrl(serverQuery),
    rollingDays: () => CONFIG.ROLLING_DAYS,
    onApPinsSaved: rows => Promise.all([...new Set(rows.map(row => String(row.server)))].map(loadApLocations)),
    onViewSensors: historicalRunId ? null : openMapSensorDetails,
    fetchApSensors: historicalRunId ? null : fetchMapApSensors,
    onEditAp: async (row, destinations) => {
      const server = String(row.server || '').trim();
      const accessPoint = String(row.access_point || '').trim();
      if (!server || !accessPoint || /^no access point$/i.test(accessPoint)) return;
      await loadApLocations(server);
      openApLocationEditor(server, accessPoint, destinations);
    },
  });
  calibrationMapKey = key;
}

function buildJobInfoHTML() {
  const techOptions = CONFIG.TECHNICIANS
    .map(t => `<option value="${t}">${t}</option>`)
    .join('');

  const inp  = (id, placeholder='') =>
    `<input type="text" id="${id}" placeholder="${placeholder}" style="width:100%;"/>`;
  const num  = (id, placeholder='') =>
    `<input type="number" id="${id}" placeholder="${placeholder}" style="width:120px;" min="0"/>`;
  const ta   = (id, rows=2) =>
    `<textarea id="${id}" rows="${rows}" style="width:100%;"></textarea>`;
  const sel  = (id, options) =>
    `<select id="${id}" style="width:100%;">${options}</select>`;
  const dl   = (id, listId, options, placeholder='') =>
    `<input type="text" id="${id}" list="${listId}" placeholder="${placeholder}" style="width:100%;">
     <datalist id="${listId}">${options.map(o=>`<option value="${o}"></option>`).join('')}</datalist>`;

  // Section header helper
  const section = label =>
    `<tr><td colspan="2" style="padding:14px 12px 4px;font-size:12px;font-weight:600;
      color:var(--text-primary);text-transform:uppercase;letter-spacing:0.06em;
      border-bottom:0.5px solid var(--border);">${label}</td></tr>`;

  // Row helper: label + single input cell
  const row = (label, inputHtml, note='') =>
    `<tr>
      <td class="ji-label">${label}</td>
      <td class="ji-input">
        ${inputHtml}
        ${note ? `<div style="font-size:10px;color:var(--text-muted);margin-top:2px;">${note}</div>` : ''}
      </td>
    </tr>`;

  const contactRow = (label, id, inputHtml) =>
    row(label, `<div class="ji-contact-control">${inputHtml}<div id="${id}-email-links" class="ji-contact-links" hidden></div></div>`);

  const urlRow = (label, id, inputHtml) =>
    row(label, `<div class="ji-url-control">${inputHtml}<div id="${id}-url-links" class="ji-url-links" hidden></div></div>`);

  // Read-only display row (for auto fields that shouldn't be edited)
  const roRow = (label, id, note='') =>
    `<tr>
      <td class="ji-label">${label}</td>
      <td class="ji-input">
        <span id="${id}" style="font-size:12px;color:var(--text-primary);">—</span>
        ${note ? `<span style="font-size:10px;color:var(--text-muted);margin-left:6px;">${note}</span>` : ''}
      </td>
    </tr>`;

  return `
    <div id="ji-warning" style="display:none;background:rgba(196,122,26,0.15);
      border:0.5px solid var(--accent-orange);border-radius:var(--radius-md);
      padding:10px 14px;margin-bottom:12px;font-size:12px;color:var(--accent-orange);"></div>

    <table class="ji-table">
      <thead><tr>
        <th style="width:180px;">Field</th>
        <th>Value</th>
      </tr></thead>
      <tbody>

        ${section('Identity')}
        ${roRow('Customer',      'ji-customer-display', 'Set in Servers panel')}
        ${roRow('Last calibrated', 'ji-last-calibrated')}
        ${row('Job name',        inp('ji-job-name'))}
        ${row('Primary tech',    sel('ji-primary-tech',
          `<option value="">Select...</option>${techOptions}`))}
        ${section('Scheduling')}
        ${roRow('Calendar status', 'ji-calendar-status', 'Managed from the calendar')}
        ${roRow('Scheduled dates', 'ji-scheduled-dates', 'Managed from the calendar')}
        ${roRow('Scheduled with', 'ji-scheduled-with-display', 'Managed from calendar assignments')}
        ${row('# Technicians',   num('ji-num-tech'))}
        ${row('Estimated days',  num('ji-estimated-days'))}

        ${section('Equipment — auto-detected from sensor data')}
        ${roRow('Servers',       'ji-servers')}
        ${roRow('Sensor count',  'ji-sensor-count')}
        ${roRow('Hardware',      'ji-hardware')}
        ${roRow('Server version','ji-server-version')}
        ${roRow('Meters needed', 'ji-meters')}
       <!-- ${roRow('RE',            'ji-re')} -->
      <!--${roRow('HU',            'ji-hu')} -->
       <!-- ${roRow('CO2',           'ji-co2')} -->
       <!-- ${roRow('DP',            'ji-dp')} -->
        ${row('O2 sensors',      num('ji-o2'), 'Auto-detected; override if needed')}

        ${section('Location')}
        ${row('Main site address', inp('ji-site-address'))}
        ${urlRow('Offsites',       'ji-offsites', inp('ji-offsites'))}

        ${section('Travel')}
        ${row('VPN works?',      dl('ji-vpn',     'ji-vpn-dl',     ['Yes','No']))}
        ${row('Airport info',    inp('ji-airport'))}
        ${row('Emerald Aisle?',  dl('ji-emerald', 'ji-emerald-dl', ['Yes','No']))}
        ${row('Previous hotel',  inp('ji-hotel'))}
        ${row('Hotel comments',  ta('ji-hotel-comments'))}
        ${row('Restaurants & Attractions',     ta('ji-restaurants'))}

        ${section('Contacts')}
        ${contactRow('Main contact',   'ji-main-contact',   inp('ji-main-contact',   'Name, phone, email'))}
        ${contactRow('Other contacts', 'ji-other-contacts', ta('ji-other-contacts'))}
        ${contactRow('Contact notes',  'ji-contact-notes',  ta('ji-contact-notes'))}
        ${row('Credentials',     dl('ji-credentials', 'ji-cred-dl',
          ['None','Vendormate','Symplr','Green Security','IntelliCentrics']))}

        ${section('Documentation')}
        ${urlRow('Comments',      'ji-comments', ta('ji-comments', 3))}
        ${row('Report',          ta('ji-report',   3))}
        ${row('Other notes',     ta('ji-other',    2))}

      </tbody>
    </table>

    <div class="job-info-actions" style="display:flex;gap:10px;align-items:center;padding:14px 9px 9px;">
      ${historicalRunId ? '<span style="font-size:12px;color:var(--text-muted);">Historical run · read-only</span>' : '<button class="primary" onclick="saveJobInfo()">Save job info</button>'}
      <a href="jobs.html?job=${encodeURIComponent(currentCustomer || '')}" target="_blank" rel="noopener noreferrer" style="color:var(--accent-light-blue);font-size:12px;">Open full job record</a>
      <span id="ji-save-status" style="font-size:14px;color:var(--accent-green);font-weight:600;"></span>
      <button class="nav-btn job-info-about-button" type="button" onclick="showPage('resources')"><i class="ti ti-books"></i> Help &amp; Resources</button>
    </div>`;
}

//================================= END JOB INFO STUFF =====================================









// A targeted confetti function
function fireConfettiFromElement(elementSelector, particleCount = 150) {
  const element = document.querySelector(elementSelector);
  
  if (!element) {
    console.error(`Element ${elementSelector} not found.`);
    return;
  }

  // Get the element's exact size and position on the screen
  const rect = element.getBoundingClientRect();

  //Calculate the exact center of the element in pixels
  const xCenter = rect.left + (rect.width / 2);
  const yCenter = rect.top + (rect.height / 2);

  // Convert those pixels into percentages (0 to 1) for the confetti library
  const xRelative = (xCenter / window.innerWidth)-0.035; // Adjusted to fire slightly left of center
  const yRelative = yCenter / window.innerHeight;

  // Fire the confetti using the newly calculated relative coordinates
  confetti({
    particleCount,
    spread: 40,
    origin: { x: xRelative, y: yRelative },
    zIndex: 9999,
    ticks: 400,
    colors: ['#5a9e2f', '#e8e8f0', '#2a2a38'] // Matching SVG colors
  });
}


// Image lightbox functionality =========================================
function setupImageLightboxes() {
    const modal = document.getElementById('image-modal');
    const modalImg = document.getElementById('modal-image-content');
    const closeBtn = document.querySelector('.close-modal');
    
    // Find all images that we want to be clickable
    const thumbnails = document.querySelectorAll('.clickable-thumbnail');

    // 1. Open modal on thumbnail click
    thumbnails.forEach(img => {
        img.addEventListener('click', function() {
            modal.style.display = 'flex'; // Use flex to center the content
            
            // Set the full-res image source. 
            // If your thumbnails and high-res are the same file, just use this.src.
            // If you have separate high-res files, you could use a data attribute like this.dataset.highres
            modalImg.src = this.src; 
            modalImg.alt = this.alt;
        });
    });

    // 2. Close modal on the "X" click
    closeBtn.addEventListener('click', function() {
        modal.style.display = 'none';
        modalImg.src = ''; // Clear memory
    });

    // 3. Close modal if user clicks anywhere outside the image (on the dark background)
    modal.addEventListener('click', function(event) {
        if (event.target === modal) {
            modal.style.display = 'none';
            modalImg.src = '';
        }
    });
}

//call this function after DOM has loaded
document.addEventListener('DOMContentLoaded', setupImageLightboxes);



/* ─── Init ──────────────────────────────────────────────── */
const serverInput = document.getElementById('server-input');

serverInput.addEventListener('keydown', e => { if (e.key === 'Enter') addServer(); });

// Listen for clicks on the datalist suggestions
serverInput.addEventListener('input', function() {
    // If the input contains " - ", it means they clicked a generated suggestion
    if (this.value.includes(' - ')) {
        addServer();
        this.value = ''; 
    }
});

document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    switchTab(btn.dataset.tab);
    if (btn.dataset.tab === 'map') calibrationMapController?.mapSavedAddresses();
  });
});

const metrics = document.getElementById('metrics');
metrics.addEventListener('click', e => {
  const card = e.target.closest('.metric-card[data-tab]');
  if (card) switchTab(card.dataset.tab);
});
metrics.addEventListener('keydown', e => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const card = e.target.closest('.metric-card[data-tab]');
  if (!card) return;
  e.preventDefault();
  switchTab(card.dataset.tab);
});

const serverTags = document.getElementById('server-tags');
serverTags.addEventListener('click', event => {
  const removeButton = event.target.closest('[data-remove-server]');
  if (removeButton) {
    removeServer(removeButton.dataset.removeServer);
    return;
  }
  const tag = event.target.closest('[data-server-overview]');
  if (tag) openServerOverview(tag.dataset.serverOverview);
});

document.getElementById('active-calibrations-trigger')?.addEventListener('click', () => toggleActiveCalibrationPopover());
document.getElementById('active-calibrations-popover')?.addEventListener('click', event => {
  const jobButton = event.target.closest('[data-load-active-job]');
  if (jobButton) loadActiveCalibrationJob(jobButton.dataset.loadActiveJob);
});
document.addEventListener('click', event => {
  const wrapper = document.getElementById('active-calibrations');
  if (activeCalibrationPopoverOpen && wrapper && !wrapper.contains(event.target)) toggleActiveCalibrationPopover(false);
});

const serverOverviewModal = document.getElementById('server-overview-modal');
document.getElementById('server-overview-close')?.addEventListener('click', closeServerOverview);
serverOverviewModal?.addEventListener('click', event => {
  const serverApTrigger = event.target.closest('[data-server-ap-detail]');
  if (serverApTrigger) {
    rememberServerOverviewScrollPosition();
    activeServerApDetails = serverApTrigger.dataset.serverApDetail;
    if (activeServerOverview) {
      renderServerOverview(activeServerOverview);
      scrollToServerOverviewDetail();
    }
    return;
  }
  if (event.target.closest('[data-server-ap-detail-close]')) {
    activeServerApDetails = null;
    if (activeServerOverview) {
      renderServerOverview(activeServerOverview);
      restoreServerOverviewScrollPosition();
    }
    return;
  }
  const apEdit = event.target.closest('[data-ap-edit]');
  if (apEdit) {
    openApLocationEditor(apEdit.dataset.apServer, apEdit.dataset.apEdit);
    return;
  }
  const apSave = event.target.closest('[data-ap-save]');
  if (apSave) {
    const accessPoint = apSave.dataset.apSave;
    const input = apSave.closest('tr')?.querySelector('[data-ap-address]');
    if (!accessPoint || !input || !activeServerOverview) return;
    apSave.disabled = true;
    saveApLocation(activeServerOverview, accessPoint, input.value)
      .then(() => renderServerOverview(activeServerOverview))
      .catch(error => {
        console.error(error);
        alert('Could not save the AP address.');
      })
      .finally(() => { apSave.disabled = false; });
    return;
  }
  const typeTrigger = event.target.closest('[data-server-type-detail]');
  if (typeTrigger) {
    rememberServerOverviewScrollPosition();
    activeServerTypeDetails = typeTrigger.dataset.serverTypeDetail;
    if (activeServerOverview) {
      renderServerOverview(activeServerOverview);
      scrollToServerOverviewDetail();
    }
    return;
  }
  if (event.target.closest('[data-type-detail-close]')) {
    activeServerTypeDetails = null;
    if (activeServerOverview) {
      renderServerOverview(activeServerOverview);
      restoreServerOverviewScrollPosition();
    }
    return;
  }
  const zoneTrigger = event.target.closest('[data-server-zone-detail]');
  if (zoneTrigger) {
    rememberServerOverviewScrollPosition();
    activeServerZoneDetails = zoneTrigger.dataset.serverZoneDetail;
    if (activeServerOverview) {
      renderServerOverview(activeServerOverview);
      scrollToServerOverviewDetail();
    }
    return;
  }
  if (event.target.closest('[data-zone-detail-close]')) {
    activeServerZoneDetails = null;
    if (activeServerOverview) {
      renderServerOverview(activeServerOverview);
      restoreServerOverviewScrollPosition();
    }
    return;
  }
  const sortButton = event.target.closest('[data-overview-sort]');
  if (sortButton) {
    sortServerOverviewTable(sortButton.dataset.overviewSection, sortButton.dataset.overviewSort);
    return;
  }
  if (event.target === serverOverviewModal) closeServerOverview();
});
document.getElementById('table-area')?.addEventListener('click', event => {
  const apMap = event.target.closest('[data-ap-view-map]');
  if (apMap) {
    switchTab('map');
    calibrationMapController?.showApOnMap(apMap.dataset.apServer, apMap.dataset.apViewMap);
    return;
  }
  const apTrigger = event.target.closest('[data-ap-detail]');
  if (apTrigger) {
    openApDetails(apTrigger.dataset.apDetail, apTrigger.dataset.apServer ?? null);
    return;
  }
  const apEdit = event.target.closest('[data-ap-edit]');
  if (apEdit) {
    openApLocationEditor(apEdit.dataset.apServer, apEdit.dataset.apEdit);
    return;
  }
  const apSave = event.target.closest('[data-ap-save]');
  if (apSave) {
    const accessPoint = apSave.dataset.apSave;
    const server = apSave.dataset.apServer;
    const input = apSave.closest('tr')?.querySelector('[data-ap-address]');
    if (!accessPoint || !server || !input) return;
    apSave.disabled = true;
    saveApLocation(server, accessPoint, input.value)
      .then(() => renderTable())
      .catch(error => {
        console.error(error);
        alert('Could not save the AP address.');
      })
      .finally(() => { apSave.disabled = false; });
    return;
  }
  const typeTrigger = event.target.closest('[data-type-detail]');
  if (typeTrigger) {
    openTypeDetails(typeTrigger.dataset.typeDetail);
    return;
  }
  const zoneTrigger = event.target.closest('[data-zone-detail]');
  if (zoneTrigger) {
    openZoneDetails(zoneTrigger.dataset.zoneDetail, zoneTrigger.dataset.zoneServer ?? null);
  }
});
const zoneDetailModal = document.getElementById('zone-detail-modal');
document.addEventListener('input', event => {
  if (event.target.matches('[data-sensor-detail-search]')) filterSensorDetailRows(event.target);
});
document.getElementById('zone-detail-close')?.addEventListener('click', closeZoneDetails);
zoneDetailModal?.addEventListener('click', event => {
  if (event.target.closest('[data-zone-detail-close]')) {
    closeZoneDetails();
    return;
  }
  if (event.target.closest('[data-ap-detail-close]')) {
    closeZoneDetails();
    return;
  }
if (event.target === zoneDetailModal) closeZoneDetails();
});
const typeDetailModal = document.getElementById('type-detail-modal');
document.getElementById('type-detail-close')?.addEventListener('click', closeTypeDetails);
typeDetailModal?.addEventListener('click', event => {
  if (event.target.closest('[data-type-detail-close]')) {
    closeTypeDetails();
    return;
  }
  if (event.target === typeDetailModal) closeTypeDetails();
});
const apLocationModal = document.getElementById('ap-location-modal');
const apLocationModalHome = apLocationModal.parentElement;
const apMainSiteDialog = document.getElementById('ap-main-site-dialog');
const apMainSiteCancel = document.getElementById('ap-main-site-cancel');
document.getElementById('ap-main-site-form').addEventListener('submit', saveMainSiteApAssignment);
apMainSiteCancel.addEventListener('click', () => apMainSiteDialog.close());
apMainSiteDialog.addEventListener('cancel', event => {
  if (apMainSiteCancel.disabled) event.preventDefault();
});
document.getElementById('ap-location-close')?.addEventListener('click', closeApLocationEditor);
document.getElementById('ap-location-cancel')?.addEventListener('click', closeApLocationEditor);
document.getElementById('ap-location-form')?.addEventListener('submit', submitApLocationEditor);
document.getElementById('ap-use-main-site-address')?.addEventListener('click', useMainSiteAddress);
document.getElementById('ap-use-current-location')?.addEventListener('click', captureCurrentLocation);
document.getElementById('ap-pick-on-map')?.addEventListener('click', pickApLocationOnMap);
document.getElementById('ap-location-destination')?.addEventListener('change', event => {
  if (event.target.value === '') return;
  const destination = activeApLocationEdit?.destinations[Number(event.target.value)];
  if (destination) openApLocationMap(null, destination);
});
document.getElementById('ap-clear-current-location')?.addEventListener('click', clearCurrentLocation);
apLocationModal?.addEventListener('click', event => {
  if (event.target === apLocationModal) closeApLocationEditor();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && apLocationModal && !apLocationModal.hidden) {
    closeApLocationEditor();
    return;
  }
  if (event.key === 'Escape' && typeDetailModal && !typeDetailModal.hidden) {
    closeTypeDetails();
    return;
  }
  if (event.key === 'Escape' && zoneDetailModal && !zoneDetailModal.hidden) {
    closeZoneDetails();
    return;
  }
  if (event.key === 'Escape' && activeServerOverview) closeServerOverview();
});

initializeDashboardAnnouncements();
renderServerTags();
const requestedJob = new URLSearchParams(location.search).get('load_job');
if (requestedJob) {
  siteReady.then(async () => {
    try {
      const response = await fetch(`${CONFIG.WORKER_URL}/jobinfo/${encodeURIComponent(requestedJob)}`, { headers: siteApiHeaders() });
      if (!response.ok) throw new Error('Unable to load the job record');
      const job = await response.json();
      const jobServers = [...new Set(String(job.servers || '').split(',').map(value => value.trim()).filter(Boolean))];
      if (!jobServers.length) throw new Error('This job has no associated servers');
      servers = jobServers;
      saveServers();
      renderServerTags();
      await loadData();
      const notice = document.createElement('div');
      notice.id = 'loaded-job-notice';
      notice.textContent = `Loaded job: ${job.job_name || requestedJob}`;
      notice.setAttribute('role', 'status');
      document.getElementById('server-tags')?.before(notice);
      const url = new URL(location.href);
      url.searchParams.delete('load_job');
      history.replaceState(null, '', url);
    } catch (error) {
      alert(`Could not load ${requestedJob}: ${error.message}`);
      if (servers.length) await loadData();
      else { showEmpty(true); renderMetrics(); }
    }
  }).catch(error => console.error(error));
} else if (servers.length > 0) siteReady.then(() => loadData()).catch(error => console.error(error));
else { showEmpty(true); renderMetrics(); }
