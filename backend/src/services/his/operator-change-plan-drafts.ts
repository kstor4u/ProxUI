import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import { Types } from 'mongoose'
import { z } from 'zod'
import { HisOperatorChangePlanDraft } from '../../models/HisOperatorChangePlanDraft.js'
import { HisOperatorChangeReview } from '../../models/HisOperatorChangeReview.js'
import { HisStatusObservation } from '../../models/HisStatusObservation.js'
import { hisServices } from './catalog.js'

const hostname = z.string().min(1).max(253).regex(/^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)(?:\.(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?))*$/)
const dnsValue = z.string().min(1).max(253).refine((value) => isIP(value) !== 0 || hostname.safeParse(value).success, 'Invalid DNS target')
const dnsProposal = z.object({
  recordName: hostname,
  recordType: z.enum(['A', 'AAAA', 'CNAME']),
  targetValue: dnsValue,
  ttlSeconds: z.number().int().min(60).max(86400),
}).strict().superRefine((value, ctx) => {
  if (value.recordType === 'A' && isIP(value.targetValue) !== 4) ctx.addIssue({ code: 'custom', path: ['targetValue'], message: 'A records require IPv4' })
  if (value.recordType === 'AAAA' && isIP(value.targetValue) !== 6) ctx.addIssue({ code: 'custom', path: ['targetValue'], message: 'AAAA records require IPv6' })
  if (value.recordType === 'CNAME' && (isIP(value.targetValue) !== 0 || !hostname.safeParse(value.targetValue).success)) ctx.addIssue({ code: 'custom', path: ['targetValue'], message: 'CNAME records require a hostname' })
})
const tlsProposal = z.object({
  hostname,
  expectedSans: z.array(hostname).min(1).max(30),
  certificateSource: z.enum(['existing-acme', 'new-acme']),
  challengeMethod: z.enum(['http-01', 'dns-01']),
}).strict().superRefine((value, ctx) => {
  if (!value.expectedSans.includes(value.hostname)) ctx.addIssue({ code: 'custom', path: ['expectedSans'], message: 'Expected SANs must include the target hostname' })
})
const routeProposal = z.object({
  routeFile: z.string().min(1).max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*\\.subdomain\\.conf$/),
  serviceId: z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9-]*$/)
    .refine((serviceId) => hisServices.some((service) => service.id === serviceId), 'Unknown HIS service'),
  upstreamHost: z.string().min(1).max(253).refine((value) => {
    if (/^(?:\\d{1,3}\\.){3}\\d{1,3}$/.test(value)) return isIP(value) === 4
    return hostname.safeParse(value).success
  }, 'Invalid upstream host'),
  upstreamPort: z.number().int().min(1).max(65535),
}).strict()

export const hisOperatorChangePlanDraftInputSchema = z.object({
  idempotencyKey: z.string().min(8).max(128).regex(/^[A-Za-z0-9._:-]+$/),
  proposal: z.unknown(),
}).strict()

