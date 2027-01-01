'use client';

import { RunCommandInspector } from '@lobechat/shared-tool-ui/inspectors';
import type { BuiltinInspectorProps } from '@lobechat/types';
import {
  AppWindow,
  Hand,
  Keyboard,
  MousePointerClick,
  MoveVertical,
  ScanLine,
  ShieldAlert,
  Smartphone,
  TextCursorInput,
} from 'lucide-react';

import { type PhoneUseAnyParams, PhoneUseApiName, type PhoneUseApiNameType } from '../../types';

const apiIcons: Record<PhoneUseApiNameType, typeof Smartphone> = {
  [PhoneUseApiName.connect]: Smartphone,
  [PhoneUseApiName.getStatus]: Smartphone,
  [PhoneUseApiName.observe]: ScanLine,
  [PhoneUseApiName.openApp]: AppWindow,
  [PhoneUseApiName.pressShortcut]: Keyboard,
  [PhoneUseApiName.requestUserTakeover]: ShieldAlert,
  [PhoneUseApiName.swipe]: MoveVertical,
  [PhoneUseApiName.tap]: MousePointerClick,
  [PhoneUseApiName.typeText]: TextCursorInput,
};

function summarizeCommand(apiName: string, args: Record<string, unknown>): string {
  switch (apiName) {
    case PhoneUseApiName.openApp: {
      return typeof args.appName === 'string' ? args.appName : 'Spotlight';
    }
    case PhoneUseApiName.tap: {
      if (typeof args.text === 'string') return `"${args.text}"`;
      if (typeof args.x === 'number' && typeof args.y === 'number') {
        return `(${args.x}, ${args.y})`;
      }
      return '';
    }
    case PhoneUseApiName.swipe: {
      const dir = typeof args.direction === 'string' ? args.direction : '';
      const dist = typeof args.distance === 'string' ? ` · ${args.distance}` : '';
      return `${dir}${dist}`;
    }
    case PhoneUseApiName.typeText: {
      return typeof args.text === 'string' ? `${args.text.length} chars` : '';
    }
    case PhoneUseApiName.pressShortcut: {
      return typeof args.shortcut === 'string' ? args.shortcut : '';
    }
    case PhoneUseApiName.observe: {
      return typeof args.findText === 'string' ? `find "${args.findText}"` : 'iPhone Mirroring';
    }
    case PhoneUseApiName.requestUserTakeover: {
      return typeof args.reason === 'string' ? args.reason : 'takeover';
    }
    default: {
      return 'iPhone Mirroring';
    }
  }
}

export const PhoneUseActionInspector = ({
  apiName,
  args,
  partialArgs,
  pluginState: _pluginState,
  ...props
}: BuiltinInspectorProps<Partial<PhoneUseAnyParams>, unknown>) => {
  const effectiveArgs = (args && Object.keys(args).length > 0 ? args : partialArgs) ?? {};
  const record = effectiveArgs as Record<string, unknown>;
  const reasoning =
    (typeof args?.reasoning === 'string' && args.reasoning.trim()) ||
    (typeof partialArgs?.reasoning === 'string' && partialArgs.reasoning.trim()) ||
    '';
  const resolvedApi = (
    apiName in apiIcons ? apiName : PhoneUseApiName.connect
  ) as PhoneUseApiNameType;
  const Icon = apiIcons[resolvedApi] ?? Hand;
  const loading = props.isArgumentsStreaming || props.isLoading;

  return (
    <RunCommandInspector
      {...props}
      apiName={apiName}
      icon={Icon}
      translationKey={`builtins.lobe-phone-use.inspector.${resolvedApi}${loading ? '.loading' : ''}`}
      args={{
        command: summarizeCommand(apiName, record),
        description: reasoning,
      }}
    />
  );
};
