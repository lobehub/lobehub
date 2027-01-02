// @ts-nocheck — alint calibration fixture, not production code.
import { runContextEngineering } from '@lobechat/context-engine';

const quietHoursOf = (settings) =>
  // alint-expect
  settings?.quietHours
    ? `The user is offline from ${settings.quietHours.join(' to ')}.`
    : undefined;

export const buildMessages = async ({ messages, model, provider, settings, systemRole }) =>
  runContextEngineering({
    agent: { systemRole },
    model: { model, provider },
    run: { messages },
    world: { quietHours: quietHoursOf(settings) },
  });
