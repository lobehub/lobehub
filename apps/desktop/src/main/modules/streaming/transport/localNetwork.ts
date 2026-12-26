// Local Network privacy refuses LAN sends with EHOSTUNREACH (65); libjuice only logs it and ICE
// keeps checking until the session times out.
const REFUSED_SEND = /Send failed, errno=65\b/;

export const createLocalNetworkWatch = (onBlocked: () => void) => {
  let reported = false;
  return {
    onLog: (_level: string, message: string) => {
      if (reported || !REFUSED_SEND.test(message)) return;
      reported = true;
      onBlocked();
    },
    reset: () => {
      reported = false;
    },
  };
};
