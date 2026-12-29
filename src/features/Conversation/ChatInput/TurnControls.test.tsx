import { render } from '@testing-library/react';
import { expect, it } from 'vitest';

import TurnControls from './TurnControls';

it('takes no room above the input while no run of Go is followed', () => {
  expect(render(<TurnControls topicId={'topic'} />).container.innerHTML).toBe('');
});
