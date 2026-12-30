import pkg from '../../../../../../package.json';

export interface VersionResponseData {
  version: string;
}

export async function GET() {
  return Response.json({
    version: pkg.version,
  } satisfies VersionResponseData);
}
