/** Coordinates the calendar app shell, navigation, data loading, projections, editor access, and active views. */
import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  addMonths, subMonths, format, startOfWeek, endOfWeek,
} from 'date-fns';
import { CONFIG } from './config';
import { useCalendarData } from './hooks/useCalendarData';
import ResourceGrid from './components/ResourceGrid';
import JobList from './components/JobList';
import EditorGate from './components/EditorGate';
import JobInfoPanel from './components/JobInfoPanel';
import MobileAgenda from './components/MobileAgenda';
import { requireSiteToken, siteHeaders } from './utils/siteAuth';
import {
  generateTentativeJobs,
  materializeTentativeJob,
  normalizeTentativeCalendar,
} from './utils/tentativeJobs';
import { buildCalibrationFollowUpRows } from './utils/calibrationFollowUp.js';
import { downloadCalendarExport } from './utils/calendarExport.js';

const STYLES = {
  app: {
    height: '100dvh',
    minHeight: 0,
    overflow: 'hidden',
    background: 'var(--cal-bg)',
    color: 'var(--cal-text)',
    fontFamily: 'Inter, system-ui, sans-serif',
    fontSize: 13,
    display: 'flex',
    flexDirection: 'column',
  },
  navbar: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
    padding: '10px 24px 10px',
    background: 'var(--cal-bg)',
    borderBottom: '0.5px solid var(--cal-border)',
    flexWrap: 'wrap',
    flexShrink: 0,
  },
  brand: {
    display: 'flex', alignItems: 'center', gap: 6,
    color: 'var(--cal-text)', fontSize: 15, fontWeight: 600,
  },
  globalLinks: {
    display: 'flex', alignItems: 'center', gap: 4, marginLeft: 'auto',
    flexWrap: 'wrap',
  },
  navLink: (active = false) => ({
    display: 'inline-flex', alignItems: 'center', gap: 5, minHeight: 29,
    background: active ? 'var(--cal-accent)' : 'var(--cal-input)',
    border: `0.5px solid ${active ? 'var(--cal-accent)' : 'var(--cal-border)'}`,
    borderRadius: 6, color: active ? '#fff' : 'var(--cal-text)',
    fontFamily: 'Inter, system-ui, sans-serif', fontSize: 12,
    lineHeight: 1, padding: '0px 10px', cursor: 'pointer', textDecoration: 'none',
  }),
  topbar: {
    display: 'flex', alignItems: 'center', gap: 10,
    padding: '10px 20px',
    background: 'var(--cal-panel)',
    borderBottom: '0.5px solid var(--cal-border)',
    flexWrap: 'wrap',
    flexShrink: 0,
  },
  btn: {
    background: 'var(--cal-input)', border: '0.5px solid var(--cal-border)',
    borderRadius: 4, color: 'var(--cal-text)',
    fontFamily: 'Inter, system-ui, sans-serif',
    fontSize: 12, padding: '5px 12px', cursor: 'pointer',
  },
  btnPrimary: {
    background: 'var(--cal-accent)', border: '0.5px solid var(--cal-accent)',
    borderRadius: 4, color: '#fff',
    fontFamily: 'Inter, system-ui, sans-serif',
    fontSize: 12, padding: '5px 12px', cursor: 'pointer',
  },
  tabBtn: (active) => ({
    background: active ? 'var(--cal-card)' : 'none',
    border: `0.5px solid ${active ? 'var(--cal-border-strong)' : 'var(--cal-border)'}`,
    borderRadius: 6, color: active ? 'var(--cal-text)' : 'var(--cal-text-secondary)',
    fontFamily: 'Inter, system-ui, sans-serif',
    fontSize: 12, padding: '5px 13px', cursor: 'pointer',
  }),
};



