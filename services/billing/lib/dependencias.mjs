// Dependências reais compartilhadas pelas funções (Netlify). Os testes usam falsos.
import { lerConfig, clienteFirestorePadrao } from "./config.mjs";
import { criarClienteMercadoPago } from "./mp-api.mjs";
import { criarProvedorDeChaves } from "../../stripe-webhook/lib/firebase-id-token.mjs";

export const config = () => lerConfig();
export const firestore = clienteFirestorePadrao;
export const mercadoPago = (cfg) => criarClienteMercadoPago({ accessToken: cfg.accessToken });
export const chaves = criarProvedorDeChaves();
