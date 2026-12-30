# How to test the Use Schedule

Use a test home that is **not closed yet**, with all eight shares taken and an accepted offer.

Nobody can hold more than two shares, and a seller keeps one or two. So a home with a seller who keeps two needs **six more shares taken**: six buyers with one share each, or three buyers with two each. An older test home where the seller keeps more than two still works, but a new one can't be made that way.

## 1. The database

Run these in the Supabase SQL editor, in this order. Skip the ones you have already run.

1. `property-priority-rank.sql`
2. `use-schedule.sql`
3. `use-schedule-cron.sql` (needs `cron-sweeps.sql` from earlier)
4. `use-schedule-credits.sql`
5. `use-schedule-exchanges.sql`

## 2. Settings (as admin)

1. Open **Admin → Properties**, choose the home, and open **Use Schedule**.
2. Enter the spring and fall off-season dates (Utah: `04-15` and `10-15`), the time zone, and the name and email of the Local Property Manager. Press **Save settings**.
3. You should see: "The next eight use years can all be scheduled with these dates."

## 3. The first window (as admin, then as buyer)

1. Under **Selection window of use year 1**, choose when it opens and closes. It has to close at least a day before closing. Press **Save the window**. If something is missing, the page says what.
2. Within 15 minutes every buyer gets "Rank your holidays" in the bell and by email.
3. Log in as a buyer, open the page of the home, put the holidays in order and press **Save**. You should see when it was saved.
4. With a two-person account, log in as the other person: the same list is there, and it can be changed.
5. Leave one buyer without a list, to see the default. That buyer gets a reminder before the window closes.
6. As admin you see who has sent a list, but not the lists.

## 4. The draft (as admin)

1. After the window has closed, wait up to 15 minutes. The admin gets "Ready for your review".
2. The page shows all weeks and five checks. Each share has six weeks, and nobody has two in a row.
3. Try an exchange of two open weeks: you see the result before you save it.
4. Press **Publish the schedule**.

## 5. The published schedule (as buyer or Owner)

1. The bell says the schedule is ready. The page shows **My weeks**, and **Show the full year** shows everyone.
2. Try **Print** and **Add my weeks to a calendar**.
3. The property manager gets an email with the dates, without names.

## 6. An exchange between Owners

1. As an Owner press **Ask for an exchange**, choose your week and the week of another Owner, and press **Ask**. Nothing changes yet.
2. Log in as the other Owner and press **Agree**.
3. As admin, under **Exchanges between Owners**, press **Record it**.
4. Both Owners now see the new weeks and get a message. The property manager gets an email.
5. For a gift, choose "Gift to …" in place of a week.
6. If the Owners agreed by phone or email, record it with the form below the list, and write how they confirmed it.

## 7. A sale

1. Complete a resale of one share, as usual, after its schedule is published.
2. The new Owner now has the weeks that have not begun, and the place in the order.
3. The seller keeps only a week that is running on that day.

## 8. The next year

The window of use year 2 opens by itself, about a month before that year begins. It can't be tried without waiting, but the automatic tests run it with a clock of their own.
