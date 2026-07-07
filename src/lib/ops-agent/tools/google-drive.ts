import type { Tool } from "@anthropic-ai/sdk/resources";
import { searchOpsFiles, readOpsDriveFile } from "@/lib/google-ops/drive";
import type { OpsRunContext } from "../agent";

export const searchDriveTool: Tool = {
  name: "search_drive",
  description: "Search Google Drive for files and documents. Optionally read the content of a found file.",
  input_schema: {
    type: "object" as const,
    properties: {
      query: { type: "string", description: "Search term" },
      read_file_id: { type: "string", description: "File ID to read content from (optional)" },
      read_mime_type: { type: "string", description: "MIME type required if read_file_id is set" },
      max_results: { type: "number", description: "Default 10" },
    },
    required: ["query"],
  },
};

export async function executeSearchDrive(input: Record<string, unknown>, ctx: OpsRunContext = {}) {
  const files = await searchOpsFiles(input.query as string, (input.max_results as number) ?? 10, ctx.user?.email);

  if (input.read_file_id && input.read_mime_type) {
    const content = await readOpsDriveFile(input.read_file_id as string, input.read_mime_type as string, ctx.user?.email);
    const file = files.find((f: { id?: string | null }) => f.id === input.read_file_id);
    return { files, read_file: { id: input.read_file_id, name: file?.name, content: content.slice(0, 6000) } };
  }

  return { files, count: files.length };
}
