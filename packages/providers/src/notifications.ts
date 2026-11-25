/** Notifications: macOS first; a Slack DM or email later. */
export interface Notification {
  title: string;
  body?: string;
  /** Where clicking it goes, as an app route ('space/spc_1', 'work'). */
  route?: string;
}

export interface NotificationProvider {
  readonly id: string;
  readonly displayName: string;
  notify(notification: Notification): Promise<void>;
}
