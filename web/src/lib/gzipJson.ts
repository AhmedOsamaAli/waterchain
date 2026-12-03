/**
 * Shared streaming gzip/JSON fetcher for browser main thread and Dedicated Web Workers.
 * Uses native `DecompressionStream("gzip")` directly off `response.body` so large gzipped
 * artifacts decode incrementally without 3x intermediate ArrayBuffer copies, while staying
 * resilient if a CDN/proxy already sets `Content-Encoding: gzip` or serves plain JSON.
 */
export async function fetchGzipJson<T = any>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, init);
  if (!resp.ok) throw new Error(`HTTP ${resp.status} loading ${url}`);

  const enc = (resp.headers.get("content-encoding") || "").toLowerCase();
  if (enc.includes("gzip")) {
    return (await resp.json()) as T;
  }

  if (resp.body && typeof DecompressionStream !== "undefined") {
    const reader = resp.body.getReader();
    const first = await reader.read();
    if (first.done || !first.value) return {} as T;
    const head = first.value;
    const isGzip = head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b;
    const replay = new ReadableStream<BufferSource>({
      start(ctrl) {
        ctrl.enqueue(head);
      },
      async pull(ctrl) {
        const next = await reader.read();
        if (next.done) ctrl.close();
        else ctrl.enqueue(next.value);
      },
      cancel() {
        reader.cancel().catch(() => {});
      },
    });
    const outStream = isGzip ? replay.pipeThrough(new DecompressionStream("gzip")) : replay;
    return (await new Response(outStream).json()) as T;
  }

  const bytes = new Uint8Array(await resp.arrayBuffer());
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b && typeof DecompressionStream !== "undefined") {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return (await new Response(stream).json()) as T;
  }
  return JSON.parse(new TextDecoder("utf-8").decode(bytes)) as T;
}
