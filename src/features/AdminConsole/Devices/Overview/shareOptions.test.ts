import { describe, expect, it } from 'vitest';

import { buildWorkspaceShareOptions } from './shareOptions';

const workspace = (id: string, name: string) => ({ id, name });

describe('buildWorkspaceShareOptions', () => {
  /**
   * @example After sharing, the Select's value is still the workspace id but the
   * workspace is now in `shares`; dropping it from options rendered the raw id.
   */
  it('keeps the selected shared workspace, labelled with its name', () => {
    expect(
      buildWorkspaceShareOptions(
        [workspace('ws-1', '设备共享组')],
        [{ workspaceId: 'ws-1', workspaceName: '设备共享组' }],
        'ws-1',
      ),
    ).toEqual([{ label: '设备共享组', value: 'ws-1' }]);
  });

  it('hides workspaces that are already shared by someone else', () => {
    expect(
      buildWorkspaceShareOptions(
        [workspace('ws-1', '设备共享组'), workspace('ws-2', '研发组')],
        [{ workspaceId: 'ws-1', workspaceName: '设备共享组' }],
        'ws-2',
      ),
    ).toEqual([{ label: '研发组', value: 'ws-2' }]);
  });

  it('resolves the name from the shares when the workspace page no longer lists it', () => {
    expect(
      buildWorkspaceShareOptions(
        [],
        [{ workspaceId: 'ws-1', workspaceName: '设备共享组' }],
        'ws-1',
      ),
    ).toEqual([{ label: '设备共享组', value: 'ws-1' }]);
  });

  it('falls back to the id when neither source knows the selected workspace', () => {
    expect(buildWorkspaceShareOptions([], [], 'IGzHBKkkN8dzkhFX')).toEqual([
      { label: 'IGzHBKkkN8dzkhFX', value: 'IGzHBKkkN8dzkhFX' },
    ]);
  });

  it('leaves the picker empty when nothing is selected and nothing is shareable', () => {
    expect(
      buildWorkspaceShareOptions([], [{ workspaceId: 'ws-1', workspaceName: '设备共享组' }]),
    ).toEqual([]);
  });
});
