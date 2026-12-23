'use client';

import { Navigate, useLocation } from 'react-router';

import BusinessAppSignInPage from '@/business/client/BusinessAppSignInPage';
import { findAppSignInPage } from '@/utils/oidcAppSignIn';

/**
 * `/signin/:app` and `/signup/:app`: the sign-in pages of an app listed in
 * `BUSINESS_OIDC_APP_SIGN_INS`. Any other path under them goes to the LobeHub page, query kept.
 */
const AppSignIn = () => {
  const { pathname, search } = useLocation();
  const path = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  const found = findAppSignInPage(path);

  if (!found) {
    const fallback = path.startsWith('/signup/') ? '/signup' : '/signin';
    return <Navigate replace to={`${fallback}${search}`} />;
  }

  return <BusinessAppSignInPage app={found.app} page={found.page} />;
};

export default AppSignIn;
