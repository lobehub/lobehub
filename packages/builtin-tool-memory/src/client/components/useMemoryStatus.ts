import { useTranslation } from 'react-i18next';

const STATUSES = [
  'aborted',
  'cancelled',
  'completed',
  'on_hold',
  'ongoing',
  'pending',
  'planned',
] as const;

/** A lifecycle value in the reader's language. The model may write one of its own: keep that. */
export const useMemoryStatus = (status?: string) => {
  const { t } = useTranslation('plugin');
  const known = STATUSES.find((item) => item === status);

  return known ? t(`builtins.builtin-user-memory.status.${known}`) : status;
};
