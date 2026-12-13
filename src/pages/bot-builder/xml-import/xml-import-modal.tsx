import React from 'react';
import { observer } from 'mobx-react-lite';
import Modal from '@/components/shared_ui/modal';
import { load, save_types } from '@/external/bot-skeleton';
import { useDevice } from '@deriv-com/ui';
import { localize } from '@deriv-com/translations';
import { getBotBlockly } from '../blockly-access';
import { formatFileSize, MAX_XML_FILE_SIZE, TBotXmlValidation, validateBotXml } from './xml-validator';
import './xml-import-modal.scss';

type TXmlImportModal = {
    is_open: boolean;
    onClose: () => void;
};

const XmlImportModal = observer(({ is_open, onClose }: TXmlImportModal) => {
    const { isDesktop } = useDevice();
    const input_ref = React.useRef<HTMLInputElement>(null);
    const [validation, setValidation] = React.useState<TBotXmlValidation | null>(null);
    const [file_text, setFileText] = React.useState('');
    const [error, setError] = React.useState('');
    const [is_dragging, setDragging] = React.useState(false);
    const [is_importing, setImporting] = React.useState(false);

    const reset = () => {
        setValidation(null);
        setFileText('');
        setError('');
        setDragging(false);
        setImporting(false);
        if (input_ref.current) input_ref.current.value = '';
    };

    const close = () => {
        reset();
        onClose();
    };

    const readFile = async (file?: File | null) => {
        setError('');
        setValidation(null);
        setFileText('');
        if (!file) return;
        if (file.size > MAX_XML_FILE_SIZE) {
            setError(
                `The file is too large. The maximum size is ${formatFileSize(MAX_XML_FILE_SIZE)}.`
            );
            return;
        }
        const known_blocks = Object.keys(getBotBlockly()?.Blocks ?? {});
        if (known_blocks.length === 0) {
            setError('The Bot Builder is still loading. Wait a moment and try again.');
            return;
        }
        try {
            const text = await file.text();
            setFileText(text);
            setValidation(validateBotXml({ name: file.name, size: file.size, text }, known_blocks));
        } catch {
            setError('The file could not be read. Try another file.');
        }
    };

    const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        event.stopPropagation();
        setDragging(false);
        readFile(event.dataTransfer.files?.[0]);
    };

    const importBot = async () => {
        if (!validation?.ok) return;
        const workspace = getBotBlockly()?.derivWorkspace;
        if (!workspace) {
            setError('The Bot Builder is not ready. Open the Bot Builder and try again.');
            return;
        }
        setError('');
        setImporting(true);
        try {
            const result = (await load({
                block_string: file_text,
                file_name: validation.bot_name,
                workspace,
                from: save_types.LOCAL,
                strategy_id: null,
                drop_event: {},
                showIncompatibleStrategyDialog: false,
                show_snackbar: false,
            })) as { error?: string } | undefined;
            if (result?.error) {
                setError(result.error);
                setImporting(false);
                return;
            }
            close();
        } catch {
            setError('The bot could not be loaded. The workspace was not changed.');
            setImporting(false);
        }
    };

    const content = (
        <div className='xml-import'>
            <p className='xml-import__intro'>
                Select a Deriv XML bot file, or drop it here. The file is checked on this device first. It is not
                sent to a server. The bot does not start after import.
            </p>

            <input
                ref={input_ref}
                type='file'
                accept='.xml,application/xml,text/xml'
                className='xml-import__file-input'
                onChange={event => readFile(event.target.files?.[0])}
                data-testid='dt_xml-import-file-input'
            />

            {!validation && (
                <div
                    className={`xml-import__dropzone ${is_dragging ? 'is-dragging' : ''}`}
                    onDragOver={event => {
                        event.preventDefault();
                        setDragging(true);
                    }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={handleDrop}
                    onClick={() => input_ref.current?.click()}
                    role='button'
                    tabIndex={0}
                    onKeyDown={event => {
                        if (event.key === 'Enter' || event.key === ' ') input_ref.current?.click();
                    }}
                    data-testid='dt_xml-import-dropzone'
                >
                    <span className='xml-import__dropzone-icon' aria-hidden='true'>
                        XML
                    </span>
                    <strong>{localize('Drop an XML file here')}</strong>
                    <span>{localize('or select a file from your device')}</span>
                    <span className='xml-import__hint'>{localize('Windows, Mac, Android, iPhone and iPad')}</span>
                </div>
            )}

            {error && (
                <div className='xml-import__alert xml-import__alert--error' role='alert'>
                    {error}
                </div>
            )}

            {validation && (
                <div className='xml-import__preview'>
                    <div className='xml-import__preview-head'>
                        <div>
                            <h4>{validation.bot_name}</h4>
                            <span>{validation.file_name}</span>
                        </div>
                        <span
                            className={`xml-import__badge ${
                                validation.ok ? 'is-ok' : 'is-error'
                            }`}
                        >
                            {validation.ok ? localize('Ready to import') : localize('Cannot import')}
                        </span>
                    </div>

                    <dl className='xml-import__facts'>
                        <div>
                            <dt>{localize('File size')}</dt>
                            <dd>{formatFileSize(validation.file_size)}</dd>
                        </div>
                        <div>
                            <dt>{localize('Blocks')}</dt>
                            <dd>{validation.block_count}</dd>
                        </div>
                        <div>
                            <dt>{localize('Top-level blocks')}</dt>
                            <dd>{validation.top_level_blocks}</dd>
                        </div>
                        <div>
                            <dt>{localize('Contract types')}</dt>
                            <dd>{validation.contract_types.join(', ') || localize('Not detected')}</dd>
                        </div>
                    </dl>

                    <div className='xml-import__blocks'>
                        <div>
                            <span className='xml-import__blocks-title'>{localize('Supported blocks')}</span>
                            <span className='xml-import__count is-ok'>{validation.supported_blocks.length}</span>
                        </div>
                        {validation.unsupported_blocks.length > 0 && (
                            <div className='xml-import__unsupported'>
                                <span className='xml-import__blocks-title'>{localize('Unsupported blocks')}</span>
                                <span className='xml-import__count is-error'>
                                    {validation.unsupported_blocks.length}
                                </span>
                                <ul>
                                    {validation.unsupported_blocks.map(type => (
                                        <li key={type}>{type}</li>
                                    ))}
                                </ul>
                            </div>
                        )}
                    </div>

                    {validation.errors.map(message => (
                        <div className='xml-import__alert xml-import__alert--error' key={message} role='alert'>
                            {message}
                        </div>
                    ))}
                    {validation.warnings.map(message => (
                        <div className='xml-import__alert xml-import__alert--warning' key={message}>
                            {message}
                        </div>
                    ))}

                    <div className='xml-import__actions'>
                        <button type='button' className='xml-import__button' onClick={reset}>
                            {localize('Choose another file')}
                        </button>
                        <button
                            type='button'
                            className='xml-import__button xml-import__button--primary'
                            disabled={!validation.ok || is_importing}
                            onClick={importBot}
                            data-testid='dt_xml-import-confirm'
                        >
                            {is_importing ? localize('Importing...') : localize('Import into Bot Builder')}
                        </button>
                    </div>
                </div>
            )}
        </div>
    );

    return (
        <Modal
            title={localize('Import XML bot')}
            className='xml-import-modal'
            width={isDesktop ? '72rem' : '94vw'}
            height={isDesktop ? '82vh' : '88vh'}
            is_open={is_open}
            toggleModal={close}
        >
            <Modal.Body>{content}</Modal.Body>
        </Modal>
    );
});

export default XmlImportModal;
