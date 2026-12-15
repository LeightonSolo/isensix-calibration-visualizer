/** Powers the Jobs directory, analytics views, filters, CSV export, drawer, and authenticated Job Info editor. */
(function () {
  'use strict';

  const SOFTWARE_FAMILIES = ['ARMS', 'G2.0', 'G2.1', 'G3.0'];
  const state = {
    jobs: [], stats: null, events: [], assignments: [], filtered: [], view: 'directory',
    sortKey: 'job_name', sortDir: 1, preset: 'all',
    columnWidths: {},
    selected: null, editing: false, dirty: false, pendingAction: null, serverMeta: {}, cmsUnassigned: null, cmsSensorHistory: [], mapController: null,
    initialJob: new URLSearchParams(location.search).get('job'), initialJobOpened: false,
  };

  const columns = {
    planning: [
      ['job_name', 'Job'], ['servers', 'Servers'], ['last_calibrated', 'Last calibrated'],
      ['status', 'Calendar status'], ['scheduled_start_date', 'Scheduled start'], ['scheduled_end_date', 'Scheduled end'],
      ['sensors', 'Sensors'], ['num_tech', 'Techs'], ['o2', 'O₂'], ['primary_tech', 'Primary tech'], ['main_contact', 'Main contact'], ['other_contacts', 'Other contacts'],
      ['contact_notes', 'Contact notes'], ['scheduled_with', 'Scheduled with'], ['hardware', 'Hardware'], ['location', 'Location'],
    ],
    equipment: [
      ['job_name', 'Job'], ['servers', 'Servers'], ['sensors', 'Sensors'], ['meters', 'Meters'],
      ['o2', 'O₂'], ['hardware', 'Hardware'], ['server_version', 'Software'], ['vpn_works', 'VPN'],
      ['last_calibrated', 'Last calibrated'],
    ],
    travel: [
      ['job_name', 'Job'], ['location', 'Location'], ['site_address', 'Main address'], ['offsites', 'Offsites'],
      ['airport_info', 'Airport'], ['emerald_aisle', 'Emerald Aisle'], ['prev_hotel', 'Previous hotel'], ['hotel_comments', 'Hotel comments'], ['restaurants', 'Restaurants and attractions'],
      ['vpn_works', 'VPN'], ['scheduled_with', 'Technicians'],
    ],
    all: [
      ['job_name', 'Job'], ['servers', 'Servers'],
      ['last_calibrated', 'Last calibrated'], ['status', 'Calendar status'],
      ['scheduled_start_date', 'Scheduled start'], ['scheduled_end_date', 'Scheduled end'],
      ['sensors', 'Sensors'], ['num_tech', 'Techs'], ['meters', 'Meters'],
      ['o2', 'O₂'], ['scheduled_with', 'Scheduled with'],
      ['primary_tech', 'Primary tech'], ['hardware', 'Hardware'], ['server_version', 'Software'],
      ['location', 'Location'], ['site_address', 'Address'], ['offsites', 'Offsites'], ['vpn_works', 'VPN'],
      ['airport_info', 'Airport'], ['emerald_aisle', 'Emerald Aisle'], ['main_contact', 'Main contact'], ['other_contacts', 'Other contacts'], ['contact_notes', 'Contact notes'],
       ['prev_hotel', 'Previous hotel'], ['hotel_comments', 'Hotel comments'], ['restaurants', 'Restaurants and attractions'],  ['customer', 'Customer'], ['updated_at', 'Updated'], ['active', 'Active?'],
    ],
  };

  const CONTACT_FIELDS = new Set(['main_contact', 'other_contacts', 'contact_notes']);

  const formSections = [
    ['Overview', [
      ['job_name', 'Job name', 'text', 'wide'], ['customer', 'Customer'],
      ['last_calibrated', 'Last calibrated', 'date', 'wide'], ['active', 'Active record', 'checkbox'],
      ['primary_tech', 'Primary technician', 'tech'],
    ], 'compact', 'overview'],
    ['Equipment', [
      ['servers', 'Servers'], ['sensors', 'Sensor count', 'number'], ['meters', 'Meters needed'],
      ['o2', 'O₂ sensors', 'number'], ['server_version', 'Software version'], ['hardware', 'Hardware', 'hardware'],
    ], 'compact', 'equipment'],
    ['Planning', [
      ['status', 'Calendar status', 'readonly'],
      ['scheduled_start_date', 'Scheduled start', 'readonly'],
      ['scheduled_end_date', 'Scheduled end', 'readonly'],
      ['scheduled_with', 'Scheduled with', 'readonly'],
      ['num_tech', 'Technicians needed', 'number'], ['estimated_days', 'Estimated days', 'number'],
    ], 'compact', 'planning'],
    ['Location', [
      ['site_address', 'Main site address', 'textarea'], ['offsites', 'Offsites', 'textarea'],
    ], '', 'location'],
    ['Contacts', [
      ['main_contact', 'Main contact', 'textarea'], ['other_contacts', 'Other contacts', 'textarea'],
      ['contact_notes', 'Contact notes', 'textarea', true],
    ], '', 'contacts'],
    ['Travel and access', [
      ['vpn_works', 'VPN works?'], ['airport_info', 'Airport information'],
      ['emerald_aisle', 'Emerald Aisle'], ['prev_hotel', 'Previous hotel'],
      ['hotel_comments', 'Hotel comments', 'textarea'], ['restaurants', 'Restaurants and attractions', 'textarea'],
      ['credentials', 'Credentials'],
    ], '', 'travel'],
    ['Documentation and notes', [
      ['report', 'Report information', 'textarea'], ['comments', 'Comments', 'textarea'],
      ['other_notes', 'Other notes', 'textarea', true],
    ], '', 'notes'],
  ];

  const $ = id => document.getElementById(id);
  const text = value => value === null || value === undefined || value === '' ? '—' : String(value);
  const escapeHtml = value => String(value ?? '').replace(/[&<>'"]/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;',
  })[char]);
  const linkifyEmailHtml = value => escapeHtml(value).replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, email =>
    `<a class="contact-email-link" href="mailto:${encodeURIComponent(email)}">${email}</a>`
  );
  const contactEmailLinksHtml = value => {
    const emails = String(value ?? '').match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [];
    const unique = [...new Map(emails.map(email => [email.toLowerCase(), email])).values()];
    return unique.map(email =>
      `<a class="contact-email-link" href="mailto:${encodeURIComponent(email)}">Email ${escapeHtml(email)}</a>`
    ).join('<span class="contact-email-separator"> · </span>');
  };

  const DEFAULT_TUNNEL_HOSTNAME = 'ics1.ca.isensix.com';
  const TUNNEL_HOSTNAMES = new Set([DEFAULT_TUNNEL_HOSTNAME, 'ics3.isensix.com']);
  const normalizeHostname = hostname => String(hostname || '').trim().toLowerCase()
    .replace(/^https?:\/\//, '').split(/[/:?#]/)[0];
  const tunnelHostname = hostname => {
    const normalized = normalizeHostname(hostname);
    return TUNNEL_HOSTNAMES.has(normalized) ? normalized : DEFAULT_TUNNEL_HOSTNAME;
  };
  const usefulMapQuery = value => {
    const normalized = String(value ?? '').trim().toLowerCase();
    return normalized.length >= 3 && !['none', 'n/a', 'na', 'unknown', 'tbd'].includes(normalized);
  };
  const mapUrl = value => usefulMapQuery(value)
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(String(value).trim())}`
    : null;
  const safeHttpUrl = value => {
    try {
      const url = new URL(String(value).trim());
      return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
    } catch (_) { return null; }
  };
  const linkifyUrlHtml = value => escapeHtml(String(value ?? '')).replace(/https?:\/\/[^\s<>'"]+/gi, raw => {
    const trailing = raw.match(/[),.;!?]+$/)?.[0] || '';
    const candidate = raw.slice(0, raw.length - trailing.length);
    const url = safeHttpUrl(candidate);
    return url
      ? `<a class="job-info-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${candidate}</a>${trailing}`
      : raw;
  });
  const serverTunnelUrl = server => {
    const serverId = String(server || '').trim();
    if (!/^\d{3}$/.test(serverId)) return null;
    const meta = state.serverMeta[serverId] || {};
    return `https://${tunnelHostname(meta.hostname)}:7${serverId}`;
  };
  const serverLinksHtml = value => {
    const servers = String(value ?? '').split(',').map(part => part.trim()).filter(Boolean);
    if (!servers.length) return escapeHtml(text(value));
    return servers.map(server => {
      const url = serverTunnelUrl(server);
      return url
        ? `<a class="server-link" href="${url}" target="_blank" rel="noopener noreferrer" title="Open Server ${escapeHtml(server)}">${escapeHtml(server)}</a>`
        : escapeHtml(server);
    }).join('<span class="server-link-separator">, </span>');
  };
  const fieldLinksHtml = (key, value) => {
    if (key === 'servers') return /(^|,)\s*\d{3}\s*(,|$)/.test(String(value ?? '')) ? serverLinksHtml(value) : '';
    if (key === 'site_address') {
      const url = mapUrl(value);
      return url ? `<a class="job-info-link" href="${url}" target="_blank" rel="noopener noreferrer">${escapeHtml(String(value).trim())}</a>` : '';
    }
    if (key === 'offsites') return /https?:\/\/[^\s<>'"]+/i.test(String(value ?? '')) ? linkifyUrlHtml(value) : '';
    return '';
  };

  function technicianTone(value) {
    const technician = CONFIG.TECHNICIANS.find(name => name.toLowerCase() === String(value ?? '').trim().toLowerCase());
    return technician ? `tone-tech-${technician.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` : '';
  }

  function fieldTone(key, value) {
    const normalized = String(value ?? '').trim().toLowerCase();
    if (key === 'o2' && Number.parseFloat(normalized.replaceAll(',', '')) > 0) return 'tone-alert';
    if (key === 'credentials' && normalized && normalized !== 'none') return 'tone-alert';
    if (key === 'hardware') {
      if (normalized.includes('mix') || (normalized.includes('arms') && normalized.includes('guardian'))) return 'tone-mix';
      if (normalized.includes('arms')) return 'tone-arms';
      if (normalized.includes('guardian')) return 'tone-guardian';
    }
    if (key === 'primary_tech') return technicianTone(value);
    return '';
  }

  function splitTechnicians(value) {
    const raw = String(value ?? '').trim();
    return raw ? raw.split(/[,;\n/&]+/).map(part => part.trim()).filter(Boolean) : [];
  }

  function scheduledTechniciansHtml(value) {
    const technicians = splitTechnicians(value);
    if (!technicians.length) return escapeHtml(text(value));
    return technicians.map(name => {
      const tone = technicianTone(name);
      return `<span class="tech-chip ${tone}">${escapeHtml(name)}</span>`;
    }).join('');
  }

  function tableTechniciansHtml(value) {
    const technicians = splitTechnicians(value);
    if (!technicians.length) return escapeHtml(text(value));
    return technicians.map(name => `<span class="table-tech-name ${technicianTone(name)}">${escapeHtml(name)}</span>`).join('<span class="table-tech-separator">, </span>');
  }

  async function api(path, options = {}) {
    await siteAuth.ensure();
    const response = await fetch(`${CONFIG.WORKER_URL}${path}`, {
      ...options,
      headers: { ...siteApiHeaders(), ...(options.headers || {}) },
    });
    if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
    return response.json();
  }

  const stateCodes = new Set([
    'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'HI', 'ID', 'IL',
    'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT',
    'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI',
    'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY', 'DC',
  ]);

  function findStateMatch(address) {
    const normalized = String(address || '').toUpperCase().trim();
    const statePattern = /\b([A-Z]{2})\b/g;
    let match;
    let fallback = null;
    let zipAdjacent = null;
    while ((match = statePattern.exec(normalized))) {
      if (!stateCodes.has(match[1])) continue;
      const afterState = normalized.slice(match.index + match[0].length);
      const hasAdjacentZip = /^\s*,?\s*\d{5}(?:-\d{4})?\b/.test(afterState);
      if (hasAdjacentZip) zipAdjacent = match;
      else fallback = match;
    }
    return zipAdjacent || fallback;
  }

  function parseState(address) {
    return findStateMatch(address)?.[1] || '';
  }

  function locationLabel(job) {
    const address = String(job.site_address || '').trim();
    if (!address) return '';
    const stateMatch = findStateMatch(address);
    if (!stateMatch) return address;

    const beforeState = address.slice(0, stateMatch.index).replace(/[\s,]+$/, '');
    const parts = beforeState.split(',').map(part => part.trim()).filter(Boolean);
    if (parts.length >= 2) return `${parts[parts.length - 1]}, ${stateMatch[1]}`;
    return address;
  }

  function formatTimestamp(value) {
    if (!value) return '—';
    const raw = String(value).trim();
    const timestamp = Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(raw) ? raw : `${raw}Z`);
    return Number.isFinite(timestamp)
      ? new Date(timestamp).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })
      : raw;
  }

  function renderCmsSyncStatus(status) {
    const timestamp = status?.status === 'success' ? status.completed_at : null;
    $('cms-sync-status').textContent = `Last pulled from CMS: ${formatTimestamp(timestamp)}`;
  }

  async function runCmsSync() {
    const tokenKey = 'cal_calendar_token';
    let calendarToken = sessionStorage.getItem(tokenKey);
    if (!calendarToken) {
      calendarToken = window.prompt('Enter the calendar/editor password to pull from CMS:')?.trim() || '';
      if (!calendarToken) return;
    }
    const button = $('cms-sync-now-btn');
    button.disabled = true;
    button.textContent = 'Pulling from CMS…';
    try {
      const response = await fetch(`${CONFIG.WORKER_URL}/admin/cms-sync`, {
        method: 'POST',
        headers: siteApiHeaders({ 'X-Calendar-Token': calendarToken }),
      });
      if (!response.ok) {
        if (response.status === 403) sessionStorage.removeItem(tokenKey);
        throw new Error(`${response.status} ${await response.text()}`);
      }
      sessionStorage.setItem(tokenKey, calendarToken);
      const result = await response.json();
      $('cms-sync-status').textContent = `Last pulled from CMS: ${formatTimestamp(new Date().toISOString())}`;
      button.textContent = `CMS pull complete (${result.serversReceived ?? 0} servers)`;
      await loadData();
    } catch (error) {
      button.textContent = 'CMS pull failed';
      showDrawerMessage(`Could not pull from CMS: ${error.message}`);
    } finally {
      button.disabled = false;
      window.setTimeout(() => { button.textContent = 'Pull from CMS now'; }, 4000);
    }
  }

  function renderCmsUnassigned(data) {
    const rows = data?.rows || [];
    const reasons = data?.reasons || [];
    const reconciliation = data?.reconciliation || { rows: [], missing_count: 0, pending_count: 0, informational_count: 0 };
    const reconciliationRows = reconciliation.rows || [];
    const reconciliationPanel = $('cms-reconciliation-panel');
    const panel = $('cms-unassigned-panel');
    reconciliationPanel.hidden = !data;
    panel.hidden = !data;
    if (!data) return;
    const statusLabels = {
      'missing-from-cms': 'Missing from latest CMS pull',
      'inactive-profile': 'Inactive CMS profile',
      'no-active-sensors': 'No active sensors',
      'awaiting-pull': 'Waiting for successful CMS pull',
    };
    $('cms-reconciliation-count').textContent = `${reconciliation.missing_count || 0} warning${Number(reconciliation.missing_count) === 1 ? '' : 's'} · ${reconciliation.pending_count || 0} pending · ${reconciliation.informational_count || 0} informational`;
    const reconciliationWarning = $('cms-reconciliation-warning');
    reconciliationWarning.hidden = Number(reconciliation.missing_count) === 0;
    reconciliationWarning.textContent = Number(reconciliation.missing_count) === 1
      ? '1 Job Info server was not present in the latest successful CMS pull. Verify the CMS record before removing it from Job Info.'
      : `${reconciliation.missing_count} Job Info servers were not present in the latest successful CMS pull. Verify the CMS records before removing them from Job Info.`;
    $('cms-reconciliation-body').innerHTML = reconciliationRows.length ? reconciliationRows.map(row => `<tr class="${row.warning ? 'needs-reason' : 'cms-informational'}">
      <td>${escapeHtml(row.job_name || 'Unknown Job Info')}</td>
      <td>${escapeHtml(row.server)}</td>
      <td>${escapeHtml(statusLabels[row.status] || row.status || 'Unknown')}${row.status === 'missing-from-cms' && !row.warning ? ' (pending verification)' : ''}</td>
      <td>${escapeHtml(row.profile || '—')}</td>
      <td>${escapeHtml(row.sensor_count ?? '0')}</td>
      <td>${escapeHtml(formatTimestamp(row.last_seen_at))}</td>
      <td>${escapeHtml(row.hostname || '—')}</td>
    </tr>`).join('') : '<tr><td colspan="7">All Job Info server assignments match active CMS servers.</td></tr>';
    $('cms-unassigned-count').textContent = `${rows.length} current · ${reasons.length} explanation${reasons.length === 1 ? '' : 's'}`;
    const unexplained = Number(data.unexplained_count) || 0;
    const warning = $('cms-unassigned-warning');
    warning.hidden = unexplained === 0;
    warning.textContent = unexplained === 1
      ? 'CMS found 1 unassigned server without an explanation.'
      : `CMS found ${unexplained} unassigned servers without an explanation.`;
    $('cms-unassigned-body').innerHTML = rows.length ? rows.map(row => `<tr class="${Number(row.needs_reason) ? 'needs-reason' : ''}">
      <td>${escapeHtml(row.name || 'Unknown CMS server')}</td>
      <td>${escapeHtml(row.server)}</td>
      <td>${escapeHtml(row.profile || '—')}</td>
      <td>${escapeHtml(row.sensor_count ?? '0')}</td>
      <td>${escapeHtml(row.comments || 'No reason recorded')}</td>
      <td>${escapeHtml(row.hostname || '—')}</td>
      <td><button type="button" data-cms-edit="${escapeHtml(row.server)}" data-cms-name="${escapeHtml(row.name || '')}" data-cms-comments="${escapeHtml(row.comments || '')}">Edit</button></td>
    </tr>`).join('') : '<tr><td colspan="7">No active CMS servers with sensors are currently unassigned to Jobs.</td></tr>';
    $('cms-reasons-body').innerHTML = reasons.length ? reasons.map(row => `<tr>
      <td>${escapeHtml(row.name || row.cms_hostname || 'Unknown CMS server')}</td>
      <td>${escapeHtml(row.server)}</td>
      <td>${escapeHtml(row.cms_profile || '—')}</td>
      <td>${escapeHtml(row.sensor_count ?? '0')}</td>
      <td>${escapeHtml(row.comments)}</td>
      <td>${Number(row.assigned_to_job) ? 'Assigned to Job Info' : Number(row.present_in_cms) ? (['A', 'N'].includes(String(row.cms_profile || '').trim().toUpperCase()) ? (Number(row.sensor_count) > 0 ? 'Unassigned in CMS' : 'No active sensors') : 'Inactive CMS profile') : 'Not in latest CMS pull'}</td>
      <td><button type="button" data-cms-edit="${escapeHtml(row.server)}" data-cms-name="${escapeHtml(row.name || '')}" data-cms-comments="${escapeHtml(row.comments || '')}">Edit</button> <button type="button" data-cms-delete="${escapeHtml(row.server)}">Delete</button></td>
    </tr>`).join('') : '<tr><td colspan="7">No saved explanations.</td></tr>';
  }

  function showReasonForm(server = '', name = '', comments = '') {
    $('cms-reason-form').hidden = false;
    $('cms-reason-form-title').textContent = server ? `Edit explanation for SID ${server}` : 'Add CMS server explanation';
    $('cms-reason-server').value = server;
    $('cms-reason-server').disabled = Boolean(server);
    $('cms-reason-name').value = name;
    $('cms-reason-comments').value = comments;
    $('cms-reason-form').scrollIntoView({ block: 'nearest' });
  }

  function hideReasonForm() {
    $('cms-reason-form').hidden = true;
    $('cms-reason-server').disabled = false;
    $('cms-reason-form').reset();
  }

  async function saveCmsReason(event) {
    event.preventDefault();
    requireEditor(async () => {
      const server = $('cms-reason-server').value.trim();
      const name = $('cms-reason-name').value.trim();
      const comments = $('cms-reason-comments').value.trim();
      try {
        await api('/admin/cms-unassigned-reasons', {
          method: 'POST', headers: siteApiHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ server, name, comments }),
        });
        hideReasonForm();
        await loadData();
      } catch (error) { showDrawerMessage(`Could not save CMS explanation: ${error.message}`); }
    });
  }

  function editCmsReason(button) {
    requireEditor(() => showReasonForm(button.dataset.cmsEdit, button.dataset.cmsName, button.dataset.cmsComments));
  }

  function deleteCmsReason(server) {
    if (!confirm(`Delete the explanation for SID ${server}?`)) return;
    requireEditor(async () => {
      try {
        await api(`/admin/cms-unassigned-reasons/${encodeURIComponent(server)}`, { method: 'DELETE', headers: siteApiHeaders() });
        await loadData();
      } catch (error) { showDrawerMessage(`Could not delete CMS explanation: ${error.message}`); }
    });
  }

  function hardwareClass(value) {
    return fieldTone('hardware', value);
  }

  function softwareFamily(value) {
    const prefix = String(value || '').trim().slice(0, 4).toUpperCase();
    return SOFTWARE_FAMILIES.includes(prefix) ? prefix : '';
  }

  async function loadData() {
    $('load-status').textContent = 'Loading jobs…';
    try {
      const jobsRequest = api('/jobinfo/summary').then(async rows => {
        if (rows.some(row => Object.prototype.hasOwnProperty.call(row, 'prev_hotel')
          && Object.prototype.hasOwnProperty.call(row, 'offsites'))) return rows;
        // Compatibility with a deployed Worker that predates the latest summary
        // fields. Remove this fallback after every environment is updated.
        const legacyRows = await api('/jobinfo/all');
        const legacyByJob = new Map(legacyRows.map(row => [row.job_name, row]));
        return rows.map(row => ({ ...row,
          prev_hotel: row.prev_hotel ?? legacyByJob.get(row.job_name)?.prev_hotel ?? null,
          offsites: row.offsites ?? legacyByJob.get(row.job_name)?.offsites ?? null,
        }));
      });
      const [jobs, stats, events, assignments, serverRows, cmsStatus, cmsUnassigned, cmsSensorHistory] = await Promise.all([
        jobsRequest, api('/jobinfo/stats'),
        api('/calendar/events').catch(() => []), api('/calendar/assignments').catch(() => []),
        api('/servers').catch(() => []),
        api('/admin/cms-sync/status').catch(() => null),
        api('/admin/cms-unassigned').catch(() => null),
        api('/jobinfo/cms-sensor-history?limit=730').catch(() => []),
      ]);
      state.serverMeta = Object.fromEntries((serverRows || []).map(row => [String(row.server), row]));
      state.cmsUnassigned = cmsUnassigned;
      state.cmsSensorHistory = Array.isArray(cmsSensorHistory) ? cmsSensorHistory : [];
      renderCmsSyncStatus(cmsStatus);
      renderCmsUnassigned(cmsUnassigned);
      state.jobs = jobs.map(job => ({ ...job, location: locationLabel(job), state: parseState(job.site_address) }));
      state.stats = stats;
      state.events = events;
      state.assignments = assignments;
      addLocalSensorTotals();
      populateFilters();
      applyFilters();
      renderAnalytics();
      if (state.view === 'map') {
        if (!state.mapController) mountJobsMap();
        else state.mapController.refresh();
      }
      if (state.initialJob && !state.initialJobOpened) {
        state.initialJobOpened = true;
        const match = state.jobs.find(job => job.job_name.toLowerCase() === state.initialJob.toLowerCase());
        if (match) openJob(match.job_name);
      }
      $('load-status').textContent = `Updated ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
    } catch (error) {
      console.error(error);
      $('load-status').textContent = 'Could not load job information';
    }
  }

  function sensorTotalsByJobField(key) {
    return activeJobs().reduce((totals, job) => {
      const label = key === 'last_calibrated' ? String(job.last_calibrated || '').slice(0, 7)
        : String(job[key] || '').trim() || 'Unknown';
      if (label) totals[label] = (totals[label] || 0) + (Number(job.sensors) || 0);
      return totals;
    }, {});
  }

  function activeJobs() {
    return state.jobs.filter(job => Number(job.active) === 1);
  }

  function addSensorsToRows(rows, totals) {
    return (rows || []).map(row => ({
      ...row,
      sensor_value: totals[row.label] ?? row.sensor_value ?? 0,
    }));
  }

  function addLocalSensorTotals() {
    if (!state.stats) return;
    const jobByName = new Map(activeJobs().map(job => [String(job.job_name || '').trim().toLowerCase(), job]));
    const eventById = new Map(state.events.map(event => [String(event.id), event]));

    state.stats.hardware = addSensorsToRows(state.stats.hardware, sensorTotalsByJobField('hardware'));
    state.stats.software = aggregateJobCategories(job => {
      const family = softwareFamily(job.server_version);
      return family ? [family] : [];
    });
    state.stats.latest_calibrations_by_month = addSensorsToRows(
      state.stats.latest_calibrations_by_month, sensorTotalsByJobField('last_calibrated'));

    const monthSensors = {};
    state.events.filter(event => event.event_type === 'calibration').forEach(event => {
      const month = String(event.start_date || '').slice(0, 7);
      const job = jobByName.get(String(event.title || '').trim().toLowerCase());
      if (month) monthSensors[month] = (monthSensors[month] || 0) + (Number(job?.sensors) || 0);
    });
    state.stats.calendar_jobs_by_month = addSensorsToRows(state.stats.calendar_jobs_by_month, monthSensors);

    const techSensors = {};
    const seenTechEvents = new Set();
    state.assignments.forEach(assignment => {
      const event = eventById.get(String(assignment.event_id));
      if (!event || event.event_type !== 'calibration') return;
      const key = `${assignment.tech_name}\u0000${assignment.event_id}`;
      if (seenTechEvents.has(key)) return;
      seenTechEvents.add(key);
      const job = jobByName.get(String(event.title || '').trim().toLowerCase());
      techSensors[assignment.tech_name] = (techSensors[assignment.tech_name] || 0) + (Number(job?.sensors) || 0);
    });
    state.stats.calendar_jobs_by_tech = addSensorsToRows(state.stats.calendar_jobs_by_tech, techSensors);

    const hardwareSensors = sensorTotalsByJobField('hardware');
    state.stats.overview.guardian_sensors ??= hardwareSensors.Guardian || 0;
    state.stats.overview.arms_sensors ??= hardwareSensors.ARMS || 0;
    state.stats.overview.mixed_sensors ??= hardwareSensors.Mix || 0;
  }

  function aggregateJobCategories(extractor) {
    const totals = {};
    activeJobs().forEach(job => {
      [...new Set(extractor(job))].forEach(label => {
        if (!label) return;
        totals[label] ||= { label, value: 0, sensor_value: 0 };
        totals[label].value += 1;
        totals[label].sensor_value += Number(job.sensors) || 0;
      });
    });
    return Object.values(totals).sort((a, b) => b.value - a.value || b.sensor_value - a.sensor_value || a.label.localeCompare(b.label));
  }

  function airportCodes(job) {
    const excluded = new Set(['THE', 'AND', 'AIR', 'VIA', 'USE', 'USA']);
    return (String(job.airport_info || '').toUpperCase().match(/\b[A-Z]{3}\b/g) || [])
      .filter(code => !excluded.has(code));
  }

  function hotelParents(job) {
    const hotel = String(job.prev_hotel || '').trim();
    if (!hotel || /^(none|nothing|n\/a|no hotel)[.!\s]*$/i.test(hotel)) return [];
    const portfolios = [
      ['Hilton', /\b(hilton|hampton|homewood|home2|doubletree|embassy suites|tru by|waldorf astoria|conrad|canopy)\b/i],
      ['Marriott', /\b(marriott|fairf+ield|springhill|courtyard|town(?:e)?place|sheraton|four points|westin|aloft|renaissance|residence inn|ac hotel|moxy|element|st\.? regis|ritz-carlton)\b/i],
      ['IHG', /\b(ihg|holiday inn|hie|crowne plaza|staybridge|candlewood|hotel indigo|intercontinental|kimpton|avid hotel)\b/i],
      ['Hyatt', /\b(hyatt|andaz)\b/i],
      ['Best Western', /\b(best western|surestay|glo best)\b/i],
      ['Choice Hotels', /\b(choice hotel|radisson|country inn|comfort inn|comfort suites|quality inn|sleep inn|clarion|cambria|mainstay|econo lodge|rodeway)\b/i],
      ['Wyndham', /\b(wyndham|la quinta|days inn|super 8|ramada|wingate|microtel|baymont|hawthorn suites)\b/i],
      ['Sonesta', /\b(sonesta|red lion|americas best value inn)\b/i],
      ['Accor', /\b(accor|fairmont|novotel|sofitel|ibis|m[öo]venpick)\b/i],
      ['Drury', /\bdrury\b/i],
      ['Omni', /\bomni\b/i],
      ['Extended Stay America', /\bextended stay america\b/i],
    ];
    const matches = portfolios.filter(([, pattern]) => pattern.test(hotel)).map(([parent]) => parent);
    return matches.length ? matches : ['Independent / Other'];
  }

  function uniqueValues(key) {
    return [...new Set(state.jobs.flatMap(job => {
      const raw = job[key];
      if (!raw) return [];
      return key === 'scheduled_with' ? String(raw).split(',').map(v => v.trim()).filter(Boolean) : [String(raw).trim()];
    }))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }

  function setOptions(id, values, firstLabel) {
    const select = $(id);
    const current = select.value;
    select.innerHTML = `<option value="">${escapeHtml(firstLabel)}</option>` + values.map(value =>
      `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`).join('');
    select.value = values.includes(current) ? current : '';
  }

  function populateFilters() {
    setOptions('hardware-filter', uniqueValues('hardware'), 'All hardware');
    setOptions('software-filter', SOFTWARE_FAMILIES, 'All software');
    const technicians = [...new Set([...uniqueValues('scheduled_with'), ...uniqueValues('primary_tech')])]
      .sort((a, b) => a.localeCompare(b));
    setOptions('tech-filter', technicians, 'All technicians');
    setOptions('state-filter', uniqueValues('state'), 'All states');
  }

  function applyFilters() {
    const query = $('job-search').value.trim().toLowerCase();
    const hardware = $('hardware-filter').value;
    const software = $('software-filter').value;
    const tech = $('tech-filter').value.toLowerCase();
    const jobState = $('state-filter').value;
    const active = $('active-filter').value;

    $('job-search').closest('.jobs-search')?.classList.toggle('filter-active', Boolean(query));
    ['hardware-filter', 'software-filter', 'tech-filter', 'state-filter', 'active-filter']
      .forEach(id => $(id).classList.toggle('filter-active', Boolean($(id).value)));

    state.filtered = state.jobs.filter(job => {
      const haystack = Object.values(job).join(' ').toLowerCase();
      return (!query || haystack.includes(query))
        && (!hardware || job.hardware === hardware)
        && (!software || softwareFamily(job.server_version) === software)
        && (!tech || String(job.scheduled_with || '').toLowerCase().includes(tech) || String(job.primary_tech || '').toLowerCase() === tech)
        && (!jobState || job.state === jobState)
        && (!active || (active === 'active' ? Number(job.active) === 1 : Number(job.active) !== 1));
    });

    state.filtered.sort((a, b) => {
      const av = a[state.sortKey] ?? '';
      const bv = b[state.sortKey] ?? '';
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * state.sortDir;
      return String(av).localeCompare(String(bv), undefined, { numeric: true }) * state.sortDir;
    });
    renderTable();
  }

  function renderTable() {
    const selectedColumns = columns[state.preset];
    const presetWidths = state.columnWidths[state.preset];
    const tableWidth = presetWidths?.reduce((total, width) => total + width, 0);
    const numericRange = key => {
      const values = state.jobs.map(job => job[key])
        .filter(value => value !== null && value !== undefined && value !== '')
        .map(Number).filter(Number.isFinite);
      return { min: Math.min(...values), max: Math.max(...values) };
    };
    const sensorRange = numericRange('sensors');
    const techRange = numericRange('num_tech');
    const calibrationAges = state.jobs.map(job => {
      const timestamp = Date.parse(`${job.last_calibrated || ''}T00:00:00`);
      return Number.isFinite(timestamp) ? Math.max(0, (Date.now() - timestamp) / 86400000) : null;
    }).filter(Number.isFinite);
    const calibrationRange = {
      min: Math.min(...calibrationAges),
      max: Math.max(...calibrationAges),
    };
    const rangeLevel = (value, range) => {
      if (!Number.isFinite(value) || !Number.isFinite(range.min) || !Number.isFinite(range.max)) return null;
      if (range.max === range.min) return 0.35;
      return 0.08 + 0.92 * ((value - range.min) / (range.max - range.min));
    };
    const metricBar = (key, value) => {
      if (value === null || value === undefined || value === '') return null;
      if (key === 'sensors') return { level: rangeLevel(Number(value), sensorRange), color: '#287fd1' };
      if (key === 'num_tech') return { level: rangeLevel(Number(value), techRange), color: '#8b63d2' };
      if (key !== 'last_calibrated') return null;
      const timestamp = Date.parse(`${value}T00:00:00`);
      if (!Number.isFinite(timestamp)) return null;
      const age = Math.max(0, (Date.now() - timestamp) / 86400000);
      const level = rangeLevel(age, calibrationRange);
      return { level, color: `hsl(${Math.round(120 * (1 - level))} 58% 48%)` };
    };
    $('jobs-table').classList.toggle('has-resized-columns', Boolean(presetWidths));
    $('jobs-table').style.width = tableWidth ? `${tableWidth}px` : '';
    $('jobs-table').style.minWidth = tableWidth ? `${tableWidth}px` : '';
    $('jobs-table-head').innerHTML = selectedColumns.map(([key, label], index) =>
      `<th data-sort="${key}"${presetWidths ? ` style="width:${presetWidths[index]}px"` : ''}><span>${escapeHtml(label)}${state.sortKey === key ? (state.sortDir === 1 ? ' ↑' : ' ↓') : ''}</span><span class="column-resizer" aria-hidden="true"></span></th>`).join('');
    $('jobs-table-body').innerHTML = state.filtered.map(job => `<tr class="${Number(job.active) === 1 ? '' : 'inactive-job'}" data-job="${escapeHtml(job.job_name)}">${selectedColumns.map(([key]) => {
      const value = job[key];
      const cls = `${key === 'job_name' ? 'job-name' : ''} ${key === 'servers' ? 'mono' : ''}`.trim();
      if (key === 'servers') return `<td class="${cls}" title="${escapeHtml(text(value))}">${serverLinksHtml(value)}</td>`;
      if (key === 'site_address') return `<td class="${cls}" title="${escapeHtml(text(value))}">${mapUrl(value) ? `<a class="job-info-link" href="${mapUrl(value)}" target="_blank" rel="noopener noreferrer">${escapeHtml(text(value))}</a>` : escapeHtml(text(value))}</td>`;
      if (key === 'offsites') return `<td class="${cls}" title="${escapeHtml(text(value))}">${linkifyUrlHtml(text(value))}</td>`;
      if (key === 'hardware') {
        const tone = hardwareClass(value);
        return `<td class="${tone ? `table-tone ${tone}` : ''}" title="${escapeHtml(text(value))}">${escapeHtml(text(value))}</td>`;
      }
      if (key === 'o2' && Number(value) > 0) return `<td class="table-tone tone-alert" title="${escapeHtml(text(value))}">${escapeHtml(value)}</td>`;
      if (key === 'primary_tech') {
        const tone = technicianTone(value);
        return `<td class="${tone ? `table-tone ${tone}` : ''}" title="${escapeHtml(text(value))}">${escapeHtml(text(value))}</td>`;
      }
      if (key === 'scheduled_with') return `<td class="table-technicians" title="${escapeHtml(text(value))}">${tableTechniciansHtml(value)}</td>`;
      if (CONTACT_FIELDS.has(key)) return `<td class="${cls} contact-cell" title="${escapeHtml(text(value))}">${linkifyEmailHtml(text(value))}</td>`;
      const bar = metricBar(key, value);
      if (bar && bar.level !== null) return `<td class="${cls} data-bar" style="--data-level:${bar.level.toFixed(3)};--data-bar-color:${bar.color}" title="${escapeHtml(text(value))}"><span>${escapeHtml(text(value))}</span></td>`;
      return `<td class="${cls}" title="${escapeHtml(text(value))}">${escapeHtml(text(value))}</td>`;
    }).join('')}</tr>`).join('');
    $('result-count').textContent = `${state.filtered.length} of ${state.jobs.length} jobs`;
    $('jobs-empty').hidden = state.filtered.length !== 0;
  }

  function beginColumnResize(event) {
    const handle = event.target.closest('.column-resizer');
    if (!handle) return;
    event.preventDefault();
    event.stopPropagation();

    const header = handle.closest('th');
    const headers = [...$('jobs-table-head').querySelectorAll('th')];
    const columnIndex = headers.indexOf(header);
    if (columnIndex < 0) return;

    const widths = headers.map(cell => Math.round(cell.getBoundingClientRect().width));
    const startX = event.clientX;
    const startWidth = widths[columnIndex];
    state.columnWidths[state.preset] = [...widths];
    headers.forEach((cell, index) => { cell.style.width = `${widths[index]}px`; });
    $('jobs-table').classList.add('has-resized-columns');
    const initialTableWidth = widths.reduce((total, width) => total + width, 0);
    $('jobs-table').style.width = `${initialTableWidth}px`;
    $('jobs-table').style.minWidth = `${initialTableWidth}px`;
    document.body.classList.add('resizing-jobs-column');

    const onMove = moveEvent => {
      widths[columnIndex] = Math.max(70, Math.round(startWidth + moveEvent.clientX - startX));
      state.columnWidths[state.preset] = [...widths];
      header.style.width = `${widths[columnIndex]}px`;
      const tableWidth = widths.reduce((total, width) => total + width, 0);
      $('jobs-table').style.width = `${tableWidth}px`;
      $('jobs-table').style.minWidth = `${tableWidth}px`;
    };
    const onUp = () => {
      document.body.classList.remove('resizing-jobs-column');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  function setView(view) {
    state.view = view;
    document.querySelectorAll('.jobs-view-tab').forEach(button => button.classList.toggle('active', button.dataset.view === view));
    $('directory-view').hidden = view !== 'directory';
    $('analytics-view').hidden = view !== 'analytics';
    $('map-view').hidden = view !== 'map';
    $('cms-review-view').hidden = view !== 'cms-review';
    if (view === 'map') window.setTimeout(mountJobsMap, 0);
  }

  function mountJobsMap() {
    if (state.mapController || !window.IsensixMap) return;
    state.mapController = window.IsensixMap.mountJobs({
      container: 'jobs-map',
      status: 'jobs-map-status',
      list: 'jobs-map-list',
      refresh: 'jobs-map-refresh',
      geocode: 'jobs-map-geocode',
      search: 'jobs-map-search',
      grouping: 'jobs-map-grouping',
      dataUrl: `${CONFIG.WORKER_URL}/map/jobs`,
    });
  }

  function barChart(id, rows, onClick) {
    const target = $(id);
    const clean = (rows || []).filter(row => row.label).slice(0, 15);
    const maxJobs = Math.max(1, ...clean.map(row => Number(row.value) || 0));
    const maxSensors = Math.max(1, ...clean.map(row => Number(row.sensor_value) || 0));
    target.innerHTML = clean.length ? clean.map(row => `<div class="bar-row" ${onClick ? `data-chart-label="${escapeHtml(row.label)}" role="button" tabindex="0"` : ''}>
      <span class="bar-label" title="${escapeHtml(row.label)}">${escapeHtml(row.label)}</span>
      <span class="bar-tracks">
        <span class="bar-track" title="${Number(row.value).toLocaleString()} jobs"><span class="bar-fill jobs" style="width:${Math.max(1, Number(row.value) / maxJobs * 100)}%"></span></span>
        <span class="bar-track" title="${Number(row.sensor_value || 0).toLocaleString()} sensors"><span class="bar-fill sensors" style="width:${Math.max(1, Number(row.sensor_value || 0) / maxSensors * 100)}%"></span></span>
      </span>
      <span class="bar-value"><strong>${Number(row.value).toLocaleString()} jobs</strong><small>${Number(row.sensor_value || 0).toLocaleString()} sensors</small></span>
    </div>`).join('') : '<div class="jobs-empty">No data available.</div>';
    if (onClick) target.querySelectorAll('[data-chart-label]').forEach(row => {
      const activate = () => onClick(row.dataset.chartLabel);
      row.addEventListener('click', activate);
      row.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') activate(); });
    });
  }

  function monthChart(id, rows) {
    const target = $(id);
    const clean = (rows || []).filter(row => row.label).slice(-24);
    const maxJobs = Math.max(1, ...clean.map(row => Number(row.value) || 0));
    const maxSensors = Math.max(1, ...clean.map(row => Number(row.sensor_value) || 0));
    const monthLabel = value => {
      const match = String(value).match(/^(\d{4})-(\d{2})$/);
      if (!match) return String(value);
      const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(match[2]) - 1];
      return month ? `${month}\n'${match[1].slice(2)}` : String(value);
    };
    target.innerHTML = clean.length ? clean.map(row => `<div class="month-column" tabindex="0" title="${escapeHtml(row.label)}: ${Number(row.value).toLocaleString()} jobs, ${Number(row.sensor_value || 0).toLocaleString()} sensors" data-tooltip="${escapeHtml(`${Number(row.value).toLocaleString()} jobs · ${Number(row.sensor_value || 0).toLocaleString()} sensors`)}" aria-label="${escapeHtml(row.label)}: ${Number(row.value).toLocaleString()} jobs, ${Number(row.sensor_value || 0).toLocaleString()} sensors">
      <div class="month-bars"><div class="month-bar jobs" title="${Number(row.value).toLocaleString()} jobs" style="height:${Math.max(2, Number(row.value) / maxJobs * 125)}px"></div><div class="month-bar sensors" title="${Number(row.sensor_value || 0).toLocaleString()} sensors" style="height:${Math.max(2, Number(row.sensor_value || 0) / maxSensors * 125)}px"></div></div>
      <span>${escapeHtml(monthLabel(row.label))}</span>
    </div>`).join('') : '<div class="jobs-empty">No data available.</div>';
  }

  function technicianChart(id, scheduledRows) {
    const target = $(id);
    const primary = state.jobs.reduce((totals, job) => {
      const tech = String(job.primary_tech || '').trim();
      if (!tech) return totals;
      totals[tech] ||= { value: 0, sensor_value: 0 };
      totals[tech].value += 1;
      totals[tech].sensor_value += Number(job.sensors) || 0;
      return totals;
    }, {});
    const scheduled = Object.fromEntries((scheduledRows || []).map(row => [row.label, row]));
    const techs = [...new Set([...Object.keys(scheduled), ...Object.keys(primary)])]
      .sort((a, b) => (Number(scheduled[b]?.value) || 0) - (Number(scheduled[a]?.value) || 0) || a.localeCompare(b));
    const maxScheduledJobs = Math.max(1, ...techs.map(tech => Number(scheduled[tech]?.value) || 0));
    const maxScheduledSensors = Math.max(1, ...techs.map(tech => Number(scheduled[tech]?.sensor_value) || 0));
    const maxPrimaryJobs = Math.max(1, ...techs.map(tech => Number(primary[tech]?.value) || 0));
    const maxPrimarySensors = Math.max(1, ...techs.map(tech => Number(primary[tech]?.sensor_value) || 0));
    const width = (value, max) => value > 0 ? Math.max(1, value / max * 100) : 0;

    target.innerHTML = techs.length ? techs.map(tech => {
      const scheduledJobs = Number(scheduled[tech]?.value) || 0;
      const scheduledSensors = Number(scheduled[tech]?.sensor_value) || 0;
      const primaryJobs = Number(primary[tech]?.value) || 0;
      const primarySensors = Number(primary[tech]?.sensor_value) || 0;
      return `<div class="tech-breakdown-row" data-chart-label="${escapeHtml(tech)}" role="button" tabindex="0">
        <strong class="tech-name">${escapeHtml(tech)}</strong>
        <div class="tech-measures">
          <div class="tech-measure">
            <span class="tech-measure-label scheduled">Scheduled</span>
            <span class="bar-tracks">
              <span class="bar-track"><span class="bar-fill jobs" style="width:${width(scheduledJobs, maxScheduledJobs)}%"></span></span>
              <span class="bar-track"><span class="bar-fill sensors" style="width:${width(scheduledSensors, maxScheduledSensors)}%"></span></span>
            </span>
            <span class="tech-values"><strong>${scheduledJobs.toLocaleString()} jobs</strong><small>${scheduledSensors.toLocaleString()} sensors</small></span>
          </div>
          <div class="tech-measure">
            <span class="tech-measure-label primary">Primary</span>
            <span class="bar-tracks">
              <span class="bar-track"><span class="bar-fill primary-jobs" style="width:${width(primaryJobs, maxPrimaryJobs)}%"></span></span>
              <span class="bar-track"><span class="bar-fill primary-sensors" style="width:${width(primarySensors, maxPrimarySensors)}%"></span></span>
            </span>
            <span class="tech-values"><strong>${primaryJobs.toLocaleString()} jobs</strong><small>${primarySensors.toLocaleString()} sensors</small></span>
          </div>
        </div>
      </div>`;
    }).join('') : '<div class="jobs-empty">No technician data available.</div>';

    target.querySelectorAll('[data-chart-label]').forEach(row => {
      const activate = () => filterFromChart('tech-filter', row.dataset.chartLabel);
      row.addEventListener('click', activate);
      row.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') activate(); });
    });
  }

  function renderAnalytics() {
    if (!state.stats) return;
    const overview = state.stats.overview || {};
    const cards = [
      ['Jobs', overview.total_jobs, `${Number(overview.total_sensors || 0).toLocaleString()} sensors`],
      ['Sensors', overview.total_sensors, 'Across active calibration jobs'],
      ['Guardian Only', overview.guardian_jobs, `${Number(overview.guardian_sensors || 0).toLocaleString()} sensors`],
      ['ARMS Only', overview.arms_jobs, `${Number(overview.arms_sensors || 0).toLocaleString()} sensors`],
      ['Mixed hardware', overview.mixed_jobs, `${Number(overview.mixed_sensors || 0).toLocaleString()} sensors`],
      ['Needs cleanup', overview.cleanup_jobs, 'Click to see missing fields'],
    ];
    $('analytics-cards').innerHTML = cards.map(([label, value, detail]) => `<article class="panel analytics-card${label === 'Needs cleanup' ? ' analytics-card-action' : ''}"${label === 'Needs cleanup' ? ' role="button" tabindex="0" data-cleanup-card' : ''}><span>${label}</span><strong>${Number(value || 0).toLocaleString()}</strong><small>${detail}</small></article>`).join('');
    const showCleanup = () => {
      const rows = state.stats.cleanup || [];
      $('cleanup-details-body').innerHTML = rows.length ? rows.map(row => {
        const missing = [
          Number(row.hardware_missing) ? 'Hardware' : '',
          Number(row.address_missing) ? 'Site address' : '',
          Number(row.calibration_date_missing) ? 'Last calibrated' : '',
        ].filter(Boolean).join(', ');
        return `<tr><td>${escapeHtml(row.job_name || '(unnamed job)')}</td><td>${escapeHtml(row.customer || '')}</td><td>${escapeHtml(missing)}</td><td><button type="button" class="jobs-secondary-button cleanup-open-job" data-job="${escapeHtml(row.job_name || '')}">Open</button></td></tr>`;
      }).join('') : '<tr><td colspan="4">No active jobs need cleanup.</td></tr>';
      $('cleanup-details').hidden = false;
    };
    const cleanupCard = document.querySelector('[data-cleanup-card]');
    cleanupCard?.addEventListener('click', showCleanup);
    cleanupCard?.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); showCleanup(); } });
    $('cleanup-details-close')?.addEventListener('click', () => { $('cleanup-details').hidden = true; });
    $('cleanup-details-body')?.addEventListener('click', event => { const button = event.target.closest('.cleanup-open-job'); if (button?.dataset.job) openJob(button.dataset.job); });
    renderCmsSensorHistory();
    barChart('hardware-chart', state.stats.hardware, label => filterFromChart('hardware-filter', label));
    barChart('software-chart', state.stats.software,
      label => filterFromChart('software-filter', label));
    monthChart('month-chart', state.stats.calendar_jobs_by_month);
    technicianChart('tech-chart', state.stats.calendar_jobs_by_tech);
    const byState = Object.values(activeJobs().reduce((acc, job) => {
      const key = job.state || 'Unknown';
      acc[key] ||= { label: key, value: 0, sensor_value: 0 };
      acc[key].value += 1;
      acc[key].sensor_value += Number(job.sensors) || 0;
      return acc;
    }, {})).sort((a, b) => b.value - a.value);
    barChart('state-chart', byState, label => filterFromChart('state-filter', label === 'Unknown' ? '' : label));
    monthChart('latest-chart', state.stats.latest_calibrations_by_month);
    barChart('airport-chart', aggregateJobCategories(airportCodes));
    barChart('hotel-chart', aggregateJobCategories(hotelParents));
  }

  function renderCmsSensorHistory() {
    const history = [...(state.cmsSensorHistory || [])].sort((a, b) => String(a.snapshot_date).localeCompare(String(b.snapshot_date)));
    const cards = $('cms-trend-cards');
    const body = $('cms-history-body');
    const weeklyChart = $('cms-weekly-chart');
    if (!history.length) {
      cards.innerHTML = '<div class="jobs-empty">No CMS history is available yet. A snapshot will appear after the next successful CMS sync.</div>';
      weeklyChart.innerHTML = '<div class="jobs-empty">No weekly sensor history is available yet.</div>';
      body.innerHTML = '<tr><td colspan="11">No CMS snapshots available.</td></tr>';
      $('cms-history-count').textContent = '0 snapshots';
      $('cms-history-caption').textContent = 'Daily active server and sensor totals';
      return;
    }
    const latest = history[history.length - 1];
    const previous = history.length > 1 ? history[history.length - 2] : null;
    const change = key => previous ? Number(latest[key] || 0) - Number(previous[key] || 0) : 0;
    const detail = (key, suffix = '') => {
      const delta = change(key);
      return `${delta > 0 ? '+' : ''}${delta.toLocaleString()}${suffix} since prior snapshot`;
    };
    const summary = [
      ['Active servers', latest.active_servers, detail('active_servers')],
      ['Active sensors', latest.total_active_sensors, detail('total_active_sensors')],
      ['Guardian sensors', latest.guardian_sensors, detail('guardian_sensors')],
      ['ARMS sensors', latest.arms_sensors, detail('arms_sensors')],
      ['Servers seen', latest.servers_seen, `${Number(latest.servers_missing || 0).toLocaleString()} missing`],
    ];
    cards.innerHTML = summary.map(([label, value, extra]) => `<article class="panel analytics-card"><span>${label}</span><strong>${Number(value || 0).toLocaleString()}</strong><small>${extra}</small></article>`).join('');

    const weekStart = date => {
      const parsed = new Date(`${date}T00:00:00Z`);
      if (!Number.isFinite(parsed.getTime())) return null;
      const dayOffset = (parsed.getUTCDay() + 6) % 7;
      parsed.setUTCDate(parsed.getUTCDate() - dayOffset);
      return parsed.toISOString().slice(0, 10);
    };
    const weeklySnapshots = new Map();
    history.filter(row => Number(row.sync_complete) === 1).forEach(row => {
      const start = weekStart(row.snapshot_date);
      if (start) weeklySnapshots.set(start, row);
    });
    const weekly = [...weeklySnapshots.entries()].sort(([left], [right]) => left.localeCompare(right));
    const maxWeeklySensors = Math.max(1, ...weekly.map(([, row]) => Number(row.total_active_sensors) || 0));
    const weekLabel = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
    weeklyChart.innerHTML = weekly.length ? `<div class="cms-weekly-bars" role="list">${weekly.map(([start, row]) => {
      const total = Math.max(0, Number(row.total_active_sensors) || 0);
      const guardian = Math.max(0, Number(row.guardian_sensors) || 0);
      const arms = Math.max(0, Number(row.arms_sensors) || 0);
      const unknownValue = Number(row.unknown_sensors);
      const unknown = Math.max(0, Number.isFinite(unknownValue) ? unknownValue : total - guardian - arms);
      const barHeight = total ? Math.max(2, total / maxWeeklySensors * 120) : 0;
      const percentage = count => total ? (count / total * 100).toFixed(1) : '0.0';
      const tooltip = `Week of ${start} · ${total.toLocaleString()} total sensors · Guardian ${guardian.toLocaleString()} (${percentage(guardian)}%) · ARMS ${arms.toLocaleString()} (${percentage(arms)}%) · Unknown ${unknown.toLocaleString()} (${percentage(unknown)}%)`;
      return `<div class="cms-weekly-column" role="listitem" aria-label="${escapeHtml(tooltip)}" title="${escapeHtml(tooltip)}">
        <strong>${total.toLocaleString()}</strong>
        <div class="cms-weekly-plot"><div class="cms-weekly-stack" style="height:${barHeight.toFixed(1)}px">
          <span class="cms-weekly-segment cms-legend-guardian" style="height:${percentage(guardian)}%"></span>
          <span class="cms-weekly-segment cms-legend-arms" style="height:${percentage(arms)}%"></span>
          <span class="cms-weekly-segment cms-legend-unknown" style="height:${percentage(unknown)}%"></span>
        </div></div>
        <span>${weekLabel.format(new Date(`${start}T00:00:00Z`))}</span>
      </div>`;
    }).join('')}</div>` : '<div class="jobs-empty">No complete CMS snapshots are available for weekly trends.</div>';

    const selectedRange = $('cms-history-range').value;
    const latestSnapshotDate = history[history.length - 1].snapshot_date;
    const rangeStart = selectedRange === 'all'
      ? ''
      : new Date(Date.parse(`${latestSnapshotDate}T00:00:00Z`) - (Number(selectedRange) - 1) * 86400000).toISOString().slice(0, 10);
    const visibleHistory = history.filter(row => !rangeStart || String(row.snapshot_date) >= rangeStart);
    const rangeLabel = selectedRange === 'all'
      ? 'all loaded history'
      : selectedRange === '7' ? 'last week' : `last ${selectedRange} days`;
    $('cms-history-count').textContent = `Showing ${visibleHistory.length.toLocaleString()} of ${history.length.toLocaleString()} snapshots`;
    $('cms-history-caption').textContent = `Daily active server and sensor totals — ${rangeLabel}`;
    body.innerHTML = visibleHistory.reverse().map(row => `<tr>
      <td>${escapeHtml(row.snapshot_date)}</td>
      <td>${Number(row.active_servers || 0).toLocaleString()}</td>
      <td>${Number(row.total_active_sensors || 0).toLocaleString()}</td>
      <td>${Number(row.guardian_sensors || 0).toLocaleString()}</td>
      <td>${Number(row.arms_sensors || 0).toLocaleString()}</td>
      <td>${Number(row.unknown_sensors || 0).toLocaleString()}</td>
      <td>${Number(row.profile_a_servers || 0).toLocaleString()}</td>
      <td>${Number(row.profile_n_servers || 0).toLocaleString()}</td>
      <td>${Number(row.servers_seen || 0).toLocaleString()}</td>
      <td>${Number(row.servers_missing || 0).toLocaleString()}</td>
      <td>${Number(row.sync_complete) === 1 ? 'Complete' : 'Incomplete'}</td>
    </tr>`).join('');
  }

  function filterFromChart(id, value) {
    $(id).value = value;
    setView('directory');
    applyFilters();
  }

  function fieldHtml(field, job, isNew) {
    const [key, label, kind = 'text', span = 'normal'] = field;
    const value = job[key] ?? '';
    const disabledName = key === 'job_name' && !isNew ? ' data-locked-name="true"' : '';
    const spanClass = span === true ? 'full' : span === 'normal' ? '' : span;
    const tone = fieldTone(key, value);
    const toneClass = tone ? `has-tone ${tone}` : '';
    if (kind === 'checkbox') return `<div class="field field-check ${spanClass}"><input id="field-${key}" name="${key}" type="checkbox" ${Number(value) === 1 ? 'checked' : ''}><label for="field-${key}">${label}</label></div>`;
    if (kind === 'readonly') return `<div class="field ${spanClass}"><label>${label}</label><div class="field-readonly${key === 'scheduled_with' ? ' tech-list' : ''}">${key === 'scheduled_with' ? scheduledTechniciansHtml(value) : escapeHtml(text(value))}</div><small>Managed from the calendar</small></div>`;
    let control;
    if (kind === 'textarea') {
      const textarea = `<textarea id="field-${key}" name="${key}" rows="3"${CONTACT_FIELDS.has(key) ? ' data-contact-input="true"' : ''}>${escapeHtml(value)}</textarea>`;
      control = CONTACT_FIELDS.has(key)
        ? `<div class="contact-edit-control">${textarea}<div class="contact-email-links" data-contact-links>${contactEmailLinksHtml(value)}</div></div>`
        : textarea;
    }
    else if (kind === 'tech') control = `<input id="field-${key}" name="${key}" list="tech-options" value="${escapeHtml(value)}">`;
    else if (kind === 'hardware') control = `<input id="field-${key}" name="${key}" list="hardware-options" value="${escapeHtml(value)}">`;
    else control = `<input id="field-${key}" name="${key}" type="${kind}" value="${escapeHtml(value)}"${kind === 'number' ? ' min="0"' : ''}${disabledName}>`;
    const links = fieldLinksHtml(key, value);
    const linkable = links ? ' linkable-field' : '';
    return `<div class="field ${spanClass} ${toneClass}${linkable}"><label for="field-${key}">${label}</label>${control}${links ? `<div class="field-link-preview">${links}</div>` : ''}</div>`;
  }

  function renderForm(job, isNew = false) {
    $('job-form-content').innerHTML = formSections.map(([title, fields, layout = '', tone = 'overview']) => `<section class="drawer-section section-${tone}"><h3>${title}</h3><div class="form-grid ${layout}">${fields.map(field => fieldHtml(field, job, isNew)).join('')}</div></section>`).join('')
      + `<datalist id="tech-options">${CONFIG.TECHNICIANS.filter(Boolean).map(v => `<option value="${escapeHtml(v)}">`).join('')}</datalist><datalist id="hardware-options"><option value="Guardian"><option value="ARMS"><option value="Mix"></datalist>`;
    $('job-form-content').querySelectorAll('[data-contact-input]').forEach(input => {
      const links = input.parentElement.querySelector('[data-contact-links]');
      if (!links) return;
      const update = () => { links.innerHTML = contactEmailLinksHtml(input.value); };
      input.addEventListener('input', update);
      update();
    });
    setEditing(isNew);
    state.dirty = false;
    $('job-form').addEventListener('input', () => { state.dirty = true; }, { once: true });
  }

  function sizeReadOnlyTextareas() {
    if (state.editing) return;
    $('job-form').querySelectorAll('textarea:disabled').forEach(control => {
      control.rows = 1;
      control.style.height = '';
      control.style.height = `${control.scrollHeight + 2}px`;
    });
  }

  function setEditing(editing) {
    state.editing = editing;
    $('job-form').classList.toggle('editing', editing);
    $('job-form').querySelectorAll('input, textarea, select').forEach(control => {
      control.disabled = !editing || (editing && control.dataset.lockedName === 'true');
      if (control.tagName === 'TEXTAREA') {
        control.rows = editing ? 3 : 1;
        control.style.height = '';
      }
    });
    sizeReadOnlyTextareas();
    $('view-calibration-job').hidden = editing || !state.selected?.job_name;
    $('edit-btn').hidden = editing;
    $('save-btn').hidden = !editing;
    $('cancel-btn').textContent = editing ? 'Cancel edits' : 'Close';
    $('drawer-eyebrow').textContent = editing ? 'Editing job information' : 'Job details';
  }

  async function openJob(jobName) {
    openDrawer();
    $('view-calibration-job').hidden = true;
    $('drawer-title').textContent = jobName;
    $('job-form-content').innerHTML = '<div class="jobs-empty">Loading job details…</div>';
    try {
      const job = await api(`/jobinfo/${encodeURIComponent(jobName)}`);
      state.selected = job;
      $('drawer-title').textContent = job.job_name || jobName;
      renderForm(job);
    } catch (error) {
      showDrawerMessage('Unable to load this job record.');
      console.error(error);
    }
  }

  function openNewJob() {
    state.selected = { active: 1 };
    $('drawer-title').textContent = 'New job';
    openDrawer();
    renderForm(state.selected, true);
  }

  function openDrawer() {
    $('drawer-backdrop').hidden = false;
    $('job-drawer').classList.add('open');
    $('job-drawer').setAttribute('aria-hidden', 'false');
    $('drawer-message').hidden = true;
  }

  function closeDrawer(force = false) {
    if (!force && state.editing && state.dirty && !confirm('Discard unsaved job changes?')) return;
    $('job-drawer').classList.remove('open');
    $('job-drawer').setAttribute('aria-hidden', 'true');
    $('drawer-backdrop').hidden = true;
    state.selected = null; state.editing = false; state.dirty = false;
  }

  function showDrawerMessage(message) {
    $('drawer-message').textContent = message;
    $('drawer-message').hidden = false;
  }

  function editorToken() { return siteAuth.token(); }
  function requireEditor(action) {
    if (editorToken()) { action(); return; }
    siteAuth.ensure().then(action).catch(error => console.error(error));
  }

  function updateEditorButton() {
    $('editor-btn').innerHTML = editorToken() ? '<i class="ti ti-lock-open"></i> Editor unlocked' : '<i class="ti ti-lock"></i> Editor login';
  }

  function formPayload() {
    const payload = { id: state.selected?.id ?? null };
    formSections.forEach(([, fields]) => fields.forEach(([key, , kind]) => {
      if (kind === 'readonly') return;
      const control = $(`field-${key}`);
      if (!control) return;
      if (kind === 'checkbox') payload[key] = control.checked ? 1 : 0;
      else if (kind === 'number') payload[key] = control.value === '' ? null : Number(control.value);
      else payload[key] = control.value.trim() || null;
    }));
    return payload;
  }

  async function saveJob(event) {
    event.preventDefault();
    if (!state.editing) return;
    requireEditor(async () => {
      const payload = formPayload();
      if (!payload.job_name) { showDrawerMessage('Job name is required.'); return; }
      $('save-btn').disabled = true; $('save-status').textContent = 'Saving…'; $('drawer-message').hidden = true;
      try {
          await api('/jobinfo', { method: 'POST', headers: siteApiHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(payload) });
        state.dirty = false;
        $('save-status').textContent = 'Saved';
        await loadData();
        await openJob(payload.job_name);
      } catch (error) {
        if (String(error.message).startsWith('401') || String(error.message).startsWith('403')) {
          sessionStorage.removeItem('cal_site_token'); updateEditorButton();
          showDrawerMessage('The site password was rejected. Reload and try again.');
        } else showDrawerMessage(`Save failed: ${error.message}`);
      } finally {
        $('save-btn').disabled = false;
        setTimeout(() => { $('save-status').textContent = ''; }, 2500);
      }
    });
  }

  function clearFilters() {
    $('job-search').value = '';
    ['hardware-filter', 'software-filter', 'tech-filter', 'state-filter', 'active-filter'].forEach(id => { $(id).value = ''; });
    applyFilters();
  }

  function csvCell(value) {
    let output = value === null || value === undefined ? '' : String(value);
    if (/^[=+\-@]/.test(output)) output = `'${output}`;
    return `"${output.replace(/"/g, '""')}"`;
  }

  function exportCsv() {
    const selectedColumns = columns[state.preset];
    const csv = [selectedColumns.map(([, label]) => csvCell(label)).join(','), ...state.filtered.map(job => selectedColumns.map(([key]) => csvCell(job[key])).join(','))].join('\r\n');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    link.download = `isensix-jobs-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click(); URL.revokeObjectURL(link.href);
  }

  document.querySelectorAll('.jobs-view-tab').forEach(button => button.addEventListener('click', () => setView(button.dataset.view)));
  ['hardware-filter', 'software-filter', 'tech-filter', 'state-filter', 'active-filter'].forEach(id => $(id).addEventListener('change', applyFilters));
  $('job-search').addEventListener('input', applyFilters);
  $('clear-filters-btn').addEventListener('click', clearFilters);
  $('refresh-btn').addEventListener('click', loadData);
  $('export-btn').addEventListener('click', exportCsv);
  $('cms-history-range').addEventListener('change', renderCmsSensorHistory);
  $('column-preset').addEventListener('change', event => { state.preset = event.target.value; renderTable(); });
  $('jobs-table-head').addEventListener('click', event => {
    if (event.target.closest('.column-resizer')) return;
    const key = event.target.closest('th')?.dataset.sort; if (!key) return;
    if (state.sortKey === key) state.sortDir *= -1; else { state.sortKey = key; state.sortDir = 1; }
    applyFilters();
  });
  $('jobs-table-head').addEventListener('pointerdown', beginColumnResize);
  $('jobs-table-body').addEventListener('click', event => { if (event.target.closest('a')) return; const row = event.target.closest('tr[data-job]'); if (row) openJob(row.dataset.job); });
  $('cms-add-reason-btn').addEventListener('click', () => requireEditor(() => showReasonForm()));
  $('cms-sync-now-btn').addEventListener('click', () => requireEditor(runCmsSync));
  $('cms-reason-form').addEventListener('submit', saveCmsReason);
  $('cms-reason-cancel').addEventListener('click', hideReasonForm);
  $('cms-unassigned-body').addEventListener('click', event => {
    const button = event.target.closest('[data-cms-edit]');
    if (button) editCmsReason(button);
  });
  $('cms-reasons-body').addEventListener('click', event => {
    const edit = event.target.closest('[data-cms-edit]');
    if (edit) { editCmsReason(edit); return; }
    const remove = event.target.closest('[data-cms-delete]');
    if (remove) deleteCmsReason(remove.dataset.cmsDelete);
  });
  $('new-job-btn').addEventListener('click', () => requireEditor(openNewJob));
  $('edit-btn').addEventListener('click', () => requireEditor(() => setEditing(true)));
  $('job-form').addEventListener('submit', saveJob);
  const drawerResize = $('drawer-resize');
  const drawer = $('job-drawer');
  function resizeDrawer(width) {
    const minimum = Math.min(420, window.innerWidth);
    const maximum = Math.max(minimum, window.innerWidth - 24);
    drawer.style.width = `${Math.max(minimum, Math.min(maximum, width))}px`;
  }
  let lastDrawerWidth = 0;
  const drawerWidthObserver = new ResizeObserver(entries => {
    const width = entries[0].contentRect.width;
    if (width === lastDrawerWidth) return;
    lastDrawerWidth = width;
    requestAnimationFrame(sizeReadOnlyTextareas);
  });
  drawerWidthObserver.observe(drawer);
  drawerResize.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    drawerResize.setPointerCapture(event.pointerId);
  });
  drawerResize.addEventListener('pointermove', event => {
    if (drawerResize.hasPointerCapture(event.pointerId)) resizeDrawer(window.innerWidth - event.clientX);
  });
  drawerResize.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    resizeDrawer(drawer.getBoundingClientRect().width + (event.key === 'ArrowLeft' ? 30 : -30));
  });
  window.addEventListener('resize', () => {
    if (window.innerWidth <= 700) drawer.style.width = '';
    else if (drawer.style.width) resizeDrawer(parseFloat(drawer.style.width));
  });
  $('view-calibration-job').addEventListener('click', () => {
    if (!String(state.selected?.servers || '').split(',').some(server => server.trim())) {
      showDrawerMessage('This job has no associated servers. Add servers to Job Info first.');
      return;
    }
    location.href = `./?load_job=${encodeURIComponent(state.selected.job_name)}`;
  });
  $('cancel-btn').addEventListener('click', () => state.editing ? renderForm(state.selected, false) : closeDrawer());
  $('drawer-close').addEventListener('click', () => closeDrawer());
  $('drawer-backdrop').addEventListener('click', () => closeDrawer());
  $('editor-btn').addEventListener('click', () => {
    if (editorToken()) { siteAuth.lock(); updateEditorButton(); if (state.editing) renderForm(state.selected, false); }
    else requireEditor(() => {});
  });
  $('editor-form').addEventListener('submit', event => {
    event.preventDefault();
    const token = $('editor-password').value.trim();
    if (!token) return;
    sessionStorage.setItem('cal_site_token', token); updateEditorButton(); $('editor-dialog').close();
    const action = state.pendingAction; state.pendingAction = null; if (action) action();
  });
  $('editor-cancel').addEventListener('click', () => { state.pendingAction = null; $('editor-dialog').close(); });
  $('editor-dialog').addEventListener('close', () => { if (!editorToken()) state.pendingAction = null; });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && $('job-drawer').classList.contains('open')) closeDrawer(); });
  window.addEventListener('resize', () => requestAnimationFrame(sizeReadOnlyTextareas));
  window.addEventListener('beforeunload', event => { if (state.editing && state.dirty) event.preventDefault(); });

  updateEditorButton();
  siteReady.then(() => { updateEditorButton(); return loadData(); })
    .catch(error => console.error(error));
})();
