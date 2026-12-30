# The Use Schedule against Exhibit C

Checked against Exhibit C (revised 23 December 2026) and the Developer Note of 18 December 2026. "e2e" is `tests/use-schedule-e2e.test.ts`; the other names are the files `tests/use-schedule-<name>.test.ts`. Code paths are in `src/lib` unless they say otherwise.

## The rules

| Rule | What it asks | Where it is | Test | Done |
|---|---|---|---|---|
| C.2 | A week runs from Friday 4:00 PM to the next Friday 10:00 AM, with housekeeping between | `use-schedule/dates.ts`, `use-schedule/time-zones.ts`, `use-schedule/calendar-file.ts` | dates, after | Yes |
| C.3 | Year 1 begins the first Friday after closing; later years the Friday nearest the anniversary of that day; sometimes 53 weeks | `use-schedule/dates.ts` | dates, e2e (year 3) | Yes |
| C.4 | Four set-aside weeks, a fifth in a 53-week year; the two off-season dates are entered before the first selection and never change | `use-schedule/dates.ts`, `use-schedule.sql` | dates, sql ("fixes the off-season dates"), e2e | Yes |
| C.4 | The off-season dates are published with the schedule | `src/components/PublishedSchedule.tsx` shows both dates above the weeks | after, sql ("Owners read the off-season dates") | Yes |
| C.5 | Eight holidays, one holiday week for each share; a Friday holiday belongs to the week that begins that day | `use-schedule/dates.ts`, `use-schedule/allocate.ts` | dates, allocate | Yes |
| C.6 | Year 1 in order of Priority Rank, a Hybrid Exit seller included; every later year the order moves on by one | `use-schedule.server.ts` (`yearOneOrder`), `use-schedule.sql` | server (6), allocate, e2e | Yes |
| C.7(a) | Year 1 window before closing and after the accepted offer; later windows of 21 days, about a month before the year | `use-schedule.server.ts` (`windowProblems`, `automaticWindow`), `use-schedule-run.server.ts` | server, run, e2e | Yes |
| C.7(b) | A list that can change until the window closes; a notice at the opening; a reminder three days before the end; each gets the highest free holiday | `use-schedule-run.server.ts`, `use-schedule/allocate.ts`, `src/components/UseScheduleSelection.tsx` | run, screen, allocate, e2e | Yes |
| C.7(c) | No list: the earliest holiday that is still free | `use-schedule/allocate.ts` | allocate, e2e (year 2) | Yes |
| C.8(a) | The 40 open weeks one at a time in the order of the year | `use-schedule/allocate.ts` | allocate (client's sample), e2e (eight years) | Yes |
| C.8(b) | Never two weeks in a row, the last week of the year before included; the nearest exchange repairs it | `use-schedule/allocate.ts` | allocate (1,000 random runs), e2e | Yes |
| C.8(c) | Everyone has a week in every season | `use-schedule/allocate.ts` | allocate, e2e | Yes |
| C.9 | Published with every week and its Owner, behind the log-in, within three days, and before closing in year 1 | `use-schedule-admin.server.ts`, `use-schedule-owner.server.ts`; a person publishes, and the Administrator is reminded and told when it is late | admin, after, run, e2e | Yes |
| C.9 | The Local Property Manager is told of each scheduled use | `use-schedule-manager.server.ts`, by email | after | Yes |
| C.10(a) | Fixed for the year | `use-schedule.sql` (a published week can't be edited, not even in the database editor) | sql | Yes |
| C.10(b) | Owners exchange weeks; the Administrator records it and the schedule changes | `use-schedule-exchange.server.ts`, `use-schedule-exchanges.sql` | exchange, e2e | Yes |
| C.10(c) | A new Owner takes over the rank, the place and the remaining weeks | `use-schedule-exchange.server.ts` (`finishTransfer`), called when a resale completes | exchange, e2e | Yes |
| C.10(d) | Two shares: two places, two holidays, ten open weeks, and C.8(b) over all of them | `use-schedule/allocate.ts` | allocate, server (6), e2e (Hybrid Exit) | Yes |
| C.11 | The example: 31 March 2027 | All of the above | e2e | Yes |

## The Developer Note

| Point | Where it is | Test | Done |
|---|---|---|---|
| 1. Owners choose a holiday, not weeks | `src/components/UseScheduleSelection.tsx`; nothing is left that picks a week | screen, `use-calendar.test.ts` | Yes |
| 2. Lists in a 21-day window, notice and reminder | `use-schedule-run.server.ts` | run, e2e | Yes |
| 3. The default without a list | `use-schedule/allocate.ts` | allocate, e2e | Yes |
| 4. The order, a transfer, two shares | `use-schedule.server.ts`, `use-schedule-exchange.server.ts` | server, exchange, e2e | Yes |
| 5. The use year, 53 weeks, a Friday holiday | `use-schedule/dates.ts` | dates, e2e | Yes |
| 6. Set-aside weeks and the credit | `use-schedule/dates.ts`, `use-schedule-credits.sql` | dates, after | Yes |
| 7. The other five weeks; an unsolvable year goes to the Administrator | `use-schedule/allocate.ts`, `use-schedule-admin.server.ts` | allocate, run, admin | Yes |
| 8. Publishing, the property manager, exchanges | `use-schedule-admin.server.ts`, `use-schedule-manager.server.ts`, `use-schedule-exchange.server.ts` | admin, after, exchange | Yes |

Mark's questions: points 2, 3 and 7 run by themselves when the window closes, and the result waits for the Administrator (b). The off-season dates are entered per home on the admin page "Use Schedule" (c).

## Decisions taken earlier

| Decision | In the code |
|---|---|
| 2. An Owner with two shares gets no back-to-back holidays while another choice is free | Yes: allocate ("doesn't get Christmas and New Year's"), e2e |
| 3. The property manager has no login; name and email per home | Yes: admin settings, `use-schedule-manager.server.ts` |
| 5. A holiday that falls twice counts once; one that misses the year takes the week at that end | Yes: dates |
| 6. A week belongs to the season of its first Friday | Yes: `seasonOf` in `use-schedule/allocate.ts` |
| 7. Later years are measured from the first day of year 1, so years 3, 4 and 5 differ from the sample page | Yes: dates, e2e (eight years) |
| 11. Priority Rank starts with interest in a specific home | Yes: `property-priority-rank.sql`, read by `yearOneOrder` |
| 13. A seller who keeps a share is ranked by the signature on the Listing Agreement | Yes: the same rank table; server (6) |

## What is not covered

- An Unadmitted Holder (Operating Agreement 6.c.2): the platform has no such status, so no week is shown as "not allocated".
- A home that closed before the Use Schedule existed can't start it: the first lists belong before closing.
