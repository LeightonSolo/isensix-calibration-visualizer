/** Renders the technician-by-date schedule grid with job spans, time off, conflicts, and event interactions. */
import { useState, useMemo, useRef, useEffect } from 'react';
import {
  format, eachDayOfInterval, startOfWeek, endOfWeek,
  addWeeks, subWeeks, isWeekend, parseISO, addDays,
  differenceInCalendarDays, getISOWeek,
} from 'date-fns';
import { CONFIG, displayStatus } from '../config';
import {
  buildTechSpans,
  horizontalLaneStyle,
  layoutTechEvents,
} from '../utils/layoutTechEvents';
import JobModal from './JobModal';
import TechEventModal from './TechEventModal';
import {
  withAutomaticUnassigned,
  withoutAutomaticUnassigned,
  assignmentLabel,
} from '../utils/calendarAssignments.js';
import { techEventLabel } from '../utils/techEventLabels.js';
import { statusForShortcut } from '../utils/eventStatusShortcuts.js';
import { siteHeaders } from '../utils/siteAuth.js';

const COL_W  = 116;
const MATT_COL_W = 84;
const ROW_H  = 37;
const DATE_W = 56;
const RESOURCE_TECHNICIANS = CONFIG.CALENDAR_COLUMN_ORDER;
const COMPACT_WEEKDAYS = ['Su', 'M', 'Tu', 'W', 'Th', 'F', 'Sa'];
const columnWidth = tech => tech === CONFIG.FLEX_TECHNICIAN ? MATT_COL_W : COL_W;
const RESOURCE_GRID_WIDTH = RESOURCE_TECHNICIANS.reduce(
  (total, tech) => total + columnWidth(tech), 0
);

function getEventColor(ev) {
  // Ghost events get a distinct muted/dashed look
  if (ev.isGhost) return { bg: 'var(--cal-card)', fg: 'var(--cal-text-muted)', border: 'var(--cal-border)' };
  if (ev.event_type !== 'calibration')
    return CONFIG.TYPE_COLORS[ev.event_type] || CONFIG.TYPE_COLORS.other;
  return CONFIG.STATUS_COLORS[ev.status] || CONFIG.STATUS_COLORS.ticketed;
}
function getTechEventColor(te) {
  return CONFIG.TYPE_COLORS[te.event_type] || CONFIG.TYPE_COLORS.other;
}

function lastEditedLabel(event) {
  const by = String(event?.updated_by || '').trim();
  const rawDate = String(event?.updated_at || '').trim();
  if (!by && !rawDate) return '';
  let date = rawDate;
  if (rawDate) {
    try { date = format(parseISO(rawDate.replace(' ', 'T')), 'MMM d, yyyy h:mm a'); } catch { /* keep raw value */ }
  }
  return `Last edited${by ? ` by ${by}` : ''}${date ? ` · ${date}` : ''}`;
}

function eventAssignmentLabels(eventId, assignments) {
  return [...new Set(
    (assignments || [])
      .filter(a => String(a.event_id) === String(eventId))
      .map(assignmentLabel)
      .filter(Boolean)
  )];
}

function eventTitleFontSize(blockHeight, title) {
  const length = String(title || '').length;
  const lengthLimit = length <= 12 ? 20 : length <= 22 ? 17 : length <= 34 ? 15 : 13;
  return Math.min(lengthLimit, Math.max(12, Math.round(10 + blockHeight / 18)));
}

