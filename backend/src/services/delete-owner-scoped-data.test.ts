import { beforeEach, describe, expect, it, vi } from 'vitest'
const { purge } = vi.hoisted(() => ({ purge: {
  ApplicationCatalogEntry: vi.fn(),
  ApplicationDeploymentPlan: vi.fn(),
  ApplicationDeploymentPlanEvent: vi.fn(),
  ApplicationDeploymentTemplate: vi.fn(),
  HisAdapterReceipt: vi.fn(),
  HisAdapterRequestNonce: vi.fn(),
  HisAdapterTrustKey: vi.fn(),
  HisAgentPreprodAttestation: vi.fn(),
  HisAttentionEvent: vi.fn(),
  HisBackupPolicy: vi.fn(),
  HisBackupVerification: vi.fn(),
  HisMaintenancePlan: vi.fn(),
  HisOperationPlan: vi.fn(),
  HisOperatorChangePlanDraft: vi.fn(),
  HisOperatorChangeReview: vi.fn(),
  HisOperatorReview: vi.fn(),
  HisReconciliationRecord: vi.fn(),
  HisRuntimeRecord: vi.fn(),
  HisStatusObservation: vi.fn(),
  HisVersionObservation: vi.fn(),
  HisVersionSourcePolicy: vi.fn(),
  NotificationDelivery: vi.fn(),
  ProxmoxTask: vi.fn(),
  ProxmoxMutation: vi.fn(),
  ServerConnection: vi.fn(),
  TelegramAlertSubscription: vi.fn(),
  secrets: vi.fn(),
} }))
vi.mock('../models/ApplicationCatalogEntry.js', () => ({ ApplicationCatalogEntry: { deleteMany: purge.ApplicationCatalogEntry } }))
vi.mock('../models/ApplicationDeploymentPlan.js', () => ({ ApplicationDeploymentPlan: { deleteMany: purge.ApplicationDeploymentPlan } }))
vi.mock('../models/ApplicationDeploymentPlanEvent.js', () => ({ ApplicationDeploymentPlanEvent: { deleteMany: purge.ApplicationDeploymentPlanEvent } }))
vi.mock('../models/ApplicationDeploymentTemplate.js', () => ({ ApplicationDeploymentTemplate: { deleteMany: purge.ApplicationDeploymentTemplate } }))
vi.mock('../models/HisAdapterReceipt.js', () => ({ HisAdapterReceipt: { deleteMany: purge.HisAdapterReceipt } }))
vi.mock('../models/HisAdapterRequestNonce.js', () => ({ HisAdapterRequestNonce: { deleteMany: purge.HisAdapterRequestNonce } }))
vi.mock('../models/HisAdapterTrustKey.js', () => ({ HisAdapterTrustKey: { deleteMany: purge.HisAdapterTrustKey } }))
vi.mock('../models/HisAgentPreprodAttestation.js', () => ({ HisAgentPreprodAttestation: { deleteMany: purge.HisAgentPreprodAttestation } }))
vi.mock('../models/HisAttentionEvent.js', () => ({ HisAttentionEvent: { deleteMany: purge.HisAttentionEvent } }))
vi.mock('../models/HisBackupPolicy.js', () => ({ HisBackupPolicy: { deleteMany: purge.HisBackupPolicy } }))
vi.mock('../models/HisBackupVerification.js', () => ({ HisBackupVerification: { deleteMany: purge.HisBackupVerification } }))
vi.mock('../models/HisMaintenancePlan.js', () => ({ HisMaintenancePlan: { deleteMany: purge.HisMaintenancePlan } }))
vi.mock('../models/HisOperationPlan.js', () => ({ HisOperationPlan: { deleteMany: purge.HisOperationPlan } }))
vi.mock('../models/HisOperatorChangePlanDraft.js', () => ({ HisOperatorChangePlanDraft: { deleteMany: purge.HisOperatorChangePlanDraft } }))
vi.mock('../models/HisOperatorChangeReview.js', () => ({ HisOperatorChangeReview: { deleteMany: purge.HisOperatorChangeReview } }))
vi.mock('../models/HisOperatorReview.js', () => ({ HisOperatorReview: { deleteMany: purge.HisOperatorReview } }))
vi.mock('../models/HisReconciliationRecord.js', () => ({ HisReconciliationRecord: { deleteMany: purge.HisReconciliationRecord } }))
vi.mock('../models/HisRuntimeRecord.js', () => ({ HisRuntimeRecord: { deleteMany: purge.HisRuntimeRecord } }))
vi.mock('../models/HisStatusObservation.js', () => ({ HisStatusObservation: { deleteMany: purge.HisStatusObservation } }))
vi.mock('../models/HisVersionObservation.js', () => ({ HisVersionObservation: { deleteMany: purge.HisVersionObservation } }))
vi.mock('../models/HisVersionSourcePolicy.js', () => ({ HisVersionSourcePolicy: { deleteMany: purge.HisVersionSourcePolicy } }))
vi.mock('../models/NotificationDelivery.js', () => ({ NotificationDelivery: { deleteMany: purge.NotificationDelivery } }))
vi.mock('../models/ProxmoxTask.js', () => ({ ProxmoxTask: { deleteMany: purge.ProxmoxTask } }))
vi.mock('../models/ProxmoxMutation.js', () => ({ ProxmoxMutation: { deleteMany: purge.ProxmoxMutation } }))
vi.mock('../models/ServerConnection.js', () => ({ ServerConnection: { deleteMany: purge.ServerConnection } }))
vi.mock('../models/TelegramAlertSubscription.js', () => ({ TelegramAlertSubscription: { deleteMany: purge.TelegramAlertSubscription } }))
vi.mock('./application-secrets.js', () => ({ deleteApplicationSecretsForOwner: purge.secrets }))

