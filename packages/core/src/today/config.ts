/** Today's settings as the day model reads them (ADR 0076). The settings service gives the values. */
export interface TodaySettings {
  /** "mon,tue,wed,thu,fri". */
  workDays: string;
  workStart: string;
  workEnd: string;
  minBlockMinutes: number;
  bufferMinutes: number;
  briefAt: string;
  /** 0 turns meeting alerts off. */
  meetingAlertMinutes: number;
  agentsBeforeMeetings: boolean;
  endDayAt: string;
  ai: boolean;
  notesKeepDays: number;
  /** What to call you in the greeting. Empty leaves the name out. */
  name: string;
}

export const DEFAULT_TODAY_SETTINGS: TodaySettings = {
  workDays: 'mon,tue,wed,thu,fri',
  workStart: '09:00',
  workEnd: '18:00',
  minBlockMinutes: 25,
  bufferMinutes: 5,
  briefAt: '08:30',
  meetingAlertMinutes: 3,
  agentsBeforeMeetings: true,
  endDayAt: '17:30',
  ai: false,
  notesKeepDays: 30,
  name: '',
};

/** Reads Today's keys from a settings record, with defaults for anything missing. */
export function todaySettingsFrom(values: Record<string, unknown>): TodaySettings {
  const pick = <K extends keyof TodaySettings>(key: K, name: string): TodaySettings[K] => {
    const v = values[name];
    const d = DEFAULT_TODAY_SETTINGS[key];
    return (typeof v === typeof d ? v : d) as TodaySettings[K];
  };
  return {
    workDays: pick('workDays', 'today.workDays'),
    workStart: pick('workStart', 'today.workStart'),
    workEnd: pick('workEnd', 'today.workEnd'),
    minBlockMinutes: pick('minBlockMinutes', 'today.minBlockMinutes'),
    bufferMinutes: pick('bufferMinutes', 'today.bufferMinutes'),
    briefAt: pick('briefAt', 'today.briefAt'),
    meetingAlertMinutes: pick('meetingAlertMinutes', 'today.meetingAlertMinutes'),
    agentsBeforeMeetings: pick('agentsBeforeMeetings', 'today.agentsBeforeMeetings'),
    endDayAt: pick('endDayAt', 'today.endDayAt'),
    ai: pick('ai', 'today.ai'),
    notesKeepDays: pick('notesKeepDays', 'today.notesKeepDays'),
    name: pick('name', 'you.name').trim().slice(0, 40),
  };
}
