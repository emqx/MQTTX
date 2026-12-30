export const defaults = { min: 20, max: 30, alarmAt: 28 }

export function generator(faker, { clientId, state, now, params }) {
  const { min, max, alarmAt } = params
  const temp = faker.number.int({ min, max })
  const messages = [{ topic: `${clientId}/temperature`, message: { temp, timestamp: now } }]
  const active = temp >= alarmAt
  if (active !== state.active) {
    state.active = active
    messages.push({ topic: `${clientId}/alarm`, message: { active }, qos: 1, retain: true })
  }
  return messages
}
