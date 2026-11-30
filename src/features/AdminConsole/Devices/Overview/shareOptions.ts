export interface WorkspaceShareOption {
  label: string;
  value: string;
}

interface WorkspaceBrief {
  id: string;
  name: string;
}

interface ShareBrief {
  workspaceId: string;
  workspaceName?: string | null;
}

/**
 * Options for the "share to workspace" picker.
 *
 * Workspaces that already have a share are removed so the picker cannot offer a
 * duplicate. The one exception is the workspace currently selected: dropping it
 * while its id is still the Select's value leaves the control with no matching
 * option, and the Select then renders the raw id (`IGzHBKkkN8dzkhFX`) instead of
 * the workspace name. The selected workspace therefore stays in the list, and
 * its label is resolved from the workspace list first, then from the shares the
 * server returns (which carry `workspaceName`), and only falls back to the id
 * when neither knows it.
 */
export const buildWorkspaceShareOptions = (
  workspaces: WorkspaceBrief[] | undefined,
  shares: ShareBrief[] | undefined,
  selectedId?: string,
): WorkspaceShareOption[] => {
  const sharedIds = new Set((shares ?? []).map((share) => share.workspaceId));

  const options = (workspaces ?? [])
    .filter((workspace) => !sharedIds.has(workspace.id) || workspace.id === selectedId)
    .map((workspace) => ({ label: workspace.name, value: workspace.id }));

  if (selectedId && !options.some((option) => option.value === selectedId)) {
    const label =
      workspaces?.find((workspace) => workspace.id === selectedId)?.name ??
      shares?.find((share) => share.workspaceId === selectedId)?.workspaceName ??
      selectedId;

    options.push({ label, value: selectedId });
  }

  return options;
};
