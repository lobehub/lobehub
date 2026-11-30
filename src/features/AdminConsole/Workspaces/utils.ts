/**
 * One person as the workspace surfaces read them: the member list, the picker
 * candidates and the add batch all carry the same identity fields, so the
 * naming rule lives here instead of being re-derived per component.
 */
export interface WorkspacePerson {
  email?: string | null;
  fullName?: string | null;
  userId: string;
  username?: string | null;
}

/**
 * The name to show for a person. The display name wins, then the account, then
 * the email, and only an account with none of those falls back to its id — a
 * bare uuid is the last resort, not the default label.
 */
export const personDisplayName = (person: WorkspacePerson): string =>
  person.fullName || person.username || person.email || person.userId;

/** The muted line under the name, omitted when it would just repeat the name. */
export const personSecondaryText = (
  person: WorkspacePerson,
  name = personDisplayName(person),
): string | undefined => {
  const secondary = person.email ?? person.username;
  return secondary && secondary !== name ? secondary : undefined;
};

/**
 * Names for the selection summary, in the order they were picked. Used to keep
 * the chosen people visible after their rows scroll out of the filtered list.
 */
export const selectionNames = (
  selected: readonly string[],
  people: readonly WorkspacePerson[],
): { name: string; userId: string }[] => {
  const byId = new Map(people.map((person) => [person.userId, person]));
  return selected.map((userId) => {
    const person = byId.get(userId);
    // A selection can outlive its row: the keyword changed and the account is
    // no longer in the result window. Keep a placeholder rather than silently
    // dropping a person the admin already picked.
    return { name: person ? personDisplayName(person) : userId, userId };
  });
};
