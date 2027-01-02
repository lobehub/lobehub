/**
 * Follows the consent states a publisher sends a viewer: true for the grant that comes right after
 * `confirm-code`, i.e. the person there compared the six digits and allowed this session. Any other
 * grant (a Simulator, a viewer allowed without digits) trusts no key.
 */
export const codeConfirmation = () => {
  let compared = false;
  return (state: string) => {
    const confirmed = state === 'granted' && compared;
    compared = state === 'confirm-code';
    return confirmed;
  };
};
