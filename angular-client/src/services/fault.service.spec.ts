import { TestBed } from '@angular/core/testing';
import { FaultData } from 'src/utils/types.utils';
import { FaultService } from './fault.service';

describe('FaultService', () => {
  it('gives the last faults at once to whatever asks for them later, as a panel that opens', () => {
    const service = TestBed.inject(FaultService);
    const faults = [{ name: 'Cell open wire' }] as FaultData[];
    service.addFault(faults);
    const heard: FaultData[][] = [];
    service.getFaults().subscribe((now) => heard.push(now));

    expect(heard).toEqual([faults]);
  });
});
