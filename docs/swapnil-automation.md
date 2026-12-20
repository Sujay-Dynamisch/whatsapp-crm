# Swapnil Gautam — Complete Automation Map

Account `ba23ef90-…d021`. Live journey: **"Webinar Funnel — Swapnil Gautam"** (`b335f2c0-…`, 112 steps, last edited 2026-12-07).
The graph source is `scripts/swapnil/journey-graph.ts`. Everything below runs inside the `journeyTick` Cloud Function (every minute) or the WhatsApp webhook.

Disabled features on this account: pipelines, broadcasts, automations, flows.

---

## 0. Big picture

```mermaid
flowchart LR
  WEB[Website registration] -->|every minute| SYNC[Lead sync]
  SYNC --> ASSIGN[Caller assigned<br/>round-robin / same caller]
  SYNC --> J[Journey: Webinar Funnel]
  J --> BOOK[Book webinar session]
  BOOK --> MSG[Confirm → 1h reminder → next-day check-in]
  MSG --> MENU{Lead's answer}
  MENU -->|Attended / Ready| PAY[Payment link + 1 "have you paid?" nudge]
  MENU -->|Missed| BOOK
  MENU -->|Question| FAQ[FAQ]
  MENU -->|Call me| CB[Callback queue → caller]
  MENU -->|Silent| NUR[Nurture stages A/B/C/D at 11 AM]
  PAY -->|Paid / part-paid| DONE[Journey stops · Customer · Payments ▸ Paid]
  PAY -->|No pay in 24h| NUR
  NUR -->|Ignored 2 in a row / loops done| LOST[closed_lost]
  LOST -->|Lead writes back| REV[Revived menu]
```

---

## 1. Entry — lead sync & caller assignment

```mermaid
flowchart TD
  A[journeyTick step 1: runLeadSync] --> B[Fetch website registrations<br/>last 60 min, max 250/tick]
  B --> C{Phone valid?<br/>+91 6-9xxxxxxxxx etc.}
  C -->|No| C1[lead_sync_issues: invalid_phone<br/>shown in daily health summary]
  C -->|Yes| D[findOrCreateContact by phone]
  D --> E[RPC accept_registration<br/>per-contact lock]
  E --> F{Same registration_id seen?}
  F -->|Yes| X[Skip: duplicate]
  F -->|No| G{Last engagement < 15 days ago?}
  G -->|Yes| X2[Skip: within_15_days<br/>no caller change, no restart]
  G -->|No| H{Previous caller active & lead-eligible?}
  H -->|Yes| H1[Keep same caller]
  H -->|No| H2[next_round_robin_caller<br/>active + lead_eligible, ordered]
  H1 --> I[New engagement · history row ·<br/>contacts.assigned_caller_id ·<br/>callback_requests 'New registration' normal]
  H2 --> I
  I --> J{New contact?}
  J -->|Yes| K[Tag website_registration · City field ·<br/>start journey contact_created]
  J -->|No, re-registered| L[restartJourneysOnReregistration]
  L --> L1{≥15 days since last run/conversion?}
  L1 -->|Yes| L2[Clear exit tags + paid/customer/closed_lost/<br/>payment_link_sent/callback_requested/unsubscribe]
  L1 -->|No| L3{Has unsubscribe / exit tag?}
  L3 -->|Yes| X3[No restart]
  L3 -->|No| L4
  L2 --> L4{Run currently active?}
  L4 -->|Yes| L5[Retry next tick]
  L4 -->|No| L6[Exit waiting run, enroll fresh<br/>reregistered = true]
```

Other ways into the journey:

| Entry node | When |
|---|---|
| `revived` | A `closed_lost` lead writes in with no live run. The `closed_lost` tag is removed, the team gets a "lead returned" notification, and the run resumes with its old vars. |
| `cb_missed` / `cb_after` | Caller clicks "Send message" / "Back to nurture" on a callback card. |
| `session_moved` | Admin cancels or re-times a webinar session that has booked leads. |
| `reply_checkin` (late tap) | A check-in button is tapped after the run moved on (up to 3 days after completion). |

---

## 2. Webinar booking

Live rules (`webinar_settings`):

