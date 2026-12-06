import { ComponentFixture, TestBed } from '@angular/core/testing';

import Storage from 'src/services/storage.service';
import { topics } from 'src/utils/topic.utils';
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

  it('follows its segment: the graph link and the subscriptions switch to the new segment together', async () => {
    const storage = TestBed.inject(Storage);
    const get = vi.spyOn(storage, 'get');
    fixture.componentRef.setInput('segmentNumber', 3);
    fixture.detectChanges();
    await fixture.whenStable();

    const graph = component.graphTopics();
    const subscribed = get.mock.calls.map(([topic]) => topic);
    expect(graph).toContain(topics.segmentVoltage(3));
    expect(graph).not.toContain(topics.segmentVoltage(0));
    expect(graph.every((topic) => subscribed.includes(topic))).toBe(true);
    // The CRC status is shown but no longer stored, so it is subscribed to without a graph link
    expect(subscribed).toContain(topics.pecErrorChip());
    expect(graph).not.toContain(topics.pecErrorChip());
  });
});
