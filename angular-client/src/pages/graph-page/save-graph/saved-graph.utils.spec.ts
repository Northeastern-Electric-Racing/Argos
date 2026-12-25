import { firstValueFrom } from 'rxjs';
import { toGraphInfo } from './saved-graph.utils';

describe('saved graphs', () => {
  it("hands the graph each topic's values in series order, skipping values that were not saved", async () => {
    const info = toGraphInfo([
      { topic: 'VCU/IMU/Accelerometer', index: 0, points: [{ x: 10, y: 0.5 }] },
      { topic: 'BMS/Pack/Voltage', index: 0, points: [{ x: 0, y: 401 }] },
      { topic: 'VCU/IMU/Accelerometer', index: 2, points: [{ x: 10, y: 9.8 }] }
    ]);

    expect(info.map((topic) => topic.label)).toEqual(['VCU/IMU/Accelerometer', 'BMS/Pack/Voltage']);
    const accelerometer = await firstValueFrom(info[0].updates);
    expect(accelerometer.length).toBe(3);
    expect(1 in accelerometer).toBe(false);
    expect(accelerometer[2]).toEqual([{ x: 10, y: 9.8 }]);
  });
});
