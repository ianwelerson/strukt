import type { Meta, StoryObj } from '@storybook/react-vite';
import { CalendarDays, Moon, Video } from 'lucide-react';
import {
  Button,
  CalendarFoot,
  FirstUpRow,
  MeetingBody,
  Panel,
  Pill,
  StandupDraft,
  TodayAgenda,
  TodayCard,
  TodayGrid,
  TodayPage,
  TodayRows,
  TodayWelcome,
} from '../src';

const meta: Meta = { title: 'Today' };
export default meta;

export const Day: StoryObj = {
  render: () => (
    <TodayPage>
      <TodayWelcome
        date="Monday, November 30, 8:43 AM"
        greeting="Good morning, Sam."
        summary="4 meetings, 5 h 40 min to focus, 22 things need you."
        notes={[
          {
            key: 'night',
            icon: <Moon size={15} />,
            content: 'Draft PRs opened for 3 spaces. 5 new spaces started.',
          },
        ]}
        actions={
          <Button size="sm" variant="ghost">
            Focus for 50 min
          </Button>
        }
      />
      <TodayCard
        icon={<CalendarDays size={20} />}
        title="Connect your calendar"
        body="Today plans your free time around your meetings and gets agents going before long ones."
        actions={
          <>
            <Button size="sm" variant="ghost">
              Hide
            </Button>
            <Button size="sm" variant="primary">
              Connect a calendar
            </Button>
          </>
        }
      />
      <TodayGrid
        left={
          <>
            <Panel title="Next meeting" right="15 min">
              <MeetingBody
                icon={<Video size={19} />}
                title="Team standup"
                when="In 47 min, at 9:30 AM"
                actions={<Button size="sm">Join</Button>}
              />
            </Panel>
            <Panel title="Today’s calendar" count={2}>
              <TodayAgenda
                rows={[
                  { key: 'f', time: '9:00 AM', kind: 'free', title: 'Free, 30 min' },
                  {
                    key: 's',
                    time: '9:30 AM',
                    kind: 'meet',
                    title: 'Team standup',
                    meta: 'Google Meet, 6 people, 15 min',
                    end: <Pill tone="muted">Next</Pill>,
                  },
                  {
                    key: 'a',
                    time: '10:15 AM',
                    kind: 'agent',
                    title: 'Start Rate limits',
                    meta: 'From Queued',
                    end: <Pill tone="muted">Suggested</Pill>,
                  },
                  {
                    key: 'r',
                    time: '11:00 AM',
                    kind: 'meet',
                    title: 'Design review',
                    meta: 'Zoom, 4 people, 45 min',
                  },
                ]}
              />
              <CalendarFoot icon={<CalendarDays size={14} />}>
                From Google Calendar, synced 8:41 AM
              </CalendarFoot>
            </Panel>
          </>
        }
        right={
          <Panel title="First up" count="2 of 22" rows>
            <TodayRows>
              <FirstUpRow
                needs="answer"
                label="Answer"
                waiting
                title="Rate-limit the waitlist endpoint"
                meta="api, HBR-14"
              />
              <FirstUpRow needs="review" label="Review" title="Board filters in the URL" meta="PR #41" />
            </TodayRows>
          </Panel>
        }
      />
    </TodayPage>
  ),
};

export const Standup: StoryObj = {
  render: () => (
    <StandupDraft
      text={
        'Done\n- ENG-41 #88 Rate limits\n\nIn progress\n- CSV export\n\nBlocked\n- Icons (waits on you: Run pnpm build?)\n\nNext\n- ENG-7 Pricing page'
      }
      onCopy={() => undefined}
    />
  ),
};
