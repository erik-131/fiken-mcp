import { vi, describe, it, expect, beforeAll, beforeEach } from "vitest";

vi.mock("../../client.js", () => ({
    get: vi.fn(),
    mutate: vi.fn(),
    uploadMultipart: vi.fn(),
    cp: vi.fn((path: string) => `/companies/test-slug${path}`),
    slug: vi.fn(() => "test-slug"),
}));

import { get, mutate, uploadMultipart } from "../../client.js";
import { register } from "../../tools/misc.js";
import { createMockServer } from "../helpers.js";

const mockGet = vi.mocked(get);
const mockMutate = vi.mocked(mutate);
const mockUpload = vi.mocked(uploadMultipart);
const server = createMockServer();

beforeAll(() => {
    register(server);
});
beforeEach(() => {
    vi.clearAllMocks();
});

describe("fiken_create_product_sales_report", () => {
    it("calls POST /products/salesReport with body", async () => {
        const data = [{ productId: 1, totalSold: 5 }];
        mockMutate.mockResolvedValue(data);
        const body = { from: "2024-01-01", to: "2024-12-31", includeZeroValues: false };
        const result = await server.getHandler("fiken_create_product_sales_report")(body);
        expect(mockMutate).toHaveBeenCalledWith(
            "POST",
            "/companies/test-slug/products/salesReport",
            body,
        );
        expect(result.content[0].text).toBe(JSON.stringify(data, null, 2));
    });

    it("returns error on failure", async () => {
        mockMutate.mockRejectedValue(new Error("Fiken 400: Bad Request"));
        const result = await server.getHandler("fiken_create_product_sales_report")({
            from: "2024-01-01",
            to: "2024-12-31",
        });
        expect(result.isError).toBe(true);
    });

    it("handles non-Error thrown values", async () => {
        mockMutate.mockRejectedValue("quota exceeded");
        const result = await server.getHandler("fiken_create_product_sales_report")({
            from: "2024-01-01",
            to: "2024-12-31",
        });
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toBe("Error: quota exceeded");
    });
});

describe("fiken_list_projects", () => {
    it("calls GET /projects with params", async () => {
        const data = [{ projectId: 1, name: "Project Alpha" }];
        mockGet.mockResolvedValue(data);
        const params = { page: 0, pageSize: 10, completed: false };
        const result = await server.getHandler("fiken_list_projects")(params);
        expect(mockGet).toHaveBeenCalledWith("/companies/test-slug/projects", params);
        expect(result.content[0].text).toBe(JSON.stringify(data, null, 2));
    });

    it("returns error on failure", async () => {
        mockGet.mockRejectedValue(new Error("Fiken 401: Unauthorized"));
        const result = await server.getHandler("fiken_list_projects")({});
        expect(result.isError).toBe(true);
    });
});

describe("fiken_list_time_entries", () => {
    it("calls GET /timeEntries with filters", async () => {
        const data = [{ timeEntryId: 1, hours: 8 }];
        mockGet.mockResolvedValue(data);
        const params = {
            page: 0,
            pageSize: 50,
            startDate: "2024-01-01",
            endDate: "2024-01-31",
            projectId: 5,
            userId: 2,
        };
        const result = await server.getHandler("fiken_list_time_entries")(params);
        expect(mockGet).toHaveBeenCalledWith("/companies/test-slug/timeEntries", params);
        expect(result.content[0].text).toBe(JSON.stringify(data, null, 2));
    });

    it("returns error on failure", async () => {
        mockGet.mockRejectedValue(new Error("Fiken 401: Unauthorized"));
        const result = await server.getHandler("fiken_list_time_entries")({});
        expect(result.isError).toBe(true);
    });
});

