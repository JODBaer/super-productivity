import { getUpcomingCalendarEvents } from './get-upcoming-calendar-events';
import { ScheduleFromCalendarEvent } from '../schedule/schedule.model';

const NOW = new Date(2026, 11, 17, 14, 0).getTime();
const minutes = (n: number): number => n * 60 * 1000;

const ev = (
  id: string,
  start: number,
  overrides: Partial<ScheduleFromCalendarEvent> = {},
): ScheduleFromCalendarEvent => ({
  id,
  calProviderId: 'cal-1',
  title: id,
  start,
  duration: minutes(30),
  issueProviderKey: 'ICAL',
  ...overrides,
});

describe('getUpcomingCalendarEvents', () => {
  it('returns events starting within the next hour, sorted by start', () => {
    const result = getUpcomingCalendarEvents(
      [
        { items: [ev('later', NOW + minutes(50)), ev('soon', NOW + minutes(10))] },
        { items: [ev('other-cal', NOW + minutes(30))] },
      ],
      NOW,
    );
    expect(result.map((e) => e.id)).toEqual(['soon', 'other-cal', 'later']);
  });

  it('includes events starting exactly now and exactly at the end of the window', () => {
    const result = getUpcomingCalendarEvents(
      [{ items: [ev('now', NOW), ev('edge', NOW + minutes(60))] }],
      NOW,
    );
    expect(result.map((e) => e.id)).toEqual(['now', 'edge']);
  });

  it('excludes events that already started or start after the window', () => {
    const result = getUpcomingCalendarEvents(
      [{ items: [ev('running', NOW - minutes(5)), ev('far', NOW + minutes(61))] }],
      NOW,
    );
    expect(result).toEqual([]);
  });

  it('excludes all-day events', () => {
    const result = getUpcomingCalendarEvents(
      [
        {
          items: [
            ev('flagged', NOW + minutes(5), { isAllDay: true }),
            ev('long', NOW + minutes(5), { duration: 24 * 60 * 60 * 1000 }),
          ],
        },
      ],
      NOW,
    );
    expect(result).toEqual([]);
  });

  it('honors a custom window', () => {
    const result = getUpcomingCalendarEvents(
      [{ items: [ev('a', NOW + minutes(10)), ev('b', NOW + minutes(20))] }],
      NOW,
      minutes(15),
    );
    expect(result.map((e) => e.id)).toEqual(['a']);
  });
});
