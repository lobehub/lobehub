// Submit a single command line. Raw newlines could answer a prompt from an
// earlier command, and raw tabs trigger completion in an interactive shell.
export const scriptInput = (shell: string, language: string, script: string) => {
  const host = shell
    .split(/[/\\]/)
    .pop()
    ?.replace(/\.exe$/i, '');
  if (!host || !['bash', 'zsh'].includes(host)) return;
  if (!['bash', 'sh', 'shell', 'zsh'].includes(language)) return;
  const source = script.replaceAll('\r\n', '\n');
  if (!source.trim() || /[\p{Cc}\p{Bidi_Control}]/u.test(source.replaceAll(/[\t\n]/g, ''))) return;
  const quoted = source
    .replaceAll('\\', '\\\\')
    .replaceAll("'", "\\'")
    .replaceAll('\n', '\\n')
    .replaceAll('\t', '\\t');
  return (language === 'shell' ? host : language) + " -c $'" + quoted + "'\r";
};
