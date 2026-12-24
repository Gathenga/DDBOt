import { useSyncExternalStore } from 'react';
import { getKforceBridgeSnapshot, subscribeKforceBridge } from './kforce-bridge';

/**
 * True while K-FORCE holds exclusive execution control. Bot Builder views use
 * this to disable their own Run/Stop controls.
 */
export const useKforceExclusive = (): boolean =>
    useSyncExternalStore(
        subscribeKforceBridge,
        () => getKforceBridgeSnapshot().exclusive,
        () => false
    );
