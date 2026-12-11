import { TestBed } from '@angular/core/testing';
import { GitInfoService } from './git-info.service';
import { ServerData } from 'src/utils/socket.utils';
import { parseDirty, parseGitInfoTopic } from 'src/utils/git-info.utils';

const msg = (name: string, timestamp: number, extra: Partial<ServerData> = {}): ServerData => ({
  runId: 1,
  name,
  unit: '',
  values: [],
  timestamp,
  ...extra
});

describe('git info utils', () => {
  it('parses board and field', () => {
    expect(parseGitInfoTopic('NER/LiteralData/GitInfo/bms/GIT_HASH')).toEqual({ board: 'bms', field: 'GIT_HASH' });
  });

  it('rejects malformed topics', () => {
    expect(parseGitInfoTopic('NER/LiteralData/GitInfo/bms')).toBeUndefined();
    expect(parseGitInfoTopic('NER/LiteralData/GitInfo//GIT_HASH')).toBeUndefined();
    expect(parseGitInfoTopic('NER/LiteralData/GitInfo/bms/')).toBeUndefined();
    expect(parseGitInfoTopic('NER/LiteralData/GitInfo/bms/x/GIT_HASH')).toBeUndefined();
    expect(parseGitInfoTopic('BMS/Pack/Voltage')).toBeUndefined();
  });

  it('parses dirty flags', () => {
    expect(parseDirty('true')).toBeTrue();
    expect(parseDirty('False')).toBeFalse();
    expect(parseDirty('1')).toBeTrue();
    expect(parseDirty('maybe')).toBeUndefined();
  });
});

describe('GitInfoService', () => {
  let service: GitInfoService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(GitInfoService);
  });

  it('ignores non git info topics', () => {
    expect(service.handle(msg('BMS/Pack/Voltage', 1, { values: ['3'] }))).toBeFalse();
    expect(service.boards()).toEqual([]);
  });

  it('groups hash and dirty per board, sorted by board', () => {
    service.handle(msg('NER/LiteralData/GitInfo/vcu/GIT_HASH', 10, { value_string: 'abc1234def' }));
    service.handle(msg('NER/LiteralData/GitInfo/bms/GIT_DIRTY', 20, { value_string: 'true' }));
    service.handle(msg('NER/LiteralData/GitInfo/bms/GIT_HASH', 15, { value_string: 'deadbeef' }));

    expect(service.boards()).toEqual([
      { board: 'bms', gitHash: 'deadbeef', gitDirty: true, time: 20 },
      { board: 'vcu', gitHash: 'abc1234def', time: 10 }
    ]);
  });

  it('renders a bytes hash as lowercase hex', () => {
    service.handle(msg('NER/LiteralData/GitInfo/bms/GIT_HASH', 1, { value_bytes: [0xde, 0xad, 0x0b] }));
    expect(service.boards()[0].gitHash).toBe('dead0b');
  });

  it('newer values overwrite older ones', () => {
    service.handle(msg('NER/LiteralData/GitInfo/bms/GIT_DIRTY', 1, { value_string: 'true' }));
    service.handle(msg('NER/LiteralData/GitInfo/bms/GIT_DIRTY', 2, { value_string: 'false' }));
    expect(service.boards()[0].gitDirty).toBeFalse();
  });

  it('keeps a newer value when an older one arrives later', () => {
    service.handle(msg('NER/LiteralData/GitInfo/bms/GIT_HASH', 5, { value_string: 'new' }));
    service.handle(msg('NER/LiteralData/GitInfo/bms/GIT_HASH', 3, { value_string: 'old' }));
    expect(service.boards()[0]).toEqual({ board: 'bms', gitHash: 'new', time: 5 });
  });

  describe('seed', () => {
    it('loads stored git info from the server shape', () => {
      service.seed([
        { board: 'vcu', gitHash: 'abc', gitDirty: null, time: 4 },
        { board: 'bms', gitHash: 'def', gitDirty: 'false', time: 7 }
      ]);
      expect(service.boards()).toEqual([
        { board: 'bms', gitHash: 'def', gitDirty: false, time: 7 },
        { board: 'vcu', gitHash: 'abc', time: 4 }
      ]);
    });

    it('does not overwrite newer live values', () => {
      service.handle(msg('NER/LiteralData/GitInfo/bms/GIT_HASH', 10, { value_string: 'live' }));
      service.seed([{ board: 'bms', gitHash: 'stored', gitDirty: 'true', time: 8 }]);
      expect(service.boards()).toEqual([{ board: 'bms', gitHash: 'live', gitDirty: true, time: 10 }]);
    });

    it('is overwritten by newer live values', () => {
      service.seed([{ board: 'bms', gitHash: 'stored', gitDirty: 'true', time: 8 }]);
      service.handle(msg('NER/LiteralData/GitInfo/bms/GIT_DIRTY', 9, { value_string: 'false' }));
      expect(service.boards()).toEqual([{ board: 'bms', gitHash: 'stored', gitDirty: false, time: 9 }]);
    });
  });

  describe('load', () => {
    it('seeds from the server response', async () => {
      spyOn(window, 'fetch').and.resolveTo(
        new Response(JSON.stringify([{ board: 'bms', gitHash: 'abc', gitDirty: 'true', time: 1 }]))
      );
      await service.load();
      expect(service.boards()).toEqual([{ board: 'bms', gitHash: 'abc', gitDirty: true, time: 1 }]);
    });

    it('leaves state untouched when the request fails', async () => {
      spyOn(window, 'fetch').and.resolveTo(new Response('', { status: 404 }));
      spyOn(console, 'warn');
      await service.load();
      expect(service.boards()).toEqual([]);
    });

    it('leaves state untouched when the server is unreachable', async () => {
      spyOn(window, 'fetch').and.rejectWith(new TypeError('Failed to fetch'));
      spyOn(console, 'warn');
      await service.load();
      expect(service.boards()).toEqual([]);
    });
  });

  it('claims but skips unknown fields and valueless messages', () => {
    expect(service.handle(msg('NER/LiteralData/GitInfo/bms/OTHER', 1, { value_string: 'x' }))).toBeTrue();
    expect(service.handle(msg('NER/LiteralData/GitInfo/bms/GIT_HASH', 1))).toBeTrue();
    expect(service.boards()).toEqual([]);
  });
});
