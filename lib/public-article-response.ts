// Keep pending reads closed. A client may try again after the next scheduled
// metadata pass. Do not substitute an older release or cache this response.
const pending = new Set([
  "e2e.public_metadata_pending",
  "e2e.public_metadata_changed",
  "e2e.public_projection_pending",
  "e2e.public_generation_changed",
]);

export async function readPublicArticle<T>(read: () => Promise<T>): Promise<T | Response> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof Error) || !pending.has(error.message)) throw error;
    return Response.json({ error: "Article verification pending" }, {
      status: 503,
      headers: { "Cache-Control": "no-store", "Retry-After": "60" },
    });
  }
}
