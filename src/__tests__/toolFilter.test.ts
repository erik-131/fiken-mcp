import { describe, it, expect, afterEach } from "vitest";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { applyToolFilter, isDeleteTool } from "../toolFilter.js";

function fakeServer() {
    const registered: string[] = [];
    const server = {
        registerTool(name: string) {
            registered.push(name);
        },
    };
    return { server: server as unknown as McpServer, registered };
}

const R = { annotations: { readOnlyHint: true } };
const W = { annotations: { readOnlyHint: false } };
const noop = async () => ({ content: [] });

function registerSample(server: McpServer) {
    const reg = server.registerTool as unknown as (n: string, c: unknown, h: unknown) => void;
    reg("fiken_list_sales", R, noop);
    reg("fiken_create_sale", W, noop);
    reg("fiken_delete_sale", W, noop);
}

describe("toolFilter", () => {
    afterEach(() => {
        delete process.env.FIKEN_ALLOW_DELETE;
        delete process.env.FIKEN_READ_ONLY;
    });

    it("identifies delete tools", () => {
        expect(isDeleteTool("fiken_delete_transaction")).toBe(true);
        expect(isDeleteTool("fiken_create_sale")).toBe(false);
    });

    it("skips delete tools by default", () => {
        const { server, registered } = fakeServer();
        const skipped = applyToolFilter(server);
        registerSample(server);
        expect(registered).toEqual(["fiken_list_sales", "fiken_create_sale"]);
        expect(skipped).toEqual(["fiken_delete_sale"]);
    });

    it("allows delete tools with FIKEN_ALLOW_DELETE=true", () => {
        process.env.FIKEN_ALLOW_DELETE = "true";
        const { server, registered } = fakeServer();
        applyToolFilter(server);
        registerSample(server);
        expect(registered).toHaveLength(3);
    });

    it("only registers read-only tools with FIKEN_READ_ONLY=true", () => {
        process.env.FIKEN_READ_ONLY = "1";
        process.env.FIKEN_ALLOW_DELETE = "true";
        const { server, registered } = fakeServer();
        applyToolFilter(server);
        registerSample(server);
        expect(registered).toEqual(["fiken_list_sales"]);
    });
});
