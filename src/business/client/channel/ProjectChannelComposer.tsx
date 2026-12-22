import type { ComponentType } from 'react';

export interface ProjectChannelComposerProps {
  channelId: string;
  /** The message was handed over; the caller opens the channel, where it shows. */
  onSent: () => void;
  placeholder: string;
}

/** The project home's input when the project talks in a channel. The default has none. */
const ProjectChannelComposer: ComponentType<ProjectChannelComposerProps> = () => null;

export default ProjectChannelComposer;
