// DSH authenticates required routes before calling handler(req, res, peer).
export function managementRejection(peer) {
  try {
    const aborted = peer?.signal?.aborted
    if (aborted === true) return 401
    if (aborted !== false) return 503
    return peer.principal?.kind === 'owner' ? 0 : 403
  } catch { return 503 }
}
