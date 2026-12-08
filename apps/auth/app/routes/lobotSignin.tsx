import { resolveAuthLocale } from '../lib/locale';
import { buildAuthMeta } from '../lib/seo';

export const meta = () => buildAuthMeta(resolveAuthLocale(), '/signin/lobot');

export { default } from '@/features/Auth/Lobot/LobotStart';
