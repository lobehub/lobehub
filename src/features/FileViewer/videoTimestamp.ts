export interface VideoSeek {
  startTime: number;
}

const range = /^\[(\d{2}:[0-5]\d:[0-5]\d)–(\d{2}:[0-5]\d:[0-5]\d)\]\s*/;
const seconds = (time: string) => time.split(':').reduce((sum, part) => 60 * sum + Number(part), 0);

// Saved chat citations have the transcript prefix but no chunk metadata.
export const readVideoTimestamp = (text?: string | null, preciseStart?: number) => {
  if (!text) return;
  const match = range.exec(text);
  if (!match) return;
  const start = seconds(match[1]);
  if (start >= seconds(match[2])) return;

  return {
    label: `${match[1]}–${match[2]}`,
    startTime:
      preciseStart !== undefined && Math.floor(preciseStart) === start ? preciseStart : start,
    text: text.slice(match[0].length),
  };
};