| Day | Session | Cutoff to book the same day |
|---|---|---|
| Mon–Sat | 8:00 PM | before 2:00 PM (360 min) |
| Sunday | 3:00 PM | before 12:00 PM (180 min) |

- Reminder: 60 min before. Check-in: 7:00 AM the next day.
- Sessions come from **Webinars** (`webinar_sessions`, status scheduled, next 60 days).
- The built-in fallback is used only if there are no sessions at all.

```mermaid
flowchart TD
  S[schedule step] --> M{Admin moved session<br/>to an exact session?}
  M -->|Yes| M1[That session if ≥30 min ahead]
  M -->|No| R1[Scan sessions ascending]
  R1 --> R2{Booking time < start − cutoff?<br/>moved: start ≥ now+30m}
  R2 -->|First match| OK[Book it]
  R2 -->|None| R3{A session later today ≥30 min ahead?}
  R3 -->|Yes| OK
  R3 -->|No| Q[queued = yes]
  Q --> Q1[wait 15 min, silently retry schedule]
  Q1 --> S
  OK --> MV{moved?}
  MV -->|Yes| T6[sg_webinar_session_changed] --> CLR[clear moved] --> W3
  MV -->|No| RI{reschedule = yes?}
  RI -->|No| T1[sg_registration_confirmed<br/>+ tag webinar_registered] --> W3
  RI -->|Yes| T4[sg_webinar_session_rebooked] --> W3
  W3[wait until 1h before] --> T2[sg_webinar_session_reminder]
  T2 --> WC[wait until 7 AM next day] --> T3[sg_webinar_followup<br/>I attended · I missed it · I have a question · Please call me]
```

- The booking base time is the contact's creation time. It is "now" when rescheduling, queued or re-registered.
- **Cancel / re-time a session** (`PATCH /api/webinars/[id]`):
  - A `webinar_moves` job is created.
  - `runWebinarMoves` resumes every run booked on that session at `session_moved`, and the lead gets a "session changed" message.
  - A link-only edit just patches the stored link and sends no message.
- **Gap alerts**:
  - At 1 PM and 2 PM IST, admins are notified if no session is scheduled from tomorrow onward, or if any lead is queued.
  - While leads are queued, the alert repeats every 3 h.

---

## 3. After the check-in — menus & routing

```mermaid
flowchart TD
  RC[reply_checkin: wait 24h for a button] -->|Replied| MK[menu_replied = yes] --> CP{checkin_pick}
  RC -->|24h silence| SC{Replied since start?}
  SC -->|No| A[Stage A]
  SC -->|Yes| MR{Ever answered a menu?}
  MR -->|Yes| C[Stage C]
  MR -->|No| B[Stage B]

  CP -->|1 / attended| NS[next_steps buttons:<br/>Ready to Join · See testimonials · Request a callback]
  CP -->|2 / couldn't attend / missed / next session| RS[reschedule = yes → schedule → rebooked msg]
  CP -->|3 / question| FAQ
  CP -->|4 / call| CB[callback_on]
  CP -->|join| PL[pay_link]
  CP -->|testimon| TS[testimonials]
  CP -->|anything else| RT[ask 1–4 again]

  NS --> MENU{menu}
  MENU -->|1 / join| PL
  MENU -->|2 / testimon| TS
  MENU -->|3 / attend| RS
  MENU -->|4 / call| CB
  MENU -->|question| FAQ
  MENU -->|silence 24h| SC

  FAQ[faq: answers 1–5] -->|6 / call| CB
  FAQ -->|join| PL
  FAQ -->|not proceed| CL[tag manually_closed → closing msg → end]
  FAQ -->|silence| FB{payment_link_sent?}
  FB -->|Yes| D[Stage D]
  FB -->|No| C

  TS --> TT[Send testimonials + 'results may vary'] -->|~20h silence, 9 AM–9 PM, 24h window open| T5[Free reminder with buttons<br/>Ready to Join · Talk to my team]
  T5 -->|join| PL
  T5 -->|call / talk| CB
  T5 -->|48h silence| C
```

Free-text testimonial requests outside a journey wait are answered directly by the webhook, which sends the approved testimonial text before any AI auto-reply.

---

## 4. Payment link & nudges

