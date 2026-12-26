/**
 * Format a rate-limit reset time for the viewer.
 *
 * The CLI's own message names the timezone of the machine it ran on (a cloud
 * sandbox reports UTC), so the card ignores it and always shows the time in
 * the viewer's local timezone.
 */
export const formatResetAt = (
  resetsAtSeconds: number | undefined,
  locale?: string,
  timeZone?: string,
): string | undefined => {
  if (!resetsAtSeconds) return;

  const date = new Date(resetsAtSeconds * 1000);

  try {
    return new Intl.DateTimeFormat(locale, {
      hour: 'numeric',
      minute: '2-digit',
      timeZone,
      weekday: 'short',
    }).format(date);
  } catch {
    try {
      return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(
        date,
      );
    } catch {
      return;
    }
  }
};
