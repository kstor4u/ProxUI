import { describe, expect, it } from 'vitest'
import { answerConfirm, confirmAction, pendingConfirm } from './confirm'

describe('confirmation requests', () => {
  it('resolves with the answer and closes the dialog', async () => {
    const answer = confirmAction({ message: 'Supprimer ?' })
    expect(pendingConfirm.value?.message).toBe('Supprimer ?')
    answerConfirm(true)
    await expect(answer).resolves.toBe(true)
    expect(pendingConfirm.value).toBeNull()
  })

  it('never confirms a second request made while one is open', async () => {
    const first = confirmAction({ message: 'un' })
    await expect(confirmAction({ message: 'deux' })).resolves.toBe(false)
    expect(pendingConfirm.value?.message).toBe('un')
    answerConfirm(false)
    await expect(first).resolves.toBe(false)
  })
})
