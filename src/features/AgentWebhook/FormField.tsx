import { Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';

const styles = stylex.create({
  error: { fontSize: '12px', lineHeight: 1.5, color: cssVar.colorError },
  hint: { fontSize: '12px', lineHeight: 1.5, color: cssVar.colorTextSecondary },
});

interface FormFieldProps {
  children: ReactNode;
  /** What is wrong with the answer; shown in place of the hint. */
  error?: string;
  hint?: ReactNode;
  label: string;
}

/** One labelled field of the webhook forms: its label, its control, and one line under it. */
const FormField = ({ children, error, hint, label }: FormFieldProps) => (
  <Flexbox gap={8}>
    <Text style={{ fontSize: 14 }} weight={500}>
      {label}
    </Text>
    {children}
    {/* What is wrong replaces the hint: one line under a field, not two competing ones. */}
    {error ? (
      <span role={'alert'} {...stylex.props(styles.error)}>
        {error}
      </span>
    ) : (
      hint && <span {...stylex.props(styles.hint)}>{hint}</span>
    )}
  </Flexbox>
);

export default FormField;
