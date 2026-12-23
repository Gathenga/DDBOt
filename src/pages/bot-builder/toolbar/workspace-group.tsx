import React from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import Dialog from '@/components/shared_ui/dialog';
import { useStore } from '@/hooks/useStore';
import {
    LabelPairedArrowRotateLeftMdRegularIcon,
    LabelPairedArrowRotateRightMdRegularIcon,
    LabelPairedArrowsRotateMdRegularIcon,
    LabelPairedChartLineMdRegularIcon,
    LabelPairedChartTradingviewMdRegularIcon,
    LabelPairedFloppyDiskMdRegularIcon,
    LabelPairedFolderOpenMdRegularIcon,
    LabelPairedMagnifyingGlassMinusMdRegularIcon,
    LabelPairedMagnifyingGlassPlusMdRegularIcon,
    LabelPairedObjectsAlignLeftMdRegularIcon,
    LabelPairedTrashSmRegularIcon,
} from '@deriv/quill-icons/LabelPaired';
import { localize } from '@deriv-com/translations';
import { useDevice } from '@deriv-com/ui';
import { rudderStackSendOpenEvent } from '../../../analytics/rudderstack-common-events';
import { getBotBlockly } from '../blockly-access';
import MyBotsModal from '../my-bots/my-bots-modal';
import XmlImportModal from '../xml-import/xml-import-modal';
import AnalyticsShortcut from './analytics-shortcut';
import ToolbarIcon from './toolbar-icon';

