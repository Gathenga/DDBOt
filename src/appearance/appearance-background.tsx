import useAppearance from './use-appearance';

/**
 * Decorative background. It is pure CSS, so it does not run a JavaScript
 * animation loop. The animations stop when the user turns them off and when
 * the device asks for reduced motion.
 */
const AppearanceBackground = () => {
    const { settings } = useAppearance();

    return (
        <div className='appearance-bg' aria-hidden='true' data-active={settings.animations ? 'true' : 'false'}>
            <span className='appearance-bg__orb appearance-bg__orb--one' />
            <span className='appearance-bg__orb appearance-bg__orb--two' />
            <span className='appearance-bg__orb appearance-bg__orb--three' />
            <span className='appearance-bg__particles' />
            <span className='appearance-bg__sheen' />
        </div>
    );
};

export default AppearanceBackground;
