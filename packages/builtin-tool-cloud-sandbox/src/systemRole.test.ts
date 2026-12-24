import { describe, expect, it } from 'vitest';

import { systemPrompt } from './systemRole';

describe('cloud sandbox systemRole prompt', () => {
  it('lists newly pre-installed PPT, PDF, and Playwright tooling accurately', () => {
    expect(systemPrompt).toContain('python-pptx');
    expect(systemPrompt).toContain('pptxgenjs');
    expect(systemPrompt).toContain('reportlab');
    expect(systemPrompt).toContain('defusedxml');
    expect(systemPrompt).toContain('pdf2image');
    expect(systemPrompt).toContain('odfpy');
    expect(systemPrompt).toContain('librsvg2-bin');
    expect(systemPrompt).toMatch(/\bzip\b/);
    expect(systemPrompt).not.toContain('python-pptx` (requires pip install)');
    expect(systemPrompt).not.toContain('odfpy` (requires pip install)');
  });

  it('does not claim seaborn is unavailable or forbid using it', () => {
    expect(systemPrompt).not.toMatch(/seaborn\s*-\s*Not installed/i);
    expect(systemPrompt).not.toContain('Never use seaborn library');
  });

  it('points ReportLab Chinese PDFs at the pre-installed TrueType CJK font instead of missing STSong.ttf', () => {
    expect(systemPrompt).not.toContain('STSong.ttf');
    expect(systemPrompt).toContain('/usr/share/fonts/truetype/wqy/wqy-microhei.ttc');
  });

  // The export rules skipped anything not finalized, which is exactly what a
  // draft the user comes back to is.
  it('exempts drafts in a temporary sandbox from the "not finalized" export exclusion', () => {
    const between = (start: string, end: string) =>
      systemPrompt.slice(systemPrompt.indexOf(start), systemPrompt.indexOf(end));

    expect(between('**When to Export:**', '**Interpret intent')).toContain('unfinished draft');
    const exclusion = between('**When NOT to Export:**', '**Execution Pattern:**')
      .split('\n')
      .find((line) => line.includes("hasn't finalized"));
    expect(exclusion).toContain('draft');
  });

  // The idle sweep drops the session record, so a sandbox started after it is
  // new rather than recreated, and carries no flag.
  it('does not treat the recreation flag as the only sign of a recycled session', () => {
    expect(systemPrompt).toMatch(/sessionExpiredAndRecreated flag.*not always set/);
  });
});
