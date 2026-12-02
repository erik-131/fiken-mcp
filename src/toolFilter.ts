import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

/** Destructive tools: anything that deletes data in Fiken. */
export function isDeleteTool(name: string): boolean {
    return /^fiken_delete_/.test(name);
}

function envFlag(name: string): boolean {
    return /^(1|true|yes)$/i.test(process.env[name] ?? "");
}

/**
 * Patches server.registerTool in place so tools are skipped according to env:
 * - Delete tools are skipped unless FIKEN_ALLOW_DELETE=true.
 * - All non-read-only tools are skipped when FIKEN_READ_ONLY=true.
 * Returns the names of skipped tools.
 */
export function applyToolFilter(server: McpServer): string[] {
    const allowDelete = envFlag("FIKEN_ALLOW_DELETE");
    const readOnly = envFlag("FIKEN_READ_ONLY");
    const skipped: string[] = [];
    const original = server.registerTool.bind(server) as (...args: unknown[]) => unknown;

    (server as unknown as { registerTool: (...args: unknown[]) => unknown }).registerTool = (
        ...args: unknown[]
    ) => {
        const name = args[0] as string;
        const config = args[1] as { annotations?: { readOnlyHint?: boolean } } | undefined;
        const isReadOnly = config?.annotations?.readOnlyHint === true;
        if ((!allowDelete && isDeleteTool(name)) || (readOnly && !isReadOnly)) {
            skipped.push(name);
            return undefined;
        }
        return original(...args);
    };
    return skipped;
}
