export const SHELL_NODE_MODULES_ENV = 'LOBEHUB_SHELL_NODE_MODULES';

// Prepended to the host bundle so it runs before the hoisted require()s of its native modules. A
// packaged core lives outside the app shell that ships those modules; the main process reaches them
// through the shell's resolver, which a utility process does not inherit, and Electron ignores
// NODE_PATH there.
export const SHELL_NODE_MODULES_BANNER = `process.env.${SHELL_NODE_MODULES_ENV}&&module.paths.unshift(process.env.${SHELL_NODE_MODULES_ENV});`;
