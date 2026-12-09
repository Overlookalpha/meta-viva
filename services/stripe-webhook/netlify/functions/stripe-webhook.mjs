import {lerEnv,clienteFirestorePadrao} from '../../lib/config.mjs';
import {stripeClient} from '../../lib/test-billing.mjs';
import {createSecureWebhook} from '../../lib/secure-webhook.mjs';
export default createSecureWebhook({secrets:()=>[lerEnv('STRIPE_WEBHOOK_SECRET'),lerEnv('STRIPE_WEBHOOK_SECRET_ANTERIOR')].filter(Boolean),fs:clienteFirestorePadrao,stripe:(...args)=>stripeClient()(...args)});
export const config={path:'/stripe-webhook'};
