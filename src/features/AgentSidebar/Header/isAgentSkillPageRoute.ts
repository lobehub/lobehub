const AGENT_SKILL_PAGE_ROUTE = /^(?:\/[^/]+)?\/agent\/[^/]+\/skills\/[^/]+\/?$/;

/** Whether the URL is one of an agent's own skill pages (`/agent/:aid/skills/:skillId`). */
export const isAgentSkillPageRoute = (pathname: string) =>
  AGENT_SKILL_PAGE_ROUTE.test(pathname.replace(/^\/_dangerous_local_dev_proxy(?=\/)/, ''));
