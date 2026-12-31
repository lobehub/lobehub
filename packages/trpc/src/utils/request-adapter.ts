// tRPC reads the body from its own clone, so middleware that already read or locked the
// original request body cannot break the procedure.
export function prepareRequestForTRPC(req: Request): Request {
  return req.clone();
}
