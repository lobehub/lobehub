// The `next` fetch option from Next.js; fetchDataCache still honors it.
interface RequestInit {
  next?: {
    revalidate?: false | number;
    tags?: string[];
  };
}
