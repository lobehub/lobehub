import { type BusinessOidcAppSignIn } from '@lobechat/business-const';

export interface BusinessAppSignInPageProps {
  /** The app whose page is shown, from `BUSINESS_OIDC_APP_SIGN_INS`. */
  app: BusinessOidcAppSignIn;
  page: 'signIn' | 'signUp';
}

/** An app's own sign-in or sign-up page. The default lists no apps, so nothing reaches it. */
const BusinessAppSignInPage = (_props: BusinessAppSignInPageProps) => null;

export default BusinessAppSignInPage;
