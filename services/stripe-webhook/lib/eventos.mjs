// Regras de negócio do webhook: evento do Stripe -> o que gravar.
//
// Estado da assinatura vive em assinaturas/{uid} (só o backend grava — ver
// firebase/firestore.rules). Para o site atual continuar funcionando, também
// atualizamos os MESMOS campos que o webhook original já atualizava no
// documento legado: usuarios/{uid}.assinaturaAtiva e .stripeCustomerId
// (e nenhum outro).

export const STATUS_ATIVOS = Object.freeze(["active", "trialing"]);
const RE_UID = /^[A-Za-z0-9_-]{1,128}$/;
const RE_ID_STRIPE = /^[A-Za-z0-9_]{1,255}$/;

const deSegundos = (s) => (Number.isFinite(s) ? new Date(s * 1000) : null);

function idDe(valor) {
  // o Stripe às vezes expande o objeto (customer: {id: ...})
  const id = valor && typeof valor === "object" ? valor.id : valor;
  return typeof id === "string" && RE_ID_STRIPE.test(id) ? id : null;
}

/**
 * @param {object} evento  evento do Stripe já com assinatura verificada
 * @param {object} deps
 * @param {(customerId:string)=>Promise<string|null>} deps.buscarUidPorCliente
 * @param {(uid:string)=>Promise<object|null>} deps.lerAssinatura
 * @param {(uid:string)=>Promise<boolean>} deps.usuarioExiste
 * @param {Date} deps.agora
 * @returns {Promise<{estado:string, uid:string|null, escritas:object[]}>}
 */
export async function processarEvento(evento, deps) {
  const { agora } = deps;
  const base = { ultimoEventoId: evento.id, ultimoEventoCriadoEm: evento.created, livemode: Boolean(evento.livemode), atualizadoEm: agora, fonte: "stripe" };

  if (evento.type === "checkout.session.completed") {
    const s = evento.data && evento.data.object ? evento.data.object : {};
    const uid = [s.client_reference_id, s.metadata && s.metadata.uid].find((u) => typeof u === "string" && RE_UID.test(u)) || null;
    if (!uid) return { estado: "ignorado_sem_uid", uid: null, escritas: [] };
    if (s.mode && s.mode !== "subscription") return { estado: "ignorado_nao_e_assinatura", uid, escritas: [] };
    const customerId = idDe(s.customer);
    const pago = s.payment_status === "paid" || s.payment_status === "no_payment_required";
    const escritas = [{
      caminho: `assinaturas/${uid}`,
      mesclar: true,
      campos: {
        uid, ativa: pago, status: pago ? "checkout_pago" : "checkout_pendente",
        stripeCustomerId: customerId, stripeSubscriptionId: idDe(s.subscription), ...base,
      },
    }];
    if (customerId) escritas.push({ caminho: `stripeClientes/${customerId}`, mesclar: true, campos: { uid, atualizadoEm: agora } });
    if (await deps.usuarioExiste(uid)) {
      escritas.push({ caminho: `usuarios/${uid}`, mesclar: true, exigirExistente: true, campos: { assinaturaAtiva: pago, stripeCustomerId: customerId || "" } });
    }
    return { estado: "processado", uid, escritas };
  }

  if (["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted"].includes(evento.type)) {
    const sub = evento.data && evento.data.object ? evento.data.object : {};
    const customerId = idDe(sub.customer);
    if (!customerId) return { estado: "ignorado_sem_cliente", uid: null, escritas: [] };
    let uid = await deps.buscarUidPorCliente(customerId);
    if (!uid && sub.metadata && typeof sub.metadata.uid === "string" && RE_UID.test(sub.metadata.uid)) uid = sub.metadata.uid;
    if (!uid) return { estado: "ignorado_cliente_desconhecido", uid: null, escritas: [] };

    const atual = await deps.lerAssinatura(uid);
    if (atual && atual.stripeSubscriptionId === sub.id && Number(atual.ultimoEventoCriadoEm) > evento.created) {
      return { estado: "ignorado_evento_antigo", uid, escritas: [] }; // chegou fora de ordem
    }
    const ativa = evento.type !== "customer.subscription.deleted" && STATUS_ATIVOS.includes(sub.status);
    const item = sub.items && Array.isArray(sub.items.data) ? sub.items.data[0] : null;
    const escritas = [{
      caminho: `assinaturas/${uid}`,
      mesclar: true,
      campos: {
        uid, ativa, status: evento.type === "customer.subscription.deleted" ? "canceled" : String(sub.status || "desconhecido"),
        stripeCustomerId: customerId, stripeSubscriptionId: idDe(sub.id),
        periodoAtualFim: deSegundos(sub.current_period_end ?? (item && item.current_period_end)),
        cancelarNoFimDoPeriodo: Boolean(sub.cancel_at_period_end),
        canceladaEm: deSegundos(sub.canceled_at),
        precoId: item && item.price && typeof item.price.id === "string" ? item.price.id : null,
        ...base,
      },
    }, { caminho: `stripeClientes/${customerId}`, mesclar: true, campos: { uid, atualizadoEm: agora } }];
    if (await deps.usuarioExiste(uid)) {
      escritas.push({ caminho: `usuarios/${uid}`, mesclar: true, exigirExistente: true, campos: { assinaturaAtiva: ativa } });
    }
    return { estado: "processado", uid, escritas };
  }

  return { estado: "ignorado_tipo", uid: null, escritas: [] };
}