export default function ResourceGrid({
  viewDate, events, assignments, techEvents,
  jobInfoMap, serverMeta,
  editorToken, requireEditor,
  onSaveEvent, onDeleteEvent,
  onSaveTechEvent, onSaveTechEventBatch, onDeleteTechEvent,
  onJobInfoSaved,
  // New props for job info panel
  onEventHover, onEventHoverEnd, onEventClick, lockedEventId,
  onModalStateChange,
}) {
  const [modal,     setModal]     = useState(null);
  const [dragOver,  setDragOver]  = useState(null);
  const [hoverCard, setHoverCard] = useState(null);
  const [travelCounts, setTravelCounts] = useState(null);
  const dragRef = useRef(null);

  useEffect(() => {
    const id = hoverCard?.type === 'job' && !hoverCard.data.isGhost ? hoverCard.data.id : null;
    setTravelCounts(null);
    if (!id) return undefined;
    const controller = new AbortController();
    fetch(`${CONFIG.WORKER_URL}/calendar/travel?event_id=${encodeURIComponent(id)}`, {
      headers: siteHeaders(), signal: controller.signal,
    }).then(response => {
      if (!response.ok) throw new Error('Could not load travel');
      return response.json();
    }).then(items => {
      if (!Array.isArray(items)) return;
      const counts = { flight: 0, hotel: 0, car: 0 };
      items.forEach(item => {
        if (item.status === 'booked' && Object.hasOwn(counts, item.kind)) counts[item.kind]++;
      });
      setTravelCounts(counts);
    }).catch(() => {});
    return () => controller.abort();
  }, [hoverCard?.type, hoverCard?.data?.id, hoverCard?.data?.isGhost]);

  useEffect(() => {
    onModalStateChange?.(Boolean(modal));
    return () => onModalStateChange?.(false);
  }, [modal, onModalStateChange]);

  const days = useMemo(() => {
    const rangeStart = startOfWeek(subWeeks(viewDate, 2), { weekStartsOn: 1 });
    const rangeEnd = endOfWeek(addWeeks(viewDate, 10), { weekStartsOn: 1 });
    return eachDayOfInterval({ start: rangeStart, end: rangeEnd })
      .filter(d => !isWeekend(d));
  }, [viewDate]);
  const dayStrs = useMemo(() => days.map(d => format(d, 'yyyy-MM-dd')), [days]);
  const today   = format(new Date(), 'yyyy-MM-dd');

  const displayAssignments = useMemo(
    () => withAutomaticUnassigned(events, assignments, dayStrs),
    [events, assignments, dayStrs]
  );
  const spans       = useMemo(
    () => buildTechSpans(events, displayAssignments, dayStrs),
    [events, displayAssignments, dayStrs]
  );
  const techLayouts = useMemo(() => {
    const m = {};
    RESOURCE_TECHNICIANS.forEach(tech => { m[tech] = layoutTechEvents(spans[tech], dayStrs); });
    return m;
  }, [spans, dayStrs]);

  const techEventMap = useMemo(() => {
    const m = {};
    techEvents.forEach(te => {
      const tech = te.tech_name === 'Matt' ? CONFIG.FLEX_TECHNICIAN : te.tech_name;
      const normalized = tech === CONFIG.FLEX_TECHNICIAN && te.tech_name === 'Matt'
        ? { ...te, tech_name: tech, person_name: te.person_name || 'Matt' }
        : { ...te, tech_name: tech };
      if (!m[tech]) m[tech] = {};
      if (!m[tech][normalized.date]) m[tech][normalized.date] = [];
      m[tech][normalized.date].push(normalized);
    });
    return m;
  }, [techEvents]);

  useEffect(() => {
    function handleStatusShortcut(event) {
      if (!editorToken || !requireEditor || hoverCard?.type !== 'job') return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target?.tagName)
        || event.target?.isContentEditable) return;

      const jobEvent = hoverCard.data;
      const nextStatus = statusForShortcut(jobEvent, event.key);
      if (!nextStatus || nextStatus === jobEvent.status) return;

      event.preventDefault();
      setHoverCard(current => current
        ? { ...current, data: { ...current.data, status: nextStatus } }
        : current);
      requireEditor(token => {
        Promise.resolve(onSaveEvent({ ...jobEvent, status: nextStatus }, token))
          .catch(error => {
            console.error('Failed to update event status from keyboard shortcut', error);
            setHoverCard(current => current?.data?.id === jobEvent.id
              && current.data.status === nextStatus
              ? { ...current, data: { ...current.data, status: jobEvent.status } }
              : current);
          });
      });
    }

    window.addEventListener('keydown', handleStatusShortcut);
    return () => window.removeEventListener('keydown', handleStatusShortcut);
  }, [editorToken, hoverCard, onSaveEvent, requireEditor]);

  function getRowHeight() {
    return ROW_H;
  }

  function isOddWeek(d) { return getISOWeek(d) % 2 === 1; }
  function isMonday(d)  { return d.getDay() === 1; }

  /* ── Drag ─────────────────────────────────────────────── */
  function handleEventMouseDown(e, event, fromTech, fromDs) {
    if (!editorToken) return;
    if (event.isGhost) {
      // Ghost events open modal on click only — no drag
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    setHoverCard(null);
    dragRef.current = { event, fromTech, fromDs, startX: e.clientX, startY: e.clientY, moved: false };
    function onMove(me) {
      if (!dragRef.current) return;
      if (Math.abs(me.clientX - dragRef.current.startX) > 5 ||
          Math.abs(me.clientY - dragRef.current.startY) > 5)
        dragRef.current.moved = true;
    }
    function onUp() {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      setDragOver(null);
      if (!dragRef.current) return;
      const { moved, event } = dragRef.current;
      dragRef.current = null;
      if (!moved) {
        openJobModal(event);
      }
    }
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }

  function openJobModal(event) {
    setModal({
      type: 'job',
      event: {
        ...event,
        assignments: withoutAutomaticUnassigned(
          assignments.filter(a => String(a.event_id) === String(event.id))
        ),
      },
    });
  }

  function handleCellMouseEnter(tech, ds) {
    if (dragRef.current?.moved) setDragOver({ tech, ds });
  }

  function handleCellMouseUp(toTech, toDs) {
    setDragOver(null);
    if (!dragRef.current?.moved) return;

    if (dragRef.current.isTechEvent) {
      const { techEv, fromTech, fromDs } = dragRef.current;
      dragRef.current = null;
      if (toDs === fromDs && toTech === fromTech) return;
      requireEditor(async token => {
        await onDeleteTechEvent(techEv.id, token);
        await onSaveTechEvent({
          tech_name:  toTech,
          event_type: techEv.event_type,
          date:       toDs,
          notes:      techEv.notes,
        }, token);
      });
      return;
    }

    const { event, fromTech, fromDs } = dragRef.current;
    dragRef.current = null;
    const dateOffset  = differenceInCalendarDays(parseISO(toDs), parseISO(fromDs));
    const techChanged = toTech !== fromTech;
    if (!techChanged && dateOffset === 0) return;
    const evAssignments = assignments.filter(a => String(a.event_id) === String(event.id));
    const dragAssignments = withAutomaticUnassigned([event], evAssignments);
    const newAssignments = withoutAutomaticUnassigned(dragAssignments.map(a => ({
      ...a,
      tech_name: (techChanged && a.tech_name === fromTech) ? toTech : a.tech_name,
      person_name: ((techChanged && a.tech_name === fromTech) ? toTech : a.tech_name)
        === CONFIG.FLEX_TECHNICIAN ? a.person_name || null : null,
      date: format(addDays(parseISO(a.date), dateOffset), 'yyyy-MM-dd'),
    })));
    const newStart = format(addDays(parseISO(event.start_date), dateOffset), 'yyyy-MM-dd');
    const newEnd   = format(addDays(parseISO(event.end_date),   dateOffset), 'yyyy-MM-dd');
    requireEditor(async token => {
      await onSaveEvent({ ...event, start_date: newStart, end_date: newEnd, assignments: newAssignments }, token);
    });
  }

  function handleCellClick(tech, d) {
    if (!editorToken) return;
    const ds = format(d, 'yyyy-MM-dd');
    const te = techEventMap[tech]?.[ds] || [];
    if (te.length) { setModal({ type: 'tech', event: te[0] }); return; }
    setModal({ type: 'job', event: null, initialDate: d, initialTech: tech });
  }

  function handleTechEventMouseDown(e, techEv, fromTech, fromDs) {
    if (!editorToken) return;
    e.preventDefault();
    e.stopPropagation();
    setHoverCard(null);
    dragRef.current = {
      techEv, fromTech, fromDs,
      isTechEvent: true,
      startX: e.clientX, startY: e.clientY, moved: false,
    };
    function onMove(me) {
      if (!dragRef.current) return;
      if (Math.abs(me.clientX - dragRef.current.startX) > 5 ||
          Math.abs(me.clientY - dragRef.current.startY) > 5)
        dragRef.current.moved = true;
    }
    function onUp() {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      setDragOver(null);
      if (!dragRef.current) return;
      const { moved, techEv } = dragRef.current;
      dragRef.current = null;
      if (!moved) setModal({ type: 'tech', event: techEv });
    }
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }

  const btnStyle = (primary) => ({
    background: primary ? 'var(--cal-accent)' : 'var(--cal-input)',
    border: `0.5px solid ${primary ? 'var(--cal-accent)' : 'var(--cal-border)'}`,
    borderRadius: 4, color: primary ? '#fff' : 'var(--cal-text)',
    fontFamily: 'Inter, system-ui, sans-serif',
    fontSize: 12, padding: '5px 12px', cursor: 'pointer',
  });

  const monthSeparators = useMemo(() => {
    const s = new Set();
    days.forEach((d, di) => {
      if (di > 0 && format(days[di-1], 'MM') !== format(d, 'MM'))
        s.add(format(d, 'yyyy-MM-dd'));
    });
    return s;
  }, [days]);

  return (
    <div className="resource-grid">

      {/* Hover card tooltip */}
      {hoverCard && (
        <div style={{
          position: 'fixed',
          left: hoverCard.x + 12, top: hoverCard.y + 12,
          background: 'var(--cal-popover)', border: '0.5px solid var(--cal-border-strong)',
          borderRadius: 6, padding: '8px 12px',
          fontSize: 14, color: 'var(--cal-text)',
          zIndex: 9999, pointerEvents: 'none', maxWidth: 260,
          boxShadow: '0 4px 16px rgba(0,0,0,0.5)',
        }}>
          {hoverCard.type === 'tech' ? (
            <>
              <div style={{ fontWeight: 600, marginBottom: 3 }}>{hoverCard.data.tech_name}</div>
              <div style={{ color: getTechEventColor(hoverCard.data).fg,
                textTransform: 'uppercase', fontSize: 13, fontWeight: 600,
                letterSpacing: '0.04em', marginBottom: 4 }}>
                {techEventLabel(hoverCard.data.event_type)}
              </div>
              <div style={{ color: 'var(--cal-text-secondary)', fontSize: 13 }}>{hoverCard.data.date}</div>
               {lastEditedLabel(hoverCard.data) && (
                 <div style={{ color: 'var(--cal-text-secondary)', fontSize: 12, marginTop: 4 }}>
                   {lastEditedLabel(hoverCard.data)}
                 </div>
               )}
               {hoverCard.data.notes && (
                <div style={{ color: 'var(--cal-text-soft)', fontSize: 13, marginTop: 4,
                  borderTop: '0.5px solid var(--cal-border)', paddingTop: 4 }}>
                  {hoverCard.data.notes}
                </div>
              )}
            </>
          ) : (
            <>
               <div style={{ fontWeight: 600, marginBottom: 3 }}>{hoverCard.data.title}</div>
               <div style={{ color: (CONFIG.TYPE_COLORS[hoverCard.data.event_type]
                 || CONFIG.TYPE_COLORS.other).fg, fontSize: 13, fontWeight: 700,
                 letterSpacing: '0.03em', marginBottom: 4 }}>
                 {CONFIG.EVENT_TYPE_LABELS[hoverCard.data.event_type] || hoverCard.data.event_type || 'Event'}
               </div>
              {eventAssignmentLabels(hoverCard.data.id, assignments).length > 0 && (
                <div style={{ color: 'var(--cal-text-secondary)', fontSize: 13, marginBottom: 4 }}>
                  {eventAssignmentLabels(hoverCard.data.id, assignments).join(', ')}
                </div>
              )}
              <div style={{ display: 'flex', gap: 8, marginBottom: 4, flexWrap: 'wrap' }}>
                {hoverCard.data.ticket_id && (
                  <span style={{ color: 'var(--cal-text-secondary)', fontSize: 15 }}>#{hoverCard.data.ticket_id}</span>
                )}
                <span style={{ fontSize: 13, fontWeight: 600, textTransform: 'uppercase',
                  letterSpacing: '0.04em',
                  color: hoverCard.data.isGhost ? 'var(--cal-warning)'
                    : (CONFIG.STATUS_COLORS[hoverCard.data.status] || CONFIG.STATUS_COLORS.ticketed).fg }}>
                  {displayStatus(hoverCard.data.isGhost ? 'tentative' : hoverCard.data.status)}
                </span>
                {lastEditedLabel(hoverCard.data) && (
                  <span style={{ color: 'var(--cal-text-secondary)', fontSize: 12 }}>
                    {lastEditedLabel(hoverCard.data)}
                  </span>
                )}
              </div>
              <div style={{ color: 'var(--cal-text)', fontSize: 13 }}>
                {hoverCard.data.start_date}
                {hoverCard.data.end_date !== hoverCard.data.start_date && ` → ${hoverCard.data.end_date}`}
              </div>
              {hoverCard.data.notes && (
                <div style={{ color: 'var(--cal-text-soft)', fontSize: 13, marginTop: 4,
                  borderTop: '0.5px solid var(--cal-border)', paddingTop: 4 }}>
                  {hoverCard.data.notes}
                </div>
              )}
              {travelCounts && Object.values(travelCounts).some(Boolean) && (
                <div style={{ display: 'flex', gap: 12, marginTop: 6, borderTop: '0.5px solid var(--cal-border)', paddingTop: 5 }}>
                  {[['flight', '✈', 'flights'], ['hotel', '🏨', 'hotels'], ['car', '🚗', 'rental cars']].map(([kind, icon, label]) =>
                    travelCounts[kind] > 0 && <span key={kind} aria-label={`${travelCounts[kind]} booked ${label}`}>{travelCounts[kind]}{icon}</span>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {modal?.type === 'job' && (
        <JobModal
          event={modal.event}
          initialDate={modal.initialDate}
          initialTech={modal.initialTech}
          calendarAssignments={assignments}
          techEvents={techEvents}
          jobInfoMap={jobInfoMap}
          serverMeta={serverMeta}
          editorToken={editorToken}
          requireEditor={requireEditor}
          onJobInfoSaved={onJobInfoSaved}
          onSwitchToUnavailable={() => setModal({
            type: 'tech', event: null,
            initialDate: modal.initialDate, initialTech: modal.initialTech,
          })}
          onSave={(data) => requireEditor(token => onSaveEvent(data, token))}
          onDelete={(id) => requireEditor(token => onDeleteEvent(id, token))}
          onClose={() => setModal(null)}
        />
      )}
      {modal?.type === 'tech' && (
        <TechEventModal
          techEvent={modal.event}
          initialDate={modal.initialDate}
          initialTech={modal.initialTech}
          onSave={(data) => requireEditor(token => onSaveTechEvent(data, token))}
          onSaveBatch={(entries) => requireEditor(token => onSaveTechEventBatch(entries, token))}
          onDelete={(id) => requireEditor(token => onDeleteTechEvent(id, token))}
          onSwitchToScheduled={() => setModal({
            type: 'job', event: null,
            initialDate: modal.initialDate, initialTech: modal.initialTech,
          })}
          onClose={() => setModal(null)}
        />
      )}

      {/* Action bar */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 6, alignItems: 'center', flexShrink: 0 }}>
        {editorToken && (
          <>
            <button style={btnStyle(true)}
              onClick={() => setModal({ type: 'job', event: null, initialDate: new Date() })}>
              + Add scheduled event
            </button>
            <button style={btnStyle(false)}
              onClick={() => setModal({ type: 'tech', event: null, initialDate: new Date() })}>
              + Add unavailable time
            </button>
          </>
        )}
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          {Object.entries(CONFIG.STATUS_COLORS).filter(([s]) => s !== 'tentative').map(([s, c]) => (
            <div key={s} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span style={{ width: 10, height: 10, borderRadius: 2, background: c.bg,
                border: `1px solid ${c.border}`, display: 'inline-block' }}/>
              <span style={{ fontSize: 12, color: 'var(--cal-text-secondary)' }}>{displayStatus(s)}</span>
            </div>
          ))}
          {['install','upgrade','pto','other'].map(t => {
            const c = CONFIG.TYPE_COLORS[t];
            const label = t === 'other' ? 'Other event' : t;
            return (
              <div key={t} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <span style={{ width: 10, height: 10, borderRadius: 2, background: c.bg,
                  border: `1px solid ${c.border}`, display: 'inline-block' }}/>
                <span style={{ fontSize: 12, color: 'var(--cal-text-secondary)', textTransform: 'capitalize' }}>{label}</span>
              </div>
            );
          })}
          {/* Tentative ghost indicator */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span style={{ width: 10, height: 10, borderRadius: 2,
              background: 'var(--cal-card)', border: '1px dashed var(--cal-text-muted)',
              display: 'inline-block' }}/>
            <span style={{ fontSize: 12, color: 'var(--cal-text-secondary)' }}>tentative</span>
          </div>
        </div>
      </div>

      {/* Grid */}
      <div style={{ flex: 1, overflow: 'auto', border: '0.5px solid var(--cal-border)', borderRadius: 4 }}>
        <table style={{
          borderCollapse: 'collapse', tableLayout: 'fixed',
          width: DATE_W + RESOURCE_GRID_WIDTH,
          minWidth: '100%',
        }}>
          <colgroup>
            <col style={{ width: DATE_W }}/>
            {RESOURCE_TECHNICIANS.map(t => <col key={t} style={{ width: columnWidth(t) }}/>) }
          </colgroup>

          <thead style={{ position: 'sticky', top: 0, zIndex: 6 }}>
            <tr style={{ background: 'var(--cal-header)' }}>
              <th style={{
                padding: '8px 4px', fontSize: 12, fontWeight: 500, color: 'var(--cal-text-muted)',
                textAlign: 'left', borderBottom: '0.5px solid var(--cal-border)',
                borderRight: '0.5px solid var(--cal-border)',
                position: 'sticky', left: 0, zIndex: 7, background: 'var(--cal-header)',
                overflow: 'hidden',
              }}>Date</th>
              {RESOURCE_TECHNICIANS.map((tech, i) => {
                const tc = CONFIG.TECH_COLORS?.[tech] || { bg: 'var(--cal-card)', fg: 'var(--cal-text)', border: 'var(--cal-border)' };
                const isUnassigned = tech === CONFIG.UNASSIGNED_TECHNICIAN;
                return (
                  <th key={tech} style={{
                    padding: '8px 10px', fontSize: 13, fontWeight: 600,
                    color: tc.fg, textAlign: 'center',
                    borderBottom: `2px solid ${tc.border}`,
                    borderRight: i < RESOURCE_TECHNICIANS.length - 1 ? '0.5px solid var(--cal-border)' : 'none',
                    borderLeft: isUnassigned ? `1px solid ${tc.border}` : undefined,
                    background: tc.bg, letterSpacing: '-0.01em',
                  }}>{tech}</th>
                );
              })}
            </tr>
          </thead>

          <tbody>
            {days.map(d => {
              const ds      = format(d, 'yyyy-MM-dd');
              const isToday = ds === today;
              const isPast  = ds < today;
              const isMon   = isMonday(d);
              const oddWeek = isOddWeek(d);
              const rowH    = getRowHeight(ds);
              const isSep   = monthSeparators.has(ds);
              const weekBg  = isToday
                ? 'var(--cal-today-bg)'
                : isPast ? 'var(--cal-past-row-bg)'
                  : oddWeek ? 'var(--cal-week-tint)' : 'transparent';

              return (
                <tr key={ds} className={isToday ? 'calendar-today-row' : undefined}
                  style={{ height: rowH, background: weekBg,
                  borderTop: isMon ? '1px solid var(--cal-border-week)' : undefined }}>
                    <td style={{
                      padding: '0 4px', fontSize: 12, letterSpacing: '-0.02em',
                      color: isToday ? 'var(--cal-today-text)'
                        : isPast ? 'var(--cal-text-quieter)'
                          : isMon ? 'var(--cal-text-soft-alt)' : 'var(--cal-text-secondary)',
                      fontWeight: isToday || isMon ? 600 : 400,
                      borderBottom: isToday ? '1px solid var(--cal-today-border)' : '0.5px solid var(--cal-row-alt)',
                      //borderLeft: '0.5px solid var(--cal-row-alt)',
                      borderRight: '1px solid var(--cal-border)',
                      borderTop: isToday ? '3px solid var(--cal-today-border)'
                        : isMon ? '1px solid var(--cal-border-week)' : '0.5px solid var(--cal-row-alt)',
                      boxShadow: [
                        'inset -1px 0 0 var(--cal-border)',
                        isToday ? 'inset 4px 0 0 var(--cal-today-border)' : '',
                        isSep ? 'inset 0 1px 0 var(--cal-menu-text)' : '',
                      ].filter(Boolean).join(', '),
                      position: 'sticky', left: 0, zIndex: 5,
                      background: isToday ? 'var(--cal-today-bg)'
                        : isPast ? 'var(--cal-past-row-bg)'
                          : oddWeek ? 'var(--cal-week-alt)' : 'var(--cal-bg)',
                      whiteSpace: 'nowrap', verticalAlign: 'middle', height: rowH,
                      overflow: 'hidden', maxWidth: DATE_W,
                      backgroundClip: 'border-box', isolation: 'isolate',
                    }}>
                      {isSep && (
                        <div style={{
                          fontSize: 11, fontWeight: 500, lineHeight: 1.2,
                          color: 'var(--cal-menu-text)', letterSpacing: '0.01em',
                          textTransform: 'uppercase',
                        }}>{format(d, 'MMM yy')}</div>
                      )}
                      {isToday ? (
                        <div style={{ lineHeight: 1.05, paddingLeft: 3 }}>
                          <div style={{
                            fontSize: 9, fontWeight: 800, letterSpacing: '0.04em',
                            textTransform: 'uppercase',
                          }}>Today</div>
                          <div style={{ fontSize: 11, marginTop: 2 }}>{format(d, 'M/d')}</div>
                        </div>
                      ) : (
                        <div style={{ lineHeight: 1.2 }}>
                          <span style={{ fontWeight: 600 }}>{COMPACT_WEEKDAYS[d.getDay()]} </span>
                          <span style={{ fontSize: 11 }}>{format(d, 'M/d')}</span>
                        </div>
                      )}
                    </td>

                    {RESOURCE_TECHNICIANS.map((tech, ti) => {
                      const isLast       = ti === RESOURCE_TECHNICIANS.length - 1;
                      const techEvs      = techEventMap[tech]?.[ds] || [];
                      const layout       = techLayouts[tech] || [];
                      const activeOnDay  = layout.filter(l => l.dates.includes(ds));
                      const startingHere = activeOnDay.filter(l => l.dates[0] === ds);
                      const isDropTarget = dragOver?.tech === tech && dragOver?.ds === ds;
                      const tc           = CONFIG.TECH_COLORS?.[tech];
                      const isUnassigned = tech === CONFIG.UNASSIGNED_TECHNICIAN;
                      const cellBackground = isDropTarget
                        ? 'rgba(58,123,213,0.15)'
                        : isToday ? 'var(--cal-today-bg)'
                          : isUnassigned
                            ? (isPast ? 'var(--cal-unassigned-column-past-bg)' : 'var(--cal-unassigned-column-bg)')
                            : isPast ? 'var(--cal-past-row-bg)' : 'transparent';

                      return (
                        <td key={tech}
                          onMouseEnter={() => handleCellMouseEnter(tech, ds)}
                          onMouseUp={() => handleCellMouseUp(tech, ds)}
                          onClick={() => {
                            if (!activeOnDay.length && !techEvs.length) handleCellClick(tech, d);
                          }}
                          style={{
                            position: 'relative', height: rowH,
                            borderBottom: isToday ? '1px solid var(--cal-today-border)' : '0.5px solid var(--cal-row-alt)',
                            borderRight: !isLast ? '0.5px solid var(--cal-row-alt)' : 'none',
                            borderLeft: isUnassigned ? '1px solid var(--tech-unassigned-border)' : undefined,
                            borderTop: isToday ? '3px solid var(--cal-today-border)'
                              : isMon ? '1px solid var(--cal-border-week)' : undefined,
                            boxShadow: !isToday && isSep ? 'inset 0 1px 0 var(--cal-menu-text)' : undefined,
                            cursor: editorToken && !activeOnDay.length && !techEvs.length ? 'pointer' : 'default',
                            padding: 0, verticalAlign: 'top',
                            background: cellBackground,
                            // Keep a multi-day block above later table rows so
                            // its remaining days cannot be painted over.
                            zIndex: startingHere.length ? 2 : 0,
                            outline: isDropTarget ? '1.5px dashed var(--cal-accent)' : 'none',
                            outlineOffset: -2,
                          }}>

                          {/* PTO / Holiday */}
                          {techEvs.length > 0 && (
                            <div style={{ position: 'absolute', inset: '3px 2px',
                              display: 'flex', flexDirection: 'column', gap: 2 }}>
                              {techEvs.map(te => (
                                <div key={te.id}
                                  onMouseDown={e => handleTechEventMouseDown(e, te, tech, ds)}
                                  onClick={e => { e.stopPropagation(); setModal({ type: 'tech', event: te }); }}
                                  onMouseEnter={e => {
                                    if (dragRef.current) return;
                                    setHoverCard({ type: 'tech', data: te, x: e.clientX, y: e.clientY });
                                  }}
                                  onMouseMove={e => {
                                    if (dragRef.current) return;
                                    setHoverCard(prev => prev ? { ...prev, x: e.clientX, y: e.clientY } : null);
                                  }}
                                  onMouseLeave={() => setHoverCard(null)}
                                  style={{
                                    flex: 1, borderRadius: 4, cursor: 'pointer',
                                    background: getTechEventColor(te).bg,
                                    border: `0.5px solid ${getTechEventColor(te).border}`,
                                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                                    fontSize: 12, color: getTechEventColor(te).fg,
                                     fontWeight: 600, letterSpacing: '0.04em',
                                     whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'clip',
                                     minWidth: 0,
                                    zIndex: 4,
                                    opacity: isPast ? 0.45 : 0.80,
                                    filter: isPast ? 'saturate(0.35)' : 'none',
                                  }}>
                                  {techEventLabel(te.event_type)}
                                </div>
                                
                              ))}
                            </div>
                          )}

                          {/* Job event blocks */}
                          {!techEvs.length && startingHere.map(l => {
                            const color       = getEventColor(l.event);
                            const totalH      = l.dates.reduce((sum, sds) => sum + getRowHeight(sds), 0) - 6;
                            const blockTop    = 3;
                            const blockH      = totalH;
                            const laneStyle   = horizontalLaneStyle(l.lane, l.totalLanes);
                            const accentColor = l.event.isGhost ? 'var(--cal-text-muted)' : (tc ? tc.fg : color.fg);
                            const showNotes   = l.event.notes && blockH > 30;
                            const isLocked    = String(l.event.id) === String(lockedEventId);
                            const isGhost     = l.event.isGhost;
                            const isPastEvent = String(l.event.end_date || '') < today;
                            const titleFontSize = eventTitleFontSize(blockH, l.event.title);
                             const showFooterLabels = l.dates.length > 1;
                             const eventTypeLabel = CONFIG.EVENT_TYPE_LABELS[l.event.event_type]
                               || l.event.event_type || 'Event';
                              const footerStatusLabel = displayStatus(isGhost ? 'tentative' : l.event.status);
                             const showFooter = Boolean(showNotes
                               || (showFooterLabels && (eventTypeLabel || footerStatusLabel)));
                             const footerSpace = showFooter ? 22 : 4;
                            const flexPerson = tech === CONFIG.FLEX_TECHNICIAN
                              ? assignments.find(a => String(a.event_id) === String(l.event.id)
                                && a.tech_name === CONFIG.FLEX_TECHNICIAN)?.person_name
                              : null;

                            return (
                              
                              <div key={`${l.event.id}-${l.dates[0]}`}
                              
                                onMouseDown={e => handleEventMouseDown(e, l.event, tech, ds)}
                                onMouseEnter={e => {
                                  if (dragRef.current) return;
                                  setHoverCard({ type: 'job', data: l.event, x: e.clientX, y: e.clientY });
                                  onEventHover?.(l.event);
                                }}
                                onMouseMove={e => {
                                  if (dragRef.current) return;
                                  setHoverCard(prev => prev ? { ...prev, x: e.clientX, y: e.clientY } : null);
                                }}
                                onMouseLeave={() => {
                                  setHoverCard(null);
                                  onEventHoverEnd?.();
                                }}
                                
                                onClick={e => {
                                  e.stopPropagation();
                                  if (isGhost && editorToken) {
                                    // Ghost click → open modal to confirm/edit
                                    openJobModal(l.event);
                                  } else {
                                    onEventClick?.(l.event);
                                  }
                                }}
                                
                                
                               //title={`${l.event.title}${l.event.isGhost ? ' (tentative)' : ''}${l.event.ticket_id ? ' #' + l.event.ticket_id : ''}${l.event.notes ? '\n' + l.event.notes : ''}`}
                                style={{
                                  position: 'absolute',
                                  top: blockTop,
                                  ...laneStyle,
                                  height: blockH,
                                  boxSizing: 'border-box',
                                  borderRadius: 4,
                                  background: color.bg,
                                  border: isGhost
                                    ? '1px dashed var(--cal-text-faint)'
                                    : `0.5px solid ${color.border}`,
                                  borderLeft: isGhost
                                    ? '3px dashed var(--cal-text-muted)'
                                    : `3px solid ${accentColor}`,
                                  outline: isLocked ? `2px solid ${accentColor}` : 'none',
                                  outlineOffset: 1,
                                  opacity: isPastEvent ? (isGhost ? 0.32 : 0.52) : isGhost ? 0.5 : 0.80,
                                  filter: isPastEvent ? 'saturate(0.35)' : 'none',
                                  display: 'flex', flexDirection: 'column', justifyContent: 'center',
                                  paddingLeft: 3, paddingRight: 3,
                                  overflow: 'hidden',
                                  cursor: editorToken ? (isGhost ? 'pointer' : 'grab') : 'pointer',
                                  userSelect: 'none', zIndex: 3,
                                  minWidth: 0,
                                }}>
                                {/* Info icon — top right of block */}
                                  <div
                                    onMouseDown={e => {
                                      e.stopPropagation();
                                    }}
                                    onClick={e => {
                                      e.stopPropagation();
                                      onEventClick?.(l.event);
                                    }}
                                    title="Pin / Unpin job info"
                                    style={{
                                      position: 'absolute',
                                      top: 2, right: 2,
                                      width: 18, height: 18,
                                      borderRadius: 3,
                                      background: 'rgba(0,0,0,0.3)',
                                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                                      cursor: 'pointer', zIndex: 4, flexShrink: 0,
                                      fontSize: 15, color: color.fg, opacity: 0.7,
                                      fontWeight: 700,
                                    }}
                                    onMouseEnter={e => e.currentTarget.style.opacity = '1'}
                                    onMouseLeave={e => e.currentTarget.style.opacity = '0.7'}
                                  >
                                    ℹ
                                  </div>

                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center',
                                  overflow: 'hidden', minWidth: 0, minHeight: 0, flex: 1,
                                  padding: blockH >= 56
                                    ? `16px 2px ${footerSpace}px`
                                    : '2px 18px 2px 2px' }}>
                                  <span style={{ overflow: 'hidden', minWidth: 0,
                                    display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 4,
                                    textAlign: 'center', lineHeight: 1.15,
                                    fontSize: titleFontSize, color: color.fg, fontWeight: 600 }}>
                                    {l.event.title}
                                  </span>
                                  {flexPerson && blockH >= 45 && (
                                    <span style={{ fontSize: 11, color: color.fg, opacity: 0.75,
                                      whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                      {flexPerson}
                                    </span>
                                  )}
                                  {l.event.ticket_id && l.event.start_date !== l.event.end_date && (
                                    <span style={{ position: 'absolute',
                                      top: 0, left: 0, marginLeft: 4, opacity: 0.55, fontSize: 15,
                                      flexShrink: 0, whiteSpace: 'nowrap', color: color.fg }}>
                                      #{l.event.ticket_id}
                                    </span>
                                  )}
                                </div>

                                {showFooter && (
                                  <div style={{
                                    position: 'absolute', left: 4, right: 4, bottom: 3,
                                    display: 'flex', alignItems: 'flex-end', gap: 6,
                                     minWidth: 0, color: color.fg, fontSize: 13, opacity: 0.85,
                                     fontWeight: 700,
                                  }}>
                                     {showFooterLabels && (
                                       <>
                                         <span title={eventTypeLabel} style={{ minWidth: 0, overflow: 'hidden',
                                           textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                           {eventTypeLabel}
                                         </span>
                                         {footerStatusLabel && (
                                           <span title={footerStatusLabel} style={{ minWidth: 0, overflow: 'hidden',
                                             textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                             · {footerStatusLabel}
                                           </span>
                                         )}
                                       </>
                                     )}
                                     {showNotes && (
                                       <span title="This event has notes. Click or hover to read them."
                                         aria-label="Event has notes" style={{ marginLeft: 'auto', flexShrink: 0,
                                           fontSize: 15, lineHeight: 1 }}>
                                         <i className="ti ti-notes" aria-hidden="true" />
                                       </span>
                                     )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                          
                        </td>
                      );
                    })}
                    
                  </tr>
              );
              
            })}
          </tbody>
        </table>
      </div>

      {!editorToken && (
        <div style={{ marginTop: 8, fontSize: 12, color: 'var(--cal-text-muted)', textAlign: 'center', flexShrink: 0 }}>
          View only — click Editor login to make changes
        </div>
      )}
    </div>
  );
}
