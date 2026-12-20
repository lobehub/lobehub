type Overflow = { input: number; limit: number; scope: 'input' | 'context' };

// Only carry explicit integer counters. Never copy provider prose, numbers
// for combined output reservations, or unrecognized message fragments.
export function providerOverflow(message: string): Overflow | undefined {
  const text = message
    .slice(0, 2048)
    .replaceAll(/\b\d{1,3}(?:,\d{3})+\b/g, (n) => n.replaceAll(',', ''));
  const pair = /\bprompt is too long:\s*(\d+)\s*tokens\s*>\s*(\d+)\s*maximum\b/i.exec(text);
  const limit =
    pair?.[2] ?? /\bmaximum context length (?:is|of)\s+(\d+)\s+tokens\b/i.exec(text)?.[1];
  const input =
    pair?.[1] ??
    /\b(?:received|requested|resulted in)\s+(\d+)\s+input tokens\b/i.exec(text)?.[1] ??
    /\b(?:your )?messages resulted in\s+(\d+)\s+tokens\b/i.exec(text)?.[1] ??
    /(?:^|[\s(])(\d+)\s+(?:tokens )?in (?:the )?messages\b/i.exec(text)?.[1];
  const n = Number(input),
    max = Number(limit);
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(max) || n <= 0 || max <= 0) return;
  return { input: n, limit: max, scope: pair ? 'input' : 'context' };
}
