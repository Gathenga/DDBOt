import React from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import { DBOT_TABS } from '@/constants/bot-contents';
import { useStore } from '@/hooks/useStore';
import { useDevice } from '@deriv-com/ui';
import { loadXmlIntoBotBuilder } from '../bot-builder/load-xml-bot';
import { formatFileSize, MAX_XML_FILE_SIZE } from '../bot-builder/xml-import/xml-validator';
import OnboardTourHandler from '../tutorials/dbot-tours/onboarding-tour';
import DashboardBotList from './bot-list/dashboard-bot-list';

type TImportStatus = {
    kind: 'success' | 'error';
    message: string;
    file_name?: string;
} | null;

type TDashboardProps = {
    handleTabChange: (active_number: number) => void;
};

const DashboardComponent = observer(({ handleTabChange }: TDashboardProps) => {
    const { load_modal, dashboard } = useStore();
    const { active_tour } = dashboard;
    const { isDesktop } = useDevice();
    const input_ref = React.useRef<HTMLInputElement>(null);
    const [status, setStatus] = React.useState<TImportStatus>(null);
    const [is_importing, setImporting] = React.useState(false);
    const [is_dragging, setDragging] = React.useState(false);

    const openBotBuilder = () => handleTabChange(DBOT_TABS.BOT_BUILDER);

    const importFile = async (file: File | null | undefined) => {
        if (!file || is_importing) return;
        setStatus(null);

        if (!/\.xml$/i.test(file.name)) {
            setStatus({
                kind: 'error',
                message: 'That file is not a Deriv XML bot. Choose a file whose name ends with .xml.',
            });
            return;
        }
        if (!file.size) {
            setStatus({ kind: 'error', message: 'The file is empty. Choose a Deriv XML bot file.' });
            return;
        }
        if (file.size > MAX_XML_FILE_SIZE) {
            setStatus({
                kind: 'error',
                message: `The file is too large. The maximum size is ${formatFileSize(MAX_XML_FILE_SIZE)}.`,
            });
            return;
        }

        setImporting(true);
        try {
            const xml = await file.text();
            const bot_name = file.name.replace(/\.xml$/i, '');
            const result = await loadXmlIntoBotBuilder({ xml, file_name: file.name, display_name: bot_name });
            if (!result.ok) {
                setStatus({ kind: 'error', message: `Import failed. ${result.error}` });
                return;
            }
            setStatus({
                kind: 'success',
                file_name: bot_name,
                message: `${file.name} imported. It is open in Bot Builder.`,
            });
            // Refresh the saved bot list so newly saved versions appear.
            void load_modal.getDashboardStrategies();
        } catch (error) {
            setStatus({
                kind: 'error',
                message: `Import failed. ${(error as Error)?.message || 'The file could not be read.'}`,
            });
        } finally {
            setImporting(false);
        }
    };

    const openFilePicker = () => {
        if (is_importing) return;
        input_ref.current?.click();
    };

    return (
        <React.Fragment>
            <div
                className={classNames('tab__dashboard', 'tab__dashboard--landing', {
                    'tab__dashboard--tour-active': active_tour,
                })}
            >
                <div className='davies-landing'>
                    <header className='davies-landing__hero'>
                        <span className='davies-landing__eyebrow'>Davies Trading Hub</span>
                        <h2>Welcome to Davies Trading Hub</h2>
                        <p>
                            Import your Deriv XML bot to start trading. The bot opens in Bot Builder with your live
                            Deriv account and market data.
                        </p>
                    </header>

                    <section className='davies-landing__workspace' aria-label='Bot workspace'>
                        <div
                            className='tab__dashboard__table__tiles davies-landing__tiles'
                            id='tab__dashboard__table__tiles'
                        >
                            <div
                                className={classNames('davies-import', {
                                    'is-dragging': is_dragging,
                                    'is-busy': is_importing,
                                })}
                                onDragOver={event => {
                                    event.preventDefault();
                                    setDragging(true);
                                }}
                                onDragLeave={() => setDragging(false)}
                                onDrop={event => {
                                    event.preventDefault();
                                    setDragging(false);
                                    void importFile(event.dataTransfer?.files?.[0]);
                                }}
                            >
                                <input
                                    ref={input_ref}
                                    id='davies-bot-import'
                                    className='davies-import__input'
                                    type='file'
                                    accept='.xml,application/xml,text/xml'
                                    aria-label='Select a Deriv XML bot file'
                                    onChange={event => {
                                        const file = event.target.files?.[0];
                                        void importFile(file);
                                        event.target.value = '';
                                    }}
                                />
                                <button
                                    type='button'
                                    className='davies-import__button'
                                    onClick={openFilePicker}
                                    disabled={is_importing}
                                >
                                    <span className='davies-import__icon' aria-hidden='true'>
                                        ↑
                                    </span>
                                    <strong>{is_importing ? 'Importing bot…' : 'Import Bot'}</strong>
                                    <span>Choose a Deriv XML bot file from this device, or drop the file here.</span>
                                </button>
                            </div>

                            <div className='davies-landing__actions'>
                                <button type='button' className='davies-action' onClick={openBotBuilder}>
                                    <strong>Open Bot Builder</strong>
                                    <span>Build or edit a bot from scratch.</span>
                                </button>
                            </div>
                        </div>

                        {status && (
                            <div
                                className={classNames('davies-landing__status', `is-${status.kind}`)}
                                role={status.kind === 'error' ? 'alert' : 'status'}
                                aria-live='polite'
                            >
                                <span>{status.message}</span>
                                {status.kind === 'success' && (
                                    <button type='button' className='davies-action davies-action--small' onClick={openBotBuilder}>
                                        Open in Bot Builder
                                    </button>
                                )}
                            </div>
                        )}

                        <section className='davies-landing__recent' aria-label='Recent bots'>
                            <h3>Recent bots</h3>
                            <DashboardBotList />
                        </section>
                    </section>
                </div>
            </div>
            <OnboardTourHandler is_mobile={!isDesktop} />
        </React.Fragment>
    );
});

export default DashboardComponent;
