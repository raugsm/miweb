// Logica pura de finalizacion directa de un trabajo FRP, compartida por el
// router FRP (camino JSON). Opera sobre objetos planos (job, order, jobs,
// portalItem, portalOrder) sin tocar almacenamiento; se extrajo del antiguo
// modulo postgres-frp-core.js al retirar el driver Postgres.

function jsonObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function syncFrpOrderStatusLegacy(order, jobs, now) {
  if (!order || ["CERRADA", "CANCELADA"].includes(order.orderStatus)) return;
  const closedJobs = jobs.filter((job) => ["FINALIZADO", "CANCELADO"].includes(job.status)).length;
  if (jobs.length && closedJobs === jobs.length) {
    order.orderStatus = "CERRADA";
    order.closedAt ||= now;
    return;
  }
  if (!order.checklist?.paymentValidated) {
    order.orderStatus = order.checklist?.priceSent ? "ESPERANDO_PAGO" : "COTIZADA";
    return;
  }
  if (!order.checklist.connectionDataSent || !order.checklist.authorizationConfirmed) {
    order.orderStatus = "PAGO_VALIDADO";
    return;
  }
  const readyOrActive = jobs.filter((job) => ["LISTO_PARA_TECNICO", "EN_PROCESO", "FINALIZADO", "REQUIERE_REVISION"].includes(job.status)).length;
  order.orderStatus = readyOrActive === 0
    ? "EN_PREPARACION"
    : readyOrActive === jobs.length ? "LISTA_PARA_TECNICO" : "PARCIAL_LISTA";
}

function frpPaymentApprovedLegacy(order) {
  return Boolean(
    order?.checklist?.paymentValidated
    || order?.paymentStatus === "PAGO_VALIDADO"
    || order?.paymentStatus === "COMPROBANTE_RECIBIDO"
  );
}

function activeJobsForDirectFinalize(jobs) {
  return jobs.filter((candidate) => candidate.status !== "CANCELADO");
}

function directFinalizeStatus(job) {
  return job?.status || "ESPERANDO_PREPARACION";
}

export function applyFrpJobDirectFinalizeLegacyState({
  job,
  order = null,
  jobs = [],
  portalItem = null,
  portalOrder = null,
  userId,
  userRole = "",
  finalLog = "",
  finalImages = [],
  doneAt,
  ardCode = "",
}) {
  if (!job || !order) {
    return { ok: false, status: 404, error: "Trabajo FRP no encontrado." };
  }
  if (!frpPaymentApprovedLegacy(order)) {
    return { ok: false, status: 400, error: "El pago debe estar aprobado antes de finalizar." };
  }
  if (job.technicianId && job.technicianId !== userId && userRole !== "ADMIN") {
    return { ok: false, status: 403, error: "Este trabajo lo tomo otro tecnico." };
  }
  if (job.status === "FINALIZADO") {
    return {
      ok: true,
      alreadyFinalized: true,
      job,
      order,
      portalItem,
      portalOrder,
      auditAction: "",
      auditDetail: { code: job.code, order: order.code, ardCode: job.ardCode || "" },
      publishReason: "frp_job_done",
    };
  }
  const allowedStatuses = ["ESPERANDO_PREPARACION", "ESPERANDO_CLIENTE", "LISTO_PARA_TECNICO", "EN_PROCESO"];
  if (!allowedStatuses.includes(directFinalizeStatus(job))) {
    return { ok: false, status: 400, error: "Solo puedes finalizar un equipo aprobado y accionable." };
  }
  const activeJobs = activeJobsForDirectFinalize(jobs.length ? jobs : [job]);
  const jobSequence = Number(job.sequence || 0);
  if (jobSequence > 1) {
    const blockingPrior = activeJobs.find((candidate) => (
      Number(candidate.sequence || 0) > 0
      && Number(candidate.sequence || 0) < jobSequence
      && candidate.status !== "FINALIZADO"
    ));
    if (blockingPrior) {
      return { ok: false, status: 409, error: "Primero finaliza el equipo anterior de esta orden." };
    }
  }

  const nextJob = {
    ...job,
    status: "FINALIZADO",
    finalLog: finalLog || job.finalLog || "",
    ardCode: job.ardCode || ardCode || "",
    doneAt,
    updatedAt: doneAt,
    technicianId: job.technicianId || userId,
  };
  if (finalImages.length) nextJob.finalImages = finalImages;
  const nextJobs = jobs.length
    ? jobs.map((candidate) => (candidate.id === nextJob.id ? nextJob : candidate))
    : [nextJob];
  const nextOrder = {
    ...order,
    checklist: { ...jsonObject(order.checklist) },
  };
  const previousOrderStatus = nextOrder.orderStatus;
  syncFrpOrderStatusLegacy(nextOrder, nextJobs, doneAt);
  if (nextOrder.orderStatus !== previousOrderStatus) nextOrder.updatedAt = doneAt;

  const activeNextJobs = activeJobsForDirectFinalize(nextJobs);
  const allDone = activeNextJobs.length > 0 && activeNextJobs.every((candidate) => candidate.status === "FINALIZADO");
  const nextPortalItem = portalItem
    ? {
        ...portalItem,
        status: "FINALIZADO",
        doneAt,
        updatedAt: doneAt,
      }
    : null;
  const nextPortalOrder = portalOrder
    ? {
        ...portalOrder,
        publicStatus: allDone ? "FINALIZADO" : (portalOrder.publicStatus || "EN_PREPARACION"),
        updatedAt: allDone ? doneAt : (portalOrder.updatedAt || doneAt),
      }
    : null;

  return {
    ok: true,
    job: nextJob,
    order: nextOrder,
    portalItem: nextPortalItem,
    portalOrder: nextPortalOrder,
    auditAction: "FRP_JOB_DIRECT_DONE",
    auditDetail: {
      code: nextJob.code,
      order: nextOrder.code,
      ardCode: nextJob.ardCode,
      direct: true,
    },
    publishReason: allDone ? "frp_order_done" : "frp_job_done",
  };
}
