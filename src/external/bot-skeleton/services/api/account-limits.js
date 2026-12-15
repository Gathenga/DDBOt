import { getOAuthConfig } from '@/utils/oauth-config';

export default class AccountLimits {
    constructor(store) {
        this.ws = store.ws;
    }
    // eslint-disable-next-line default-param-last
    getStakePayoutLimits(currency = 'AUD', landing_company_shortcode = 'svg', selected_market) {
        // The new Deriv Options API has no landing_company_details message.
        // Stake limits come from the real proposal response instead.
        if (!getOAuthConfig().is_legacy_app) return Promise.resolve({});
        return this.ws
            .send({
                landing_company_details: landing_company_shortcode,
            })
            .then(landing_company => {
                const currency_config = landing_company?.landing_company_details?.currency_config[selected_market];
                return currency_config ? currency_config[currency] : {};
            });
    }
}
