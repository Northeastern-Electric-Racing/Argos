import { ServerData } from './socket.utils';

/** Key expression prefix for firmware git info, laid out as `<prefix><board>/<field>` */
export const FIRMWARE_GIT_INFO_PREFIX = 'NER/LiteralData/GitInfo/';
/** Topic field carrying the firmware commit hash */
export const GIT_HASH_FIELD = 'GIT_HASH';
/** Topic field carrying whether the firmware was built from a dirty tree */
export const GIT_DIRTY_FIELD = 'GIT_DIRTY';

/** The firmware git info of one board */
export interface GitInfo {
  board: string;
  gitHash?: string;
  /** undefined until the board reports it */
  gitDirty?: boolean;
  /** newest time across the board's fields, in milliseconds */
  time: number;
}

/** The firmware git info of one board as served by scylla-server (`PublicGitInfo`) */
export interface PublicGitInfo {
  board: string;
  gitHash: string | null;
  /** raw dirty flag, e.g. "true" or "false" */
  gitDirty: string | null;
  /** newest time across the board's fields, in milliseconds */
  time: number;
}

/**
 * Split `<prefix><board>/<field>` into its board and field, or undefined if the topic is not git info.
 * Mirrors `parse_git_info_topic` in scylla-server.
 */
export const parseGitInfoTopic = (topic: string): { board: string; field: string } | undefined => {
  if (!topic.startsWith(FIRMWARE_GIT_INFO_PREFIX)) return undefined;
  const parts = topic.slice(FIRMWARE_GIT_INFO_PREFIX.length).split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return undefined;
  return { board: parts[0], field: parts[1] };
};

/** Render bytes as lowercase hex, as scylla-server does for bytes git info */
export const bytesToHex = (bytes: number[]): string => bytes.map((b) => b.toString(16).padStart(2, '0')).join('');

/** The literal value of a message: its string, else its bytes as hex, else undefined */
export const literalValue = (data: ServerData): string | undefined => {
  if (typeof data.value_string === 'string') return data.value_string;
  if (Array.isArray(data.value_bytes)) return bytesToHex(data.value_bytes);
  return undefined;
};

/** Parse a dirty flag sent as "true"/"false" (or "1"/"0"); undefined if unrecognized */
export const parseDirty = (value: string): boolean | undefined => {
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  return undefined;
};

/** Short form of a commit hash for display */
export const shortHash = (hash: string): string => hash.slice(0, 7);