```mermaid
flowchart TD
  PL[pay_link: send link razorpay.me/…] --> TG[tag payment_link_sent]
  TG --> PP[pay_plan: deadline = +24h<br/>nudge moved out of 9 PM–9 AM]
  PP --> N1{Nudge at +16h fits before deadline−30m<br/>and 24h window open?}
  N1 -->|Yes| S1["Have you paid? (buttons, no link)"]
  N1 -->|No| D
  S1 -->|Yes, I've paid| PA[ask screenshot + caller verifies] --> END[wait 48h → end]
  S1 -->|Send payment link| PL
  S1 -->|I have a question| FAQ[FAQ]
  S1 -->|no reply| W[wait to +24h] --> D[Stage D]
  PL -. any reply .-> PR{pay_reply}
  PR -->|not proceeding| CL[manually_closed]
  PR -->|complete payment / join| PL
  PR -->|testimon| TS[testimonials]
  PR -->|attend| RS[reschedule]
  PR -->|call| CB[callback]
  PR -->|other| FAQ
```

- The link is sent at most once per engagement for automatic steps (`claimPaymentLink`). Explicit "Ready to Join" taps always send it.
- A callback card can also send the link:
  - As free text if the 24 h window is open.
  - Otherwise as the `sg_nurture_payment` template.

---

## 5. Nurture stages (11 AM IST, retry until 9 PM same day)

