import { Schema, model, models } from 'mongoose'

const targetSchema = new Schema({
  serverId: { type: Schema.Types.ObjectId, required: true },
  guestType: { type: String, enum: ['ct', 'vm'], required: true },
  guestId: { type: Number, required: true, min: 100, max: 999999 },
  instanceId: { type: String, required: true, maxlength: 128 },
}, { _id: false, versionKey: false })

const checkSchema = new Schema({
  code: { type: String, required: true, maxlength: 96 },
  state: { type: String, enum: ['passed', 'failed', 'unknown'], required: true },
  detail: { type: String, required: true, maxlength: 300 },
}, { _id: false, versionKey: false })

const hisPostconditionReceiptSchema = new Schema({
  ownerId: { type: Schema.Types.ObjectId, required: true },
  planId: { type: Schema.Types.ObjectId, ref: 'HisOperationPlan', required: true },
  schemaVersion: { type: Number, enum: [1], required: true },
  serviceId: { type: String, required: true, maxlength: 64 },
  operation: { type: String, enum: ['install', 'reconfigure', 'update', 'remove'], required: true },
  planDigest: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
  target: { type: targetSchema, required: true },
  observedAt: { type: Date, required: true },
  result: { type: String, enum: ['passed', 'failed', 'unknown'], required: true },
  checks: { type: [checkSchema], required: true },
  source: { type: String, enum: ['proxmox-inventory+his-runtime'], required: true },
  evidenceDigest: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
}, { timestamps: true, versionKey: false, collection: 'his_postcondition_receipts' })

hisPostconditionReceiptSchema.index({ ownerId: 1, planId: 1, observedAt: -1 })
hisPostconditionReceiptSchema.index({ ownerId: 1, planId: 1, planDigest: 1 })

export const HisPostconditionReceipt = models.HisPostconditionReceipt
  || model('HisPostconditionReceipt', hisPostconditionReceiptSchema)
