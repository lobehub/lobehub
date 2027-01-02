let stopping = false;

/** From now on the application takes no new connections, and the process ends with its last work. */
export const markStopping = () => {
  stopping = true;
};

/** Work that another server can do as well should not begin here. */
export const isStopping = () => stopping;
