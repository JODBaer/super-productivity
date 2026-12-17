import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, Subject } from 'rxjs';
import { Action } from '@ngrx/store';
import { LOCAL_ACTIONS } from '../../../util/local-actions.token';
import { UpcomingCalendarEventsEffects } from './upcoming-calendar-events.effects';
import { CalendarIntegrationService } from '../calendar-integration.service';
import { SnackService } from '../../../core/snack/snack.service';
import { LocaleDatePipe } from '../../../ui/pipes/locale-date.pipe';
import { setCurrentTask } from '../../tasks/store/task.actions';
import {
  ScheduleCalendarMapEntry,
  ScheduleFromCalendarEvent,
} from '../../schedule/schedule.model';
import { T } from '../../../t.const';
import { SnackParams } from '../../../core/snack/snack.model';

const minutes = (n: number): number => n * 60 * 1000;

describe('UpcomingCalendarEventsEffects', () => {
  let actions$: Subject<Action>;
  let calendarEvents$: BehaviorSubject<ScheduleCalendarMapEntry[]>;
  let snackService: jasmine.SpyObj<SnackService>;
  const NOW = new Date(2026, 11, 17, 14, 0).getTime();

  const ev = (id: string, start: number): ScheduleFromCalendarEvent => ({
    id,
    calProviderId: 'google-cal',
    title: `Event ${id}`,
    start,
    duration: minutes(30),
    issueProviderKey: 'plugin:google-calendar-provider',
  });

  const lastSnack = (): SnackParams =>
    snackService.open.calls.mostRecent().args[0] as SnackParams;

  beforeEach(() => {
    jasmine.clock().install();
    jasmine.clock().mockDate(new Date(NOW));
    actions$ = new Subject<Action>();
    calendarEvents$ = new BehaviorSubject<ScheduleCalendarMapEntry[]>([]);
    snackService = jasmine.createSpyObj('SnackService', ['open']);

    TestBed.configureTestingModule({
      providers: [
        UpcomingCalendarEventsEffects,
        { provide: LOCAL_ACTIONS, useValue: actions$ },
        { provide: CalendarIntegrationService, useValue: { calendarEvents$ } },
        { provide: SnackService, useValue: snackService },
        {
          provide: LocaleDatePipe,
          useValue: { transform: (v: number) => `t${(v - NOW) / 60000}` },
        },
      ],
    });
    TestBed.inject(
      UpcomingCalendarEventsEffects,
    ).showUpcomingEventsOnTrackingStart$.subscribe();
  });

  afterEach(() => {
    jasmine.clock().uninstall();
  });

  it('shows the next event when tracking starts and an event starts within the hour', () => {
    calendarEvents$.next([{ items: [ev('a', NOW + minutes(25))] }]);
    actions$.next(setCurrentTask({ id: 'task1' }));

    expect(snackService.open).toHaveBeenCalledTimes(1);
    expect(lastSnack().msg).toBe(T.F.CALENDARS.UPCOMING.TXT);
    expect(lastSnack().translateParams).toEqual({
      title: 'Event a',
      start: 't25',
      minutes: 25,
      nrOfOther: 0,
    });
  });

  it('names the soonest event and counts the others', () => {
    calendarEvents$.next([
      { items: [ev('late', NOW + minutes(50)), ev('soon', NOW + minutes(5))] },
    ]);
    actions$.next(setCurrentTask({ id: 'task1' }));

    expect(lastSnack().msg).toBe(T.F.CALENDARS.UPCOMING.TXT_MULTIPLE);
    expect(lastSnack().translateParams).toEqual(
      jasmine.objectContaining({ title: 'Event soon', nrOfOther: 1 }),
    );
  });

  it('stays quiet when nothing starts within the next hour', () => {
    calendarEvents$.next([
      { items: [ev('past', NOW - minutes(10)), ev('far', NOW + minutes(90))] },
    ]);
    actions$.next(setCurrentTask({ id: 'task1' }));

    expect(snackService.open).not.toHaveBeenCalled();
  });

  it('stays quiet when tracking stops', () => {
    calendarEvents$.next([{ items: [ev('a', NOW + minutes(25))] }]);
    actions$.next(setCurrentTask({ id: null }));

    expect(snackService.open).not.toHaveBeenCalled();
  });

  it('announces each event only once, also across pause and resume', () => {
    calendarEvents$.next([{ items: [ev('a', NOW + minutes(25))] }]);
    actions$.next(setCurrentTask({ id: 'task1' }));
    actions$.next(setCurrentTask({ id: null }));
    actions$.next(setCurrentTask({ id: 'task2' }));

    expect(snackService.open).toHaveBeenCalledTimes(1);
  });

  it('announces again when a new event comes within the hour', () => {
    calendarEvents$.next([{ items: [ev('a', NOW + minutes(25))] }]);
    actions$.next(setCurrentTask({ id: 'task1' }));

    calendarEvents$.next([
      { items: [ev('a', NOW + minutes(25)), ev('b', NOW + minutes(40))] },
    ]);
    actions$.next(setCurrentTask({ id: 'task2' }));

    expect(snackService.open).toHaveBeenCalledTimes(2);
  });
});
