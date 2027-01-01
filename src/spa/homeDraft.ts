// The optional Web composer lives outside React so a pending chunk or route
// fallback cannot replace a focused textarea. No draft is written to storage.
export const closeHomeDraft = () => {
  const shell = document.getElementById('home-start');
  if (!shell) return;
  const input = shell.querySelector<HTMLTextAreaElement>('#home-draft');
  if (input) input.value = '';
  shell.dispatchEvent(new Event('dismiss'));
  shell.remove();
  const root = document.getElementById('root');
  if (root) root.inert = false;
};

// Keep the only copy available for selection and guarded reload. A pending
// editor must not claim it after the route has failed.
export const recoverHomeDraft = () => {
  const shell = document.getElementById('home-start');
  if (!shell) return;
  delete shell.dataset.ready;
  shell.dataset.failed = 'true';
  shell.dispatchEvent(new Event('loaderror'));
};

export const releaseHomeDraft = () => {
  const shell = document.getElementById('home-start');
  if (!shell) return;
  if (shell.dataset.path !== location.pathname) {
    closeHomeDraft();
    return;
  }
  if (shell.dataset.failed) return;
  shell.dataset.ready = 'true';
  shell.dispatchEvent(new Event('ready'));
  return () => {
    delete shell.dataset.ready;
  };
};

// During a verified default-home redirect the router may report the old
// pathname until its loaders finish. Allow only this one pending destination.
export const followHomeRedirect = (path: string) => {
  const shell = document.getElementById('home-start');
  if (shell?.dataset.path === '/' && location.pathname === '/') {
    delete shell.dataset.ready;
    shell.dataset.destination = path;
  }
};

export const matchesHomeDraft = (shell: HTMLElement, pathname: string) => {
  if (shell.dataset.destination === pathname) {
    shell.dataset.path = pathname;
    delete shell.dataset.destination;
  }
  return shell.dataset.path === pathname;
};

export const watchHomeDraft = (accept: (input: HTMLTextAreaElement) => void) => {
  const shell = document.getElementById('home-start');
  const input = shell?.querySelector<HTMLTextAreaElement>('#home-draft');
  if (!shell || !input) return;

  let frame = 0;
  const schedule = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (
        !shell.isConnected ||
        !shell.dataset.ready ||
        input.dataset.composing ||
        shell.dataset.destination
      )
        return;
      if (shell.dataset.path !== location.pathname) return closeHomeDraft();
      accept(input);
    });
  };
  const detach = () => {
    cancelAnimationFrame(frame);
    shell.removeEventListener('dismiss', detach);
    shell.removeEventListener('ready', schedule);
    input.removeEventListener('compositionend', schedule);
  };
  shell.addEventListener('ready', schedule);
  input.addEventListener('compositionend', schedule);
  shell.addEventListener('dismiss', detach);
  schedule();
  return { detach, schedule };
};
