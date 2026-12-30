import type { RpcRequest } from '@lobechat/proto/server';

type Observer = (request: RpcRequest) => void;

let observer: Observer | undefined;

/** Counts a request of one of LobeHub's other services. */
export const countInternalRequest: Observer = (request) => observer?.(request);

/** The metrics hear of every request until the returned function is called. */
export const observeInternalRequests = (observe: Observer) => {
  observer = observe;
  return () => {
    if (observer === observe) observer = undefined;
  };
};
