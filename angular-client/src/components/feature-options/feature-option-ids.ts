import { Feature } from 'src/services/feature-options.service';

/** The element ids focus moves between as an option is switched off and back on. */
export const switchId = (feature: Feature, option: string) => `switch-${feature.id}-${option}`;
export const switchOnId = (feature: Feature, option: string) => `switch-on-${feature.id}-${option}`;
