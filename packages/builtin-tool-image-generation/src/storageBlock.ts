/**
 * Why file storage takes no new file, by the reason in `storage_block:<reason>`: what the model is
 * told to pass on, and the `error` locale key the user reads.
 */
const STORAGE_BLOCKS = {
  billing_unavailable: {
    advice: 'Their billing status cannot be verified; tell them to try again later.',
    localeKey: 'upload.storageBlock.billingUnavailable',
  },
  monthly_cap_reached: {
    advice: 'Tell them their monthly storage spending cap has been reached.',
    localeKey: 'upload.storageBlock.monthlyCapReached',
  },
  no_payment_method: {
    advice: 'Tell them to add a payment method.',
    localeKey: 'upload.storageBlock.noPaymentMethod',
  },
  overage_not_enabled: {
    advice:
      'Their storage is full; tell them to enable pay-as-you-go storage or delete unused files.',
    localeKey: 'upload.storageBlock.overageNotEnabled',
  },
  subscription_past_due: {
    advice: 'Their subscription payment failed; tell them to update their payment method.',
    localeKey: 'upload.storageBlock.subscriptionPastDue',
  },
  subscription_unpaid: {
    advice: 'Their subscription is suspended; tell them to settle the outstanding payment.',
    localeKey: 'upload.storageBlock.subscriptionUnpaid',
  },
  upgrade_required: {
    advice: 'Their storage is full; tell them to delete unused files or upgrade their plan.',
    localeKey: 'upload.storageBlock.upgradeRequired',
  },
} as const;

const DEFAULT_ADVICE = 'Tell them to check their storage and billing in Settings.';

/** The storage block an error message carries; a reason this version does not know has no copy. */
export const parseStorageBlock = (message: string | undefined) => {
  const reason = message?.match(/storage_block:([\w-]+)/)?.[1];
  if (!reason) return undefined;

  const known = Object.hasOwn(STORAGE_BLOCKS, reason)
    ? STORAGE_BLOCKS[reason as keyof typeof STORAGE_BLOCKS]
    : undefined;

  return { advice: known?.advice ?? DEFAULT_ADVICE, localeKey: known?.localeKey, reason };
};
