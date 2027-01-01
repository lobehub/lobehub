import { type AuvRunCommandResult } from '../computerUse';
import {
  IPHONE_MIRRORING_BUNDLE_ID,
  type PhoneMirrorCaptureMeta,
  type PhoneMirrorPermissionKey,
  type PhoneMirrorPermissions,
  type PhoneMirrorRect,
  type PhoneMirrorTextMatch,
  type PhoneMirrorWindowInfo,
} from './types';

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export const isPrintableAscii = (text: string): boolean => /^[\x20-\x7E]+$/.test(text);

export const assertSafeString = (value: unknown, field: string, maxLength: number): string => {
  if (typeof value !== 'string') throw new Error(`${field} must be a string`);
  if (value.includes('\0')) throw new Error(`${field} cannot contain NUL bytes`);
  if (value.length === 0) throw new Error(`${field} cannot be empty`);
  if (value.length > maxLength) {
    throw new Error(`${field} cannot exceed ${maxLength} characters`);
  }
  return value;
};

const parseWindowInfo = (raw: unknown): PhoneMirrorWindowInfo | null => {
  if (!isRecord(raw)) return null;
  const applicationId = typeof raw.application_id === 'string' ? raw.application_id : '';
  if (!applicationId) return null;

  const ref = isRecord(raw.reference) ? raw.reference : {};
  const id = typeof ref.id === 'string' ? ref.id : String(ref.id ?? '');
  const frameObj = isRecord(raw.frame) ? raw.frame : {};
  const origin = isRecord(frameObj.origin) ? frameObj.origin : {};
  const size = isRecord(frameObj.size) ? frameObj.size : {};
  const state = isRecord(raw.state) ? raw.state : {};

  return {
    appName: typeof raw.app_name === 'string' ? raw.app_name : undefined,
    applicationId,
    frame: {
      height: typeof size.height === 'number' ? size.height : 0,
      width: typeof size.width === 'number' ? size.width : 0,
      x: typeof origin.x === 'number' ? origin.x : 0,
      y: typeof origin.y === 'number' ? origin.y : 0,
    },
    id,
    isFocused: Boolean(state.is_focused),
    isMinimized: Boolean(state.is_minimized),
    isVisible:
      raw.is_visible === undefined ? Boolean(state.is_visible ?? true) : Boolean(raw.is_visible),
    title: typeof raw.title === 'string' ? raw.title : null,
  };
};

export const pickMirrorWindow = (output: unknown): PhoneMirrorWindowInfo | undefined => {
  if (!isRecord(output) || !Array.isArray(output.result)) return undefined;
  const candidates = output.result
    .map(parseWindowInfo)
    .filter(
      (win): win is PhoneMirrorWindowInfo =>
        win !== null &&
        win.applicationId === IPHONE_MIRRORING_BUNDLE_ID &&
        win.frame.width >= 120 &&
        win.frame.height >= 200,
    );

  if (candidates.length === 0) return undefined;
  return [...candidates].sort((a, b) => {
    const score = (w: PhoneMirrorWindowInfo) =>
      (w.isVisible && !w.isMinimized ? 10_000_000 : 0) +
      (w.isFocused ? 1_000_000 : 0) +
      w.frame.width * w.frame.height;
    return score(b) - score(a);
  })[0];
};

export const parsePermissions = (
  output: unknown,
): { missing: PhoneMirrorPermissionKey[]; permissions: PhoneMirrorPermissions } => {
  const result = isRecord(output) && isRecord(output.result) ? output.result : {};
  const screenRecording =
    typeof result.screen_recording === 'string'
      ? result.screen_recording
      : typeof result.screen_capture_kit === 'string'
        ? result.screen_capture_kit
        : 'unknown';
  const accessibility = typeof result.accessibility === 'string' ? result.accessibility : 'unknown';
  const automation =
    typeof result.automation_to_system_events === 'string'
      ? result.automation_to_system_events
      : 'unknown';

  const missing: PhoneMirrorPermissionKey[] = [];
  if (screenRecording !== 'granted') missing.push('screen');
  if (accessibility !== 'granted') missing.push('accessibility');

  return {
    missing,
    permissions: { accessibility, automation, screenRecording },
  };
};