const WorkspaceGroup = observer(() => {
    const { dashboard, toolbar, load_modal, save_modal } = useStore();
    const { setPreviewOnPopup, setChartModalVisibility, setTradingViewModalVisibility } = dashboard;
    const { has_redo_stack, has_undo_stack, onResetClick, onSortClick, onUndoClick, onZoomInOutClick } = toolbar;
    const { toggleSaveModal } = save_modal;
    const { toggleLoadModal } = load_modal;
    const { isDesktop } = useDevice();
    const [is_my_bots_open, setMyBotsOpen] = React.useState(false);
    const [is_xml_import_open, setXmlImportOpen] = React.useState(false);
    const [is_fullscreen, setFullscreen] = React.useState(false);
    const [is_clear_open, setClearOpen] = React.useState(false);
    const [is_mobile_tools_open, setMobileToolsOpen] = React.useState(false);

    // On mobile the tools open as a compact drawer. Each action closes the
    // drawer so the workspace and dropdowns stay clear.
    const closeMobileTools = () => {
        if (!isDesktop) setMobileToolsOpen(false);
    };
    const runToolbarAction = (action: () => void) => () => {
        action();
        closeMobileTools();
    };

    React.useEffect(() => {
        const is_open = is_mobile_tools_open && !isDesktop;
        document.body.classList.toggle('davies-mobile-tools-open', is_open);
        const timer = setTimeout(() => {
            const blockly = getBotBlockly();
            blockly?.svgResize?.(blockly.derivWorkspace);
        }, 80);
        return () => {
            clearTimeout(timer);
            document.body.classList.remove('davies-mobile-tools-open');
        };
    }, [is_mobile_tools_open, isDesktop]);

    React.useEffect(() => {
        if (!is_fullscreen) return;
        document.body.classList.add('davies-workspace-fullscreen');
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setFullscreen(false);
        };
        window.addEventListener('keydown', onKeyDown);
        const blockly = getBotBlockly();
        blockly?.svgResize?.(blockly.derivWorkspace);
        return () => {
            document.body.classList.remove('davies-workspace-fullscreen');
            window.removeEventListener('keydown', onKeyDown);
            setTimeout(() => {
                const current = getBotBlockly();
                current?.svgResize?.(current.derivWorkspace);
            }, 0);
        };
    }, [is_fullscreen]);

    const clearWorkspace = () => {
        const workspace = getBotBlockly()?.derivWorkspace;
        if (workspace) {
            workspace.asyncClear();
            workspace.clearUndo?.();
        }
        setClearOpen(false);
    };

    return (
        <div className={classNames('toolbar__wrapper', { 'toolbar__wrapper--mobile-open': is_mobile_tools_open })}>
            {!isDesktop && (
                <button
                    type='button'
                    className='toolbar__mobile-toggle'
                    onClick={() => setMobileToolsOpen(open => !open)}
                    aria-expanded={is_mobile_tools_open}
                    aria-controls='db-mobile-workspace-tools'
                    data-testid='dt_toolbar_mobile_toggle'
                >
                    <span aria-hidden='true'>☰</span>
                    <span>{is_mobile_tools_open ? localize('Close tools') : localize('Tools')}</span>
                </button>
            )}
            <div
                className='toolbar__group toolbar__group-btn'
                id='db-mobile-workspace-tools'
                data-testid='dt_toolbar_group_btn'
            >
                <ToolbarIcon
                    popover_message={localize('Reset')}
                    icon={
                        <span
                            id='db-toolbar__reset-button'
                            className='toolbar__icon'
                            onClick={runToolbarAction(onResetClick)}
                            data-testid='dt_toolbar_reset_button'
                        >
                            <LabelPairedArrowsRotateMdRegularIcon />
                        </span>
                    }
                />
                <ToolbarIcon
                    popover_message={localize('Import')}
                    icon={
                        <span
                            className='toolbar__icon'
                            id='db-toolbar__import-button'
                            data-testid='dt_toolbar_import_button'
                            onClick={runToolbarAction(() => {
                                setPreviewOnPopup(true);
                                toggleLoadModal();
                                rudderStackSendOpenEvent({
                                    subpage_name: 'bot_builder',
                                    subform_source: 'bot_builder',
                                    subform_name: 'load_strategy',
                                    load_strategy_tab: 'recent',
                                });
                            })}
                        >
                            <LabelPairedFolderOpenMdRegularIcon />
                        </span>
                    }
                />
                <ToolbarIcon
                    popover_message={localize('Save')}
                    icon={
                        <span
                            className='toolbar__icon'
                            id='db-toolbar__save-button'
                            data-testid='dt_toolbar_save_button'
                            onClick={runToolbarAction(toggleSaveModal)}
                        >
                            <LabelPairedFloppyDiskMdRegularIcon />
                        </span>
                    }
                />
                <button
                    type='button'
                    className='toolbar__chip'
                    onClick={runToolbarAction(() => setMyBotsOpen(true))}
                    title={localize('My bots')}
                    data-testid='dt_toolbar_my_bots'
                >
                    {localize('My bots')}
                </button>
                <button
                    type='button'
                    className='toolbar__chip'
                    onClick={runToolbarAction(() => setXmlImportOpen(true))}
                    title={localize('Import XML')}
                    data-testid='dt_toolbar_xml_import'
                >
                    {localize('Import XML')}
                </button>
                <ToolbarIcon
                    popover_message={localize('Sort blocks')}
                    icon={
                        <span
                            className='toolbar__icon'
                            id='db-toolbar__sort-button'
                            data-testid='dt_toolbar_sort_button'
                            onClick={runToolbarAction(onSortClick)}
                        >
                            <LabelPairedObjectsAlignLeftMdRegularIcon />
                        </span>
                    }
                />
                {isDesktop && (
                    <>
                        <div className='vertical-divider' />
                        <ToolbarIcon
                            popover_message={localize('Charts')}
                            icon={
                                <span
                                    className='toolbar__icon'
                                    id='db-toolbar__charts-button'
                                    onClick={runToolbarAction(() => setChartModalVisibility())}
                                >
                                    <LabelPairedChartLineMdRegularIcon />
                                </span>
                            }
                        />
                        <ToolbarIcon
                            popover_message={localize('TradingView Chart')}
                            icon={
                                <span
                                    className='toolbar__icon'
                                    id='db-toolbar__tradingview-button'
                                    onClick={runToolbarAction(() => setTradingViewModalVisibility())}
                                >
                                    <LabelPairedChartTradingviewMdRegularIcon />
                                </span>
                            }
                        />
                    </>
                )}
                {/* The live digit analysis shortcut stays available on phones and tablets. */}
                <AnalyticsShortcut />
                <div className='vertical-divider' />
                <ToolbarIcon
                    popover_message={localize('Undo')}
                    icon={
                        <span
                            className={classNames('toolbar__icon undo', {
                                'toolbar__icon--disabled': !has_undo_stack,
                            })}
                            id='db-toolbar__undo-button'
                            data-testid='dt_toolbar_undo_button'
                            onClick={runToolbarAction(() => onUndoClick(/* redo */ false))}
                        >
                            <LabelPairedArrowRotateLeftMdRegularIcon />
                        </span>
                    }
                />
                <ToolbarIcon
                    popover_message={localize('Redo')}
                    icon={
                        <span
                            className={classNames('toolbar__icon redo', {
                                'toolbar__icon--disabled': !has_redo_stack,
                            })}
                            id='db-toolbar__redo-button'
                            data-testid='dt_toolbar_redo_button'
                            onClick={runToolbarAction(() => onUndoClick(/* redo */ true))}
                        >
                            <LabelPairedArrowRotateRightMdRegularIcon />
                        </span>
                    }
                />
                <div className='vertical-divider' />
                <ToolbarIcon
                    popover_message={localize('Zoom in')}
                    icon={
                        <span
                            className='toolbar__icon'
                            id='db-toolbar__zoom-in-button'
                            data-testid='dt_toolbar_zoom_in_button'
                            onClick={runToolbarAction(() => onZoomInOutClick(/* in */ true))}
                        >
                            <LabelPairedMagnifyingGlassPlusMdRegularIcon />
                        </span>
                    }
                />
                <ToolbarIcon
                    popover_message={localize('Zoom out')}
                    icon={
                        <span
                            className='toolbar__icon'
                            id='db-toolbar__zoom-out'
                            data-testid='dt_toolbar_zoom_out_button'
                            onClick={runToolbarAction(() => onZoomInOutClick(/* in */ false))}
                        >
                            <LabelPairedMagnifyingGlassMinusMdRegularIcon />
                        </span>
                    }
                />
                <ToolbarIcon
                    popover_message={localize('Clear workspace')}
                    icon={
                        <span
                            className='toolbar__icon'
                            id='db-toolbar__clear-button'
                            onClick={runToolbarAction(() => setClearOpen(true))}
                            data-testid='dt_toolbar_clear_button'
                        >
                            <LabelPairedTrashSmRegularIcon />
                        </span>
                    }
                />
                <button
                    type='button'
                    className={classNames('toolbar__chip', { 'is-active': is_fullscreen })}
                    onClick={runToolbarAction(() => setFullscreen(!is_fullscreen))}
                    aria-pressed={is_fullscreen}
                    data-testid='dt_toolbar_fullscreen'
                >
                    {is_fullscreen ? localize('Exit full screen') : localize('Full screen')}
                </button>
            </div>

            <Dialog
                title={localize('Clear the workspace?')}
                is_visible={is_clear_open}
                confirm_button_text={localize('Yes, clear')}
                onConfirm={clearWorkspace}
                cancel_button_text={localize('Cancel')}
                onCancel={() => setClearOpen(false)}
                is_mobile_full_width={false}
                className='toolbar__dialog'
                has_close_icon
                login={() => undefined}
            >
                <div>
                    {localize(
                        'All blocks will be removed from the workspace. A running bot is not affected. This cannot be undone after you make another change.'
                    )}
                </div>
            </Dialog>

            <MyBotsModal
                is_open={is_my_bots_open}
                onClose={() => setMyBotsOpen(false)}
                onImportXml={() => setXmlImportOpen(true)}
            />
            <XmlImportModal is_open={is_xml_import_open} onClose={() => setXmlImportOpen(false)} />
        </div>
    );
});

export default WorkspaceGroup;
