import mongoose, { type Model } from 'mongoose'

export type AuditAction =
  | 'auth.login'
  | 'auth.logout'
  | 'user.create'
  | 'user.role.update'
  | 'user.delete'
  | 'proxmox.server.create'
  | 'proxmox.server.delete'
  | 'proxmox.server.test'
  | 'proxmox.mutation.reconcile'
  | 'proxmox.mutation.intent'
  | 'proxmox.guest.start'
  | 'proxmox.guest.shutdown'
  | 'proxmox.guest.reboot'
  | 'proxmox.snapshot.create'
  | 'proxmox.snapshot.delete'
  | 'proxmox.snapshot.rollback'
  | 'proxmox.backup.create'
  | 'proxmox.backup.restore'
  | 'proxmox.guest.create'
  | 'proxmox.guest.config.update'
  | 'his.status.request'
  | 'his.preflight.request'
  | 'his.operator.review'
  | 'his.operator.change.review'
  | 'his.operator.change.plan.draft'
  | 'his.operator.change.plan.decision'
  | 'his.operator.reconciliation.signed'
  | 'his.adapter.key.emergency_stop'
  | 'his.adapter.preprod.submit'
  | 'his.adapter.preprod.approve'
  | 'his.adapter.preprod.reject'
  | 'his.adapter.preprod.revoke'
  | 'his.adapter.key.revoke'
  | 'his.adapter.key.activate'
  | 'his.adapter.key.register'
  | 'his.backup.policy' | 'his.backup.probe' | 'his.maintenance.plan' | 'his.maintenance.approve' | 'his.runtime.declare' | 'his.runtime.remove' | 'his.dossier.export'
  | 'his.attention.acknowledge'
  | 'his.attention.reopen'
  | 'his.version.source.policy'
  | 'his.version.source.sync'
  | 'catalog.template.create'
  | 'catalog.template.trust'
  | 'catalog.deployment.plan.create'
  | 'catalog.deployment.plan.batch'
  | 'catalog.deployment.plan.approve'
  | 'catalog.deployment.plan.revoke'
  | 'catalog.application.create'
  | 'catalog.application.signature.verify'
  | 'catalog.application.favorite.add'
  | 'catalog.application.favorite.remove'
  | 'catalog.secret.create'
  | 'catalog.secret.revoke'
<<<<<<< main
  | 'security.remote_access.update'
  | 'wireguard.device.create'
  | 'wireguard.device.revoke'
  | 'wireguard.device.config.export'
  | 'ssh.device.create'
  | 'ssh.device.revoke'
=======
  | 'security.remote_access.update'
>>>>>>> preprod

interface AuditLogRecord {
  actorId?: string
  actorEmail: string
  action: AuditAction
  targetType: 'user' | 'server' | 'session' | 'guest' | 'service' | 'attention-event' | 'backup'
  targetId?: string
  targetLabel?: string
  details?: Record<string, string | number | boolean>
  ipAddress?: string
  createdAt?: Date
  updatedAt?: Date
}

const auditLogSchema = new mongoose.Schema<AuditLogRecord>({
  actorId: { type: String, default: null, index: true },
  actorEmail: { type: String, required: true, maxlength: 254 },
  action: {
    type: String,
    enum: [
      'auth.login', 'auth.logout',
      'user.create', 'user.role.update', 'user.delete',
      'proxmox.server.create', 'proxmox.server.delete', 'proxmox.server.test', 'proxmox.mutation.reconcile', 'proxmox.mutation.intent',
      'proxmox.guest.start', 'proxmox.guest.shutdown', 'proxmox.guest.reboot',
      'proxmox.snapshot.create', 'proxmox.snapshot.delete', 'proxmox.snapshot.rollback',
      'proxmox.backup.create', 'proxmox.backup.restore', 'proxmox.guest.create', 'proxmox.guest.config.update',
<<<<<<< main
      'his.status.request', 'his.preflight.request', 'his.operator.review', 'his.operator.change.review', 'his.operator.change.plan.draft', 'his.operator.change.plan.decision', 'his.operator.reconciliation.signed', 'his.adapter.key.register', 'his.adapter.key.activate', 'his.adapter.key.revoke', 'his.adapter.key.emergency_stop', 'his.adapter.preprod.submit', 'his.adapter.preprod.approve', 'his.adapter.preprod.reject', 'his.adapter.preprod.revoke', 'his.backup.policy', 'his.backup.probe', 'his.maintenance.plan', 'his.maintenance.approve', 'his.dossier.export', 'his.attention.acknowledge', 'his.attention.reopen', 'his.version.source.policy', 'his.version.source.sync', 'catalog.template.create', 'catalog.template.trust', 'catalog.deployment.plan.create', 'catalog.deployment.plan.batch', 'catalog.deployment.plan.approve', 'catalog.deployment.plan.revoke', 'catalog.application.create', 'catalog.application.signature.verify', 'catalog.application.favorite.add', 'catalog.application.favorite.remove',
      'catalog.secret.create', 'catalog.secret.revoke', 'security.remote_access.update', 'wireguard.device.create', 'wireguard.device.revoke', 'wireguard.device.config.export', 'ssh.device.create', 'ssh.device.revoke',
=======
      'his.status.request', 'his.preflight.request', 'his.operator.review', 'his.operator.change.review', 'his.operator.change.plan.draft', 'his.operator.change.plan.decision', 'his.operator.reconciliation.signed', 'his.adapter.key.register', 'his.adapter.key.activate', 'his.adapter.key.revoke', 'his.adapter.key.emergency_stop', 'his.adapter.preprod.submit', 'his.adapter.preprod.approve', 'his.adapter.preprod.reject', 'his.adapter.preprod.revoke', 'his.backup.policy', 'his.backup.probe', 'his.maintenance.plan', 'his.maintenance.approve', 'his.dossier.export', 'his.attention.acknowledge', 'his.attention.reopen', 'his.version.source.policy', 'his.version.source.sync', 'catalog.template.create', 'catalog.template.trust', 'catalog.deployment.plan.create', 'catalog.deployment.plan.batch', 'catalog.deployment.plan.approve', 'catalog.deployment.plan.revoke', 'catalog.application.create', 'catalog.application.signature.verify', 'catalog.application.favorite.add', 'catalog.application.favorite.remove',
      'catalog.secret.create', 'catalog.secret.revoke', 'security.remote_access.update',
>>>>>>> preprod
    ],
    required: true,
    index: true,
  },
  targetType: { type: String, enum: ['user', 'server', 'session', 'guest', 'service', 'attention-event', 'backup'], required: true },
  targetId: { type: String, maxlength: 128, default: null },
  targetLabel: { type: String, maxlength: 254, default: null },
  // Deliberately limited to safe scalar metadata; never store credentials or request bodies.
  details: { type: mongoose.Schema.Types.Mixed, default: undefined },
  ipAddress: { type: String, maxlength: 64, default: null },
}, { timestamps: true, versionKey: false })

auditLogSchema.index({ createdAt: -1 })

export const AuditLog = (mongoose.models.AuditLog as Model<AuditLogRecord> | undefined)
  ?? mongoose.model<AuditLogRecord>('AuditLog', auditLogSchema)
