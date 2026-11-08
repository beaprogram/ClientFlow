# Usability and accessibility review

## What was done (Phase 5)

1. **Automated accessibility audit.**
   - `apps/web/e2e/a11y.spec.ts` runs axe-core (WCAG 2.1 A/AA) on 9 screen states: login, login error, empty form, form with errors, form with uploads, client status, dashboard, review workspace with issues, and the request-information form.
   - It runs in the E2E suite on every change. Result: **0 violations**.
   - Axe was checked against planted violations (missing `alt`, unlabeled input) to confirm it really reports problems.
2. **Manual keyboard and screen-reader walkthrough** of every journey, focused on what automated rules can't detect: focus order, announcements and interaction patterns.
3. **Heuristic usability walkthrough** of the client and ops journeys against the proposal's goals ("understand what needs attention without searching across screens").
4. **Recorded demo walkthrough.** Scripting it surfaced a real bug (finding 10).

## Findings and fixes

| # | Finding | Severity | Fix |
|---|---|---|---|
| 1 | Review tabs used `role="tab"` without arrow-key navigation (ARIA tabs pattern) | Accessibility | Roving `tabindex`, ←/→/Home/End; E2E-tested |
| 2 | The upload control had two tab stops, one of them an invisible file input | Accessibility | File input removed from the tab order; the visible button gets a full accessible name ("Choose file for Identification document") |
| 3 | Route changes in the single-page app weren't announced, and the title never changed | Accessibility | Each page sets its own title and moves focus to `<main>` |
| 4 | Smooth scrolling ignored `prefers-reduced-motion` | Accessibility | Respected; the spinner already was |
| 5 | Review actions had no confirmation message | Usability | A polite live region announces "Field saved. Checks re-ran.", "Application approved…", and so on |
| 6 | The form only saved on a button press, so clients could lose typing | Usability | Debounced autosave (1 s) with a "Saving… / All changes saved" status; E2E-tested across a reload |
| 7 | Approve was a single click, irreversible, and sends data externally | Usability | Inline confirmation: "Approve and send to the CRM?" |
| 8 | The dashboard filter didn't show where work was waiting | Usability | The status filter shows counts ("Needs review (4)") |
| 9 | The request-information form couldn't be dismissed from the keyboard | Accessibility | Escape closes it |
| 10 | The client status page could stay on "Processing" forever if a poll landed between the worker's commits | Bug | Polling continues while the *application* is still processing, not only its documents |
| 11 | Demo documents all showed one person's name, so extraction looked wrong on screen | Demo credibility | Each demo client gets their own synthetic documents |

## Known gaps

- **No real participants yet.** The proposal calls for observing testers. The protocol is below, but none of these findings come from user sessions.
- **No screen-reader session on real assistive technology** (VoiceOver or NVDA). The fixes follow the ARIA Authoring Practices but haven't been heard end to end.
- **Mobile review workspace.** It stacks into one column, and the PDF viewer is small on phones. Reviewing is assumed to be a desktop task, but that assumption is untested.
- **Automated checks cover only part of WCAG.** Colour contrast, names, roles and labels are covered. Content clarity and cognitive load are not.

## Moderated tester protocol

Use this with 3–5 people per role. Most usability problems show up within the first five sessions.

**Setup.** Run `npm run dev` and `npm run demo:seed -- --reset`, then share one screen. Say: "We're testing the product, not you. Please think aloud."

### Client tasks (accounts: `noah@clientflow.test`, or a fresh client)

| Task | Success looks like | Watch for |
|---|---|---|
| C1. Finish your application and submit it | Submitted without help | Hesitation on document types; reading the error summary |
| C2. Leave and come back later. Is your work still there? | Notices it was autosaved | Trust in autosave; looking for a save button |
| C3. After submitting, what happens next? | Can explain that the team will review it | Whether "Processing" is understood |
| C4. (Lucas) The team asked for something. Respond. | Uploads a new ID and resubmits | Finding the request; which document to replace |

### Operations tasks (account: `ops@clientflow.test`)

| Task | Success looks like | Watch for |
|---|---|---|
| O1. Which applications need your attention, and why? | Names the 4 needing review and the CRM failure, without opening each one | Use of filters, counts, health panel |
| O2. Review Maya's application and decide what to do | Finds the address issue, checks the document, corrects or requests info | Use of "Show" and source quotes; trust in the extraction |
| O3. Jordan's ID couldn't be processed. Resolve it. | Retries, or enters fields and resolves with a note | Understanding the processing vs. review distinction |
| O4. Tomás's record didn't reach the CRM. Fix it. | Uses Retry delivery and is confident there's no duplicate | Fear of duplicates; reading the explanation |
| O5. What happened to Elena's application, step by step? | Narrates from the history | Readability of the timeline |

**Measure** task success (yes / with help / no), time on task, and errors. Afterwards, ask:
1. What was the most confusing moment?
2. What did you expect to happen that didn't?
3. How confident were you that the approved data was correct? (1–5)

**Record findings** in the table above with the participant ID. Fix what blocks a task first.
