import React from 'react';
import { observer } from 'mobx-react-lite';
import Modal from '@/components/shared_ui/modal';
import { localize } from '@deriv-com/translations';
import { useDevice } from '@deriv-com/ui';
import PersonalBotsPanel from './personal-bots-panel';
import './my-bots-modal.scss';

type TMyBotsModal = {
    is_open: boolean;
    onClose: () => void;
    onImportXml?: () => void;
};

/**
 * My bots modal. The panel saves to the signed-in Deriv account through the
 * marketplace backend and falls back to this device with a clear notice.
 */
const MyBotsModal = observer(({ is_open, onClose, onImportXml }: TMyBotsModal) => {
    const { isDesktop } = useDevice();

    return (
        <Modal
            title={localize('My bots')}
            className='my-bots-modal'
            width={isDesktop ? '110rem' : '96vw'}
            height={isDesktop ? '86vh' : '90vh'}
            is_open={is_open}
            toggleModal={onClose}
        >
            <Modal.Body>
                {is_open && <PersonalBotsPanel onClose={onClose} onImportXml={onImportXml} />}
            </Modal.Body>
        </Modal>
    );
});

export default MyBotsModal;
