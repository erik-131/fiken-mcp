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

export async function renderFile(
    f: DownloadedFile,
    format: "auto" | "base64",
): Promise<{ content: Content[] }> {
    const header = `File: ${f.filename} (${f.contentType}, ${f.bytes.byteLength} bytes)`;
    const b64 = () => Buffer.from(f.bytes).toString("base64");

    if (format === "base64") {
        return { content: [{ type: "text", text: `${header}\nBase64:\n${b64()}` }] };
    }
    if (isPdf(f)) {
        const { totalPages, pages } = await pdfToText(f.bytes);
        const body = pages
            .map((t, i) => `--- Page ${i + 1}/${totalPages} ---\n${t.trim()}`)
            .join("\n\n");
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
};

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
                return await renderFile(file, p.format ?? "auto");
            } catch (e) {
                return err(e);
            }
        },
    );
}
