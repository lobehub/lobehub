import { useEffect } from 'react';

import Loading from '@/components/Loading/BrandTextLoading';

// The worker answers `/` and unmatched paths before React Router sees them; this
// only runs for a client-side navigation that fell through the route table, or
// for a page the server links to before this worker has its route. The query
// goes along: it carries the callbackUrl of an OIDC authorization in progress.
export default function AuthCatchAll() {
  useEffect(() => {
    window.location.replace(`/signin${window.location.search}`);
  }, []);

  return <Loading debugId={'AuthCatchAll'} />;
}
