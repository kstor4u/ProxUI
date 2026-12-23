export type ApplicationTemplateParameter = {
  key: string
  type: 'string' | 'integer' | 'boolean' | 'secret'
  required: boolean
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
  allowedValues?: Array<string | number | boolean>
}

export type ApplicationTemplateParameterError = {
  key: string
  code: 'required' | 'type' | 'minimum' | 'maximum' | 'min_length' | 'max_length' | 'allowed_value'
}

/** Validate the operator's draft before sending it to the authoritative backend validator. */
export function validateApplicationTemplateParameters(
  definitions: ApplicationTemplateParameter[],
  values: Record<string, unknown>,
): ApplicationTemplateParameterError[] {
  const errors: ApplicationTemplateParameterError[] = []
  for (const definition of definitions) {
    const value = values[definition.key]
    const empty = value === undefined || value === ''
    if (empty) {
      if (definition.required) errors.push({ key: definition.key, code: 'required' })
      continue
    }

    if (definition.type === 'integer') {
      if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
        errors.push({ key: definition.key, code: 'type' })
        continue
      }
      if (definition.minimum !== undefined && value < definition.minimum) errors.push({ key: definition.key, code: 'minimum' })
      if (definition.maximum !== undefined && value > definition.maximum) errors.push({ key: definition.key, code: 'maximum' })
    } else if (definition.type === 'boolean') {
      if (typeof value !== 'boolean') errors.push({ key: definition.key, code: 'type' })
    } else {
      if (typeof value !== 'string') {
        errors.push({ key: definition.key, code: 'type' })
        continue
      }
      if (definition.minLength !== undefined && value.length < definition.minLength) errors.push({ key: definition.key, code: 'min_length' })
      if (definition.maxLength !== undefined && value.length > definition.maxLength) errors.push({ key: definition.key, code: 'max_length' })
    }

    if (definition.allowedValues?.length && !definition.allowedValues.some((allowed) => Object.is(allowed, value))) {
      errors.push({ key: definition.key, code: 'allowed_value' })
    }
  }
  return errors
}
