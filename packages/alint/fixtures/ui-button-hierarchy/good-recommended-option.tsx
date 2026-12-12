// Fixture: a mapped option row where only the recommended option is primary.
import { Button, Flexbox } from '@lobehub/ui';
import { memo } from 'react';

interface DecisionOption {
  id: string;
  label: string;
}

interface DecisionBarProps {
  onDecide: (id: string) => void;
  options: DecisionOption[];
  recommendedId?: string;
}

const DecisionBar = memo<DecisionBarProps>(({ onDecide, options, recommendedId }) => (
  <Flexbox horizontal gap={8}>
    {options.map((option) => (
      <Button
        key={option.id}
        variant={option.id === recommendedId ? 'primary' : 'outline'}
        onClick={() => onDecide(option.id)}
      >
        {option.label}
      </Button>
    ))}
  </Flexbox>
));

export default DecisionBar;
