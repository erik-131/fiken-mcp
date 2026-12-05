import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

import { getFile } from "../client.js";
import { renderFile, register, parsePages } from "../tools/files.js";
import { createMockServer } from "./helpers.js";

// Minimal valid one-page PDF containing the text "Pridok test 123"
function makePdf(text: string): Uint8Array {
    const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
    const objs = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ];
    let out = "%PDF-1.4\n";
    const offsets: number[] = [];
    objs.forEach((o, i) => {
        offsets.push(out.length);
        out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    });
    const xref = out.length;
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
    for (const off of offsets) out += `${String(off).padStart(10, "0")} 00000 n \n`;
    out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return new TextEncoder().encode(out);
}

function binResponse(status: number, bytes: Uint8Array, headers: Record<string, string> = {}) {
    const h = new Map(Object.entries(headers));
    return {
        ok: status >= 200 && status < 300,
        status,
        headers: { get: (n: string) => h.get(n) ?? null },
        arrayBuffer: () => Promise.resolve(bytes.buffer.slice(0)),
        text: () => Promise.resolve(new TextDecoder().decode(bytes)),
        json: () => Promise.resolve(JSON.parse(new TextDecoder().decode(bytes))),
    };
}

const FILE_URL = "https://api.fiken.no/api/v2/files/abc-123/pridok%20november%202026.pdf";