export class HisOperatorChangePlanDraftError extends Error {
  constructor(readonly code: 'invalid' | 'not_found' | 'not_accepted' | 'conflict' | 'expired', message: string) {
    super(message)
    this.name = 'HisOperatorChangePlanDraftError'
  }
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function planDetails(kind: string) {
  if (kind === 'dns-record-review') return {
    preconditions: [
      'Vérifier la zone autoritaire, le propriétaire et les enregistrements existants depuis les résolveurs LAN et WAN.',
      'Confirmer indépendamment la cible et son adresse ; ne pas déduire une IP depuis l’inventaire.',
      'Vérifier le TTL, les conflits et le comportement split-horizon.',
    ],
    impacts: ['La propagation DNS peut être différée par les caches et le TTL.', 'Une cible erronée peut rendre le service inaccessible ou le détourner.'],
    rollback: 'Restaurer la valeur précédente documentée, puis vérifier la résolution depuis LAN et WAN.',
  }
  if (kind === 'tls-san-review') return {
    preconditions: [
      'Vérifier le certificat actuellement servi, sa chaîne de confiance, son expiration et ses SAN depuis un client.',
      'Confirmer la propriété du domaine et la disponibilité du challenge ACME choisi.',
      'Vérifier les autres hôtes couverts et les dépendances avant tout changement.',
    ],
    impacts: ['Un renouvellement ou remplacement peut affecter tous les hôtes couverts par le certificat.', 'Un challenge inaccessible peut interrompre le renouvellement.'],
    rollback: 'Conserver le certificat et la configuration précédents ; rétablir leur référence puis vérifier la chaîne TLS depuis un client.',
  }
  return {
    preconditions: [
      'Vérifier le fichier SWAG exact et son propriétaire ; le nom de fichier ne constitue pas une preuve de destination.',
      'Confirmer l’identité du service dans le catalogue et le runtime, puis tester l’upstream depuis le réseau SWAG.',
      'Vérifier les règles d’accès, les dépendances, les ports et les éventuels chemins WebSocket.',
    ],
    impacts: ['Une mauvaise destination peut exposer un service interne ou casser une route existante.', 'Le changement peut affecter les règles d’authentification et les clients.'],
    rollback: 'Sauvegarder le fichier existant, restaurer cette copie et valider la configuration avant tout rechargement manuel.',
  }
}

export async function listHisOperatorChangePlanDrafts(ownerId: string) {
  if (!Types.ObjectId.isValid(ownerId)) throw new Error('Invalid change plan draft owner')
  const activeDrafts = await HisOperatorChangePlanDraft.find({
    ownerId, status: { $in: ['draft', 'approved-for-manual-review'] },
  }).select('_id previewId status').lean()
  if (activeDrafts.length) {
    const [latestObservation, reviews] = await Promise.all([
      HisStatusObservation.findOne({ ownerId, serviceId: 'swag' }).sort({ observedAt: -1 }).lean(),
      HisOperatorChangeReview.find({ ownerId, previewId: { $in: activeDrafts.map((draft) => draft.previewId) } })
        .select('previewId decision reviewedAt sourceJobId routeSnapshotDigest').lean(),
    ])
    const reviewsByPreview = new Map(reviews.map((review) => [review.previewId, review]))
    const observedAt = latestObservation?.observedAt instanceof Date
      ? latestObservation.observedAt : new Date(latestObservation?.observedAt ?? Number.NaN)
    const now = Date.now()
    const snapshotFresh = Boolean(latestObservation?.routeSnapshotDigest
      && Number.isFinite(observedAt.getTime()) && now >= observedAt.getTime()
      && now - observedAt.getTime() <= 5 * 60 * 1000)
    await Promise.all(activeDrafts.map(async (draft) => {
      const review = reviewsByPreview.get(draft.previewId)
      const reviewAt = review?.reviewedAt instanceof Date ? review.reviewedAt : new Date(review?.reviewedAt ?? Number.NaN)
      const staleReason = !latestObservation ? 'observation-missing'
        : !snapshotFresh ? 'observation-stale'
          : !review?.routeSnapshotDigest || !review.sourceJobId || review.decision !== 'accepted_for_planning' || !Number.isFinite(reviewAt.getTime()) ? 'review-missing'
            : observedAt.getTime() > reviewAt.getTime() || review.sourceJobId !== latestObservation?.jobId ? 'observation-superseded'
              : review.routeSnapshotDigest !== latestObservation.routeSnapshotDigest ? 'snapshot-changed' : undefined
      if (staleReason) {
        await HisOperatorChangePlanDraft.findOneAndUpdate(
          { _id: draft._id, ownerId, status: draft.status },
          { $set: { status: 'stale', staleReason, staleAt: new Date(now) } },
          { new: true, runValidators: true },
        )
      }
    }))
  }
  return HisOperatorChangePlanDraft.find({ ownerId })
    .select('previewId findingId serviceId kind idempotencyKey planDigest sourceJobId routeSnapshotDigest sourceObservedAt sourceReviewedAt proposal preconditions impacts rollback status staleReason staleAt executionAvailable expiresAt createdAt')
    .sort({ createdAt: -1 }).limit(100).lean()
}

export async function createHisOperatorChangePlanDraft(input: {
  ownerId: string
  actorId: string
  previewId: string
  request: unknown
}) {
  if (![input.ownerId, input.actorId].every(Types.ObjectId.isValid)) throw new HisOperatorChangePlanDraftError('invalid', 'Invalid change plan draft identity')
  if (!/^[A-Za-z0-9:._*|\/-]{1,320}$/.test(input.previewId)) throw new HisOperatorChangePlanDraftError('invalid', 'Invalid preview identity')
  const parsed = hisOperatorChangePlanDraftInputSchema.safeParse(input.request)
  if (!parsed.success) throw new HisOperatorChangePlanDraftError('invalid', 'Invalid change plan draft request')
  const review = await HisOperatorChangeReview.findOne({ ownerId: input.ownerId, previewId: input.previewId }).lean()
  if (!review) throw new HisOperatorChangePlanDraftError('not_found', 'Operator change review not found')
  if (review.decision !== 'accepted_for_planning') throw new HisOperatorChangePlanDraftError('not_accepted', 'Preview must be accepted for planning')
  const reviewedAt = review.reviewedAt instanceof Date ? review.reviewedAt : new Date(review.reviewedAt)
  const reviewAgeMs = Date.now() - reviewedAt.getTime()
  if (!Number.isFinite(reviewAgeMs) || reviewAgeMs < 0 || reviewAgeMs > 24 * 60 * 60 * 1000) {
    throw new HisOperatorChangePlanDraftError('expired', 'Operator change review is stale; refresh observations and review the finding again')
  }
  const latestSwagObservation = await HisStatusObservation.findOne({ ownerId: input.ownerId, serviceId: 'swag' })
    .sort({ observedAt: -1 }).lean()
  const swagObservedAt = latestSwagObservation?.observedAt instanceof Date
    ? latestSwagObservation.observedAt : new Date(latestSwagObservation?.observedAt ?? Number.NaN)
  if (!Number.isFinite(swagObservedAt.getTime()) || swagObservedAt.getTime() > reviewedAt.getTime()
    || Date.now() - swagObservedAt.getTime() > 5 * 60 * 1000
    || !latestSwagObservation?.jobId || latestSwagObservation.jobId !== review.sourceJobId
    || !latestSwagObservation?.routeSnapshotDigest
    || latestSwagObservation.routeSnapshotDigest !== review.routeSnapshotDigest) {
    throw new HisOperatorChangePlanDraftError('expired', 'SWAG observations changed or became stale after review; refresh the observation and review the finding again')
  }
  const proposalSchema = review.kind === 'dns-record-review' ? dnsProposal : review.kind === 'tls-san-review' ? tlsProposal : routeProposal
  const proposal = proposalSchema.safeParse(parsed.data.proposal)
  if (!proposal.success) throw new HisOperatorChangePlanDraftError('invalid', 'Proposal does not match the reviewed change type')
  const findingHostname = review.findingId.split(':').at(-1)?.toLowerCase()
  const proposalHostname = 'recordName' in proposal.data ? proposal.data.recordName : 'hostname' in proposal.data ? proposal.data.hostname : undefined
  if (proposalHostname !== undefined && proposalHostname.toLowerCase() !== findingHostname) {
    throw new HisOperatorChangePlanDraftError('invalid', 'Proposal hostname must match the reviewed finding')
  }
  const details = planDetails(review.kind)
  const stable = {
    previewId: input.previewId, findingId: review.findingId, serviceId: review.serviceId,
    kind: review.kind, proposal: proposal.data, preconditions: details.preconditions,
    impacts: details.impacts, rollback: details.rollback, executionAvailable: false,
    sourceJobId: latestSwagObservation.jobId,
    routeSnapshotDigest: latestSwagObservation.routeSnapshotDigest,
    sourceObservedAt: swagObservedAt,
    sourceReviewedAt: reviewedAt,
  }
  const planDigest = digest(stable)
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
  const filter = { ownerId: input.ownerId, previewId: input.previewId, idempotencyKey: parsed.data.idempotencyKey }
  const update = { $setOnInsert: {
    ...stable, ownerId: input.ownerId, actorId: input.actorId, idempotencyKey: parsed.data.idempotencyKey,
    planDigest, status: 'draft', expiresAt,
  } }
  try {
    const saved = await HisOperatorChangePlanDraft.findOneAndUpdate(filter, update, {
      upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true,
    }).select('previewId findingId serviceId kind idempotencyKey planDigest sourceJobId routeSnapshotDigest sourceObservedAt sourceReviewedAt proposal preconditions impacts rollback status executionAvailable expiresAt createdAt').lean()
    if (saved?.planDigest !== planDigest) throw new HisOperatorChangePlanDraftError('conflict', 'Idempotency key already used for a different proposal')
    return saved
  } catch (error) {
    if (error instanceof HisOperatorChangePlanDraftError) throw error
    if ((error as { code?: number }).code !== 11000) throw error
    const existing = await HisOperatorChangePlanDraft.findOne(filter)
      .select('previewId findingId serviceId kind idempotencyKey planDigest sourceJobId routeSnapshotDigest sourceObservedAt sourceReviewedAt proposal preconditions impacts rollback status executionAvailable expiresAt createdAt').lean()
    if (existing?.planDigest === planDigest) return existing
    throw new HisOperatorChangePlanDraftError('conflict', 'Concurrent plan draft conflict or idempotency mismatch')
  }
}


export const hisOperatorChangePlanDecisionSchema = z.object({
  planDigest: z.string().regex(/^[a-f0-9]{64}$/),
  decision: z.enum(['approve-for-manual-review', 'reject']),
  acknowledgeImpacts: z.literal(true),
}).strict()

export async function decideHisOperatorChangePlanDraft(input: {
  ownerId: string
  actorId: string
  draftId: string
  decision: unknown
}) {
  if (![input.ownerId, input.actorId, input.draftId].every(Types.ObjectId.isValid)) {
    throw new HisOperatorChangePlanDraftError('invalid', 'Invalid change plan decision identity')
  }
  const parsed = hisOperatorChangePlanDecisionSchema.safeParse(input.decision)
  if (!parsed.success) throw new HisOperatorChangePlanDraftError('invalid', 'Invalid change plan decision')
  if (parsed.data.decision === 'approve-for-manual-review') {
    const draft = await HisOperatorChangePlanDraft.findOne({ _id: new Types.ObjectId(input.draftId), ownerId: input.ownerId }).lean()
    if (!draft) throw new HisOperatorChangePlanDraftError('not_found', 'Change plan draft not found')
    const review = await HisOperatorChangeReview.findOne({ ownerId: input.ownerId, previewId: draft.previewId }).lean()
    const reviewedAt = review?.reviewedAt instanceof Date ? review.reviewedAt : new Date(review?.reviewedAt ?? Number.NaN)
    const latestObservation = await HisStatusObservation.findOne({ ownerId: input.ownerId, serviceId: 'swag' }).sort({ observedAt: -1 }).lean()
    const observedAt = latestObservation?.observedAt instanceof Date ? latestObservation.observedAt : new Date(latestObservation?.observedAt ?? Number.NaN)
    if (review?.decision !== 'accepted_for_planning' || !Number.isFinite(reviewedAt.getTime())
      || !Number.isFinite(observedAt.getTime()) || observedAt.getTime() > reviewedAt.getTime()
      || Date.now() - observedAt.getTime() > 5 * 60 * 1000
      || !latestObservation?.routeSnapshotDigest
      || latestObservation.routeSnapshotDigest !== review?.routeSnapshotDigest
      || !draft.sourceJobId || latestObservation.jobId !== draft.sourceJobId
      || review?.sourceJobId !== draft.sourceJobId
      || !draft.sourceObservedAt || observedAt.getTime() !== new Date(draft.sourceObservedAt).getTime()
      || !draft.sourceReviewedAt || reviewedAt.getTime() !== new Date(draft.sourceReviewedAt).getTime()) {
      const staleReason = !latestObservation ? 'observation-missing'
        : !Number.isFinite(observedAt.getTime()) || observedAt.getTime() > Date.now()
          || Date.now() - observedAt.getTime() > 5 * 60 * 1000 ? 'observation-stale'
            : !review?.routeSnapshotDigest || !review.sourceJobId || !latestObservation?.routeSnapshotDigest || review.decision !== 'accepted_for_planning' || !Number.isFinite(reviewedAt.getTime()) ? 'review-missing'
              : observedAt.getTime() > reviewedAt.getTime() || (draft.sourceJobId && latestObservation?.jobId !== draft.sourceJobId) ? 'observation-superseded' : 'snapshot-changed'
      await HisOperatorChangePlanDraft.findOneAndUpdate(
        { _id: new Types.ObjectId(input.draftId), ownerId: input.ownerId, status: draft.status },
        { $set: { status: 'stale', staleReason, staleAt: new Date() } },
        { new: true, runValidators: true },
      )
      throw new HisOperatorChangePlanDraftError('expired', 'SWAG observations changed or became stale; refresh the observation and review the finding again')
    }
  }
  const now = new Date()
  const status = parsed.data.decision === 'approve-for-manual-review'
    ? 'approved-for-manual-review' : 'rejected'
  const updated = await HisOperatorChangePlanDraft.findOneAndUpdate({
    _id: new Types.ObjectId(input.draftId),
    ownerId: input.ownerId,
    planDigest: parsed.data.planDigest,
    status: 'draft',
    expiresAt: { $gt: now },
  }, {
    $set: { status, reviewedBy: input.actorId, reviewedAt: now },
  }, { new: true, runValidators: true })
    .select('previewId findingId serviceId kind idempotencyKey planDigest sourceJobId routeSnapshotDigest sourceObservedAt sourceReviewedAt proposal preconditions impacts rollback status executionAvailable expiresAt createdAt reviewedBy reviewedAt')
    .lean()
  if (updated) return updated
  const existing = await HisOperatorChangePlanDraft.findOne({ _id: new Types.ObjectId(input.draftId), ownerId: input.ownerId }).lean()
  if (!existing) throw new HisOperatorChangePlanDraftError('not_found', 'Change plan draft not found')
  const expiresAt = existing.expiresAt instanceof Date ? existing.expiresAt.getTime() : Date.parse(String(existing.expiresAt ?? ''))
  if (!Number.isFinite(expiresAt) || expiresAt <= now.getTime()) {
    throw new HisOperatorChangePlanDraftError('expired', 'Change plan draft expired')
  }
  throw new HisOperatorChangePlanDraftError('conflict', 'Digest mismatch or change plan draft already reviewed')
}
