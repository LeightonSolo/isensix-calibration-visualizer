import { useMemo, useState } from 'react';
import { eachDayOfInterval, endOfMonth, format, startOfMonth } from 'date-fns';
import { CONFIG, displayStatus } from '../config';
import { assignmentLabel, withAutomaticUnassigned } from '../utils/calendarAssignments';
import { techEventLabel } from '../utils/techEventLabels';

export default function MobileAgenda({ viewDate, events, assignments, techEvents, onSelect }) {
  const [technician, setTechnician] = useState('');
  const days = useMemo(() => eachDayOfInterval({ start: startOfMonth(viewDate), end: endOfMonth(viewDate) }).map(day => format(day, 'yyyy-MM-dd')), [viewDate]);
  const rows = useMemo(() => {
    const grouped = new Map();
    const eventById = new Map(events.map(event => [String(event.id), event]));
    const matches = name => !technician || name === technician || (technician === 'Flex' && name === 'Matt');
    for (const assignment of withAutomaticUnassigned(events, assignments, days)) {
      if (!days.includes(assignment.date) || !matches(assignment.tech_name)) continue;
      const event = eventById.get(String(assignment.event_id));
      if (!event) continue;
      const key = `${assignment.date}|${event.id}`;
      if (!grouped.has(key)) grouped.set(key, { date: assignment.date, event, technicians: [] });
      const label = assignmentLabel(assignment);
      if (label && !grouped.get(key).technicians.includes(label)) grouped.get(key).technicians.push(label);
    }
    const result = [...grouped.values()];
    for (const event of techEvents) if (days.includes(event.date) && matches(event.tech_name)) result.push({ date: event.date, techEvent: event });
    return result.sort((a, b) => a.date.localeCompare(b.date));
  }, [events, assignments, techEvents, days, technician]);
  let previousDate = '';
  return <div className="mobile-agenda">
    <label className="agenda-filter">Technician <select value={technician} onChange={e => setTechnician(e.target.value)}><option value="">Everyone</option>{CONFIG.CALENDAR_COLUMN_ORDER.map(name => <option key={name} value={name}>{name}</option>)}</select></label>
    {!rows.length && <p>No scheduled items for this month.</p>}
    {rows.map((row, index) => {
      const showDate = row.date !== previousDate;
      previousDate = row.date;
      const event = row.event;
      const colors = event ? (event.event_type === 'calibration' ? CONFIG.STATUS_COLORS[event.status] : CONFIG.TYPE_COLORS[event.event_type]) : CONFIG.TYPE_COLORS[row.techEvent.event_type];
      return <div key={`${row.date}-${event ? `job-${event.id}` : `tech-${row.techEvent.id || index}`}`}>
        {showDate && <h2>{format(new Date(`${row.date}T12:00:00`), 'EEEE, MMMM d')}</h2>}
        {event ? <button type="button" className="agenda-card" style={{ borderLeftColor: colors?.border }} onClick={() => onSelect(event)}><strong>{event.title}</strong><span>{row.technicians.join(', ')}</span><span>{CONFIG.EVENT_TYPE_LABELS[event.event_type] || event.event_type || 'Event'} · {event.isGhost ? 'Tentative' : displayStatus(event.status)}</span></button> : <div className="agenda-card" style={{ borderLeftColor: colors?.border }}><strong>{techEventLabel(row.techEvent.event_type)}</strong><span>{assignmentLabel(row.techEvent)}{row.techEvent.title ? ` · ${row.techEvent.title}` : ''}</span></div>}
      </div>;
    })}
  </div>;
}
