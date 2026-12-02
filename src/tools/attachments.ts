import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { cp, mutate, uploadMultipart } from "../client.js";

const W = { annotations: { readOnlyHint: false } } as const;

function ok(data: unknown) {
    return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}
function err(e: unknown) {
    return {
        content: [
            { type: "text" as const, text: `Error: ${e instanceof Error ? e.message : String(e)}` },
        ],
        isError: true as const,
    };
}

/** Shared source fields for attachment uploads. Plain shape (no superRefine) so the
 *  MCP SDK can publish a proper JSON schema; validation happens in resolveSource(). */
export const attachmentSourceShape = {
    inboxDocumentId: z
        .number()
        .int()
        .optional()
        .describe(
            "Attach an existing inbox document (from fiken_list_inbox) instead of uploading a file. Fiken moves it out of the inbox.",
        ),
    filePath: z.string().optional().describe("Local path to the file on this machine"),
    fileBase64: z.string().optional().describe("Base64-encoded file contents"),
    filename: z
        .string()
        .optional()
        .describe(
            "Filename (.png, .jpeg, .jpg, .gif or .pdf). Required with fileBase64; defaults to the basename of filePath",
        ),
};

type Source = {
    inboxDocumentId?: number;
    filePath?: string;
    fileBase64?: string;
    filename?: string;
};

export function assertSupportedAttachmentFilename(filename: string) {
    if (!/\.(png|jpe?g|gif|pdf)$/i.test(filename)) {
        throw new Error("filename must end with .png, .jpeg, .jpg, .gif, or .pdf");
    }
}

/** Builds query params + multipart body for Fiken's attachment endpoints. */
export async function resolveSource(
    s: Source,
): Promise<{ params: Record<string, number | undefined>; form: FormData }> {
    const given = [s.inboxDocumentId != null, !!s.filePath, !!s.fileBase64].filter(Boolean);
    if (given.length !== 1) {
        throw new Error("Provide exactly one of inboxDocumentId, filePath or fileBase64");
    }
    const form = new FormData();
    if (s.inboxDocumentId != null) {
        return { params: { inboxDocumentId: s.inboxDocumentId }, form };
    }
    if (s.fileBase64 && !s.filename) throw new Error("filename is required when using fileBase64");
    const filename = s.filename ?? basename(s.filePath!);
    assertSupportedAttachmentFilename(filename);
    const bytes = s.fileBase64 ? Buffer.from(s.fileBase64, "base64") : await readFile(s.filePath!);
    form.append("filename", filename);
    form.append("file", new Blob([bytes]), filename);
    return { params: {}, form };
}

const saleAttachmentSchema = z.object({
    saleId: z.number().int(),
    ...attachmentSourceShape,
    attachToSale: z
        .boolean()
        .optional()
        .describe("Attach to the sale itself (default true when attachToPayment is not set)"),
    attachToPayment: z.boolean().optional().describe("Attach to the payment"),
});

const journalAttachmentSchema = z.object({
    journalEntryId: z.number().int().describe("Journal entry ID (from fiken_list_journal_entries)"),
    ...attachmentSourceShape,
});

const writeOffSchema = z.object({
    saleId: z.number().int(),
    type: z
        .enum([
            "OVERDUE_6_MONTHS",
            "COLLECTION_FAILED",
            "CUSTOMER_BANKRUPTCY",
            "DEEMED_IRRECOVERABLE",
        ])
        .describe(
            "Reason (tapsføring): OVERDUE_6_MONTHS, COLLECTION_FAILED, CUSTOMER_BANKRUPTCY or DEEMED_IRRECOVERABLE",
        ),
    date: z.string().describe("Write-off date YYYY-MM-DD; must be after the sale date"),
    comment: z.string().max(200).optional(),
});

export function register(server: McpServer) {
    server.registerTool(
        "fiken_add_sale_attachment",
        {
            ...W,
            description:
                "Adds an attachment (documentation) to a sale: either an existing inbox document (inboxDocumentId) or an uploaded file (filePath / fileBase64)",
            inputSchema: saleAttachmentSchema,
        },
        async (raw) => {
            try {
                const p = saleAttachmentSchema.parse(raw);
                const { params, form } = await resolveSource(p);
                const attachToSale = p.attachToSale ?? (p.attachToPayment ? undefined : true);
                if (!attachToSale && !p.attachToPayment) {
                    throw new Error("At least one of attachToSale or attachToPayment must be true");
                }
                return ok(
                    await uploadMultipart(
                        cp(`/sales/${p.saleId}/attachments`),
                        { ...params, attachToSale, attachToPayment: p.attachToPayment },
                        form,
                    ),
                );
            } catch (e) {
                return err(e);
            }
        },
    );

    server.registerTool(
        "fiken_add_journal_entry_attachment",
        {
            ...W,
            description:
                "Adds an attachment to a general journal entry (fri postering): an existing inbox document (inboxDocumentId) or an uploaded file",
            inputSchema: journalAttachmentSchema,
        },
        async (raw) => {
            try {
                const p = journalAttachmentSchema.parse(raw);
                const { params, form } = await resolveSource(p);
                return ok(
                    await uploadMultipart(
                        cp(`/journalEntries/${p.journalEntryId}/attachments`),
                        params,
                        form,
                    ),
                );
            } catch (e) {
                return err(e);
            }
        },
    );

    server.registerTool(
        "fiken_settle_sale",
        {
            ...W,
            description:
                'Marks a sale as settled without (further) payment — "sett til oppgjort uten betaling". Sending a new date changes the settled date.',
            inputSchema: z.object({
                saleId: z.number().int(),
                settledDate: z.string().describe("YYYY-MM-DD"),
            }),
        },
        async ({ saleId, settledDate }) => {
            try {
                const q = new URLSearchParams({ settledDate }).toString();
                return ok(await mutate("PATCH", cp(`/sales/${saleId}/settled?${q}`)));
            } catch (e) {
                return err(e);
            }
        },
    );

    server.registerTool(
        "fiken_write_off_sale",
        {
            ...W,
            description:
                "Registers a loss on a sale's outstanding balance (tapsføring / tap på krav). The sale must be unsettled, not a cash sale, and have an outstanding balance; date must be after the sale date.",
            inputSchema: writeOffSchema,
        },
        async (raw) => {
            try {
                const { saleId, ...body } = writeOffSchema.parse(raw);
                return ok(await mutate("PATCH", cp(`/sales/${saleId}/writeOff`), body));
            } catch (e) {
                return err(e);
            }
        },
    );
}
