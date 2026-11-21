/**
 * What VoxWorks' MCP server (src/main/agent.ts) and the connector AI apps run (src/agent-shim/voxworks-mcp.ts) both
 * answer, so a session the connector starts while VoxWorks is closed looks the same as one VoxWorks answers. The tool
 * definitions live here, so the tool list shipped with the app (scripts/default-tools.cjs) is the one VoxWorks answers.
 */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

export const INSTRUCTIONS =
  "VoxWorks keeps the user's call and voice-note transcripts on their PC. list_transcripts and search_transcripts give ids; " +
  'read_transcript reads one; live_transcript follows the recording in progress. Encrypted transcripts open only when VoxWorks has their token. ' +
  'Tools that change something need "Agents can edit" in VoxWorks\' Settings. Agents can\'t start or stop recordings.'

/** The server's name in initialize's serverInfo, and VoxWorks' key in AI apps' configs. */
export const SERVER_NAME = 'voxworks'

/** Beside agent.json while agents are on: agentTools(), what a connector answers from while VoxWorks is closed. */
export const TOOLS_FILE = 'agent-tools.json'
/** agentTools() for the version being built, made by scripts/default-tools.cjs and shipped in resources\mcp. */
export const DEFAULT_TOOLS_FILE = 'agent-tools.default.json'

/** search_transcripts reads at most this many transcripts, newest first. */
export const SEARCH_MAX = 200
/** read_transcript answers at most this many lines and says where the rest begin. */
export const READ_MAX = 3000

/** The Library's collections (src/renderer/pages/Library.tsx). */
export const COLLECTIONS = ['all', 'pinned', 'calls', 'notes', 'shared', 'plugins'] as const
export type Collection = (typeof COLLECTIONS)[number]

const FILTERS = {
  collection: { type: 'string', enum: COLLECTIONS, description: "One of the Library's collections." },
  since: { type: 'string', description: 'Recorded on or after this date (YYYY-MM-DD).' },
  until: { type: 'string', description: 'Recorded on or before this date (YYYY-MM-DD).' }
}
const ID = { type: 'string', description: 'The transcript id from list_transcripts or search_transcripts.' }

export interface ToolDef {
  name: string
  description: string
  properties?: Record<string, unknown>
  required?: readonly string[]
  /** Changes something: needs "Agents can edit". */
  edit?: boolean
}

