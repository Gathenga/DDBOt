import { useCallback, useSyncExternalStore } from 'react';
import {
    AccentName,
    AppearanceSettings,
    InterfaceMode,
    ThemeName,
    getAppearanceSnapshot,
    resetAppearance,
    subscribeToAppearance,
    updateAppearance,
} from './appearance-store';

const useAppearance = () => {
    const settings = useSyncExternalStore(subscribeToAppearance, getAppearanceSnapshot, getAppearanceSnapshot);

    const setTheme = useCallback((theme: ThemeName) => updateAppearance({ theme }), []);
    const setInterfaceMode = useCallback(
        (interface_mode: InterfaceMode) => updateAppearance({ interface_mode }),
        []
    );
    const setAnimations = useCallback((animations: boolean) => updateAppearance({ animations }), []);
    const setAccent = useCallback((accent: AccentName) => updateAppearance({ accent }), []);
    const setGlow = useCallback((glow: number) => updateAppearance({ glow }), []);
    const update = useCallback((patch: Partial<AppearanceSettings>) => updateAppearance(patch), []);
    const reset = useCallback(() => resetAppearance(), []);

    return {
        settings,
        setTheme,
        setInterfaceMode,
        setAnimations,
        setAccent,
        setGlow,
        update,
        reset,
    };
};

export default useAppearance;
