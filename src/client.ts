const BASE = "https://api.fiken.no/api/v2";

function token(): string {
    const t = process.env.FIKEN_API_TOKEN;
    if (!t) throw new Error("FIKEN_API_TOKEN environment variable is required");
    return t;
}

export function slug(): string {
    const s = process.env.FIKEN_COMPANY_SLUG;
    if (!s) throw new Error("FIKEN_COMPANY_SLUG environment variable is required");
    return s;
}

/** Build a company-scoped path, e.g. cp('/invoices') → /companies/my-slug/invoices */
export function cp(path: string): string {
    return `/companies/${slug()}${path}`;
}

type Params = Record<string, string | number | boolean | undefined | null>;

/*
 * Fiken allows only ONE concurrent request per user; concurrent calls may return 429
 * and repeated violations can lead to a ban. MCP clients often call several tools in
 * parallel, so every request is serialized through this queue. A 429 is retried with
 * backoff (Retry-After honoured when present).
 */
let queue: Promise<unknown> = Promise.resolve();
const MAX_RETRIES = 3;

export function serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryDelayMs(r: Response, attempt: number): number {
    const ra = Number(r.headers.get("Retry-After"));
    if (Number.isFinite(ra) && ra > 0) return Math.min(ra * 1000, 30_000);
    return 500 * 2 ** attempt;
}

async function request(url: URL | string, init: RequestInit): Promise<Response> {
    return serialize(async () => {
        for (let attempt = 0; ; attempt++) {
            const r = await fetch(url, init);
            if (r.status !== 429 || attempt >= MAX_RETRIES) return r;
            await sleep(retryDelayMs(r, attempt));
        }
    });
}

async function parseMutationResponse(r: Response): Promise<unknown> {
    if (!r.ok) throw new Error(`Fiken ${r.status}: ${await r.text()}`);
    if (r.status === 204) return { success: true };
    if (r.status === 201) return { created: true, location: r.headers.get("Location") };
    try {
        return await r.json();
    } catch {
        return { success: true };
    }
}

export async function get(path: string, params?: Params): Promise<unknown> {
    const url = new URL(`${BASE}${path}`);
    if (params) {
        for (const [k, v] of Object.entries(params)) {
            if (v != null) url.searchParams.set(k, String(v));
        }
    }
    const r = await request(url, {
        headers: { Authorization: `Bearer ${token()}` },
    });
    if (!r.ok) throw new Error(`Fiken ${r.status}: ${await r.text()}`);
    return r.status === 204 ? null : r.json();
}

const FILES_PREFIX = `${BASE}/files/`;
export const MAX_FILE_BYTES = 20 * 1024 * 1024;

export interface DownloadedFile {
    bytes: Uint8Array;
    contentType: string;
    filename: string;
}

/**
 * Downloads a file (attachment / inbox document) from Fiken's file endpoint.
 * Only URLs under https://api.fiken.no/api/v2/files/ are accepted, so the API
 * token is never sent to any other host. Redirects are not followed blindly.
 */
export async function getFile(fileUrl: string): Promise<DownloadedFile> {
    let url: URL;
    try {
        url = new URL(fileUrl);
    } catch {
        throw new Error(`Invalid file URL: ${fileUrl}`);
    }
    if (!url.href.startsWith(FILES_PREFIX) || url.username || url.password) {
        throw new Error(`Only Fiken file URLs (${FILES_PREFIX}...) can be downloaded`);
    }
    const r = await request(url, {
        headers: { Authorization: `Bearer ${token()}` },
        redirect: "manual",
    });
    if (r.status >= 300 && r.status < 400) {
        // Fiken may redirect to pre-signed storage; follow once WITHOUT the token.
        const loc = r.headers.get("Location");
        if (!loc) throw new Error(`Fiken ${r.status}: redirect without Location`);
        const target = new URL(loc, url);
        if (target.protocol !== "https:") throw new Error("Refusing non-https redirect");
        const r2 = await request(target, {});
        return readFile(r2, url);
    }
    return readFile(r, url);
}

async function readFile(r: Response, original: URL): Promise<DownloadedFile> {
    if (!r.ok) throw new Error(`Fiken ${r.status}: ${await r.text()}`);
    const len = Number(r.headers.get("Content-Length"));
    if (Number.isFinite(len) && len > MAX_FILE_BYTES) {
        throw new Error(`File too large (${len} bytes, max ${MAX_FILE_BYTES})`);
    }
    const bytes = new Uint8Array(await r.arrayBuffer());
    if (bytes.byteLength > MAX_FILE_BYTES) {
        throw new Error(`File too large (${bytes.byteLength} bytes, max ${MAX_FILE_BYTES})`);
    }
    const contentType = (r.headers.get("Content-Type") ?? "application/octet-stream")
        .split(";")[0]
        .trim()
        .toLowerCase();
    const filename = decodeURIComponent(original.pathname.split("/").pop() ?? "file");
    return { bytes, contentType, filename };
}

export async function mutate(method: string, path: string, body?: unknown): Promise<unknown> {
    const r = await request(`${BASE}${path}`, {
        method,
        headers: {
            Authorization: `Bearer ${token()}`,
            "Content-Type": "application/json",
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return parseMutationResponse(r);
}

export async function uploadMultipart(
    path: string,
    params: Params | undefined,
    form: FormData,
): Promise<unknown> {
    const url = new URL(`${BASE}${path}`);
    if (params) {
        for (const [k, v] of Object.entries(params)) {
            if (v != null) url.searchParams.set(k, String(v));
        }
    }
    const r = await request(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${token()}` },
        body: form,
    });
    return parseMutationResponse(r);
}
