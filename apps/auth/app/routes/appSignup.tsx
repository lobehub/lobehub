import type { MetaArgs } from 'react-router';

import { resolveAuthLocale } from '../lib/locale';
import { buildAuthMeta } from '../lib/seo';

export const meta = ({ location }: MetaArgs) =>
  buildAuthMeta(resolveAuthLocale(), location.pathname);

export { default } from '@/features/Auth/AppSignIn';
