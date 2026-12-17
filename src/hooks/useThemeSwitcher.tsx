import { useCallback } from 'react';
import useAppearance from '@/appearance/use-appearance';
import { useStore } from './useStore';

const useThemeSwitcher = () => {
    const { settings, setTheme, update } = useAppearance();
    const { ui } = useStore() ?? {
        ui: {
            setDarkMode: () => {},
            is_dark_mode_on: false,
        },
    };
    const { setDarkMode } = ui;

    const is_dark_mode_on = settings.mode === 'dark';

    const toggleTheme = useCallback(() => {
        const next_mode = settings.mode === 'dark' ? 'light' : 'dark';
        update({ mode: next_mode });
        setDarkMode(next_mode === 'dark');
    }, [setDarkMode, update, settings.mode]);

    const setDarkModeValue = useCallback(
        (value: boolean) => {
            update({ mode: value ? 'dark' : 'light' });
            setDarkMode(value);
        },
        [setDarkMode, update]
    );

    return {
        toggleTheme,
        is_dark_mode_on,
        setDarkMode: setDarkModeValue,
        setTheme,
    };
};

export default useThemeSwitcher;
