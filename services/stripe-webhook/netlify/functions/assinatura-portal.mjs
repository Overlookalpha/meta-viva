import {lerEnvApp,clienteFirestorePadrao} from '../../lib/config.mjs';
import {createTestAPI} from '../../lib/test-api.mjs';
export default createTestAPI({action:'portal',env:lerEnvApp,fs:clienteFirestorePadrao});
export const config={path:'/assinatura/portal'};
