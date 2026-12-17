import {
  isAllDayCalendarEvent,
  ScheduleCalendarMapEntry,
  ScheduleFromCalendarEvent,
} from '../schedule/schedule.model';

export const UPCOMING_CALENDAR_EVENTS_WINDOW_MS = 60 * 60 * 1000;

/**
 * Timed calendar events starting between `now` and `now + windowMs`,
 * sorted by start time. All-day events are excluded: they are not
 * something the user has to stop working for.
 */
export const getUpcomingCalendarEvents = (
  calendarEventEntries: ScheduleCalendarMapEntry[],
  now: number,
  windowMs: number = UPCOMING_CALENDAR_EVENTS_WINDOW_MS,
): ScheduleFromCalendarEvent[] => {
  const windowEnd = now + windowMs;
  const events: ScheduleFromCalendarEvent[] = [];
  for (const entry of calendarEventEntries) {
    for (const calEv of entry.items) {
      if (
        !isAllDayCalendarEvent(calEv) &&
        calEv.start >= now &&
        calEv.start <= windowEnd
      ) {
        events.push(calEv);
      }
    }
  }
  return events.sort((a, b) => a.start - b.start);
};