export default function App() {
  const [theme, setTheme] = useState(
    document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'
  );
  const [scheduleView, setScheduleView] = useState(() => window.matchMedia('(max-width: 600px)').matches ? 'agenda' : 'grid');
  const [tab,           setTab]           = useState('grid');
  const [jobListFocus,  setJobListFocus]  = useState(0);
  const [viewDate,      setViewDate]      = useState(new Date());
  const [editorToken,   setEditorToken]   = useState(
    sessionStorage.getItem(CONFIG.CALENDAR_TOKEN_KEY) || null
  );
  const [editorName, setEditorName] = useState(
    localStorage.getItem(CONFIG.EDITOR_NAME_KEY) || ''
  );
  const [siteAuthenticated, setSiteAuthenticated] = useState(false);
  const [siteError, setSiteError] = useState(null);
  const [sitePassword, setSitePassword] = useState('');
  const [siteSigningIn, setSiteSigningIn] = useState(false);
  const [showGate,      setShowGate]      = useState(false);
  const [gateNameOnly,  setGateNameOnly]  = useState(false);
  const [pendingAction, setPendingAction] = useState(null);

  const loginToSite = useCallback(async password => {
    setSiteSigningIn(true);
    try {
      await requireSiteToken(password);
      setSiteAuthenticated(true);
      setSiteError(null);
      setSitePassword('');
    } catch (error) {
      setSiteError(error.message);
    } finally {
      setSiteSigningIn(false);
    }
  }, []);

  useEffect(() => { loginToSite(); }, [loginToSite]);

  const toggleTheme = useCallback(() => {
    setTheme(current => {
      const next = current === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      document.documentElement.style.colorScheme = next;
      try { localStorage.setItem('isensix_theme', next); } catch {}
      return next;
    });
  }, []);

  useEffect(() => {
    const syncTheme = event => {
      if (event.key !== 'isensix_theme') return;
      const next = event.newValue === 'light' ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      document.documentElement.style.colorScheme = next;
      setTheme(next);
    };
    window.addEventListener('storage', syncTheme);
    return () => window.removeEventListener('storage', syncTheme);
  }, []);

  // Job info panel state
  const [hoveredEvent, setHoveredEvent] = useState(null);
  const [lockedEvent,  setLockedEvent]  = useState(null);
  const [calendarModalOpen, setCalendarModalOpen] = useState(false);

  const { events, assignments, techEvents, loading, error, lastLoadedAt, usingCachedData,
          load, saveEvent, deleteEvent,
          saveTechEvent, saveTechEventBatch, deleteTechEvent } = useCalendarData();
  const writesBlocked = Boolean(error || usingCachedData);
  const availableEditorToken = writesBlocked || !editorName ? null : editorToken;

  useEffect(() => {
    if (siteAuthenticated && editorToken && !editorName) {
      setGateNameOnly(true);
      setShowGate(true);
    }
  }, [siteAuthenticated, editorToken, editorName]);

  const windowStart = useMemo(
    () => startOfWeek(addMonths(viewDate, -1), { weekStartsOn: 1 }),
    [viewDate]
  );
  const windowEnd = useMemo(
    () => endOfWeek(addMonths(viewDate, 3), { weekStartsOn: 1 }),
    [viewDate]
  );

  useEffect(() => {
    if (siteAuthenticated) load(windowStart, windowEnd);
  }, [viewDate, siteAuthenticated, windowStart, windowEnd, load]);

  // Refresh only while the calendar is idle. Open forms and pinned Job Info
  // panels are treated as potentially unsaved work and block replacement.
  useEffect(() => {
    if (!siteAuthenticated) return undefined;
    const refreshIfIdle = () => {
      if (document.hidden || calendarModalOpen || lockedEvent || showGate || loading) return;
      load(windowStart, windowEnd);
    };
    const timer = window.setInterval(refreshIfIdle, 5 * 60 * 1000);
    document.addEventListener('visibilitychange', refreshIfIdle);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshIfIdle);
    };
  }, [siteAuthenticated, calendarModalOpen, lockedEvent, showGate, loading, load, windowStart, windowEnd]);

  const [serverMeta, setServerMeta] = useState({});

  useEffect(() => {
    if (!siteAuthenticated) return;
    fetch(`${CONFIG.WORKER_URL}/servers`, { headers: siteHeaders() })
      .then(r => r.json())
      .then(rows => setServerMeta(Object.fromEntries(rows.map(r => [r.server, r]))))
      .catch(console.error);
  }, [siteAuthenticated]);

  const [jobInfoMap, setJobInfoMap] = useState({});

  const handleJobInfoSaved = useCallback(updatedJob => {
    if (!updatedJob?.job_name) return;
    setJobInfoMap(current => ({ ...current, [updatedJob.job_name]: updatedJob }));
  }, []);

  const handleTravelSaved = useCallback(result => {
    const eventId = result?.auto_booked_event_id;
    if (eventId) {
      const markBooked = current => current && String(current.id) === String(eventId)
        ? { ...current, status: 'booked' }
        : current;
      setLockedEvent(markBooked);
      setHoveredEvent(markBooked);
    }
    load(windowStart, windowEnd);
  }, [load, windowStart, windowEnd]);

  // Load all job info on mount
  useEffect(() => {
    if (!siteAuthenticated) return;
    fetch(`${CONFIG.WORKER_URL}/jobinfo/all`, { headers: siteHeaders() })
      .then(r => r.json())
      .then(rows => {
        const m = {};
        rows.forEach(ji => { if (ji.job_name) m[ji.job_name] = ji; });
        setJobInfoMap(m);
      })
      .catch(console.error);
  }, [siteAuthenticated]);

  // Normalize stored tentative durations, then place ghosts in open technician slots.
  const normalizedTentativeCalendar = useMemo(
    () => normalizeTentativeCalendar(events, assignments, jobInfoMap, techEvents),
    [events, assignments, jobInfoMap, techEvents]
  );
  const ghostEvents = useMemo(
    () => generateTentativeJobs(
      jobInfoMap,
      normalizedTentativeCalendar.events,
      new Date(),
      normalizedTentativeCalendar.assignments,
      techEvents
    ),
    [jobInfoMap, normalizedTentativeCalendar, techEvents]
  );
  const ghostAssignments = useMemo(
    () => ghostEvents.flatMap(g => g.ghostAssignments || []),
    [ghostEvents]
  );
  const allEvents = useMemo(
    () => [...normalizedTentativeCalendar.events, ...ghostEvents],
    [normalizedTentativeCalendar, ghostEvents]
  );
  const allAssignments = useMemo(
    () => [...normalizedTentativeCalendar.assignments, ...ghostAssignments],
    [normalizedTentativeCalendar, ghostAssignments]
  );
  const todayKey = format(new Date(), 'yyyy-MM-dd');
  const calibrationFollowUpRows = useMemo(
    () => buildCalibrationFollowUpRows(jobInfoMap, events, new Date(`${todayKey}T00:00:00`)),
    [jobInfoMap, events, todayKey]
  );
  const overdueCalibrationCount = calibrationFollowUpRows.filter(
    row => row.follow_up_status === 'overdue'
  ).length;

  // Derived panel event: locked takes priority over hovered
  const panelEvent = lockedEvent || hoveredEvent;
  const panelJobInfo = panelEvent?.job_info_id
    ? Object.values(jobInfoMap).find(job => String(job.id) === String(panelEvent.job_info_id))
    : undefined;

  function requireEditor(action) {
    if (writesBlocked) {
      setSiteError('Calendar edits are disabled while using an offline snapshot. Refresh when the server is available.');
      return;
    }
    if (editorToken && editorName) { action(editorToken); return; }
    setGateNameOnly(Boolean(editorToken));
    setPendingAction(() => action);
    setShowGate(true);
  }

  function handleUnlock(token, name) {
    setShowGate(false);
    if (!token) { setPendingAction(null); return; }
    setEditorToken(token);
    sessionStorage.setItem(CONFIG.CALENDAR_TOKEN_KEY, token);
    if (name) {
      setEditorName(name);
      localStorage.setItem(CONFIG.EDITOR_NAME_KEY, name);
    }
    if (pendingAction) { pendingAction(token); setPendingAction(null); }
  }

  function handleLock() {
    setEditorToken(null);
    sessionStorage.removeItem(CONFIG.CALENDAR_TOKEN_KEY);
  }

  function handleSiteLock() {
    sessionStorage.removeItem(CONFIG.SITE_TOKEN_KEY);
    sessionStorage.removeItem(CONFIG.CALENDAR_TOKEN_KEY);
    setEditorToken(null);
    setSiteAuthenticated(false);
    setSiteError('Site login required');
  }

  // When a ghost event is confirmed, save it as a real event
  async function handleSaveEvent(eventData, token) {
    if (eventData.isGhost) {
      await saveEvent(materializeTentativeJob(eventData), token, editorName);
    } else {
      await saveEvent(eventData, token, editorName);
    }
    load(windowStart, windowEnd);
  }

  async function handleDeleteEvent(id, token) {
    // Ghost events can't be deleted from DB — just ignore
    if (String(id).startsWith('ghost-')) return;
    await deleteEvent(id, token, editorName);
    load(windowStart, windowEnd);
  }

  async function handleSaveTechEvent(data, token) {
    await saveTechEvent(data, token, editorName);
    load(windowStart, windowEnd);
  }

  async function handleSaveTechEventBatch(entries, token) {
    await saveTechEventBatch(entries, token, editorName);
    load(windowStart, windowEnd);
  }

  async function handleDeleteTechEvent(id, token) {
    await deleteTechEvent(id, token, editorName);
    load(windowStart, windowEnd);
  }

  // Panel hover/click handlers passed down to ResourceGrid
  function handleEventHover(event) {
    if (!lockedEvent) setHoveredEvent(event);
  }

  function handleEventHoverEnd() {
    if (!lockedEvent) setHoveredEvent(null);
  }

  function handleEventClick(event) {
  if (lockedEvent?.id === event?.id) {
    setLockedEvent(null);
  } else {
    setLockedEvent(event);
  }
}

  if (!siteAuthenticated) {
    return (
      <div className="site-login-screen">
        <form
          className="site-login-card"
          autoComplete="on"
          onSubmit={event => {
            event.preventDefault();
            loginToSite(sitePassword);
          }}
        >
          <div className="site-login-brand">
            <i className="ti ti-calendar" aria-hidden="true" /> Isensix Calendar
          </div>
          <h1>Sign in</h1>
          <p>Enter the site password to continue.</p>
          <label>
            Account
            <input name="username" type="text" value="Isensix" autoComplete="username" readOnly />
          </label>
          <label>
            Password
            <input
              name="password"
              type="password"
              value={sitePassword}
              autoComplete="current-password"
              autoFocus
              required
              onChange={event => setSitePassword(event.target.value)}
            />
          </label>
          <div className="site-login-error" role="alert" aria-live="polite">
            {siteError === 'Site login required' ? '' : siteError}
          </div>
          <button type="submit" disabled={siteSigningIn}>
            {siteSigningIn ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div style={STYLES.app}>
      {showGate && (
        <EditorGate
          onUnlock={handleUnlock}
          nameOnly={gateNameOnly}
          initialName={editorName}
        />
      )}

      {/* Global navigation */}
      <nav className="calendar-navbar" style={STYLES.navbar} aria-label="Global navigation">
        <div style={STYLES.brand}>
          <i className="ti ti-calendar" aria-hidden="true" />
          <span>Isensix Calendar</span>
        </div>
        <div className="calendar-global-links" style={STYLES.globalLinks}>
          <a href="../index.html" style={STYLES.navLink()}>
            <i className="ti ti-activity-heartbeat" aria-hidden="true" /> Calibration
          </a>
          <a href="../jobs.html" style={STYLES.navLink()}>
            <i className="ti ti-briefcase" aria-hidden="true" /> Jobs
          </a>
          <a href="./" style={STYLES.navLink(true)} aria-current="page">
            <i className="ti ti-calendar" aria-hidden="true" /> Calendar
          </a>
          <button
            style={{ ...STYLES.navLink(), marginLeft: 8 }}
            type="button"
            aria-pressed={theme === 'light'}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            onClick={toggleTheme}
          >
            {theme === 'dark' ? '☀ Light mode' : '☾ Dark mode'}
          </button>
        </div>
      </nav>

      {/* Calendar toolbar */}
      <div className="calendar-toolbar" style={STYLES.topbar}>

        <button style={STYLES.tabBtn(tab === 'grid')}  onClick={() => setTab('grid')}>📅 Schedule</button>
        <button style={STYLES.tabBtn(tab === 'list')}  onClick={() => setTab('list')}>📋 Job List</button>

        <div className="calendar-date-nav" style={{ display: 'flex', gap: 6, marginLeft: 8 }}>
          <button style={STYLES.btn} onClick={() => setViewDate(d => subMonths(d, 1))}>‹ Month</button>
          <button style={STYLES.btn} onClick={() => setViewDate(new Date())}>Today</button>
          <button style={STYLES.btn} onClick={() => setViewDate(d => addMonths(d, 1))}>Month ›</button>
        </div>

        <span style={{ fontSize: 12, color: 'var(--cal-text-secondary)' }}>{format(viewDate, 'MMMM yyyy')}</span>

        {loading && <span style={{ fontSize: 12, color: 'var(--cal-text-muted)' }}>Loading…</span>}
        {usingCachedData ? (
          <span style={{ fontSize: 12, color: 'var(--cal-danger)' }}>
            Offline snapshot{lastLoadedAt ? ` · last synced ${format(lastLoadedAt, 'MMM d, yyyy h:mm a')}` : ''} · read-only
          </span>
        ) : error ? (
          <span style={{ fontSize: 12, color: 'var(--cal-danger)' }}>{error}</span>
        ) : lastLoadedAt ? (
          <span style={{ fontSize: 12, color: 'var(--cal-success)' }}>
            Synced {format(lastLoadedAt, 'MMM d, yyyy h:mm a')}
          </span>
        ) : null}

        <button className="calendar-export" type="button" style={STYLES.btn}
          onClick={() => downloadCalendarExport({ events: allEvents, assignments: allAssignments, techEvents })}
          title="Download a spreadsheet-compatible offline copy of the calendar">
          Export Excel
        </button>

        {ghostEvents.length > 0 && (
          <span style={{ fontSize: 12, color: 'var(--cal-warning)', marginLeft: 4 }}>
            {ghostEvents.length} tentative job{ghostEvents.length !== 1 ? 's' : ''} projected
          </span>
        )}

        {overdueCalibrationCount > 0 && (
          <button type="button" onClick={() => {
            setTab('list');
            setJobListFocus(focus => focus + 1);
          }} style={{
            border: '0.5px solid var(--cal-danger-border)', borderRadius: 4,
            background: 'var(--cal-danger-bg)', color: 'var(--cal-danger-text)',
            padding: '4px 8px', fontSize: 12, cursor: 'pointer',
            fontFamily: 'Inter, system-ui, sans-serif',
          }} title="Show calibration follow-up list">
            ⚠ {overdueCalibrationCount} overdue calibration{overdueCalibrationCount !== 1 ? 's' : ''}
          </button>
        )}

        <div className="calendar-account-controls" style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>
          <span style={{ fontSize: 12, color: 'var(--cal-success)' }}>Site unlocked</span>
          <button style={STYLES.btn} onClick={handleSiteLock}>Lock site</button>
          {editorToken ? (
            <>
              <span style={{ fontSize: 12, color: 'var(--cal-success)' }}>✓ Editor</span>
              <span style={{ fontSize: 12, color: 'var(--cal-success)' }}>User: {editorName || 'not selected'}</span>
              <button style={STYLES.btn} onClick={() => {
                setGateNameOnly(true);
                setShowGate(true);
              }}>Change user</button>
              <button style={STYLES.btn} onClick={handleLock}>Lock</button>
            </>
          ) : (
            <button style={STYLES.btn} onClick={() => {
              setGateNameOnly(false);
              setShowGate(true);
            }}>
              🔒 Editor login
            </button>
          )}
        </div>
      </div>

      {/* Main content — grid/list + side panel */}
      <div className="phone-controls">
        {tab === 'grid' && <div className="phone-view-switch" aria-label="Schedule view"><button type="button" aria-pressed={scheduleView === 'agenda'} onClick={() => setScheduleView('agenda')}>Agenda</button><button type="button" aria-pressed={scheduleView === 'grid'} onClick={() => setScheduleView('grid')}>Grid</button></div>}
        <details className="phone-menu" onClick={event => {
          if (event.target.closest('a, button')) event.currentTarget.open = false;
        }}><summary>More <span aria-hidden="true" className="phone-menu-chevron" /></summary>
          <div className="phone-menu-items"><a href="../index.html">Calibration</a><a href="../jobs.html">Jobs</a>
          <button type="button" onClick={() => downloadCalendarExport({ events: allEvents, assignments: allAssignments, techEvents })}>Export Excel</button>
          <button type="button" onClick={toggleTheme}>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</button><button type="button" onClick={handleSiteLock}>Lock site</button>
          {editorToken ? <><span>Editor: {editorName}</span><button type="button" onClick={() => { setGateNameOnly(true); setShowGate(true); }}>Change user</button><button type="button" onClick={handleLock}>Lock editor</button></> : <button type="button" onClick={() => { setGateNameOnly(false); setShowGate(true); }}>Editor login</button>}
          </div>
        </details>
      </div>
      <div className="calendar-main-layout">

        {/* Left: calendar or list */}
        <div className="calendar-primary-content">
          {tab === 'grid' && scheduleView === 'agenda' && (
            <MobileAgenda viewDate={viewDate} events={allEvents} assignments={allAssignments} techEvents={techEvents} onSelect={event => { setHoveredEvent(null); setLockedEvent(event); }} />
          )}
          {tab === 'grid' && scheduleView === 'grid' && (
            <ResourceGrid
              viewDate={viewDate}
              events={allEvents}
              assignments={allAssignments}
              techEvents={techEvents}
              jobInfoMap={jobInfoMap}
              serverMeta={serverMeta}
              editorToken={availableEditorToken}
              requireEditor={requireEditor}
              onSaveEvent={handleSaveEvent}
              onDeleteEvent={handleDeleteEvent}
              onSaveTechEvent={handleSaveTechEvent}
              onSaveTechEventBatch={handleSaveTechEventBatch}
              onDeleteTechEvent={handleDeleteTechEvent}
              onJobInfoSaved={handleJobInfoSaved}
              onEventHover={handleEventHover}
              onEventHoverEnd={handleEventHoverEnd}
              onEventClick={handleEventClick}
              lockedEventId={lockedEvent?.id}
              onModalStateChange={setCalendarModalOpen}
            />
          )}
          {tab === 'list' && (
            <JobList
              events={allEvents}
              assignments={allAssignments}
              techEvents={techEvents}
              jobInfoMap={jobInfoMap}
              serverMeta={serverMeta}
              editorToken={availableEditorToken}
              requireEditor={requireEditor}
              onSaveEvent={handleSaveEvent}
              onDeleteEvent={handleDeleteEvent}
              onSaveTechEvent={handleSaveTechEvent}
              onSaveTechEventBatch={handleSaveTechEventBatch}
              onDeleteTechEvent={handleDeleteTechEvent}
              onJobInfoSaved={handleJobInfoSaved}
              calibrationFollowUpRows={calibrationFollowUpRows}
              focusFollowUpKey={jobListFocus}
              onEventClick={handleEventClick}
              onModalStateChange={setCalendarModalOpen}
            />
          )}
        </div>

        {/* Right: job info panel — always visible */}
        <JobInfoPanel
          selectedEvent={panelEvent}
          onClose={() => { setLockedEvent(null); setHoveredEvent(null); }}
          assignments={allAssignments}
          jobInfoOverride={panelJobInfo}
          locked={!!lockedEvent}
          serverMeta={serverMeta}
          editorToken={availableEditorToken}
          requireEditor={requireEditor}
          onJobInfoSaved={handleJobInfoSaved}
          onTravelSaved={handleTravelSaved}
        />
      </div>
    </div>
  );
}