/** VoxWorks' tools as AI agents see them. The server runs them (src/main/agent.ts). */
export const TOOLS = [
  {
    name: 'list_transcripts',
    description:
      "The user's transcripts, newest first: id, name, date, duration, source, collection, and whether each is encrypted, locked (VoxWorks can't open it on this PC) or pinned.",
    properties: {
      text: { type: 'string', description: 'Only those whose name, source or file name contains this.' },
      ...FILTERS,
      limit: { type: 'integer', minimum: 1, maximum: 200, description: 'At most this many (default 50).' },
      offset: { type: 'integer', minimum: 0, description: 'Skip this many first.' }
    }
  },
  {
    name: 'search_transcripts',
    description: `Finds lines containing the words (not case-sensitive) across transcripts, newest first: transcript id and name, time, speaker and the line. Searches up to ${SEARCH_MAX} transcripts; locked ones are skipped. more: true means narrow it down for the rest.`,
    properties: { query: { type: 'string', description: 'Words to find, as written.' }, ...FILTERS, limit: { type: 'integer', minimum: 1, maximum: 200, description: 'At most this many lines (default 50).' } },
    required: ['query']
  },
  {
    name: 'read_transcript',
    description: `A transcript's lines (time, speaker, text) and marks, optionally between two times. At most ${READ_MAX} lines; more_from says where to continue. Encrypted ones only when VoxWorks can open them.`,
    properties: {
      id: ID,
      from: { type: 'string', description: 'From this time into the recording (seconds or hh:mm:ss).' },
      to: { type: 'string', description: 'Up to this time (seconds or hh:mm:ss).' }
    },
    required: ['id']
  },
  {
    name: 'live_transcript',
    description: 'The recording in progress: its lines so far and marks. Pass from (the last time you saw) to get only newer lines. Says when VoxWorks is not recording.',
    properties: { from: { type: 'string', description: 'Only lines from this time on (seconds or hh:mm:ss).' } }
  },
  {
    name: 'get_status',
    description: "VoxWorks' version, transcripts folder, whether it is recording, and whether agents may edit."
  },
  {
    name: 'rename_transcript',
    description: 'Renames a transcript in VoxWorks (the file keeps its name and id). Needs "Agents can edit".',
    properties: { id: ID, name: { type: 'string', description: 'The new name (up to 120 characters).' } },
    required: ['id', 'name'],
    edit: true
  },
  {
    name: 'pin_transcript',
    description: 'Pins a transcript to the top of VoxWorks\' Library, or unpins it. Needs "Agents can edit".',
    properties: { id: ID, pinned: { type: 'boolean', description: 'False unpins it (default true).' } },
    required: ['id'],
    edit: true
  },
  {
    name: 'add_mark',
    description: 'Marks this moment in the recording in progress, as the user\'s MARK button does. Needs "Agents can edit".',
    properties: { label: { type: 'string', description: 'What the mark is for (default: the last line).' } },
    edit: true
  },
  {
    name: 'export_transcript',
    description: 'Saves a copy as Markdown, plain text or subtitles (.srt) in the Exports folder inside VoxWorks\' transcripts folder, and says where. Needs "Agents can edit".',
    properties: { id: ID, format: { type: 'string', enum: ['md', 'txt', 'srt'], description: 'md (default), txt or srt.' } },
    required: ['id'],
    edit: true
  },
  {
    name: 'send_to_planner',
    description: 'Sends a transcript to the board open in RoadWorks, as Review\'s Send does: a note card with its lines, and its marks as a checklist. Needs "Agents can edit".',
    properties: { id: ID, marks: { type: 'boolean', description: 'Add the marks as a checklist card (default true).' } },
    required: ['id'],
    edit: true
  },
  {
    name: 'send_to_studio',
    description: 'Sends a transcript to the timeline open in ClipWorks as subtitles, each at its time in the recording, as Review\'s Send does. Needs "Agents can edit".',
    properties: { id: ID, at: { type: 'string', enum: ['start', 'playhead'], description: "From the timeline's start (default) or ClipWorks' playhead." } },
    required: ['id'],
    edit: true
  }
] as const satisfies readonly ToolDef[]

export type ToolName = (typeof TOOLS)[number]['name']

/** What tools/list answers. */
export function toolList(): Record<string, unknown>[] {
  return TOOLS.map((t: ToolDef) => ({
    name: t.name,
    description: t.description,
    inputSchema: { type: 'object', properties: t.properties ?? {}, ...(t.required ? { required: t.required } : {}), additionalProperties: false },
    annotations: { readOnlyHint: !t.edit, destructiveHint: false }
  }))
}

/** agent-tools.json and agent-tools.default.json: who answers, what to tell the AI, and tools/list's tools. */
export function agentTools(version: string): { version: string; name: string; instructions: string; tools: Record<string, unknown>[] } {
  return { version, name: SERVER_NAME, instructions: INSTRUCTIONS, tools: toolList() }
}

/**
 * The answer to the requests VoxWorks has nothing for: no prompts, resources or completions, and no log level to set.
 * undefined for any other method.
 */
export function emptyResult(method: string): Record<string, unknown> | undefined {
  switch (method) {
    case 'prompts/list':
      return { prompts: [] }
    case 'resources/list':
      return { resources: [] }
    case 'resources/templates/list':
      return { resourceTemplates: [] }
    case 'logging/setLevel':
      return {}
    case 'completion/complete':
      return { completion: { values: [] } }
    default:
      return undefined
  }
}

export const rpcError = (id: unknown, code: number, message: string): Record<string, unknown> => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })
