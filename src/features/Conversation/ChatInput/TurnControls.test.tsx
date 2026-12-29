import { render } from '@testing-library/react';
import { expect, it } from 'vitest';

import LoopControls from './LoopControls';

it('takes no room above the input while no run of Go is followed', () => {
  expect(render(<LoopControls topicId={'topic'} />).container.innerHTML).toBe('');
});
