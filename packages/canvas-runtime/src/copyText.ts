export const copyText = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const scrollX = window.scrollX;
    const scrollY = window.scrollY;
    const textArea = document.createElement('textarea');
    textArea.value = text;
    textArea.setAttribute('readonly', '');
    textArea.style.position = 'fixed';
    textArea.style.top = '0';
    textArea.style.left = '0';
    textArea.style.opacity = '0';
    textArea.style.pointerEvents = 'none';
    document.body.append(textArea);
    textArea.focus({ preventScroll: true });
    textArea.select();
    document.execCommand('copy');
    textArea.remove();
    window.scrollTo(scrollX, scrollY);
  }
};