export const extractCaptureMeta = (output: unknown): PhoneMirrorCaptureMeta => {
  const meta: PhoneMirrorCaptureMeta = {};
  if (!isRecord(output)) return meta;

  if (Array.isArray(output.artifacts)) {
    const captureArtifact = output.artifacts.find(
      (item): item is Record<string, unknown> =>
        isRecord(item) && typeof item.file_path === 'string' && item.file_path.length > 0,
    );
    if (captureArtifact && typeof captureArtifact.file_path === 'string') {
      meta.screenshotPath = captureArtifact.file_path;
    }
  }

  const result = isRecord(output.result) ? output.result : undefined;
  const capture = result && isRecord(result.capture) ? result.capture : undefined;
  if (!capture) return meta;

  if (typeof capture.scale_factor === 'number') meta.scaleFactor = capture.scale_factor;
  if (isRecord(capture.pixel_dimensions)) {
    if (typeof capture.pixel_dimensions.width === 'number') {
      meta.pixelWidth = capture.pixel_dimensions.width;
    }
    if (typeof capture.pixel_dimensions.height === 'number') {
      meta.pixelHeight = capture.pixel_dimensions.height;
    }
  }
  if (
    isRecord(capture.bounds) &&
    isRecord(capture.bounds.origin) &&
    isRecord(capture.bounds.size)
  ) {
    const { origin, size } = capture.bounds;
    if (
      typeof origin.x === 'number' &&
      typeof origin.y === 'number' &&
      typeof size.width === 'number' &&
      typeof size.height === 'number'
    ) {
      meta.windowFrame = {
        height: size.height,
        width: size.width,
        x: origin.x,
        y: origin.y,
      };
    }
  }

  return meta;
};

export const extractTextMatches = (
  output: unknown,
  windowFrame: PhoneMirrorRect,
): PhoneMirrorTextMatch[] => {
  if (!isRecord(output) || !isRecord(output.result)) return [];
  const matchesContainer = output.result.matches;
  const rawList = Array.isArray(matchesContainer)
    ? matchesContainer
    : isRecord(matchesContainer) && Array.isArray(matchesContainer.matches)
      ? matchesContainer.matches
      : [];

  const matches: PhoneMirrorTextMatch[] = [];
  for (const item of rawList) {
    if (!isRecord(item) || typeof item.text !== 'string') continue;
    const boundsObj = isRecord(item.bounds) ? item.bounds : {};
    const origin = isRecord(boundsObj.origin) ? boundsObj.origin : {};
    const size = isRecord(boundsObj.size) ? boundsObj.size : {};
    const x = typeof origin.x === 'number' ? origin.x : 0;
    const y = typeof origin.y === 'number' ? origin.y : 0;
    const width = typeof size.width === 'number' ? size.width : 0;
    const height = typeof size.height === 'number' ? size.height : 0;

    const centerX = x + width / 2;
    const centerY = y + height / 2;
    const normalizedCenter =
      windowFrame.width > 0 && windowFrame.height > 0
        ? {
            x: Number(clamp((centerX - windowFrame.x) / windowFrame.width, 0, 1).toFixed(4)),
            y: Number(clamp((centerY - windowFrame.y) / windowFrame.height, 0, 1).toFixed(4)),
          }
        : undefined;

    matches.push({
      bounds: { height, width, x, y },
      ...(typeof item.confidence === 'number' && { confidence: item.confidence }),
      ...(normalizedCenter && { normalizedCenter }),
      text: item.text,
    });
  }
  return matches;
};

export const describeAuvFailure = (result: AuvRunCommandResult, fallback: string): string => {
  if (result.stderr) return result.stderr;
  if (isRecord(result.output)) {
    if (typeof result.output.message === 'string') return result.output.message;
    if (isRecord(result.output.error) && typeof result.output.error.message === 'string') {
      return result.output.error.message;
    }
    if (typeof result.output.error === 'string') return result.output.error;
  }
  return `${fallback} (exit code ${result.exitCode})`;
};
