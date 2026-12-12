import { useCallback } from 'react';
import useAppearance from '@/appearance/use-appearance';
import { useStore } from './useStore';

const useThemeSwitcher = () => {
    const { settings, setTheme } = useAppearance();
    const { ui } = useStore() ?? {
        ui: {
            setDarkMode: () => {},
            is_dark_mode_on: false,
        },
    };
    const { setDarkMode } = ui;

    const is_dark_mode_on = settings.theme !== 'light';

    const toggleTheme = useCallback(() => {
        const next_theme = settings.theme === 'light' ? 'dark' : 'light';
        setTheme(next_theme);
        setDarkMode(next_theme !== 'light');
    }, [setDarkMode, setTheme, settings.theme]);

    const setDarkModeValue = useCallback(
        (value: boolean) => {
            const next_theme = value ? 'dark' : 'light';
            setTheme(next_theme);
            setDarkMode(value);
        },
        [setDarkMode, setTheme]
    );

    return {
        toggleTheme,
        is_dark_mode_on,
        setDarkMode: setDarkModeValue,
    };
};

export default useThemeSwitcher;
