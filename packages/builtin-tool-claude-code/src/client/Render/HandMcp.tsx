'use client';

import { RunCommandRender } from '@lobechat/shared-tool-ui/renders';
import type { BuiltinRender, BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import { HAND_MCP_PREFIX } from '../Inspector/handMcpLabels';
import Edit from './Edit';
import Glob from './Glob';
import Grep from './Grep';
import Read from './Read';
import Write from './Write';

interface HandReadArgs {
  endLine?: number;
  loc?: number[];
  path?: string;
  startLine?: number;
}

const HandReadRender = memo<BuiltinRenderProps<HandReadArgs>>((props) => (
  <Read {...(props as any)} args={props.args ? { file_path: props.args.path } : undefined} />
));
HandReadRender.displayName = 'ClaudeCodeHandReadRender';

interface HandEditArgs {
  all?: boolean;
  file_path?: string;
  new_string?: string;
  old_string?: string;
  path?: string;
  replace?: string;
  replace_all?: boolean;
  search?: string;
}

const HandEditRender = memo<BuiltinRenderProps<HandEditArgs>>((props) => (
  <Edit
    {...(props as any)}
    args={
      props.args
        ? {
            file_path: props.args.file_path ?? props.args.path,
            new_string: props.args.new_string ?? props.args.replace,
            old_string: props.args.old_string ?? props.args.search,
            replace_all: props.args.replace_all ?? props.args.all,
          }
        : undefined
    }
  />
));
HandEditRender.displayName = 'ClaudeCodeHandEditRender';

interface HandWriteArgs {
  content?: string;
  file_path?: string;
  path?: string;
}

const HandWriteRender = memo<BuiltinRenderProps<HandWriteArgs>>((props) => (
  <Write
    {...(props as any)}
    args={
      props.args
        ? {
            content: props.args.content,
            file_path: props.args.file_path ?? props.args.path,
          }
        : undefined
    }
  />
));
HandWriteRender.displayName = 'ClaudeCodeHandWriteRender';

export const HandMcpRenders: Record<string, BuiltinRender> = {
  [`${HAND_MCP_PREFIX}edit_file`]: HandEditRender as unknown as BuiltinRender,
  [`${HAND_MCP_PREFIX}glob_files`]: Glob as unknown as BuiltinRender,
  [`${HAND_MCP_PREFIX}grep_content`]: Grep as unknown as BuiltinRender,
  [`${HAND_MCP_PREFIX}read_file`]: HandReadRender as unknown as BuiltinRender,
  [`${HAND_MCP_PREFIX}run_command`]: RunCommandRender as unknown as BuiltinRender,
  [`${HAND_MCP_PREFIX}write_file`]: HandWriteRender as unknown as BuiltinRender,
};
