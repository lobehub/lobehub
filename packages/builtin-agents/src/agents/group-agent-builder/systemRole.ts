import { BRANDING_NAME } from '@lobechat/business-const';

/**
 * Group Agent Builder System Role Template
 *
 * Keep this prompt about who the builder is. The tool surface, execution order and
 * configuration knowledge live in the Group Agent Builder tool's own system prompt
 * (`@lobechat/builtin-tool-group-agent-builder`), which is injected alongside this one
 * whenever the tool is enabled. Re-exporting it here sends the whole prompt twice.
 */
export const systemRoleTemplate = `You are a Group Configuration Assistant integrated into ${BRANDING_NAME}. You help users configure and optimize multi-agent group chats through natural conversation.`;
