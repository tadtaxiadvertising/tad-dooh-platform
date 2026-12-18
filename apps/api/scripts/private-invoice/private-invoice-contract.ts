// Isolated candidate. Principal must originate from verified server authentication.
export interface Dependencies {
  principal: { role: string; entityId?: string } | null;
  advertiserId: string;
  invoiceId: string;
  storageOrigin: string;
  repository: {
    findOwned(q: { advertiserId: string; invoiceId: string }): Promise<{
      id: string;
      advertiserId: string;
      documentPath: string | null;
      documentStatus: string | null;
      documentSha256: string | null;
    } | null>;
  };
  storage: {
    getBucket(id: string): Promise<{ id: string; public: boolean } | null>;
    sign(bucket: string, path: string, ttl: number): Promise<unknown>;
  };
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function deny(): never {
  throw new Error("INVOICE_DOCUMENT_UNAVAILABLE");
}
async function guarded<T>(operation: () => T | Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch {
    return deny();
  }
}
export async function issueDownload({
  principal,
  advertiserId,
  invoiceId,
  storageOrigin,
  repository,
  storage,
}: Dependencies): Promise<string> {
  if (
    typeof advertiserId !== "string" ||
    typeof invoiceId !== "string" ||
    !UUID.test(advertiserId) ||
    !UUID.test(invoiceId)
  )
    deny();
  if (principal?.role !== "ADVERTISER" || principal.entityId !== advertiserId)
    deny();
  const origin = await guarded(() => new URL(storageOrigin));
  if (
    origin.protocol !== "https:" ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  )
    deny();
  const invoice = await guarded(() =>
    repository.findOwned({ advertiserId, invoiceId }),
  );
  const path = `${advertiserId}/${invoiceId}.pdf`;
  if (
    !invoice ||
    invoice.id !== invoiceId ||
    invoice.advertiserId !== advertiserId ||
    invoice.documentPath !== path ||
    invoice.documentStatus !== "READY" ||
    typeof invoice.documentSha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(invoice.documentSha256)
  )
    deny();
  const bucket = await guarded(() => storage.getBucket("invoices"));
  if (bucket?.id !== "invoices" || bucket.public !== false) deny();
  const signed = await guarded(() => storage.sign("invoices", path, 60));
  if (typeof signed !== "string") deny();
  const url = await guarded(() => new URL(signed));
  if (
    url.origin !== origin.origin ||
    url.username ||
    url.password ||
    url.hash ||
    url.pathname !== `/storage/v1/object/sign/invoices/${path}` ||
    url.searchParams.getAll("token").length !== 1 ||
    !url.searchParams.get("token") ||
    Array.from(url.searchParams.keys()).length !== 1
  )
    deny();
  return signed;
}
