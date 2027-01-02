const writePng = async (png: Promise<Blob>) => {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    throw new Error('Image clipboard access is unavailable');
  }

  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
};

export const copyImageToClipboard = async (imageUrl: string | Promise<string>) => {
  // Start the write during the click, while the browser still grants clipboard access.
  const png = Promise.resolve(imageUrl).then(async (url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error('Failed to load clipboard image');
    return response.blob();
  });

  // Observe both promises even if the browser rejects the write before consuming the image.
  await Promise.all([png, writePng(png)]);
};
