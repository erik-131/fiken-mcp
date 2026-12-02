import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { get, mutate, cp, uploadMultipart } from "../client.js";

const R = { annotations: { readOnlyHint: true } } as const;
const W = { annotations: { readOnlyHint: false } } as const;
const D = { annotations: { readOnlyHint: false, destructiveHint: true } } as const;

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

const inboxUploadSchema = z
    .object({
        filename: z
            .string()
            .optional()
            .describe(
                "Filename incl. extension (.pdf, .png, .jpg, .jpeg, .gif). Required with fileBase64; defaults to the basename of filePath",
            ),
        filePath: z.string().optional().describe("Local path to the file on this machine"),
        fileBase64: z.string().optional().describe("Base64-encoded file contents"),
        name: z
            .string()
            .optional()
            .describe("Display name of the inbox document; defaults to filename"),
        description: z.string().optional().describe("Optional description"),
    })
    .superRefine((v, ctx) => {
        if (!v.filePath === !v.fileBase64) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: "Provide exactly one of filePath or fileBase64",
            });
        }
        if (v.fileBase64 && !v.filename) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: "filename is required when using fileBase64",
            });
        }
    });

const productBody = z.object({
    name: z.string(),
    productNumber: z.string().optional().describe("Varenummer"),
    note: z.string().max(200).optional(),
    unitPrice: z.number().int().optional().describe("Unit price excl. VAT in øre (NOK cents)"),
    costPrice: z.number().int().optional().describe("Cost price in øre"),
    stock: z.number().optional(),
    incomeAccount: z.string().describe('Income account, e.g. "3000"'),
    vatType: z.string().describe('VAT type, e.g. "HIGH", "MEDIUM", "LOW", "EXEMPT", "OUTSIDE"'),
    active: z.boolean(),
});

const paging = z.object({
    page: z.number().int().optional(),
    pageSize: z.number().int().optional(),
});

