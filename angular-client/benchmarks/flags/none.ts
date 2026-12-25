// No flag system: every flag is on and stays on. flags.bench.mjs builds the app with this in place of flag.service.ts,
// so what is left of the difference is the flag system alone.
import { Injectable } from '@angular/core';

export const FLAGS = {
  'save-graph-link': { name: 'Copy a link', description: 'The link holds the data itself. Paste it anywhere.' },
  'save-graph-file': { name: 'Download a file', description: 'Every point as JSON, to open here again.' },
  'save-graph-server': { name: 'Save on this server', description: 'Everyone using this Argos can open it.' },
  'save-graph-image': { name: 'Download a picture', description: 'A PNG that also holds the data, to open here again.' }
} as const;

export type Flag = keyof typeof FLAGS;

@Injectable({ providedIn: 'root' })
export class FlagService {
  turnOff: (flag: Flag) => void = () => undefined;
  turnOn: (flag: Flag) => void = () => undefined;
  isOn: (flag: Flag) => boolean = () => true;
}
