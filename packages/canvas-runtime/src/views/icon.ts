import { LUCIDE_ICONS } from '@lobehub/a2ui/react/icons/lucide';

export const canvasIcon = (name: unknown) =>
  typeof name === 'string' ? LUCIDE_ICONS[name.trim().toLowerCase()] : undefined;