import { deleteOwnerScopedData } from './delete-owner-scoped-data.js'

const ownerId = '507f1f77bcf86cd799439011'

describe('owner-scoped data erasure', () => {
  beforeEach(() => vi.clearAllMocks())

  it('runs every owner-data purge and reports the number of collections processed', async () => {
    const operations = Array.from({ length: 26 }, () => vi.fn().mockResolvedValue({ deletedCount: 1 }))
    await expect(deleteOwnerScopedData(ownerId, operations)).resolves.toEqual({ collectionsProcessed: 26 })
    for (const operation of operations) expect(operation).toHaveBeenCalledOnce()
  })


  it('applies the exact owner filter to every default collection purge', async () => {
    for (const operation of Object.values(purge)) operation.mockResolvedValue({ deletedCount: 0 })
    await deleteOwnerScopedData(ownerId)
    expect(purge.ApplicationCatalogEntry).toHaveBeenCalledWith({ ownerId })
    expect(purge.ApplicationDeploymentPlan).toHaveBeenCalledWith({ ownerId })
    expect(purge.ApplicationDeploymentPlanEvent).toHaveBeenCalledWith({ ownerId })
    expect(purge.ApplicationDeploymentTemplate).toHaveBeenCalledWith({ ownerId })
    expect(purge.HisAdapterReceipt).toHaveBeenCalledWith({ ownerId })
    expect(purge.HisAdapterRequestNonce).toHaveBeenCalledWith({ ownerId })
    expect(purge.HisAdapterTrustKey).toHaveBeenCalledWith({ ownerId })
    expect(purge.HisAgentPreprodAttestation).toHaveBeenCalledWith({ ownerId })
    expect(purge.HisAttentionEvent).toHaveBeenCalledWith({ ownerId })
    expect(purge.HisBackupPolicy).toHaveBeenCalledWith({ ownerId })
    expect(purge.HisBackupVerification).toHaveBeenCalledWith({ ownerId })
    expect(purge.HisMaintenancePlan).toHaveBeenCalledWith({ ownerId })
    expect(purge.HisOperationPlan).toHaveBeenCalledWith({ ownerId })
    expect(purge.HisOperatorChangePlanDraft).toHaveBeenCalledWith({ ownerId })
    expect(purge.HisOperatorChangeReview).toHaveBeenCalledWith({ ownerId })
    expect(purge.HisOperatorReview).toHaveBeenCalledWith({ ownerId })
    expect(purge.HisReconciliationRecord).toHaveBeenCalledWith({ ownerId })
    expect(purge.HisRuntimeRecord).toHaveBeenCalledWith({ ownerId })
    expect(purge.HisStatusObservation).toHaveBeenCalledWith({ ownerId })
    expect(purge.HisVersionObservation).toHaveBeenCalledWith({ ownerId })
    expect(purge.HisVersionSourcePolicy).toHaveBeenCalledWith({ ownerId })
    expect(purge.NotificationDelivery).toHaveBeenCalledWith({ ownerId })
    expect(purge.ProxmoxTask).toHaveBeenCalledWith({ ownerId })
    expect(purge.ProxmoxMutation).toHaveBeenCalledWith({ ownerId })
    expect(purge.ServerConnection).toHaveBeenCalledWith({ ownerId })
    expect(purge.secrets).toHaveBeenCalledWith(ownerId)
    expect(purge.TelegramAlertSubscription).toHaveBeenCalledWith({ userId: ownerId })
  })

  it('rejects invalid owners before starting any deletion', async () => {
    const operation = vi.fn().mockResolvedValue(undefined)
    await expect(deleteOwnerScopedData('not-an-object-id', [operation])).rejects.toThrow('Invalid owner for data erasure')
    expect(operation).not.toHaveBeenCalled()
  })

  it('propagates a failed purge so account deletion cannot continue', async () => {
    const failure = new Error('database unavailable')
    const operations = [vi.fn().mockResolvedValue(undefined), vi.fn().mockRejectedValue(failure)]
    await expect(deleteOwnerScopedData(ownerId, operations)).rejects.toBe(failure)
    expect(operations[0]).toHaveBeenCalledOnce()
    expect(operations[1]).toHaveBeenCalledOnce()
  })
})