describe("fiken_list_activities", () => {
    it("calls GET /activities with params", async () => {
        const data = [{ activityId: 1, name: "Development" }];
        mockGet.mockResolvedValue(data);
        const params = { page: 0, pageSize: 25 };
        const result = await server.getHandler("fiken_list_activities")(params);
        expect(mockGet).toHaveBeenCalledWith("/companies/test-slug/activities", params);
        expect(result.content[0].text).toBe(JSON.stringify(data, null, 2));
    });

    it("returns error on failure", async () => {
        mockGet.mockRejectedValue(new Error("Fiken 401: Unauthorized"));
        const result = await server.getHandler("fiken_list_activities")({});
        expect(result.isError).toBe(true);
    });
});

describe("fiken_list_time_users", () => {
    it("calls GET /timeUsers with params", async () => {
        const data = [{ userId: 1, name: "Alice" }];
        mockGet.mockResolvedValue(data);
        const params = { page: 0, pageSize: 25 };
        const result = await server.getHandler("fiken_list_time_users")(params);
        expect(mockGet).toHaveBeenCalledWith("/companies/test-slug/timeUsers", params);
        expect(result.content[0].text).toBe(JSON.stringify(data, null, 2));
    });

    it("returns error on failure", async () => {
        mockGet.mockRejectedValue(new Error("Fiken 401: Unauthorized"));
        const result = await server.getHandler("fiken_list_time_users")({});
        expect(result.isError).toBe(true);
    });
});

describe("fiken_list_inbox", () => {
    const docs = [
        {
            documentId: 1,
            name: "pridok november 2026.pdf",
            filename: "pridok november 2026.pdf",
            status: true,
            createdAt: "2026-11-30T20:38:38.672329+01:00",
        },
        {
            documentId: 2,
            name: "03.12.2026-14:30",
            description: "PayEx",
            filename: "fiken-bilag-2026-12-03-1.pdf",
            status: false,
            createdAt: "2026-12-03T14:30:39.529956+01:00",
        },
    ];

    it("returns one compact line per document by default", async () => {
        mockGet.mockResolvedValue(docs);
        const params = { page: 0, pageSize: 25, name: "pridok" };
        const result = await server.getHandler("fiken_list_inbox")(params);
        expect(mockGet).toHaveBeenCalledWith("/companies/test-slug/inbox", params);
        const lines = result.content[0].text.split("\n");
        expect(lines[0]).toBe("2 document(s)");
        expect(lines[1]).toBe(
            "1 | 2026-11-30 20:38 | used | pridok november 2026.pdf |  | pridok november 2026.pdf",
        );
        expect(lines[2]).toContain("2 | 2026-12-03 14:30 | unused | 03.12.2026-14:30 | PayEx");
    });

    it("returns raw JSON with compact=false", async () => {
        mockGet.mockResolvedValue(docs);
        const result = await server.getHandler("fiken_list_inbox")({ compact: false });
        expect(mockGet).toHaveBeenCalledWith("/companies/test-slug/inbox", {});
        expect(result.content[0].text).toBe(JSON.stringify(docs, null, 2));
    });

    it("filters client-side on text, date and unused", async () => {
        mockGet.mockResolvedValue(docs);
        const h = server.getHandler("fiken_list_inbox");
        expect((await h({ contains: "payex" })).content[0].text).toMatch(
            /^1 document\(s\) of 2 fetched\n2 \|/,
        );
        expect((await h({ unusedOnly: true })).content[0].text).toMatch(/\n2 \|/);
        expect((await h({ createdTo: "2026-11-30" })).content[0].text).toMatch(/\n1 \|/);
        expect((await h({ createdFrom: "2026-12-04" })).content[0].text).toBe(
            "0 document(s) of 2 fetched",
        );
    });

    it("fetches every page with all=true", async () => {
        const full = Array.from({ length: 100 }, (_, i) => ({
            documentId: i + 10,
            name: `d${i}`,
            status: false,
            createdAt: "2026-01-01T10:00:00+01:00",
        }));
        mockGet.mockReset();
        mockGet.mockResolvedValueOnce(full).mockResolvedValueOnce(docs);
        const result = await server.getHandler("fiken_list_inbox")({ all: true, page: 3 });
        expect(mockGet).toHaveBeenCalledTimes(2);
        expect(mockGet).toHaveBeenNthCalledWith(1, "/companies/test-slug/inbox", {
            page: 0,
            pageSize: 100,
        });
        expect(mockGet).toHaveBeenNthCalledWith(2, "/companies/test-slug/inbox", {
            page: 1,
            pageSize: 100,
        });
        expect(result.content[0].text.split("\n")[0]).toBe("102 document(s)");
    });

    it("returns error on failure", async () => {
        mockGet.mockRejectedValue(new Error("Fiken 401: Unauthorized"));
        const result = await server.getHandler("fiken_list_inbox")({});
        expect(result.isError).toBe(true);
    });
});

