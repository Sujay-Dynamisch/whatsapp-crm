# Swapnil Gautam CRM: Logic Checklist

Use this to check that each rule works. Tick ✅ or ❌ in the last column.
The full flowcharts are in `docs/swapnil-automation.md`.
All times are IST.

---

## 1. New lead from the website

| # | Rule | How to check | Expected | ✓ |
|---|---|---|---|---|
| 1.1 | Website registrations are imported every minute | Register a test lead on swapnilgautam.com | The contact appears in CRM within ~1–2 min, tagged `website_registration` and with City filled | |
| 1.2 | A bad phone number is skipped | Register with an invalid phone | No contact is created; it appears in the daily health summary as a skipped registration | |
| 1.3 | The same number is never duplicated | Register again with the same number | No new contact; the existing one is reused | |
| 1.4 | A caller is assigned in turn (round-robin) | Register 3 test leads | Each goes to the next active, lead-eligible caller | |
| 1.5 | Re-registering within 15 days does nothing | Register the same number again within 15 days | Same caller, journey not restarted, no new messages | |
| 1.6 | Re-registering after 15+ days restarts the lead | Register a number last seen 15+ days ago | Journey starts fresh (old paid / lost / closed tags cleared); the same caller is kept if still active | |
| 1.7 | A new lead creates a "New registration" callback card | Callbacks page | Normal-priority card for the assigned caller | |

## 2. Webinar booking

| # | Rule | How to check | Expected | ✓ |
|---|---|---|---|---|
| 2.1 | Mon–Sat: registered before 2 PM → today's 8 PM session | Register at 1 PM on a weekday | Confirmation says today, 8:00 PM | |
| 2.2 | Mon–Sat: registered after 2 PM → next session | Register at 3 PM | Confirmation says the next day's session | |
| 2.3 | Sunday: registered before 12 PM → today's 3 PM session | Register Sunday 11 AM | Today, 3:00 PM | |
| 2.4 | Sunday: registered after 12 PM → Monday 8 PM | Register Sunday 1 PM | Monday, 8:00 PM | |
| 2.5 | Sessions come from the **Webinars** page; cancelled sessions are skipped | Cancel a session, then register | Booked into the next scheduled session | |
| 2.6 | No session scheduled → the lead waits silently | Have no upcoming sessions, then register | No message; the lead is "queued"; admins get an alert at 1 PM / 2 PM and every 3h | |
| 2.7 | Cancel or re-time a session with booked leads | Webinars → edit a session | Booked leads get "session changed" with the new date and time | |
| 2.8 | Changing only the link sends no message | Edit only the Zoom link | No message; reminders use the new link | |
| 2.9 | Gap alert: no session from tomorrow onward | Remove all future sessions | Header warning, plus an admin alert at 1 PM and 2 PM | |

## 3. Messages a lead receives (no reply)

| # | Rule | Expected timing | Template (type) | ✓ |
|---|---|---|---|---|
| 3.1 | Registration confirmation | Right after registering | `sg_registration_confirmed` (Utility) | |
| 3.2 | 1-hour reminder | 7 PM (Sunday: 2 PM) | `sg_webinar_session_reminder` (Utility) | |
| 3.3 | Next-morning check-in with 4 buttons | 7 AM the next day | `sg_webinar_followup` (Utility) | |
| 3.4 | Stage A: check-in again to a silent lead | Next 11 AM ≥72h after the first check-in | `sg_webinar_followup` (Utility) — no marketing | |
| 3.5 | Lead closed as lost | The next day (11 AM) | `closed_lost` tag; no more messages | |

There is no 2 PM reminder (removed on purpose) and no automatic re-invite.

## 4. Lead replies — buttons and menu

| # | Lead taps or types | Expected | ✓ |
|---|---|---|---|
| 4.1 | "I attended" / 1 | Free message with the buttons Ready to Join · See testimonials · Request a callback | |
| 4.2 | "I missed it" / 2 / "next session" | Rebooked into the next session ("session rebooked" message), then the reminders | |
| 4.3 | "I have a question" / 3 | FAQ list 1–6 | |
| 4.4 | "Please call me" / 4 | "My team will call you shortly"; a **Priority** callback card for their caller | |
| 4.5 | "Ready to Join" | Payment link in chat; tag `payment_link_sent` | |
| 4.6 | "See testimonials" | 3 short testimonial videos with the member's name, then (about 1 min later, so the videos arrive first) "Want to see more?" with Yes, show more · Ready to Join · Talk to my team | |
| 4.6a | "Yes, show more" / "Show next video" | One new video each tap, smallest first, Pawan part 1 before part 2, never a repeat; "That's all our stories" at the end | |
| 4.6b | Type "testimonials" after the journey ended | The same first 3 videos, then "Want to see more?"; "Yes, show more" sends 1 new video at a time; no Instagram text | |
| 4.7 | "Not proceeding" | Closing message; tag `manually_closed`; journey stops | |
| 4.8 | Anything else | Asked to choose 1–4 | |
| 4.9 | Taps a button up to 3 days late | Still handled | |
| 4.10 | STOP / unsubscribe | No more messages, ever | |

## 5. Payment link and nudges

| # | Rule | Expected | ✓ |
|---|---|---|---|
| 5.1 | Nudge 1 about 6h after the link | Only between 9 AM and 9 PM, and only if the chat window is still open | |
| 5.2 | Nudge 2 about 18h after the link | Same conditions | |
| 5.3 | Not paid within 24h | Moves to Stage D follow-ups | |
| 5.4 | The link goes out automatically only once | No duplicate links from automation; it is still sent when the lead asks | |
| 5.5 | Callback card → "Send payment link" | Free text if the lead wrote in the last 24h, otherwise the `sg_nurture_payment` template | |

