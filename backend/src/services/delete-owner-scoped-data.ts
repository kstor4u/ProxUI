import { Types } from 'mongoose'
import { ApplicationCatalogEntry } from '../models/ApplicationCatalogEntry.js'
import { ApplicationDeploymentPlan } from '../models/ApplicationDeploymentPlan.js'
import { ApplicationDeploymentPlanEvent } from '../models/ApplicationDeploymentPlanEvent.js'
import { ApplicationDeploymentTemplate } from '../models/ApplicationDeploymentTemplate.js'
import { HisAdapterReceipt } from '../models/HisAdapterReceipt.js'
import { HisAdapterRequestNonce } from '../models/HisAdapterRequestNonce.js'
import { HisAdapterTrustKey } from '../models/HisAdapterTrustKey.js'
import { HisAgentPreprodAttestation } from '../models/HisAgentPreprodAttestation.js'
import { HisAttentionEvent } from '../models/HisAttentionEvent.js'
import { HisBackupPolicy } from '../models/HisBackupPolicy.js'
import { HisBackupVerification } from '../models/HisBackupVerification.js'
import { HisMaintenancePlan } from '../models/HisMaintenancePlan.js'
import { HisOperationPlan } from '../models/HisOperationPlan.js'
import { HisOperatorChangePlanDraft } from '../models/HisOperatorChangePlanDraft.js'
import { HisOperatorChangeReview } from '../models/HisOperatorChangeReview.js'
import { HisOperatorReview } from '../models/HisOperatorReview.js'
import { HisReconciliationRecord } from '../models/HisReconciliationRecord.js'
import { HisRuntimeRecord } from '../models/HisRuntimeRecord.js'
import { HisStatusObservation } from '../models/HisStatusObservation.js'
import { HisVersionObservation } from '../models/HisVersionObservation.js'
import { HisVersionSourcePolicy } from '../models/HisVersionSourcePolicy.js'
import { NotificationDelivery } from '../models/NotificationDelivery.js'
import { ProxmoxTask } from '../models/ProxmoxTask.js'
import { ProxmoxMutation } from '../models/ProxmoxMutation.js'
import { ServerConnection } from '../models/ServerConnection.js'
import { TelegramAlertSubscription } from '../models/TelegramAlertSubscription.js'
import { deleteApplicationSecretsForOwner } from './application-secrets.js'

/**
 * Erase all user-owned operational data before deleting the account itself.
 * Audit records are intentionally retained as security evidence; global bot/alert
 * cursors are not user-owned and are therefore not part of this cleanup.
 */
export async function deleteOwnerScopedData(
  ownerId: string,
  injectedOperations?: Array<() => Promise<unknown>>,
) {
  if (!Types.ObjectId.isValid(ownerId)) throw new Error('Invalid owner for data erasure')

  const operations = injectedOperations ?? [
    () => ApplicationCatalogEntry.deleteMany({ ownerId }),
    () => ApplicationDeploymentPlan.deleteMany({ ownerId }),
    () => ApplicationDeploymentPlanEvent.deleteMany({ ownerId }),
    () => ApplicationDeploymentTemplate.deleteMany({ ownerId }),
    () => deleteApplicationSecretsForOwner(ownerId),
    () => HisAdapterReceipt.deleteMany({ ownerId }),
    () => HisAdapterRequestNonce.deleteMany({ ownerId }),
    () => HisAdapterTrustKey.deleteMany({ ownerId }),
    () => HisAgentPreprodAttestation.deleteMany({ ownerId }),
    () => HisAttentionEvent.deleteMany({ ownerId }),
    () => HisBackupPolicy.deleteMany({ ownerId }),
    () => HisBackupVerification.deleteMany({ ownerId }),
    () => HisMaintenancePlan.deleteMany({ ownerId }),
    () => HisOperationPlan.deleteMany({ ownerId }),
    () => HisOperatorChangePlanDraft.deleteMany({ ownerId }),
    () => HisOperatorChangeReview.deleteMany({ ownerId }),
    () => HisOperatorReview.deleteMany({ ownerId }),
    () => HisReconciliationRecord.deleteMany({ ownerId }),
    () => HisRuntimeRecord.deleteMany({ ownerId }),
    () => HisStatusObservation.deleteMany({ ownerId }),
    () => HisVersionObservation.deleteMany({ ownerId }),
    () => HisVersionSourcePolicy.deleteMany({ ownerId }),
    () => NotificationDelivery.deleteMany({ ownerId }),
    () => ProxmoxTask.deleteMany({ ownerId }),
    () => ProxmoxMutation.deleteMany({ ownerId }),
    () => ServerConnection.deleteMany({ ownerId }),
    () => TelegramAlertSubscription.deleteMany({ userId: ownerId }),
  ]

  // Run every scoped purge; if any fails, keep the account and return an error so
  // an administrator can retry. Successful deletions are idempotent on retry.
  await Promise.all(operations.map((operation) => operation()))
  return { collectionsProcessed: operations.length }
}
