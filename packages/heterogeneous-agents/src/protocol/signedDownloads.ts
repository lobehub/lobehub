// Diagnostic text and tool arguments may echo an attachment download link.
const downloadSignature =
  /[?&](?:x-amz-(?:signature|security-token)|x-goog-signature|signature|sig)=/i;
export function redactSignedDownloads(value: string, replacement: string) {
  return value.replaceAll(/https?:\/\/[^\s"'<>]+/gi, (url) =>
    downloadSignature.test(url) ? replacement : url,
  );
}
