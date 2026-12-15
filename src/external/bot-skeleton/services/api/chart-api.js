import { generateDerivApiInstance } from './appId';

class ChartAPI {
    api;

    onsocketclose() {
        this.reconnectIfNotConnected();
    }

    init = async (force_create_connection = false) => {
        if (!this.api || force_create_connection) {
            if (this.api?.connection) {
                this.api.disconnect();
                this.api.connection.removeEventListener('close', this.onsocketclose.bind(this));
            }
            this.api = await generateDerivApiInstance();
            this.api?.connection.addEventListener('close', this.onsocketclose.bind(this));
        }
        this.getTime();
    };

    /**
     * Share the single app connection. Used when the owner's new Deriv API
     * app is active, so the charts do not open a second WebSocket.
     */
    attach(api) {
        this.api = api;
        this.getTime();
    }

    getTime() {
        if (!this.time_interval) {
            this.time_interval = setInterval(() => {
                try {
                    this.api?.send({ time: 1 });
                } catch {
                    // The socket may be closed. The app connection layer reconnects.
                }
            }, 30000);
        }
    }

    reconnectIfNotConnected = () => {
        // eslint-disable-next-line no-console
        console.log('chart connection state: ', this.api?.connection?.readyState);
        if (this.api?.connection?.readyState && this.api?.connection?.readyState > 1) {
            // eslint-disable-next-line no-console
            console.log('Info: Chart connection to the server was closed, trying to reconnect.');
            this.init(true);
        }
    };
}

const chart_api = new ChartAPI();

export default chart_api;
