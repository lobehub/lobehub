export interface BusinessFileDownload {
  name: string;
  url: string;
}

/**
 * Business slot: the version of a file to download when an editor may have
 * replaced the one that was asked for. Resolves nothing by default, so the file
 * itself is downloaded.
 */
export const resolveBusinessFileDownload = async (_file: {
  fileId: string;
  name: string;
}): Promise<BusinessFileDownload | undefined> => undefined;
