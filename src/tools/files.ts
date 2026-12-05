import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { extractText, getDocumentProxy } from "unpdf";
import { get, getFile, cp, type DownloadedFile } from "../client.js";

const R = { annotations: { readOnlyHint: true } } as const;

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

function err(e: unknown) {
    return {
        content: [
            { type: "text" as const, text: `Error: ${e instanceof Error ? e.message : String(e)}` },
        ],
        isError: true as const,
    };
}

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

function isPdf(f: DownloadedFile): boolean {
    if (f.contentType === "application/pdf") return true;
    const b = f.bytes;
    // "%PDF" magic bytes
    return b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46;
}

function imageMime(f: DownloadedFile): string | undefined {
    if (IMAGE_TYPES.has(f.contentType)) return f.contentType;
    const b = f.bytes;
    if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
    const ext = f.filename.toLowerCase().split(".").pop();
    if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
    if (ext === "png") return "image/png";
    if (ext === "gif") return "image/gif";
    return undefined;
}

export async function pdfToText(
    bytes: Uint8Array,
): Promise<{ totalPages: number; pages: string[] }> {
    // pdf.js may detach the buffer it is given, so hand it a copy.
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const { totalPages, text } = await extractText(pdf, { mergePages: false });
    return { totalPages, pages: text as string[] };
}

/** Parses a page selection such as "1", "1-3" or "1,3,5-6" into a set of 1-based page numbers. */
export function parsePages(spec: string | undefined, totalPages: number): Set<number> | undefined {
    if (spec == null || spec.trim() === "") return undefined;
    const out = new Set<number>();
    for (const part of spec.split(",")) {
        const m = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
        if (!m) throw new Error(`Invalid pages value "${spec}". Use e.g. "1", "1-3" or "1,3"`);
        const from = Number(m[1]);
        const to = m[2] ? Number(m[2]) : from;
        if (from < 1 || to < from) throw new Error(`Invalid page range "${part.trim()}"`);
        for (let n = from; n <= Math.min(to, totalPages); n++) out.add(n);
    }
    return out;
}

export interface RenderOptions {
    /** Page selection for PDFs, e.g. "1" or "1-2". Default: all pages. */
    pages?: string;
    /** Truncate extracted PDF text to this many characters. */
    maxChars?: number;
}

export async function renderFile(
    f: DownloadedFile,
    format: "auto" | "base64",
    opts: RenderOptions = {},
): Promise<{ content: Content[] }> {
    const header = `File: ${f.filename} (${f.contentType}, ${f.bytes.byteLength} bytes)`;
    const b64 = () => Buffer.from(f.bytes).toString("base64");

    if (format === "base64") {
        return { content: [{ type: "text", text: `${header}\nBase64:\n${b64()}` }] };
    }
    if (isPdf(f)) {
        const { totalPages, pages } = await pdfToText(f.bytes);
        const wanted = parsePages(opts.pages, totalPages);
        let body = pages
            .map((t, i) => ({ t, n: i + 1 }))
            .filter(({ n }) => !wanted || wanted.has(n))
            .map(({ t, n }) => `--- Page ${n}/${totalPages} ---\n${t.trim()}`)
            .join("\n\n");
        if (opts.maxChars != null && body.length > opts.maxChars) {
            body = `${body.slice(0, opts.maxChars)}\n[truncated at ${opts.maxChars} characters]`;
        }
        const empty = pages.every((t) => !t.trim());
        return {
            content: [
                {
                    type: "text",
                    text: empty
                        ? `${header}\nPDF has no extractable text (probably scanned). Call again with format="base64" to get the raw file.`
                        : `${header}\n\n${body}`,
                },
            ],
        };
    }
    const mime = imageMime(f);
    if (mime) {
        return {
            content: [
                { type: "text", text: header },
                { type: "image", data: b64(), mimeType: mime },
            ],
        };
    }
    return {
        content: [
            {
                type: "text",
                text: `${header}\nUnsupported type for text extraction. Call again with format="base64" to get the raw file.`,
            },
        ],
    };
}

