import { ComponentFixture, TestBed } from '@angular/core/testing';

import Storage from 'src/services/storage.service';
import { topics } from 'src/utils/topic.utils';
import { DataValue } from 'src/utils/socket.utils';
import { SegmentAtAGlanceComponent } from './segment-at-a-glance.component';

describe('SegmentAtAGlanceComponent', () => {
  let component: SegmentAtAGlanceComponent;
  let fixture: ComponentFixture<SegmentAtAGlanceComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SegmentAtAGlanceComponent]
    }).compileComponents();

    fixture = TestBed.createComponent(SegmentAtAGlanceComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('segmentNumber', 0);
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('follows its segment: the graph link and the topics it reads switch to the new segment together', async () => {
    const storage = TestBed.inject(Storage);
    fixture.componentRef.setInput('segmentNumber', 3);
    fixture.detectChanges();
    await fixture.whenStable();

    const graph = component.graphTopics();
    const read = storage.getTopics();
    expect(graph).toContain(topics.segmentVoltage(3));
    expect(graph).not.toContain(topics.segmentVoltage(0));
    expect(graph.every((topic) => read.includes(topic))).toBe(true);
    // The CRC status is shown but no longer stored, so it is read without a graph link
    expect(read).toContain(topics.pecErrorChip());
    expect(graph).not.toContain(topics.pecErrorChip());
  });

  it("shows the new segment's values once its segment changes", async () => {
    const storage = TestBed.inject(Storage);
    const send = (topic: string, value: string) =>
      storage.addValue(topic, { values: [value], time: '0', unit: 'V' } as unknown as DataValue);
    fixture.componentRef.setInput('segmentNumber', 3);
    fixture.detectChanges();
    await fixture.whenStable();

    send(topics.segmentVoltage(0), '1.5');
    send(topics.segmentVoltage(3), '3.7');
    await fixture.whenStable();
    expect(component.voltage()).toBe(3.7);
  });
});
