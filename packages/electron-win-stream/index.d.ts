/** Whether the Windows addon loaded: false on every other platform and in a shell without it. */
export function isSupported(): boolean;

/**
 * Raises this process's system timer to 1 ms (`timeBeginPeriod(1)`) for its lifetime, so the
 * streaming transport's 2 ms video pacer runs on time; true when the timer is raised.
 */
export function raiseTimerResolution(): boolean;
