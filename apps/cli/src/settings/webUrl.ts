import { webUrlForServer } from '../constants/urls';
import { resolveServerUrl } from './index';

/**
 * Web origin for links people open: `lobehub.com` for the official server,
 * the server itself when self-hosted. Kept apart from `./index` so a test that
 * mocks `resolveServerUrl` there also drives the links built from it.
 */
export function resolveWebUrl(): string {
  return webUrlForServer(resolveServerUrl());
}