describe("fiken_upload_inbox_document", () => {
    it("posts multipart form to /inbox", async () => {
        mockUpload.mockResolvedValue({ created: true, location: "x" });
        const result = await server.getHandler("fiken_upload_inbox_document")({
            fileBase64: Buffer.from("pdfdata").toString("base64"),
            filename: "kvittering.pdf",
            description: "Test",
        });
        expect(result.isError).toBeUndefined();
        const [path, params, form] = mockUpload.mock.calls[0];
        expect(path).toBe("/companies/test-slug/inbox");
        expect(params).toBeUndefined();
        const fd = form as FormData;
        expect(fd.get("name")).toBe("kvittering.pdf");
        expect(fd.get("filename")).toBe("kvittering.pdf");
        expect(fd.get("description")).toBe("Test");
        expect(fd.get("file")).toBeInstanceOf(Blob);
    });

    it("rejects unsupported extension", async () => {
        const result = await server.getHandler("fiken_upload_inbox_document")({
            fileBase64: "AAAA",
            filename: "x.docx",
        });
        expect(result.isError).toBe(true);
        expect(mockUpload).not.toHaveBeenCalled();
    });

    it("requires exactly one source", async () => {
        const result = await server.getHandler("fiken_upload_inbox_document")({
            filename: "x.pdf",
        });
        expect(result.isError).toBe(true);
    });
});

describe("inbox document get/delete", () => {
    it("gets a document", async () => {
        mockGet.mockResolvedValue({ documentId: 7 });
        await server.getHandler("fiken_get_inbox_document")({ inboxDocumentId: 7 });
        expect(mockGet).toHaveBeenCalledWith("/companies/test-slug/inbox/7");
    });
    it("deletes a document", async () => {
        mockMutate.mockResolvedValue({ success: true });
        await server.getHandler("fiken_delete_inbox_document")({ inboxDocumentId: 7 });
        expect(mockMutate).toHaveBeenCalledWith("DELETE", "/companies/test-slug/inbox/7");
    });
});

describe("products", () => {
    const body = { name: "Attest", incomeAccount: "3000", vatType: "EXEMPT", active: true };
    it("lists products", async () => {
        mockGet.mockResolvedValue([]);
        await server.getHandler("fiken_list_products")({ active: true });
        expect(mockGet).toHaveBeenCalledWith("/companies/test-slug/products", { active: true });
    });
    it("gets a product", async () => {
        mockGet.mockResolvedValue({});
        await server.getHandler("fiken_get_product")({ productId: 3 });
        expect(mockGet).toHaveBeenCalledWith("/companies/test-slug/products/3");
    });
    it("creates a product", async () => {
        mockMutate.mockResolvedValue({ created: true });
        await server.getHandler("fiken_create_product")(body);
        expect(mockMutate).toHaveBeenCalledWith("POST", "/companies/test-slug/products", body);
    });
    it("updates a product", async () => {
        mockMutate.mockResolvedValue({});
        await server.getHandler("fiken_update_product")({ productId: 3, ...body });
        expect(mockMutate).toHaveBeenCalledWith("PUT", "/companies/test-slug/products/3", body);
    });
});
