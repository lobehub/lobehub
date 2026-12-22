import { resolveAuthLocale } from '../lib/locale';
import { buildAuthMeta } from '../lib/seo';

export const meta = () => buildAuthMeta(resolveAuthLocale(), '/oauth/callback/lobebase');

export { default } from '@/features/Auth/LobeBaseOAuth/Callback';
