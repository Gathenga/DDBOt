import React from 'react';
import { observer } from 'mobx-react-lite';
import Flyout from '@/components/flyout';
import { useStore } from '@/hooks/useStore';
import { localize } from '@deriv-com/translations';
import StopBotModal from '../dashboard/stop-bot-modal';
import { getBotBlockly } from './blockly-access';
import Toolbar from './toolbar';
import Toolbox from './toolbox';
import './workspace.scss';

const WorkspaceWrapper = observer(() => {
    const { blockly_store, client, run_panel, save_modal } = useStore();
    const { onMount, onUnmount, is_loading } = blockly_store;
    const { is_running } = run_panel;
    const bot_name = save_modal.bot_name;

    React.useEffect(() => {
        onMount();
        return () => {
            onUnmount();
        };
    }, []);

    if (is_loading) {
        return (
            <div className='davies-workspace-loading' role='status' aria-live='polite'>
                <span className='davies-workspace-loading__spinner' aria-hidden='true' />
                <span>{localize('Loading the Bot Builder...')}</span>
            </div>
        );
    }

    if (getBotBlockly()?.derivWorkspace)
        return (
            <React.Fragment>
                <Toolbox />
                <Toolbar />
                <Flyout />
                <StopBotModal />
                <div className='davies-bot-status' data-testid='dt_bot_status_bar'>
                    <span
                        className={`davies-bot-status__dot ${is_running ? 'is-live' : ''}`}
                        aria-hidden='true'
                    />
                    <span className='davies-bot-status__state'>
                        {is_running ? localize('Bot running') : localize('Bot stopped')}
                    </span>
                    {bot_name && (
                        <>
                            <span className='davies-bot-status__separator' aria-hidden='true'>
                                ·
                            </span>
                            <span title={bot_name}>{bot_name}</span>
                        </>
                    )}
                    <span className='davies-bot-status__separator' aria-hidden='true'>
                        ·
                    </span>
                    <span>{client?.is_logged_in ? client.loginid : localize('Deriv not connected')}</span>
                </div>
            </React.Fragment>
        );

    return (
        <div className='davies-workspace-loading' role='status'>
            <span className='davies-workspace-loading__spinner' aria-hidden='true' />
            <span>{localize('Starting the workspace...')}</span>
        </div>
    );
});

export default WorkspaceWrapper;