const fileShape = {
    inboxDocumentId: z
        .number()
        .int()
        .optional()
        .describe("ID of an inbox document (from fiken_list_inbox)"),
    url: z
        .string()
        .optional()
        .describe(
            "A Fiken file URL (documentUrl / downloadUrl starting with https://api.fiken.no/api/v2/files/) from an inbox document or an attachment on a sale, purchase or journal entry",
        ),
    format: z
        .enum(["auto", "base64"])
        .optional()
        .describe(
            "auto (default): PDF → extracted text per page, image → image content. base64: raw file as base64 text",
        ),
    pages: z
        .string()
        .optional()
        .describe('PDF only: pages to return, e.g. "1", "1-2" or "1,3". Default: all pages'),
    maxChars: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("PDF only: truncate the extracted text to this many characters"),
};

const MAX_BATCH = 40;

const filesShape = {
    inboxDocumentIds: z
        .array(z.number().int())
        .min(1)
        .max(MAX_BATCH)
        .describe(`IDs of inbox documents to read (max ${MAX_BATCH} per call)`),
    pages: z
        .string()
        .optional()
        .describe(
            'Pages to return from each PDF, e.g. "1" (default) or "1-2". Use "all" for every page',
        ),
    maxCharsPerFile: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Truncate each document's text to this many characters (default 1500)"),
};
const filesSchema = z.object(filesShape);

// NB: inputSchema must stay a plain z.object (no .superRefine): the MCP SDK cannot
// derive a JSON schema from ZodEffects and would advertise an empty schema, so
// clients send numbers as strings. The either/or check is done in the handler.
const fileSchema = z.object(fileShape);

export function register(server: McpServer) {
    server.registerTool(
        "fiken_get_file",
        {
            ...R,
            description:
                "Downloads and reads the CONTENT of a file stored in Fiken: an inbox document (by inboxDocumentId) or any attachment (by its documentUrl/downloadUrl). PDFs are returned as extracted text per page, images as image content. Read-only.",
            inputSchema: fileSchema,
        },
        async (raw) => {
            try {
                const p = fileSchema.parse(raw);
                if ((p.inboxDocumentId == null) === (p.url == null)) {
                    throw new Error("Provide exactly one of inboxDocumentId or url");
                }
                let url = p.url;
                if (p.inboxDocumentId != null) {
                    const doc = (await get(cp(`/inbox/${p.inboxDocumentId}`))) as {
                        documentUrl?: string;
                    };
                    if (!doc?.documentUrl) throw new Error("Inbox document has no documentUrl");
                    url = doc.documentUrl;
                }
                const file = await getFile(url!);
                return await renderFile(file, p.format ?? "auto", {
                    pages: p.pages,
                    maxChars: p.maxChars,
                });
            } catch (e) {
                return err(e);
            }
        },
    );

    server.registerTool(
        "fiken_get_files",
        {
            ...R,
            description:
                "Reads the text of SEVERAL inbox PDFs in one call (default: page 1 of each, max 1500 characters per file). Use for bulk reading of similar documents such as settlement or balance reports. Images and scanned PDFs are only listed; read those one at a time with fiken_get_file. Read-only.",
            inputSchema: filesSchema,
        },
        async (raw) => {
            try {
                const p = filesSchema.parse(raw);
                const pages = p.pages === "all" ? undefined : (p.pages ?? "1");
                const maxChars = p.maxCharsPerFile ?? 1500;
                const parts: string[] = [];
                for (const id of p.inboxDocumentIds) {
                    try {
                        const doc = (await get(cp(`/inbox/${id}`))) as { documentUrl?: string };
                        if (!doc?.documentUrl) throw new Error("no documentUrl");
                        const file = await getFile(doc.documentUrl);
                        if (!isPdf(file)) {
                            parts.push(
                                `=== ${id} | ${file.filename} ===\n(${file.contentType}: not a PDF, use fiken_get_file)`,
                            );
                            continue;
                        }
                        const rendered = await renderFile(file, "auto", { pages, maxChars });
                        const text = (rendered.content[0] as { text: string }).text
                            .split("\n")
                            .slice(1)
                            .join("\n")
                            .trim();
                        parts.push(`=== ${id} | ${file.filename} ===\n${text}`);
                    } catch (e) {
                        parts.push(
                            `=== ${id} ===\nError: ${e instanceof Error ? e.message : String(e)}`,
                        );
                    }
                }
                return { content: [{ type: "text" as const, text: parts.join("\n\n") }] };
            } catch (e) {
                return err(e);
            }
        },
    );
}
