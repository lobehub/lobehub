/** Whether a click inside a modal follows a link, which navigates away from what the modal shows. */
export const followsLink = (target: EventTarget | null) =>
  typeof (target as Element | null)?.closest === 'function' &&
  !!(target as Element).closest('a[href]');
