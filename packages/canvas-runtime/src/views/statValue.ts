export const statValue = (props: Record<string, any>, locale?: string): string => {
  if (typeof props.value !== 'number') return '';
  const digits = typeof props.precision === 'number' ? props.precision : undefined;
  const number = new Intl.NumberFormat(locale, {
    maximumFractionDigits: digits ?? 20,
    minimumFractionDigits: digits ?? 0,
  }).format(props.value);
  return `${props.prefix ?? ''}${number}${props.suffix ?? ''}`;
};
