// Typed wrappers around the Rust commands (src-tauri/src/commands.rs).
import { invoke } from "@tauri-apps/api/core";

import type { SheetData, WorkbookData } from "./model";

export interface TemplateEntry {
  id: string;
  name: string;
  description: string;
  builtin: boolean;
  category: string;
}

export interface TemplateField {
  name: string;
  default: string;
  multiline: boolean;
  cells: string[];
  label: string;
}

export interface ColumnSpec {
  name: string;
  cell: string;
  label: string;
}

export interface TemplateInfo {
  fields: TemplateField[];
  columns: string[];
  repeatRows: number[];
  columnSpecs: ColumnSpec[];
}

export interface GenerateRequest {
  template: SheetData;
  name: string;
  values: Record<string, string>;
  table: string[][];
  minRows: number;
  perRow: boolean;
  nameColumn: string | null;
  today: string;
  now: string;
}

export interface McpInfo {
  server: string | null;
  exists: boolean;
  /** Saved setting. */
  enabled: boolean;
  /** Listening now. */
  bridge: boolean;
}

export const api = {
  readImage: (path: string) => invoke<{ data: string; w: number; h: number; name: string }>("read_image", { path }),
  mcpInfo: () => invoke<McpInfo>("mcp_info"),
  mcpSetEnabled: (enabled: boolean) => invoke<boolean>("mcp_set_enabled", { enabled }),
  mcpReply: (id: number, ok: boolean, data: unknown, error?: string) => invoke<void>("mcp_reply", { id, ok, data, error }),
  openFile: (path: string) => invoke<WorkbookData>("open_file", { path }),
  saveFile: (path: string, workbook: WorkbookData, sheet: number) => invoke<void>("save_file", { path, workbook, sheet }),
  readTableFile: (path: string) => invoke<string[][]>("read_table_file", { path }),
  parseTable: (text: string) => invoke<string[][]>("parse_table", { text }),
  scanTemplate: (sheet: SheetData) => invoke<TemplateInfo>("scan_template", { sheet }),
  generate: (req: GenerateRequest) => invoke<SheetData[]>("generate", { req }),
  listTemplates: () => invoke<TemplateEntry[]>("list_templates"),
  loadTemplate: (id: string) => invoke<SheetData>("load_template", { id }),
  saveTemplate: (id: string | null, name: string, description: string, sheet: SheetData) =>
    invoke<TemplateEntry>("save_template", { id, name, description, sheet }),
  deleteTemplate: (id: string) => invoke<void>("delete_template", { id }),
  startupFile: () => invoke<string | null>("startup_file"),
  builtinSample: (id: string) => invoke<string[][] | null>("builtin_sample", { id }),
  templateSpec: (name: string, sheet: SheetData, sample: string[][] | null) =>
    invoke<SheetData>("template_spec", { name, sheet, sample }),
};

export function errText(e: unknown): string {
  return typeof e === "string" ? e : e instanceof Error ? e.message : String(e);
}

export function today(): { today: string; now: string } {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  const t = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  return { today: t, now: `${t} ${p(d.getHours())}:${p(d.getMinutes())}` };
}
