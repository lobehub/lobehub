import { describe, expect, it } from 'vitest';

import {
  buildUnboundedSearchResult,
  detectUnboundedSearch,
  UNBOUNDED_SEARCH_ERROR_CODE,
} from '../unboundedSearch';

const REPO = '/Users/me/CodeProjects/lobehub';

describe('detectUnboundedSearch', () => {
  describe('the commands from the slow run', () => {
    it('refuses find from the home folder even with -maxdepth 6 and a -not -path filter', () => {
      expect(
        detectUnboundedSearch(
          'find ~ -maxdepth 6 -name ".vercel" -type d -not -path "*/node_modules/*" 2>/dev/null | head -30',
        ),
      ).toEqual({ program: 'find', reason: 'broad-root', root: '~' });
    });

    it('refuses a repo-wide grep -r without --exclude-dir', () => {
      expect(
        detectUnboundedSearch(
          `cd ${REPO} && sed -n '40,90p' .gitignore; grep -rn "vercel env" --include=*.md .`,
        ),
      ).toEqual({ program: 'grep -r', reason: 'no-exclude', root: '.' });
    });

    it('refuses grep -rl over . in the bound directory', () => {
      expect(
        detectUnboundedSearch('grep -rn "env.preview" --include=*.json -l .', {
          workingDirectory: REPO,
        }),
      ).toMatchObject({ reason: 'no-exclude', root: '.' });
    });
  });

  describe('broad roots', () => {
    it.each([
      ['find / -name passwd'],
      ['find $HOME -name x'],
      ['find "$HOME" -name x'],
      ['find /Users/me -name x'],
      ['find /Users -name x'],
      ['find ~/ -type f'],
      ['grep -r TODO ~'],
      ['grep -R --exclude-dir=node_modules TODO /'],
      ['rg TODO ~'],
      ['rg --files /'],
      ['fd .vercel ~'],
      ['sudo find / -name x'],
      ['FOO=1 find ~ -name x'],
      ['bash -lc "find ~ -name x"'],
      ['ls; cd ~ && find . -name .vercel'],
      ['cd && grep -rn foo --exclude-dir=.git .'],
      ['echo start\nfind ~ -name x'],
    ])('refuses %s', (command) => {
      expect(detectUnboundedSearch(command, { workingDirectory: REPO })?.reason).toBe('broad-root');
    });

    it('treats a relative search as home-wide when the run has no working directory', () => {
      expect(detectUnboundedSearch('find . -name .vercel')).toMatchObject({ reason: 'broad-root' });
      expect(detectUnboundedSearch('rg vercel')).toMatchObject({ reason: 'broad-root' });
    });
  });

  describe('allowed', () => {
    it.each([
      ['find ~ -maxdepth 1 -name ".zshrc"'],
      ['find ~/CodeProjects -maxdepth 3 -iname "*oss*" -type d'],
      ['find . -name "*.ts"'],
      ['find src -name "*.ts"'],
      ['grep -rn --exclude-dir={node_modules,.git} "vercel env" .'],
      ['grep -rn "vercel env" docs'],
      [`grep -rn "vercel env" ${REPO}/docs`],
      ['grep -n foo package.json'],
      ['grep "~" notes.txt'],
      ['rg "vercel env"'],
      ['rg "vercel env" .'],
      ['fd .vercel'],
      ['echo "find ~ -name x"'],
      ["git log --grep='find ~'"],
      ['ls -la ~'],
      ['cat ~/.zshrc | grep -n alias'],
      ['cd ~/CodeProjects/lobehub && find . -name .vercel -not -path "*/node_modules/*"'],
      ['vercel env pull .env.preview --environment=preview'],
    ])('lets %s run', (command) => {
      expect(detectUnboundedSearch(command, { workingDirectory: REPO })).toBeUndefined();
    });

    it('does not read a redirection target as a search root', () => {
      expect(
        detectUnboundedSearch('grep -rn foo src 2>/dev/null > /tmp/out', {
          workingDirectory: REPO,
        }),
      ).toBeUndefined();
    });
  });

  it('refuses grep -r over the bound directory named by its absolute path', () => {
    expect(
      detectUnboundedSearch(`grep -rn foo ${REPO}/`, { workingDirectory: REPO }),
    ).toMatchObject({ reason: 'no-exclude' });
  });

  it('reads -e patterns so every positional is a root', () => {
    expect(detectUnboundedSearch('grep -r -e foo ~', { workingDirectory: REPO })).toMatchObject({
      reason: 'broad-root',
      root: '~',
    });
  });
});

