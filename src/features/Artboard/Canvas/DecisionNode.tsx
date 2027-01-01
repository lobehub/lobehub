import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { sx } from '@/styles/sx';

import {
  DECISION_LINE_HEIGHT,
  DECISION_PAD_X,
  DECISION_RADIUS,
  decisionLayout,
} from './decisionLayout';

const styles = stylex.create({
  node: {
    alignItems: 'center',
    backgroundColor: cssVar.geekblue,
    boxSizing: 'border-box',
    color: cssVar.colorTextLightSolid,
    display: 'flex',
    fontWeight: 600,
    height: '100%',
    justifyContent: 'center',
    textAlign: 'center',
    width: '100%',
  },
  text: {
    WebkitBoxOrient: 'vertical',
    display: '-webkit-box',
    minWidth: 0,
    overflow: 'hidden',
    overflowWrap: 'anywhere',
    textWrap: 'balance',
  },
});

interface DecisionNodeProps {
  height: number;
  title: string;
  width: number;
}

const DecisionNode = ({ height, title, width }: DecisionNodeProps) => {
  const { fontSize, lines } = decisionLayout(title, width, height);
  return (
    <div
      title={title}
      {...sx(styles.node, {
        borderRadius: DECISION_RADIUS,
        fontSize,
        lineHeight: DECISION_LINE_HEIGHT,
        paddingInline: DECISION_PAD_X,
      })}
    >
      <span {...sx(styles.text, { WebkitLineClamp: lines })}>{title}</span>
    </div>
  );
};

export default DecisionNode;
