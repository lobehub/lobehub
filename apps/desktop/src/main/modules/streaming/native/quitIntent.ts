let restarting = false;

/**
 * Marks the coming quit as an app restart (an update or a relaunch): the native streaming helper keeps
 * its sessions for the app that comes back. Any other quit is the user's, and ends them.
 */
export const markAppRestarting = () => {
  restarting = true;
};

export const isAppRestarting = () => restarting;