| Stage | Who | Template | Max sends | Gap |
|---|---|---|---|---|
| **A** | Never replied | `sg_webinar_followup` (the check-in once more) | 1 | next 11 AM ≥24h after the first |
| **B** | Replied, never used menu | `sg_registration_status` (Couldn't attend · Request a callback · Stop messages) | 3 | next 11 AM, then +3 days |
| **C** | Used menu, no pay link | `sg_registration_status` | 3 | same as B |
| **D** | Got pay link, no payment in 24h | `sg_payment_pending` (Complete payment · Request a callback · Not proceeding) | 3 | same as B |

```mermaid
flowchart TD
  SL[stage slot: next 11 AM] --> EN{Last 2 marketing msgs failed<br/>or unread ≥24h since lead's last msg?}
  EN -->|Yes| LOST[tag closed_lost → end]
  EN -->|No| RE{Marketing template sent in last 47h?}
  RE -->|Yes| SL
  RE -->|No| SEND[Send stage template] --> WR{Reply?}
  WR -->|Yes| MENU[menu / d_reply routing]
  WR -->|No| LP{Loop count reached?}
  LP -->|No| SL
  LP -->|Yes| LOST
```

There is **no automatic re-invite** to a new webinar. A lead is rebooked only when they ask ("I missed it", "Couldn't attend", "next session") or when they re-register 15+ days later.

---

## 6. Callbacks & callers

```mermaid
flowchart TD
  subgraph Sources
    BT[Button tap matching 'call back' / 'call me'] --> TAG[tag callback_requested]
    JN[Journey callback_on] --> TAG
    AI[Inbound text → AI intent<br/>≥0.75 definite, ≥0.4 review] --> RPC[open_callback_from_intent]
    REG[New registration] --> ENG[callback 'New registration' normal]
  end
  TAG --> TRG[DB trigger open_callback_request<br/>priority HIGH, assigned caller]
  RPC --> TRG2[create / upgrade to HIGH<br/>re-ask: reopen as new + notify caller]
  TRG --> REM
  TRG2 --> REM
  ENG --> REM[Reminder policy 9 AM–9 PM IST<br/>HIGH: first 5 min, every 30 min, max 6 → escalate to admins<br/>normal: first 240 min]
  REM --> CALL{Caller marks}
  CALL -->|called / note| N[priority → normal]
  CALL -->|done| DN[remove callback_requested tag]
  CALL -->|no_answer| NA{auto-return ON?}
  NA -->|No - live setting| STAY[Stays in no_answer — manual only]
  NA -->|Yes| RET[after 2 no-answers / 48h → back to nurture]
  STAY --> MAN1[Send message → cb_missed:<br/>sg_callback_missed · Call me again · Not now]
  STAY --> MAN2[Back to nurture → cb_after, request done]
  SCH[scheduled_for set] --> SN[Notify caller 10 min before]
```

- **Callback in the journey**:
  - With the callbacks feature on: the lead gets the `callback_requested` tag and a "we'll call you" message.
  - With it off: the conversation is assigned to Swapnil.
  - Then `cb_after` routes: back to the 1 h reminder if it hasn't fired yet, otherwise to the check-in, otherwise to nurture (C, or D if a pay link was sent).
- **Reassignment** (`/api/callers/reassign`, contact profile "Assigned caller") is audited. Conversions are credited to `contacts.assigned_caller_id`.

---

## 7. Payments (incl. the new part-paid rule)

```mermaid
flowchart TD
  IMG[Lead sends image] --> VIS{Vision: successful payment receipt?}
  VIS -->|Yes| PS[tag payment_screenshot → journey exits<br/>notify team 'verify & record'] --> TEAM
  VIS -->|No| IGN[ignore]
  TEAM[Team records payment] --> LED{Ledger entry type}
  LED -->|Advance / part| INST[payment_installments row]
  LED -->|Full / one-click Paid| REC[payment_records + tag paid]
  INST --> CONV[trigger: conversions = sum, tag customer<br/>→ journey completes]
  INST --> BAL{Sum ≥ total price?}
  BAL -->|Yes| REC
  REC --> CONV2[conversion + customer tag → journey completes]
  INST --> PTAB[Payments ▸ Paid tab<br/>badge 'Part paid' while balance due]
  REC --> PTAB2[Payments ▸ Paid tab 'Paid']
  PTAB --> DEL[Admin: Remove card]
  PTAB2 --> DEL
  DEL --> DEL1[Installments → Trash, restorable ·<br/>delete payment_records / plan ·<br/>remove pending/paid/closed tags<br/>contact, chat, journey, conversion untouched]
```

New in this change:

- **Paid tab** now lists every lead with any recorded payment, part or full:
  - Part payers show an amber **Part paid** badge with the amount received.
  - "Mark not paid" is hidden for part payers. Fix their entries in the ledger instead.
- **Remove card** (admins only): takes the lead off the Payments page. Installments go to Trash and can be restored from there.

Journey exit tags: `paid`, `customer` → *completed*; `manually_closed`, `payment_screenshot` → *exited*.

---

## 8. Other stops

| Stop | Effect |
|---|---|
| STOP / unsubscribe text or tag | Run exits immediately and never restarts within 15 days |
| Meta 131026 (not on WhatsApp) on first send, never delivered | Tag `not_on_whatsapp`, runs exit |
| `bot` tag (auto-reply business) | Runs exit |
| Max nurture loops / 2 ignored marketing messages | `closed_lost` → completed (revivable) |

---

## 9. Background jobs

```mermaid
flowchart LR
  subgraph journeyTick [journeyTick — every 1 min]
    direction TB
    a1[1 Lead sync] --> a2[2 Webinar moves] --> a3[3 Gap alerts 1PM/2PM] --> a4[4 Journey engine<br/>100 runs, 8 parallel · template retries · schedules]
    a4 --> a5[5 Callbacks: 4h overdue non-managed · 48h no-answer · scheduled calls · policy reminders]
    a5 --> a6[6 Scheduled manual resends] --> a7[7 Daily health summary after 9 AM] --> a8[8 Heartbeat]
  end
  subgraph wk [windowKeepalive — every 5 min]
    k1[Keep-alive text before 24h window closes] --> k2[Window-closing alerts]
  end
  subgraph rb [reconcileBroadcasts — every 5 min]
    r1[Arm / requeue / resume broadcasts] --> r2[Retry 131049 recipients]
  end
```

**Failed template retries:**

- Retried error codes: 131056, 130429, 131016 and 131000. Code 131049 is **not** retried.
- Up to 3 attempts, spaced +4 h and +8 h, and never after the step's `retry_until`:
  - Webinar messages: until the session starts.
  - Nurture: until 9 PM.
  - Other steps: 24 h.
- If the lead writes in, the newest failed template is re-sent as plain text (fallback).

---

## 10. Issues found

> **Status (14 Dec 2026): issues 1–8 are fixed.** Migrations 111–113 cover issues 3, 4 and 7 and the data cleanup; the journey graph was rebuilt for issue 6. The fix for each issue is given after it.

### Confirmed in code

1. **Callback follow-up skips webinar reminders.**
   - `startFollowUp` → `carriedContext` drops the outputs of every step reachable from the start node.
   - `cb_after` can reach `schedule` (via menu → reschedule), so `nodes.schedule` is deleted.
   - `cb_after` then never routes back to the 1 h reminder or the check-in. Every manually returned lead goes straight to nurture, even when their webinar is still ahead.
   - **Fixed:** `carriedContext` now keeps a computed step's output when a step can read it before that step runs again.
2. **No-answer callbacks can sit forever.**
   - The live journey has `callback_auto_return: false`.
   - After the 6 policy reminders, a `no_answer` request gets no return to nurture and no 48 h admin alert.
   - It only moves if someone clicks "Send message" or "Back to nurture".
   - **Fixed:** admins are now notified once after 48 h. The 806 older requests were marked as already notified, to avoid a flood of alerts.
3. **Re-asking for a callback doesn't restart the reminders.**
   - `open_callback_from_intent` (migration 110) reopens the request, but does not reset `reminder_count`, `escalated_at` or `next_reminder_at`.
   - If the status was already `new`, no new reminders are scheduled.
   - It also notifies the stored caller without checking that they are still active.
   - **Fixed (migration 111):** reminders now start over, and an inactive caller is replaced through the round-robin.
4. **A stale `callback_requested` tag blocks repeat taps.** While a request is open (`no_answer` / `called`), tapping "Call me" again changes nothing, because the tag is already present. No upgrade to HIGH and no caller notification.
   - **Fixed:** a repeat tap now goes through `open_callback_from_intent`, the same path as "asked again".
5. **Marketing frequency checks ignore successful retries.**
   - `marketing_engaged` and `marketing_rested` only look at `kind = 'template'` rows.
   - A message that failed and was then retried successfully still counts as "ignored". This can push a lead to `closed_lost` too early.
   - The 48 h rest check misses retries, so two marketing templates can be sent within 48 h.
   - **Fixed:** the checks now count `retry` rows and skip the original rows that were retried.
6. **Skipped nurture sends use up loop slots.**
   - When the 48 h rest check skips a send, the loop counter has already advanced. A stage can end in `closed_lost` after fewer real sends.
   - Re-entering Stage C or D in the same run continues the old loop count.
   - **Fixed:** the checks now run before the loop counts a send, and a new step (`x_final`) closes the stage after its last send.
7. **Sunday cutoff mismatch.**
   - The live setting is 12 PM (180 min).
   - The code default (`DEFAULT_WEBINAR_RULES`, 300 min) and the graph's built-in fallback and comments say 10 AM.
   - This only matters if settings are cleared or no sessions exist.
   - **Fixed:** the default, the built-in fallback and the comments all say 12 PM now (migration 112).
8. **Comment drift in `journeys/messages.ts`.** The header says 131049 is retried, but the code excludes it.
   - **Fixed:** the comment now matches the code.

### Data issues (live)

- **Tulips Kids:** installments total ₹7,000, but the conversion says ₹13,600.
- **Mahesh (9422200211) and Mahesh Pankre (9673055887):** both have `closed_lost` alongside `paid`/`customer`.
  - **Fixed:** `closed_lost` was removed from all 4 paid contacts that had it. A trigger now removes it whenever a contact gets `paid` or `customer` (migration 113).
- **Paid-tab gaps:** Tulips Kids and nidhi malhotra (₹1,000) were missing from the Paid tab. They now appear as Part paid.
- **`faq_text` variable is still a placeholder:** "PASTE FAQ ANSWERS HERE". It is unused, because FAQ answers are hard-coded in the `faq_a1`–`faq_a5` steps.

### Operational

- **WABA health 141006** (payment method) blocks all business-initiated messages. Keep the Meta payment method valid. The 14 Dec 131000 failures came from this plus a Meta outage.
- **Free tier exhausted:** the Cloud Functions free tier is shared by 4 projects and ran out around 12 Dec. journeyTick was optimised to about 15 s per run.
