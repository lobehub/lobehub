import { Center, Spin } from '@lobehub/ui';

/**
 * Loading state for a content region whose chrome is already on screen and whose
 * layout is not known yet.
 *
 * Deliberately draws no structure: it fills whatever container it is given, so
 * it cannot promise a layout the incoming page does not have. That is why it —
 * and not a skeleton — sits in the main layout's outlet boundary, which is
 * shared by pages as different as a settings form, a community grid and a
 * conversation. `BrandTextLoading` stays for full-page boundaries.
 */
const ContentLoading = () => (
  <Center height={'100%'} style={{ minHeight: 96 }} width={'100%'}>
    <Spin aria-label={'Loading'} size={'large'} variant={'network'} />
  </Center>
);

export default ContentLoading;
