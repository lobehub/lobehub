import { toPlainRequest } from '@/libs/next/plainRequest';
import app from '@/server/router-hono/trpc/lambda';

const handler = (request: Request) => app.fetch(toPlainRequest(request));

export { handler as GET, handler as POST };
