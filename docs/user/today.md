# Today

Today puts your day in one place: what happened overnight, what needs you, where your free time is, and a plan you approve that starts agents at the right moments. It is off until you turn it on in **Settings › Features** or in setup.

Nothing sends by itself. A plan starts agents only after you approve it, a ticket from meeting notes is created only when you confirm it, a reply leaves only when you press Send in the Outbox, and the standup is only ever copied.

## The brief

Home's Overview opens on the brief, with a large greeting at the top. It has:

- a greeting for the time of day, with your name when you gave one in setup or in **Settings › General › Your name**
- a one-line headline: how many meetings, how much time you have to focus, how many things need you
- your meetings, each with the tickets, pull requests and spaces it is about
- the first seven items that need you
- what happened overnight, from the event log
- the item you picked at the end of yesterday

The brief is ready at **Brief ready at** (08:30 by default), or the first time you open Strukt that day. It is written from your data with no model.

## Setup cards

When Today needs something that isn't set up, Home shows a card with the one step to fix it:

- **Connect your calendar**, with **Use calendars on this Mac** or **Add a calendar address**
- **Your calendar isn't syncing**, with **Sync again** and **Open Settings › Today**
- **See who mentions you**, with **Turn on Mentions**

**Hide** puts a card away. Settings › Today lists the cards you hid, each with **Show again**. Which ones you hid stays on this Mac.

## What needs you

One item per ticket, pull request or space, whatever it came from. A space linked to a ticket, the pull request on its branch and its failing checks all show as one item. A review request on someone else's pull request is its own item.

Items that an agent is waiting on come first, then review requests by age, then failing checks on your pull requests, then the rest. **Snooze** hides an item for a while. **Dismiss** hides it until something new happens to it.

## The plan

Strukt fits the items that need you into your free blocks: your work hours minus your meetings, with a few minutes kept free before each meeting. Gaps shorter than **Shortest block planned** stay free, and a fifth of your free time is never planned.

Before a meeting of 30 minutes or more, the plan sets your next queued items to start, so agents work while you are in the meeting. After it, a block is kept to review what they made.

**Approve** sets the start times. At each time, the queue runs its usual checks: work slots, memory, requirements and whether the queue is paused. A start that has to wait says why, like **Waiting for memory**. Nothing is ever forced. **Change** moves an entry or changes its length.

When your calendar changes after you approved, the plan shows what would change and keeps your approved starts where they are until you approve again. At midnight the plan ends, and any start that didn't happen goes back to waiting its turn.

## Calendars

Today reads two kinds of calendar:

- **A calendar address.** The secret address in iCal format that Google Calendar, iCloud and Outlook give you. Strukt keeps it in your Keychain, never in a file, a log or the repo. In the command line, `strukt calendar add --ask-address` asks for it without showing it.
- **Calendars on this Mac.** Every account in the Calendar app, after macOS asks you once. Pick which calendars to use.

Calendars sync every 10 minutes, every 30 in low-bandwidth mode, and not at all offline, when the brief says how old your calendar is. Events are kept from yesterday to a week ahead, on this Mac only. Strukt never keeps attendee addresses, only how many people are invited.

A calendar address is read with limits: up to 5 MB, 15 seconds, and redirects only to the same host. A repeating event is read up to 1,000 times in the week. When an event uses a rule Strukt doesn't read, only its first time shows, and Settings says so.

## Meetings

Open a meeting from Today to prepare for it:

- **Links**: the tickets, pull requests and spaces the meeting is about, found in its title, description and location, and the ones you added with **Link to…**. A weekly meeting remembers the links you add.
- **What changed**: what happened on each link since the meeting last met.
- **Join** opens the meeting link. Only https links to meeting services are offered.

After the meeting, paste your notes. Strukt finds action items: checklist lines, lines that start with Action, TODO or Follow up, and lines like "Sam will …". Each becomes a ticket draft that quotes its line. **Create** makes the ticket in your tracker after you confirm it. Offline, it waits in the Outbox. Notes stay on this Mac and are deleted after **Keep meeting notes for**.

A meeting alert comes a few minutes before each meeting you accepted, once.

## Standup

The standup covers the time since your last work day: **Done**, **In progress**, **Blocked** and **Next**. Pick plain text, Markdown or chat bullets and **Copy** it. Nothing posts.

## Focus

**Focus** holds Strukt's notifications for a while and delivers them as one notification at the end. Approvals an agent is waiting on still come through, unless you turn **Let approvals through** off. **Shortcut to run** runs one of your Shortcuts when focus starts and ends, to turn a macOS Focus on and off.

## People

With **People** on, the Inbox gets a People section: mentions and direct messages from the services you connected (GitHub, Linear and the messaging MCP servers you map), kept 7 days on this Mac. A reply goes into the Outbox and leaves only when you press Send there. GitHub and Linear mentions are read only: answer them on GitHub or in Linear.

## End the day

From **Offer End the day at**, a card offers End the day. It lists your open spaces to keep running, pause or archive (archiving asks first), what waits in the Outbox, tomorrow's first item and tomorrow's standup. It works offline: nothing leaves the Mac.

## Write with AI

Off by default. On, a small model polishes the standup, proposes action items from notes and drafts replies. It sends that text, and only that text, to the model, within your AI budgets. A polished standup is kept only when every ticket and pull request in it was in the plain one.

## In the command line

```bash
strukt today show       # the day
strukt today approve    # approve the plan
strukt calendar add --name Work --ask-address
strukt meeting show --uid <id>
strukt standup draft --format markdown
strukt focus start --minutes 50
strukt day sheet
```

Every command is in the [command line reference](reference/cli.md).