export function register(server: McpServer) {
    // Products / reports
    server.registerTool(
        "fiken_create_product_sales_report",
        {
            ...W,
            description: "Creates a product sales report for a date range",
            inputSchema: z.object({
                from: z.string().describe("Start date YYYY-MM-DD"),
                to: z.string().describe("End date YYYY-MM-DD"),
                includeZeroValues: z
                    .boolean()
                    .optional()
                    .describe("Include products with zero sales"),
                projectId: z.number().int().optional(),
            }),
        },
        async (body) => {
            try {
                return ok(await mutate("POST", cp("/products/salesReport"), body));
            } catch (e) {
                return err(e);
            }
        },
    );

    // Projects
    server.registerTool(
        "fiken_list_projects",
        {
            ...R,
            description: "Returns all projects for the company",
            inputSchema: z.object({
                ...paging.shape,
                completed: z.boolean().optional(),
            }),
        },
        async (p) => {
            try {
                return ok(await get(cp("/projects"), p));
            } catch (e) {
                return err(e);
            }
        },
    );

    // Time entries
    server.registerTool(
        "fiken_list_time_entries",
        {
            ...R,
            description: "Returns time entries for the company",
            inputSchema: z.object({
                ...paging.shape,
                startDate: z.string().optional().describe("YYYY-MM-DD"),
                endDate: z.string().optional().describe("YYYY-MM-DD"),
                projectId: z.number().int().optional(),
                userId: z.number().int().optional(),
                activityId: z.number().int().optional(),
            }),
        },
        async (p) => {
            try {
                return ok(await get(cp("/timeEntries"), p));
            } catch (e) {
                return err(e);
            }
        },
    );

    // Activities
    server.registerTool(
        "fiken_list_activities",
        {
            ...R,
            description: "Returns all activity types for the company",
            inputSchema: paging,
        },
        async (p) => {
            try {
                return ok(await get(cp("/activities"), p));
            } catch (e) {
                return err(e);
            }
        },
    );

    // Time users
    server.registerTool(
        "fiken_list_time_users",
        {
            ...R,
            description: "Returns all time-tracking users for the company",
            inputSchema: paging,
        },
        async (p) => {
            try {
                return ok(await get(cp("/timeUsers"), p));
            } catch (e) {
                return err(e);
            }
        },
    );

    // Inbox
    server.registerTool(
        "fiken_list_inbox",
        {
            ...R,
            description: "Returns incoming documents in the company inbox",
            inputSchema: z.object({
                ...paging.shape,
                sortBy: z.string().optional().describe('e.g. "createdDate desc"'),
                name: z.string().optional(),
                description: z.string().optional(),
                status: z.string().optional().describe('e.g. "new", "approved"'),
            }),
        },
        async (p) => {
            try {
                return ok(await get(cp("/inbox"), p));
            } catch (e) {
                return err(e);
            }
        },
    );

    server.registerTool(
        "fiken_get_inbox_document",
        {
            ...R,
            description: "Returns a single inbox document",
            inputSchema: z.object({ inboxDocumentId: z.number().int() }),
        },
        async ({ inboxDocumentId }) => {
            try {
                return ok(await get(cp(`/inbox/${inboxDocumentId}`)));
            } catch (e) {
                return err(e);
            }
        },
    );

    server.registerTool(
        "fiken_upload_inbox_document",
        {
            ...W,
            description:
                "Uploads a document (receipt/invoice as PDF or image) to the company inbox in Fiken, where it can later be booked",
            inputSchema: inboxUploadSchema,
        },
        async (raw) => {
            try {
                const { filename, filePath, fileBase64, name, description } =
                    inboxUploadSchema.parse(raw);
                const resolvedFilename = filename ?? basename(filePath!);
                if (!/\.(png|jpe?g|gif|pdf)$/i.test(resolvedFilename)) {
                    throw new Error("filename must end with .png, .jpeg, .jpg, .gif, or .pdf");
                }
                const bytes =
                    fileBase64 !== undefined
                        ? Buffer.from(fileBase64, "base64")
                        : await readFile(filePath!);
                const form = new FormData();
                form.append("name", name ?? resolvedFilename);
                form.append("filename", resolvedFilename);
                if (description) form.append("description", description);
                form.append("file", new Blob([bytes]), resolvedFilename);
                return ok(await uploadMultipart(cp("/inbox"), undefined, form));
            } catch (e) {
                return err(e);
            }
        },
    );

    server.registerTool(
        "fiken_delete_inbox_document",
        {
            ...D,
            description: "Deletes a document from the company inbox",
            inputSchema: z.object({ inboxDocumentId: z.number().int() }),
        },
        async ({ inboxDocumentId }) => {
            try {
                return ok(await mutate("DELETE", cp(`/inbox/${inboxDocumentId}`)));
            } catch (e) {
                return err(e);
            }
        },
    );

    // Products
    server.registerTool(
        "fiken_list_products",
        {
            ...R,
            description: "Returns products for the company",
            inputSchema: z.object({
                ...paging.shape,
                name: z.string().optional().describe("Exact product name"),
                productNumber: z.string().optional(),
                active: z.boolean().optional(),
                lastModifiedGe: z.string().optional().describe("YYYY-MM-DD"),
            }),
        },
        async (p) => {
            try {
                return ok(await get(cp("/products"), p));
            } catch (e) {
                return err(e);
            }
        },
    );

    server.registerTool(
        "fiken_get_product",
        {
            ...R,
            description: "Returns a single product",
            inputSchema: z.object({ productId: z.number().int() }),
        },
        async ({ productId }) => {
            try {
                return ok(await get(cp(`/products/${productId}`)));
            } catch (e) {
                return err(e);
            }
        },
    );

    server.registerTool(
        "fiken_create_product",
        {
            ...W,
            description: "Creates a product. Prices are in øre (NOK cents)",
            inputSchema: productBody,
        },
        async (body) => {
            try {
                return ok(await mutate("POST", cp("/products"), body));
            } catch (e) {
                return err(e);
            }
        },
    );

    server.registerTool(
        "fiken_update_product",
        {
            ...W,
            description: "Updates (replaces) a product. Prices are in øre (NOK cents)",
            inputSchema: productBody.extend({ productId: z.number().int() }),
        },
        async ({ productId, ...body }) => {
            try {
                return ok(await mutate("PUT", cp(`/products/${productId}`), body));
            } catch (e) {
                return err(e);
            }
        },
    );
}
