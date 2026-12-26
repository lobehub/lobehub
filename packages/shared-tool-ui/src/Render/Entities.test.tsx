/**
 * @vitest-environment happy-dom
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type Entity, EntityResult } from './Entities';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

// Needs the app-level motion provider.
vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ActionIcon: ({ title }: { title: string }) => <i title={title} />,
}));

afterEach(cleanup);

const issue: Entity = {
  description: 'The price is cut off.',
  fields: [{ key: 'team', label: 'Team', value: 'Web' }],
  id: 'WEB-128',
  links: [],
  state: 'Todo',
  title: 'Pricing table overflows',
  url: 'https://example.com/WEB-128',
};

describe('EntityResult', () => {
  it('shows a single one whole, linked by its title', () => {
    render(<EntityResult entities={[issue]} />);

    expect(screen.getByText('The price is cut off.')).toBeTruthy();
    expect(screen.getByText(issue.title!).closest('a')?.getAttribute('href')).toBe(issue.url);
  });

  it('folds each of several, and keeps the link to a control', () => {
    render(<EntityResult entities={[issue, { ...issue, title: 'Another' }]} />);
    expect(screen.queryByText('The price is cut off.')).toBeNull();

    fireEvent.click(screen.getByText('Another'));
    expect(screen.getByText('The price is cut off.')).toBeTruthy();
    expect(screen.getAllByTitle('toolResult.openLink')[1].closest('a')?.getAttribute('href')).toBe(
      issue.url,
    );
  });

  it('unfolds one that has only fields, so none of them is lost', () => {
    const fields = ['Team', 'Project', 'Assignee', 'Priority'].map((label) => ({
      key: label,
      label,
      value: `${label} value`,
    }));
    const bare: Entity = { ...issue, description: undefined, fields };
    render(<EntityResult entities={[bare, { ...bare, title: 'Another' }]} />);
    expect(screen.queryByText('Priority value')).toBeNull();

    fireEvent.click(screen.getByText('Another'));
    expect(screen.getByText('Priority value')).toBeTruthy();
  });

  it('names a comment by its text when it has no title', () => {
    const comment: Entity = { description: 'Looks good', fields: [], links: [] };
    render(<EntityResult entities={[comment, { ...comment, description: 'Ship it' }]} />);

    expect(screen.getByText('Looks good')).toBeTruthy();
    expect(screen.getByText('Ship it')).toBeTruthy();
  });

  it('draws nothing for an answer without content', () => {
    const { container } = render(<EntityResult entities={[]} />);
    expect(container.firstElementChild?.children).toHaveLength(0);
  });
});
