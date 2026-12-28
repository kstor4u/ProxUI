import { Router } from 'express'
import { noStore } from '../middleware/no-store.js'
import { healthRouter } from './health.js'
import { authRouter } from './auth.js'
import { proxmoxRouter } from './proxmox.js'
import { proxmoxSnapshotsRouter } from './proxmox-snapshots.js'
import { proxmoxBackupsRouter } from './proxmox-backups.js'
import { proxmoxProvisioningRouter } from './proxmox-provisioning.js'
import { usersRouter } from './users.js'
import { auditRouter } from './audit.js'
import { hostNetworkRouter } from './host-network.js'
import { hisRouter } from './his.js'
import { hisCatalogComparisonRouter } from './his-catalog-comparison.js'
import { hisMaintenanceRouter } from './his-maintenance.js'
import { hisDossierRouter } from './his-dossier.js'
import { notificationsRouter } from './notifications.js'
import { hisAttentionRouter } from './his-attention.js'
import { applicationCatalogRouter } from './application-catalog.js'
import { applicationTemplateRouter } from './application-templates.js'
import { applicationSecretsRouter } from './application-secrets.js'
import { applicationDeploymentsRouter } from './application-deployments.js'
<<<<<<< main
import { remoteAccessRouter } from './remote-access.js'
import { wireGuardDevicesRouter } from './wireguard-devices.js'
import { sshDevicesRouter } from './ssh-devices.js'
=======
import { remoteAccessRouter } from './remote-access.js'
>>>>>>> preprod

export const apiRouter = Router()
apiRouter.use(noStore)
apiRouter.use('/health', healthRouter)
<<<<<<< main
apiRouter.use('/remote-access', remoteAccessRouter)
apiRouter.use('/wireguard', wireGuardDevicesRouter)
apiRouter.use('/ssh', sshDevicesRouter)
=======
apiRouter.use('/remote-access', remoteAccessRouter)
>>>>>>> preprod
apiRouter.use('/auth', authRouter)
apiRouter.use('/proxmox', proxmoxRouter)
apiRouter.use('/proxmox', proxmoxSnapshotsRouter)
apiRouter.use('/proxmox', proxmoxBackupsRouter)
apiRouter.use('/proxmox', proxmoxProvisioningRouter)
apiRouter.use('/users', usersRouter)
apiRouter.use('/audit', auditRouter)
apiRouter.use('/host-network', hostNetworkRouter)
apiRouter.use('/his', hisRouter)
apiRouter.use('/his/catalog', hisCatalogComparisonRouter)
apiRouter.use('/notifications', notificationsRouter)
apiRouter.use('/his/attention', hisAttentionRouter)
apiRouter.use('/his/operations-dossier', hisDossierRouter)
apiRouter.use('/his/maintenance-plans', hisMaintenanceRouter)
apiRouter.use('/catalog/applications', applicationCatalogRouter)
apiRouter.use('/catalog/templates', applicationTemplateRouter)
apiRouter.use('/catalog/secrets', applicationSecretsRouter)
apiRouter.use('/catalog/deployments', applicationDeploymentsRouter)
