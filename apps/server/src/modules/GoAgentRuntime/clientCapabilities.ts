/**
 * Whether a client was built with the Go engine in mind: it follows a run with a ticket, and sends
 * through the gateway when it is told to. This says what to hand to that client. It never chooses
 * the engine, which is up to the agent and the topic, and older clients do without what they
 * cannot show.
 */
export const knowsGoEngine = (clientCapabilities?: readonly string[]) =>
  !!clientCapabilities?.includes('go-v1');
