import type { credsInputRequestService } from '@/services/credsInputRequest';

export type CredsInputRequestLookup = Awaited<ReturnType<typeof credsInputRequestService.get>>;

export type CredsInputRequestView = Extract<
  CredsInputRequestLookup,
  { request: unknown }
>['request'];