## 6. Follow-up stages (11 AM; retries until 9 PM the same day)

| Stage | Who | Max | Gap | ✓ |
|---|---|---|---|---|
| A | Never replied | 1 (Utility check-in, not marketing) | day 3 | |
| B | Replied, never used the menu | 3 | every 3rd day | |
| C | Used the menu, no payment link | 3 | every 3rd day | |
| D | Got the link, didn't pay in 24h | 3 | every 3rd day | |

Meta-safety rules, checked before every marketing message:

| # | Rule | Expected | ✓ |
|---|---|---|---|
| 6.1 | At least 72h between follow-ups to one person (check-in, its re-send, registration status, payment pending) | A send due within 72h of the last one is moved to a later day (**it does not use up a follow-up**) | |
| 6.2 | The last 2 marketing messages were refused or unread for 24h | Stop and close as lost | |
| 6.3 | A refused message (131049) is never retried | Moves on to the next step | |
| 6.4 | A message that was retried and delivered counts as delivered | It is not counted as "ignored" | |
| 6.5 | The lead writes back | Follow-ups stop; the reply is handled by the menu | |
| 6.6 | A lost lead writes back later | Lost tag removed; team notified "lead returned"; menu sent | |

## 7. Leads who must never be messaged

| # | Case | Expected | ✓ |
|---|---|---|---|
| 7.1 | Number not on WhatsApp (131026) | Tagged `not_on_whatsapp` after the first failure; no more messages; listed under Callbacks → "Not on WhatsApp" | |
| 7.2 | Business auto-reply bot | Tagged `bot`; ignored; no more messages | |
| 7.3 | Paid / customer | All sales messages stop immediately | |
| 7.4 | Sent a payment screenshot | Journey stops; team alert "verify & record the payment" | |

## 8. Callbacks and callers

| # | Rule | Expected | ✓ |
|---|---|---|---|
| 8.1 | Lead taps "call me" or types e.g. "please call me tomorrow 5 pm" | Priority card for their caller, with the time if one was given; the caller is notified | |
| 8.2 | AI not sure if it's a call request | Normal card marked for review | |
| 8.3 | Reminders to the caller (9 AM–9 PM) | Priority: first after 5 min, then every 30 min, max 6, then admins are told | |
| 8.4 | Customer chose a time | Caller notified 10 min before that time | |
| 8.5 | Caller marks "Spoke to them" or adds a note | Priority returns to normal | |
| 8.6 | Lead asks **again** (typed, or taps "Call me" again) | Card moves to the top, back to waiting, reminders restart, caller notified (inactive caller → next caller) | |
| 8.7 | Caller marks "No answer" | Nothing is sent automatically; the caller chooses "Send message" or "Back to nurture" | |
| 8.8 | "Send message" | Lead gets `sg_callback_missed` (Call me again · Not now) | |
| 8.9 | "Back to nurture" | Card done; lead gets the **1h reminder / check-in if their webinar is still ahead**, otherwise follow-ups | |
| 8.10 | "No answer" untouched for 48h | Admins notified **once** | |
| 8.11 | Reassign caller from the contact profile | New caller shown; change recorded in history | |
| 8.12 | Callbacks page updates live | Updates within ~5s, without hundreds of reloads | |

## 9. Payments page

| # | Rule | Expected | ✓ |
|---|---|---|---|
| 9.1 | Full payment recorded | Paid tab, "Paid"; tags `paid` + `customer`; conversion credited to the caller | |
| 9.2 | Part / advance payment | Paid tab with an amber **"Part paid"** badge and the amount received | |
| 9.3 | Balance completed | Changes to "Paid" | |
| 9.4 | Paid lead had a `closed_lost` tag | `closed_lost` removed automatically | |
| 9.5 | Admin → Remove card | Confirm, then the card disappears; the payments can be restored from Trash; contact, chats and conversion stay | |
| 9.6 | Non-admin | No remove button | |

## 10. Inbox

| # | Rule | Expected | ✓ |
|---|---|---|---|
| 10.1 | Lead wrote within 24h | Free text allowed | |
| 10.2 | Lead wrote more than 24h ago, or never wrote | Text box locked; only **Send template** works (the API also refuses free text) | |
| 10.3 | Assigned caller shown in the contact sidebar | Can be changed by admins | |

## 11. Failed messages and retries

| # | Rule | Expected | ✓ |
|---|---|---|---|
| 11.1 | Temporary Meta errors (131000, 131016, 130429, 131056) | Retried after 4h and 8h, never after the step's deadline (session start / 9 PM / 24h) | |
| 11.2 | 131049 (marketing limit) | Not retried | |
| 11.3 | Lead writes in after a failed template | Same content sent as free text (fallback) | |
| 11.4 | Daily health summary | After 9 AM: yesterday's failed / fixed / still open counts | |

## 12. Background jobs (Google Cloud)

| Job | Every | Does | ✓ |
|---|---|---|---|
| journeyTick | 1 min | Lead sync → webinar moves → gap alerts → journey messages and retries → callback reminders and alerts → daily summary → heartbeat | |
| windowKeepalive | 5 min | Switched off ("just checking in" disabled) | |
| reconcileBroadcasts | 5 min | Broadcast housekeeping (broadcasts are off for this account) | |

If journeyTick stops, a "heartbeat older than 10 min" warning appears in the app.

---

### Open data question
- **Tulips Kids (sneha kamble):** the plan and conversion say ₹13,600 paid in full, but the ledger has ₹7,000. Which amount is correct?
