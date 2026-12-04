// The background location task's name, on its own so modules the task
// imports can name it too. On Android it is also the end of the foreground
// service's notification channel id (`<app>:<task name>`), which is how
// `lock-screen-display.tsx` finds that notification.
export const RECORDING_TASK = 'bikemap-ride-recording';
