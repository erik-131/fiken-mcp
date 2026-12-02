import { vi, describe, it, expect, beforeAll, beforeEach } from "vitest";
import { z } from "zod";

vi.mock("../../client.js", () => ({
    get: vi.fn(),
    mutate: vi.fn(),
    uploadMultipart: vi.fn(),
    cp: vi.fn((path: string) => `/companies/test-slug${path}`),
    slug: vi.fn(() => "test-slug"),
}));

import { mutate, uploadMultipart } from "../../client.js";
import { register } from "../../tools/attachments.js";
import { createMockServer } from "../helpers.js";

const mockMutate = vi.mocked(mutate);
const mockUpload = vi.mocked(uploadMultipart);
const server = createMockServer();

beforeAll(() => register(server));
beforeEach(() => vi.clearAllMocks());

describe("fiken_add_sale_attachment", () => {
    it("attaches an inbox document to a sale via query param", async () => {
        mockUpload.mockResolvedValue({ created: true });
        const r = await server.getHandler("fiken_add_sale_attachment")({
            saleId: 5,
            inboxDocumentId: 15986457347,
        });
        expect(r.isError).toBeUndefined();
        const [path, params, form] = mockUpload.mock.calls[0];
        expect(path).toBe("/companies/test-slug/sales/5/attachments");
        expect(params).toEqual({
            inboxDocumentId: 15986457347,
            attachToSale: true,
            attachToPayment: undefined,
        });
        expect([...(form as FormData).keys()]).toEqual([]);
    });

    it("uploads a base64 file", async () => {
        mockUpload.mockResolvedValue({ created: true });
        await server.getHandler("fiken_add_sale_attachment")({
            saleId: 5,
            fileBase64: Buffer.from("pdf").toString("base64"),
            filename: "a.pdf",
        });
        const [, , form] = mockUpload.mock.calls[0];
        expect((form as FormData).get("filename")).toBe("a.pdf");
    });

    it("rejects zero or multiple sources", async () => {
        const none = await server.getHandler("fiken_add_sale_attachment")({ saleId: 5 });
        expect(none.isError).toBe(true);
        const two = await server.getHandler("fiken_add_sale_attachment")({
            saleId: 5,
            inboxDocumentId: 1,
            fileBase64: "AA==",
            filename: "a.pdf",
        });
        expect(two.isError).toBe(true);
        expect(mockUpload).not.toHaveBeenCalled();
    });
});

describe("fiken_add_journal_entry_attachment", () => {
    it("attaches an inbox document to a journal entry", async () => {
        mockUpload.mockResolvedValue({ created: true });
        await server.getHandler("fiken_add_journal_entry_attachment")({
            journalEntryId: 7,
            inboxDocumentId: 3,
        });
        const [path, params] = mockUpload.mock.calls[0];
        expect(path).toBe("/companies/test-slug/journalEntries/7/attachments");
        expect(params).toEqual({ inboxDocumentId: 3 });
    });
});

describe("fiken_settle_sale", () => {
    it("PATCHes /settled with settledDate", async () => {
        mockMutate.mockResolvedValue({ success: true });
        await server.getHandler("fiken_settle_sale")({ saleId: 5, settledDate: "2026-12-01" });
        expect(mockMutate).toHaveBeenCalledWith(
            "PATCH",
            "/companies/test-slug/sales/5/settled?settledDate=2026-12-01",
        );
    });
});

describe("fiken_write_off_sale", () => {
    it("PATCHes /writeOff with body", async () => {
        mockMutate.mockResolvedValue({ success: true });
        await server.getHandler("fiken_write_off_sale")({
            saleId: 5,
            type: "DEEMED_IRRECOVERABLE",
            date: "2026-12-01",
            comment: "Avskrevet egenandel",
        });
        expect(mockMutate).toHaveBeenCalledWith("PATCH", "/companies/test-slug/sales/5/writeOff", {
            type: "DEEMED_IRRECOVERABLE",
            date: "2026-12-01",
            comment: "Avskrevet egenandel",
        });
    });

    it("rejects invalid type", async () => {
        const r = await server.getHandler("fiken_write_off_sale")({
            saleId: 5,
            type: "NOPE",
            date: "2026-12-01",
        });
        expect(r.isError).toBe(true);
    });
});

describe("schemas are plain objects (publishable JSON schema)", () => {
    it("all tools use ZodObject input schemas", () => {
        const schemas: unknown[] = [];
        register({
            registerTool: (_n: string, cfg: { inputSchema: unknown }) =>
                schemas.push(cfg.inputSchema),
        } as never);
        expect(schemas.length).toBe(4);
        for (const s of schemas) expect(s).toBeInstanceOf(z.ZodObject);
    });
});
