import { Injectable, InjectionToken, inject } from '@angular/core';
import { io } from 'socket.io-client';
import { DataValue, ServerData, TimerData } from 'src/utils/socket.utils';
import Storage from './storage.service';
import { topics } from 'src/utils/topic.utils';
import { FaultData, Fix, RuleNotification, RunLaps, Track } from 'src/utils/types.utils';
import { FaultService } from './fault.service';
import { NotificationLogService } from './notification-log.service';
import { EnvService } from './env.service';
import { v4 as uuidv4 } from 'uuid';

// crypto.randomUUID is only defined in secure contexts (https or loopback);
// uuidv4 falls back to crypto.getRandomValues so it works on insecure origins.
function getOrCreateClientId(): string {
  const key = 'notification_rules_client_id';
  let id = localStorage.getItem(key);
  if (!id) {
    id = uuidv4();
    localStorage.setItem(key, id);
  }
  return id;
}

/** Opens the Socket.IO connection; specs provide a fake socket here instead of a server. */
export const SOCKET_IO = new InjectionToken<typeof io>('SOCKET_IO', { providedIn: 'root', factory: () => io });

/**
 * Service for interacting with the socket
 */
@Injectable({
  providedIn: 'root'
})
export default class SocketService {
  private envService = inject(EnvService);
  private storage = inject(Storage);
  /**
   * Numbers each set_subscriptions list. The server may handle lists sent close together out of
   * order, and applies one only if its number is higher than the last it applied (0 on a new
   * socket), so the socket always ends on the latest list. Never reset: higher on every socket.
   */
  private listSeq = 0;
  // Opens the connection on construction; specs that inject SocketService (or render AppContext) should provide a mock.
  private socket = inject(SOCKET_IO)(this.envService.backendUrl, {
    query: {
      clientId: getOrCreateClientId(),
      // The server sends this socket only the topics of its set_subscriptions lists, none until the
      // first; without the flag it sends every topic.
      subscriptions: '1'
    }
  });
  private lastLatencyTimestamp: number = 0;

  constructor() {
    this.storage.setTopicsListener((topics) => this.sendTopics(topics));
    // Every connection, reconnects included, starts with no topics: send the ones read now.
    this.socket.on('connect', () => this.sendTopics(this.storage.getTopics()));
  }

  /**
   * Sends the server the full topic list. Only while connected: socket.io-client would buffer the
   * emit and replay a stale list on the next connection, which sends the current one when it connects.
   */
  private sendTopics = (topics: string[]) => {
    if (this.socket.connected) this.socket.emit('set_subscriptions', { seq: ++this.listSeq, topics });
  };

  /**
   * Subscribe to the 'message' event from the server
   */
  receiveData = (storage: Storage, faultService: FaultService, notificationLogService: NotificationLogService) => {
    this.socket.on('data', (message: string) => {
      try {
        const data = JSON.parse(message) as ServerData;
        storage.setCurrentRunId(data.runId);

        const key = data.name;
        const newValue: DataValue = { value: data.value, time: data.timestamp.toString(), unit: data.unit };
        storage.addValue(key, newValue);
        if (Date.now() - this.lastLatencyTimestamp > 1000) {
          const latency = Date.now() - data.timestamp;
          storage.addValue(topics.latency(), {
            value: latency,
            time: data.timestamp.toString(),
            unit: 'ms'
          });
          this.lastLatencyTimestamp = Date.now();
        }
      } catch (error) {
        if (error instanceof Error) this.sendError(error.message);
      }
    });

    this.socket.on('faults', (message: string) => {
      try {
        const data = this.transformFaultData(JSON.parse(message));
        faultService.addFault(data);
      } catch (error) {
        if (error instanceof Error) this.sendError(error.message);
      }
    });

    this.socket.on('metadata', (message: string) => {
      try {
        const data = JSON.parse(message) as ServerData;
        storage.setCurrentRunId(data.runId);

        const key = data.name;
        const newValue: DataValue = { value: data.value, time: data.timestamp.toString(), unit: data.unit };
        storage.addValue(key, newValue);
      } catch (error) {
        if (error instanceof Error) this.sendError(error.message);
      }
    });

    this.socket.on('timers', (message: string) => {
      try {
        const data = JSON.parse(message) as TimerData;
        const key = data.topic;
        storage.addTimerValue(key, data);
      } catch (error) {
        if (error instanceof Error) this.sendError(error.message);
      }
    });

    this.socket.on('tracks', (tracks: Track[]) => {
      storage.setTracks(tracks);
    });

    this.socket.on('laps', (laps: RunLaps) => {
      storage.setLiveLaps(laps);
    });

    this.socket.on('gps_fix', (fix: Fix) => {
      storage.addLiveFix(fix);
    });

    // Only the laps being driven, while the completed ones, which can be large, are as last sent
    this.socket.on('live_laps', (live: Pick<RunLaps, 'runId' | 'live'>) => {
      const laps = storage.getLiveLaps().value;
      if (laps) storage.setLiveLaps({ ...laps, ...live });
    });

    this.socket.on('rule_notify', (message: RuleNotification) => {
      try {
        notificationLogService.addNotification(message);
      } catch (error) {
        if (error instanceof Error) this.sendError(error.message);
      }
    });

    this.socket.on('disconnect', () => {
      storage.setCurrentRunId(undefined);
    });
  };

  /**
   * Sends an error message to the server
   * @param message The error message to send to the server
   */
  sendError = (message: string) => {
    this.socket.emit('error', message);
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  transformFaultData = (data: any): FaultData[] => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return data.map((fault: any) => ({
      ...fault,
      occurredAt: new Date(fault.occured_at),
      lastSeen: new Date(fault.last_seen)
    }));
  };
}