describe("getFile", () => {
    const ORIG = process.env.FIKEN_API_TOKEN;
    beforeEach(() => {
        process.env.FIKEN_API_TOKEN = "test-token";
        mockFetch.mockReset();
    });
    afterEach(() => {
        process.env.FIKEN_API_TOKEN = ORIG;
    });

    it("rejects non-Fiken hosts without calling fetch", async () => {
        await expect(getFile("https://evil.example.com/api/v2/files/x.pdf")).rejects.toThrow(
            /Only Fiken file URLs/,
        );
        await expect(getFile("https://api.fiken.no/api/v2/companies/x")).rejects.toThrow(
            /Only Fiken file URLs/,
        );
        await expect(getFile("https://api.fiken.no.evil.com/api/v2/files/x")).rejects.toThrow(
            /Only Fiken file URLs/,
        );
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it("downloads with bearer token and decodes filename", async () => {
        const bytes = makePdf("x");
        mockFetch.mockResolvedValue(binResponse(200, bytes, { "Content-Type": "application/pdf" }));
        const f = await getFile(FILE_URL);
        expect(mockFetch.mock.calls[0][1].headers.Authorization).toBe("Bearer test-token");
        expect(f.filename).toBe("pridok november 2026.pdf");
        expect(f.contentType).toBe("application/pdf");
        expect(f.bytes.byteLength).toBe(bytes.byteLength);
    });

    it("follows a redirect once without sending the token", async () => {
        mockFetch
            .mockResolvedValueOnce(
                binResponse(302, new Uint8Array(), { Location: "https://storage.example/signed" }),
            )
            .mockResolvedValueOnce(
                binResponse(200, makePdf("x"), { "Content-Type": "application/pdf" }),
            );
        await getFile(FILE_URL);
        expect(String(mockFetch.mock.calls[1][0])).toBe("https://storage.example/signed");
        expect(mockFetch.mock.calls[1][1].headers).toBeUndefined();
    });

    it("throws on HTTP errors", async () => {
        mockFetch.mockResolvedValue(binResponse(404, new TextEncoder().encode("not found")));
        await expect(getFile(FILE_URL)).rejects.toThrow("Fiken 404");
    });
});

describe("renderFile", () => {
    it("extracts text from PDFs", async () => {
        const r = await renderFile(
            {
                bytes: makePdf("Pridok test 123"),
                contentType: "application/pdf",
                filename: "a.pdf",
            },
            "auto",
        );
        expect(r.content[0].type).toBe("text");
        expect((r.content[0] as { text: string }).text).toContain("Pridok test 123");
    });

    it("returns images as image content", async () => {
        const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
        const r = await renderFile(
            { bytes: jpg, contentType: "application/octet-stream", filename: "b.jpg" },
            "auto",
        );
        expect(r.content[1]).toMatchObject({ type: "image", mimeType: "image/jpeg" });
    });

    it("returns base64 when asked", async () => {
        const r = await renderFile(
            { bytes: new Uint8Array([1, 2, 3]), contentType: "x/y", filename: "c" },
            "base64",
        );
        expect((r.content[0] as { text: string }).text).toContain("AQID");
    });
});

describe("fiken_get_file tool", () => {
    const server = createMockServer();
    register(server);
    beforeEach(() => {
        process.env.FIKEN_API_TOKEN = "test-token";
        process.env.FIKEN_COMPANY_SLUG = "test-slug";
        mockFetch.mockReset();
    });

    it("resolves inboxDocumentId to documentUrl and returns PDF text", async () => {
        mockFetch
            .mockResolvedValueOnce(
                binResponse(
                    200,
                    new TextEncoder().encode(JSON.stringify({ documentUrl: FILE_URL })),
                ),
            )
            .mockResolvedValueOnce(
                binResponse(200, makePdf("Refusjon 1234"), { "Content-Type": "application/pdf" }),
            );
        const r = await server.getHandler("fiken_get_file")({ inboxDocumentId: 42 });
        expect(String(mockFetch.mock.calls[0][0])).toContain("/companies/test-slug/inbox/42");
        expect(r.isError).toBeUndefined();
        expect(r.content[0].text).toContain("Refusjon 1234");
    });

    it("requires exactly one of inboxDocumentId or url", async () => {
        const r = await server.getHandler("fiken_get_file")({});
        expect(r.isError).toBe(true);
    });
});

describe("fiken_get_file schema", () => {
    it("publishes plain ZodObjects so the SDK can derive JSON schemas", async () => {
        const { z } = await import("zod");
        const captured: Record<string, unknown> = {};
        const fake = {
            registerTool(n: string, cfg: { inputSchema: unknown }) {
                captured[n] = cfg.inputSchema;
            },
        };
        register(fake as never);
        expect(captured.fiken_get_file).toBeInstanceOf(z.ZodObject);
        expect(Object.keys((captured.fiken_get_file as { shape: object }).shape)).toEqual([
            "inboxDocumentId",
            "url",
            "format",
            "pages",
            "maxChars",
        ]);
        expect(captured.fiken_get_files).toBeInstanceOf(z.ZodObject);
        expect(Object.keys((captured.fiken_get_files as { shape: object }).shape)).toEqual([
            "inboxDocumentIds",
            "pages",
            "maxCharsPerFile",
        ]);
    });
});

describe("parsePages", () => {
    it("parses single pages, ranges and lists, clamped to the page count", () => {
        expect(parsePages(undefined, 3)).toBeUndefined();
        expect([...parsePages("1", 3)!]).toEqual([1]);
        expect([...parsePages("1-2", 3)!]).toEqual([1, 2]);
        expect([...parsePages("1, 3-9", 3)!]).toEqual([1, 3]);
    });
    it("rejects malformed input", () => {
        expect(() => parsePages("a", 3)).toThrow(/Invalid pages/);
        expect(() => parsePages("3-1", 3)).toThrow(/Invalid page range/);
        expect(() => parsePages("0", 3)).toThrow(/Invalid page range/);
    });
});

describe("renderFile options", () => {
    const pdf = () => ({
        bytes: makePdf("Balance report Amount 9 130.00 Fees -603.85"),
        contentType: "application/pdf",
        filename: "report.pdf",
    });
    it("returns only the requested pages", async () => {
        const one = await renderFile(pdf(), "auto", { pages: "1" });
        expect((one.content[0] as { text: string }).text).toContain("--- Page 1/1 ---");
        const none = await renderFile(pdf(), "auto", { pages: "2" });
        expect((none.content[0] as { text: string }).text).not.toContain("Balance report");
    });
    it("truncates to maxChars", async () => {
        const r = await renderFile(pdf(), "auto", { maxChars: 30 });
        const text = (r.content[0] as { text: string }).text;
        expect(text).toContain("[truncated at 30 characters]");
        expect(text).not.toContain("603.85");
    });
});

describe("fiken_get_files tool", () => {
    const server = createMockServer();
    register(server);
    const ORIG = { ...process.env };
    beforeEach(() => {
        process.env.FIKEN_API_TOKEN = "test-token";
        process.env.FIKEN_COMPANY_SLUG = "test-slug";
        mockFetch.mockReset();
    });
    afterEach(() => {
        process.env = { ...ORIG };
    });

    it("reads page 1 of each PDF and reports per-file errors inline", async () => {
        const json = (o: unknown) => binResponse(200, new TextEncoder().encode(JSON.stringify(o)));
        mockFetch
            .mockResolvedValueOnce(json({ documentUrl: FILE_URL }))
            .mockResolvedValueOnce(
                binResponse(200, makePdf("Transferred amount 8 439.90"), {
                    "Content-Type": "application/pdf",
                }),
            )
            .mockResolvedValueOnce(json({}));
        const r = await server.getHandler("fiken_get_files")({ inboxDocumentIds: [11, 12] });
        expect(r.isError).toBeUndefined();
        const text = r.content[0].text;
        expect(text).toContain("=== 11 | ");
        expect(text).toContain("Transferred amount 8 439.90");
        expect(text).not.toContain("File: ");
        expect(text).toContain("=== 12 ===\nError: no documentUrl");
    });

    it("rejects an empty id list", async () => {
        const r = await server.getHandler("fiken_get_files")({ inboxDocumentIds: [] });
        expect(r.isError).toBe(true);
    });
});
