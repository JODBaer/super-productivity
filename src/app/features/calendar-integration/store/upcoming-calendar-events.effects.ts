import { Injectable, inject } from '@angular/core';
import { createEffect, ofType } from '@ngrx/effects';
import { exhaustMap, filter, first, tap } from 'rxjs/operators';
import { LOCAL_ACTIONS } from '../../../util/local-actions.token';
import { setCurrentTask } from '../../tasks/store/task.actions';
import { CalendarIntegrationService } from '../calendar-integration.service';
import { SnackService } from '../../../core/snack/snack.service';
import { LocaleDatePipe } from '../../../ui/pipes/locale-date.pipe';
import { getUpcomingCalendarEvents } from '../get-upcoming-calendar-events';
import { ScheduleFromCalendarEvent } from '../../schedule/schedule.model';
import { T } from '../../../t.const';

const SNACK_DURATION = 8000;

const getAnnounceKey = (calEv: ScheduleFromCalendarEvent): string =>
  `${calEv.calProviderId}_${calEv.id}_${calEv.start}`;

/**
 * When the user starts tracking a task, tell them once which calendar events
 * (iCal and plugin calendars like Google Calendar) start within the next hour.
 *
 * Each event is announced only once per app session (keyed by start time, so a
 * moved event is announced again); pausing and resuming stays quiet.
 * Uses the already fetched/cached events, so it adds no request and works
 * offline with the last known calendar.
 */
@Injectable()
export class UpcomingCalendarEventsEffects {
  private _actions$ = inject(LOCAL_ACTIONS);
  private _calendarIntegrationService = inject(CalendarIntegrationService);
  private _snackService = inject(SnackService);
  private _datePipe = inject(LocaleDatePipe);
  private _announcedKeys = new Set<string>();

  showUpcomingEventsOnTrackingStart$ = createEffect(
    () =>
      this._actions$.pipe(
        ofType(setCurrentTask),
        filter(({ id }) => !!id),
        exhaustMap(() => this._calendarIntegrationService.calendarEvents$.pipe(first())),
        tap((entries) => {
          const now = Date.now();
          const upcoming = getUpcomingCalendarEvents(entries, now);
          if (
            !upcoming.some((calEv) => !this._announcedKeys.has(getAnnounceKey(calEv)))
          ) {
            return;
          }
          upcoming.forEach((calEv) => this._announcedKeys.add(getAnnounceKey(calEv)));

          const next = upcoming[0];
          const translateParams = {
            title: next.title,
            start: this._datePipe.transform(next.start, 'shortTime') as string,
            minutes: Math.max(0, Math.round((next.start - now) / 60000)),
            nrOfOther: upcoming.length - 1,
          };
          this._snackService.open({
            type: 'CUSTOM',
            ico: 'event',
            msg:
              upcoming.length > 1
                ? T.F.CALENDARS.UPCOMING.TXT_MULTIPLE
                : T.F.CALENDARS.UPCOMING.TXT,
            translateParams,
            config: { duration: SNACK_DURATION },
          });
        }),
      ),
    { dispatch: false },
  );
}
