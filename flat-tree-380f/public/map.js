/** Shared Leaflet map view for AP sensor locations. */
(function (global) {
  'use strict';

  const DEFAULT_CENTER = [39.5, -98.35];
  const DEFAULT_ZOOM = 4;
  const LOCATION_GROUP_METERS = 75;
  const AP_POPUP_PAGE_SIZE = 5;
  const MIN_GROUP_METERS = 10;
  const MAX_GROUP_METERS = 250;
  const CACHE_KEY = 'isensix_map_geocode_cache_v1';
  const geocodeCache = (() => {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}') || {}; } catch (_) { return {}; }
  })();

  const escapeHtml = value => String(value ?? '').replace(/[&<>'"]/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;',
  })[char]);

  function saveGeocodeCache() {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(geocodeCache)); } catch (_) { /* storage is optional */ }
  }

  function numeric(value) {
    if (value === null || value === undefined || String(value).trim() === '') return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function coordinate(row) {
    const latitude = numeric(row._mapLatitude ?? row.latitude);
    const longitude = numeric(row._mapLongitude ?? row.longitude);
    return latitude !== null && longitude !== null && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180
      ? [latitude, longitude]
      : null;
  }

  function validPoint(value) {
    const latitude = numeric(Array.isArray(value) ? value[0] : value?.lat);
    const longitude = numeric(Array.isArray(value) ? value[1] : value?.lng);
    return latitude !== null && longitude !== null && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180
      ? [latitude, longitude]
      : null;
  }

  function calibrationMarkerStatus({ sensorCount, calibrated, exceptions, remaining }) {
    if (sensorCount > 0 && calibrated === sensorCount) return 'complete';
    if (exceptions > 0 && remaining === 0 && calibrated + exceptions === sensorCount) return 'complete-with-exceptions';
    if (calibrated > 0 || exceptions > 0) return 'in-progress';
    return 'pending';
  }

  const CALIBRATION_MARKER_LABELS = {
    complete: 'Complete',
    'complete-with-exceptions': 'Complete with exceptions',
    'in-progress': 'In progress',
    pending: 'Awaiting calibration',
  };

  function cacheKey(address) {
    return String(address || '').trim().toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/\s*,\s*/g, ', ');
  }

  function isPlaceholderOffsiteText(value) {
    return /^(?:\d+\s+)?offsites?\s*$/i.test(String(value || '').trim());
  }

  function looksLikeOffsiteAddress(value) {
    const text = String(value || '').trim();
    if (!text || isPlaceholderOffsiteText(text) || !/\b\d{1,6}\s+[A-Za-z]/.test(text)) return false;
    const leadingWord = text.match(/^\d{1,6}\s+([A-Za-z]+)/)?.[1] || '';
    if (/^(offsite|offsites|very|sensor|sensors)$/i.test(leadingWord)) return false;
    return /\b(?:street|st|road|rd|avenue|ave|boulevard|blvd|drive|dr|parkway|pkwy|lane|ln|way|court|ct|highway|hwy|circle|cir|place|pl|terrace|ter|suite|ste)\b/i.test(text)
      || /\b[A-Z]{2}\s+\d{5}(?:-\d{4})?\b/i.test(text);
  }

  function hasSavedLocation(row) {
    return row.location_saved === true
      || Boolean(String(row.address || '').trim())
      || Boolean(coordinate(row));
  }

  function rowKey(row) {
    return `${row.server}\u0000${row.access_point}`;
  }

  const DEFAULT_TUNNEL_HOSTNAME = 'ics1.ca.isensix.com';
  const TUNNEL_HOSTNAMES = new Set([DEFAULT_TUNNEL_HOSTNAME, 'ics3.isensix.com']);

  function tunnelHostname(hostname) {
    const normalized = String(hostname || '').trim().toLowerCase()
      .replace(/^https?:\/\//, '').split(/[/:?#]/)[0];
    return TUNNEL_HOSTNAMES.has(normalized) ? normalized : DEFAULT_TUNNEL_HOSTNAME;
  }

  function serverLinkHtml(server, hostname) {
    const sid = String(server || '').trim();
    if (!/^\d{3}$/.test(sid)) return escapeHtml(sid || 'Unknown SID');
    const url = `https://${tunnelHostname(hostname)}:7${sid}`;
    return `<a class="map-server-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">SID ${escapeHtml(sid)}</a>`;
  }

  const GEOCODE_TIMEOUT_MS = 8000;
  const GEOCODE_DELAY_MS = 1000;
  const CALIBRATION_ADDRESS_PREVIEW_LIMIT = 3;

  async function fetchGeocoderJson(url) {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), GEOCODE_TIMEOUT_MS);
    try {
      const response = await fetch(url, { headers: { Accept: 'application/json' }, signal: controller.signal });
      if (!response.ok) throw new Error(`Geocoder returned ${response.status}`);
      return response.json();
    } catch (error) {
      if (error?.name === 'AbortError') throw new Error('Geocoder request timed out');
      throw error;
    } finally {
      window.clearTimeout(timeout);
    }
  }

  function geocodeQueries(address) {
    const original = String(address || '').trim().replace(/\s+/g, ' ');
    const simplified = original
      .replace(/\s*[-,]?\s*(?:suite|ste|unit|apt|apartment|building|bldg|floor|fl|room|rm)\.?\s*(?:#?\s*[A-Za-z0-9-]+(?:\s*(?:and|&)\s*#?\s*[A-Za-z0-9-]+)?)?/gi, ' ')
      .replace(/\s+(?:rear|front|main)\s*(?:building|bldg)?\.?/gi, ' ')
      .replace(/\s{2,}/g, ' ')
      .replace(/,\s*,/g, ',')
      .replace(/\s+,/g, ',')
      .replace(/,\s+/g, ', ')
      .trim();
    return [...new Set([original, simplified])].filter(query => query.length >= 3);
  }

  async function geocode(address) {
    const key = cacheKey(address);
    if (!key) return null;
    if (geocodeCache[key]) return geocodeCache[key];
    const providers = [
      {
        name: 'Photon',
        url: query => `https://photon.komoot.io/api/?limit=1&q=${encodeURIComponent(query)}`,
        coordinates: payload => payload?.features?.[0]?.geometry?.coordinates,
      },
      {
        name: 'Nominatim',
        url: query => `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(query)}`,
        coordinates: payload => {
          const result = Array.isArray(payload) ? payload[0] : null;
          return result ? [Number(result.lon), Number(result.lat)] : null;
        },
      },
    ];
    let lastError = null;
    for (const query of geocodeQueries(address)) {
      for (const provider of providers) {
        try {
          const coordinates = provider.coordinates(await fetchGeocoderJson(provider.url(query)));
          if (!Array.isArray(coordinates) || coordinates.length < 2) {
            lastError = new Error(`${provider.name} returned no result`);
            continue;
          }
          const result = { latitude: Number(coordinates[1]), longitude: Number(coordinates[0]) };
          if (!Number.isFinite(result.latitude) || !Number.isFinite(result.longitude)) {
            lastError = new Error(`${provider.name} returned invalid coordinates`);
            continue;
          }
          geocodeCache[key] = result;
          saveGeocodeCache();
          return result;
        } catch (error) {
          lastError = error;
        }
      }
    }
    throw lastError || new Error('No geocoder result');
  }

  function wait(milliseconds) {
    return new Promise(resolve => window.setTimeout(resolve, milliseconds));
  }

  function apJobScope(row) {
    return row.job_id ? `job:${row.job_id}` : `server:${row.server}`;
  }

  function apPinDestinations(sourceRows, editRows, coordinateFn, { includeAddresses = false } = {}) {
    const editedKeys = new Set(editRows.map(rowKey));
    const origin = editRows[0];
    const destinations = new Map();
    for (const row of sourceRows) {
      if (apJobScope(row) !== apJobScope(origin)) continue;
      const isAp = Boolean(row.access_point);
      const locationId = Number(row.location_id || row.physical_location_id) || null;
      if (row.uses_job_fallback && !locationId) continue;
      const sharedName = row.location_name || row.physical_location_name;
      const sharedPoint = coordinateFn({
        latitude: row.location_latitude ?? row.physical_location_latitude,
        longitude: row.location_longitude ?? row.physical_location_longitude,
      });
      const point = sharedPoint || (!row.uses_job_fallback && coordinateFn(row));
      const sharedSource = row.physical_location_source || row.location_source;
      const source = sharedPoint ? sharedSource : row.ap_location_source || sharedSource;
      const estimate = !point || (!sharedPoint && row._mapFromAddress) || source === 'address_geocode';
      const sharedAddress = row.location_address || row.physical_location_address;
      const address = String(
        sharedAddress || (row.access_point && Object.hasOwn(row, 'ap_address') ? row.ap_address : row.address) || ''
      ).trim();
      if (!point && !(includeAddresses && address) && !locationId) continue;
      if (isAp && !locationId && row._mapFromAddress && !includeAddresses) continue;
      const name = sharedName || row.name || row.access_point;
      if (!name) continue;
      const key = locationId ? `shared:${locationId}`
        : includeAddresses && address && estimate ? `address:${cacheKey(address)}`
          : JSON.stringify([point, cacheKey(address)]);
      if (!destinations.has(key)) {
        destinations.set(key, { apKeys: new Set(), available: false, destination: null, priority: -2 });
      }
      const group = destinations.get(key);
      const apKey = rowKey(row);
      if (isAp) group.apKeys.add(apKey);
      const available = !editedKeys.has(apKey) || (includeAddresses && (locationId || address && estimate));
      if (available) group.available = true;
      if ((!point && !(includeAddresses && address)) || (!available && !sharedPoint)) continue;

      // Use the shared pin when available. Otherwise prefer a named site or a
      // saved AP pin over an address estimate.
      const priority = sharedPoint ? 3 : !isAp && point ? 2 : !estimate ? 1 : point ? 0 : -1;
      if (priority <= group.priority) continue;
      group.priority = priority;
      const destinationName = locationId || !isAp ? name : includeAddresses && estimate && address
        ? group.destination?.name || 'Saved address' : `${row.access_point} (SID ${row.server})`;
      group.destination = {
        key,
        name: destinationName,
        point, address, locationId, estimate,
        shared: locationId ? {
          name: sharedName || name, address, point: sharedPoint, source: sharedSource,
          notes: row.location_notes || row.physical_location_notes,
          access_hours: row.access_hours, contact_name: row.contact_name,
          contact_phone: row.contact_phone, contact_email: row.contact_email,
        } : null,
      };
    }
    return [...destinations.values()]
      .filter(group => group.available && group.destination)
      .map(({ destination, apKeys }) => {
        const count = apKeys.size;
        const label = [destination.name, destination.address, `${count} AP${count === 1 ? '' : 's'}`]
          .filter(Boolean).join(' \u00b7 ');
        return { ...destination, label };
      })
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  function bindApPinPlacement(state, map, destinations, coordinateFn, initialDestination = null) {
    const { editor, marker } = state;
    const controls = document.createElement('fieldset');
    controls.className = 'map-pin-placement';
    editor.classList.add('map-ap-pin-editor');
    controls.innerHTML = `
      <label>Find address
        <input type="search" data-pin-address placeholder="Street address, city, ZIP">
      </label>
      <button type="button" data-pin-find>Find</button>
      <label class="map-pin-destination">Use existing location
        <select data-pin-destination>
          <option value="">Choose a location</option>
          ${destinations.map((destination, index) => `<option value="${index}">${escapeHtml(destination.label)}</option>`).join('')}
        </select>
      </label>
      <button class="map-pin-current-location" type="button" data-pin-current-location>Use my current location</button>
      <span class="map-pin-placement-status" role="status"></span>`;
    editor.querySelector('[data-map-pin-coordinates]').after(controls);
    global.L.DomEvent.disableClickPropagation(editor);
    global.L.DomEvent.disableScrollPropagation(editor);
    editor.addEventListener('keydown', event => event.stopPropagation());
    const addressInput = controls.querySelector('[data-pin-address]');
    if (state.draft?.address) addressInput.value = state.draft.address;
    const find = controls.querySelector('[data-pin-find]');
    const currentLocation = controls.querySelector('[data-pin-current-location]');
    const destinationSelect = controls.querySelector('[data-pin-destination]');
    const status = controls.querySelector('[role="status"]');
    const save = editor.querySelector('[data-map-pin-save]');
    const cancel = editor.querySelector('[data-map-pin-cancel]');
    const updateSave = () => {
      save.disabled = Boolean(controls.disabled || state.addressLookup || state.locationLookup || state.needsPlacement);
    };
    // Keep the editing marker clear of the controls when the map first opens or snaps.
    function revealPin() {
      const bounds = editor.getBoundingClientRect();
      const container = map.getContainer().getBoundingClientRect();
      const point = map.latLngToContainerPoint(marker.getLatLng());
      const x = point.x + container.left;
      const y = point.y + container.top;
      if (x < bounds.left - 24 || x > bounds.right + 24 || y < bounds.top || y > bounds.bottom + 32) return;
      map.panBy([0, y - Math.min(bounds.bottom + 40, container.bottom - 20)], { animate: false });
    }
    destinationSelect.disabled = destinations.length === 0;
    if (!destinations.length) destinationSelect.options[0].text = 'No saved destinations for this job';

    function snap(point) {
      marker.setLatLng(point);
      state.needsPlacement = false;
      map.setView(point, Math.max(16, map.getZoom()), { animate: false });
      editor.querySelector('[data-map-pin-coordinates]').textContent = 'Drag to fine-tune, then save.';
      revealPin();
    }

    async function findAddress(destination = null) {
      const address = destination?.address || addressInput.value.trim();
      if (find.disabled) return;
      if (!address) { addressInput.focus(); return; }
      cancelLookup();
      if (!destination && destinationSelect.value !== '') {
        const selected = destinations[Number(destinationSelect.value)];
        if (cacheKey(selected?.address) === cacheKey(address)) destination = { ...selected, estimate: true };
      }
      const request = {};
      state.addressLookup = request;
      find.disabled = save.disabled = true;
      status.textContent = 'Finding address…';
      try {
        const estimate = await geocode(address);
        if (!editor.isConnected || state.addressLookup !== request) return;
        const point = estimate && coordinateFn(estimate);
        if (!point) throw new Error('No usable coordinates');
        const keepsLink = state.rows.every(row => cacheKey(row.address) === cacheKey(address));
        state.placement = destination || { address, estimate: true, ...(keepsLink ? {} : { locationId: null }) };
        state.gps = null;
        if (!destination) destinationSelect.value = '';
        snap(point);
        status.textContent = destination?.locationId ? 'Address found. Save pin to join this shared location.'
          : 'Address found. Check the pin before saving.';
      } catch (_) {
        if (editor.isConnected && state.addressLookup === request) {
          status.textContent = 'Address could not be mapped. Try a fuller address or drag the pin.';
        }
      } finally {
        if (state.addressLookup === request) {
          state.addressLookup = null;
          find.disabled = false;
          updateSave();
        }
      }
    }

    function cancelLookup() {
      state.addressLookup = null;
      state.locationLookup = null;
      find.disabled = false;
      currentLocation.disabled = false;
      updateSave();
    }
    currentLocation.addEventListener('click', () => {
      if (!global.navigator?.geolocation) {
        status.textContent = 'Current location is unavailable. You can still drag the pin or find an address.';
        return;
      }
      cancelLookup();
      const request = {};
      state.locationLookup = request;
      currentLocation.disabled = true;
      updateSave();
      status.textContent = 'Getting your current location…';
      const finish = position => {
        if (!editor.isConnected || state.locationLookup !== request) return;
        const point = validPoint(position && [position.coords.latitude, position.coords.longitude]);
        cancelLookup();
        if (!point) {
          status.textContent = 'Could not get your current location. Check location permission or drag the pin.';
          return;
        }
        state.gps = { accuracy: numeric(position.coords.accuracy), timestamp: position.timestamp };
        if (state.placement) state.placement = { ...state.placement, estimate: false };
        snap(point);
        updateSave();
        status.textContent = 'Pin placed at your current location. Check it before saving.';
      };
      try {
        global.navigator.geolocation.getCurrentPosition(finish, () => finish(null),
          { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 });
      } catch (_) {
        finish(null);
      }
    });
    find.addEventListener('click', () => findAddress());
    addressInput.addEventListener('input', () => {
      if (state.addressLookup || state.locationLookup) {
        cancelLookup();
        status.textContent = '';
      }
    });
    addressInput.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); findAddress(); }
    });
    function chooseDestination(destination) {
      cancelLookup();
      state.gps = null;
      addressInput.value = destination.address;
      state.placement = destination;
      if (!destination.point) {
        state.needsPlacement = true;
        findAddress(destination);
        return;
      }
      snap(destination.point);
      updateSave();
      status.textContent = destination.locationId
        ? 'Save pin to join this shared location.'
        : 'Save pin to use this location.';
    }
    destinationSelect.addEventListener('change', () => {
      if (destinationSelect.value !== '') chooseDestination(destinations[Number(destinationSelect.value)]);
    });
    marker.on('dragstart', () => {
      cancelLookup();
      state.dragged = true;
      state.gps = null;
      state.needsPlacement = false;
      if (state.placement) state.placement = { ...state.placement, estimate: false };
      status.textContent = '';
      updateSave();
    });
    updateSave();
    revealPin();
    if (initialDestination) {
      const index = destinations.findIndex(destination => destination.key === initialDestination.key);
      if (index !== -1) destinationSelect.value = String(index);
      chooseDestination(initialDestination);
    }
    return disabled => {
      controls.disabled = cancel.disabled = disabled;
      updateSave();
      if (disabled) marker.dragging.disable();
      else marker.dragging.enable();
    };
  }

  async function persistApPin(state) {
    const { rows, marker, placement, draft, gps } = state;
    const point = marker.getLatLng().wrap();
    const initialEstimate = !state.dragged && rows.every(row => {
      const original = coordinate(row);
      return original?.[0] === point.lat && original[1] === point.lng &&
        (row._mapFromAddress || (row.ap_location_source || row.location_source) === 'address_geocode');
    });
    const isEstimate = placement?.estimate ?? initialEstimate;
    const pin = {
      latitude: point.lat,
      longitude: point.lng,
      location_accuracy_m: gps?.accuracy ?? null,
      location_captured_at: new Date(gps?.timestamp ?? Date.now()).toISOString(),
      location_source: gps ? 'gps' : isEstimate ? 'address_geocode' : 'manual',
    };
    const addresses = rows.map(row => placement ? placement.address
      : draft?.address ?? (Object.hasOwn(row, 'ap_address') ? row.ap_address || '' : row.address || ''));
    const response = await fetch(`${CONFIG.WORKER_URL}/ap-locations/batch`, {
      method: 'POST',
      headers: { ...(typeof global.siteApiHeaders === 'function' ? global.siteApiHeaders() : {}), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(placement && Object.hasOwn(placement, 'locationId') ? { location_id: placement.locationId } : {}),
        locations: rows.map((row, index) => ({
          server: row.server, access_point: row.access_point,
          address: addresses[index], floor: draft?.floor ?? (row.floor || ''),
          room: draft?.room ?? (row.room || ''), notes: draft?.notes ?? (row.notes || ''),
          ...pin,
        })),
      }),
    });
    if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
    return { point, pin, addresses };
  }

  function updateApPinRows(state, { point, pin, addresses }) {
    const placement = state.placement;
    state.rows.forEach((row, index) => {
      const address = addresses[index];
      if (state.draft) {
        const { floor, room, notes } = state.draft;
        Object.assign(row, { floor, room, notes });
      }
      Object.assign(row, pin, {
        ap_address: address,
        ap_location_source: pin.location_source,
        location_saved: true,
        coordinates_saved: true,
        uses_job_fallback: false,
        _mapLatitude: point.lat,
        _mapLongitude: point.lng,
        _mapFromAddress: false,
      });
      if (placement && Object.hasOwn(placement, 'locationId')) {
        row.location_id = placement.locationId;
        row.location_address = placement.locationId ? placement.shared?.address || '' : '';
        row.location_name = row.physical_location_name = placement.shared?.name || '';
        row.location_notes = row.physical_location_notes = placement.shared?.notes || '';
        row.location_latitude = row.physical_location_latitude = placement.shared?.point?.[0] ?? null;
        row.location_longitude = row.physical_location_longitude = placement.shared?.point?.[1] ?? null;
        row.physical_location_source = placement.shared?.source || null;
        for (const field of ['access_hours', 'contact_name', 'contact_phone', 'contact_email']) {
          row[field] = placement.shared?.[field] || '';
        }
        row.name = row.physical_location_name || row.access_point;
      }
      if (placement || state.draft) row.address = row.location_address || address;
    });
  }

  function apSensorLabel(row) {
    const count = Number(row.sensor_count) || 0;
    return `${count} sensor${count === 1 ? '' : 's'}`;
  }

  function apSensorButton(row, label) {
    return `<button type="button" class="map-ap-sensor-toggle" data-map-ap-sensors="${escapeHtml(encodeURIComponent(rowKey(row)))}" aria-label="View ${apSensorLabel(row)} for ${escapeHtml(row.access_point)} on SID ${escapeHtml(row.server)}" aria-haspopup="dialog">${escapeHtml(label)}</button>`;
  }

  function buildPopup(row, groupedCount = 1, fallbackJobName = '', includeJobName = true, showSensorList = false, match = null) {
    const location = [row.address, row.floor && `Floor ${row.floor}`, row.room && `Room ${row.room}`]
      .filter(Boolean).join(' · ');
    const jobName = String(row.job_name || row.server_customer || fallbackJobName || '').trim();
    const sharedLocation = String(row.location_name || '').trim();
    const coordinateSource = row.ap_location_source || row.location_source;
    const source = row._mapFromAddress
      ? 'Address geocoded for this view'
      : coordinateSource === 'address_geocode'
        ? 'Saved address estimate'
        : coordinateSource === 'manual'
          ? 'Manually moved pin'
          : coordinateSource === 'gps'
            ? 'GPS coordinates captured'
            : 'Saved coordinates';
    const adjustKey = encodeURIComponent(rowKey(row));
    const sensorLabel = apSensorLabel(row);
    const sensorControl = showSensorList && Number(row.sensor_count) > 0
      ? apSensorButton(row, `View ${sensorLabel}`)
      : sensorLabel;
    const matchHint = match ? `<span class="map-ap-search-match">${escapeHtml(apSensorMatchText(match))}</span>` : '';
    return `<details class="map-ap-details" data-map-ap-key="${escapeHtml(adjustKey)}">
      <summary><span class="map-ap-summary-name">${escapeHtml(row.access_point)}${matchHint}</span><span class="map-ap-summary-count">${sensorLabel}</span></summary>
      <div class="map-ap-detail-body">
        ${includeJobName && jobName ? `<div class="map-job-name">${escapeHtml(jobName)}</div>` : ''}
        ${serverLinkHtml(row.server, row.server_hostname)} · ${sensorControl}<br>
        ${calibrationCountsHtml(groupSummary([row]))}<br>
        ${sharedLocation ? `<span class="map-location-name">${escapeHtml(sharedLocation)}</span><br>` : ''}
        ${location ? `${escapeHtml(location)}<br>` : ''}
        <small>${escapeHtml(source)}${groupedCount > 1 ? ` · ${groupedCount} APs at this point` : ''}</small><br>
        <button type="button" class="map-pin-adjust" data-map-adjust="${escapeHtml(adjustKey)}">Move pin</button>
        <button type="button" class="map-location-edit" data-map-location="${escapeHtml(adjustKey)}">${row.location_id ? 'Edit location details' : 'Add location details'}</button>
      </div>
    </details>`;
  }

  function apSensorMatchText({ count, example }) {
    return `${count} matching sensor${count === 1 ? '' : 's'}${example ? ` · ${example}` : ''}`;
  }

  function matchApSearch(rows, { query = '', sensors = [] } = {}) {
    const sensorMatches = new Map();
    if (query) {
      for (const sensor of sensors) {
        const fields = [sensor.sensor_name, sensor.zone];
        if (!fields.some(value => String(value ?? '').toLowerCase().includes(query))) continue;
        const key = rowKey({ server: sensor.server, access_point: String(sensor.access_point ?? '').trim() });
        if (!sensorMatches.has(key)) sensorMatches.set(key, { count: 0, example: fields.filter(Boolean).join(' · ') });
        sensorMatches.get(key).count++;
      }
    }
    const results = query ? rows.filter(row => sensorMatches.has(rowKey(row)) ||
      [row.access_point, `SID ${row.server}`].some(value => String(value ?? '').toLowerCase().includes(query))) : rows;
    return { results, sensorMatches };
  }

  function apSearchMessage(count, { query, loading, failed }, canSearchSensors) {
    if (!query) return '';
    const matching = `${count} matching AP${count === 1 ? '' : 's'}`;
    if (loading) return `${matching} · Searching sensors…`;
    if (failed) return `${matching} · Sensor search unavailable. Edit your search to retry.`;
    if (count) return matching;
    return canSearchSensors ? 'No matching APs or sensors.' : 'No matching APs.';
  }

  function createApSearch(fetchSensors, getRows, onChange) {
    const state = {};
    let timer;
    let pending;

    async function loadSensors() {
      const request = new AbortController();
      pending = request;
      try {
        const sensors = await fetchSensors(getRows(), request.signal);
        if (pending === request) state.sensors = sensors;
      } catch (_) {
        if (pending === request) state.failed = true;
      } finally {
        if (pending === request) {
          pending = null;
          state.loading = false;
          if (state.query) onChange();
        }
      }
    }

    function update(query, notify = true) {
      state.query = query.trim().toLowerCase();
      state.failed = false;
      clearTimeout(timer);
      state.loading = Boolean(state.query && fetchSensors && !state.sensors && getRows().length);
      if (state.loading && !pending) timer = setTimeout(loadSensors, 220);
      if (notify) onChange();
    }

    function reset() {
      clearTimeout(timer);
      pending?.abort();
      pending = null;
      Object.assign(state, { query: '', sensors: undefined, loading: false, failed: false });
    }

    return { state, update, reset };
  }

  function dashboardApResults(group, page, options, search = {}) {
    const { results, sensorMatches } = matchApSearch(group.rows, search);
    const pageSize = AP_POPUP_PAGE_SIZE;
    const pageCount = Math.max(1, Math.ceil(results.length / pageSize));
    const currentPage = Math.min(Math.max(0, Number(page) || 0), pageCount - 1);
    const pageRows = results.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
    const canViewSensors = typeof options.onViewSensors === 'function';
    const rowsByJob = dashboardRowsByJob(pageRows, options.jobName);
    const jobSections = [...rowsByJob.entries()].map(([jobName, rowsForJob]) =>
      `<div class="map-job-section">${rowsByJob.size > 1 ? `<strong class="map-job-name">${escapeHtml(jobName)}</strong>` : ''}${rowsForJob.map(row => buildPopup(row, group.rows.length, '', false, canViewSensors, sensorMatches.get(rowKey(row)))).join('<hr>')}</div>`
    ).join('');
    const pagination = pageCount > 1
      ? `<div class="map-job-pagination"><button type="button" data-map-page="${currentPage - 1}" ${currentPage === 0 ? 'disabled' : ''}>Previous</button><span>APs ${currentPage * pageSize + 1}-${Math.min(results.length, (currentPage + 1) * pageSize)} of ${results.length}</span><button type="button" data-map-page="${currentPage + 1}" ${currentPage >= pageCount - 1 ? 'disabled' : ''}>Next</button></div>` : '';
    const message = apSearchMessage(results.length, search, Boolean(options.fetchApSensors));
    return `<div data-map-popup-page><div class="map-ap-search-status" role="status">${message}</div>${jobSections}${pagination}</div>`;
  }

  function dashboardRowsByJob(rows, fallbackName) {
    const rowsByJob = new Map();
    for (const row of rows) {
      const name = String(row.job_name || row.server_customer || fallbackName || '').trim() || 'Unassigned job';
      if (!rowsByJob.has(name)) rowsByJob.set(name, []);
      rowsByJob.get(name).push(row);
    }
    return rowsByJob;
  }

  function buildDashboardPopup(group, options = {}, page = 0) {
    const summary = groupSummary(group.rows);
    const totalSensors = summary.sensorCount;
    const status = calibrationMarkerStatus(summary);
    const completion = status === 'complete' || status === 'complete-with-exceptions'
      ? `<strong>${CALIBRATION_MARKER_LABELS[status]}</strong>` : '';
    const canViewSensors = typeof options.onViewSensors === 'function';
    const sensorTotal = `${totalSensors.toLocaleString()} sensor${totalSensors === 1 ? '' : 's'} at this location`;
    const locationSensorLink = canViewSensors && totalSensors > 0
      ? `<button type="button" class="map-ap-sensor-toggle map-location-sensor-link" data-map-location-sensors aria-haspopup="dialog">${sensorTotal}</button>`
      : `<strong>${sensorTotal}</strong>`;
    const locationIds = [...new Set(group.rows.map(row => Number(row.location_id)).filter(id => Number.isInteger(id) && id > 0))];
    const sharedLocationId = locationIds.length === 1 && group.rows.every(row => Number(row.location_id) === locationIds[0])
      ? locationIds[0]
      : null;
    const groupAdjust = canBulkMoveRows(group.rows, coordinate)
      ? `<button type="button" class="map-pin-adjust" data-map-adjust-group="true">Move all ${group.rows.length} APs at this location</button>`
      : '';
    const groupLocationAction = `<button type="button" class="map-location-edit" data-map-location-group="true">${sharedLocationId ? 'Edit location details' : 'Create location details'}</button>`;
    const sharedLocationDetails = sharedLocationId ? locationDetailsHtml(group.rows[0]) : '';
    const jobNames = [...dashboardRowsByJob(group.rows, options.jobName).keys()];
    const groupJobName = jobNames.length === 1 ? jobNames[0] : '';
    const searchLabel = options.fetchApSensors ? 'Search APs or sensors' : 'Search APs';
    return `<div class="map-location-summary">${groupJobName ? `<strong class="map-job-name">${escapeHtml(groupJobName)}</strong>` : jobNames.length > 1 ? `<strong class="map-job-name">${jobNames.length} jobs at this location</strong>` : ''}${sharedLocationId && group.rows[0].location_name ? `<strong class="map-location-name">${escapeHtml(group.rows[0].location_name)}</strong>` : ''}${sharedLocationDetails}${locationSensorLink}<span>${group.rows.length} AP${group.rows.length === 1 ? '' : 's'} &middot; ${calibrationCountsHtml(summary)}</span>${completion}<div class="map-location-actions">${groupLocationAction}${groupAdjust}</div></div><input class="map-ap-search" data-map-ap-search type="search" aria-label="${searchLabel}" placeholder="${searchLabel}" autocomplete="off">${dashboardApResults(group, page, options)}`;
  }

  function calibrationCountsHtml({ calibrated, exceptions, remaining }) {
    return `${calibrated} calibrated${exceptions ? ` &middot; ${exceptions} exception${exceptions === 1 ? '' : 's'}` : ''} &middot; ${remaining} remaining`;
  }


  function groupSummary(rows) {
    const sensorCount = rows.reduce((sum, row) => sum + (Number(row.sensor_count) || 0), 0);
    const remaining = rows.reduce((sum, row) => sum + (Number(row.remaining) || 0), 0);
    const calibrated = rows.reduce((sum, row) => sum + (Number(row.calibrated_count) || 0), 0);
    const exceptions = rows.reduce((sum, row) => sum + (Number(row.exception_count) || 0), 0);
    return { sensorCount, remaining, calibrated, exceptions };
  }

  function locationDetailsHtml(row) {
    if (!row?.location_id) return '';
    const details = [
      row.access_hours && `Hours: ${row.access_hours}`,
      row.contact_name && `Contact: ${row.contact_name}`,
      row.contact_phone,
      row.contact_email,
    ].filter(Boolean).map(value => `<span>${escapeHtml(value)}</span>`).join('<br>');
    const notes = String(row.location_notes || '').trim();
    return details || notes
      ? `<div class="map-location-details">${details}${notes ? `${details ? '<br>' : ''}<span>${escapeHtml(notes)}</span>` : ''}</div>`
      : '';
  }

  function locationGroupKey(point) {
    const [latitude, longitude] = point;
    const latitudeStep = LOCATION_GROUP_METERS / 111320;
    const longitudeStep = LOCATION_GROUP_METERS / (111320 * Math.max(0.2, Math.cos(latitude * Math.PI / 180)));
    return `${Math.round(latitude / latitudeStep)}:${Math.round(longitude / longitudeStep)}`;
  }

  function mapClusterRadiusPixels(zoom) {
    return Math.max(16, Math.min(72, 72 - Math.max(0, zoom - 4) * 7));
  }

  function locationGroupingControl(container, storageSuffix, onChange) {
    const slider = container?.querySelector('input');
    if (!slider) return { meters: LOCATION_GROUP_METERS, setDisabled() {} };
    const output = container.querySelector('output');
    const key = `isensix_map_group_meters_${storageSuffix}`;
    const normalize = value => Number.isFinite(value) && value >= MIN_GROUP_METERS && value <= MAX_GROUP_METERS
      ? value : LOCATION_GROUP_METERS;
    const control = { meters: LOCATION_GROUP_METERS, setDisabled(disabled) { slider.disabled = disabled; } };
    slider.min = MIN_GROUP_METERS;
    slider.max = MAX_GROUP_METERS;
    slider.step = 5;
    try { control.meters = normalize(Number(localStorage.getItem(key))); } catch (_) { /* storage is optional */ }
    slider.value = control.meters;
    function showDistance() {
      output.value = `${control.meters} m`;
      slider.setAttribute('aria-valuetext', `${control.meters} meters`);
    }
    showDistance();
    slider.addEventListener('input', () => {
      control.meters = normalize(Number(slider.value));
      showDistance();
    });
    slider.addEventListener('change', () => {
      try { localStorage.setItem(key, String(control.meters)); } catch (_) { /* storage is optional */ }
      onChange();
    });
    return control;
  }

  function markerRadius(sensorCount, maxRadius) {
    return Math.max(8, Math.min(maxRadius, 8 + Math.sqrt(Math.max(1, Number(sensorCount) || 0))));
  }

  function addMarkerCountLabel(map, point, count) {
    return global.L.marker(point, {
      icon: global.L.divIcon({
        className: 'map-marker-count-icon',
        html: `<span class="map-marker-count-label">${escapeHtml((Number(count) || 0).toLocaleString())}</span>`,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      }),
      interactive: false,
      keyboard: false,
      zIndexOffset: 1000,
    }).addTo(map);
  }

  function jobMarkerTooltip(group) {
    const names = [];
    const seen = new Set();
    group.rows.forEach(row => {
      const name = String(row.job_name || row.customer || 'Unassigned job').trim() || 'Unassigned job';
      const key = String(row.job_id || name);
      if (seen.has(key)) return;
      seen.add(key);
      names.push(name);
    });
    if (!names.length) return `${Number(group.sensorCount) || 0} sensors`;
    const visible = names.slice(0, 3).map(escapeHtml).join(', ');
    const remaining = names.length - 3;
    return `${visible}${remaining > 0 ? `, ${remaining} more...` : ''}`;
  }

  function mapLocationGroups(sourceRows, map, coordinateFn, meters = LOCATION_GROUP_METERS) {
    const points = new Map();
    sourceRows.forEach((row, index) => {
      const point = coordinateFn(row);
      if (!point) return;
      const key = point.join(',');
      if (!points.has(key)) points.set(key, { point, indexes: [] });
      points.get(key).indexes.push(index);
    });

    const nearbyGroups = [];
    const latitudeSpan = meters / 110000;
    const sortedPoints = [...points.values()].sort((a, b) => a.point[0] - b.point[0]);
    for (const { point, indexes } of sortedPoints) {
      let nearest = null;
      let nearestDistance = Infinity;
      for (let i = nearbyGroups.length - 1; i >= 0; i--) {
        const candidate = nearbyGroups[i];
        if (point[0] - candidate.point[0] > latitudeSpan) break;
        const distance = map.distance(candidate.point, point);
        if (distance <= meters && distance < nearestDistance) {
          nearest = candidate;
          nearestDistance = distance;
        }
      }
      if (nearest) nearest.indexes.push(...indexes);
      else nearbyGroups.push({ point, indexes });
    }
    const baseGroups = nearbyGroups.map(({ point, indexes }) => ({
      point, rows: indexes.sort((a, b) => a - b).map(index => sourceRows[index]),
    }));
    if (map.getZoom() >= 16) return baseGroups;

    const radius = mapClusterRadiusPixels(map.getZoom());
    const radiusSquared = radius * radius;
    const clusters = [];
    baseGroups.forEach(baseGroup => {
      const projected = map.project(baseGroup.point, map.getZoom());
      let closest = null;
      let closestDistance = Infinity;
      clusters.forEach(cluster => {
        const dx = projected.x - cluster.projected.x;
        const dy = projected.y - cluster.projected.y;
        const distance = dx * dx + dy * dy;
        if (distance <= radiusSquared && distance < closestDistance) {
          closest = cluster;
          closestDistance = distance;
        }
      });
      if (!closest) {
        clusters.push({ point: baseGroup.point, rows: [...baseGroup.rows], projected });
        return;
      }
      closest.rows.push(...baseGroup.rows);
      const points = closest.rows.map(row => coordinateFn(row));
      closest.point = [
        points.reduce((sum, point) => sum + point[0], 0) / points.length,
        points.reduce((sum, point) => sum + point[1], 0) / points.length,
      ];
      closest.projected = map.project(closest.point, map.getZoom());
    });
    return clusters.map(({ point, rows }) => ({ point, rows }));
  }

  function jobMarkerStyle(group) {
    const sensorRows = group.rows.filter(row => row.location_kind === 'sensor_location');
    const assessedRows = sensorRows.length
      ? sensorRows
      : group.rows.filter(row => row.location_kind !== 'legacy_offsite');
    const needsAttention = sensorRows.some(row => row.uses_job_fallback);
    const verified = assessedRows.length > 0 && assessedRows.every(row => {
      const source = String(row.ap_location_source || row.location_source || '').toLowerCase();
      return !row._mapFromAddress && !row.uses_job_fallback && (source === 'manual' || source === 'gps');
    });
    if (needsAttention) return { color: '#c92a2a', fillColor: '#ff8787' };
    if (verified) return { color: '#2f9e44', fillColor: '#69db7c' };
    return { color: '#d8782f', fillColor: '#f0a04b' };
  }

  function canBulkMoveRows(rows, coordinateFn) {
    const apRows = rows.filter(row => {
      const accessPoint = String(row.access_point || '').trim();
      return accessPoint && !/^no access point$/i.test(accessPoint);
    });
    if (apRows.length < 2 || apRows.length !== rows.length) return false;
    const points = apRows.map(row => coordinateFn(row));
    if (points.some(point => !point)) return false;
    const jobs = new Set(apRows.map(row => String(row.job_id || row.job_name || row.customer || row.server_customer || 'unassigned')));
    const locations = new Set(points.map(point => locationGroupKey(point)));
    return jobs.size === 1 && locations.size === 1;
  }

  function legacyOffsiteRows(job) {
    const raw = String(job.offsites || '').trim();
    if (!raw || /^(none|no|n\/a|na|unknown|0)$/i.test(raw)) return [];
    const fullAddresses = [...new Set((raw.match(/\b\d{1,6}\s+[^,\n]+,\s*[^,\n]+,\s*[A-Z]{2}\s+\d{5}(?:-\d{4})?\b/gi) || []).map(value => value.trim()))];
    const rawCandidates = fullAddresses.length > 1 ? fullAddresses : raw.split(/\r?\n+/).map(value => value.trim()).filter(value => {
      return value && !/^https?:\/\//i.test(value) && looksLikeOffsiteAddress(value);
    });
    const candidates = [...new Set(rawCandidates)];
    return candidates.map((value, index) => {
      const address = value
        .replace(/^\d+\s+sensors?\s+at\s*:?\s*/i, '')
        .replace(/^off[- ]?site\s*:?\s*/i, '')
        .trim();
      return {
        job_id: job.job_id,
        job_name: job.job_name,
        customer: job.customer,
        location_kind: 'legacy_offsite',
        location_role: 'offsite',
        name: `Offsite ${index + 1}`,
        address,
        notes: raw,
        sensor_count: 0,
        job_sensors: Number(job.sensors) || 0,
        calibrated_count: 0,
        exception_count: 0,
        remaining: 0,
      };
    });
  }

  function jobRows(payload) {
    const jobs = Array.isArray(payload?.jobs) ? payload.jobs : [];
    const jobById = new Map(jobs.map(job => [String(job.job_id), job]));
    const structuredLocations = Array.isArray(payload?.locations) ? payload.locations : [];
    const adoptedMainLocationIds = new Set();
    const mainLocations = new Map();
    structuredLocations.forEach(location => {
      const job = jobById.get(String(location.job_id));
      const matchesMainAddress = location.location_role !== 'main_site'
        && job
        && /^(none|no|n\/a|na|unknown|0)$/i.test(String(job.offsites || '').trim())
        && cacheKey(location.physical_location_address || location.address) === cacheKey(job.site_address);
      if (location.location_role === 'main_site' || matchesMainAddress) {
        mainLocations.set(String(location.job_id), location);
        if (location.job_location_id) adoptedMainLocationIds.add(Number(location.job_location_id));
      }
    });
    const rows = [];
    jobs.forEach(job => {
      const savedMain = mainLocations.get(String(job.job_id));
      rows.push({
        ...job,
        ...savedMain,
        location_kind: 'job_site',
        location_role: 'main_site',
        name: savedMain?.name || 'Main site',
        address: savedMain?.physical_location_address || savedMain?.address || job.site_address || '',
        latitude: savedMain?.physical_location_latitude ?? savedMain?.latitude,
        longitude: savedMain?.physical_location_longitude ?? savedMain?.longitude,
        location_source: savedMain?.physical_location_source || savedMain?.location_source,
        job_location_id: savedMain?.job_location_id || null,
        sensor_count: Number(job.sensors) || 0,
        job_sensors: Number(job.sensors) || 0,
        calibrated_count: 0,
        exception_count: 0,
        remaining: Number(job.sensors) || 0,
      });
    });
    const seenOffsiteKeys = new Set();
    structuredLocations.filter(location => location.location_role !== 'main_site'
      && !isPlaceholderOffsiteText(location.address)
      && !adoptedMainLocationIds.has(Number(location.job_location_id))).forEach(location => {
      const key = [
        location.job_id,
        location.location_role || 'offsite',
        location.name || location.physical_location_name || '',
        location.physical_location_address || location.address || '',
      ].map(value => cacheKey(value)).join('|');
      if (seenOffsiteKeys.has(key)) return;
      seenOffsiteKeys.add(key);
      rows.push({
      ...location,
      location_kind: 'job_location',
      address: location.physical_location_address || location.address || '',
      latitude: location.physical_location_latitude ?? location.latitude,
      longitude: location.physical_location_longitude ?? location.longitude,
      location_source: location.physical_location_source || location.location_source,
      name: location.name || location.physical_location_name || (location.location_role === 'main_site' ? 'Main site' : 'Offsite'),
      sensor_count: 0,
      job_sensors: Number(location.sensors) || 0,
      calibrated_count: 0,
      exception_count: 0,
      remaining: 0,
      });
    });
    (payload?.ap_locations || []).forEach(location => {
      const job = jobById.get(String(location.job_id));
      const savedMain = mainLocations.get(String(location.job_id));
      const hasApCoordinates = location.latitude !== null && location.latitude !== undefined
        && location.longitude !== null && location.longitude !== undefined;
      rows.push({
        ...location,
        location_kind: 'sensor_location',
        location_role: 'sensor_location',
        name: location.physical_location_name || location.access_point,
        job_name: location.job_name || job?.job_name || location.server_customer || '',
        customer: job?.customer || location.server_customer || '',
        ap_address: Object.hasOwn(location, 'ap_address') ? location.ap_address || '' : location.address || '',
        address: location.address || savedMain?.physical_location_address || savedMain?.address || job?.site_address || '',
        latitude: location.latitude ?? savedMain?.physical_location_latitude ?? savedMain?.latitude,
        longitude: location.longitude ?? savedMain?.physical_location_longitude ?? savedMain?.longitude,
        uses_job_fallback: !location.location_id && !location.address && !hasApCoordinates,
        job_sensors: Number(job?.sensors) || 0,
      });
    });
    const structuredOffsiteKeys = new Set(structuredLocations
      .filter(location => location.location_role !== 'main_site' && (location.physical_location_address || location.address))
      .map(location => `${location.job_id}|${cacheKey(location.physical_location_address || location.address)}`));
    jobs.forEach(job => legacyOffsiteRows(job)
      .filter(row => !structuredOffsiteKeys.has(`${row.job_id}|${cacheKey(row.address)}`))
      .forEach(row => rows.push(row)));
    return rows;
  }

  function jobRoleLabel(row) {
    if (row.location_kind === 'job_site') return 'Main site';
    if (row.location_kind === 'sensor_location') return 'Mapped sensor location';
    return 'Offsite';
  }

  function jobLocationDetails(row) {
    const addressKey = cacheKey(row.address);
    const details = [
      row.access_hours && `Hours: ${row.access_hours}`,
      row.contact_name && `Contact: ${row.contact_name}`,
      row.contact_phone,
      row.contact_email,
      row.physical_location_notes,
      row.notes && row.location_kind !== 'legacy_offsite' && row.notes,
    ].filter(Boolean)
      .filter(value => !addressKey || cacheKey(value) !== addressKey);
    return details.length ? `<div class="map-location-details">${details.map(value => escapeHtml(value)).join('<br>')}</div>` : '';
  }

  const JOB_POPUP_PAGE_SIZE = 3;

  function locationSensorCount(group) {
    const countsByJob = new Map();
    let orphanCount = 0;
    group.rows.filter(row => row.location_kind === 'sensor_location').forEach(row => {
      const count = Number(row.sensor_count) || 0;
      if (row.job_id) countsByJob.set(String(row.job_id), (countsByJob.get(String(row.job_id)) || 0) + count);
      else orphanCount += count;
    });
    group.rows.filter(row => row.location_kind === 'job_site' && row.job_id).forEach(row => {
      const key = String(row.job_id);
      if (!countsByJob.has(key)) countsByJob.set(key, Number(row.job_sensors) || 0);
    });
    return [...countsByJob.values()].reduce((sum, count) => sum + count, orphanCount);
  }

  function buildJobApSection(group, page = 0, coordinateFn = coordinate) {
    const sensorRows = group.rows.filter(row => row.location_kind === 'sensor_location' && row.access_point);
    if (!sensorRows.length) return '';
    const pageCount = Math.max(1, Math.ceil(sensorRows.length / JOB_POPUP_PAGE_SIZE));
    const currentPage = Math.min(Math.max(0, Number(page) || 0), pageCount - 1);
    const pageRows = sensorRows.slice(currentPage * JOB_POPUP_PAGE_SIZE, (currentPage + 1) * JOB_POPUP_PAGE_SIZE);
    const apRows = pageRows.map(row => `<div class="map-job-ap-row"><div><strong>${escapeHtml(row.access_point)}</strong><span>${escapeHtml(row.job_name || row.customer || 'Unassigned job')} &middot; ${Number(row.sensor_count) || 0} sensors</span>${row.address ? `<span>${escapeHtml(row.address)}</span>` : ''}</div><button type="button" class="map-pin-adjust" data-map-move-ap="${escapeHtml(encodeURIComponent(rowKey(row)))}">Move pin</button></div>`).join('');
    const pageStart = currentPage * JOB_POPUP_PAGE_SIZE + 1;
    const pageEnd = Math.min(sensorRows.length, (currentPage + 1) * JOB_POPUP_PAGE_SIZE);
    const pageControls = pageCount > 1 ? `<div class="map-job-pagination"><button type="button" data-map-page="${currentPage - 1}" ${currentPage === 0 ? 'disabled' : ''}>Previous</button><span>APs ${pageStart}-${pageEnd} of ${sensorRows.length}</span><button type="button" data-map-page="${currentPage + 1}" ${currentPage >= pageCount - 1 ? 'disabled' : ''}>Next</button></div>` : '';
    const moveAll = canBulkMoveRows(sensorRows, coordinateFn)
      ? `<button type="button" class="map-pin-adjust" data-map-move-all>Move all ${sensorRows.length} APs from this location</button>`
      : '';
    return `<section class="map-job-ap-section"><div class="map-job-ap-heading"><strong>Access points</strong><span>${sensorRows.length} APs at this location</span>${moveAll}</div>${apRows}${pageControls}</section>`;
  }

  function buildJobPopupPage(group, page = 0) {
    const groupedJobs = new Map();
    group.rows.forEach(row => {
      const key = String(row.job_id || row.job_name || row.customer || 'unassigned');
      if (!groupedJobs.has(key)) groupedJobs.set(key, []);
      groupedJobs.get(key).push(row);
    });
    const jobEntries = [...groupedJobs.values()];
    const pageCount = Math.max(1, Math.ceil(jobEntries.length / JOB_POPUP_PAGE_SIZE));
    const currentPage = Math.min(Math.max(0, Number(page) || 0), pageCount - 1);
    const pageRows = jobEntries.slice(currentPage * JOB_POPUP_PAGE_SIZE, (currentPage + 1) * JOB_POPUP_PAGE_SIZE);
    const jobSections = pageRows.map(rowsForJob => {
      const first = rowsForJob[0];
      const name = String(first.job_name || first.customer || 'Unassigned job').trim();
      const href = first.job_name ? `jobs.html?job=${encodeURIComponent(first.job_name)}` : 'jobs.html';
      const job = group.jobsById.get(String(first.job_id));
      const totalSensors = Number(job?.sensors ?? job?.job_sensors) || rowsForJob.reduce((sum, row) => sum + (Number(row.sensor_count) || 0), 0);
      const locationRows = rowsForJob.filter(row => row.location_kind !== 'sensor_location').map(row => {
        const mappedSensors = Number(row.sensor_count) || 0;
        const address = String(row.address || '').trim();
        const label = row.name || row.access_point || jobRoleLabel(row);
        const moveJob = row.location_kind === 'job_site' && row.job_id && coordinate(row)
          ? `<button type="button" class="map-pin-adjust" data-map-move-job="${escapeHtml(String(row.job_id))}">Move main site pin</button>`
          : '';
        const moveLocationKey = row.job_location_id
          ? `id:${row.job_location_id}`
          : `key:${encodeURIComponent(`${row.job_id || ''}|${cacheKey(row.address)}`)}`;
        const moveLocation = row.location_kind === 'job_location' || row.location_kind === 'legacy_offsite'
          ? `<button type="button" class="map-pin-adjust" data-map-move-location="${escapeHtml(moveLocationKey)}">Move location</button>`
          : '';
        const deleteLocation = row.job_location_id && row.location_role === 'offsite'
          ? `<button type="button" class="map-pin-adjust map-location-delete" data-map-delete-location="${escapeHtml(String(row.job_location_id))}">Delete location</button>`
          : '';
        return `<div class="map-job-location-row"><strong>${escapeHtml(label)}</strong><span>${escapeHtml(jobRoleLabel(row))}${mappedSensors ? ` · ${mappedSensors} sensors mapped here` : ''}</span>${address ? `<span>${escapeHtml(address)}</span>` : ''}${jobLocationDetails(row)}<span class="map-location-actions">${moveJob}${moveLocation}${deleteLocation}</span></div>`;
      }).join('');
      const legacyValue = rowsForJob.find(row => row.location_kind === 'legacy_offsite')?.notes
        || rowsForJob.find(row => row.location_kind === 'job_site')?.offsites || '';
      const legacyNote = /^(none|no|n\/a|na|unknown|0)$/i.test(String(legacyValue).trim()) ? '' : legacyValue;
      return `<section class="map-job-section"><a class="map-job-name map-job-link" href="${escapeHtml(href)}">${escapeHtml(name)}</a><span>Job total: ${totalSensors} sensors</span>${locationRows}${legacyNote ? `<div class="map-location-details"><strong>Existing offsite notes:</strong><br>${escapeHtml(legacyNote)}</div>` : ''}</section>`;
    }).join('');
    const pageStart = currentPage * JOB_POPUP_PAGE_SIZE + 1;
    const pageEnd = Math.min(jobEntries.length, (currentPage + 1) * JOB_POPUP_PAGE_SIZE);
    const pagination = pageCount > 1
      ? `<div class="map-job-pagination"><button type="button" data-map-job-page="${currentPage - 1}" ${currentPage === 0 ? 'disabled' : ''}>Previous</button><span>Jobs ${pageStart}-${pageEnd} of ${jobEntries.length}</span><button type="button" data-map-job-page="${currentPage + 1}" ${currentPage >= pageCount - 1 ? 'disabled' : ''}>Next</button></div>`
      : '';
    return `<div data-map-job-popup-page>${jobSections}${pagination}</div>`;
  }

  function buildJobPopup(group, page = 0, coordinateFn = coordinate) {
    const groupedJobs = new Set(group.rows.map(row => String(row.job_id || row.job_name || row.customer || 'unassigned')));
    const jobCount = groupedJobs.size;
    const sensorRows = group.rows.filter(row => row.location_kind === 'sensor_location' && row.access_point);
    const apSection = buildJobApSection(group, group.popupPage || 0, coordinateFn);
    const recordCount = sensorRows.length || group.rows.length;
    return `<div class="map-location-summary"><strong>${group.sensorCount} sensors represented at this location</strong><span>${jobCount} job${jobCount === 1 ? '' : 's'} &middot; ${recordCount} mapped record${recordCount === 1 ? '' : 's'}</span></div>${buildJobPopupPage(group, page)}${apSection}`;
  }

  function mountJobs(options) {
    const container = typeof options.container === 'string' ? document.getElementById(options.container) : options.container;
    if (!container) return null;
    if (!global.L) {
      container.innerHTML = '<div class="map-empty">Map library could not be loaded.</div>';
      return null;
    }
    const status = options.status ? document.getElementById(options.status) : null;
    const list = options.list ? document.getElementById(options.list) : null;
    const refreshButton = options.refresh ? document.getElementById(options.refresh) : null;
    const geocodeButton = options.geocode ? document.getElementById(options.geocode) : null;
    const searchInput = options.search ? document.getElementById(options.search) : null;
    const map = global.L.map(container, { scrollWheelZoom: true }).setView(DEFAULT_CENTER, DEFAULT_ZOOM);
    global.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);
    let rows = [];
    let markers = [];
    let editState = null;
    let searchTerm = '';
    const grouping = locationGroupingControl(options.grouping && document.getElementById(options.grouping),
      'jobs', () => { if (!editState) renderMarkers(true); });

    function setStatus(message) { if (status) status.textContent = message; }

    function jobCoordinate(row) {
      const point = coordinate(row);
      if (!point || point[0] < 17 || point[0] > 72 || point[1] < -180 || point[1] > -60) return null;
      return point;
    }

    function closePinEditor() {
      if (!editState) return;
      editState.marker.remove();
      editState.editor.remove();
      editState = null;
      grouping.setDisabled(false);
    }

    async function saveApPin() {
      if (!editState) return;
      const state = editState;
      const { rows: editRows, editor } = state;
      const saveButton = editor.querySelector('[data-map-pin-save]');
      state.setSaving(true);
      saveButton.textContent = 'Saving…';
      try {
        updateApPinRows(state, await persistApPin(state));
      } catch (error) {
        state.setSaving(false);
        saveButton.textContent = 'Save pin';
        setStatus(`AP pin could not be saved: ${error.message}`);
        return;
      }
      if (editState === state) {
        closePinEditor();
        renderMarkers(true);
        setStatus(`Saved pin for ${editRows.length} AP${editRows.length === 1 ? '' : 's'}`);
      }
    }

    function beginApPinEdit(rowsToMove) {
      const editRows = (Array.isArray(rowsToMove) ? rowsToMove : [rowsToMove])
        .filter(row => row?.server && row?.access_point);
      const point = editRows.length ? jobCoordinate(editRows[0]) : null;
      if (!editRows.length || !point) {
        setStatus('This AP does not have a map point yet. Map its address first.');
        return;
      }
      closePinEditor();
      const marker = global.L.marker(point, { draggable: true, autoPan: true }).addTo(map);
      const editor = document.createElement('div');
      editor.className = 'map-pin-editor';
      const label = editRows.length === 1 ? editRows[0].access_point : `${editRows.length} APs`;
      editor.innerHTML = `<strong>Move ${escapeHtml(label)} · ${groupSummary(editRows).sensorCount} sensors</strong><span data-map-pin-coordinates>Drag the pin to the actual location.</span><div><button type="button" data-map-pin-cancel>Cancel</button><button type="button" class="primary" data-map-pin-save>Save pin</button></div>`;
      container.appendChild(editor);
      editState = { rows: editRows, marker, editor };
      grouping.setDisabled(true);
      editState.setSaving = bindApPinPlacement(editState, map, apPinDestinations(rows, editRows, jobCoordinate), jobCoordinate);
      const coordinates = editor.querySelector('[data-map-pin-coordinates]');
      marker.on('drag', event => {
        const current = event.target.getLatLng();
        coordinates.textContent = `${current.lat.toFixed(6)}, ${current.lng.toFixed(6)}`;
      });
      editor.querySelector('[data-map-pin-cancel]')?.addEventListener('click', closePinEditor);
      editor.querySelector('[data-map-pin-save]')?.addEventListener('click', saveApPin);
      marker.bindTooltip('Drag to move this AP pin', { permanent: true, direction: 'top', offset: [0, -8] }).openTooltip();
      setStatus(`Moving ${editRows.length} AP${editRows.length === 1 ? '' : 's'} at one location`);
    }

    async function saveJobPin() {
      if (!editState) return;
      const { rows: editRows, marker, editor } = editState;
      const row = editRows[0];
      const point = marker.getLatLng();
      const saveButton = editor.querySelector('[data-map-pin-save]');
      if (saveButton) { saveButton.disabled = true; saveButton.textContent = 'Saving…'; }
      try {
        const response = await fetch(`${CONFIG.WORKER_URL}/job-locations/batch`, {
          method: 'POST',
          headers: { ...(typeof global.siteApiHeaders === 'function' ? global.siteApiHeaders() : {}), 'Content-Type': 'application/json' },
          body: JSON.stringify({ locations: [{
            id: row.job_location_id || null,
            job_info_id: row.job_id,
            location_role: 'main_site',
            name: row.name || 'Main site',
            address: row.address || '',
            latitude: point.lat,
            longitude: point.lng,
            location_source: 'manual',
            notes: row.notes || null,
          }] }),
        });
        if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
        const payload = await response.json();
        const savedId = Number(payload.ids?.[0] || row.job_location_id) || null;
        const mainAddress = row.address || '';
        rows.filter(candidate => String(candidate.job_id) === String(row.job_id)).forEach(candidate => {
          if (candidate.location_kind === 'job_site') candidate.job_location_id = savedId;
          if (candidate.location_kind === 'job_site' || candidate.uses_job_fallback) {
          candidate.latitude = point.lat;
            candidate.longitude = point.lng;
            candidate._mapLatitude = point.lat;
            candidate._mapLongitude = point.lng;
            candidate._mapFromAddress = false;
            if (candidate.uses_job_fallback) candidate.address = candidate.ap_address || mainAddress;
          }
        });
        closePinEditor();
        renderMarkers(true);
        setStatus(`Saved main-site pin for ${row.job_name || row.customer || 'job'}; new unmapped APs will use it by default.`);
      } catch (error) {
        if (saveButton) { saveButton.disabled = false; saveButton.textContent = 'Save pin'; }
        setStatus(`Job site pin could not be saved: ${error.message}`);
      }
    }

    function beginJobPinEdit(row) {
      const point = jobCoordinate(row);
      if (!point) {
        setStatus('Map the main-site address first, then move its pin.');
        return;
      }
      closePinEditor();
      const marker = global.L.marker(point, { draggable: true, autoPan: true }).addTo(map);
      const editor = document.createElement('div');
      editor.className = 'map-pin-editor';
      editor.innerHTML = `<strong>Move ${escapeHtml(row.job_name || row.customer || 'job')} main-site pin</strong><span data-map-pin-coordinates>Drag the pin to the actual location. Future unmapped APs for this job will use it.</span><div><button type="button" data-map-pin-cancel>Cancel</button><button type="button" class="primary" data-map-pin-save>Save pin</button></div>`;
      container.appendChild(editor);
      editState = { rows: [row], marker, editor };
      grouping.setDisabled(true);
      const coordinates = editor.querySelector('[data-map-pin-coordinates]');
      marker.on('drag', event => {
        const current = event.target.getLatLng();
        coordinates.textContent = `${current.lat.toFixed(6)}, ${current.lng.toFixed(6)}`;
      });
      editor.querySelector('[data-map-pin-cancel]')?.addEventListener('click', closePinEditor);
      editor.querySelector('[data-map-pin-save]')?.addEventListener('click', saveJobPin);
      marker.bindTooltip('Drag to move this job site pin', { permanent: true, direction: 'top', offset: [0, -8] }).openTooltip();
      setStatus(`Moving main-site pin for ${row.job_name || row.customer || 'job'}`);
    }

    function rowMatchesSearch(row) {
      if (!searchTerm) return true;
      return [row.job_name, row.customer, row.address, row.name, row.access_point, row.server]
        .some(value => String(value || '').toLowerCase().includes(searchTerm));
    }

    function visibleRows() {
      return rows.filter(rowMatchesSearch);
    }

    function addressOnlyRows(sourceRows = rows) {
      return sourceRows.filter(row => !jobCoordinate(row) && String(row.address || '').trim());
    }

    function geocodeTargetRows(sourceRows = rows) {
      return addressOnlyRows(sourceRows).filter(row => row.location_kind !== 'sensor_location' || !row.uses_job_fallback);
    }

    function uniqueAddressRows(sourceRows) {
      return [...new Map(sourceRows.map(row => [cacheKey(row.address), row])).values()];
    }

    function addressRowKey(row) {
      return `${row.job_id || ''}|${cacheKey(row.address)}`;
    }

    function manualApForJob(row) {
      if (row.location_role !== 'offsite') return null;
      const candidates = rows.filter(candidate => candidate.location_kind === 'sensor_location'
        && String(candidate.job_id) === String(row.job_id)
        && !candidate.uses_job_fallback
        && (candidate.ap_location_source === 'manual' || jobCoordinate(candidate))
        && jobCoordinate(candidate));
      const mainRow = rows.find(candidate => candidate.location_kind === 'job_site'
        && String(candidate.job_id) === String(row.job_id)
        && jobCoordinate(candidate));
      const offsiteCandidates = mainRow
        ? candidates.filter(candidate => locationGroupKey(jobCoordinate(candidate)) !== locationGroupKey(jobCoordinate(mainRow)))
        : candidates;
      return offsiteCandidates.length === 1 ? offsiteCandidates[0] : null;
    }

    async function persistJobLocationRows(sourceRows) {
      const saveRows = sourceRows.filter(row => row.job_id && row.address && row._mapLatitude !== undefined && row._mapLongitude !== undefined);
      const uniqueSaveRows = [...new Map(saveRows.map(row => [
        `${row.job_id}|${row.job_location_id || row.location_kind}|${cacheKey(row.address)}`,
        row,
      ])).values()];
      if (!uniqueSaveRows.length) return { count: 0, ids: [], error: '' };
      try {
        const headers = {
          ...(typeof global.siteApiHeaders === 'function' ? global.siteApiHeaders() : {}),
          'Content-Type': 'application/json',
        };
        const response = await fetch(`${CONFIG.WORKER_URL}/job-locations/batch`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ locations: uniqueSaveRows.map(row => ({
            id: row.job_location_id || null,
            job_info_id: row.job_id,
            location_role: row.location_role === 'main_site' ? 'main_site' : 'offsite',
            name: row.name || (row.location_role === 'main_site' ? 'Main site' : 'Offsite'),
            address: row.address,
            latitude: row._mapLatitude,
            longitude: row._mapLongitude,
            location_source: row.location_source || 'address_geocode',
            notes: row.notes || null,
          })) }),
        });
        if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
        const payload = await response.json();
        uniqueSaveRows.forEach((row, index) => {
          if (payload.ids?.[index]) row.job_location_id = Number(payload.ids[index]);
        });
        return { count: uniqueSaveRows.length, ids: payload.ids || [], error: '' };
      } catch (error) {
        return { count: 0, ids: [], error: ` Coordinates were mapped for this view but could not be saved (${error.message}).` };
      }
    }

    async function mapSingleAddress(row, useManualAp = false) {
      const manualAp = useManualAp ? manualApForJob(row) : null;
      if (useManualAp && !manualAp) {
        setStatus('This offsite does not have exactly one manually moved AP to use as its location.');
        return;
      }
      setStatus(`${useManualAp ? 'Using the AP pin' : 'Mapping address'} for ${row.job_name || row.customer || 'offsite'}…`);
      try {
        const result = manualAp ? jobCoordinate(manualAp) : await geocode(row.address);
        const latitude = Array.isArray(result) ? result[0] : result?.latitude;
        const longitude = Array.isArray(result) ? result[1] : result?.longitude;
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) throw new Error('No coordinates were returned');
        rows.filter(candidate => addressRowKey(candidate) === addressRowKey(row)).forEach(candidate => {
          candidate._mapLatitude = latitude;
          candidate._mapLongitude = longitude;
          candidate._mapFromAddress = !useManualAp;
          candidate.location_source = useManualAp ? 'manual' : 'address_geocode';
        });
        row._mapLatitude = latitude;
        row._mapLongitude = longitude;
        row._mapFromAddress = !useManualAp;
        row.location_source = useManualAp ? 'manual' : 'address_geocode';
        const saved = await persistJobLocationRows([row]);
        renderMarkers(true);
        renderList();
        const counts = mapCounts(visibleRows());
        if (geocodeButton) geocodeButton.hidden = counts.distinctAddressOnly === 0;
        setStatus(`${useManualAp ? 'Linked AP pin' : 'Mapped address'} for ${row.job_name || row.customer || 'offsite'}${saved.count ? ' and saved it' : ''}${saved.error}`);
      } catch (error) {
        setStatus(`Address could not be mapped: ${error.message} Use Place pin to set it manually.`);
      }
    }

    async function saveAddressPin() {
      if (!editState) return;
      const { rows: editRows, marker, editor } = editState;
      const row = editRows[0];
      const point = marker.getLatLng();
      const saveButton = editor.querySelector('[data-map-pin-save]');
      if (saveButton) { saveButton.disabled = true; saveButton.textContent = 'Saving…'; }
      try {
        const matchingRows = rows.filter(candidate => String(candidate.job_id) === String(row.job_id)
          && cacheKey(candidate.address) === cacheKey(row.address));
        matchingRows.forEach(candidate => {
          candidate._mapLatitude = point.lat;
          candidate._mapLongitude = point.lng;
          candidate._mapFromAddress = false;
          candidate.location_source = 'manual';
        });
        const saved = await persistJobLocationRows(matchingRows.length ? matchingRows : [row]);
        closePinEditor();
        renderMarkers(true);
        setStatus(`Saved manual location for ${row.job_name || row.customer || 'offsite'}${saved.error}`);
      } catch (error) {
        if (saveButton) { saveButton.disabled = false; saveButton.textContent = 'Save pin'; }
        setStatus(`Location could not be saved: ${error.message}`);
      }
    }

    function beginAddressPinEdit(row) {
      const mainRow = rows.find(candidate => candidate.location_kind === 'job_site'
        && String(candidate.job_id) === String(row.job_id)
        && jobCoordinate(candidate));
      const point = mainRow ? jobCoordinate(mainRow) : map.getCenter();
      closePinEditor();
      const marker = global.L.marker(point, { draggable: true, autoPan: true }).addTo(map);
      const editor = document.createElement('div');
      editor.className = 'map-pin-editor';
      editor.innerHTML = `<strong>Place ${escapeHtml(row.job_name || row.customer || 'offsite')}</strong><span data-map-pin-coordinates>Drag this pin to the address or offsite location.</span><div><button type="button" data-map-pin-cancel>Cancel</button><button type="button" class="primary" data-map-pin-save>Save pin</button></div>`;
      container.appendChild(editor);
      editState = { rows: [row], marker, editor };
      grouping.setDisabled(true);
      map.setView(point, Math.max(map.getZoom(), mainRow ? 14 : 4));
      const coordinates = editor.querySelector('[data-map-pin-coordinates]');
      marker.on('drag', event => {
        const current = event.target.getLatLng();
        coordinates.textContent = `${current.lat.toFixed(6)}, ${current.lng.toFixed(6)}`;
      });
      editor.querySelector('[data-map-pin-cancel]')?.addEventListener('click', closePinEditor);
      editor.querySelector('[data-map-pin-save]')?.addEventListener('click', saveAddressPin);
      marker.bindTooltip('Drag to place this location', { permanent: true, direction: 'top', offset: [0, -8] }).openTooltip();
      setStatus(`Placing ${row.job_name || row.customer || 'offsite'}; drag the pin and save it.`);
    }

    function beginMappedLocationEdit(row) {
      const point = jobCoordinate(row);
      if (!point) {
        setStatus('This location has an invalid coordinate. Use Place pin from the address list to replace it.');
        return;
      }
      closePinEditor();
      const marker = global.L.marker(point, { draggable: true, autoPan: true }).addTo(map);
      const editor = document.createElement('div');
      editor.className = 'map-pin-editor';
      editor.innerHTML = `<strong>Move ${escapeHtml(row.name || 'offsite location')}</strong><span data-map-pin-coordinates>Drag this pin to the correct location.</span><div><button type="button" data-map-pin-cancel>Cancel</button><button type="button" class="primary" data-map-pin-save>Save pin</button></div>`;
      container.appendChild(editor);
      editState = { rows: [row], marker, editor };
      grouping.setDisabled(true);
      const coordinates = editor.querySelector('[data-map-pin-coordinates]');
      marker.on('drag', event => {
        const current = event.target.getLatLng();
        coordinates.textContent = `${current.lat.toFixed(6)}, ${current.lng.toFixed(6)}`;
      });
      editor.querySelector('[data-map-pin-cancel]')?.addEventListener('click', closePinEditor);
      editor.querySelector('[data-map-pin-save]')?.addEventListener('click', saveAddressPin);
      marker.bindTooltip('Drag to move this location', { permanent: true, direction: 'top', offset: [0, -8] }).openTooltip();
      setStatus(`Moving ${row.name || 'offsite location'}`);
    }

    async function deleteJobLocation(row) {
      const id = Number(row?.job_location_id);
      if (!id) {
        setStatus('This is a legacy note without a saved structured location. Use Place pin to replace it.');
        return;
      }
      if (!window.confirm(`Delete the saved map location for ${row.name || row.address || 'this offsite'}?`)) return;
      try {
        const response = await fetch(`${CONFIG.WORKER_URL}/job-locations/${id}`, {
          method: 'DELETE',
          headers: typeof global.siteApiHeaders === 'function' ? global.siteApiHeaders() : {},
        });
        if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
        rows = rows.filter(candidate => Number(candidate.job_location_id) !== id);
        renderMarkers(true);
        setStatus(`Deleted saved map location for ${row.name || row.address || 'offsite'}`);
      } catch (error) {
        setStatus(`Location could not be deleted: ${error.message}`);
      }
    }

    function mapCounts(sourceRows = rows) {
      const mappedRows = sourceRows.filter(row => jobCoordinate(row));
      const apRows = sourceRows.filter(row => row.location_kind === 'sensor_location');
      const addressOnly = addressOnlyRows(sourceRows);
      return {
        jobs: new Set(sourceRows.map(row => row.job_id).filter(Boolean)).size,
        physicalLocations: new Set(mappedRows.map(row => locationGroupKey(jobCoordinate(row)))).size,
        mappedApRecords: apRows.filter(row => jobCoordinate(row)).length,
        distinctAddressOnly: uniqueAddressRows(addressOnly).length,
        addressOnlyApRecords: apRows.filter(row => !jobCoordinate(row) && String(row.address || '').trim()).length,
      };
    }

    function renderList() {
      if (!list) return;
      const sourceRows = visibleRows();
      const counts = mapCounts(sourceRows);
      const missingRows = uniqueAddressRows(addressOnlyRows(sourceRows)).slice(0, 100);
      const missing = missingRows.map(row => {
        const key = escapeHtml(encodeURIComponent(addressRowKey(row)));
        const manualAp = manualApForJob(row);
        return `<div class="map-unmapped-row"><span>${escapeHtml(row.job_name || row.customer || 'Unassigned job')} &middot; ${escapeHtml(row.address)}</span><span class="map-unmapped-actions"><button type="button" data-map-address="${key}">Map address</button><button type="button" data-map-place-pin="${key}">Place pin</button>${manualAp ? `<button type="button" data-map-use-ap="${key}">Use AP pin</button>` : ''}</span></div>`;
      }).join('');
      list.innerHTML = `<div class="map-summary"><span><strong>${counts.jobs}</strong> active jobs</span><span><strong>${counts.physicalLocations}</strong> distinct mapped locations</span><span><strong>${counts.mappedApRecords}</strong> AP records mapped</span><span><strong>${counts.distinctAddressOnly}</strong> distinct addresses awaiting geocode</span><span><strong>${counts.addressOnlyApRecords}</strong> AP records awaiting location</span></div>${missing ? `<div class="map-unmapped-list"><strong>Distinct addresses awaiting geocode</strong>${missing}</div>` : ''}`;
      list.querySelectorAll('[data-map-address], [data-map-place-pin], [data-map-use-ap]').forEach(button => {
        button.addEventListener('click', () => {
          const decoded = decodeURIComponent(button.dataset.mapAddress || button.dataset.mapPlacePin || button.dataset.mapUseAp || '');
          const row = missingRows.find(candidate => addressRowKey(candidate) === decoded);
          if (!row) return;
          if (button.dataset.mapPlacePin) beginAddressPinEdit(row);
          else mapSingleAddress(row, Boolean(button.dataset.mapUseAp));
        });
      });
    }

    function renderMarkers(preserveView = false) {
      const savedView = preserveView ? { center: map.getCenter(), zoom: map.getZoom() } : null;
      closePinEditor();
      markers.forEach(marker => marker.remove());
      markers = [];
      const grouped = mapLocationGroups(visibleRows(), map, jobCoordinate, grouping.meters);
      grouped.forEach(group => {
        const points = group.rows.map(row => jobCoordinate(row));
        group.point = [
          points.reduce((sum, point) => sum + point[0], 0) / points.length,
          points.reduce((sum, point) => sum + point[1], 0) / points.length,
        ];
        group.jobsById = new Map();
        group.rows.forEach(row => {
          if (!row.job_id) return;
          const existing = group.jobsById.get(String(row.job_id));
          if (!existing || (Number(row.job_sensors) || 0) > (Number(existing.job_sensors) || 0)) group.jobsById.set(String(row.job_id), row);
        });
        group.sensorCount = locationSensorCount(group);
        group.popupPage = 0;
        group.jobPopupPage = 0;
        const markerStyle = jobMarkerStyle(group);
        const marker = global.L.circleMarker(group.point, {
          radius: markerRadius(group.sensorCount, 30),
          ...markerStyle, fillOpacity: 0.86, weight: 2,
        }).addTo(map).bindPopup(buildJobPopup(group, group.jobPopupPage, jobCoordinate)).bindTooltip(jobMarkerTooltip(group), {
          direction: 'top', className: 'map-sensor-tooltip map-job-tooltip', offset: [0, -8],
        });
        const countLabel = addMarkerCountLabel(map, group.point, group.sensorCount);
        const bindPopupControls = () => {
          const popupRoot = marker.getPopup()?.getElement();
          if (popupRoot && global.L.DomEvent?.disableClickPropagation) global.L.DomEvent.disableClickPropagation(popupRoot);
          popupRoot?.querySelectorAll('[data-map-page]').forEach(button => {
            if (button.dataset.mapBound === 'true') return;
            button.dataset.mapBound = 'true';
            button.addEventListener('click', event => {
              event.preventDefault();
              event.stopPropagation();
              global.L.DomEvent?.stopPropagation(event);
              group.popupPage = Number(button.dataset.mapPage) || 0;
              const currentSection = marker.getPopup()?.getElement()?.querySelector('.map-job-ap-section');
              if (!currentSection) return;
              const replacement = document.createElement('div');
              replacement.innerHTML = buildJobApSection(group, group.popupPage, jobCoordinate);
              currentSection.replaceWith(replacement.firstElementChild);
              bindPopupControls();
            });
          });
          popupRoot?.querySelectorAll('[data-map-job-page]').forEach(button => {
            if (button.dataset.mapBound === 'true') return;
            button.dataset.mapBound = 'true';
            button.addEventListener('click', event => {
              event.preventDefault();
              event.stopPropagation();
              global.L.DomEvent?.stopPropagation(event);
              group.jobPopupPage = Number(button.dataset.mapJobPage) || 0;
              const currentPage = marker.getPopup()?.getElement()?.querySelector('[data-map-job-popup-page]');
              if (!currentPage) return;
              const replacement = document.createElement('div');
              replacement.innerHTML = buildJobPopupPage(group, group.jobPopupPage);
              const nextPage = replacement.querySelector('[data-map-job-popup-page]');
              if (nextPage) currentPage.replaceWith(nextPage);
              bindPopupControls();
            });
          });
          popupRoot?.querySelectorAll('[data-map-move-ap]').forEach(button => {
            if (button.dataset.mapBound === 'true') return;
            button.dataset.mapBound = 'true';
            button.addEventListener('click', () => {
              const encodedKey = button.getAttribute('data-map-move-ap') || '';
              const row = group.rows.find(candidate => encodeURIComponent(rowKey(candidate)) === encodedKey);
              if (row) {
                marker.closePopup();
                beginApPinEdit(row);
              }
            });
          });
          popupRoot?.querySelectorAll('[data-map-move-job]').forEach(button => {
            if (button.dataset.mapBound === 'true') return;
            button.dataset.mapBound = 'true';
            button.addEventListener('click', () => {
              const jobId = button.getAttribute('data-map-move-job') || '';
              const row = group.rows.find(candidate => String(candidate.job_id) === jobId && candidate.location_kind === 'job_site');
              if (row) {
                marker.closePopup();
                beginJobPinEdit(row);
              }
            });
          });
          popupRoot?.querySelectorAll('[data-map-move-location]').forEach(button => {
            if (button.dataset.mapBound === 'true') return;
            button.dataset.mapBound = 'true';
            button.addEventListener('click', () => {
              const value = button.getAttribute('data-map-move-location') || '';
              const row = value.startsWith('id:')
                ? group.rows.find(candidate => String(candidate.job_location_id) === value.slice(3))
                : group.rows.find(candidate => addressRowKey(candidate) === decodeURIComponent(value.replace(/^key:/, '')));
              if (row) {
                marker.closePopup();
                beginMappedLocationEdit(row);
              }
            });
          });
          popupRoot?.querySelectorAll('[data-map-delete-location]').forEach(button => {
            if (button.dataset.mapBound === 'true') return;
            button.dataset.mapBound = 'true';
            button.addEventListener('click', () => {
              const row = group.rows.find(candidate => String(candidate.job_location_id) === button.getAttribute('data-map-delete-location'));
              if (row) {
                marker.closePopup();
                deleteJobLocation(row);
              }
            });
          });
          const moveAll = popupRoot?.querySelector('[data-map-move-all]');
          if (moveAll && moveAll.dataset.mapBound !== 'true') {
            moveAll.dataset.mapBound = 'true';
            moveAll.addEventListener('click', () => {
              marker.closePopup();
              const apRows = group.rows.filter(row => row.location_kind === 'sensor_location' && row.access_point);
              if (canBulkMoveRows(apRows, jobCoordinate)) beginApPinEdit(apRows);
            });
          }
        };
        marker.on('popupopen', bindPopupControls);
        markers.push(marker, countLabel);
      });
      if (savedView) {
        map.setView(savedView.center, savedView.zoom, { animate: false });
      } else if (grouped.size) {
        const bounds = global.L.latLngBounds([...grouped.values()].map(group => group.point));
        map.fitBounds(bounds.pad(0.18), { maxZoom: 15 });
      } else map.setView(DEFAULT_CENTER, DEFAULT_ZOOM);
      renderList();
    }
    async function refresh() {
      if (refreshButton) refreshButton.disabled = true;
      setStatus('Loading job locations…');
      try {
        const headers = typeof global.siteApiHeaders === 'function' ? global.siteApiHeaders() : {};
        const response = await fetch(options.dataUrl, { headers });
        if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
        rows = jobRows(await response.json());
        renderMarkers();
        const counts = mapCounts();
        if (geocodeButton) geocodeButton.hidden = counts.distinctAddressOnly === 0;
        setStatus(`${counts.jobs} jobs · ${counts.physicalLocations} distinct locations · ${counts.distinctAddressOnly} addresses awaiting geocode`);
      } catch (error) {
        setStatus(`Map could not load: ${error.message}`);
      } finally {
        if (refreshButton) refreshButton.disabled = false;
      }
    }
    async function geocodeMissing() {
      const targets = geocodeTargetRows(visibleRows());
      const unique = [...new Map(targets.map(row => [cacheKey(row.address), row.address])).entries()];
      if (!unique.length) return;
      if (geocodeButton) geocodeButton.disabled = true;
      let resolved = 0;
      let failed = 0;
      let persisted = 0;
      let persistError = '';
      setStatus(`Resolving ${unique.length} distinct address${unique.length === 1 ? '' : 'es'}…`);
      const batch = unique.slice(0, 40);
      for (const [key, address] of batch) {
        try {
          const result = await geocode(address);
          if (result) {
            rows.filter(row => !jobCoordinate(row) && cacheKey(row.address) === key).forEach(row => {
              row._mapLatitude = result.latitude;
              row._mapLongitude = result.longitude;
              row._mapFromAddress = true;
            });
            resolved += 1;
          }
          else failed += 1;
        } catch (_) {
          failed += 1;
        }
        setStatus(`Mapped ${resolved} of ${batch.length} distinct addresses…`);
        await wait(GEOCODE_DELAY_MS);
      }
      const saveRows = rows.filter(row => row._mapFromAddress
        && ['job_site', 'job_location', 'legacy_offsite'].includes(row.location_kind)
        && row.job_id
        && row.address);
      const uniqueSaveRows = [...new Map(saveRows.map(row => [
        `${row.job_id}|${row.job_location_id || row.location_kind}|${cacheKey(row.address)}`,
        row,
      ])).values()];
      if (uniqueSaveRows.length) {
        try {
          const headers = {
            ...(typeof global.siteApiHeaders === 'function' ? global.siteApiHeaders() : {}),
            'Content-Type': 'application/json',
          };
          const response = await fetch(`${CONFIG.WORKER_URL}/job-locations/batch`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ locations: uniqueSaveRows.map(row => ({
              id: row.job_location_id || null,
              job_info_id: row.job_id,
              location_role: row.location_role === 'main_site' ? 'main_site' : 'offsite',
              name: row.name || (row.location_role === 'main_site' ? 'Main site' : 'Offsite'),
              address: row.address,
              latitude: row._mapLatitude,
              longitude: row._mapLongitude,
              location_source: 'address_geocode',
              notes: row.location_kind === 'legacy_offsite' ? row.notes : row.notes || null,
            })) }),
          });
          if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
          persisted = uniqueSaveRows.length;
        } catch (error) {
          persistError = ` Coordinates were mapped for this view but could not be saved (${error.message}).`;
        }
      }
      renderMarkers();
      const remaining = uniqueAddressRows(geocodeTargetRows(visibleRows())).length;
      const failureNote = failed && !resolved ? ` No addresses were resolved; check the browser network requests to the geocoding providers.` : '';
      const savedNote = persisted ? ` · ${persisted} saved to D1` : '';
      setStatus(`${resolved} distinct address${resolved === 1 ? '' : 'es'} mapped${savedNote}${remaining ? ` · ${remaining} still need review` : ''}${failureNote}${persistError}`);
      if (geocodeButton) { geocodeButton.hidden = remaining === 0; geocodeButton.disabled = false; }
    }
    searchInput?.addEventListener('input', () => {
      searchTerm = searchInput.value.trim().toLowerCase();
      renderMarkers();
      const counts = mapCounts(visibleRows());
      if (geocodeButton) geocodeButton.hidden = counts.distinctAddressOnly === 0;
      setStatus(searchTerm
        ? `${counts.jobs} matching jobs · ${counts.physicalLocations} locations`
        : `${counts.jobs} jobs · ${counts.physicalLocations} distinct locations · ${counts.distinctAddressOnly} addresses awaiting geocode`);
    });
    refreshButton?.addEventListener('click', refresh);
    geocodeButton?.addEventListener('click', geocodeMissing);
    let markerZoom = map.getZoom();
    map.on('zoomend', () => {
      if (map.getZoom() === markerZoom) return;
      markerZoom = map.getZoom();
      if (!editState) renderMarkers(true);
    });
    refresh();
    window.setTimeout(() => map.invalidateSize(), 0);
    return { map, refresh };
  }

  function mount(options) {
    const container = typeof options.container === 'string' ? document.getElementById(options.container) : options.container;
    if (!container) return null;
    if (!global.L) {
      container.innerHTML = '<div class="map-empty">Map library could not be loaded.</div>';
      return null;
    }

    const status = options.status ? document.getElementById(options.status) : null;
    const list = options.list ? document.getElementById(options.list) : null;
    const refreshButton = options.refresh ? document.getElementById(options.refresh) : null;
    const geocodeButton = options.geocode ? document.getElementById(options.geocode) : null;
    const searchBar = options.mappedSearch && document.getElementById(options.mappedSearch);
    const mappedInput = searchBar?.querySelector('input');
    const zoomToMatches = searchBar?.querySelector('button');
    const mappedSearchStatus = searchBar?.querySelector('[role="status"]');
    const map = global.L.map(container, { scrollWheelZoom: true }).setView(DEFAULT_CENTER, DEFAULT_ZOOM);
    global.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);

    let rows = [];
    let markers = [];
    let editState = null;
    let locationEditState = null;
    let locationRecords = [];
    let refreshPromise = null;
    let geocodePromise = null;
    let addressPreviewPending = false;
    let mappedRows = [];
    let markerGroups = [];
    let matchingMappedKeys = null;
    let loadedRollingDays = null;
    const selectedApKeys = new Set();
    const jobDestinations = new Map();
    const batchLimit = 250;
    let unmappedRows = [];
    let unmappedSearchInput = '';
    const unmappedSearch = createApSearch(options.fetchApSensors,
      () => unmappedRows.filter(row => String(row.access_point || '').trim()), applyUnmappedSearch);
    const mappedSearch = createApSearch(options.fetchApSensors, () => mappedRows, applyMappedSearch);
    const grouping = locationGroupingControl(options.grouping && document.getElementById(options.grouping),
      'calibration', () => { if (!editState && !locationEditState) renderMarkers(true); });

    function setStatus(message) { if (status) status.textContent = message; }

    function updateMappedSearchStatus() {
      if (!mappedInput || !container.isConnected) return;
      const { results } = matchApSearch(mappedRows, mappedSearch.state);
      matchingMappedKeys = mappedSearch.state.query ? new Set(results.map(rowKey)) : null;
      mappedSearchStatus.textContent = apSearchMessage(results.length, mappedSearch.state, Boolean(options.fetchApSensors));
      zoomToMatches.disabled = !matchingMappedKeys?.size || Boolean(editState || locationEditState);
    }

    function applyMappedSearch() {
      if (!editState && !locationEditState) renderMarkers(true, false);
      else updateMappedSearchStatus();
    }

    function clearMappedSearch() {
      if (!mappedInput) return;
      mappedInput.value = '';
      mappedSearch.reset();
      matchingMappedKeys = null;
      mappedSearchStatus.textContent = '';
      zoomToMatches.disabled = true;
    }

    function zoomToMappedMatches() {
      if (!matchingMappedKeys?.size || editState || locationEditState) return;
      const points = mappedRows.filter(row => matchingMappedKeys.has(rowKey(row))).map(coordinate);
      map.fitBounds(global.L.latLngBounds(points), { padding: [35, 35], maxZoom: 18, animate: false });
    }

    mappedInput?.addEventListener('input', () => mappedSearch.update(mappedInput.value));
    mappedInput?.addEventListener('keydown', event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      zoomToMappedMatches();
    });
    zoomToMatches?.addEventListener('click', zoomToMappedMatches);

    function closePinEditor() {
      if (!editState) return;
      editState.marker.remove();
      editState.editor.remove();
      editState = null;
      grouping.setDisabled(Boolean(locationEditState));
      if (mappedInput) mappedInput.disabled = Boolean(locationEditState);
      if (zoomToMatches) zoomToMatches.disabled = !matchingMappedKeys?.size || Boolean(locationEditState);
      queueMicrotask(afterEditorCloses);
    }

    function closeLocationEditor() {
      if (!locationEditState) return;
      locationEditState.editor.remove();
      locationEditState = null;
      grouping.setDisabled(Boolean(editState));
      if (mappedInput) mappedInput.disabled = Boolean(editState);
      if (zoomToMatches) zoomToMatches.disabled = !matchingMappedKeys?.size || Boolean(editState);
      queueMicrotask(afterEditorCloses);
    }

    function afterEditorCloses() {
      if (container.isConnected && !editState && !locationEditState && options.rollingDays() !== loadedRollingDays) {
        refresh(true);
        return;
      }
      showAddressPreviews();
    }

    function locationFormValue(editor, field) {
      return editor.querySelector(`[data-location-field="${field}"]`)?.value.trim() || '';
    }

    function fillLocationForm(editor, location = {}) {
      ['name', 'address', 'access_hours', 'contact_name', 'contact_phone', 'contact_email', 'notes'].forEach(field => {
        const input = editor.querySelector(`[data-location-field="${field}"]`);
        if (input) input.value = location[field] || '';
      });
    }

    async function saveLocationDetails() {
      if (!locationEditState) return;
      const { rows: linkedRows, editor } = locationEditState;
      const name = locationFormValue(editor, 'name');
      if (!name) {
        setStatus('A shared location name is required.');
        return;
      }
      const selectedId = Number(editor.querySelector('[data-location-select]')?.value) || null;
      const saveButton = editor.querySelector('[data-location-save]');
      if (saveButton) { saveButton.disabled = true; saveButton.textContent = 'Saving…'; }
      try {
        const locationPayload = {
          ...(selectedId ? { id: selectedId } : {}),
          name,
          address: locationFormValue(editor, 'address'),
          access_hours: locationFormValue(editor, 'access_hours'),
          contact_name: locationFormValue(editor, 'contact_name'),
          contact_phone: locationFormValue(editor, 'contact_phone'),
          contact_email: locationFormValue(editor, 'contact_email'),
          notes: locationFormValue(editor, 'notes'),
          location_source: 'manual',
        };
        const locationResponse = await fetch(`${CONFIG.WORKER_URL}/physical-locations`, {
          method: 'POST',
          headers: { ...(typeof global.siteApiHeaders === 'function' ? global.siteApiHeaders() : {}), 'Content-Type': 'application/json' },
          body: JSON.stringify(locationPayload),
        });
        if (!locationResponse.ok) throw new Error(`${locationResponse.status} ${await locationResponse.text()}`);
        const savedLocation = await locationResponse.json();
        const locationId = Number(savedLocation.id);
        const assignResponse = await fetch(`${CONFIG.WORKER_URL}/physical-locations/assign`, {
          method: 'POST',
          headers: { ...(typeof global.siteApiHeaders === 'function' ? global.siteApiHeaders() : {}), 'Content-Type': 'application/json' },
          body: JSON.stringify({
            location_id: locationId,
            locations: linkedRows.map(row => ({
              server: row.server,
              access_point: row.access_point,
              address: locationPayload.address || row.address || '',
              floor: row.floor || '',
              room: row.room || '',
              notes: row.notes || '',
              latitude: row.latitude ?? row._mapLatitude ?? null,
              longitude: row.longitude ?? row._mapLongitude ?? null,
              location_accuracy_m: row.location_accuracy_m ?? null,
              location_captured_at: row.location_captured_at || null,
              location_source: row.ap_location_source || 'manual',
            })),
          }),
        });
        if (!assignResponse.ok) throw new Error(`${assignResponse.status} ${await assignResponse.text()}`);
        const updatedLocation = { ...locationPayload, id: locationId };
        locationRecords = [...locationRecords.filter(location => Number(location.id) !== locationId), updatedLocation];
        linkedRows.forEach(row => {
          row.location_id = locationId;
          row.location_name = name;
          row.location_address = locationPayload.address;
          row.location_notes = locationPayload.notes;
          row.access_hours = locationPayload.access_hours;
          row.contact_name = locationPayload.contact_name;
          row.contact_phone = locationPayload.contact_phone;
          row.contact_email = locationPayload.contact_email;
          if (locationPayload.address) row.address = locationPayload.address;
          row.location_saved = true;
        });
        closeLocationEditor();
        renderMarkers(true);
        setStatus(`Saved shared location for ${linkedRows.length} AP${linkedRows.length === 1 ? '' : 's'}`);
      } catch (error) {
        if (saveButton) { saveButton.disabled = false; saveButton.textContent = 'Save location'; }
        setStatus(`Location could not be saved: ${error.message}`);
      }
    }

    function beginLocationEdit(rowsToLink, locationId = null) {
      const linkedRows = Array.isArray(rowsToLink) ? rowsToLink : [rowsToLink];
      closePinEditor();
      closeLocationEditor();
      const existing = locationRecords.find(location => Number(location.id) === Number(locationId)) || {};
      const optionsHtml = `<option value="">Create new shared location</option>${locationRecords.map(location =>
        `<option value="${escapeHtml(location.id)}"${Number(location.id) === Number(locationId) ? ' selected' : ''}>${escapeHtml(location.name)}</option>`).join('')}`;
      const editor = document.createElement('div');
      editor.className = 'map-location-editor';
      editor.innerHTML = `<strong>Shared location details</strong>
        <span>${linkedRows.length} AP${linkedRows.length === 1 ? '' : 's'} will share these notes.</span>
        <label>Use existing location<select data-location-select>${optionsHtml}</select></label>
        <label>Name<input data-location-field="name" type="text" placeholder="Building or campus name"></label>
        <label>Address<input data-location-field="address" type="text" placeholder="Address"></label>
        <label>Access hours<input data-location-field="access_hours" type="text" placeholder="Example: Mon–Fri 7 AM–5 PM"></label>
        <label>Contact name<input data-location-field="contact_name" type="text"></label>
        <label>Contact phone<input data-location-field="contact_phone" type="text"></label>
        <label>Contact email<input data-location-field="contact_email" type="email"></label>
        <label>Notes<textarea data-location-field="notes" rows="3" placeholder="Entry, escort, closure, or access instructions"></textarea></label>
        <div><button type="button" data-location-cancel>Cancel</button><button type="button" class="primary" data-location-save>Save location</button></div>`;
      container.appendChild(editor);
      locationEditState = { rows: linkedRows, editor };
      grouping.setDisabled(true);
      if (mappedInput) mappedInput.disabled = true;
      if (zoomToMatches) zoomToMatches.disabled = true;
      fillLocationForm(editor, existing);
      editor.querySelector('[data-location-select]')?.addEventListener('change', event => {
        const selected = locationRecords.find(location => Number(location.id) === Number(event.target.value));
        fillLocationForm(editor, selected || {});
      });
      editor.querySelector('[data-location-cancel]')?.addEventListener('click', closeLocationEditor);
      editor.querySelector('[data-location-save]')?.addEventListener('click', saveLocationDetails);
      setStatus(`Editing shared location for ${linkedRows.length} AP${linkedRows.length === 1 ? '' : 's'}`);
    }

    async function savePin() {
      if (!editState || editState.editor.querySelector('[data-map-pin-save]').disabled) return;
      const state = editState;
      const { rows: editRows, editor, onSaved } = state;
      const saveButton = editor.querySelector('[data-map-pin-save]');
      state.setSaving(true);
      saveButton.textContent = 'Saving…';
      let saved;
      try {
        saved = await persistApPin(state);
        updateApPinRows(state, saved);
      } catch (error) {
        state.setSaving(false);
        saveButton.textContent = 'Save pin';
        setStatus(`Pin could not be saved: ${error.message}`);
        return;
      }
      if (editState === state) {
        closePinEditor();
        renderMarkers(true);
        setStatus(`Saved pin for ${editRows.length} AP${editRows.length === 1 ? '' : 's'}`);
      }
      if (typeof onSaved === 'function') await onSaved(saved.point);
      else options.onApPinsSaved?.(editRows);
    }

    function calibrationDestinations(editRows, fallbackAddress = '') {
      const origin = editRows[0];
      const mainAddress = fallbackAddress || options.mainSiteAddress?.(origin.server) || '';
      const sites = jobDestinations.get(String(origin.job_id)) || [];
      const hasMainSite = sites.some(site => site.location_role === 'main_site' &&
        cacheKey(site.physical_location_address || site.address) === cacheKey(mainAddress));
      const mainSite = mainAddress && !hasMainSite && {
        name: 'Main site', address: mainAddress, job_id: origin.job_id, server: origin.server,
      };
      return apPinDestinations([...sites, ...(mainSite ? [mainSite] : []), ...rows], editRows, coordinate, { includeAddresses: true });
    }

    async function loadJobDestinations(row) {
      if (!row.job_id || jobDestinations.has(String(row.job_id))) return;
      try {
        const headers = typeof global.siteApiHeaders === 'function' ? global.siteApiHeaders() : {};
        const response = await fetch(`${CONFIG.WORKER_URL}/job-locations?job_id=${encodeURIComponent(row.job_id)}`, { headers });
        if (!response.ok) return;
        const sites = await response.json();
        if (!Array.isArray(sites)) return;
        jobDestinations.set(String(row.job_id), sites.map(site => ({
          ...site,
          job_id: row.job_id,
          name: site.name || (site.location_role === 'main_site' ? 'Main site' : 'Offsite'),
        })));
      } catch (_) { /* AP pins and saved addresses remain available */ }
    }

    function beginPinEdit(rowsToMove, { initialPoint = null, mode = 'move', onSaved = null,
      needsPlacement = false, initialDestination = null, fallbackAddress = '', draft = null } = {}) {
      const editRows = Array.isArray(rowsToMove) ? rowsToMove : [rowsToMove];
      const point = validPoint(initialPoint) || coordinate(editRows[0]);
      if (!point) {
        setStatus('Map the saved address first, then move its pin.');
        return;
      }
      closePinEditor();
      closeLocationEditor();
      map.closePopup();
      const marker = global.L.marker(point, { draggable: true, autoPan: true }).addTo(map);
      const editor = document.createElement('div');
      editor.className = 'map-pin-editor';
      const summary = groupSummary(editRows);
      const label = editRows.length === 1 ? editRows[0].access_point : `${editRows.length} APs`;
      editor.innerHTML = `<strong>${mode === 'pick' ? 'Place' : 'Move'} ${escapeHtml(label)} · ${summary.sensorCount} sensors</strong>
        <span data-map-pin-coordinates>Drag the pin to the actual location.</span>
        <div><button type="button" data-map-pin-cancel>Cancel</button><button type="button" class="primary" data-map-pin-save>Save pin</button></div>`;
      container.appendChild(editor);
      editState = { rows: editRows, marker, editor, onSaved, draft, needsPlacement };
      grouping.setDisabled(true);
      if (mappedInput) mappedInput.disabled = true;
      if (zoomToMatches) zoomToMatches.disabled = true;
      const coordinates = editor.querySelector('[data-map-pin-coordinates]');
      if (mode === 'pick') {
        coordinates.textContent = needsPlacement ? 'Choose a location, find an address, or drag the pin.'
          : 'Drag the pin to fine-tune, then save.';
      }
      editState.setSaving = bindApPinPlacement(editState, map, calibrationDestinations(editRows, fallbackAddress), coordinate, initialDestination);
      marker.on('drag', event => {
        const current = event.target.getLatLng();
        coordinates.textContent = `${current.lat.toFixed(6)}, ${current.lng.toFixed(6)}`;
      });
      editor.querySelector('[data-map-pin-cancel]').addEventListener('click', closePinEditor);
      editor.querySelector('[data-map-pin-save]').addEventListener('click', savePin);
      marker.bindTooltip(editRows.length === 1 ? 'Drag to move this AP pin' : `Drag to place all ${editRows.length} APs`,
        { permanent: true, direction: 'top', offset: [0, -8] }).openTooltip();
      setStatus(`${mode === 'pick' ? 'Placing' : 'Moving'} ${editRows.length} AP${editRows.length === 1 ? '' : 's'} at one location`);
      if (mode === 'pick') container.scrollIntoView({ block: 'nearest' });
    }

    async function pickApLocation({ server, accessPoint, initialPoint = null, fallbackAddress = '', preferFallback = false,
      initialDestination = null, draft = null, onSaved = null } = {}) {
      if (refreshPromise) await refreshPromise;
      else if (!rows.length) await refresh();
      const key = rowKey({ server, access_point: accessPoint });
      const target = rows.find(row => rowKey(row) === key);
      if (!target) {
        setStatus(`AP ${accessPoint || ''} could not be found on the map.`.trim());
        return;
      }

      await loadJobDestinations(target);
      let point = validPoint(initialPoint) || validPoint(initialDestination?.point) || (preferFallback ? null : coordinate(target));
      if (!point && !initialDestination && String(fallbackAddress || '').trim()) {
        setStatus('Finding the main site address on the mapâ€¦');
        try {
          const result = await geocode(fallbackAddress);
          point = validPoint([result.latitude, result.longitude]);
        } catch (_) {
          // Fall back to the map's current view if geocoding is unavailable.
        }
      }
      if (refreshPromise) await refreshPromise;
      const current = rows.find(row => rowKey(row) === key);
      if (!container.isConnected || !current) return;
      point ||= coordinate(current);
      if (point && !initialDestination) map.setView(point, Math.max(map.getZoom(), initialPoint ? 16 : 14), { animate: false });
      beginPinEdit(current, {
        initialPoint: point || map.getCenter(), mode: 'pick', needsPlacement: !point,
        initialDestination, draft, fallbackAddress, onSaved,
      });
    }

    function updateApSelection(selectable) {
      const selected = [...selectedApKeys].map(key => selectable.get(key));
      const scope = selected.length ? apJobScope(selected[0]) : null;
      const button = list.querySelector('[data-map-place-selected]');
      if (!button) return;
      button.disabled = selected.length === 0;
      button.classList.toggle('primary', selected.length > 1);
      button.textContent = selected.length ? `Place ${selected.length} AP${selected.length === 1 ? '' : 's'}` : 'Place selected APs';
      list.querySelectorAll('[data-map-select-ap]').forEach(input => {
        input.checked = selectedApKeys.has(input.value);
        input.disabled = !input.checked && (selected.length >= batchLimit ||
          Boolean(scope && apJobScope(selectable.get(input.value)) !== scope));
      });
      updateApSelectionStatus();
    }

    function updateApSelectionStatus() {
      const status = list.querySelector('[data-map-ap-selection-status]');
      if (!status) return;
      const hiddenSelected = list.querySelectorAll('.map-unmapped-row[hidden] input[data-map-select-ap]:checked').length;
      status.textContent = hiddenSelected ? `${hiddenSelected} selected outside this search.`
        : selectedApKeys.size === batchLimit ? `Select up to ${batchLimit} APs at a time.` : 'Select APs from one job to place them together.';
    }

    function applyUnmappedSearch() {
      const status = list?.querySelector('[data-map-unmapped-search-status]');
      if (!status || !container.isConnected) return;
      const { results, sensorMatches } = matchApSearch(unmappedRows, unmappedSearch.state);
      const matchingKeys = new Set(results.map(row => encodeURIComponent(rowKey(row))));
      const hintsByKey = new Map([...sensorMatches].map(([key, match]) => [encodeURIComponent(key), match]));
      list.querySelectorAll('[data-map-unmapped-key]').forEach(element => {
        const key = element.dataset.mapUnmappedKey;
        element.hidden = !matchingKeys.has(key);
        const match = hintsByKey.get(key);
        const hint = element.querySelector('.map-ap-search-match');
        hint.textContent = match ? apSensorMatchText(match) : '';
        hint.hidden = !match;
      });
      status.textContent = apSearchMessage(results.length, unmappedSearch.state, Boolean(options.fetchApSensors));
      updateApSelectionStatus();
    }

    function renderList() {
      if (!list) return;
      const mapped = rows.filter(row => coordinate(row));
      const missing = rows.filter(row => !coordinate(row) && String(row.address || '').trim());
      const noAddress = rows.filter(row => !coordinate(row) && !String(row.address || '').trim());
      const unmapped = rows.filter(row => !coordinate(row));
      const searchScopeChanged = unmapped.length !== unmappedRows.length ||
        unmapped.some((row, index) => rowKey(row) !== rowKey(unmappedRows[index]));
      if (searchScopeChanged) unmappedSearch.reset();
      unmappedRows = unmapped;
      const saved = rows.filter(hasSavedLocation);
      const selectable = new Map(unmapped.filter(row => {
        const name = String(row.access_point || '').trim();
        return row.server && name && !/^no access point$/i.test(name);
      }).map(row => [encodeURIComponent(rowKey(row)), row]));
      for (const key of selectedApKeys) {
        if (!selectable.has(key)) selectedApKeys.delete(key);
      }
      if (new Set([...selectedApKeys].map(key => apJobScope(selectable.get(key)))).size > 1) selectedApKeys.clear();
      const scrollTop = list.querySelector('.map-unmapped-list')?.scrollTop || 0;
      const searchLabel = options.fetchApSensors ? 'Search APs or sensors' : 'Search APs';
      const previousSearchInput = list.querySelector('[data-map-unmapped-search]');
      const wasSearching = previousSearchInput && document.activeElement === previousSearchInput;
      const caret = wasSearching ? [previousSearchInput.selectionStart, previousSearchInput.selectionEnd] : null;
      list.innerHTML = `<div class="map-summary">
        <span><strong>${rows.length}</strong> AP groups</span>
        <span><strong>${saved.length}</strong> saved locations</span>
        <span><strong>${mapped.length}</strong> mapped</span>
        <span><strong>${missing.length}</strong> awaiting address lookup</span>
        ${noAddress.length ? `<span><strong>${noAddress.length}</strong> missing address</span>` : ''}
        <span><strong>${unmapped.length}</strong> without a map pin</span>
      </div>${unmapped.length ? `<div class="map-unmapped-heading"><strong>APs without a map pin</strong>
        ${selectable.size ? `<div><span data-map-ap-selection-status role="status"></span>
          <button type="button" data-map-place-selected>Place selected APs</button></div>` : ''}
      </div><div class="map-unmapped-search-bar">
        <input class="map-ap-search" data-map-unmapped-search type="search" aria-label="${searchLabel}" placeholder="${searchLabel}" autocomplete="off">
        <span class="map-ap-search-status" data-map-unmapped-search-status role="status"></span>
      </div><div class="map-unmapped-list">${unmapped.map(row => {
        const accessPoint = String(row.access_point || '').trim();
        const key = encodeURIComponent(rowKey(row));
        const editable = selectable.has(key);
        const sensorLabel = apSensorLabel(row);
        const sensorControl = editable && options.onViewSensors && Number(row.sensor_count) > 0
          ? apSensorButton(row, sensorLabel) : sensorLabel;
        return `<div class="map-unmapped-row" data-map-unmapped-key="${escapeHtml(key)}">
          ${editable ? `<input type="checkbox" data-map-select-ap value="${escapeHtml(key)}" aria-label="Select ${escapeHtml(accessPoint)} on SID ${escapeHtml(row.server)}">` : ''}
          <div class="map-unmapped-main">
            <strong>${escapeHtml(row.server)} · ${escapeHtml(accessPoint || 'No access point')}</strong>
            <span>${escapeHtml(String(row.address || '').trim() || 'No address entered')}</span>
            <span class="map-unmapped-meta">${sensorControl} · ${Number(row.remaining) || 0} remaining</span>
            <span class="map-ap-search-match" hidden></span>
          </div>
          ${editable
            ? `<button type="button" data-map-edit-ap="${escapeHtml(key)}">Edit AP location</button>`
            : '<span class="map-unmapped-meta">No AP data</span>'}
        </div>`;
      }).join('')}</div>` : '<div class="map-unmapped-list"><strong>All AP groups have map pins.</strong></div>'}`;
      list.querySelector('.map-unmapped-list').scrollTop = scrollTop;
      updateApSelection(selectable);
      const searchInput = list.querySelector('[data-map-unmapped-search]');
      if (searchInput) {
        searchInput.value = unmappedSearchInput;
        searchInput.addEventListener('input', () => {
          unmappedSearchInput = searchInput.value;
          list.querySelector('.map-unmapped-list').scrollTop = 0;
          unmappedSearch.update(unmappedSearchInput);
        });
        if (searchScopeChanged) unmappedSearch.update(unmappedSearchInput);
        else applyUnmappedSearch();
        if (caret) {
          searchInput.focus({ preventScroll: true });
          searchInput.setSelectionRange(...caret);
        }
      }
      list.querySelectorAll('[data-map-select-ap]').forEach(input => {
        input.addEventListener('change', () => {
          if (input.checked) selectedApKeys.add(input.value);
          else selectedApKeys.delete(input.value);
          updateApSelection(selectable);
        });
      });
      list.querySelectorAll('[data-map-ap-sensors]').forEach(button => {
        button.addEventListener('click', () => {
          const row = selectable.get(button.dataset.mapApSensors);
          if (row) options.onViewSensors([row], button, false);
        });
      });
      list.querySelector('[data-map-place-selected]')?.addEventListener('click', async event => {
        const button = event.currentTarget;
        const selected = [...selectedApKeys].map(key => selectable.get(key));
        if (!selected.length) return;
        button.disabled = true;
        await loadJobDestinations(selected[0]);
        if (refreshPromise) await refreshPromise;
        if (button.isConnected) updateApSelection(selectable);
        const current = new Map(rows.map(row => [rowKey(row), row]));
        const targets = selected.map(row => current.get(rowKey(row)));
        if (!container.isConnected || !targets.length || targets.length > batchLimit) return;
        if (selected.length !== selectedApKeys.size ||
          selected.some(row => !selectedApKeys.has(encodeURIComponent(rowKey(row)))) ||
          targets.some(row => !row || coordinate(row) || apJobScope(row) !== apJobScope(targets[0]))) {
          setStatus('The AP list changed. Review the selected APs and try again.');
          return;
        }
        beginPinEdit(targets, { initialPoint: map.getCenter(), mode: 'pick', needsPlacement: true });
      });
      list.querySelectorAll('[data-map-edit-ap]').forEach(button => {
        button.addEventListener('click', async event => {
          event.preventDefault();
          event.stopPropagation();
          const encodedKey = button.getAttribute('data-map-edit-ap') || '';
          const row = selectable.get(encodedKey);
          if (!row || typeof options.onEditAp !== 'function') return;
          button.disabled = true;
          try {
            await loadJobDestinations(row);
            if (container.isConnected) await options.onEditAp(row, calibrationDestinations([row]));
          } finally {
            button.disabled = false;
          }
        });
      });
    }

    function renderMarkers(preserveView = false, updateList = true) {
      addressPreviewPending = false;
      const savedView = preserveView ? { center: map.getCenter(), zoom: map.getZoom() } : null;
      closePinEditor();
      closeLocationEditor();
      markers.forEach(marker => marker.remove());
      markers = [];
      markerGroups = [];
      const currentMappedRows = rows.filter(row => coordinate(row));
      if (currentMappedRows.length !== mappedRows.length || currentMappedRows.some((row, index) => row !== mappedRows[index])) {
        mappedRows = currentMappedRows;
        mappedSearch.reset();
        if (mappedInput?.value) mappedSearch.update(mappedInput.value, false);
      }
      updateMappedSearchStatus();
      const grouped = mapLocationGroups(mappedRows, map, coordinate, grouping.meters);
      const visibleGroups = matchingMappedKeys === null ? grouped : grouped.filter(group =>
        group.rows.some(row => matchingMappedKeys.has(rowKey(row))));

      visibleGroups.forEach(group => {
        const points = group.rows.map(row => coordinate(row));
        group.point = [
          points.reduce((sum, point) => sum + point[0], 0) / points.length,
          points.reduce((sum, point) => sum + point[1], 0) / points.length,
        ];
        const summary = groupSummary(group.rows);
        const totalSensors = summary.sensorCount;
        const markerStatus = calibrationMarkerStatus(summary);
        const locationIds = [...new Set(group.rows.map(row => Number(row.location_id)).filter(id => Number.isInteger(id) && id > 0))];
        const sharedLocationId = locationIds.length === 1 && group.rows.every(row => Number(row.location_id) === locationIds[0])
          ? locationIds[0]
          : null;
        const firstMatch = matchingMappedKeys ? group.rows.findIndex(row => matchingMappedKeys.has(rowKey(row))) : 0;
        const firstPage = Math.floor(Math.max(0, firstMatch) / AP_POPUP_PAGE_SIZE);
        let popupPage = firstPage;
        const search = createApSearch(options.fetchApSensors, () => group.rows, () => {
          popupPage = 0;
          renderApPage();
        });
         const marker = global.L.circleMarker(group.point, {
           radius: markerRadius(totalSensors, 26),
          className: `map-calibration-marker map-status-${markerStatus}`,
          fillOpacity: 0.82, weight: 2,
           dashArray: group.rows.some(row => row._mapFromAddress || row.ap_location_source === 'address_geocode') ? '4 3' : undefined,
           }).addTo(map).bindPopup(buildDashboardPopup(group, options, firstPage)).bindTooltip(`${totalSensors.toLocaleString()} sensors &middot; ${CALIBRATION_MARKER_LABELS[markerStatus]}`, {
             direction: 'top', className: 'map-sensor-tooltip', offset: [0, -8],
           });
           const countLabel = addMarkerCountLabel(map, group.point, totalSensors);
        function renderApPage() {
          const page = marker.getPopup()?.getElement()?.querySelector('[data-map-popup-page]');
          if (!page) return;
          page.outerHTML = dashboardApResults(group, popupPage, options, search.state);
          bindPopupControls();
        }

         const bindPopupControls = () => {
          const popupRoot = marker.getPopup()?.getElement();
           if (popupRoot && global.L.DomEvent?.disableClickPropagation) global.L.DomEvent.disableClickPropagation(popupRoot);
          const input = popupRoot?.querySelector('[data-map-ap-search]');
          if (input && input.dataset.mapBound !== 'true') {
            input.dataset.mapBound = 'true';
            input.addEventListener('keydown', event => event.stopPropagation());
            input.addEventListener('input', () => search.update(input.value));
          }
           popupRoot?.querySelectorAll('[data-map-page]').forEach(button => {
             if (button.dataset.mapBound === 'true') return;
             button.dataset.mapBound = 'true';
              button.addEventListener('click', event => {
                event.preventDefault();
                event.stopPropagation();
                global.L.DomEvent?.stopPropagation(event);
               popupPage = Number(button.getAttribute('data-map-page')) || 0;
               renderApPage();
             });
           });
          popupRoot?.querySelectorAll('[data-map-ap-sensors], [data-map-location-sensors]').forEach(button => {
            if (button.dataset.mapBound === 'true') return;
            button.dataset.mapBound = 'true';
            button.addEventListener('click', event => {
              event.stopPropagation();
              if (button.hasAttribute('data-map-location-sensors')) {
                options.onViewSensors(group.rows, button, true);
                return;
              }
              const row = group.rows.find(candidate => encodeURIComponent(rowKey(candidate)) === button.dataset.mapApSensors);
              if (row) options.onViewSensors([row], button, false);
            });
          });
          popupRoot?.querySelectorAll('[data-map-adjust]').forEach(button => {
            if (button.dataset.mapBound === 'true') return;
            button.dataset.mapBound = 'true';
            button.addEventListener('click', () => {
              const encodedKey = button.getAttribute('data-map-adjust') || '';
              const row = group.rows.find(candidate => encodeURIComponent(rowKey(candidate)) === encodedKey);
              if (row) {
                marker.closePopup();
                beginPinEdit(row);
              }
            });
          });
          popupRoot?.querySelectorAll('[data-map-location]').forEach(button => {
            if (button.dataset.mapBound === 'true') return;
            button.dataset.mapBound = 'true';
            button.addEventListener('click', () => {
              const encodedKey = button.getAttribute('data-map-location') || '';
              const row = group.rows.find(candidate => encodeURIComponent(rowKey(candidate)) === encodedKey);
              if (row) {
                marker.closePopup();
                beginLocationEdit(row, row.location_id);
              }
            });
          });
          const groupButton = popupRoot?.querySelector('[data-map-adjust-group]');
          if (groupButton && groupButton.dataset.mapBound !== 'true') {
            groupButton.dataset.mapBound = 'true';
            groupButton.addEventListener('click', () => {
              marker.closePopup();
              if (canBulkMoveRows(group.rows, coordinate)) beginPinEdit(group.rows);
            });
          }
          const locationButton = popupRoot?.querySelector('[data-map-location-group]');
          if (locationButton && locationButton.dataset.mapBound !== 'true') {
            locationButton.dataset.mapBound = 'true';
            locationButton.addEventListener('click', () => {
              marker.closePopup();
              beginLocationEdit(group.rows, sharedLocationId);
            });
          }
         };
         marker.on('popupopen', bindPopupControls);
         marker.on('popupclose', () => {
           search.reset();
           popupPage = firstPage;
           marker.setPopupContent(buildDashboardPopup(group, options, firstPage));
           queueMicrotask(showAddressPreviews);
         });
        markers.push(marker, countLabel);
        markerGroups.push({ group, marker, openAp(index) {
          popupPage = Math.floor(index / AP_POPUP_PAGE_SIZE);
          marker.setPopupContent(buildDashboardPopup(group, options, popupPage));
          marker.openPopup();
          const key = encodeURIComponent(rowKey(group.rows[index]));
          const details = marker.getPopup()?.getElement()?.querySelector(`[data-map-ap-key="${key}"]`);
          if (details) details.open = true;
        } });
      });

      if (savedView) {
        map.setView(savedView.center, savedView.zoom, { animate: false });
      } else if (grouped.size) {
        const bounds = global.L.latLngBounds([...grouped.values()].map(group => group.point));
        map.fitBounds(bounds.pad(0.18), { maxZoom: 15 });
      } else {
        map.setView(DEFAULT_CENTER, DEFAULT_ZOOM);
      }
      if (updateList) renderList();
    }

    async function refreshData(rollingDays, preserveView) {
      if (refreshButton) refreshButton.disabled = true;
      setStatus('Loading AP locations…');
      try {
        const headers = typeof global.siteApiHeaders === 'function' ? global.siteApiHeaders() : {};
        const [response, locationsResponse] = await Promise.all([
          fetch(options.dataUrl(), { headers }),
          fetch(`${CONFIG.WORKER_URL}/physical-locations`, { headers }),
        ]);
        if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
        if (locationsResponse.ok) {
          const locationPayload = await locationsResponse.json();
          locationRecords = Array.isArray(locationPayload) ? locationPayload : [];
        }
        const payload = await response.json();
        if (!container.isConnected || rollingDays !== options.rollingDays()) return;
        jobDestinations.clear();
        unmappedSearch.reset();
        unmappedRows = [];
        rows = Array.isArray(payload) ? payload : (payload.rows || []);
        rows.forEach(row => {
          if (coordinate(row)) return;
          const shared = coordinate({ latitude: row.location_latitude, longitude: row.location_longitude });
          const estimate = coordinate(geocodeCache[cacheKey(row.address)] || {});
          const point = shared || estimate;
          if (point) {
            [row._mapLatitude, row._mapLongitude] = point;
            row._mapFromAddress = !shared || row.location_source === 'address_geocode';
          }
        });
        renderMarkers(preserveView && loadedRollingDays !== null);
        loadedRollingDays = rollingDays;
        const mapped = rows.filter(row => coordinate(row)).length;
        const missing = rows.filter(row => !coordinate(row) && String(row.address || '').trim()).length;
        if (geocodeButton) geocodeButton.hidden = missing === 0;
        const saved = rows.filter(hasSavedLocation).length;
        setStatus(`${rows.length} AP groups · ${saved} saved locations · ${mapped} mapped${missing ? ` · ${missing} awaiting address lookup` : ''}`);
      } catch (error) {
        setStatus(`Map could not load: ${error.message}`);
      } finally {
        if (refreshButton) refreshButton.disabled = false;
      }
    }

    async function refresh(preserveView = false) {
      if (refreshPromise) return refreshPromise;
      if (editState || locationEditState) return;
      const rollingDays = options.rollingDays();
      const operation = refreshData(rollingDays, preserveView);
      refreshPromise = operation;
      try {
        await operation;
      } finally {
        if (refreshPromise === operation) refreshPromise = null;
      }
      if (container.isConnected && rollingDays !== options.rollingDays()) await refresh(true);
    }

    async function showAssignedAddress(address, count) {
      if (refreshPromise) await refreshPromise;
      await refresh();
      if (!container.isConnected) return;
      const key = cacheKey(address);
      const savedMessage = `Assigned the main-site address to ${count} AP${count === 1 ? '' : 's'}`;
      setStatus(`${savedMessage}. Finding the main site on the map…`);
      try {
        const estimate = await geocode(address);
        const point = coordinate(estimate || {});
        if (!point) throw new Error('Invalid map point');
        if (refreshPromise) await refreshPromise;
        if (!container.isConnected) return;
        rows.forEach(row => {
          if (cacheKey(row.address) !== key || coordinate(row)) return;
          row._mapLatitude = estimate.latitude;
          row._mapLongitude = estimate.longitude;
          row._mapFromAddress = true;
        });
        renderMarkers(true);
        map.setView(point, 16, { animate: false });
        if (geocodeButton) geocodeButton.hidden = !rows.some(row => !coordinate(row) && String(row.address || '').trim());
        setStatus(`${savedMessage}. Main-site pin is an address estimate.`);
      } catch (_) {
        setStatus(`${savedMessage}. Use Map saved addresses to retry the map lookup.`);
      }
    }

    let apFocusRequest;
    async function showApOnMap(server, accessPoint) {
      const request = {};
      apFocusRequest = request;
      const stillCurrent = () => apFocusRequest === request && container.isConnected && container.getClientRects().length;
      const key = rowKey({ server, access_point: accessPoint });
      const findRow = () => rows.find(row => rowKey(row) === key);
      if (refreshPromise) await refreshPromise;
      if (!stillCurrent()) return;
      let row = findRow();
      if (!row) {
        setStatus(`AP ${accessPoint} on SID ${server} is unavailable on this map.`);
        return;
      }
      if (!coordinate(row) && row.address) {
        setStatus(`Finding the saved address for ${accessPoint}…`);
        try {
          const estimate = await geocode(row.address);
          if (refreshPromise) await refreshPromise;
          if (!stillCurrent()) return;
          const address = cacheKey(row.address);
          row = findRow();
          const point = coordinate(estimate || {});
          if (point && row && cacheKey(row.address) === address) {
            for (const candidate of rows) {
              if (coordinate(candidate) || cacheKey(candidate.address) !== address) continue;
              [candidate._mapLatitude, candidate._mapLongitude] = point;
              candidate._mapFromAddress = true;
            }
          }
        } catch (_) { /* The AP stays in the unmapped list if its address cannot be resolved. */ }
      }
      if (!stillCurrent()) return;
      const point = row && coordinate(row);
      if (!point) {
        setStatus(`Could not place ${accessPoint} on the map. Check its saved location in the AP list.`);
        return;
      }
      clearMappedSearch();
      container.scrollIntoView({ block: 'nearest' });
      map.invalidateSize({ pan: false });
      const zoom = Math.max(map.getZoom(), 18);
      map.setView(point, zoom, { animate: false });
      renderMarkers(true);
      const target = markerGroups.find(({ group }) => group.rows.some(candidate => rowKey(candidate) === key));
      if (target) target.openAp(target.group.rows.findIndex(candidate => rowKey(candidate) === key));
      setStatus(`Viewing ${accessPoint} on SID ${server}`);
    }

    function showAddressPreviews() {
      if (!addressPreviewPending || !container.isConnected || editState || locationEditState ||
        markers.some(marker => marker.isPopupOpen?.())) return;
      renderMarkers();
    }

    async function geocodeMissing(limit) {
      if (refreshPromise) await refreshPromise;
      if (!container.isConnected) return;
      const targets = rows.filter(row => !coordinate(row) && String(row.address || '').trim());
      if (!targets.length) return;
      if (geocodeButton) geocodeButton.disabled = true;
      let resolved = 0;
      const unique = [...new Map(targets.map(row => [cacheKey(row.address), row.address])).entries()].slice(0, limit);
      setStatus(`Resolving ${unique.length} saved address${unique.length === 1 ? '' : 'es'}…`);
      for (const [index, [key, address]] of unique.entries()) {
        if (!container.isConnected) return;
        try {
          const result = await geocode(address);
          if (coordinate(result || {})) {
            if (refreshPromise) await refreshPromise;
            if (!container.isConnected) return;
            rows.filter(row => !coordinate(row) && cacheKey(row.address) === key).forEach(row => {
              row._mapLatitude = result.latitude;
              row._mapLongitude = result.longitude;
              row._mapFromAddress = true;
            });
            resolved += 1;
            addressPreviewPending = true;
            showAddressPreviews();
          }
        } catch (_) { /* keep the address in the unmapped list */ }
        if (index + 1 < unique.length) await wait(GEOCODE_DELAY_MS);
      }
      const remaining = rows.filter(row => !coordinate(row) && String(row.address || '').trim()).length;
      setStatus(resolved
        ? `${resolved} address${resolved === 1 ? '' : 'es'} plotted as estimates${remaining ? ` · ${remaining} APs still awaiting lookup` : ''}`
        : 'Address lookup returned no usable pins. Retry with Map saved addresses or place a pin manually.');
      if (geocodeButton) geocodeButton.hidden = remaining === 0;
      geocodeButton?.removeAttribute('disabled');
    }

    async function mapSavedAddresses(limit = CALIBRATION_ADDRESS_PREVIEW_LIMIT) {
      if (geocodePromise) return geocodePromise;
      geocodePromise = geocodeMissing(limit);
      try {
        await geocodePromise;
      } finally {
        geocodePromise = null;
      }
    }

    refreshButton?.addEventListener('click', async () => {
      await refresh();
      await mapSavedAddresses();
    });
    geocodeButton?.addEventListener('click', () => mapSavedAddresses(40));
    let markerZoom = map.getZoom();
    map.on('zoomend', () => {
      if (map.getZoom() === markerZoom) return;
      markerZoom = map.getZoom();
      if (!editState && !locationEditState) renderMarkers(true);
    });
    refresh();
    window.setTimeout(() => map.invalidateSize(), 0);
    return { map, refresh, pickApLocation, showApOnMap, showAssignedAddress, mapSavedAddresses };
  }

  global.IsensixMap = { mount, mountJobs };
})(window);