describe('option values are not search roots', () => {
  it.each([
    ['rg -e / src'],
    ['rg -e /'],
    ['rg --regexp / src'],
    ['rg -ne / src'],
    ['rg -f / src'],
    ['rg -g "*.ts" -r / TODO src'],
    ['rg -C 3 / src'],
    ['ag -G / TODO src'],
    ['ag -C TODO src'],
    ['fd -E / config src'],
    ['fd -e ts . src -x ls /'],
    ['grep -r --max-count 1 / src'],
    ['grep -rn -A 3 / src'],
  ])('lets %s run in a project', (command) => {
    expect(detectUnboundedSearch(command, { workingDirectory: REPO })).toBeUndefined();
  });

  it.each([
    ['rg -e TODO'],
    ['rg -eTODO'],
    ['rg --regexp=TODO'],
    ['rg -f patterns.txt'],
    ['rg -t ts TODO'],
    ['rg -g "*.ts" TODO'],
    ['rg --max-count 1 TODO'],
    ['ag --depth 9 TODO'],
    ['ag -g vercel'],
    ['fd -e ts'],
    ['fd -t d vercel'],
    ['fd'],
    ['grep -r --max-count 1 TODO'],
  ])('sees the implicit home-wide root of %s without a working directory', (command) => {
    expect(detectUnboundedSearch(command)).toMatchObject({ reason: 'broad-root', root: '.' });
  });

  it.each([
    ['rg -t ts TODO ~'],
    ['rg -e TODO -- ~'],
    ['fd -e ts . ~'],
    ['fd --search-path ~ vercel'],
    ['fd -C ~ vercel'],
  ])('still refuses the explicit home root in %s', (command) => {
    expect(detectUnboundedSearch(command, { workingDirectory: REPO })?.reason).toBe('broad-root');
  });
});

describe('a working directory that is itself broad', () => {
  it.each([
    ['find . -name x', '/Users/me'],
    ['find . -name x', '/Users/me/'],
    ['rg TODO .', '/'],
    ['rg TODO', '/home/me'],
    ['grep -rn --exclude-dir=.git TODO .', '/root'],
    ['bash -c "find . -name x"', '/Users/me'],
    ['find . -name x', 'C:\\Users\\me'],
  ])('refuses %s in %s', (command, workingDirectory) => {
    expect(detectUnboundedSearch(command, { workingDirectory })?.reason).toBe('broad-root');
  });

  it.each([['find CodeProjects/app -name x'], ['cd CodeProjects/app && rg TODO'], ['ls -la']])(
    'lets %s run from the home folder',
    (command) => {
      expect(detectUnboundedSearch(command, { workingDirectory: '/Users/me' })).toBeUndefined();
    },
  );

  it('does not tell the model to search inside it', () => {
    const { content } = buildUnboundedSearchResult(
      { program: 'find', reason: 'broad-root', root: '.' },
      { workingDirectory: '/Users/me' },
    );

    expect(content).not.toContain('search inside it');
    expect(content).toContain('ask the user which directory to use');
  });
});

describe('searches that walk nothing', () => {
  it.each([
    ['vercel env ls | rg preview'],
    ['cat ~/.zshrc | ag alias'],
    ['cat a.txt | (rg foo)'],
    ['rg foo < notes.txt'],
    ['rg foo -'],
    ['rg --version'],
    ['rg --type-list'],
    ['fd --version'],
  ])('lets %s run without a working directory', (command) => {
    expect(detectUnboundedSearch(command)).toBeUndefined();
  });

  it('still refuses a root named after a pipe', () => {
    expect(detectUnboundedSearch('echo x | rg foo ~')?.reason).toBe('broad-root');
    expect(detectUnboundedSearch('echo x | true; rg foo')?.reason).toBe('broad-root');
  });
});

describe('buildUnboundedSearchResult', () => {
  it('names the working directory and the tools to use instead', () => {
    const result = buildUnboundedSearchResult(
      { program: 'find', reason: 'broad-root', root: '~' },
      { workingDirectory: REPO },
    );

    expect(result.success).toBe(false);
    expect(result.error.code).toBe(UNBOUNDED_SEARCH_ERROR_CODE);
    expect(result.content).toContain(`The working directory is ${REPO}`);
    expect(result.content).toContain('grepContent');
  });

  it('tells the model to ask for the directory when the run has none', () => {
    const result = buildUnboundedSearchResult({ program: 'find', reason: 'broad-root', root: '~' });

    expect(result.content).toContain('ask the user which directory to use');
  });
});
