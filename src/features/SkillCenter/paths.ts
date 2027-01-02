/** The library: every skill of the space and of this computer. */
export const SKILLS_PATH = '/skills';
export const SKILL_INSTALL_PATH = '/skills/install';
/** Where this computer and the library are compared. */
export const SKILL_SYNC_PATH = '/skills/sync';

/** Which skill the panel beside the list shows. */
export const SKILL_PARAM = 'skill';
export const FILTER_PARAM = 'filter';

export const localAgentPath = (id: string) => `/skills/computer/${id}`;
export const assistantPath = (id: string) => `/skills/agent/${id}`;
export const skillPath = (key: string) =>
  `${SKILLS_PATH}?${SKILL_PARAM}=${encodeURIComponent(key)}`;

/** Where one skill is shown: beside the other skills of the agent that owns it, else in the library. */
export const skillLocationPath = ({ agentId, id }: { agentId?: string; id: string }) =>
  agentId ? `${assistantPath(agentId)}?${SKILL_PARAM}=${encodeURIComponent(id)}` : skillPath(id);

/** Who the install page picks first: the agent it was opened for. */
export const TARGET_PARAM = 'for';
export const installPathFor = (id: string) =>
  `${SKILL_INSTALL_PATH}?${TARGET_PARAM}=${encodeURIComponent(id)}`;
