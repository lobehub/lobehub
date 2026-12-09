import { resolveAuthLocale } from '../lib/locale';
import { buildAuthMeta } from '../lib/seo';

export const meta = () => buildAuthMeta(resolveAuthLocale(), '/signup/lobot');

export { default } from '@/features/Auth/Lobot/LobotSignUp';
