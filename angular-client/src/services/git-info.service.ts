import { Injectable, computed, signal } from '@angular/core';
import { getLatestGitInfo } from 'src/api/git-info.api';
import {
  GIT_DIRTY_FIELD,
  GIT_HASH_FIELD,
  GitInfo,
  PublicGitInfo,
  literalValue,
  parseDirty,
  parseGitInfoTopic
} from 'src/utils/git-info.utils';
import { ServerData } from 'src/utils/socket.utils';

type GitField = typeof GIT_HASH_FIELD | typeof GIT_DIRTY_FIELD;

/** A raw field value and the time it was reported, in milliseconds */
interface TimedValue {
  value: string;
  time: number;
}

/** Latest raw value of each git info field of one board */
type BoardFields = Partial<Record<GitField, TimedValue>>;

const isGitField = (field: string): field is GitField => field === GIT_HASH_FIELD || field === GIT_DIRTY_FIELD;

/** Build the display shape of a board, leaving out fields it has not reported */
const toGitInfo = (board: string, fields: BoardFields): GitInfo => {
  const hash = fields[GIT_HASH_FIELD];
  const dirty = fields[GIT_DIRTY_FIELD];
  const info: GitInfo = { board, time: Math.max(hash?.time ?? 0, dirty?.time ?? 0) };
  if (hash) info.gitHash = hash.value;
  const parsedDirty = dirty ? parseDirty(dirty.value) : undefined;
  if (parsedDirty !== undefined) info.gitDirty = parsedDirty;
  return info;
};

/**
 * Holds the latest firmware git info (hash + dirty flag) reported by each board.
 * Fed live from the socket (`NER/LiteralData/GitInfo/<board>/<field>`) and seeded
 * once from the server's stored values, since boards report it only at boot.
 * Each field keeps whichever value is newest, whatever order the two sources arrive in.
 */
@Injectable({ providedIn: 'root' })
export class GitInfoService {
  private readonly byBoard = signal<Record<string, BoardFields>>({});

  /** One entry per board, sorted by board name */
  readonly boards = computed(() =>
    Object.entries(this.byBoard())
      .map(([board, fields]) => toGitInfo(board, fields))
      .sort((a, b) => a.board.localeCompare(b.board))
  );

  /**
   * Record a socket message if it is git info.
   * @returns true if the message was a git info topic (handled or skipped), false otherwise
   */
  handle(data: ServerData): boolean {
    const parsed = parseGitInfoTopic(data.name);
    if (!parsed) return false;

    const { board, field } = parsed;
    if (!isGitField(field)) return true;

    const value = literalValue(data);
    if (value === undefined) return true;

    this.byBoard.update((current) => this.withField(current, board, field, { value, time: data.timestamp }));
    return true;
  }

  /**
   * Merge stored git info from the server. Server rows carry one time per board,
   * which is used for each of its fields.
   */
  seed(rows: PublicGitInfo[]): void {
    this.byBoard.update((current) =>
      rows.reduce((acc, row) => {
        let next = acc;
        if (row.gitHash !== null) {
          next = this.withField(next, row.board, GIT_HASH_FIELD, { value: row.gitHash, time: row.time });
        }
        if (row.gitDirty !== null) {
          next = this.withField(next, row.board, GIT_DIRTY_FIELD, { value: row.gitDirty, time: row.time });
        }
        return next;
      }, current)
    );
  }

  /**
   * Fetch the stored git info of every board and merge it in.
   * Failures are logged and leave the current state as is; live data still flows.
   */
  async load(): Promise<void> {
    try {
      const response = await getLatestGitInfo();
      if (!response.ok) {
        console.warn(`Could not load firmware git info: HTTP ${response.status}`);
        return;
      }
      this.seed((await response.json()) as PublicGitInfo[]);
    } catch (error) {
      console.warn('Could not load firmware git info', error);
    }
  }

  /** Return state with the field set, unless the stored value is newer */
  private withField(
    current: Record<string, BoardFields>,
    board: string,
    field: GitField,
    incoming: TimedValue
  ): Record<string, BoardFields> {
    const fields = current[board] ?? {};
    const existing = fields[field];
    if (existing && existing.time > incoming.time) return current;
    return { ...current, [board]: { ...fields, [field]: incoming } };
  }
}
