import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { type ReactNode } from 'react';
import { useId, useState } from 'react';

const styles = stylex.create({
  header: {
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    width: '100%',
    paddingBlock: `var(--lobe-form-item-padding-block, ${cssVar.padding})`,
    paddingInline: '0',
    borderWidth: 'medium',
    borderStyle: 'none',
    borderColor: 'currentcolor',
    borderRadius: cssVar.borderRadius,
    font: 'inherit',
    color: { 'default': cssVar.colorTextTertiary, ':hover': cssVar.colorText },
    textAlign: 'start',
    backgroundColor: 'transparent',
    backgroundImage: 'none',
    transition: `all ${cssVar.motionDurationMid} ease`,
    outlineWidth: { 'default': null, ':focus-visible': '2px' },
    outlineStyle: { 'default': null, ':focus-visible': 'solid' },
    outlineColor: { 'default': null, ':focus-visible': cssVar.colorPrimaryBorder },
    outlineOffset: { 'default': null, ':focus-visible': '1px' },
  },
  title: { marginInlineStart: '4px', fontWeight: cssVar.fontWeightStrong, color: cssVar.colorText },
});

interface CollapsibleSectionProps {
  /** Child component content */
  children: ReactNode;
  /** Whether expanded by default */
  defaultExpanded?: boolean;
  /** Controlled expanded state; pair with `onExpandedChange` */
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  /** Title text */
  title: string;
}

const CollapsibleSection = ({
  title,
  children,
  defaultExpanded = false,
  expanded,
  onExpandedChange,
}: CollapsibleSectionProps) => {
  const [innerExpanded, setInnerExpanded] = useState(defaultExpanded);
  const isExpanded = expanded ?? innerExpanded;
  const triggerId = useId();
  const panelId = useId();

  const toggle = () => {
    setInnerExpanded(!isExpanded);
    onExpandedChange?.(!isExpanded);
  };

  return (
    <div>
      {/* A real button so keyboard users can reach the fields kept collapsed here */}
      <button
        aria-controls={isExpanded ? panelId : undefined}
        aria-expanded={isExpanded}
        {...stylex.props(styles.header)}
        id={triggerId}
        type="button"
        onClick={toggle}
      >
        {isExpanded ? (
          <ChevronDown aria-hidden size="1em" />
        ) : (
          <ChevronRight aria-hidden size="1em" />
        )}
        <span {...stylex.props(styles.title)}>{title}</span>
      </button>
      {isExpanded && (
        <div aria-labelledby={triggerId} id={panelId} role="region">
          {children}
        </div>
      )}
    </div>
  );
};

export default CollapsibleSection;
