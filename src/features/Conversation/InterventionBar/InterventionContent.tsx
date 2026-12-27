import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';

import Intervention from '../Messages/AssistantGroup/Tool/Detail/Intervention';
import { type PendingIntervention } from '../store/slices/data/pendingInterventions';
import { McpElicitationForm } from './McpElicitationForm';
import { styles } from './style';
import UserInterventionErrorBoundary from './UserInterventionErrorBoundary';

interface InterventionContentProps {
  actionsPortalTarget: HTMLDivElement | null;
  intervention: PendingIntervention;
  /** See `BuiltinInterventionProps.showsConversation`. */
  showsConversation?: boolean;
}

const InterventionContent = memo<InterventionContentProps>(
  ({ intervention, actionsPortalTarget, showsConversation }) => {
    if (intervention.mcpElicitation)
      return (
        <McpElicitationForm
          key={intervention.mcpElicitation.batchId}
          pending={intervention.mcpElicitation}
        />
      );
    const boundaryKey = [
      intervention.apiName,
      intervention.identifier,
      intervention.requestArgs,
      intervention.toolCallId,
      intervention.toolMessageId,
    ].join('|');

    return (
      <div {...stylex.props(styles.content)}>
        <UserInterventionErrorBoundary
          actionsPortalTarget={actionsPortalTarget}
          apiName={intervention.apiName}
          assistantGroupId={intervention.assistantGroupId}
          identifier={intervention.identifier}
          key={boundaryKey}
          requestArgs={intervention.requestArgs}
          toolCallId={intervention.toolCallId}
          toolMessageId={intervention.toolMessageId}
        >
          <Intervention
            actionsPortalTarget={actionsPortalTarget}
            apiName={intervention.apiName}
            assistantGroupId={intervention.assistantGroupId}
            id={intervention.toolMessageId}
            identifier={intervention.identifier}
            requestArgs={intervention.requestArgs}
            showsConversation={showsConversation}
            toolCallId={intervention.toolCallId}
          />
        </UserInterventionErrorBoundary>
      </div>
    );
  },
);

export default InterventionContent;
